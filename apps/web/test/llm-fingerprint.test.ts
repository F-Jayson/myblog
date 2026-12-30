import test from "node:test";
import assert from "node:assert/strict";
import {
	API_FORMAT_OPTIONS,
	LLM_FINGERPRINT_PRESETS,
	MANUAL_DEFAULT_EXPECTED,
	buildManualOutputs,
	candidateBarPercent,
	countIntegerTokens,
	createManualDrafts,
	decisionCopy,
	describeRoundError,
	formatBuiltAt,
	formatElapsed,
	formatProbability,
	formatScore,
	minimumValidNumbers,
	sampleStateCopy,
	type LlmFingerprintResultItem,
} from "../src/llmFingerprint.ts";

test("manual drafts start as three blank replies with the default expected count", () => {
	const drafts = createManualDrafts();
	assert.equal(drafts.length, 3);
	assert.equal(MANUAL_DEFAULT_EXPECTED, 300);
	assert.deepEqual(drafts.map((draft) => draft.text), ["", "", ""]);
	assert.equal(new Set(drafts.map((draft) => draft.id)).size, 3);
	for (const draft of drafts) assert.equal(draft.expectedCount, 300);
});

test("manual output builder filters blank replies and keeps the remaining order", () => {
	const result = buildManualOutputs([
		{ id: "a", text: "   ", expectedCount: 300 },
		{ id: "b", text: "1 2 3", expectedCount: 300 },
		{ id: "c", text: "4 5 6", expectedCount: 80 },
	]);
	assert.equal(result.error, null);
	assert.deepEqual(result.outputs, [
		{ text: "1 2 3", expectedCount: 300 },
		{ text: "4 5 6", expectedCount: 80 },
	]);
});

test("manual output builder rejects empty input, too many replies, oversized text and invalid counts", () => {
	assert.match(buildManualOutputs(createManualDrafts()).error ?? "", /至少粘贴一条/);
	assert.match(buildManualOutputs([1, 2, 3, 4].map((id) => ({ id: String(id), text: "1 2 3", expectedCount: 300 }))).error ?? "", /最多评分 3 条/);
	assert.match(buildManualOutputs([{ id: "a", text: "x".repeat(200_001), expectedCount: 300 }]).error ?? "", /200,000/);
	for (const expectedCount of [0, 1001, 1.5, Number.NaN]) {
		assert.match(buildManualOutputs([{ id: "a", text: "1 2 3", expectedCount }]).error ?? "", /1–1000/);
	}
	assert.equal(buildManualOutputs([{ id: "a", text: "x".repeat(200_000), expectedCount: 1000 }]).error, null);
});

test("countIntegerTokens counts digit runs for the draft hint", () => {
	assert.equal(countIntegerTokens(""), 0);
	assert.equal(countIntegerTokens("12, 34，56"), 3);
	assert.equal(countIntegerTokens("没有数字"), 0);
});

test("minimumValidNumbers mirrors the SDK validity threshold", () => {
	assert.equal(minimumValidNumbers(300), 165);
	assert.equal(minimumValidNumbers(80), 80);
	assert.equal(minimumValidNumbers(100), 80);
	assert.equal(minimumValidNumbers(1000), 550);
	assert.equal(minimumValidNumbers(0), 0);
});

test("formatting helpers never present missing scores as numbers", () => {
	assert.equal(formatProbability(null), "—");
	assert.equal(formatProbability(undefined), "—");
	assert.equal(formatProbability(Number.NaN), "—");
	assert.equal(formatProbability(0.1234), "12.3%");
	assert.equal(formatProbability(1.2), "100.0%");
	assert.equal(formatScore(null), "—");
	assert.equal(formatScore(-0.5), "-0.500");
	assert.equal(formatScore(2), "2.000");
	assert.equal(formatBuiltAt("2026-12-30T05:56:00.421Z"), "2026-12-30 05:56 UTC");
	assert.equal(formatBuiltAt(null), "尚未加载");
	assert.equal(formatBuiltAt("not-a-date"), "not-a-date");
	assert.equal(formatElapsed(0), "0 秒");
	assert.equal(formatElapsed(59.9), "59 秒");
	assert.equal(formatElapsed(60), "1 分 00 秒");
	assert.equal(formatElapsed(125), "2 分 05 秒");
});

test("decision copy distinguishes a calibrated match from an uncalibrated candidate ranking", () => {
	assert.equal(decisionCopy("scored").tone, "good");
	assert.match(decisionCopy("scored").description, /闭集/);
	assert.equal(decisionCopy("partial").tone, "warn");
	assert.match(decisionCopy("partial").description, /不计算/);
	assert.equal(decisionCopy("unscorable").tone, "neutral");
	assert.equal(decisionCopy("not_model").tone, "bad");
	assert.match(decisionCopy("not_model").description, /未生成排名/);
});

test("candidate bars use calibrated probability only when present", () => {
	const results: LlmFingerprintResultItem[] = [
		{ model: "a", display_name: "A", family: "f", family_name: "F", score: -3, probability: 0.72 },
		{ model: "b", display_name: "B", family: "f", family_name: "F", score: 0.4, probability: null },
		{ model: "c", display_name: "C", family: "f", family_name: "F", score: 2.4, probability: null },
	];
	assert.equal(candidateBarPercent(results[0]!, results), 72);
	assert.ok(candidateBarPercent(results[1]!, results) >= 6);
	assert.equal(candidateBarPercent(results[2]!, results), 100);
	assert.equal(candidateBarPercent({ ...results[1]!, score: 0.4 }, [results[1]!, { ...results[1]!, score: 0.4 }]), 100);
	assert.equal(candidateBarPercent({ ...results[1]!, score: Number.NaN }, results), 0);
});

test("sample states and round errors are explained in Chinese", () => {
	assert.equal(sampleStateCopy("complete"), "完成");
	assert.equal(sampleStateCopy("streaming"), "生成中");
	assert.equal(sampleStateCopy("cancelled"), "已取消");
	assert.match(describeRoundError("No valid samples. This round cannot be scored.") ?? "", /没有有效样本/);
	assert.match(describeRoundError("Cancelled. This round was not scored.") ?? "", /已取消/);
	assert.match(describeRoundError("Strict mode requires 3/3 successful samples") ?? "", /严格模式/);
	assert.match(describeRoundError("Scoring failed. Check that the reference bank and detector files are valid.") ?? "", /评分失败/);
	assert.match(describeRoundError("upstream returned 401") ?? "", /本轮检测未完成：upstream returned 401/);
	assert.equal(describeRoundError("   "), null);
	assert.equal(describeRoundError(null), null);
});

test("provider presets expose valid API formats and a custom option", () => {
	const validApis = new Set(API_FORMAT_OPTIONS.map((option) => option.value));
	assert.equal(new Set(LLM_FINGERPRINT_PRESETS.map((preset) => preset.id)).size, LLM_FINGERPRINT_PRESETS.length);
	assert.equal(LLM_FINGERPRINT_PRESETS[0]?.id, "openrouter");
	for (const preset of LLM_FINGERPRINT_PRESETS) {
		assert.ok(validApis.has(preset.api));
		if (preset.id === "custom") {
			assert.equal(preset.baseUrl, "");
			assert.equal(preset.models.length, 0);
		} else {
			assert.match(preset.baseUrl, /^https:\/\//);
			assert.ok(preset.models.length > 0);
		}
	}
});
