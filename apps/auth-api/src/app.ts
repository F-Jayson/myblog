import cors from "cors";
import express, { type Express, type NextFunction, type Request, type Response } from "express";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { config, type AuthRuntimeConfig } from "./config.js";
import { createApiRouter, type ApiDeps } from "./apiRoutes.js";
import { createMailer, type Mailer } from "./mailer.js";
import { createOidcRouter, discoveryDocument, type OidcDeps } from "./oidcRoutes.js";
import type { AuthStore } from "./repository.js";
import { createDefaultSigningKeyManager } from "./signingKeys.js";
import { securityHeaders } from "./session.js";

export type AuthAppDeps = {
	config?: AuthRuntimeConfig;
	store: AuthStore;
	mailer?: Mailer;
	/** 覆写签名密钥提供者（测试里可直接注入内存密钥）。 */
	signingKeys?: OidcDeps["signingKeys"];
	now?: () => Date;
	/** SPA 构建产物目录；`null` 表示完全跳过静态托管（便于单测）。 */
	webDistDir?: string | null;
	/** 是否挂载账号中心与 API 路由（默认 true）。 */
	withApi?: boolean;
};

/** 账号中心 SPA 的前端路由前缀（`/account/*` 等由前缀匹配处理）。 */
const SPA_EXACT = new Set(["/", "/login", "/register", "/forgot-password", "/reset-password"]);
const SPA_PREFIXES = ["/account", "/admin"];

/**
 * 判断某个路径是否应交由 SPA 的 index.html 处理。
 * 用前缀判断而不是注册 `"/account/*"` 通配路由：Express 5 的 path-to-regexp v8
 * 已不再接受裸 `*`，且前缀匹配对多级路径更直观。
 */
function isSpaPath(pathname: string, cfg: AuthRuntimeConfig) {
	if (SPA_EXACT.has(pathname)) return true;
	for (const prefix of SPA_PREFIXES) {
		if (pathname === prefix || pathname.startsWith(`${prefix}/`)) return true;
	}
	if (cfg.issuerPath) {
		if (pathname === cfg.issuerPath) return true;
		const accountBase = `${cfg.issuerPath}/account`;
		if (pathname === accountBase || pathname.startsWith(`${accountBase}/`)) return true;
	}
	return false;
}

export function createAuthApp(deps: AuthAppDeps): Express {
	const cfg = deps.config ?? config;
	const app = express();
	app.disable("x-powered-by");
	// 只有明确部署在反向代理后面才信任 X-Forwarded-*，否则 req.ip 可能是代理地址。
	if (cfg.trustProxy) app.set("trust proxy", 1);

	// 签名密钥中缓存了 PEM，Cookie 里带会话令牌，安全头必须在最前面。
	app.use(securityHeaders());

	const oidcDeps: OidcDeps = {
		config: cfg,
		store: deps.store,
		signingKeys: deps.signingKeys ?? createDefaultSigningKeyManager(deps.store),
		now: deps.now,
	};
	const apiDeps: ApiDeps = { ...oidcDeps, mailer: deps.mailer ?? createMailer() };

	// token 端点必须支持 application/x-www-form-urlencoded（OIDC 标准），
	// 其余接口使用 JSON。
	app.use(express.json({ limit: "256kb" }));
	app.use(express.urlencoded({ extended: false, limit: "64kb" }));

	/* ------------------------------ Discovery ------------------------------ */
	// 根级 well-known 与 issuer 内的 well-known 返回同一份文档：
	// 部分客户端按 host 探测，部分客户端按 issuer 探测，两者都要可用。
	const wellKnown = (_req: Request, res: Response) => {
		res.set({
			"Cache-Control": "no-store",
			Pragma: "no-cache",
			"Access-Control-Allow-Origin": "*",
		});
		res.type("application/json").send(JSON.stringify(discoveryDocument(cfg)));
	};
	app.get("/.well-known/openid-configuration", wellKnown);
	app.get("/.well-known/oauth-authorization-server", wellKnown);

	/* --------------------------------- OIDC -------------------------------- */
	const oidcRouter = createOidcRouter(oidcDeps);
	if (cfg.issuerPath) app.use(cfg.issuerPath, oidcRouter);
	// issuerPath 为空时把协议端点直接暴露在根路径。
	else app.use("/", oidcRouter);

	/* ----------------------------- 账号中心 API ---------------------------- */
	if (deps.withApi !== false) {
		const corsOrigins = Array.from(new Set([cfg.publicOrigin, ...(cfg.allowedOrigins ?? [])]));
		app.use(
			"/api",
			cors({
				origin: corsOrigins,
				credentials: true,
				methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
				maxAge: 600,
			}),
		);
		app.use("/api", createApiRouter(apiDeps));
	}

	/* ------------------------------ 静态资源 ------------------------------- */
	const distDir = deps.webDistDir === null ? null : resolve(process.cwd(), deps.webDistDir ?? cfg.webDistDir);
	const indexHtml = distDir ? resolve(distDir, "index.html") : null;
	const spaAvailable = Boolean(distDir && indexHtml && existsSync(distDir) && existsSync(indexHtml));
	if (distDir && indexHtml && spaAvailable) {
		app.use(
			express.static(distDir, {
				index: false,
				maxAge: "1h",
				setHeaders(res, path) {
					// 带内容哈希的资源可以长缓存，其余（含 HTML）必须每次校验。
					if (/\.(?:js|css|woff2?|png|jpe?g|svg|avif|webp|ico)$/iu.test(path)) {
						res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
					} else {
						res.setHeader("Cache-Control", "no-cache");
					}
				},
			}),
		);
		app.use((req, res, next) => {
			if (req.method !== "GET" && req.method !== "HEAD") {
				next();
				return;
			}
			if (!isSpaPath(req.path, cfg)) {
				next();
				return;
			}
			res.set("Cache-Control", "no-cache");
			res.sendFile(indexHtml as string);
		});
	}

	/* -------------------------------- 健康检查 ----------------------------- */
	app.get("/healthz", (_req, res) => {
		res.json({ ok: true, issuer: cfg.issuer });
	});

	/* --------------------------------- 兜底 -------------------------------- */
	app.use((_req, res) => {
		res.status(404).json({ error: "Not Found" });
	});

	app.use((error: unknown, req: Request, res: Response, _next: NextFunction) => {
		const message = error instanceof Error ? error.message : String(error);
		console.error(`[auth-api] ${req.method} ${req.originalUrl} 未处理异常`, message);
		if (res.headersSent) {
			res.end();
			return;
		}
		// 生产环境不回显内部错误细节，避免泄漏实现信息。
		res.status(500).json({
			error: "服务器内部错误",
			...(cfg.env !== "production" ? { detail: message } : {}),
		});
	});

	return app;
}
