import { randomUUID } from "node:crypto";
import type { CookieOptions, NextFunction, Request, RequestHandler, Response } from "express";
import { type AuthRuntimeConfig, SESSION_REMEMBER_TTL_SECONDS, SESSION_TTL_SECONDS } from "./config.js";
import { randomToken, sha256Hex } from "./crypto.js";
import type { AuthSession, AuthStore, AuthUser } from "./repository.js";

/* -------------------------------------------------------------------------- */
/*                                  Cookie 约定                                */
/* -------------------------------------------------------------------------- */

/**
 * HTTPS 部署使用 `__Host-` 前缀（强制 Secure + Path=/ + 无 Domain），
 * 本地 HTTP 开发退化为普通名称，避免浏览器直接丢弃 Cookie。
 */
export function sessionCookieName(cfg: AuthRuntimeConfig) {
	return cfg.secureCookies ? "__Host-jayson-auth" : "jayson-auth-dev";
}

export function cookieOptions(cfg: AuthRuntimeConfig, maxAgeSeconds?: number): CookieOptions {
	const options: CookieOptions = {
		httpOnly: true,
		secure: cfg.secureCookies,
		sameSite: "lax",
		path: "/",
	};
	if (maxAgeSeconds !== undefined) options.maxAge = maxAgeSeconds * 1000;
	return options;
}

export function parseCookies(header: string | undefined) {
	const result = new Map<string, string>();
	if (!header) return result;
	for (const part of header.split(";")) {
		const index = part.indexOf("=");
		if (index < 1) continue;
		const name = part.slice(0, index).trim();
		const value = part.slice(index + 1).trim();
		if (!name) continue;
		try {
			result.set(name, decodeURIComponent(value));
		} catch {
			result.set(name, value);
		}
	}
	return result;
}

export function readSessionToken(req: Request, cfg: AuthRuntimeConfig) {
	const raw = parseCookies(req.get("cookie")).get(sessionCookieName(cfg));
	if (!raw) return null;
	// 令牌形态固定为 43 字符 base64url（32 字节），先做形态校验再查库。
	return /^[A-Za-z0-9_-]{43}$/u.test(raw) ? raw : null;
}

/* -------------------------------------------------------------------------- */
/*                                  会话读写                                   */
/* -------------------------------------------------------------------------- */

export type AuthContext = { user: AuthUser; session: AuthSession };

export function sessionTtlSeconds(rememberMe: boolean) {
	return rememberMe ? SESSION_REMEMBER_TTL_SECONDS : SESSION_TTL_SECONDS;
}

/** 创建会话并把明文令牌写回 Cookie（明文只在响应中出现一次）。 */
export async function startSession(
	deps: { store: AuthStore; config: AuthRuntimeConfig; now?: () => Date },
	input: { user: AuthUser; res: Response; rememberMe: boolean; userAgent?: string | null; ipAddress?: string | null },
) {
	const now = (deps.now ?? (() => new Date()))();
	const token = randomToken(32);
	const ttl = sessionTtlSeconds(input.rememberMe);
	const session = await deps.store.createSession({
		id: randomUUID(),
		userId: input.user.id,
		tokenHash: sha256Hex(token),
		userAgent: (input.userAgent ?? "").slice(0, 512) || null,
		ipAddress: (input.ipAddress ?? "").slice(0, 64) || null,
		rememberMe: input.rememberMe,
		expiresAt: new Date(now.getTime() + ttl * 1000),
	});
	input.res.cookie(sessionCookieName(deps.config), token, cookieOptions(deps.config, ttl));
	return session;
}

export function clearSessionCookie(res: Response, cfg: AuthRuntimeConfig) {
	// 同时清理两种命名，防止从 HTTP 环境切到 HTTPS 后残留旧 Cookie。
	res.clearCookie(sessionCookieName(cfg), cookieOptions(cfg));
	res.clearCookie("__Host-jayson-auth", cookieOptions({ ...cfg, secureCookies: true }));
	res.clearCookie("jayson-auth-dev", cookieOptions({ ...cfg, secureCookies: false }));
}

/** 读取并校验当前会话。过期/已撤销/用户被停用时返回 null。 */
export async function loadAuthContext(
	deps: { store: AuthStore; config: AuthRuntimeConfig; now?: () => Date },
	req: Request,
): Promise<AuthContext | null> {
	const token = readSessionToken(req, deps.config);
	if (!token) return null;
	const session = await deps.store.findSessionByTokenHash(sha256Hex(token));
	if (!session) return null;
	const now = (deps.now ?? (() => new Date()))();
	if (session.revokedAt) return null;
	if (Date.parse(session.expiresAt) <= now.getTime()) return null;
	const user = await deps.store.findUserById(session.userId);
	if (!user || !user.isActive) return null;
	return { user, session };
}

/* -------------------------------------------------------------------------- */
/*                               中间件与 CSRF                                 */
/* -------------------------------------------------------------------------- */

/** 请求自身的来源（含反代协议），用于同源判定与绝对 URL 生成。 */
export function requestOrigin(req: Request, cfg: AuthRuntimeConfig) {
	const forwardedProto = req.get("x-forwarded-proto")?.split(",")[0]?.trim();
	const protocol = forwardedProto || req.protocol;
	const host = req.get("x-forwarded-host")?.split(",")[0]?.trim() || req.get("host");
	if (!host) return cfg.publicOrigin;
	return `${protocol}://${host}`;
}

function allowedOrigins(cfg: AuthRuntimeConfig, req: Request) {
	const origins = new Set<string>([cfg.publicOrigin]);
	try {
		origins.add(new URL(cfg.issuer).origin);
	} catch {
		// issuer 已在 config 阶段校验过，这里只做兜底。
	}
	// 同站多域名部署（例如 auth.fjayson.com + cdn-auth.fjayson.com）由运维显式声明。
	for (const origin of cfg.allowedOrigins ?? []) origins.add(origin);
	// 请求自身来源：开发时通过 127.0.0.1 与 localhost 交替访问也能通过同源校验。
	origins.add(requestOrigin(req, cfg));
	return origins;
}

/**
 * 写操作的同源校验：优先看 `Origin`，其次 `Referer`，两者都没有则拒绝。
 * 这是 Cookie 会话下最可靠的 CSRF 防线（SameSite=Lax 只是第一层）。
 */
export function isSameOrigin(req: Request, cfg: AuthRuntimeConfig) {
	const origins = allowedOrigins(cfg, req);
	const origin = req.get("origin");
	if (origin) return origins.has(origin);
	const referer = req.get("referer");
	if (referer) {
		try {
			return origins.has(new URL(referer).origin);
		} catch {
			return false;
		}
	}
	return false;
}

export function sameOriginGuard(cfg: AuthRuntimeConfig): RequestHandler {
	return (req: Request, res: Response, next: NextFunction) => {
		if (!["POST", "PUT", "PATCH", "DELETE"].includes(req.method)) {
			next();
			return;
		}
		if (!isSameOrigin(req, cfg)) {
			res.status(403).json({ error: "来源校验失败，请刷新页面后重试" });
			return;
		}
		next();
	};
}

/** 安全响应头：账号中心是自建 SPA，只允许同源脚本与内联样式。 */
export function securityHeaders(): RequestHandler {
	return (_req: Request, res: Response, next: NextFunction) => {
		res.setHeader("X-Content-Type-Options", "nosniff");
		res.setHeader("Referrer-Policy", "no-referrer");
		res.setHeader("X-Frame-Options", "DENY");
		next();
	};
}

export type UserJson = {
	id: string;
	username: string;
	nickname: string;
	email: string;
	emailVerified: boolean;
	avatarUrl: string | null;
	avatarSource: string | null;
	role: "user" | "admin";
	/** 管理后台需要据此显示启用/停用状态并做切换。 */
	isActive: boolean;
	createdAt: string;
	lastLoginAt: string | null;
};

export function publicUser(user: AuthUser): UserJson {
	return {
		id: user.id,
		username: user.username,
		nickname: user.nickname,
		email: user.email,
		emailVerified: user.emailVerified,
		avatarUrl: user.avatarUrl,
		avatarSource: user.avatarSource,
		role: user.role,
		isActive: user.isActive,
		createdAt: user.createdAt,
		lastLoginAt: user.lastLoginAt,
	};
}
