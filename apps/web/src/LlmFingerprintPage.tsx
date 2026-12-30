import {
	ChevronDown,
	ChevronUp,
	CircleAlert,
	CircleCheck,
	Clock3,
	ClipboardPaste,
	Database,
	Eye,
	EyeOff,
	Info,
	KeyRound,
	LoaderCircle,
	LockKeyhole,
	Play,
	RefreshCw,
	ScanSearch,
	ShieldCheck,
	SlidersHorizontal,
	Square,
	Trash2,
	TriangleAlert,
	WandSparkles,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import {
	LlmFingerprintApiError,
	detectLlmFingerprint,
	getLlmFingerprintStatus,
	scoreLlmFingerprint,
} from "./api";
import {
	API_FORMAT_OPTIONS,
	LLM_FINGERPRINT_PRESETS,
	MANUAL_MAX_EXPECTED,
	MANUAL_MAX_TEXT_CHARS,
	MANUAL_MIN_EXPECTED,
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
	type DecisionTone,
	type LlmFingerprintAnalysis,
	type LlmFingerprintApi,
	type LlmFingerprintDetectResult,
	type LlmFingerprintSample,
	type LlmFingerprintServiceTier,
	type LlmFingerprintStatus,
	type ManualDraft,
} from "./llmFingerprint";

const DEFAULT_PRESET = LLM_FINGERPRINT_PRESETS[0]!;
const COUNT_OPTIONS = [1, 2, 3];
const PARALLEL_OPTIONS = [1, 2, 3];
const TIMEOUT_OPTIONS = [30, 60, 120, 180, 300];
const SERVICE_TIER_OPTIONS: { value: "" | LlmFingerprintServiceTier; label: string }[] = [
	{ value: "", label: "默认（不指定）" },
	{ value: "flex", label: "flex · 更低成本" },
	{ value: "default", label: "default" },
	{ value: "fast", label: "fast · 更快" },
	{ value: "ultrafast", label: "ultrafast · 最快" },
];

function messageOf(error: unknown, fallback: string): string {
	return error instanceof Error && error.message.trim() ? error.message : fallback;
}

function isUnavailable(error: unknown): boolean {
	return error instanceof LlmFingerprintApiError && (error.status === 503 || error.code.includes("UNAVAILABLE"));
}

function validateBaseUrl(value: string): string | null {
	if (!value) return "请填写接口地址";
	try {
		const url = new URL(value);
		if (url.protocol !== "https:") return "接口地址必须使用 HTTPS";
		if (url.username || url.password) return "接口地址不能包含用户名或密码";
		if (url.search || url.hash) return "接口地址不能包含查询参数或片段";
	} catch {
		return "接口地址格式不正确，请填写完整的 HTTPS 地址";
	}
	return null;
}

function detectPhase(elapsedSeconds: number): string {
	if (elapsedSeconds < 8) return "正在校验接口地址并建立安全连接…";
	if (elapsedSeconds < 40) return "模型正在生成数字序列…";
	if (elapsedSeconds < 90) return "仍在等待模型完成回复…";
	return "上游响应较慢，仍在等待；可以继续等待，或取消本次检测。";
}

function DecisionIcon({ tone }: { tone: DecisionTone }) {
	if (tone === "good") return <CircleCheck size={15} />;
	if (tone === "bad") return <CircleAlert size={15} />;
	if (tone === "warn") return <TriangleAlert size={15} />;
	return <Info size={15} />;
}

function AnalysisResult({ analysis }: { analysis: LlmFingerprintAnalysis }) {
	const [showAll, setShowAll] = useState(false);
	const copy = decisionCopy(analysis.decision);
	const hasRanking = (analysis.decision === "scored" || analysis.decision === "partial") && analysis.results.length > 0;
	const top = analysis.results[0];
	const title = top?.display_name || analysis.prediction_name || "未命名候选";
	const hasProbability = analysis.probability !== null && Number.isFinite(analysis.probability);
	const visibleResults = showAll ? analysis.results : analysis.results.slice(0, 6);
	const footnote = analysis.decision === "scored"
		? "库内概率只在参考库已收录的模型之间做闭集归一化；排名分数用于候选排序，不是概率。"
		: analysis.decision === "partial"
			? "有效样本不足 3 条，因此只有候选排名，没有库内置信度。"
			: analysis.decision === "unscorable"
				? "至少需要一条包含足够多有效整数的回复；三条有效回复才会计算库内概率。"
				: "检测到的相邻数字变化方式与参考模型差异较大，未进入候选排行。";

	return <section className={`fp-result fp-tone-${copy.tone}`} aria-live="polite">
		<div className="fp-result-head">
			<span className={`fp-decision-badge is-${copy.tone}`}><DecisionIcon tone={copy.tone} />{copy.label}</span>
			<span className="fp-result-note">参考库排名 · 非真实性证明</span>
		</div>
		<div className="fp-result-hero">
			<div className="fp-result-main">
				<span className="fp-result-kicker">{hasRanking ? (analysis.decision === "scored" ? "最相似的参考模型" : "候选排名第一") : "判定结果"}</span>
				<h3>{hasRanking ? title : copy.label}</h3>
				{hasRanking && analysis.prediction ? <code className="fp-prediction-id">{analysis.prediction}</code> : null}
				{hasRanking && analysis.family_prediction_name ? <span className="fp-family">模型家族：{analysis.family_prediction_name}</span> : null}
				<p className="fp-result-desc">{copy.description}</p>
			</div>
			<div className="fp-result-stats">
				<div className="fp-stat">
					<span>有效样本</span>
					<strong>{analysis.used_outputs}<small>/3</small></strong>
				</div>
				<div className="fp-stat">
					<span>库内概率</span>
					<strong>{hasProbability ? formatProbability(analysis.probability) : "—"}</strong>
				</div>
				<div className="fp-stat">
					<span>排名分数</span>
					<strong>{formatScore(analysis.ranking_score)}</strong>
				</div>
			</div>
		</div>
		<p className="fp-result-footnote">{footnote}</p>

		{analysis.results.length > 0 ? <div className="fp-ranking">
			<div className="fp-section-head">
				<h4>候选排行</h4>
				<span>{analysis.decision === "scored" ? "库内闭集概率" : "按匹配分相对展示，不是置信度"}</span>
			</div>
			<ol className="fp-ranking-list">
				{visibleResults.map((item, index) => {
					const probability = item.probability !== null && Number.isFinite(item.probability) ? formatProbability(item.probability) : null;
					return <li className="fp-rank-item" key={item.model}>
						<span className="fp-rank-no">{index + 1}</span>
						<div className="fp-rank-copy">
							<div className="fp-rank-name">
								<strong>{item.display_name}</strong>
								{item.family_name ? <span className="fp-rank-family">{item.family_name}</span> : null}
							</div>
							{item.model !== item.display_name ? <code>{item.model}</code> : null}
							<div className="fp-rank-bar" aria-hidden="true"><i style={{ width: `${candidateBarPercent(item, analysis.results)}%` }} /></div>
						</div>
						<div className="fp-rank-value">
							<strong>{probability ?? formatScore(item.score)}</strong>
							<span>{probability ? "库内概率" : "匹配分"}</span>
						</div>
					</li>;
				})}
			</ol>
			{analysis.results.length > 6 ? <button type="button" className="fp-text-button" onClick={() => setShowAll((value) => !value)}>
				{showAll ? <>收起候选<ChevronUp size={14} /></> : <>展开全部 {analysis.results.length} 个候选<ChevronDown size={14} /></>}
			</button> : null}
		</div> : null}

		{analysis.diagnostics.length > 0 ? <div className="fp-diagnostics">
			<div className="fp-section-head">
				<h4>样本诊断</h4>
				<span>每条回复解析到的有效整数</span>
			</div>
			<div className="fp-diag-grid">
				{analysis.diagnostics.map((diagnostic) => <div className={`fp-diag ${diagnostic.accepted ? "is-ok" : "is-bad"}`} key={diagnostic.index}>
					<div className="fp-diag-head">
						<strong>回复 {diagnostic.index + 1}</strong>
						<span>{diagnostic.accepted ? "有效" : "未采用"}</span>
					</div>
					<p><b>{diagnostic.parsed_numbers}</b> 个整数 · 至少需要 {diagnostic.minimum_numbers} 个</p>
					{diagnostic.raw_out_of_range_count > 0 ? <small>另有 {diagnostic.raw_out_of_range_count} 个整数超出 1–355 范围</small> : null}
				</div>)}
			</div>
		</div> : null}

		<div className="fp-result-meta">
			<span>评分方法：{analysis.method}</span>
			<span>指纹库标识：{analysis.model_version.base_sha256.slice(0, 12)}…</span>
		</div>
	</section>;
}

function SampleList({ samples }: { samples: LlmFingerprintSample[] }) {
	if (samples.length === 0) return null;
	return <div className="fp-samples">
		<div className="fp-section-head">
			<h4>本轮样本</h4>
			<span>共 {samples.length} 条</span>
		</div>
		<div className="fp-sample-grid">
			{samples.map((sample, index) => {
				const raw = sample.raw_text || sample.text;
				const sampleError = describeRoundError(sample.error);
				return <article className={`fp-sample is-${sample.state}`} key={index}>
					<header>
						<strong>样本 {index + 1}</strong>
						<span className="fp-sample-state">{sampleStateCopy(sample.state)}</span>
					</header>
					<div className="fp-sample-meta">
						<span>{sample.count} / {sample.expected_count} 个整数</span>
						{sample.first_byte_ms !== null ? <span>首字节 {sample.first_byte_ms} ms</span> : null}
						{sample.response_model ? <span>{sample.response_model}</span> : null}
					</div>
					{sampleError ? <p className="fp-sample-error"><CircleAlert size={14} /><span>{sampleError}</span></p> : null}
					{raw ? <details className="fp-raw">
						<summary>查看回复内容</summary>
						<pre>{raw}</pre>
					</details> : null}
				</article>;
			})}
		</div>
	</div>;
}

function DetectResultView({ result }: { result: LlmFingerprintDetectResult }) {
	const roundError = describeRoundError(result.error);
	return <div className="fp-detection-result">
		{roundError ? <div className="fp-alert is-warn" role="status"><TriangleAlert size={16} /><span>{roundError}</span></div> : null}
		{result.analysis ? <AnalysisResult analysis={result.analysis} /> : null}
		{!result.analysis && !roundError ? <div className="fp-empty-inline">本轮没有返回可展示的分析结果。</div> : null}
		<SampleList samples={result.samples} />
	</div>;
}

export default function LlmFingerprintPage() {
	const [tab, setTab] = useState<"api" | "manual">("api");
	const [status, setStatus] = useState<LlmFingerprintStatus | null>(null);
	const [statusError, setStatusError] = useState<string | null>(null);

	const refreshStatus = useCallback(async () => {
		try {
			const next = await getLlmFingerprintStatus();
			setStatus(next);
			setStatusError(null);
		} catch (error) {
			setStatusError(messageOf(error, "无法连接指纹检测服务"));
		}
	}, []);

	useEffect(() => {
		void refreshStatus();
	}, [refreshStatus]);

	const statusState = status?.state;
	useEffect(() => {
		if (statusState !== "idle" && statusState !== "loading" && statusState !== "error") return;
		const timer = window.setInterval(() => { void refreshStatus(); }, statusState === "error" ? 3000 : 1200);
		return () => window.clearInterval(timer);
	}, [statusState, refreshStatus]);

	/* ---------- API 检测 ---------- */
	const [presetId, setPresetId] = useState(DEFAULT_PRESET.id);
	const [baseUrl, setBaseUrl] = useState(DEFAULT_PRESET.baseUrl);
	const [modelInput, setModelInput] = useState(DEFAULT_PRESET.models[0] ?? "");
	const [api, setApi] = useState<LlmFingerprintApi>(DEFAULT_PRESET.api);
	const [apiKey, setApiKey] = useState("");
	const [showKey, setShowKey] = useState(false);
	const [advancedOpen, setAdvancedOpen] = useState(false);
	const [effort, setEffort] = useState("");
	const [serviceTier, setServiceTier] = useState<"" | LlmFingerprintServiceTier>("");
	const [stream, setStream] = useState(true);
	const [strict, setStrict] = useState(false);
	const [count, setCount] = useState(3);
	const [parallel, setParallel] = useState(3);
	const [timeout, setTimeoutSeconds] = useState(120);
	const [apiRunning, setApiRunning] = useState(false);
	const [apiElapsed, setApiElapsed] = useState(0);
	const [apiResult, setApiResult] = useState<LlmFingerprintDetectResult | null>(null);
	const [apiError, setApiError] = useState<string | null>(null);
	const [apiNotice, setApiNotice] = useState<string | null>(null);
	const apiAbortRef = useRef<AbortController | null>(null);
	const preset = LLM_FINGERPRINT_PRESETS.find((item) => item.id === presetId);

	useEffect(() => {
		if (!apiRunning) return;
		const startedAt = Date.now();
		setApiElapsed(0);
		const timer = window.setInterval(() => setApiElapsed(Math.floor((Date.now() - startedAt) / 1000)), 1000);
		return () => window.clearInterval(timer);
	}, [apiRunning]);

	useEffect(() => () => { apiAbortRef.current?.abort(); }, []);

	const handlePresetSelect = (id: string) => {
		const next = LLM_FINGERPRINT_PRESETS.find((item) => item.id === id);
		if (!next) return;
		setPresetId(next.id);
		setApiError(null);
		setApiNotice(null);
		if (next.id === "custom") return;
		setBaseUrl(next.baseUrl);
		setApi(next.api);
		setModelInput(next.models[0] ?? "");
	};

	const handleBaseUrlChange = (value: string) => {
		setBaseUrl(value);
		const matched = LLM_FINGERPRINT_PRESETS.find((item) => item.id !== "custom" && item.baseUrl === value);
		setPresetId(matched?.id ?? "custom");
	};

	const handleCountChange = (next: number) => {
		setCount(next);
		setParallel((current) => Math.min(current, next));
		if (next !== 3) setStrict(false);
	};

	const handleDetectSubmit = async (event: FormEvent<HTMLFormElement>) => {
		event.preventDefault();
		if (apiRunning) return;
		setApiError(null);
		setApiNotice(null);
		const normalizedBaseUrl = baseUrl.trim();
		const normalizedModel = modelInput.trim();
		const normalizedKey = apiKey.trim();
		const urlError = validateBaseUrl(normalizedBaseUrl);
		if (urlError) { setApiError(urlError); return; }
		if (!normalizedKey) { setApiError("请填写 API Key"); return; }
		if (!normalizedModel) { setApiError("请填写模型名称"); return; }

		const controller = new AbortController();
		apiAbortRef.current = controller;
		setApiResult(null);
		setApiRunning(true);
		try {
			const payload = {
				baseUrl: normalizedBaseUrl,
				apiKey: normalizedKey,
				model: normalizedModel,
				api,
				effort: effort.trim() || undefined,
				serviceTier: serviceTier || undefined,
				stream,
				strict: count === 3 && strict,
				count,
				parallel: Math.min(parallel, count),
				timeout,
			};
			const result = await detectLlmFingerprint(payload, { signal: controller.signal });
			setApiResult(result);
		} catch (error) {
			if (controller.signal.aborted) {
				setApiNotice("已取消本次检测，没有保存任何结果。");
			} else {
				setApiError(messageOf(error, "检测失败，请稍后重试"));
				if (isUnavailable(error)) void refreshStatus();
			}
		} finally {
			if (apiAbortRef.current === controller) apiAbortRef.current = null;
			setApiRunning(false);
		}
	};

	const cancelApi = () => {
		apiAbortRef.current?.abort();
	};

	/* ---------- 手动评分 ---------- */
	const [drafts, setDrafts] = useState<ManualDraft[]>(createManualDrafts);
	const [manualRunning, setManualRunning] = useState(false);
	const [manualResult, setManualResult] = useState<LlmFingerprintAnalysis | null>(null);
	const [manualError, setManualError] = useState<string | null>(null);
	const [manualStale, setManualStale] = useState(false);

	const updateDraft = (id: string, patch: Partial<Pick<ManualDraft, "text" | "expectedCount">>) => {
		setDrafts((current) => current.map((draft) => draft.id === id ? { ...draft, ...patch } : draft));
		setManualStale(true);
	};

	const handleManualSubmit = async (event: FormEvent<HTMLFormElement>) => {
		event.preventDefault();
		if (manualRunning) return;
		setManualError(null);
		const built = buildManualOutputs(drafts);
		if (built.error) {
			setManualError(built.error);
			return;
		}
		setManualRunning(true);
		setManualResult(null);
		setManualStale(false);
		try {
			const analysis = await scoreLlmFingerprint(built.outputs);
			setManualResult(analysis);
		} catch (error) {
			setManualError(messageOf(error, "评分失败，请稍后重试"));
			if (isUnavailable(error)) void refreshStatus();
		} finally {
			setManualRunning(false);
		}
	};

	const handleClearManual = () => {
		if (manualRunning) return;
		if (drafts.some((draft) => draft.text.trim().length > 0) && !window.confirm("确定清空三条回复和当前评分结果吗？")) return;
		setDrafts(createManualDrafts());
		setManualResult(null);
		setManualError(null);
		setManualStale(false);
	};

	const statusTone = status?.state === "ready" ? "ready" : status?.state === "error" ? "error" : "loading";
	const hasManualText = drafts.some((draft) => draft.text.trim().length > 0);

	return <section className="card content-card user-tool-page fp-page">
		<header className="user-tool-heading">
			<div>
				<span className="tool-eyebrow">DEV TOOLS · LLM FINGERPRINT</span>
				<h2><ScanSearch size={22} /> 大模型指纹检测</h2>
				<p>让模型生成一段随机整数序列，与本地参考指纹库比对，查看它最像哪些已收录的模型。</p>
			</div>
			<Link className="user-tool-link" to="/tools">返回列表</Link>
		</header>

		<div className={`fp-status is-${statusTone}`}>
			<span className="fp-status-icon">
				{statusTone === "loading" ? <LoaderCircle size={17} className="fp-spin" /> : statusTone === "ready" ? <Database size={17} /> : <CircleAlert size={17} />}
			</span>
			<div className="fp-status-copy">
				{statusTone === "ready" ? <>
					<strong>参考指纹库已就绪</strong>
					<span>数据版本 {formatBuiltAt(status?.builtAt)}</span>
				</> : statusTone === "error" ? <>
					<strong>参考指纹库加载失败</strong>
					<span>{status?.message ?? "请稍后重试"}</span>
				</> : <>
					<strong>{status?.state === "loading" ? "正在加载参考指纹库…" : "正在准备指纹检测服务…"}</strong>
					<span>首次使用需要下载约 7 MB 参考数据，之后会复用服务端缓存。</span>
				</>}
			</div>
			{statusTone === "error" ? <button type="button" className="fp-status-refresh" onClick={() => { void refreshStatus(); }}>
				<RefreshCw size={14} />重试
			</button> : null}
		</div>
		{statusError ? <p className="fp-status-error" role="status">状态查询失败：{statusError}</p> : null}

		<div className="fp-note">
			<Info size={16} />
			<p><strong>结果怎么读？</strong>本站只在参考库已收录的模型之间比较，结果仅供参考，不能单独用于判定模型真伪。三条有效回复才会给出库内闭集概率；不足三条时只有候选排名。</p>
		</div>

		<div className="fp-tabs" role="tablist" aria-label="检测方式">
			<button type="button" role="tab" id="fp-tab-api" aria-selected={tab === "api"} aria-controls="fp-panel-api" className={`fp-tab ${tab === "api" ? "is-active" : ""}`} onClick={() => setTab("api")}>
				<KeyRound size={17} />
				<span><strong>API 检测</strong><small>由本站后端调用你选择的模型</small></span>
			</button>
			<button type="button" role="tab" id="fp-tab-manual" aria-selected={tab === "manual"} aria-controls="fp-panel-manual" className={`fp-tab ${tab === "manual" ? "is-active" : ""}`} onClick={() => setTab("manual")}>
				<ClipboardPaste size={17} />
				<span><strong>手动评分</strong><small>粘贴 1–3 条已有回复</small></span>
			</button>
		</div>

		<div id="fp-panel-api" role="tabpanel" aria-labelledby="fp-tab-api" hidden={tab !== "api"} className="fp-panel">
			<form className="fp-form" onSubmit={handleDetectSubmit} autoComplete="off">
				<div className="fp-form-head">
					<div>
						<h3>选择服务商与模型</h3>
						<p>检测会向模型发送约 300 个整数的生成任务；模型需要支持流式文本输出，且接口可从公网访问。</p>
					</div>
					<span className="fp-pill"><ShieldCheck size={13} />仅公网 HTTPS 接口</span>
				</div>

				<div className="fp-presets" role="group" aria-label="服务商预设">
					{LLM_FINGERPRINT_PRESETS.map((item) => <button type="button" key={item.id} className={`fp-preset ${presetId === item.id ? "is-active" : ""}`} aria-pressed={presetId === item.id} onClick={() => handlePresetSelect(item.id)}>{item.label}</button>)}
				</div>

				<div className="fp-grid">
					<label className="fp-field fp-span-2">接口地址 Base URL
						<input className="fp-input" type="url" value={baseUrl} onChange={(event) => handleBaseUrlChange(event.target.value)} placeholder="https://api.openai.com/v1" required spellCheck={false} autoCapitalize="off" />
						<small>只允许公网 HTTPS 地址；服务端会先做 SSRF 校验，再转发请求。</small>
					</label>
					<label className="fp-field">模型 Model
						<input className="fp-input" list="fp-model-options" value={modelInput} onChange={(event) => setModelInput(event.target.value)} placeholder="例如 gpt-4o-mini" required spellCheck={false} autoCapitalize="off" />
						<datalist id="fp-model-options">
							{preset?.models.map((model) => <option value={model} key={model} />)}
						</datalist>
					</label>
					<label className="fp-field">API 协议
						<select className="fp-input" value={api} onChange={(event) => setApi(event.target.value as LlmFingerprintApi)}>
							{API_FORMAT_OPTIONS.map((option) => <option value={option.value} key={option.value}>{option.label}</option>)}
						</select>
					</label>
					<label className="fp-field fp-span-2">API Key
						<div className="fp-secret">
							<KeyRound size={15} />
							<input type={showKey ? "text" : "password"} value={apiKey} onChange={(event) => setApiKey(event.target.value)} placeholder="粘贴你自己的 API Key" autoComplete="new-password" spellCheck={false} required />
							<button type="button" className="fp-secret-toggle" onClick={() => setShowKey((value) => !value)} aria-label={showKey ? "隐藏 API Key" : "显示 API Key"} title={showKey ? "隐藏 API Key" : "显示 API Key"}>
								{showKey ? <EyeOff size={16} /> : <Eye size={16} />}
							</button>
						</div>
						<small>只随本次检测请求转发给所选服务商；本站不落库、不写日志、不回显。</small>
					</label>
				</div>

				<button type="button" className="fp-advanced-toggle" aria-expanded={advancedOpen} aria-controls="fp-advanced" onClick={() => setAdvancedOpen((value) => !value)}>
					<SlidersHorizontal size={15} />
					<span>高级选项</span>
					<small>{advancedOpen ? "收起" : "推理强度、并发、超时、严格模式"}</small>
					{advancedOpen ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
				</button>

				{advancedOpen ? <div id="fp-advanced" className="fp-advanced">
					<label className="fp-field">推理强度 Effort
						<input className="fp-input" value={effort} onChange={(event) => setEffort(event.target.value)} placeholder="留空使用默认，如 low / medium / high" spellCheck={false} />
					</label>
					<label className="fp-field">服务档位 Service tier
						<select className="fp-input" value={serviceTier} onChange={(event) => setServiceTier(event.target.value as "" | LlmFingerprintServiceTier)}>
							{SERVICE_TIER_OPTIONS.map((option) => <option value={option.value} key={option.value}>{option.label}</option>)}
						</select>
					</label>
					<label className="fp-field">样本数
						<select className="fp-input" value={count} onChange={(event) => handleCountChange(Number(event.target.value))}>
							{COUNT_OPTIONS.map((value) => <option value={value} key={value}>{value} 条</option>)}
						</select>
					</label>
					<label className="fp-field">并发数
						<select className="fp-input" value={parallel} onChange={(event) => setParallel(Number(event.target.value))}>
							{PARALLEL_OPTIONS.filter((value) => value <= count).map((value) => <option value={value} key={value}>{value} 路</option>)}
						</select>
					</label>
					<label className="fp-field">单次超时
						<select className="fp-input" value={timeout} onChange={(event) => setTimeoutSeconds(Number(event.target.value))}>
							{TIMEOUT_OPTIONS.map((value) => <option value={value} key={value}>{value} 秒</option>)}
						</select>
					</label>
					<div className="fp-check-row">
						<label className="fp-check"><input type="checkbox" checked={stream} onChange={(event) => setStream(event.target.checked)} /><span>流式输出</span></label>
						<label className={`fp-check ${count !== 3 ? "is-disabled" : ""}`} title={count !== 3 ? "严格模式仅在 3 条样本时可用" : undefined}>
							<input type="checkbox" checked={strict && count === 3} disabled={count !== 3} onChange={(event) => setStrict(event.target.checked)} />
							<span>严格模式（3 条全部有效才评分）</span>
						</label>
					</div>
				</div> : null}

				<div className="fp-actions">
					{apiRunning
						? <button type="button" className="user-tool-button fp-submit is-running" onClick={cancelApi}>
							<Square size={14} fill="currentColor" />取消检测
							<span className="fp-elapsed"><Clock3 size={13} />{formatElapsed(apiElapsed)}</span>
						</button>
						: <button type="submit" className="user-tool-button primary fp-submit">
							<Play size={15} fill="currentColor" />开始检测
						</button>}
					<span className="fp-actions-hint">检测通常需要 1–3 分钟，期间请保持页面打开。</span>
				</div>
			</form>

			{apiRunning ? <div className="fp-progress" role="status" aria-live="polite">
				<LoaderCircle size={18} className="fp-spin" />
				<div>
					<strong>{detectPhase(apiElapsed)}</strong>
					<p>已等待 {formatElapsed(apiElapsed)}。取消后本站会立即中断请求；上游是否计费以其规则为准。</p>
				</div>
			</div> : null}
			{apiNotice ? <div className="fp-alert is-info" role="status"><Info size={16} /><span>{apiNotice}</span></div> : null}
			{apiError ? <div className="fp-alert is-error" role="alert"><CircleAlert size={16} /><span>{apiError}</span></div> : null}
			{apiResult ? <DetectResultView result={apiResult} /> : null}
		</div>

		<div id="fp-panel-manual" role="tabpanel" aria-labelledby="fp-tab-manual" hidden={tab !== "manual"} className="fp-panel">
			<form className="fp-form" onSubmit={handleManualSubmit}>
				<div className="fp-form-head">
					<div>
						<h3>粘贴模型回复</h3>
						<p>从任意模型复制它生成的整数序列。空白回复会被忽略；1–3 条均可评分，3 条有效回复才会给出库内概率。</p>
					</div>
					<span className="fp-pill"><LockKeyhole size={13} />不访问上游</span>
				</div>

				<div className="fp-manual-list">
					{drafts.map((draft, index) => {
						const filled = draft.text.trim().length > 0;
						const minimum = minimumValidNumbers(draft.expectedCount);
						return <article className="fp-draft" key={draft.id}>
							<header className="fp-draft-head">
								<div className="fp-draft-title">
									<strong>回复 {index + 1}</strong>
									<span className={`fp-draft-state ${filled ? "is-filled" : ""}`}>{filled ? `约 ${countIntegerTokens(draft.text)} 个整数` : "可选，留空将忽略"}</span>
								</div>
								<label className="fp-expected">
									期望个数
									<input type="number" min={MANUAL_MIN_EXPECTED} max={MANUAL_MAX_EXPECTED} step={1} value={Number.isFinite(draft.expectedCount) ? draft.expectedCount : ""} onChange={(event) => updateDraft(draft.id, { expectedCount: event.target.value === "" ? Number.NaN : Number(event.target.value) })} />
									<span>至少 {minimum > 0 ? minimum : "—"} 个有效整数</span>
								</label>
							</header>
							<textarea value={draft.text} onChange={(event) => updateDraft(draft.id, { text: event.target.value })} rows={5} maxLength={MANUAL_MAX_TEXT_CHARS} placeholder={index === 0 ? "粘贴第一条模型回复，例如：142 87 355 26 …" : "粘贴另一条模型回复（可留空）"} spellCheck={false} aria-label={`第 ${index + 1} 条模型回复`} />
						</article>;
					})}
				</div>

				<div className="fp-actions">
					<button type="submit" className="user-tool-button primary fp-submit" disabled={manualRunning}>
						{manualRunning ? <LoaderCircle size={15} className="fp-spin" /> : <WandSparkles size={15} />}
						{manualRunning ? "正在评分…" : "开始评分"}
					</button>
					<button type="button" className="user-tool-button fp-clear" onClick={handleClearManual} disabled={manualRunning}>
						<Trash2 size={14} />清空输入
					</button>
					<span className="fp-actions-hint">{hasManualText ? "留空的回复不会提交；期望个数默认 300。" : "评分完全在本站服务端参考库中完成，不消耗模型 API。"}</span>
				</div>
			</form>

			{manualError ? <div className="fp-alert is-error" role="alert"><CircleAlert size={16} /><span>{manualError}</span></div> : null}
			{manualResult ? <>
				{manualStale ? <div className="fp-alert is-info" role="status"><Info size={16} /><span>输入已修改，下方仍是上一次提交的评分结果。</span></div> : null}
				<AnalysisResult analysis={manualResult} />
			</> : null}
		</div>
	</section>;
}
