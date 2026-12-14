const MINUTE = 60 * 1000;

export type RateLimitDecision = { allowed: true } | { allowed: false; retryAfterSeconds: number };

type Bucket = { hits: number[] };

/**
 * 滑动窗口限流。同一 `scope + key` 在 `windowMs` 内超过 `limit` 次即拒绝，
 * `Retry-After` 取最早一条记录滑出窗口的剩余秒数。
 */
export class SlidingWindowLimiter {
	private readonly buckets = new Map<string, Bucket>();

	constructor(
		private readonly limit: number,
		private readonly windowMs: number,
		private readonly now: () => number = Date.now,
	) {}

	check(scope: string, key: string): RateLimitDecision {
		const current = this.now();
		const bucketKey = `${scope}\n${key}`;
		const hits = this.prune(this.buckets.get(bucketKey)?.hits ?? [], current);
		if (hits.length) this.buckets.set(bucketKey, { hits });
		else this.buckets.delete(bucketKey);
		if (this.buckets.size > 4096) this.sweep(current);
		if (hits.length < this.limit) return { allowed: true };
		// 解锁条件：最前面 hits.length - limit + 1 条记录滑出窗口，
		// 这批记录里最后过期的是 hits[hits.length - limit]。
		const index = Math.max(0, hits.length - this.limit);
		const target = hits[index] ?? current;
		return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil((this.windowMs - (current - target)) / 1000)) };
	}

	/** 记录一次尝试（无论成功失败），用于发信等"每个请求都要占额"的场景。 */
	hit(scope: string, key: string) {
		const current = this.now();
		const bucketKey = `${scope}\n${key}`;
		const hits = [...this.prune(this.buckets.get(bucketKey)?.hits ?? [], current), current];
		this.buckets.set(bucketKey, { hits });
	}

	/**
	 * 登录类场景：先 `check` 再按结果 `fail`/`succeed`。
	 * 成功后只清掉该账号的失败计数，地址级失败仍然保留。
	 */
	fail(scope: string, key: string) {
		this.hit(scope, key);
	}

	succeed(scope: string, key: string) {
		this.buckets.delete(`${scope}\n${key}`);
	}

	reset(scope?: string) {
		if (!scope) {
			this.buckets.clear();
			return;
		}
		for (const key of [...this.buckets.keys()]) {
			if (key.startsWith(`${scope}\n`)) this.buckets.delete(key);
		}
	}

	private sweep(now: number) {
		for (const [key, bucket] of this.buckets) {
			const hits = this.prune(bucket.hits, now);
			if (hits.length) this.buckets.set(key, { hits });
			else this.buckets.delete(key);
		}
	}

	private prune(hits: number[], now: number) {
		return hits.filter((at) => now - at < this.windowMs);
	}
}

/** 密码尝试：15 分钟内单账号 8 次、单地址 30 次。 */
export const loginAccountLimiter = new SlidingWindowLimiter(8, 15 * MINUTE);
export const loginAddressLimiter = new SlidingWindowLimiter(30, 15 * MINUTE);
/** 发信：10 分钟内单邮箱 3 封、单地址 10 封。 */
export const emailCodeEmailLimiter = new SlidingWindowLimiter(3, 10 * MINUTE);
export const emailCodeAddressLimiter = new SlidingWindowLimiter(10, 10 * MINUTE);
/** 注册/重置提交：15 分钟内单地址 20 次。 */
export const sensitiveSubmitLimiter = new SlidingWindowLimiter(20, 15 * MINUTE);

export function resetAllRateLimits() {
	for (const limiter of [
		loginAccountLimiter,
		loginAddressLimiter,
		emailCodeEmailLimiter,
		emailCodeAddressLimiter,
		sensitiveSubmitLimiter,
	]) {
		limiter.reset();
	}
}

/**
 * 解析真实客户端地址。只有 `trustProxy` 开启时才读取 `X-Forwarded-For`，
 * 取最右侧（由受信代理追加）的地址以外的第一个非私有值过于复杂，
 * 这里选择最左侧，因为它由我们自己的代理写入前首个值；不信任时直接用 socket。
 */
export function resolveClientIp(req: {
	ip?: string;
	socket?: { remoteAddress?: string };
	headers: Record<string, unknown>;
	app?: { get(setting: string): unknown };
}) {
	const trustProxy = Boolean(req.app?.get("trust proxy"));
	if (trustProxy) {
		const forwarded = req.headers["x-forwarded-for"];
		const raw = Array.isArray(forwarded) ? forwarded[0] : forwarded;
		if (typeof raw === "string" && raw.trim()) return raw.split(",")[0]?.trim() ?? "unknown";
		const realIp = req.headers["x-real-ip"];
		if (typeof realIp === "string" && realIp.trim()) return realIp.trim();
	}
	return (req.ip || req.socket?.remoteAddress || "unknown").slice(0, 64);
}
