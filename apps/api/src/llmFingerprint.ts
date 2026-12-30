import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

import { Router, type Request, type Response } from "express";
import { z } from "zod";
import {
	loadDetector,
	type Analysis,
	type DetectConfig,
	type DetectResult,
	type Detector,
	type LoadOptions,
	type Output,
} from "lmfpd-sdk";

import { resolveClientIp } from "./clientIp.js";

/** The part of the SDK Detector this tool depends on. Keeps route tests independent from the reference data. */
export type LlmFingerprintDetector = Pick<Detector, "builtAt" | "analyze" | "detect">;

export interface DnsAddress {
	address: string;
	family?: number;
}

export type ResolveHostname = (hostname: string) => Promise<readonly DnsAddress[]>;

export interface RateLimitRule {
	limit: number;
	windowMs: number;
}

export interface LlmFingerprintToolOptions {
	load?: () => Promise<LlmFingerprintDetector>;
	resolveHostname?: ResolveHostname;
	now?: () => number;
	scoreLimit?: RateLimitRule;
	detectLimit?: RateLimitRule;
	maxConcurrentDetections?: number;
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
	detectLimit: { limit: 6, windowMs: 300_000 },
	maxConcurrentDetections: 4,
} as const;

const RAW_TEXT_LIMIT = 40_000;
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

function parseIpv4ToInt(address: string): number | null {
	const parts = address.split(".");
	if (parts.length !== 4) return null;
	let value = 0;
	for (const part of parts) {
		if (!/^\d{1,3}$/u.test(part)) return null;
		const octet = Number(part);
		if (octet > 255) return null;
		value = ((value << 8) | octet) >>> 0;
	}
	return value;
}

const PRIVATE_IPV4_RANGES: readonly [string, number][] = [
	["0.0.0.0", 8],
	["10.0.0.0", 8],
	["100.64.0.0", 10],
	["127.0.0.0", 8],
	["169.254.0.0", 16],
	["172.16.0.0", 12],
	["192.0.0.0", 24],
	["192.0.2.0", 24],
	["192.88.99.0", 24],
	["192.168.0.0", 16],
	["198.18.0.0", 15],
	["198.51.100.0", 24],
	["203.0.113.0", 24],
	["224.0.0.0", 4],
	["240.0.0.0", 4],
];

function isPublicIpv4(address: string): boolean {
	const value = parseIpv4ToInt(address);
	if (value === null) return false;
	for (const [base, prefix] of PRIVATE_IPV4_RANGES) {
		const baseValue = parseIpv4ToInt(base);
		if (baseValue === null) continue;
		const mask = (0xffffffff << (32 - prefix)) >>> 0;
		if (((value & mask) >>> 0) === ((baseValue & mask) >>> 0)) return false;
	}
	return true;
}

function parseIpv6(address: string): number[] | null {
	const lower = address.toLowerCase();
	if (lower.includes("%")) return null;

	let text = lower;
	const lastColon = text.lastIndexOf(":");
	const tail = text.slice(lastColon + 1);
	if (tail.includes(".")) {
		const embedded = parseIpv4ToInt(tail);
		if (embedded === null) return null;
		text = `${text.slice(0, lastColon + 1)}${((embedded >>> 16) & 0xffff).toString(16)}:${(embedded & 0xffff).toString(16)}`;
	}

	const halves = text.split("::");
	if (halves.length > 2) return null;
	const parseGroups = (part: string): number[] | null => {
		if (part === "") return [];
		const groups: number[] = [];
		for (const group of part.split(":")) {
			if (!/^[0-9a-f]{1,4}$/u.test(group)) return null;
			groups.push(Number.parseInt(group, 16));
		}
		return groups;
	};
	const left = parseGroups(halves[0] ?? "");
	const right = halves.length === 2 ? parseGroups(halves[1] ?? "") : [];
	if (!left || !right) return null;

	if (halves.length === 1) return left.length === 8 ? left : null;
	const zeros = 8 - left.length - right.length;
	if (zeros < 1) return null;
	return [...left, ...Array<number>(zeros).fill(0), ...right];
}

function isPublicIpv6(address: string): boolean {
	const groups = parseIpv6(address);
	if (!groups) return false;
	const first = groups[0] ?? 0;
	const second = groups[1] ?? 0;

	// Only global unicast (2000::/3). This excludes ::, ::1, fc00::/7, fe80::/10, ff00::/8,
	// IPv4-mapped/compatible forms, and NAT64 prefixes.
	if ((first & 0xe000) !== 0x2000) return false;
	// 2001::/23: IETF protocol assignments, including Teredo, benchmarking and ORCHID.
	if (first === 0x2001 && (second & 0xfe00) === 0) return false;
	// 2001:db8::/32: documentation.
	if (first === 0x2001 && second === 0x0db8) return false;
	// 2002::/16: 6to4.
	if (first === 0x2002) return false;
	// 3fff::/20: documentation.
	if (first === 0x3fff && (second & 0xf000) === 0) return false;
	return true;
}

/** Whether an IP literal is a public unicast address suitable for an outbound API request. */
export function isPublicIpAddress(address: string): boolean {
	let value = address.trim().toLowerCase();
	if (value.startsWith("[") && value.endsWith("]")) value = value.slice(1, -1);
	const family = isIP(value);
	if (family === 4) return isPublicIpv4(value);
	if (family === 6) return isPublicIpv6(value);
	return false;
}

const defaultResolveHostname: ResolveHostname = async (hostname) => lookup(hostname, { all: true, verbatim: true });

const BLOCKED_HOST_SUFFIXES = [
	".localhost",
	".local",
	".internal",
	".home.arpa",
	".localdomain",
	".lan",
	".home",
	".corp",
	".intranet",
];

function invalidUrlError(message: string): LlmFingerprintError {
	return new LlmFingerprintError(400, "LLM_FINGERPRINT_INVALID_URL", message);
}

/**
 * Validates a user-supplied upstream base URL before the server sends an API key there.
 * Only public HTTPS destinations are allowed; credentials, query strings and fragments are rejected.
 * Redirects are independently disabled by the SDK (`redirect: "error"`).
 */
export async function validateUpstreamBaseUrl(value: string, resolveHostname: ResolveHostname = defaultResolveHostname): Promise<string> {
	const raw = value.trim();
	if (!raw) throw invalidUrlError("请填写接口地址");
	if (raw.includes("?") || raw.includes("#")) throw invalidUrlError("接口地址不能包含查询参数或片段");

	let url: URL;
	try {
		url = new URL(raw);
	} catch {
		throw invalidUrlError("接口地址格式不正确，请填写完整的 HTTPS 地址");
	}
	if (url.protocol !== "https:") throw invalidUrlError("接口地址必须使用 HTTPS");
	if (url.username || url.password) throw invalidUrlError("接口地址不能包含账号或密码");

	const host = url.hostname.replace(/^\[|\]$/gu, "").toLowerCase().replace(/\.+$/u, "");
	if (!host) throw invalidUrlError("接口地址格式不正确，请填写完整的 HTTPS 地址");

	const ipFamily = isIP(host);
	if (ipFamily !== 0) {
		if (!isPublicIpAddress(host)) throw invalidUrlError("接口地址必须指向公网地址，不能使用本机、内网或保留网段");
		return url.href;
	}
	if (host.includes(":")) throw invalidUrlError("接口地址格式不正确，请填写完整的 HTTPS 地址");
	if (!host.includes(".") || host === "localhost" || BLOCKED_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix))) {
		throw invalidUrlError("接口地址必须指向公网域名，不能使用本机或内网主机名");
	}

	let addresses: readonly DnsAddress[];
	try {
		addresses = await resolveHostname(host);
	} catch {
		throw invalidUrlError("无法解析接口地址的域名，请检查后重试");
	}
	if (!addresses.length) throw invalidUrlError("无法解析接口地址的域名，请检查后重试");
	if (addresses.some((entry) => !isPublicIpAddress(entry.address))) {
		throw invalidUrlError("接口地址必须指向公网地址，不能解析到本机、内网或保留网段");
	}
	return url.href;
}

const apiFormatSchema = z.enum(["responses", "chat_completions", "messages", "gemini"]);
const serviceTierSchema = z.enum(["flex", "default", "fast", "ultrafast"]);

const scoreSchema = z.object({
	outputs: z.array(z.object({
		text: z.string().min(1).max(MAX_BODY_OUTPUT_CHARS).refine((text) => text.trim().length > 0, "回复内容不能为空"),
		expectedCount: z.number().int().min(1).max(1000),
	}).strict()).min(1).max(3),
}).strict();

const detectSchema = z.object({
	baseUrl: z.string().trim().min(1).max(2048),
	apiKey: z.string().trim().min(1).max(4096),
	model: z.string().trim().min(1).max(200),
	api: apiFormatSchema.optional(),
	effort: z.string().trim().max(32).optional(),
	serviceTier: serviceTierSchema.optional(),
	stream: z.boolean().optional(),
	strict: z.boolean().optional(),
	count: z.number().int().min(1).max(3).optional(),
	parallel: z.number().int().min(1).max(3).optional(),
	timeout: z.number().int().min(5).max(300).optional(),
}).strict().superRefine((value, context) => {
	const count = value.count ?? 3;
	if (value.strict === true && count !== 3) {
		context.addIssue({ code: z.ZodIssueCode.custom, path: ["strict"], message: "严格模式需要同时请求 3 条样本" });
	}
	if (value.parallel !== undefined && value.parallel > count) {
		context.addIssue({ code: z.ZodIssueCode.custom, path: ["parallel"], message: "并发数不能大于样本数" });
	}
});

function describeValidationError(error: z.ZodError, kind: "score" | "detect"): string {
	const issue = error.issues[0];
	const field = String(issue?.path[0] ?? "");
	if (kind === "score") {
		return "请提供 1–3 条有效回复，并检查每条回复的文本与期望数字个数";
	}
	switch (field) {
		case "baseUrl": return "请填写正确的接口地址";
		case "apiKey": return "请填写 API Key";
		case "model": return "请填写模型 ID";
		case "api": return "不支持该 API 格式";
		case "effort": return "推理强度参数不正确";
		case "serviceTier": return "服务档位参数不正确";
		case "stream":
		case "strict":
			return issue?.message || "开关参数不正确";
		case "count": return "样本数需为 1–3";
		case "parallel": return issue?.message || "并发数需为 1–3，且不能大于样本数";
		case "timeout": return "超时时间需为 5–300 秒";
		default: return "请求参数无效，请检查后重试";
	}
}

function invalidInputError(message: string): LlmFingerprintError {
	return new LlmFingerprintError(400, "LLM_FINGERPRINT_INVALID_INPUT", message);
}

function rateLimitError(retryAfterSeconds: number): LlmFingerprintError {
	return new LlmFingerprintError(429, "LLM_FINGERPRINT_RATE_LIMITED", "请求过于频繁，请稍后再试", { retryAfterSeconds });
}

function busyError(): LlmFingerprintError {
	return new LlmFingerprintError(429, "LLM_FINGERPRINT_BUSY", "当前已有检测正在进行，请等待完成或取消后再试", { retryAfterSeconds: 5 });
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

function redactDeep<T>(value: T, secret: string): T {
	if (!secret) return value;
	if (typeof value === "string") return value.split(secret).join("[REDACTED]") as T;
	if (Array.isArray(value)) return value.map((item: unknown) => redactDeep(item, secret)) as T;
	if (value && typeof value === "object") {
		const result: Record<string, unknown> = {};
		for (const [key, item] of Object.entries(value as Record<string, unknown>)) result[key] = redactDeep(item, secret);
		return result as T;
	}
	return value;
}

function sanitizeDetectResult(result: DetectResult, apiKey: string): DetectResult {
	const redacted = redactDeep(result, apiKey);
	return {
		...redacted,
		samples: redacted.samples.map((sample) => {
			if (sample.raw_text.length <= RAW_TEXT_LIMIT) return sample;
			return {
				...sample,
				raw_text: `${sample.raw_text.slice(0, RAW_TEXT_LIMIT)}\n…（原始回答过长，已截断）`,
			};
		}),
	};
}

function sendError(res: Response, error: unknown): void {
	if (res.headersSent) {
		if (!res.writableEnded) res.end();
		return;
	}
	const normalized = error instanceof LlmFingerprintError
		? error
		: new LlmFingerprintError(500, "LLM_FINGERPRINT_INTERNAL_ERROR", "指纹检测服务暂时不可用，请稍后重试");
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
 * The factory accepts fake loaders and DNS resolvers so route and security tests never touch the network.
 */
export function createLlmFingerprintTool(options: LlmFingerprintToolOptions = {}): LlmFingerprintTool {
	const loader = options.load ?? defaultLoadDetector;
	const resolveHostname = options.resolveHostname ?? defaultResolveHostname;
	const now = options.now ?? Date.now;
	const scoreLimiter = createSlidingWindowLimiter(options.scoreLimit ?? LLM_FINGERPRINT_DEFAULTS.scoreLimit, now);
	const detectLimiter = createSlidingWindowLimiter(options.detectLimit ?? LLM_FINGERPRINT_DEFAULTS.detectLimit, now);
	const maxConcurrentDetections = Math.max(1, Math.floor(options.maxConcurrentDetections ?? LLM_FINGERPRINT_DEFAULTS.maxConcurrentDetections));

	let detector: LlmFingerprintDetector | null = null;
	let state: LlmFingerprintStatus["state"] = "idle";
	let builtAt: string | null = null;
	let lastErrorMessage: string | undefined;
	let loadPromise: Promise<LlmFingerprintDetector> | null = null;
	let lastFailureAt = Number.NEGATIVE_INFINITY;
	const activeIps = new Set<string>();
	let activeDetections = 0;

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
		if (!parsed.success) throw invalidInputError(describeValidationError(parsed.error, "score"));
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

	router.post("/detect", route(async (req, res) => {
		const parsed = detectSchema.safeParse(req.body);
		if (!parsed.success) throw invalidInputError(describeValidationError(parsed.error, "detect"));
		const body = parsed.data;
		const ip = resolveClientIp(req) || UNKNOWN_IP;

		if (activeIps.has(ip) || activeDetections >= maxConcurrentDetections) throw busyError();
		const allowance = detectLimiter.consume(ip);
		if (!allowance.allowed) throw rateLimitError(allowance.retryAfterSeconds);

		activeIps.add(ip);
		activeDetections += 1;
		const controller = new AbortController();
		const abortIfClientGone = (): void => {
			if (!res.writableEnded) controller.abort();
		};
		res.once("close", abortIfClientGone);
		try {
			const normalizedBaseUrl = await validateUpstreamBaseUrl(body.baseUrl, resolveHostname);
			if (controller.signal.aborted) return;

			const config: DetectConfig = {
				baseUrl: normalizedBaseUrl,
				apiKey: body.apiKey,
				model: body.model,
			};
			if (body.api !== undefined) config.api = body.api;
			if (body.effort !== undefined && body.effort !== "") config.effort = body.effort;
			if (body.serviceTier !== undefined) config.serviceTier = body.serviceTier;
			if (body.stream !== undefined) config.stream = body.stream;
			if (body.strict !== undefined) config.strict = body.strict;
			if (body.count !== undefined) config.count = body.count;
			if (body.parallel !== undefined) config.parallel = body.parallel;
			if (body.timeout !== undefined) config.timeout = body.timeout;

			const currentDetector = await ensureDetector();
			if (controller.signal.aborted) return;
			let result: DetectResult;
			try {
				result = await currentDetector.detect(config, { signal: controller.signal });
			} catch (error) {
				if (controller.signal.aborted) return;
				throw new LlmFingerprintError(502, "LLM_FINGERPRINT_DETECT_FAILED", "上游检测失败，请稍后重试", { cause: error });
			}
			if (controller.signal.aborted || res.writableEnded) return;
			res.json({ result: sanitizeDetectResult(result, body.apiKey) });
		} finally {
			res.off("close", abortIfClientGone);
			activeIps.delete(ip);
			activeDetections = Math.max(0, activeDetections - 1);
		}
	}));

	return { router, getStatus, warm };
}
