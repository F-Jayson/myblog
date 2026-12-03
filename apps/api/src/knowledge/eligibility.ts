import { KB_DEFAULTS } from "./constants.js";
import type { EntitlementStatus } from "./types.js";

/**
 * 判断注册时间是否严格超过 KB_DEFAULTS.AGE_REQUIREMENT_MS（当前为 14 × 24 小时）
 * 严禁使用整数天数或 >= N 天替代
 */
export function isRegistrationAgeQualified(createdAt: Date | string | number, now = new Date()): boolean {
	// 不能用 typeof === "object" 判 Date：`typeof null` 也是 "object"，
	// 注册时间为 null 时会走进 createdAt.getTime() 抛 TypeError 而不是按未达标处理
	if (createdAt === null || createdAt === undefined) return false;
	const createdMs = createdAt instanceof Date ? createdAt.getTime() : new Date(createdAt).getTime();
	if (Number.isNaN(createdMs)) return false;
	const diffMs = now.getTime() - createdMs;
	return diffMs > KB_DEFAULTS.AGE_REQUIREMENT_MS;
}

/**
 * 100 分制透明活跃分算法
 * score = round(50 * min(D/15, 1) + 35 * min(U/60, 1) + 15 * (W/4))
 */
export function calculateActivityScore(d: number, u: number, w: number): number {
	const dPart = 50 * Math.min(Math.max(0, d) / 15, 1);
	const uPart = 35 * Math.min(Math.max(0, u) / 60, 1);
	const wPart = 15 * (Math.min(Math.max(0, w), 4) / 4);
	return Math.round(dPart + uPart + wPart);
}

/**
 * 活跃达标综合判断：score >= SCORE_PASS_THRESHOLD 且 D >= MIN_LOGIN_DAYS_D
 * 且 S >= MIN_SERVICE_DAYS_S 且 W >= MIN_TIME_WINDOWS_W
 */
export function isActivityQualified(score: number, d: number, s: number, w: number): boolean {
	return score >= KB_DEFAULTS.SCORE_PASS_THRESHOLD &&
		d >= KB_DEFAULTS.MIN_LOGIN_DAYS_D &&
		s >= KB_DEFAULTS.MIN_SERVICE_DAYS_S &&
		w >= KB_DEFAULTS.MIN_TIME_WINDOWS_W;
}

/**
 * 计算给定日期相对于截至日期的窗口段位 (偏移 0-6 天: 段0, 7-13 天: 段1, 14-20 天: 段2, 21-29 天: 段3)
 */
export function getWindowIndexForDayOffset(dayOffsetFromCutoff: number): number | null {
	if (dayOffsetFromCutoff >= 0 && dayOffsetFromCutoff < 7) return 0;
	if (dayOffsetFromCutoff >= 7 && dayOffsetFromCutoff < 14) return 1;
	if (dayOffsetFromCutoff >= 14 && dayOffsetFromCutoff < 21) return 2;
	if (dayOffsetFromCutoff >= 21 && dayOffsetFromCutoff < 30) return 3;
	return null;
}

/**
 * 获取当前已完成的最新 UTC 昨天日期字符串 (YYYY-MM-DD)
 */
export function getCutoffUtcDate(now = new Date()): string {
	const yesterday = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - 1));
	return yesterday.toISOString().slice(0, 10);
}

/**
 * 获取今天的 UTC 日期字符串 (YYYY-MM-DD)
 */
export function getTodayUtcDate(now = new Date()): string {
	return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())).toISOString().slice(0, 10);
}

/**
 * 计算纯内存/单元测试中的状态转换机
 */
export function computeEntitlementStatus(params: {
	isSuspended: boolean;
	isAgeQualified: boolean;
	isActivityQualified: boolean;
	activatedAt: Date | string | null;
	graceStartedAt: Date | string | null;
	now?: Date;
}): { status: EntitlementStatus; graceStartedAt: Date | string | null } {
	const now = params.now ?? new Date();

	if (params.isSuspended) {
		return { status: "suspended", graceStartedAt: params.graceStartedAt };
	}

	const isOverallQualified = params.isAgeQualified && params.isActivityQualified;

	// 已激活用户的状态流转
	if (params.activatedAt) {
		if (isOverallQualified) {
			// 恢复达标，自动回到 active，重置宽限时间
			return { status: "active", graceStartedAt: null };
		}
		// 跌落活跃度，计算宽限期
		let graceStart = params.graceStartedAt;
		if (!graceStart) {
			graceStart = now.toISOString();
		}
		const graceStartMs = graceStart instanceof Date ? graceStart.getTime() : new Date(graceStart).getTime();
		// grace_started_at 解析失败（脏数据 / 手工改库）时不能当成「宽限已过期」，
		// 否则刚跌落的用户会被直接判成 read_only，宽限期凭空消失。此时按「从现在起算」重置。
		if (Number.isNaN(graceStartMs)) {
			graceStart = now.toISOString();
			return { status: "grace", graceStartedAt: graceStart };
		}
		const graceElapsed = now.getTime() - graceStartMs;

		if (graceElapsed <= KB_DEFAULTS.GRACE_PERIOD_MS) {
			return { status: "grace", graceStartedAt: graceStart };
		}
		return { status: "read_only", graceStartedAt: graceStart };
	}

	// 尚未激活的用户（未创建过自己的知识库）
	if (isOverallQualified) {
		return { status: "eligible", graceStartedAt: null };
	}

	// 尚未激活且不达标，或者纯协作者跌落，直接 locked，不享受宽限
	return { status: "locked", graceStartedAt: null };
}

/**
 * 生成缺少条件解释文本列表
 */
export function generateMissingConditions(params: {
	isAgeQualified: boolean;
	ageMs: number;
	score: number;
	d: number;
	s: number;
	w: number;
}): string[] {
	const missing: string[] = [];
	if (!params.isAgeQualified) {
		const requiredAgeDays = Math.round(KB_DEFAULTS.AGE_REQUIREMENT_MS / (24 * 3600 * 1000));
		// ageMs 可能是 NaN（注册时间解析失败）。Math.max(1, NaN) 仍是 NaN，
		// 会直接拼出「还差约 NaN 天 / NaN 小时」，所以非有限数时只给门槛不给余量。
		if (!Number.isFinite(params.ageMs)) {
			missing.push(`注册时间未达严格 ${requiredAgeDays} 天门槛`);
		} else {
			const remainingHours = Math.max(1, Math.ceil((KB_DEFAULTS.AGE_REQUIREMENT_MS - params.ageMs) / (3600 * 1000)));
			const remainingDays = Math.ceil(remainingHours / 24);
			missing.push(`注册时间未达严格 ${requiredAgeDays} 天门槛（还差约 ${remainingDays} 天 / ${remainingHours} 小时）`);
		}
	}
	if (params.score < KB_DEFAULTS.SCORE_PASS_THRESHOLD) {
		missing.push(`活跃综合评分未达 ${KB_DEFAULTS.SCORE_PASS_THRESHOLD} 分（当前 ${params.score} 分）`);
	}
	if (params.d < KB_DEFAULTS.MIN_LOGIN_DAYS_D) {
		missing.push(`近 ${KB_DEFAULTS.ACTIVITY_WINDOW_DAYS} 个自然日有效登录天数不足 ${KB_DEFAULTS.MIN_LOGIN_DAYS_D} 天（当前 ${params.d} 天）`);
	}
	if (params.s < KB_DEFAULTS.MIN_SERVICE_DAYS_S) {
		missing.push(`近 ${KB_DEFAULTS.ACTIVITY_WINDOW_DAYS} 个自然日有效服务使用天数不足 ${KB_DEFAULTS.MIN_SERVICE_DAYS_S} 天（当前 ${params.s} 天）`);
	}
	if (params.w < KB_DEFAULTS.MIN_TIME_WINDOWS_W) {
		missing.push(`近 ${KB_DEFAULTS.ACTIVITY_WINDOW_DAYS} 天活跃时间分布段不足 ${KB_DEFAULTS.MIN_TIME_WINDOWS_W} 段（当前覆盖 ${params.w} 段）`);
	}
	return missing;
}
