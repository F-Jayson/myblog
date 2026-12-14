import dotenv from "dotenv";
import { fileURLToPath } from "node:url";

dotenv.config({ path: fileURLToPath(new URL("../../../.env", import.meta.url)) });
dotenv.config({ path: fileURLToPath(new URL("../.env", import.meta.url)), override: false });

function text(value: string | undefined, fallback: string) {
	const trimmed = value?.trim();
	return trimmed ? trimmed : fallback;
}

function numberFromEnv(value: string | undefined, fallback: number) {
	const trimmed = value?.trim();
	// `Number("")` is 0, not NaN — an empty variable must fall back rather than
	// silently configuring a zero port.
	if (!trimmed) return fallback;
	const parsed = Number(trimmed);
	return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function booleanFromEnv(value: string | undefined, fallback = false) {
	const normalized = value?.trim().toLowerCase();
	if (!normalized) return fallback;
	return ["true", "1", "yes", "on"].includes(normalized);
}

/** 允许 `http://localhost` 之类的回环地址，其余必须是 HTTPS。 */
function parsePublicUrl(raw: string, label: string) {
	let url: URL;
	try {
		url = new URL(raw);
	} catch {
		throw new Error(`${label} 不是合法的绝对 URL：${raw}`);
	}
	const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
	if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) {
		throw new Error(`${label} 必须是 HTTPS（回环地址可使用 HTTP）：${raw}`);
	}
	if (url.username || url.password) throw new Error(`${label} 不能包含用户名或密码：${raw}`);
	if (url.search || url.hash) throw new Error(`${label} 不能包含查询串或片段：${raw}`);
	return url;
}

/** `/realms/fjayson`（无结尾斜杠）；根路径时为空字符串。 */
function normalizeIssuerPath(raw: string) {
	const trimmed = raw.trim();
	if (!trimmed || trimmed === "/") return "";
	if (!trimmed.startsWith("/")) throw new Error(`AUTH_ISSUER_PATH 必须以 / 开头：${trimmed}`);
	const withoutTrailing = trimmed.replace(/\/+$/u, "");
	if (withoutTrailing.includes("//")) throw new Error(`AUTH_ISSUER_PATH 不能包含 //：${trimmed}`);
	if (/[\s?#.]{1,}/u.test(withoutTrailing)) throw new Error(`AUTH_ISSUER_PATH 不合法：${trimmed}`);
	return withoutTrailing;
}

export type AuthRuntimeConfig = {
	env: string;
	host: string;
	port: number;
	trustProxy: boolean;
	/** 对外可见的 issuer，必须与 Discovery 文档中的 `issuer` 完全一致。 */
	issuer: string;
	/** issuer 在站点内的路径前缀（Keycloak 兼容默认 `/realms/fjayson`）。 */
	issuerPath: string;
	publicOrigin: string;
	publicUrl: string;
	/**
	 * 额外允许的来源（`AUTH_ALLOWED_ORIGINS`，逗号分隔）。
	 * 用于 `auth.fjayson.com` 与 `cdn-auth.fjayson.com` 这类同站多域名部署。
	 */
	allowedOrigins: string[];
	/** HTTPS 部署才写入 `__Host-` 前缀的安全 Cookie。 */
	secureCookies: boolean;
	siteName: string;
	registrationEnabled: boolean;
	passwordResetEnabled: boolean;
	avatar: { blogOrigin: string; signingSecret: string };
	webDistDir: string;
	sessionSecret: string;
	db: {
		host: string;
		port: number;
		database: string;
		user: string;
		password: string;
		connectionLimit: number;
	};
	smtp: {
		host: string;
		port: number;
		secure: boolean;
		user: string;
		pass: string;
		from: string;
	};
};

/**
 * 解析 `AUTH_ALLOWED_ORIGINS`（逗号分隔的额外来源）。
 * 只接受纯 origin，避免把路径或查询串混进 Origin 比较。
 */
function parseAllowedOrigins(raw: string | undefined, label: string) {
	if (!raw?.trim()) return [];
	const origins: string[] = [];
	for (const piece of raw.split(",")) {
		const trimmed = piece.trim();
		if (!trimmed) continue;
		const url = parsePublicUrl(trimmed, label);
		if (url.pathname !== "/") throw new Error(`${label} 中的每一项都必须是纯来源（不能带路径）：${trimmed}`);
		if (!origins.includes(url.origin)) origins.push(url.origin);
	}
	return origins;
}

function readConfig(): AuthRuntimeConfig {
	const env = text(process.env.NODE_ENV, "development");
	const isProduction = env === "production";
	const issuerUrl = parsePublicUrl(text(process.env.AUTH_ISSUER, "https://auth.fjayson.com/realms/fjayson"), "AUTH_ISSUER");
	const publicOriginUrl = parsePublicUrl(
		text(process.env.AUTH_PUBLIC_ORIGIN, "https://auth.fjayson.com"),
		"AUTH_PUBLIC_ORIGIN",
	);
	if (publicOriginUrl.pathname !== "/") throw new Error("AUTH_PUBLIC_ORIGIN 必须是单一站点来源，不能带路径");

	const issuerPath = normalizeIssuerPath(text(process.env.AUTH_ISSUER_PATH, "/realms/fjayson"));
	// AUTH_ISSUER 与 AUTH_ISSUER_PATH 描述同一件事，不一致会让 Discovery 里的
	// 端点地址整体错位（客户端拿到的 authorization_endpoint 直接 404），
	// 因此这里强制校验而不是运行时静默拼接出错。
	const issuerPathname = issuerUrl.pathname.replace(/\/+$/u, "");
	if (issuerPathname !== issuerPath) {
		throw new Error(
			`AUTH_ISSUER 的路径（${issuerPathname || "/"}）必须与 AUTH_ISSUER_PATH（${issuerPath || "/"}）一致`,
		);
	}

	return {
		env,
		host: text(process.env.HOST ?? process.env.AUTH_HOST, "127.0.0.1"),
		port: numberFromEnv(process.env.PORT ?? process.env.AUTH_PORT, 5980),
		// 生产环境默认信任反向代理（部署形态是 Nginx -> 127.0.0.1:5980），
		// 否则 req.ip 永远是代理地址，登录限流会把所有用户算成同一个来源。
		// 开发/测试默认不信任，避免直连时伪造 X-Forwarded-For 绕过限流。
		trustProxy: booleanFromEnv(process.env.AUTH_TRUST_PROXY ?? process.env.TRUST_PROXY, isProduction),
		issuer: issuerUrl.href.replace(/\/+$/u, ""),
		issuerPath,
		publicOrigin: publicOriginUrl.origin,
		publicUrl: publicOriginUrl.href.replace(/\/+$/u, ""),
		allowedOrigins: parseAllowedOrigins(process.env.AUTH_ALLOWED_ORIGINS, "AUTH_ALLOWED_ORIGINS"),
		secureCookies: publicOriginUrl.protocol === "https:" || issuerUrl.protocol === "https:",
		siteName: text(process.env.AUTH_SITE_NAME, "Jayson 统一账号"),
		registrationEnabled: booleanFromEnv(process.env.AUTH_REGISTRATION_ENABLED, true),
		passwordResetEnabled: booleanFromEnv(process.env.AUTH_PASSWORD_RESET_ENABLED, true),
		avatar: {
			blogOrigin: text(process.env.AVATAR_BLOG_ORIGIN, "https://blog.fjayson.com").replace(/\/+$/u, ""),
			signingSecret: text(process.env.AVATAR_SIGNING_SECRET, ""),
		},
		webDistDir: text(process.env.WEB_DIST_DIR, "../auth-web/dist"),
		sessionSecret: text(process.env.SESSION_SECRET, ""),
		db: {
			host: text(process.env.MYSQL_HOST, "127.0.0.1"),
			port: numberFromEnv(process.env.MYSQL_PORT, 3306),
			database: text(process.env.MYSQL_DATABASE, "jayson_auth"),
			user: text(process.env.MYSQL_USER, "root"),
			password: process.env.MYSQL_PASSWORD ?? "",
			connectionLimit: numberFromEnv(process.env.MYSQL_CONNECTION_LIMIT, 10),
		},
		smtp: {
			host: text(process.env.SMTP_HOST, ""),
			port: numberFromEnv(process.env.SMTP_PORT, 465),
			secure: booleanFromEnv(process.env.SMTP_SECURE, true),
			user: text(process.env.SMTP_USER, ""),
			pass: process.env.SMTP_PASS ?? "",
			from: text(process.env.SMTP_FROM, "Jayson 统一账号 <no-reply@fjayson.com>"),
		},
	};
}

export const config: AuthRuntimeConfig = readConfig();

/** 与 Keycloak / `apps/api/src/commentOidc.ts` 契约一致的端点路径。 */
export function issuerEndpoints(cfg: Pick<AuthRuntimeConfig, "issuer" | "issuerPath">) {
	const base = `${cfg.issuer}/protocol/openid-connect`;
	const site = cfg.issuerPath && cfg.issuer.endsWith(cfg.issuerPath)
		? cfg.issuer.slice(0, cfg.issuer.length - cfg.issuerPath.length)
		: cfg.issuer;
	return {
		authorization: `${base}/auth`,
		token: `${base}/token`,
		userinfo: `${base}/userinfo`,
		logout: `${base}/logout`,
		jwks: `${base}/certs`,
		discovery: `${cfg.issuer}/.well-known/openid-configuration`,
		/** 账号中心（SPA）入口。 */
		account: `${site}${cfg.issuerPath}/account`,
	};
}

export const SESSION_TTL_SECONDS = 12 * 60 * 60;
export const SESSION_REMEMBER_TTL_SECONDS = 30 * 24 * 60 * 60;
export const ACCESS_TOKEN_TTL_SECONDS = 3600;
export const AUTH_CODE_TTL_SECONDS = 60;
export const AUTH_TX_TTL_SECONDS = 600;
export const EMAIL_CODE_TTL_SECONDS = 600;
export const EMAIL_CODE_RESEND_SECONDS = 60;

if (config.env === "production") {
	if (!config.sessionSecret) {
		console.warn("[auth-api] SESSION_SECRET 未配置：请确认会话 Cookie 的部署策略");
	}
	if (config.registrationEnabled && !config.smtp.host) {
		console.warn("[auth-api] 注册已开启但 SMTP_HOST 未配置：邮箱验证码无法发送");
	}
	if (!config.avatar.signingSecret) {
		console.warn("[auth-api] AVATAR_SIGNING_SECRET 未配置：注册头像选择将不被接受");
	}
}
