import { Router, type Request, type Response } from "express";
import { z } from "zod";
import {
	loadDetector,
	type Analysis,
	type Detector,
	type LoadOptions,
	type Output,
} from "lmfpd-sdk";

import { resolveClientIp } from "./clientIp.js";

/** The part of the SDK Detector this tool depends on. Keeps route tests independent from the reference data. */
export type LlmFingerprintDetector = Pick<Detector, "builtAt" | "analyze">;

export interface RateLimitRule {
	limit: number;
	windowMs: number;
}

export interface LlmFingerprintToolOptions {
	load?: () => Promise<LlmFingerprintDetector>;
	now?: () => number;
	scoreLimit?: RateLimitRule;
}

export interface LlmFingerprintStatus {
	state: "idle" | "loading" | "ready" | "error";
	builtAt: string | null;
	message?: string;
}

export interface LlmFingerprintTool {
	router: Router;
	getStatus: () => LlmFingerprintStatus;
	warm: () => Promise<LlmFingerprintDetector>;
}

export const LLM_FINGERPRINT_DEFAULTS = {
	scoreLimit: { limit: 30, windowMs: 60_000 },
} as const;

const MAX_BODY_OUTPUT_CHARS = 200_000;
const STATUS_RETRY_COOLDOWN_MS = 10_000;
const UNKNOWN_IP = "unknown";

export class LlmFingerprintError extends Error {
	readonly statusCode: number;
	readonly code: string;
	readonly retryAfterSeconds?: number;

	constructor(statusCode: number, code: string, message: string, options?: { cause?: unknown; retryAfterSeconds?: number }) {
		super(message, options?.cause !== undefined ? { cause: options.cause } : undefined);
		this.name = "LlmFingerprintError";
		this.statusCode = statusCode;
		this.code = code;
		if (options?.retryAfterSeconds !== undefined) this.retryAfterSeconds = options.retryAfterSeconds;
	}
}

const scoreSchema = z.object({
	outputs: z.array(z.object({
		text: z.string().min(1).max(MAX_BODY_OUTPUT_CHARS).refine((text) => text.trim().length > 0, "回复内容不能为空"),
		expectedCount: z.number().int().min(1).max(1000),
	}).strict()).min(1).max(3),
}).strict();

function invalidInputError(message: string): LlmFingerprintError {
	return new LlmFingerprintError(400, "LLM_FINGERPRINT_INVALID_INPUT", message);
}

function rateLimitError(retryAfterSeconds: number): LlmFingerprintError {
	return new LlmFingerprintError(429, "LLM_FINGERPRINT_RATE_LIMITED", "请求过于频繁，请稍后再试", { retryAfterSeconds });
}

function createSlidingWindowLimiter(rule: RateLimitRule, now: () => number) {
	const buckets = new Map<string, number[]>();
	const limit = Math.max(1, Math.floor(rule.limit));
	const windowMs = Math.max(1, Math.floor(rule.windowMs));

	return {
		consume(key: string): { allowed: true } | { allowed: false; retryAfterSeconds: number } {
			const current = now();
			const cutoff = current - windowMs;
			let timestamps = buckets.get(key);
			if (!timestamps) {
				timestamps = [];
				buckets.set(key, timestamps);
			}
			while (timestamps.length > 0 && (timestamps[0] ?? current) <= cutoff) timestamps.shift();
			if (timestamps.length >= limit) {
				const oldest = timestamps[0] ?? current;
				return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil((oldest + windowMs - current) / 1000)) };
			}
			timestamps.push(current);
			if (buckets.size > 2048) {
				for (const [bucketKey, values] of buckets) {
					if (values.length === 0 || (values[values.length - 1] ?? current) <= cutoff) buckets.delete(bucketKey);
					if (buckets.size <= 1024) break;
				}
			}
			return { allowed: true };
		},
	};
}

function defaultLoadDetector(): Promise<Detector> {
	const options: LoadOptions = {};
	const cache = process.env.LMFPD_CACHE?.trim();
	if (cache) options.cache = cache;
	const source = process.env.LMFPD_SOURCE?.trim();
	if (source) options.source = source.split(",").map((part) => part.trim()).filter(Boolean);
	const ttl = process.env.LMFPD_TTL?.trim();
	if (ttl && /^\d+$/u.test(ttl)) options.ttl = Number(ttl);
	return loadDetector(options);
}

function sendError(res: Response, error: unknown): void {
	if (res.headersSent) {
		if (!res.writableEnded) res.end();
		return;
	}
	const normalized = error instanceof LlmFingerprintError
		? error
		: new LlmFingerprintError(500, "LLM_FINGERPRINT_INTERNAL_ERROR", "指纹评分服务暂时不可用，请稍后重试");
	if (normalized.retryAfterSeconds !== undefined) res.setHeader("Retry-After", String(normalized.retryAfterSeconds));
	res.status(normalized.statusCode).json({ error: normalized.message, code: normalized.code });
}

function route(handler: (req: Request, res: Response) => Promise<void> | void) {
	return (req: Request, res: Response): void => {
		Promise.resolve(handler(req, res)).catch((error: unknown) => sendError(res, error));
	};
}

/**
 * Creates the fingerprint router and its lazy reference-bank loader.
 * Scoring is manual: replies are posted here and compared locally, without calling an upstream model.
 */
export function createLlmFingerprintTool(options: LlmFingerprintToolOptions = {}): LlmFingerprintTool {
	const loader = options.load ?? defaultLoadDetector;
	const now = options.now ?? Date.now;
	const scoreLimiter = createSlidingWindowLimiter(options.scoreLimit ?? LLM_FINGERPRINT_DEFAULTS.scoreLimit, now);

	let detector: LlmFingerprintDetector | null = null;
	let state: LlmFingerprintStatus["state"] = "idle";
	let builtAt: string | null = null;
	let lastErrorMessage: string | undefined;
	let loadPromise: Promise<LlmFingerprintDetector> | null = null;
	let lastFailureAt = Number.NEGATIVE_INFINITY;

	function getStatus(): LlmFingerprintStatus {
		if (state === "ready") return { state, builtAt };
		if (state === "error") return { state, builtAt: null, message: lastErrorMessage ?? "参考指纹库暂时无法加载，请稍后重试" };
		return { state, builtAt: null };
	}

	function warm(): Promise<LlmFingerprintDetector> {
		if (detector) return Promise.resolve(detector);
		if (loadPromise) return loadPromise;
		state = "loading";
		builtAt = null;
		lastErrorMessage = undefined;
		loadPromise = (async () => {
			try {
				const loaded = await loader();
				detector = loaded;
				state = "ready";
				builtAt = loaded.builtAt;
				lastErrorMessage = undefined;
				return loaded;
			} catch (error) {
				state = "error";
				builtAt = null;
				lastFailureAt = now();
				lastErrorMessage = "参考指纹库暂时无法加载，请稍后重试";
				throw new LlmFingerprintError(503, "LLM_FINGERPRINT_UNAVAILABLE", lastErrorMessage, { cause: error });
			} finally {
				loadPromise = null;
			}
		})();
		return loadPromise;
	}

	async function ensureDetector(): Promise<LlmFingerprintDetector> {
		return detector ?? warm();
	}

	const router = Router();

	router.get("/status", route((_req, res) => {
		const status = getStatus();
		if (status.state === "idle" || (status.state === "error" && now() - lastFailureAt >= STATUS_RETRY_COOLDOWN_MS)) {
			void warm().catch(() => undefined);
		}
		res.json(getStatus());
	}));

	router.post("/score", route(async (req, res) => {
		const parsed = scoreSchema.safeParse(req.body);
		if (!parsed.success) throw invalidInputError("请提供 1–3 条有效回复，并检查每条回复的文本与期望数字个数");
		const ip = resolveClientIp(req) || UNKNOWN_IP;
		const allowance = scoreLimiter.consume(ip);
		if (!allowance.allowed) throw rateLimitError(allowance.retryAfterSeconds);

		const currentDetector = await ensureDetector();
		const outputs: Output[] = parsed.data.outputs.map((output) => ({ text: output.text, expected_count: output.expectedCount }));
		let analysis: Analysis;
		try {
			analysis = currentDetector.analyze(outputs);
		} catch (error) {
			throw new LlmFingerprintError(500, "LLM_FINGERPRINT_SCORE_FAILED", "评分失败，请稍后重试", { cause: error });
		}
		res.json({ analysis });
	}));

	return { router, getStatus, warm };
}
