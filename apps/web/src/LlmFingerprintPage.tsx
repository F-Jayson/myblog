import {
	Check,
	ChevronDown,
	ChevronUp,
	CircleAlert,
	CircleCheck,
	ClipboardPaste,
	Copy,
	Database,
	Info,
	LoaderCircle,
	MessageSquareText,
	RefreshCw,
	ScanSearch,
	Trash2,
	TriangleAlert,
	WandSparkles,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import {
	getLlmFingerprintStatus,
	scoreLlmFingerprint,
} from "./api";
import {
	FINGERPRINT_PROMPT,
	MANUAL_MAX_EXPECTED,
	MANUAL_MAX_TEXT_CHARS,
	MANUAL_MIN_EXPECTED,
	buildManualOutputs,
	candidateBarPercent,
	countIntegerTokens,
	createManualDrafts,
	decisionCopy,
	formatBuiltAt,
	formatProbability,
	formatScore,
	minimumValidNumbers,
	type DecisionTone,
	type LlmFingerprintAnalysis,
	type LlmFingerprintStatus,
	type ManualDraft,
} from "./llmFingerprint";

function messageOf(error: unknown, fallback: string): string {
	return error instanceof Error && error.message.trim() ? error.message : fallback;
}

function isUnavailable(error: unknown): boolean {
	return typeof error === "object" && error !== null && "status" in error && (error as { status?: unknown }).status === 503;
}

async function copyText(text: string): Promise<void> {
	if (navigator.clipboard?.writeText) {
		try {
			await navigator.clipboard.writeText(text);
			return;
		} catch {
			// Fall through for browsers that block the async clipboard API.
		}
	}
	const textarea = document.createElement("textarea");
	textarea.value = text;
	textarea.setAttribute("readonly", "");
	textarea.style.position = "fixed";
	textarea.style.opacity = "0";
	document.body.appendChild(textarea);
	textarea.select();
	const copied = document.execCommand("copy");
	textarea.remove();
	if (!copied) throw new Error("copy failed");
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

export default function LlmFingerprintPage() {
	const [status, setStatus] = useState<LlmFingerprintStatus | null>(null);
	const [statusError, setStatusError] = useState<string | null>(null);

	const refreshStatus = useCallback(async () => {
		try {
			const next = await getLlmFingerprintStatus();
			setStatus(next);
			setStatusError(null);
		} catch (error) {
			setStatusError(messageOf(error, "无法连接指纹评分服务"));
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

	const [drafts, setDrafts] = useState<ManualDraft[]>(createManualDrafts);
	const [manualRunning, setManualRunning] = useState(false);
	const [manualResult, setManualResult] = useState<LlmFingerprintAnalysis | null>(null);
	const [manualError, setManualError] = useState<string | null>(null);
	const [manualStale, setManualStale] = useState(false);
	const [copyState, setCopyState] = useState<"idle" | "copied" | "error">("idle");
	const copyTimerRef = useRef<number | null>(null);

	useEffect(() => () => {
		if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
	}, []);

	const updateDraft = (id: string, patch: Partial<Pick<ManualDraft, "text" | "expectedCount">>) => {
		setDrafts((current) => current.map((draft) => draft.id === id ? { ...draft, ...patch } : draft));
		setManualStale(true);
	};

	const handleCopyPrompt = async () => {
		if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
		let nextState: "copied" | "error" = "copied";
		try {
			await copyText(FINGERPRINT_PROMPT);
		} catch {
			nextState = "error";
		}
		setCopyState(nextState);
		copyTimerRef.current = window.setTimeout(() => {
			setCopyState("idle");
			copyTimerRef.current = null;
		}, nextState === "error" ? 4000 : 2200);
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
				<p>用同一条提示词向模型提问三次，再粘贴回复与参考指纹库比对，看看它最像哪些已收录的模型。</p>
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
					<strong>{status?.state === "loading" ? "正在加载参考指纹库…" : "正在准备指纹评分服务…"}</strong>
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

		<article className="fp-prompt-card" aria-labelledby="fp-prompt-heading">
			<div className="fp-prompt-head">
				<div className="fp-prompt-title">
					<span className="fp-prompt-icon"><MessageSquareText size={18} /></span>
					<div>
						<span className="fp-step-label">DETECTION PROMPT · 检测提示词</span>
						<h3 id="fp-prompt-heading">复制这段提示词，分别在三个对话里发送</h3>
					</div>
				</div>
				<span className="fp-pill">固定生成 300 个整数</span>
			</div>

			<div className="fp-prompt-box">
				<p>{FINGERPRINT_PROMPT}</p>
				<button type="button" className={`fp-copy ${copyState === "copied" ? "is-copied" : ""}`} onClick={() => { void handleCopyPrompt(); }}>
					{copyState === "copied" ? <Check size={15} /> : <Copy size={15} />}
					{copyState === "copied" ? "已复制" : "复制提示词"}
				</button>
			</div>
			{copyState === "error" ? <p className="fp-copy-error" role="alert">浏览器未允许自动复制，请直接选中上方提示词手动复制。</p> : null}

			<ol className="fp-steps">
				<li>
					<span className="fp-step-no">1</span>
					<p><strong>新开三个独立对话。</strong>要检测哪个模型，就在同一个模型下新开三个对话，每次只发送上方这一条提示词，不要带上本次聊天记录。</p>
				</li>
				<li>
					<span className="fp-step-no">2</span>
					<p><strong>等回复完成，原样复制。</strong>把每条回复的整段数字原样复制下来，不要整理、排序或去重。</p>
				</li>
				<li>
					<span className="fp-step-no">3</span>
					<p><strong>粘贴到下方，开始评分。</strong>期望个数保持 300，点击“开始评分”查看候选排行；三条均有效才会给出库内概率。</p>
				</li>
			</ol>

			<div className="fp-prompt-tips">
				<p><Info size={14} /><span>每条回复至少要有 <b>165</b> 个在 1–355 范围内的整数才会被采用；三条都有效才会给出库内概率，只有一两条时仅生成候选排名。</span></p>
				<p><Info size={14} /><span>想对比多个模型？请为每个模型单独收集三条回复并分别评分。提示词和回复只用于本次评分，不会调用任何模型 API。</span></p>
			</div>
		</article>

		<form className="fp-form" onSubmit={handleManualSubmit} autoComplete="off">
			<div className="fp-form-head">
				<div>
					<span className="fp-step-label">MANUAL SCORING · 手动评分</span>
					<h3>粘贴三段模型回复</h3>
					<p>把刚才三个对话里的数字回复分别粘贴到对应输入框。留空的回复不会提交；建议三条都填满。</p>
				</div>
				<span className="fp-pill"><ClipboardPaste size={13} />仅手动评分</span>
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
				<span className="fp-actions-hint">{hasManualText ? "留空的回复不会提交；期望个数默认 300。" : "三段回复仅在本站服务端与参考指纹库比对，不会调用模型 API。"}</span>
			</div>
		</form>

		{manualError ? <div className="fp-alert is-error" role="alert"><CircleAlert size={16} /><span>{manualError}</span></div> : null}
		{manualResult ? <>
			{manualStale ? <div className="fp-alert is-info" role="status"><Info size={16} /><span>输入已修改，下方仍是上一次提交的评分结果。</span></div> : null}
			<AnalysisResult analysis={manualResult} />
		</> : null}
	</section>;
}
