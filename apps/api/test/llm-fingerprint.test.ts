import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import test from "node:test";
import express from "express";
import type { Analysis, Output } from "lmfpd-sdk";

import {
	LlmFingerprintError,
	createLlmFingerprintTool,
	type LlmFingerprintDetector,
} from "../src/llmFingerprint.ts";

const ANALYSIS: Analysis = {
	decision: "partial",
	prediction: "model-one",
	prediction_name: "Model One",
	family_prediction: "family-one",
	family_prediction_name: "Family One",
	results: [
		{ model: "model-one", display_name: "Model One", family: "family-one", family_name: "Family One", score: 1.25, probability: null },
	],
	ranking_score: 1.25,
	probability: null,
	probability_status: "unavailable",
	probability_scope: null,
	calibration: null,
	used_outputs: 1,
	diagnostics: [{ index: 0, parsed_numbers: 300, minimum_numbers: 165, accepted: true, raw_out_of_range_count: 0 }],
	sequence: { autocorrelation: -0.3, small_step_share: 0.02, model_like: true },
	method: "shared-ranker-partial-v1",
	model_version: { base_sha256: "test" },
	evidence: { insufficient: true, label: "Partial", reason: "Partial ranking.", threshold: null, method: "partial-sample-ranking" },
};

function createFakeDetector() {
	const analyzeCalls: Output[][] = [];
	const detector: LlmFingerprintDetector = {
		builtAt: "2026-12-30T05:56:00.421Z",
		analyze(outputs: Output[]) {
			analyzeCalls.push(outputs);
			return ANALYSIS;
		},
	};
	return { detector, analyzeCalls };
}

async function withServer<T>(app: express.Express, run: (baseUrl: string) => Promise<T>): Promise<T> {
	const server = app.listen(0, "127.0.0.1");
	await new Promise<void>((resolve) => server.once("listening", () => resolve()));
	const address = server.address() as AddressInfo;
	try {
		return await run(`http://127.0.0.1:${address.port}`);
	} finally {
		await new Promise<void>((resolve) => server.close(() => resolve()));
	}
}

function mountTool(tool: ReturnType<typeof createLlmFingerprintTool>) {
	const app = express();
	app.use(express.json({ limit: "32mb" }));
	app.use("/api/tools/llm-fingerprint", tool.router);
	return app;
}

async function readJson(response: globalThis.Response) {
	return { status: response.status, headers: response.headers, body: await response.json() as Record<string, unknown> };
}

test("reference data loads once and status moves from loading to ready", async () => {
	const { detector } = createFakeDetector();
	let loads = 0;
	let finishLoad!: (detector: LlmFingerprintDetector) => void;
	const loading = new Promise<LlmFingerprintDetector>((resolve) => { finishLoad = resolve; });
	const tool = createLlmFingerprintTool({ load: async () => { loads += 1; return loading; } });
	assert.equal(tool.getStatus().state, "idle");

	const first = tool.warm();
	const second = tool.warm();
	assert.equal(loads, 1);
	assert.equal(tool.getStatus().state, "loading");
	finishLoad(detector);
	await Promise.all([first, second]);
	assert.equal(tool.getStatus().state, "ready");
	assert.equal(tool.getStatus().builtAt, detector.builtAt);
});

test("a failed load is reported as a generic 503 and can be retried", async () => {
	const { detector } = createFakeDetector();
	let attempts = 0;
	const tool = createLlmFingerprintTool({
		load: async () => {
			attempts += 1;
			if (attempts === 1) throw new Error("upstream secret-ish detail");
			return detector;
		},
	});
	await assert.rejects(() => tool.warm(), (error: unknown) => error instanceof LlmFingerprintError && error.statusCode === 503);
	assert.equal(tool.getStatus().state, "error");
	assert.equal(tool.getStatus().message, "参考指纹库暂时无法加载，请稍后重试");
	assert.ok(!tool.getStatus().message?.includes("secret-ish"));
	await tool.warm();
	assert.equal(tool.getStatus().state, "ready");
	assert.equal(attempts, 2);
});

test("GET status and POST score expose the detector result and reject bad input", async () => {
	const { detector, analyzeCalls } = createFakeDetector();
	const tool = createLlmFingerprintTool({ load: async () => detector });
	await tool.warm();
	const app = mountTool(tool);
	await withServer(app, async (baseUrl) => {
		const status = await readJson(await fetch(`${baseUrl}/api/tools/llm-fingerprint/status`));
		assert.equal(status.status, 200);
		assert.equal(status.body.state, "ready");
		assert.equal(status.body.builtAt, detector.builtAt);

		const scored = await readJson(await fetch(`${baseUrl}/api/tools/llm-fingerprint/score`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ outputs: [{ text: "1 2 3", expectedCount: 300 }] }),
		}));
		assert.equal(scored.status, 200);
		assert.deepEqual(analyzeCalls, [[{ text: "1 2 3", expected_count: 300 }]]);
		assert.equal((scored.body.analysis as Analysis).decision, "partial");

		for (const outputs of [
			[{ text: "   ", expectedCount: 300 }],
			[],
			Array.from({ length: 4 }, () => ({ text: "1 2 3", expectedCount: 300 })),
			[{ text: "1 2 3", expectedCount: 0 }],
			[{ text: "1 2 3", expectedCount: 300, apiKey: "sk-never-accepted" }],
		]) {
			const invalid = await readJson(await fetch(`${baseUrl}/api/tools/llm-fingerprint/score`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ outputs }),
			}));
			assert.equal(invalid.status, 400);
			assert.equal(invalid.body.code, "LLM_FINGERPRINT_INVALID_INPUT");
		}
		assert.equal(analyzeCalls.length, 1, "invalid requests must not reach the detector");
	});
});

test("the score rate limit resets with the window and does not score rejected requests", async () => {
	const { detector, analyzeCalls } = createFakeDetector();
	let clock = 1_000_000;
	const tool = createLlmFingerprintTool({
		load: async () => detector,
		now: () => clock,
		scoreLimit: { limit: 2, windowMs: 60_000 },
	});
	await tool.warm();
	const app = mountTool(tool);
	const scoreBody = JSON.stringify({ outputs: [{ text: "1 2 3", expectedCount: 300 }] });
	await withServer(app, async (baseUrl) => {
		for (let index = 0; index < 2; index += 1) {
			const response = await fetch(`${baseUrl}/api/tools/llm-fingerprint/score`, {
				method: "POST", headers: { "content-type": "application/json" }, body: scoreBody,
			});
			assert.equal(response.status, 200);
		}
		const limited = await readJson(await fetch(`${baseUrl}/api/tools/llm-fingerprint/score`, {
			method: "POST", headers: { "content-type": "application/json" }, body: scoreBody,
		}));
		assert.equal(limited.status, 429);
		assert.equal(limited.body.code, "LLM_FINGERPRINT_RATE_LIMITED");
		assert.equal(limited.headers.get("retry-after"), "60");
		assert.equal(analyzeCalls.length, 2);

		clock += 60_000;
		const afterReset = await fetch(`${baseUrl}/api/tools/llm-fingerprint/score`, {
			method: "POST", headers: { "content-type": "application/json" }, body: scoreBody,
		});
		assert.equal(afterReset.status, 200);
		assert.equal(analyzeCalls.length, 3);
	});
});

test("the removed API-calling detect route is no longer exposed", async () => {
	const { detector, analyzeCalls } = createFakeDetector();
	const tool = createLlmFingerprintTool({ load: async () => detector });
	const app = mountTool(tool);
	await withServer(app, async (baseUrl) => {
		const response = await fetch(`${baseUrl}/api/tools/llm-fingerprint/detect`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ baseUrl: "https://api.example.com/v1", apiKey: "sk-old-test", model: "demo" }),
		});
		assert.equal(response.status, 404);
		assert.equal(analyzeCalls.length, 0);
	});
});
