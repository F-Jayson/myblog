import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import test from "node:test";
import express from "express";
import type { Analysis, DetectConfig, DetectOptions, DetectResult, Output } from "lmfpd-sdk";

import {
	LlmFingerprintError,
	createLlmFingerprintTool,
	isPublicIpAddress,
	validateUpstreamBaseUrl,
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

const DETECT_RESULT: DetectResult = {
	challenges: [{ id: "challenge-1", expected_count: 300, prompt: "Write numbers." }],
	samples: [
		{
			state: "complete",
			text: "1 2 3",
			raw_text: `prefix ${"x".repeat(50_000)}`,
			count: 300,
			expected_count: 300,
			first_byte_ms: 120,
			response_model: "demo-model",
			response_id: "resp-1",
			error: null,
		},
	],
	analysis: ANALYSIS,
	error: null,
};

function createFakeDetector(overrides: Partial<LlmFingerprintDetector> = {}) {
	const analyzeCalls: Output[][] = [];
	const detectCalls: DetectConfig[] = [];
	const detector: LlmFingerprintDetector = {
		builtAt: "2026-12-30T05:56:00.421Z",
		analyze(outputs: Output[]) {
			analyzeCalls.push(outputs);
			return ANALYSIS;
		},
		async detect(config: DetectConfig, _options?: DetectOptions) {
			detectCalls.push(config);
			return DETECT_RESULT;
		},
		...overrides,
	};
	return { detector, analyzeCalls, detectCalls };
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

async function readJson(response: Response) {
	return { status: response.status, headers: response.headers, body: await response.json() as Record<string, unknown> };
}

test("isPublicIpAddress rejects private, loopback, reserved and mapped addresses", () => {
	for (const address of [
		"127.0.0.1", "10.0.0.1", "172.16.0.1", "172.31.255.255", "192.168.1.1", "169.254.169.254",
		"100.64.0.1", "100.127.255.255", "0.0.0.0", "224.0.0.1", "255.255.255.255", "198.18.0.1",
		"192.0.2.1", "203.0.113.5", "198.51.100.7", "192.88.99.1", "192.0.0.9",
		"::", "::1", "fc00::1", "fd12::1", "fe80::1", "ff02::1", "::ffff:127.0.0.1", "::ffff:8.8.8.8",
		"2001:db8::1", "2002:7f00:1::1", "3fff::1", "2001::1", "2001:20::1", "64:ff9b::7f00:1",
		"not-an-ip", "",
	]) {
		assert.equal(isPublicIpAddress(address), false, address);
	}
	for (const address of ["8.8.8.8", "1.1.1.1", "172.32.0.1", "100.63.255.255", "100.128.0.1", "2606:4700:4700::1111", "2001:4860:4860::8888", "2400:cb00::1"]) {
		assert.equal(isPublicIpAddress(address), true, address);
	}
});

test("validateUpstreamBaseUrl accepts only public HTTPS origins without credentials or query", async () => {
	let lookups = 0;
	const resolveHostname = async (hostname: string) => {
		lookups += 1;
		return hostname === "private.example.com" ? [{ address: "10.0.0.5" }] : [{ address: "93.184.216.34" }];
	};

	assert.equal(await validateUpstreamBaseUrl("https://api.example.com/v1", resolveHostname), "https://api.example.com/v1");
	assert.equal(await validateUpstreamBaseUrl("https://API.EXAMPLE.COM/v1/", resolveHostname), "https://api.example.com/v1/");
	assert.equal(await validateUpstreamBaseUrl("https://[2606:4700:4700::1111]/v1", resolveHostname), "https://[2606:4700:4700::1111]/v1");

	for (const value of [
		"http://api.example.com/v1", "https://user:pass@api.example.com/v1", "https://api.example.com/v1?x=1",
		"https://api.example.com/v1#frag", "https://localhost/v1", "https://intranet/v1", "https://api.local/v1",
		"https://api.internal/v1", "not a url", "",
	]) {
		await assert.rejects(() => validateUpstreamBaseUrl(value, resolveHostname), LlmFingerprintError, value);
	}

	const before = lookups;
	await assert.rejects(() => validateUpstreamBaseUrl("https://127.0.0.1/v1", resolveHostname), /公网/u);
	assert.equal(lookups, before, "IP literals must not be sent to DNS");
	await assert.rejects(() => validateUpstreamBaseUrl("https://[::1]/v1", resolveHostname), /公网/u);
	await assert.rejects(() => validateUpstreamBaseUrl("https://private.example.com/v1", resolveHostname), /公网/u);
	await assert.rejects(() => validateUpstreamBaseUrl("https://missing.example.com/v1", async () => { throw new Error("NXDOMAIN"); }), /无法解析/u);
	await assert.rejects(() => validateUpstreamBaseUrl("https://mixed.example.com/v1", async () => [{ address: "93.184.216.34" }, { address: "127.0.0.1" }]), /公网/u);
});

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

test("GET status and POST score expose the detector result without leaking a key", async () => {
	const { detector, analyzeCalls } = createFakeDetector();
	const tool = createLlmFingerprintTool({
		load: async () => detector,
		resolveHostname: async () => [{ address: "93.184.216.34" }],
	});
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

		const invalid = await readJson(await fetch(`${baseUrl}/api/tools/llm-fingerprint/score`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ outputs: [{ text: "   ", expectedCount: 300 }] }),
		}));
		assert.equal(invalid.status, 400);
		assert.equal(invalid.body.code, "LLM_FINGERPRINT_INVALID_INPUT");
	});
});

test("score and detect rate limits are independent per IP and reset with the window", async () => {
	const { detector } = createFakeDetector();
	let clock = 1_000_000;
	const tool = createLlmFingerprintTool({
		load: async () => detector,
		resolveHostname: async () => [{ address: "93.184.216.34" }],
		now: () => clock,
		scoreLimit: { limit: 2, windowMs: 60_000 },
		detectLimit: { limit: 1, windowMs: 60_000 },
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

		const detectBody = JSON.stringify({ baseUrl: "https://api.example.com/v1", apiKey: "sk-test-secret", model: "demo", api: "chat_completions", count: 1, parallel: 1 });
		const first = await fetch(`${baseUrl}/api/tools/llm-fingerprint/detect`, {
			method: "POST", headers: { "content-type": "application/json" }, body: detectBody,
		});
		assert.equal(first.status, 200);
		const second = await readJson(await fetch(`${baseUrl}/api/tools/llm-fingerprint/detect`, {
			method: "POST", headers: { "content-type": "application/json" }, body: detectBody,
		}));
		assert.equal(second.status, 429);
		assert.equal(second.body.code, "LLM_FINGERPRINT_RATE_LIMITED");

		clock += 60_000;
		const afterReset = await fetch(`${baseUrl}/api/tools/llm-fingerprint/score`, {
			method: "POST", headers: { "content-type": "application/json" }, body: scoreBody,
		});
		assert.equal(afterReset.status, 200);
	});
});

test("POST detect validates input and SSRF before calling the model", async () => {
	const { detector, detectCalls } = createFakeDetector();
	const tool = createLlmFingerprintTool({
		load: async () => detector,
		resolveHostname: async (hostname) => hostname === "private.example.com" ? [{ address: "10.0.0.5" }] : [{ address: "93.184.216.34" }],
	});
	await tool.warm();
	const app = mountTool(tool);
	await withServer(app, async (baseUrl) => {
		const strictConflict = await readJson(await fetch(`${baseUrl}/api/tools/llm-fingerprint/detect`, {
			method: "POST", headers: { "content-type": "application/json" },
			body: JSON.stringify({ baseUrl: "https://api.example.com/v1", apiKey: "sk-test-secret", model: "demo", api: "chat_completions", count: 2, strict: true }),
		}));
		assert.equal(strictConflict.status, 400);
		assert.equal(strictConflict.body.code, "LLM_FINGERPRINT_INVALID_INPUT");

		const insecure = await readJson(await fetch(`${baseUrl}/api/tools/llm-fingerprint/detect`, {
			method: "POST", headers: { "content-type": "application/json" },
			body: JSON.stringify({ baseUrl: "http://api.example.com/v1", apiKey: "sk-test-secret", model: "demo", api: "chat_completions" }),
		}));
		assert.equal(insecure.status, 400);
		assert.match(String(insecure.body.error), /HTTPS/u);

		const privateHost = await readJson(await fetch(`${baseUrl}/api/tools/llm-fingerprint/detect`, {
			method: "POST", headers: { "content-type": "application/json" },
			body: JSON.stringify({ baseUrl: "https://private.example.com/v1", apiKey: "sk-test-secret", model: "demo", api: "chat_completions" }),
		}));
		assert.equal(privateHost.status, 400);
		assert.match(String(privateHost.body.error), /公网/u);
		assert.equal(detectCalls.length, 0);
	});
});

test("POST detect maps the SDK config, redacts response size, and never returns the API key", async () => {
	const { detector, detectCalls } = createFakeDetector();
	const tool = createLlmFingerprintTool({
		load: async () => detector,
		resolveHostname: async () => [{ address: "93.184.216.34" }],
		detectLimit: { limit: 20, windowMs: 60_000 },
	});
	await tool.warm();
	const app = mountTool(tool);
	await withServer(app, async (baseUrl) => {
		const payload = {
			baseUrl: "https://api.example.com/v1", apiKey: "sk-test-secret", model: "demo-model", api: "chat_completions",
			effort: "low", serviceTier: "fast", stream: false, strict: false, count: 2, parallel: 1, timeout: 60,
		};
		const response = await fetch(`${baseUrl}/api/tools/llm-fingerprint/detect`, {
			method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload),
		});
		const text = await response.text();
		assert.equal(response.status, 200);
		assert.ok(!text.includes("sk-test-secret"));
		const body = JSON.parse(text) as { result: DetectResult };
		assert.equal(detectCalls.length, 1);
		assert.equal(detectCalls[0]?.baseUrl, "https://api.example.com/v1");
		assert.equal(detectCalls[0]?.api, "chat_completions");
		assert.equal(detectCalls[0]?.apiKey, "sk-test-secret");
		assert.equal(detectCalls[0]?.model, "demo-model");
		assert.equal(detectCalls[0]?.effort, "low");
		assert.equal(detectCalls[0]?.serviceTier, "fast");
		assert.equal(detectCalls[0]?.stream, false);
		assert.equal(detectCalls[0]?.count, 2);
		assert.equal(detectCalls[0]?.parallel, 1);
		assert.equal(detectCalls[0]?.timeout, 60);
		assert.ok((body.result.samples[0]?.raw_text.length ?? 0) < 40_100);
		assert.match(body.result.samples[0]?.raw_text ?? "", /截断/u);
	});
});

test("a second live detection from the same IP is rejected while the first is running", async () => {
	const { detector } = createFakeDetector();
	let startFirst!: () => void;
	let releaseFirst!: () => void;
	const firstStarted = new Promise<void>((resolve) => { startFirst = resolve; });
	const gate = new Promise<void>((resolve) => { releaseFirst = resolve; });
	const slowDetector: LlmFingerprintDetector = {
		...detector,
		async detect(config, options) {
			startFirst();
			await gate;
			return detector.detect(config, options);
		},
	};
	const tool = createLlmFingerprintTool({
		load: async () => slowDetector,
		resolveHostname: async () => [{ address: "93.184.216.34" }],
		detectLimit: { limit: 10, windowMs: 60_000 },
	});
	await tool.warm();
	const app = mountTool(tool);
	await withServer(app, async (baseUrl) => {
		const body = JSON.stringify({ baseUrl: "https://api.example.com/v1", apiKey: "sk-test-secret", model: "demo", api: "chat_completions", count: 1, parallel: 1 });
		const first = fetch(`${baseUrl}/api/tools/llm-fingerprint/detect`, { method: "POST", headers: { "content-type": "application/json" }, body });
		await firstStarted;
		const second = await readJson(await fetch(`${baseUrl}/api/tools/llm-fingerprint/detect`, { method: "POST", headers: { "content-type": "application/json" }, body }));
		assert.equal(second.status, 429);
		assert.equal(second.body.code, "LLM_FINGERPRINT_BUSY");
		releaseFirst();
		assert.equal((await first).status, 200);
	});
});
