const WINDOW_MS = 15 * 60 * 1000;
const ACCOUNT_LIMIT = 8;
const ADDRESS_LIMIT = 30;

export type LoginDecision = { allowed: true } | { allowed: false; retryAfterSeconds: number };

/**
 * 密码尝试计数。同一地址下单个账号 8 次、该地址全部账号合计 30 次后锁定 15 分钟。
 * 成功登录只清掉这个账号的计数，地址上其他账号的失败仍然保留。
 */
export class LoginThrottle {
	private readonly accountHits = new Map<string, number[]>();
	private readonly addressHits = new Map<string, number[]>();

	constructor(private readonly now: () => number = Date.now) {}

	check(scope: string, ip: string, account: string): LoginDecision {
		const now = this.now();
		const accountKey = this.accountKey(scope, ip, account);
		const addressKey = this.addressKey(scope, ip);
		const accountAttempts = this.prune(this.accountHits.get(accountKey) ?? [], now);
		const addressAttempts = this.prune(this.addressHits.get(addressKey) ?? [], now);
		this.store(this.accountHits, accountKey, accountAttempts);
		this.store(this.addressHits, addressKey, addressAttempts);
		if (this.accountHits.size + this.addressHits.size > 2048) this.sweep(now);
		const accountBlocked = accountAttempts.length >= ACCOUNT_LIMIT;
		const addressBlocked = addressAttempts.length >= ADDRESS_LIMIT;
		if (accountBlocked || addressBlocked) {
			// 账号与地址可能同时命中，取两者中解锁更晚的那个，避免客户端提前重试。
			const retry = Math.max(
				accountBlocked ? this.retryAfter(accountAttempts, ACCOUNT_LIMIT, now) : 0,
				addressBlocked ? this.retryAfter(addressAttempts, ADDRESS_LIMIT, now) : 0,
			);
			return { allowed: false, retryAfterSeconds: retry };
		}
		return { allowed: true };
	}

	fail(scope: string, ip: string, account: string) {
		const now = this.now();
		const accountKey = this.accountKey(scope, ip, account);
		const addressKey = this.addressKey(scope, ip);
		this.accountHits.set(accountKey, [...this.prune(this.accountHits.get(accountKey) ?? [], now), now]);
		this.addressHits.set(addressKey, [...this.prune(this.addressHits.get(addressKey) ?? [], now), now]);
	}

	succeed(scope: string, ip: string, account: string) {
		this.accountHits.delete(this.accountKey(scope, ip, account));
	}

	private accountKey(scope: string, ip: string, account: string) {
		return `${scope}\n${ip.trim() || "unknown"}\n${account.trim().toLowerCase() || "unknown"}`;
	}

	private addressKey(scope: string, ip: string) {
		return `${scope}\n${ip.trim() || "unknown"}`;
	}

	private store(map: Map<string, number[]>, key: string, hits: number[]) {
		if (hits.length) map.set(key, hits);
		else map.delete(key);
	}

	private sweep(now: number) {
		for (const map of [this.accountHits, this.addressHits]) {
			for (const [key, hits] of map) {
				const kept = this.prune(hits, now);
				if (kept.length) map.set(key, kept);
				else map.delete(key);
			}
		}
	}

	private prune(hits: number[], now: number) {
		return hits.filter((at) => now - at < WINDOW_MS);
	}

	/**
	 * 解锁条件是窗口内剩余次数小于 limit，也就是最前面 hits.length - limit + 1 条
	 * 失败记录都滑出窗口；这批记录里最后过期的是 hits[hits.length - limit]。
	 */
	private retryAfter(hits: number[], limit: number, now: number) {
		const index = Math.max(0, hits.length - limit);
		const target = hits[index] ?? now;
		return Math.max(1, Math.ceil((WINDOW_MS - (now - target)) / 1000));
	}
}

export const loginGate = new LoginThrottle();
