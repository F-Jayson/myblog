import {
	Check,
	ChevronRight,
	CircleAlert,
	Copy,
	Download,
	ExternalLink,
	Github,
	LoaderCircle,
	LogIn,
	RefreshCw,
	UserRound,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { Link } from "react-router-dom";
import { createGithubClone, createGithubDownload, fetchGithubAccelConfig, fetchGithubReleases, probeGithubDownload, resolveGithubInput } from "./api";
import { useAuth } from "./auth";
import { GithubChunkError, downloadGithubFileInChunks, type GithubChunkProgress } from "./chunkedDownload";
import { startGithubDownloadStream } from "./githubDownloadStream";
import {
	GITHUB_ACCEL_DEFAULT_RATES,
	GITHUB_INPUT_EXAMPLES,
	GITHUB_SUPPORTED_PATTERNS,
	chooseFastestGithubRoute,
	formatBytes,
	formatBytesPerSecond,
	formatCount,
	formatGithubLatency,
	formatRelativeTime,
	githubAccelStatus,
	isResolvedKind,
	matchesGithubAsset,
	probeGithubRoutes,
	releaseTagOf,
	resolvedRepo,
	type GithubAccelConfig,
	type GithubAccelRoute,
	type GithubCloneInfo,
	type GithubRelease,
	type GithubResolved,
	type GithubRouteProbe,
} from "./githubAccel";

type ReleasePhase = "idle" | "loading" | "ready" | "error";

const ROUTE_STORAGE_KEY = "jayson-blog:github-accel-route";
const NO_ROUTES: GithubAccelRoute[] = [];

function readStoredRouteChoice(): string {
	try {
		return window.localStorage.getItem(ROUTE_STORAGE_KEY) || "auto";
	} catch {
		return "auto";
	}
}

function storeRouteChoice(value: string) {
	try {
		window.localStorage.setItem(ROUTE_STORAGE_KEY, value);
	} catch {
		// 隐私模式或禁用存储时只保留本次会话内的选择。
	}
}

const ORIGIN_LABELS: Record<"release" | "archive" | "raw", string> = {
	release: "Release 附件",
	archive: "仓库归档",
	raw: "raw 文件",
};

/** 复制到剪贴板：非安全上下文里 navigator.clipboard 不可用，退回 execCommand。 */
async function copyText(text: string) {
	try {
		if (navigator.clipboard?.writeText) {
			await navigator.clipboard.writeText(text);
			return;
		}
	} catch {
		/* 落回下面的兜底路径 */
	}
	const area = document.createElement("textarea");
	area.value = text;
	area.style.position = "fixed";
	area.style.opacity = "0";
	document.body.appendChild(area);
	area.select();
	document.execCommand("copy");
	area.remove();
}

/** 用临时 <a download> 触发下载：不接管当前页面，失败也不会把工具页顶掉。 */
function triggerDownload(path: string, fileName: string) {
	const link = document.createElement("a");
	link.href = path;
	link.rel = "noopener";
	if (fileName) link.download = fileName;
	link.style.display = "none";
	document.body.appendChild(link);
	link.click();
	link.remove();
}

/** 时间精确到分钟即可，用于"链接几点前有效"和 Release 发布时间。 */
function clockOf(iso: string): string {
	if (!iso) return "";
	const date = new Date(iso);
	if (Number.isNaN(date.getTime())) return "";
	return date.toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false });
}

function CopyChip({ text, label = "复制" }: { text: string; label?: string }) {
	const [copied, setCopied] = useState(false);
	const [failed, setFailed] = useState(false);
	return (
		<button
			className="user-tool-button"
			type="button"
			disabled={!text}
			onClick={() => {
				void copyText(text).then(() => {
					setCopied(true);
					setFailed(false);
					window.setTimeout(() => setCopied(false), 1600);
				}).catch(() => {
					setCopied(false);
					setFailed(true);
				});
			}}
		>
			{copied ? <Check size={14} /> : <Copy size={14} />}
			{copied ? "已复制" : failed ? "复制失败" : label}
		</button>
	);
}

type ReleaseListProps = {
	phase: ReleasePhase;
	error: string;
	releases: GithubRelease[];
	expandedTag: string;
	missingTag: string;
	actionsEnabled: boolean;
	downloading: string;
	onToggle: (tag: string) => void;
	onRefresh: () => void;
	onDownload: (assetUrl: string) => void;
};

function ReleaseList({ phase, error, releases, expandedTag, missingTag, actionsEnabled, downloading, onToggle, onRefresh, onDownload }: ReleaseListProps) {
	return (
		<section className="github-accel-block">
			<div className="github-accel-block-head">
				<h3>Release 附件</h3>
				<button className="user-tool-button" type="button" disabled={phase === "loading"} onClick={onRefresh}>
					<RefreshCw size={14} />刷新
				</button>
			</div>
			{phase === "loading" ? <p className="github-accel-hint"><LoaderCircle className="github-accel-spin" size={15} /> 正在读取 Release 列表…</p> : null}
			{phase === "error" ? <p className="user-tool-error" role="alert">{error}</p> : null}
			{phase === "ready" && !releases.length ? <p className="github-accel-hint">这个仓库最近没有公开的 Release，可以直接用仓库归档地址，或改用下面的 clone 命令。</p> : null}
			{missingTag ? <p className="github-accel-hint">列表里没有 {missingTag}：这里只取最近的 20 个版本，它可能更早发布。</p> : null}
			{releases.map((release) => {
				const expanded = release.tag === expandedTag;
				const published = release.publishedAt;
				return (
					<article className="github-accel-release" key={release.tag}>
						<button
							type="button"
							className="github-accel-release-head"
							aria-expanded={expanded}
							onClick={() => onToggle(release.tag)}
						>
							<ChevronRight className={expanded ? "github-accel-chevron is-open" : "github-accel-chevron"} size={16} />
							<span className="github-accel-tag">{release.tag}</span>
							{release.name && release.name !== release.tag ? <span className="github-accel-release-name">{release.name}</span> : null}
							{release.prerelease ? <span className="github-accel-prerelease">预发布</span> : null}
							<span className="github-accel-release-time" title={published ? clockOf(published) : ""}>
								{formatRelativeTime(published) || "发布时间未知"}
							</span>
							<span className="github-accel-release-count">{release.assets.length} 个文件</span>
						</button>
						{expanded ? (
							release.assets.length ? (
								<div className="github-accel-asset-scroll">
									<table className="github-accel-assets">
										<thead>
											<tr>
												<th scope="col">名称</th>
												<th scope="col">大小</th>
												<th scope="col">下载量</th>
												<th scope="col" aria-label="操作" />
											</tr>
										</thead>
										<tbody>
											{release.assets.map((asset) => {
												const busy = downloading === asset.url;
												return (
													<tr key={asset.url}>
														<td className="github-accel-asset-name">{asset.name}</td>
														<td>{formatBytes(asset.size)}</td>
														<td>{formatCount(asset.downloadCount)}</td>
														<td className="github-accel-asset-action">
															<button
																className="user-tool-button"
																type="button"
																disabled={!actionsEnabled || busy}
																aria-busy={busy}
																onClick={() => onDownload(asset.url)}
															>
																{busy ? <LoaderCircle className="github-accel-spin" size={14} /> : <Download size={14} />}
																{busy ? "签发中…" : "下载"}
															</button>
														</td>
													</tr>
												);
											})}
										</tbody>
									</table>
								</div>
							) : (
								<p className="github-accel-hint">这个版本没有可下载的附件。</p>
							)
						) : null}
					</article>
				);
			})}
		</section>
	);
}

export default function GithubAccelPage() {
	const { features, user, loading: authLoading, openAuth } = useAuth();
	const featureEnabled = features.githubAccelEnabled !== false;
	const [config, setConfig] = useState<GithubAccelConfig | null>(null);
	const [configError, setConfigError] = useState("");
	const [input, setInput] = useState("");
	const [resolved, setResolved] = useState<GithubResolved | null>(null);
	const [resolving, setResolving] = useState(false);
	const [resolveError, setResolveError] = useState("");
	const [clone, setClone] = useState<GithubCloneInfo | null>(null);
	const [cloneLoading, setCloneLoading] = useState(false);
	const [cloneError, setCloneError] = useState("");
	const [releases, setReleases] = useState<GithubRelease[]>([]);
	const [releasePhase, setReleasePhase] = useState<ReleasePhase>("idle");
	const [releaseError, setReleaseError] = useState("");
	const [expandedTag, setExpandedTag] = useState("");
	const [downloading, setDownloading] = useState("");
	const [downloadError, setDownloadError] = useState("");
	const [downloadNote, setDownloadNote] = useState("");
	const [downloadProgress, setDownloadProgress] = useState<GithubChunkProgress | null>(null);
	const [routeChoice, setRouteChoice] = useState<string>(() => readStoredRouteChoice());
	const [routeProbes, setRouteProbes] = useState<GithubRouteProbe[]>([]);
	const [routeProbing, setRouteProbing] = useState(false);
	const routeProbeSeq = useRef(0);
	const cloneSeq = useRef(0);

	const status = githubAccelStatus(config, configError);
	const actionsEnabled = featureEnabled && config?.enabled !== false && config?.configured === true;
	// 主站没下发 rates（旧版节点/主站）时按节点默认档位展示，避免身份行出现空速率
	const rates = config?.rates ?? GITHUB_ACCEL_DEFAULT_RATES;
	const routes = config?.routes ?? NO_ROUTES;
	const showRoutePicker = actionsEnabled && routes.length > 1;
	const fastestRouteId = useMemo(() => {
		const id = chooseFastestGithubRoute(routeProbes);
		return routes.some((route) => route.id === id) ? id : "";
	}, [routeProbes, routes]);
	const manualRoute = routeChoice !== "auto" ? routes.find((route) => route.id === routeChoice) : undefined;
	const effectiveChoice = routeChoice === "auto" || manualRoute ? routeChoice : "auto";
	const activeRouteId = showRoutePicker
		? manualRoute?.id ?? (effectiveChoice === "auto" ? fastestRouteId || routes[0]?.id || "" : routes[0]?.id || "")
		: routes[0]?.id || "";
	const activeRoute = routes.find((route) => route.id === activeRouteId);
	const requestRouteId = showRoutePicker && activeRouteId ? activeRouteId : undefined;
	const cloneRequestEnabled = featureEnabled && (actionsEnabled || Boolean(configError));

	const loadConfig = useCallback(async () => {
		if (!featureEnabled) {
			setConfig(null);
			setConfigError("");
			return;
		}
		try {
			setConfig(await fetchGithubAccelConfig());
			setConfigError("");
		} catch (error) {
			setConfig(null);
			setConfigError(error instanceof Error ? error.message : "无法读取加速节点配置");
		}
	}, [featureEnabled]);

	useEffect(() => {
		void loadConfig();
	}, [loadConfig]);

	useEffect(() => {
		if (!config) return;
		if (routeChoice !== "auto" && !routes.some((route) => route.id === routeChoice)) {
			setRouteChoice("auto");
			storeRouteChoice("auto");
		}
	}, [config, routeChoice, routes]);

	const measureRoutes = useCallback(async () => {
		if (!featureEnabled || !config?.configured || config.enabled === false || routes.length < 2) return;
		const seq = ++routeProbeSeq.current;
		setRouteProbing(true);
		setRouteProbes([]);
		try {
			const results = await probeGithubRoutes(routes);
			if (seq !== routeProbeSeq.current) return;
			setRouteProbes(results);
		} catch {
			if (seq === routeProbeSeq.current) setRouteProbes(routes.map((route) => ({ id: route.id, ok: false, error: "测速失败" })));
		} finally {
			if (seq === routeProbeSeq.current) setRouteProbing(false);
		}
	}, [config, featureEnabled, routes]);

	useEffect(() => {
		if (!showRoutePicker) {
			// 线路面板关闭时让仍在飞的结果失效，避免旧配置的结果影响下一次加载。
			routeProbeSeq.current += 1;
			setRouteProbing(false);
			setRouteProbes([]);
			return;
		}
		void measureRoutes();
	}, [measureRoutes, showRoutePicker]);

	useEffect(() => () => {
		routeProbeSeq.current += 1;
		cloneSeq.current += 1;
	}, []);

	const chooseRoute = (value: string) => {
		setRouteChoice(value);
		storeRouteChoice(value);
	};

	const loadClone = useCallback(async (owner: string, repo: string, routeId?: string) => {
		const seq = ++cloneSeq.current;
		setCloneLoading(true);
		setCloneError("");
		setClone(null);
		try {
			const info = await createGithubClone(owner, repo, routeId);
			if (seq === cloneSeq.current) setClone(info);
		} catch (error) {
			if (seq === cloneSeq.current) {
				setClone(null);
				setCloneError(error instanceof Error ? error.message : "生成 clone 命令失败，请稍后重试。");
			}
		} finally {
			if (seq === cloneSeq.current) setCloneLoading(false);
		}
	}, []);

	useEffect(() => {
		if (!cloneRequestEnabled || resolved?.kind !== "repo") return;
		void loadClone(resolved.owner, resolved.repo, requestRouteId);
	}, [cloneRequestEnabled, loadClone, requestRouteId, resolved]);

	const loadReleases = useCallback(async (owner: string, repo: string, preferredTag: string) => {
		setReleasePhase("loading");
		setReleaseError("");
		try {
			const list = await fetchGithubReleases(owner, repo);
			setReleases(list);
			setReleasePhase("ready");
			// 优先展开用户点名的版本；否则保留上次展开的，再否则展开最新的一个
			setExpandedTag((current) => preferredTag || (current && list.some((item) => item.tag === current) ? current : list[0]?.tag ?? ""));
		} catch (error) {
			setReleases([]);
			setReleasePhase("error");
			setReleaseError(error instanceof Error ? error.message : "Release 列表加载失败，请稍后重试。");
		}
	}, []);

	const startDownload = async (url: string, key: string) => {
		if (downloading) return;
		setDownloading(key);
		setDownloadError("");
		setDownloadNote("");
		setDownloadProgress(null);
		let fallbackPath = "";
		let fileName = "";
		try {
			const ticket = await createGithubDownload(url, requestRouteId);
			fallbackPath = ticket.downloadPath;
			fileName = ticket.fileName;
			// 预检失败只把原因留在页面上：直接跳转的话，节点/上游的错误会顶掉整个工具页。
			const failure = await probeGithubDownload(ticket.downloadPath);
			if (failure) {
				setDownloadError(failure);
				return;
			}
			if (await startGithubDownloadStream(ticket.downloadPath, fileName)) {
				setDownloadNote("已交给浏览器原生下载，下载条会实时显示进度；页面可以继续使用。");
				return;
			}
			const validUntil = clockOf(ticket.expiresAt);
			setDownloadNote(validUntil ? "下载链接已签发，本次链接在 " + validUntil + " 前有效。" : "");
			// 按 9.5 MiB 顺序取 Range：绕过 CDN 对单请求的 10 MB 后限速。
			const parts: BlobPart[] = [];
			setDownloadProgress({ downloaded: 0, chunks: 0, index: 0 });
			const result = await downloadGithubFileInChunks(ticket.downloadPath, {
				concurrency: 3,
				onChunk: (chunk, info) => {
					parts[info.index] = chunk;
					// 每个分片到达后立即提交一次，避免连续 await 把进度更新批量压到下载结束。
					flushSync(() => setDownloadProgress(info));
				},
			});
			const objectUrl = URL.createObjectURL(new Blob(parts, { type: "application/octet-stream" }));
			triggerDownload(objectUrl, fileName);
			window.setTimeout(() => URL.revokeObjectURL(objectUrl), 60_000);
			setDownloadNote(`分片下载完成（${formatBytes(result.bytes)}，共 ${result.chunks} 片），已交给浏览器保存。`);
		} catch (error) {
			if (error instanceof GithubChunkError && (error.code === "RANGE_UNSUPPORTED" || error.code === "CHUNK_TOO_LARGE") && fallbackPath) {
				// 节点/CDN 忽略 Range 时退回普通下载，避免把用户卡在分片错误上。
				triggerDownload(fallbackPath, fileName);
				setDownloadNote("当前线路不支持分片，已切换普通下载。");
			} else {
				setDownloadError(error instanceof Error ? error.message : "下载失败，请稍后重试。");
			}
		} finally {
			setDownloading("");
			setDownloadProgress(null);
		}
	};

	const runResolve = async () => {
		const value = input.trim();
		if (!value) {
			setResolveError("请先粘贴 GitHub 链接或 owner/repo。");
			return;
		}
		if (!featureEnabled) return;
		setResolving(true);
		setResolveError("");
		setDownloadError("");
		setDownloadNote("");
		cloneSeq.current += 1;
		setClone(null);
		setCloneError("");
		setCloneLoading(false);
		setReleases([]);
		setReleasePhase("idle");
		setReleaseError("");
		setExpandedTag("");
		try {
			const result = await resolveGithubInput(value);
			setResolved(result);
			const target = resolvedRepo(result);
			if (!target || result.kind === "invalid") return;
			if (result.kind === "repo") {
				void loadReleases(target.owner, target.repo, "");
				return;
			}
			if (result.kind === "release") {
				void loadReleases(target.owner, target.repo, releaseTagOf(result));
				return;
			}
			// Release 附件顺带查一次列表，好在文件卡片里显示真实大小和下载量
			if (result.origin === "release") void loadReleases(target.owner, target.repo, "");
		} catch (error) {
			setResolved(null);
			setResolveError(error instanceof Error ? error.message : "解析失败，请稍后重试。");
		} finally {
			setResolving(false);
		}
	};

	const matchedAsset = useMemo(() => {
		if (!resolved || !isResolvedKind(resolved, "file") || resolved.origin !== "release") return null;
		for (const release of releases) {
			for (const asset of release.assets) {
				if (matchesGithubAsset(resolved.url, asset.url)) return asset;
			}
		}
		return null;
	}, [releases, resolved]);

	const repoInfo = resolved ? resolvedRepo(resolved) : null;
	const showRepoResult = Boolean(resolved && repoInfo && (resolved.kind === "repo" || resolved.kind === "release"));
	const missingTag = resolved && isResolvedKind(resolved, "release") && releasePhase === "ready" && !releases.some((item) => item.tag === resolved.tag) ? resolved.tag : "";
	const fastestProbe = fastestRouteId ? routeProbes.find((probe) => probe.id === fastestRouteId) : undefined;
	const failedRouteCount = routeProbes.filter((probe) => !probe.ok).length;
	let routeSummary = "";
	if (routeProbing) {
		routeSummary = "正在从当前浏览器测量各线路延迟…";
	} else if (effectiveChoice === "auto") {
		if (activeRoute && fastestProbe) {
			const failedNote = failedRouteCount > 0 ? `，${failedRouteCount} 条不可用线路已排除` : "";
			routeSummary = `已自动选择 ${activeRoute.id}（${formatGithubLatency(fastestProbe.latencyMs ?? 0)}）${failedNote}。下载和克隆将使用这条线路。`;
		} else if (routeProbes.length > 0) {
			routeSummary = `所有线路测速均未通过，暂用默认线路 ${routes[0]?.id ?? ""}；可稍后重测或手动选择。`;
		} else {
			routeSummary = "尚未测速；点击“重新测速”比较当前网络下各线路的延迟。";
		}
	} else if (activeRoute) {
		routeSummary = `已固定使用 ${activeRoute.id}。下载和克隆将使用这条线路。`;
	}
	const downloadPercent = downloadProgress?.totalBytes
		? Math.min(100, Math.round((downloadProgress.downloaded / downloadProgress.totalBytes) * 100))
		: null;

	return (
		<section className="card content-card user-tool-page github-accel-page">
			<header className="user-tool-heading">
				<div>
					<span className="tool-eyebrow">DEV TOOLS</span>
					<h2><Github size={22} /> GitHub 加速下载</h2>
					<p>把 GitHub 的安装包、Release 附件或仓库地址交给加速节点直传，主站只签发票据并跳转，文件字节不经过本站。</p>
				</div>
				<Link className="user-tool-link" to="/tools">返回列表</Link>
			</header>

			<div className="github-accel-status">
				<span className={"github-accel-badge is-" + status.tone}>{status.label}</span>
				<span className="github-accel-status-text">{status.detail}</span>
				{configError ? <button className="user-tool-button" type="button" onClick={() => void loadConfig()}><RefreshCw size={14} />重试</button> : null}
			</div>

			{/* 状态条下面补一行当前身份：档位由登录态决定，速率由节点决定，两者都在这里说清楚 */}
			<div className="github-accel-identity">
				<span className="github-accel-identity-label"><UserRound size={14} />当前身份</span>
				{authLoading ? (
					<span className="github-accel-identity-value">正在确认登录状态…</span>
				) : user ? (
					<span className="github-accel-identity-value is-member">已登录 · {formatBytesPerSecond(rates.member)}</span>
				) : (
					<>
						<span className="github-accel-identity-value is-guest">游客 · {formatBytesPerSecond(rates.guest)}</span>
						<span className="github-accel-identity-hint">登录后单连接提速到 {formatBytesPerSecond(rates.member)}，档位在签发下载链接时确定。</span>
						<button
							className="github-accel-identity-login"
							type="button"
							disabled={!features.loginEnabled}
							title={features.loginEnabled ? "登录 / 注册" : "站点已关闭登录"}
							onClick={() => openAuth("login")}
						>
							<LogIn size={13} />登录 / 注册
						</button>
					</>
				)}
			</div>

			<p className="github-accel-lead">文件由加速节点直传浏览器，本站只做签名与跳转。</p>

			{downloadProgress ? (
				<div className="github-accel-progress is-floating" role="status" aria-live="polite">
					<div className="github-accel-progress-head">
						<strong>{downloadPercent === null ? "正在分片下载" : `正在分片下载 ${downloadPercent}%`}</strong>
						<span>
							{formatBytes(downloadProgress.downloaded)}
							{downloadProgress.totalBytes ? ` / ${formatBytes(downloadProgress.totalBytes)}` : ""}
						</span>
					</div>
					{downloadProgress.totalBytes ? <progress max={downloadProgress.totalBytes} value={downloadProgress.downloaded} /> : <progress />}
					<p className="github-accel-progress-meta">
						{downloadProgress.chunks > 0 ? `第 ${downloadProgress.chunks} 片` : "正在接收第 1 片"} · 页面进度会实时更新；浏览器自带下载条会在合并完成后出现。
					</p>
				</div>
			) : null}

			{!featureEnabled ? <p className="user-tool-error" role="alert"><CircleAlert size={15} /> 站点已关闭 GitHub 加速下载功能。</p> : null}

			{showRoutePicker ? (
				<section className="github-accel-routes" aria-labelledby="github-accel-routes-title">
					<div className="github-accel-routes-head">
						<h3 id="github-accel-routes-title">加速线路</h3>
						<button
							className="user-tool-button"
							type="button"
							disabled={routeProbing}
							aria-busy={routeProbing}
							onClick={() => void measureRoutes()}
						>
							<RefreshCw className={routeProbing ? "github-accel-spin" : ""} size={14} />
							{routeProbing ? "测速中…" : "重新测速"}
						</button>
					</div>
					<p className="github-accel-routes-desc">自动测速会从当前浏览器请求各线路的健康检查，选择延迟最低的一条；也可以固定使用某条线路。手动选择会保存在本机浏览器中。</p>
					<div className="github-accel-route-list" role="radiogroup" aria-labelledby="github-accel-routes-title">
						<label className={"github-accel-route-option" + (effectiveChoice === "auto" ? " is-selected" : "")}>
							<input
								type="radio"
								name="github-accel-route"
								value="auto"
								checked={effectiveChoice === "auto"}
								onChange={() => chooseRoute("auto")}
							/>
							<span className="github-accel-route-copy">
								<strong>自动择优</strong>
								<span>{routeProbing ? "正在测速，完成后自动切换" : fastestProbe && activeRoute ? `当前使用 ${activeRoute.id}` : "比较当前网络下各线路的延迟"}</span>
							</span>
							<span className={"github-accel-route-latency" + (!routeProbing && fastestProbe ? " is-ok" : !routeProbing && routeProbes.length > 0 ? " is-bad" : "")}>
								{routeProbing ? "测速中…" : fastestProbe && fastestProbe.latencyMs !== undefined ? `最快 ${formatGithubLatency(fastestProbe.latencyMs)}` : routeProbes.length > 0 ? "均不可用" : "未测速"}
							</span>
						</label>
						{routes.map((route, index) => {
							const probe = routeProbes.find((item) => item.id === route.id);
							const selected = effectiveChoice === route.id;
							const autoActive = effectiveChoice === "auto" && activeRouteId === route.id;
							const latency = routeProbing
								? "测速中…"
								: probe
									? probe.ok && probe.latencyMs !== undefined ? formatGithubLatency(probe.latencyMs) : "不可用"
									: "未测速";
							const latencyTone = routeProbing ? "" : probe ? (probe.ok ? " is-ok" : " is-bad") : "";
							return (
								<label
									key={route.id}
									className={"github-accel-route-option" + (selected || autoActive ? " is-selected" : "") + (autoActive ? " is-auto" : "")}
									title={probe?.error ? `${route.baseUrl} · ${probe.error}` : route.baseUrl}
								>
									<input
										type="radio"
										name="github-accel-route"
										value={route.id}
										checked={selected}
										onChange={() => chooseRoute(route.id)}
									/>
									<span className="github-accel-route-copy">
										<strong>{route.id}</strong>
										<span>{index === 0 ? "默认线路" : "备用线路"}{autoActive ? " · 自动选择" : ""}</span>
									</span>
									<span className={"github-accel-route-latency" + latencyTone}>{latency}</span>
								</label>
							);
						})}
					</div>
					<p className="github-accel-route-summary" role="status" aria-live="polite">{routeSummary}</p>
				</section>
			) : null}

			<div className="dev-tool-stack">
				<label className="dev-tool-field">
					GitHub 链接或 owner/repo
					<textarea
						className="dev-tool-textarea github-accel-input"
						value={input}
						spellCheck={false}
						disabled={!featureEnabled}
						placeholder={GITHUB_INPUT_EXAMPLES.join("\n")}
						onChange={(event) => setInput(event.target.value)}
						onKeyDown={(event) => {
							// 回车直接解析；Shift+回车留给换行，多行粘贴时不会误触
							if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
								event.preventDefault();
								void runResolve();
							}
						}}
					/>
				</label>
				<div className="dev-tool-actions">
					<button className="user-tool-button primary" type="button" disabled={!featureEnabled || resolving} aria-busy={resolving} onClick={() => void runResolve()}>
						{resolving ? <LoaderCircle className="github-accel-spin" size={15} /> : null}
						{resolving ? "解析中…" : "解析"}
					</button>
					<button
						className="user-tool-button"
						type="button"
						disabled={!input.trim() && !resolved}
						onClick={() => {
							setInput("");
							setResolved(null);
							setResolveError("");
							cloneSeq.current += 1;
							setClone(null);
							setCloneError("");
							setCloneLoading(false);
							setReleases([]);
							setReleasePhase("idle");
							setDownloadError("");
							setDownloadNote("");
						}}
					>
						清空
					</button>
					<span className="github-accel-hint">粘贴后不会自动请求，确认内容后再点"解析"或按回车。</span>
				</div>
			</div>

			{resolveError ? <p className="user-tool-error" role="alert">{resolveError}</p> : null}

			{resolved && resolved.kind === "invalid" ? (
				<div className="github-accel-block">
					<p className="user-tool-error" role="alert">{resolved.error}</p>
					<p className="github-accel-subtitle">支持下面这些写法：</p>
					<ul className="github-accel-support">
						{GITHUB_SUPPORTED_PATTERNS.map((pattern) => <li key={pattern}><code>{pattern}</code></li>)}
					</ul>
				</div>
			) : null}

			{resolved && resolved.kind === "file" ? (
				<section className="github-accel-card">
					<div className="github-accel-card-head">
						<strong className="github-accel-filename"><Github size={16} />{resolved.fileName}</strong>
						<span className="github-accel-origin">{ORIGIN_LABELS[resolved.origin]}</span>
					</div>
					<dl className="github-accel-facts">
						<div><dt>仓库</dt><dd>{resolved.owner}/{resolved.repo}</dd></div>
						{resolved.tag ? <div><dt>版本</dt><dd>{resolved.tag}</dd></div> : null}
						{resolved.ref ? <div><dt>分支 / 引用</dt><dd>{resolved.ref}</dd></div> : null}
						<div><dt>大小</dt><dd>{matchedAsset ? formatBytes(matchedAsset.size) : "以浏览器下载时为准"}</dd></div>
						{matchedAsset ? <div><dt>下载量</dt><dd>{formatCount(matchedAsset.downloadCount)}</dd></div> : null}
					</dl>
					<div className="dev-tool-actions">
						<button
							className="user-tool-button primary"
							type="button"
							disabled={!actionsEnabled || downloading === "file"}
							aria-busy={downloading === "file"}
							onClick={() => void startDownload(resolved.url, "file")}
						>
							{downloading === "file" ? <LoaderCircle className="github-accel-spin" size={15} /> : <Download size={15} />}
							{downloading === "file" ? (downloadProgress ? "下载中…" : "签发中…") : "开始下载"}
						</button>
						<span className="github-accel-hint">{actionsEnabled ? "由加速节点直传，分片下载会自动合并。" : status.detail}</span>
					</div>
				</section>
			) : null}

			{showRepoResult && resolved && repoInfo ? (
				<>
					{resolved.kind === "repo" ? (
						<section className="github-accel-card">
							<div className="github-accel-card-head">
								<strong><Github size={16} />{resolved.owner}/{resolved.repo}</strong>
								<a className="user-tool-link" href={resolved.repoUrl} target="_blank" rel="noreferrer">在 GitHub 打开<ExternalLink size={13} /></a>
							</div>
							{cloneLoading ? <p className="github-accel-hint"><LoaderCircle className="github-accel-spin" size={15} /> 正在生成 clone 命令…</p> : null}
							{cloneError ? (
								<>
									<p className="user-tool-error" role="alert">{cloneError}</p>
									<div className="dev-tool-actions">
										<button className="user-tool-button" type="button" onClick={() => void loadClone(repoInfo.owner, repoInfo.repo, requestRouteId)}>
											<RefreshCw size={14} />重试
										</button>
									</div>
								</>
							) : null}
							{clone ? (
								<>
									<div className="github-accel-command">
										<span>克隆命令</span>
										<code>{clone.command}</code>
										<CopyChip text={clone.command} label="复制命令" />
									</div>
									{clone.insteadOf ? (
										<div className="github-accel-command">
											<span>全局配置</span>
											<code>{clone.insteadOf}</code>
											<CopyChip text={clone.insteadOf} label="复制配置" />
										</div>
									) : null}
									<p className="github-accel-hint">全局配置执行一次后，本机所有 github.com 的 clone 都会自动走加速节点；只影响 clone / fetch，不影响 push。</p>
								</>
							) : null}
						</section>
					) : null}
					{resolved.kind === "release" ? (
						<section className="github-accel-card">
							<div className="github-accel-card-head">
								<strong><Github size={16} />{resolved.owner}/{resolved.repo} · {resolved.tag}</strong>
								<a className="user-tool-link" href={resolved.repoUrl + "/releases/tag/" + resolved.tag} target="_blank" rel="noreferrer">在 GitHub 打开<ExternalLink size={13} /></a>
							</div>
							<p className="github-accel-hint">这是某个版本的页面，下面已自动展开 <span className="github-accel-tag">{resolved.tag}</span> 的附件。</p>
						</section>
					) : null}
					<ReleaseList
						phase={releasePhase}
						error={releaseError}
						releases={releases}
						expandedTag={expandedTag}
						missingTag={missingTag}
						actionsEnabled={actionsEnabled}
						downloading={downloading}
						onToggle={(tag) => setExpandedTag((current) => (current === tag ? "" : tag))}
						onRefresh={() => void loadReleases(repoInfo.owner, repoInfo.repo, expandedTag)}
						onDownload={(assetUrl) => void startDownload(assetUrl, assetUrl)}
					/>
				</>
			) : null}

			{downloadNote ? <p className="user-tool-message" role="status">{downloadNote}</p> : null}
			{downloadError ? <p className="user-tool-error" role="alert">{downloadError}</p> : null}

			<section className="github-accel-limits">
				<h3>使用限制</h3>
				<ul>
					<li>档位：游客单连接 {formatBytesPerSecond(rates.guest)}、单 IP 同时 1 个下载；登录用户单连接 {formatBytesPerSecond(rates.member)}。</li>
					<li>只支持公开仓库：私有仓库需要 token，本方案不保存任何用户凭据，因此一律拒绝。</li>
					<li>只加速下载与 clone，不支持 git push；push 请求会被加速节点直接拒绝。</li>
					<li>按 IP 限流：每分钟最多 60 次请求；并发连接数按档位区分，超限时会提示稍后再试。</li>
					<li>下载短链有有效期，过期后重新点一次"下载"即可重新签发。</li>
				</ul>
			</section>
		</section>
	);
}
