/**
 * 同一 IP 上的游客下载共用一个令牌桶。
 * 单连接限速挡不住浏览器同时开多条 Range 连接：每条都按游客速率放行，加起来就等于没有限速。
 */

export class SharedBandwidthGate {
	private readonly buckets = new Map<string, { tokens: number; at: number }>();

	constructor(
		private readonly bytesPerSecond: number,
		private readonly burstSeconds = 0.25,
	) {}

	/**
	 * 尝试从该 IP 的共享桶里取 `bytes`。
	 * 够就扣掉并返回 0；不够不预扣，返回还要等待的毫秒数。
	 */
	reserve(ip: string, bytes: number, now = Date.now()): number {
		if (!(this.bytesPerSecond > 0) || bytes <= 0) return 0;
		const key = ip || "unknown";
		const burst = Math.max(8 * 1024, this.bytesPerSecond * this.burstSeconds);
		const state = this.buckets.get(key) ?? { tokens: burst, at: now };
		const elapsed = now - state.at;
		if (elapsed > 0) {
			state.tokens = Math.min(burst, state.tokens + (elapsed / 1000) * this.bytesPerSecond);
			state.at = now;
		}
		if (state.tokens >= bytes) {
			state.tokens -= bytes;
			this.buckets.set(key, state);
			if (this.buckets.size > 4096) this.prune(now);
			return 0;
		}
		const waitMs = ((bytes - state.tokens) / this.bytesPerSecond) * 1000;
		this.buckets.set(key, state);
		return waitMs;
	}

	private prune(now: number) {
		const idleMs = 10 * 60 * 1000;
		for (const [key, state] of this.buckets) {
			if (now - state.at > idleMs) this.buckets.delete(key);
			if (this.buckets.size <= 2048) break;
		}
	}
}
