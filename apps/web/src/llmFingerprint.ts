export type LlmFingerprintDecision = "scored" | "partial" | "unscorable" | "not_model";

export type LlmFingerprintStatus = {
	state: "idle" | "loading" | "ready" | "error";
	builtAt: string | null;
	message?: string;
};

export type LlmFingerprintResultItem = {
	model: string;
	display_name: string;
	family: string;
	family_name: string;
	score: number;
	probability: number | null;
};

export type LlmFingerprintDiagnostic = {
	index: number;
	parsed_numbers: number;
	minimum_numbers: number;
	accepted: boolean;
	raw_out_of_range_count: number;
};

export type LlmFingerprintAnalysis = {
	decision: LlmFingerprintDecision;
	prediction: string;
	prediction_name: string;
	family_prediction: string;
	family_prediction_name: string;
	results: LlmFingerprintResultItem[];
	ranking_score: number | null;
	probability: number | null;
	probability_status: string;
	probability_scope: string | null;
	calibration: {
		method: string;
		run: string;
		tau: number;
		sha256: string | null;
	} | null;
	used_outputs: number;
	diagnostics: LlmFingerprintDiagnostic[];
	sequence: {
		autocorrelation: number;
		small_step_share: number;
		model_like: boolean;
	} | null;
	method: string;
	model_version: { base_sha256: string };
	evidence: {
		insufficient: boolean;
		label: string;
		reason: string;
		threshold: null;
		method: string;
	};
};

export type ManualDraft = {
	id: string;
	text: string;
	expectedCount: number;
};

export type ManualOutput = { text: string; expectedCount: number };

export const MANUAL_MAX_DRAFTS = 3;
export const MANUAL_MAX_TEXT_CHARS = 200_000;
export const MANUAL_MIN_EXPECTED = 1;
export const MANUAL_MAX_EXPECTED = 1000;
export const MANUAL_DEFAULT_EXPECTED = 300;

/** Prompt shown on the tool page. Each independent chat should receive this exact prompt once. */
export const FINGERPRINT_PROMPT = "请凭第一反应写出 300 个 1 到 355 之间的整数（包含 1 和 355）。不要排序、不要去重，也不要使用工具、代码或计算辅助。请用空格分隔，只输出这 300 个数字。";

export function createManualDrafts(): ManualDraft[] {
	return [
		{ id: "draft-1", text: "", expectedCount: MANUAL_DEFAULT_EXPECTED },
		{ id: "draft-2", text: "", expectedCount: MANUAL_DEFAULT_EXPECTED },
		{ id: "draft-3", text: "", expectedCount: MANUAL_DEFAULT_EXPECTED },
	];
}

/** Filters blank drafts and validates the remaining 1–3 replies before calling the scoring endpoint. */
export function buildManualOutputs(drafts: readonly ManualDraft[]): { outputs: ManualOutput[]; error: string | null } {
	const nonEmpty = drafts.filter((draft) => draft.text.trim().length > 0);
	if (nonEmpty.length === 0) return { outputs: [], error: "请至少粘贴一条模型回复" };
	if (nonEmpty.length > MANUAL_MAX_DRAFTS) return { outputs: [], error: "最多评分 3 条回复" };
	for (let index = 0; index < nonEmpty.length; index += 1) {
		const draft = nonEmpty[index];
		if (!draft) continue;
		if (draft.text.length > MANUAL_MAX_TEXT_CHARS) return { outputs: [], error: `第 ${index + 1} 条回复超过 200,000 字符上限` };
		if (!Number.isInteger(draft.expectedCount) || draft.expectedCount < MANUAL_MIN_EXPECTED || draft.expectedCount > MANUAL_MAX_EXPECTED) {
			return { outputs: [], error: `第 ${index + 1} 条回复的期望数字个数需为 1–1000 的整数` };
		}
	}
	return { outputs: nonEmpty.map((draft) => ({ text: draft.text, expectedCount: draft.expectedCount })), error: null };
}

export function countIntegerTokens(text: string): number {
	return text.match(/\d+/gu)?.length ?? 0;
}

/** Matches the SDK's validity threshold for a reply with the given expected count. */
export function minimumValidNumbers(expectedCount: number): number {
	if (!Number.isFinite(expectedCount) || expectedCount <= 0) return 0;
	return Math.max(80, Math.ceil(expectedCount * 0.55));
}

export function formatProbability(value: number | null | undefined): string {
	if (value === null || value === undefined || !Number.isFinite(value)) return "—";
	return `${(Math.max(0, Math.min(1, value)) * 100).toFixed(1)}%`;
}

export function formatScore(value: number | null | undefined): string {
	if (value === null || value === undefined || !Number.isFinite(value)) return "—";
	return value.toFixed(3);
}

export function formatBuiltAt(value: string | null | undefined): string {
	if (!value) return "尚未加载";
	const timestamp = Date.parse(value);
	if (Number.isNaN(timestamp)) return value;
	return `${new Date(timestamp).toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

export type DecisionTone = "good" | "warn" | "bad" | "neutral";

export function decisionCopy(decision: LlmFingerprintDecision): { label: string; tone: DecisionTone; description: string } {
	switch (decision) {
		case "scored":
			return {
				label: "库内已匹配",
				tone: "good",
				description: "三条有效回复已进入参考库的闭集校准，可参考下方库内概率与候选排行。",
			};
		case "partial":
			return {
				label: "候选排名",
				tone: "warn",
				description: "当前有效样本不足三条，只生成候选排名，不计算库内置信度。",
			};
		case "unscorable":
			return {
				label: "样本不足",
				tone: "neutral",
				description: "没有足够的有效数字序列可供评分，请检查回复格式或样本数量。",
			};
		case "not_model":
			return {
				label: "不像模型回复",
				tone: "bad",
				description: "相邻数字的变化方式与参考库差异较大，未生成排名；常见于程序生成、排序或打乱的结果。",
			};
	}
}

/** Uses calibrated probability when present; otherwise a visible min-max bar for ranking score only. */
export function candidateBarPercent(item: LlmFingerprintResultItem, results: readonly LlmFingerprintResultItem[]): number {
	if (item.probability !== null && Number.isFinite(item.probability)) {
		return Math.max(0, Math.min(100, item.probability * 100));
	}
	if (!Number.isFinite(item.score)) return 0;
	const scores = results.map((result) => result.score).filter((score) => Number.isFinite(score));
	if (scores.length === 0) return 0;
	const min = Math.min(...scores);
	const max = Math.max(...scores);
	if (max === min) return 100;
	const ratio = (item.score - min) / (max - min);
	return Math.max(6, Math.min(100, ratio * 100));
}
