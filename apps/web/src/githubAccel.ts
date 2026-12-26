// GitHub 加速下载：前端共享的类型与纯函数。
// 单独放在这里，是因为 api.ts 需要这些类型、页面组件需要这些格式化函数，
// 而字段名必须和 docs/github-accelerator.md 第 4、5 节的接口契约严格一致。

/** 档位速率，单位字节/秒：guest 是游客、member 是登录用户；0 表示节点不限速。 */
export type GithubAccelRates = {
	guest: number;
	member: number;
};

/** 一条可选加速线路：id 是服务端给出的路由标识（通常为域名 host）。 */
export type GithubAccelRoute = {
	id: string;
	baseUrl: string;
};

export type GithubAccelConfig = {
	enabled: boolean;
	configured: boolean;
	online: boolean;
	acceleratorBase: string;
	/** 按默认优先级排序的可选线路；旧后端只返回 acceleratorBase 时由 api.ts 补成单条。 */
	routes: GithubAccelRoute[];
	publicAllowed: boolean;
	ticketTtlMinutes: number;
	// 主站从节点的 /api/health 读到的档位速率；节点未升级或主站没下发时整个字段缺省，
	// 页面按 GITHUB_ACCEL_DEFAULT_RATES 兜底，不要在这里写死具体数字。
	rates?: GithubAccelRates;
};

/**
 * 节点默认档位速率（字节/秒）：游客 10 MiB/s、登录用户 100 MiB/s。
 * 必须与 packages/github-accel/src/config.ts 里 ACCEL_GUEST_BYTES_PER_SECOND /
 * ACCEL_MEMBER_BYTES_PER_SECOND 的默认值保持一致——主站没下发 rates 时靠这里兜底。
 */
export const GITHUB_ACCEL_DEFAULT_RATES: GithubAccelRates = { guest: 10485760, member: 104857600 };

// 与文档第 5 节一字不差。改动必须同步 apps/api/src/githubAccel.ts 的同名类型。
export type GithubResolved =
	| { kind: "repo"; owner: string; repo: string; repoUrl: string }
	| { kind: "release"; owner: string; repo: string; tag: string; repoUrl: string }
	| {
		kind: "file";
		owner: string;
		repo: string;
		fileName: string;
		url: string;
		origin: "release" | "archive" | "raw";
		tag?: string;
		ref?: string;
	}
	| { kind: "invalid"; error: string };

export type GithubReleaseAsset = {
	name: string;
	size: number;
	downloadCount: number;
	url: string;
};

export type GithubRelease = {
	tag: string;
	name: string;
	publishedAt: string;
	prerelease: boolean;
	assets: GithubReleaseAsset[];
};

/** POST /api/tools/github/download 的响应：downloadPath 是主站签发的短链。 */
export type GithubDownloadTicket = {
	downloadPath: string;
	fileName: string;
	expiresAt: string;
};

/** POST /api/tools/github/clone 的响应：clone 命令与 insteadOf 全局配置各一条。 */
export type GithubCloneInfo = {
	cloneUrl: string;
	command: string;
	insteadOf: string;
};

/** 节点状态徽标的三种语气，颜色写在 styles.css 的 github-accel-badge 里。 */
export type GithubAccelTone = "ok" | "warn" | "off";

export type GithubAccelStatus = {
	tone: GithubAccelTone;
	label: string;
	detail: string;
};

/** 输入框的占位示例：覆盖文档第 5 节里最常被粘贴的四类地址。 */
export const GITHUB_INPUT_EXAMPLES = [
	"https://github.com/microsoft/vscode/releases/download/1.95.0/VSCodeSetup-x64.exe",
	"https://github.com/vercel/next.js/releases/tag/v15.0.0",
	"https://github.com/facebook/react",
	"git@github.com:nodejs/node.git",
] as const;

/** 解析失败时给用户看的写法清单，条目来源是文档第 5 节。 */
export const GITHUB_SUPPORTED_PATTERNS = [
	"owner/repo",
	"https://github.com/owner/repo",
	"https://github.com/owner/repo.git",
	"git@github.com:owner/repo.git",
	"https://github.com/owner/repo/releases/tag/v1.2.3",
	"https://github.com/owner/repo/releases/download/v1.2.3/app.zip",
	"https://github.com/owner/repo/archive/refs/heads/main.zip",
	"https://github.com/owner/repo/archive/refs/tags/v1.2.3.tar.gz",
	"https://raw.githubusercontent.com/owner/repo/main/docs/a.md",
	"https://codeload.github.com/owner/repo/zip/refs/heads/main",
] as const;

const BYTE_UNITS = ["B", "KB", "MB", "GB", "TB", "PB"] as const;

/** 按 1024 进制格式化体积；负数与非法值显示为破折号，避免表格里出现 NaN。 */
export function formatBytes(bytes: number): string {
	if (!Number.isFinite(bytes) || bytes < 0) return "—";
	if (bytes < 1024) return `${Math.round(bytes)} B`;
	let value = bytes;
	let unit = 0;
	while (value >= 1024 && unit < BYTE_UNITS.length - 1) {
		value /= 1024;
		unit += 1;
	}
	let digits = value >= 100 ? 0 : value >= 10 ? 1 : 2;
	// 1023.5 这类值四舍五入后会变成 1024，必须再进一位，否则界面上出现「1024 KB」这种非法读数。
	if (Number(value.toFixed(digits)) >= 1024 && unit < BYTE_UNITS.length - 1) {
		value /= 1024;
		unit += 1;
		digits = 0;
	}
	return `${Number(value.toFixed(digits))} ${BYTE_UNITS[unit]}`;
}

const RATE_UNITS = ["B/s", "KiB/s", "MiB/s", "GiB/s", "TiB/s"] as const;

/**
 * 速率按 1024 进制换算，单位是 MiB/s 而不是 MB/s：节点配置的原始值就是 10485760（10 * 1024 * 1024）。
 * 整数不带小数点（10 MiB/s），非整数保留一位（1.5 MiB/s）；0 沿用节点的"不限速"约定。
 */
export function formatBytesPerSecond(bytes: number): string {
	if (!Number.isFinite(bytes) || bytes < 0) return "—";
	if (bytes === 0) return "不限速";
	let value = bytes;
	let unit = 0;
	while (value >= 1024 && unit < RATE_UNITS.length - 1) {
		value /= 1024;
		unit += 1;
	}
	// 输入是整数字节，除以 1024 的倍数在二进制浮点里是精确的，Number.isInteger 判定可靠；
	// 不整除时只留一位小数，避免 9.999999 这种毛刺出现在界面上。
	const render = (): number => (unit === 0 ? Math.round(value) : Number.isInteger(value) ? value : Number(value.toFixed(1)));
	let shown = render();
	// 同 formatBytes：999.95 KiB/s 会被渲染成 1024，需要进位成 1 MiB/s。
	if (unit > 0 && shown >= 1024 && unit < RATE_UNITS.length - 1) {
		value /= 1024;
		unit += 1;
		shown = render();
	}
	return `${shown} ${RATE_UNITS[unit]}`;
}

/**
 * 相对时间。GitHub 的发布时间对读者来说"多久以前"比精确到分更有用；
 * 传 now 是为了让调用方在同一个渲染里保持多个时间一致。
 */
export function formatRelativeTime(iso: string, now = Date.now()): string {
	if (!iso) return "";
	const time = Date.parse(iso);
	if (Number.isNaN(time)) return "";
	const diff = now - time;
	if (diff < 60_000) return "刚刚";
	const minutes = Math.floor(diff / 60_000);
	if (minutes < 60) return `${minutes} 分钟前`;
	const hours = Math.floor(minutes / 60);
	if (hours < 24) return `${hours} 小时前`;
	const days = Math.floor(hours / 24);
	if (days < 30) return `${days} 天前`;
	const months = Math.floor(days / 30);
	if (months < 12) return `${months} 个月前`;
	return `${Math.floor(months / 12)} 年前`;
}

/** 下载量：GitHub 的计数可能上万，用"万"比五位数字好读。 */
export function formatCount(count: number): string {
	if (!Number.isFinite(count) || count < 0) return "0";
	if (count < 10_000) return count.toLocaleString("zh-CN");
	return `${Number((count / 10_000).toFixed(1))} 万`;
}

/** 把 config 与错误折叠成一个可直接渲染的徽标，页面不用再判断三四个布尔值。 */
export function githubAccelStatus(config: GithubAccelConfig | null, loadError = ""): GithubAccelStatus {
	if (loadError) return { tone: "warn", label: "状态未知", detail: loadError };
	if (!config) return { tone: "off", label: "读取配置中", detail: "正在读取加速节点的配置…" };
	if (!config.enabled) return { tone: "off", label: "功能已关闭", detail: "站点已关闭 GitHub 加速下载，请联系管理员开启。" };
	if (!config.configured) return { tone: "off", label: "加速节点未配置", detail: "主站没有设置 GITHUB_ACCEL_BASE_URLS（或 GITHUB_ACCEL_BASE_URL），暂时只能解析地址，不能下载。" };
	if (!config.online) return { tone: "warn", label: "加速节点不可达", detail: "主站访问不到任何加速线路，请检查域名、端口和防火墙。" };
	const access = config.publicAllowed ? "已开放公开下载" : "仅签名下载";
	if (config.routes.length > 1) return { tone: "ok", label: "加速节点已就绪", detail: `${config.routes.length} 条加速线路可选 · ${access}` };
	return { tone: "ok", label: "加速节点已就绪", detail: `${config.acceleratorBase || "加速节点"} · ${access}` };
}

/** 浏览器端测速结果：只有 ok 为 true 时 latencyMs 才代表有效延迟。 */
export type GithubRouteProbe = {
	id: string;
	ok: boolean;
	latencyMs?: number;
	error?: string;
};

export type GithubRouteProbeOptions = {
	fetcher?: typeof fetch;
	timeoutMs?: number;
	now?: () => number;
};

export const GITHUB_ACCEL_PROBE_TIMEOUT_MS = 4000;

/** 和主站一致，严格确认响应来自 GitHub 加速节点，而不是同域下返回 ok:true 的其它服务。 */
export function isGithubAccelHealth(body: unknown): body is { ok: true; version: string; publicAllowed: boolean } {
	if (!body || typeof body !== "object" || Array.isArray(body)) return false;
	const record = body as Record<string, unknown>;
	return record.ok === true
		&& typeof record.version === "string"
		&& record.version.trim().length > 0
		&& typeof record.publicAllowed === "boolean";
}

/**
 * 从当前浏览器探测单条线路。延迟包含 DNS、TLS 与请求往返，更接近用户实际访问体验；
 * 这是粗略排序，不下载文件。请求不带凭据，避免向 CDN 暴露主站 Cookie。
 */
export async function probeGithubRoute(route: GithubAccelRoute, options: GithubRouteProbeOptions = {}): Promise<GithubRouteProbe> {
	const fetcher = options.fetcher ?? fetch;
	const now = options.now ?? (() => (typeof performance !== "undefined" ? performance.now() : Date.now()));
	const controller = new AbortController();
	let timedOut = false;
	const timer = setTimeout(() => {
		timedOut = true;
		controller.abort();
	}, options.timeoutMs ?? GITHUB_ACCEL_PROBE_TIMEOUT_MS);
	const startedAt = now();
	try {
		const base = route.baseUrl.replace(/\/+$/u, "");
		const response = await fetcher(base + "/api/health?_=" + Date.now(), {
			method: "GET",
			mode: "cors",
			cache: "no-store",
			credentials: "omit",
			redirect: "follow",
			signal: controller.signal,
		});
		if (!response.ok) return { id: route.id, ok: false, error: `HTTP ${response.status}` };
		let body: unknown;
		try {
			body = await response.json();
		} catch {
			return { id: route.id, ok: false, error: "响应不是合法 JSON" };
		}
		if (!isGithubAccelHealth(body)) return { id: route.id, ok: false, error: "不是 GitHub 加速节点" };
		const latencyMs = Math.max(0, Math.round(now() - startedAt));
		return { id: route.id, ok: true, latencyMs };
	} catch {
		return { id: route.id, ok: false, error: timedOut ? "请求超时" : "网络不可用" };
	} finally {
		clearTimeout(timer);
	}
}

/** 并行测速，结果顺序与传入的线路顺序一致。 */
export async function probeGithubRoutes(routes: GithubAccelRoute[], options: GithubRouteProbeOptions = {}): Promise<GithubRouteProbe[]> {
	return Promise.all(routes.map((route) => probeGithubRoute(route, options)));
}

/** 只从成功结果里取延迟最小的线路；平局按配置顺序，全部失败时返回空字符串。 */
export function chooseFastestGithubRoute(results: GithubRouteProbe[]): string {
	let fastest: GithubRouteProbe | null = null;
	for (const result of results) {
		if (!result.ok || typeof result.latencyMs !== "number" || !Number.isFinite(result.latencyMs) || result.latencyMs < 0) continue;
		if (!fastest || result.latencyMs < (fastest.latencyMs as number)) fastest = result;
	}
	return fastest?.id ?? "";
}

export function formatGithubLatency(latencyMs: number): string {
	if (!Number.isFinite(latencyMs) || latencyMs < 0) return "—";
	return `${Math.round(latencyMs)} ms`;
}

/** 判别辅助：让调用方在拿到 GithubResolved 后安全地收窄到某个分支。 */
export function isResolvedKind<K extends GithubResolved["kind"]>(
	value: GithubResolved,
	kind: K,
): value is Extract<GithubResolved, { kind: K }> {
	return value.kind === kind;
}

/** repo / release / file 三种结果都带 owner 和 repo，用来拉 Release 列表。 */
export function resolvedRepo(resolved: GithubResolved): { owner: string; repo: string } | null {
	return resolved.kind === "invalid" ? null : { owner: resolved.owner, repo: resolved.repo };
}

/** kind=release 时需要自动展开的 tag。 */
export function releaseTagOf(resolved: GithubResolved): string {
	return resolved.kind === "release" ? resolved.tag : "";
}

/**
 * 比较两个 GitHub 下载地址是否指向同一个资产：resolve 返回的地址可能保留了
 * 百分号编码，而 Release 列表里的 url 可能是解码后的，直接字符串比较会漏匹配。
 */
export function matchesGithubAsset(url: string, assetUrl: string): boolean {
	return Boolean(url && assetUrl) && normalizeAssetUrl(url) === normalizeAssetUrl(assetUrl);
}

function normalizeAssetUrl(url: string): string {
	const clean = url.trim().split("?")[0]?.split("#")[0] ?? "";
	try {
		return decodeURIComponent(clean);
	} catch {
		return clean;
	}
}
