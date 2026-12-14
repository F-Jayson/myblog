import { randomUUID } from "node:crypto";
import { Router, type Request, type RequestHandler, type Response } from "express";
import {
	ACCESS_TOKEN_TTL_SECONDS,
	AUTH_CODE_TTL_SECONDS,
	AUTH_TX_TTL_SECONDS,
	type AuthRuntimeConfig,
	issuerEndpoints,
} from "./config.js";
import { randomToken, sha256Hex, signRs256Jwt, verifyPkceS256, type RsaPublicJwk } from "./crypto.js";
import type { AuthClient, AuthCode, AuthSession, AuthStore, AuthUser, SigningKeyRecord } from "./repository.js";
import { clearSessionCookie, loadAuthContext } from "./session.js";

/* -------------------------------------------------------------------------- */
/*                                 依赖与工具                                  */
/* -------------------------------------------------------------------------- */

export type SigningKeyProvider = () => Promise<{ active: SigningKeyRecord; all: SigningKeyRecord[] }>;

export type OidcDeps = {
	config: AuthRuntimeConfig;
	store: AuthStore;
	/** 返回当前用于签名的密钥与全部可用公钥（JWKS）。 */
	signingKeys: SigningKeyProvider;
	now?: () => Date;
};

const NO_STORE = { "Cache-Control": "no-store", Pragma: "no-cache" } as const;

const CORS_ANY = {
	"Access-Control-Allow-Origin": "*",
	"Access-Control-Allow-Methods": "GET, POST, OPTIONS",
	"Access-Control-Allow-Headers": "Authorization, Content-Type",
	"Access-Control-Max-Age": "600",
} as const;

function corsAny(_req: Request, res: Response, next: () => void) {
	for (const [key, value] of Object.entries(CORS_ANY)) res.setHeader(key, value);
	next();
}

function now(deps: OidcDeps) {
	return (deps.now ?? (() => new Date()))();
}

function escapeHtml(value: string) {
	return value
		.replace(/&/gu, "&amp;")
		.replace(/</gu, "&lt;")
		.replace(/>/gu, "&gt;")
		.replace(/"/gu, "&quot;")
		.replace(/'/gu, "&#39;");
}

/**
 * 客户端或 redirect_uri 未通过校验时的错误页。
 * OAuth 2.0 安全最佳实践要求此时**绝不重定向**到未验证的地址，
 * 否则任何注册了任意 redirect_uri 的攻击者都能劫持授权码。
 */
function renderErrorPage(res: Response, status: number, error: string, description: string, cfg: AuthRuntimeConfig) {
	res.status(status).type("html").send(`<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(error)} · ${escapeHtml(cfg.siteName)}</title>
<style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#f4f7f5;
font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;color:#1f2a30;padding:24px}
.card{max-width:560px;background:#fff;border-radius:14px;padding:28px;box-shadow:0 1px 3px rgba(16,32,24,.08)}
h1{margin:0 0 12px;font-size:19px}p{margin:0 0 8px;color:#4a5a63;line-height:1.7;font-size:14px}
code{background:#eef4f0;border-radius:6px;padding:2px 6px;font-size:12px;color:#1d4e89}</style></head>
<body><div class="card"><h1>无法继续授权请求</h1>
<p><code>${escapeHtml(error)}</code></p><p>${escapeHtml(description)}</p></div></body></html>`);
}

/** scope 规范化：校验字符集、去重并保序。 */
export function normalizeScope(raw: unknown): string | null {
	if (typeof raw !== "string" || !raw.trim()) return null;
	if (raw.length > 255) return null;
	const unique: string[] = [];
	for (const part of raw.trim().split(/\s+/u)) {
		if (!/^[\x21\x23-\x5b\x5d-\x7e]{1,64}$/u.test(part)) return null;
		if (!unique.includes(part)) unique.push(part);
	}
	return unique.length ? unique.join(" ") : null;
}

function boundedString(value: unknown, maxLength: number) {
	if (typeof value !== "string") return null;
	if (!value || value.length > maxLength) return null;
	// 拒绝控制字符，避免把 CR/LF 之类塞进 Location 头造成响应拆分。
	if (/[\u0000-\u001f\u007f]/u.test(value)) return null;
	return value;
}

/** redirect_uri 必须与注册值逐字符精确匹配。 */
function findRedirectUri(client: AuthClient, candidate: string) {
	return client.redirectUris.find((uri) => uri === candidate) ?? null;
}

/**
 * post_logout_redirect_uri 允许末尾 `*` 通配（如 `https://kb.fjayson.com/*`），
 * 也允许与任一已注册 redirect_uri / web_origin 同源的地址。
 */
export function matchPostLogoutRedirect(client: AuthClient, candidate: string) {
	if (!candidate) return false;
	if (client.postLogoutRedirectUris.includes(candidate)) return true;

	for (const pattern of client.postLogoutRedirectUris) {
		if (!pattern.endsWith("*")) continue;
		const prefix = pattern.slice(0, -1);
		// 通配只允许匹配同一站点下的路径，`https://kb.example.test/*` 不能匹配 `https://kb.example.test.evil.test/`。
		if (candidate.startsWith(prefix)) return true;
	}

	let parsed: URL;
	try {
		parsed = new URL(candidate);
	} catch {
		return false;
	}
	if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return false;
	if (parsed.username || parsed.password) return false;

	const origins = new Set<string>();
	for (const uri of [...client.redirectUris, ...client.webOrigins]) {
		try {
			origins.add(new URL(uri).origin);
		} catch {
			// 忽略历史脏数据，不让一条坏记录影响整份白名单。
		}
	}
	return origins.has(parsed.origin);
}

/* -------------------------------------------------------------------------- */
/*                                 客户端认证                                  */
/* -------------------------------------------------------------------------- */

type ClientAuthResult = { ok: true; client: AuthClient } | { ok: false; error: string; description: string };

/** RFC 6749 §2.3.1：Basic 凭据在放入头之前先做 form-urlencoded 编码。 */
function safeUrlDecode(value: string) {
	try {
		return decodeURIComponent(value.replace(/\+/gu, " "));
	} catch {
		return value;
	}
}

function parseBasicAuth(header: string | undefined) {
	if (!header) return null;
	const match = /^Basic\s+(.+)$/iu.exec(header.trim());
	if (!match?.[1]) return null;
	let decoded: string;
	try {
		decoded = Buffer.from(match[1], "base64").toString("utf8");
	} catch {
		return null;
	}
	const index = decoded.indexOf(":");
	if (index < 0) return null;
	const clientId = safeUrlDecode(decoded.slice(0, index));
	if (!clientId) return null;
	return { clientId, clientSecret: safeUrlDecode(decoded.slice(index + 1)) };
}

/** 固定长度十六进制摘要的常量时间比较。 */
export function safeEqualHex(left: string, right: string) {
	if (left.length !== right.length) return false;
	let diff = 0;
	for (let index = 0; index < left.length; index += 1) {
		diff |= left.charCodeAt(index) ^ right.charCodeAt(index);
	}
	return diff === 0;
}

export async function authenticateClient(deps: OidcDeps, req: Request, body: URLSearchParams): Promise<ClientAuthResult> {
	const basic = parseBasicAuth(req.get("authorization"));
	const bodyClientId = body.get("client_id")?.trim() || null;
	const bodySecret = body.get("client_secret");

	// 同时用两种方式认证属于歧义请求，按 RFC 6749 直接拒绝。
	if (basic && bodyClientId && bodyClientId !== basic.clientId) {
		return { ok: false, error: "invalid_request", description: "客户端认证方式冲突" };
	}
	if (basic?.clientSecret && bodySecret && bodySecret !== basic.clientSecret) {
		return { ok: false, error: "invalid_request", description: "客户端认证方式冲突" };
	}

	const clientId = basic?.clientId ?? bodyClientId;
	if (!clientId) return { ok: false, error: "invalid_client", description: "缺少 client_id" };

	const client = await deps.store.findClient(clientId);
	if (!client?.enabled) return { ok: false, error: "invalid_client", description: "客户端不存在或已停用" };

	if (client.isPublic) {
		// 公共客户端没有 secret，PKCE 才是它的凭据；带了 secret 说明配置错了。
		if (basic?.clientSecret || bodySecret) {
			return { ok: false, error: "invalid_client", description: "公共客户端不能使用客户端密钥" };
		}
		return { ok: true, client };
	}

	const providedSecret = basic?.clientSecret || bodySecret || "";
	if (!client.secretHash || !providedSecret) {
		return { ok: false, error: "invalid_client", description: "缺少客户端密钥" };
	}
	// 库里存的是 sha256(secret)，比较的是摘要，明文密钥从不落库。
	if (!safeEqualHex(sha256Hex(providedSecret), client.secretHash)) {
		return { ok: false, error: "invalid_client", description: "客户端密钥错误" };
	}
	return { ok: true, client };
}

/* -------------------------------------------------------------------------- */
/*                               Token claims                                  */
/* -------------------------------------------------------------------------- */

export const ID_TOKEN_TTL_SECONDS = ACCESS_TOKEN_TTL_SECONDS;

export function buildIdTokenClaims(input: {
	issuer: string;
	user: AuthUser;
	clientId: string;
	nonce: string | null;
	authTime: number;
	nowSeconds: number;
	scope: string;
}) {
	const { user } = input;
	return {
		iss: input.issuer,
		sub: user.id,
		aud: input.clientId,
		exp: input.nowSeconds + ID_TOKEN_TTL_SECONDS,
		iat: input.nowSeconds,
		auth_time: input.authTime,
		...(input.nonce ? { nonce: input.nonce } : {}),
		preferred_username: user.username,
		nickname: user.nickname,
		name: user.nickname,
		email: user.email,
		email_verified: user.emailVerified,
		...(user.avatarUrl ? { picture: user.avatarUrl } : {}),
		jayson_avatar_source: user.avatarSource,
		jti: randomToken(16),
	} satisfies Record<string, unknown>;
}

export function buildUserInfoClaims(issuer: string, user: AuthUser) {
	return {
		iss: issuer,
		sub: user.id,
		preferred_username: user.username,
		nickname: user.nickname,
		name: user.nickname,
		email: user.email,
		email_verified: user.emailVerified,
		...(user.avatarUrl ? { picture: user.avatarUrl } : {}),
	} satisfies Record<string, unknown>;
}

/* -------------------------------------------------------------------------- */
/*                              一次性 code 签发                               */
/* -------------------------------------------------------------------------- */

export type IssueCodeInput = {
	client: AuthClient;
	user: AuthUser;
	session: AuthSession | null;
	redirectUri: string;
	scope: string;
	nonce: string | null;
	codeChallenge: string | null;
	codeChallengeMethod: string | null;
	authTime: number;
};

/** 生成一次性授权码；数据库只保存 `sha256(code)`，明文只在重定向里出现一次。 */
export async function issueAuthorizationCode(deps: OidcDeps, input: IssueCodeInput) {
	const code = randomToken(32);
	const createdAt = now(deps);
	const record: AuthCode = {
		codeHash: sha256Hex(code),
		clientId: input.client.clientId,
		userId: input.user.id,
		sessionId: input.session?.id ?? null,
		redirectUri: input.redirectUri,
		scope: input.scope,
		nonce: input.nonce,
		codeChallenge: input.codeChallenge,
		codeChallengeMethod: input.codeChallengeMethod,
		authTime: input.authTime,
		used: false,
		expiresAt: new Date(createdAt.getTime() + AUTH_CODE_TTL_SECONDS * 1000).toISOString(),
		createdAt: createdAt.toISOString(),
	};
	await deps.store.createCode(record);
	return code;
}

/** 构造 `redirect_uri?code=&state=&iss=`（保留回调地址已有的查询串）。 */
export function buildRedirectTarget(redirectUri: string, params: Record<string, string | null>) {
	const url = new URL(redirectUri);
	for (const [key, value] of Object.entries(params)) {
		if (value === null) continue;
		url.searchParams.set(key, value);
	}
	return url.href;
}

/* -------------------------------------------------------------------------- */
/*                                Discovery                                    */
/* -------------------------------------------------------------------------- */

export function discoveryDocument(cfg: AuthRuntimeConfig) {
	const endpoints = issuerEndpoints(cfg);
	return {
		issuer: cfg.issuer,
		authorization_endpoint: endpoints.authorization,
		token_endpoint: endpoints.token,
		userinfo_endpoint: endpoints.userinfo,
		end_session_endpoint: endpoints.logout,
		jwks_uri: endpoints.jwks,
		// 只声明实际支持的能力，避免客户端试探不存在的特性。
		scopes_supported: ["openid", "profile", "email"],
		response_types_supported: ["code"],
		response_modes_supported: ["query"],
		grant_types_supported: ["authorization_code"],
		subject_types_supported: ["public"],
		id_token_signing_alg_values_supported: ["RS256"],
		token_endpoint_auth_methods_supported: ["client_secret_basic", "client_secret_post", "none"],
		code_challenge_methods_supported: ["S256"],
		claims_supported: [
			"iss",
			"sub",
			"aud",
			"exp",
			"iat",
			"auth_time",
			"nonce",
			"preferred_username",
			"nickname",
			"name",
			"email",
			"email_verified",
			"picture",
			"jayson_avatar_source",
		],
		claims_parameter_supported: false,
		request_parameter_supported: false,
		request_uri_parameter_supported: false,
		// 授权响应回传 iss（RFC 9207）：openid-client v6 / oauth4webapi 会强制校验。
		authorization_response_iss_parameter_supported: true,
		display_values_supported: ["page"],
		ui_locales_supported: ["zh-CN", "en"],
		end_session_endpoint_supports_post_logout_redirect_uri: true,
	};
}

/* -------------------------------------------------------------------------- */
/*                                   路由                                      */
/* -------------------------------------------------------------------------- */

/**
 * OIDC 协议路由。由 app 挂载到 `${issuerPath}`（默认 `/realms/fjayson`），
 * 因此这里的路径都是相对 issuer 的。
 */
export function createOidcRouter(deps: OidcDeps): Router {
	const router = Router();
	const cfg = deps.config;

	/* ------------------------------ Discovery ------------------------------ */
	const discovery: RequestHandler = (_req, res) => {
		res.set({ ...NO_STORE, ...CORS_ANY });
		res.type("application/json").send(JSON.stringify(discoveryDocument(cfg)));
	};
	router.get("/.well-known/openid-configuration", corsAny, discovery);
	router.get("/.well-known/oauth-authorization-server", corsAny, discovery);

	/* --------------------------------- JWKS -------------------------------- */
	router.get("/protocol/openid-connect/certs", corsAny, async (_req, res, next) => {
		try {
			const { all } = await deps.signingKeys();
			const keys: RsaPublicJwk[] = all.map((key) => key.publicJwk as unknown as RsaPublicJwk);
			// 公钥是长期稳定数据，给一个短缓存即可，兼顾密钥轮换。
			res.set({ "Cache-Control": "public, max-age=300", ...CORS_ANY });
			res.type("application/json").send(JSON.stringify({ keys }));
		} catch (error) {
			next(error);
		}
	});

	/* -------------------------------- Authorize ---------------------------- */
	const authorize: RequestHandler = (req, res, next) => {
		handleAuthorize(deps, req, res).catch(next);
	};
	router.get("/protocol/openid-connect/auth", authorize);
	router.post("/protocol/openid-connect/auth", authorize);

	/* --------------------------------- Token ------------------------------- */
	router.post("/protocol/openid-connect/token", (req, res, next) => {
		handleToken(deps, req, res).catch(next);
	});

	/* -------------------------------- UserInfo ----------------------------- */
	const userInfo: RequestHandler = (req, res, next) => {
		handleUserInfo(deps, req, res).catch(next);
	};
	router.get("/protocol/openid-connect/userinfo", userInfo);
	router.post("/protocol/openid-connect/userinfo", userInfo);

	/* --------------------------------- Logout ------------------------------ */
	const logout: RequestHandler = (req, res, next) => {
		handleLogout(deps, req, res).catch(next);
	};
	router.get("/protocol/openid-connect/logout", logout);
	router.post("/protocol/openid-connect/logout", logout);

	return router;
}

/** 从 GET query（或 POST form body）统一取参数。 */
function collectParams(req: Request) {
	const params = new URLSearchParams();
	const source = req.body && typeof req.body === "object" && !(req.body instanceof String)
		? (req.body as Record<string, unknown>)
		: (req.query as Record<string, unknown>);
	for (const [key, value] of Object.entries(source)) {
		if (typeof value === "string") params.append(key, value);
		else if (Array.isArray(value) && typeof value[0] === "string") params.append(key, value[0]);
	}
	return params;
}

export async function handleAuthorize(deps: OidcDeps, req: Request, res: Response) {
	const cfg = deps.config;
	const params = collectParams(req);
	res.set(NO_STORE);

	const clientId = boundedString(params.get("client_id"), 128);
	if (!clientId) return renderErrorPage(res, 400, "invalid_request", "缺少 client_id 参数。", cfg);

	const client = await deps.store.findClient(clientId);
	if (!client?.enabled) {
		return renderErrorPage(res, 400, "invalid_client", "客户端不存在或已停用，请确认应用配置。", cfg);
	}

	const redirectCandidate = boundedString(params.get("redirect_uri"), 1024) ?? "";
	const redirectUri = findRedirectUri(client, redirectCandidate);
	if (!redirectUri) {
		return renderErrorPage(
			res,
			400,
			"invalid_request",
			"redirect_uri 未在该客户端预先注册，请检查应用的回调地址配置。",
			cfg,
		);
	}

	const state = boundedString(params.get("state"), 512);
	const nonce = boundedString(params.get("nonce"), 512);
	const responseType = params.get("response_type");
	const scope = normalizeScope(params.get("scope"));
	const codeChallenge = boundedString(params.get("code_challenge"), 256);
	const codeChallengeMethod = params.get("code_challenge_method");
	const prompt = boundedString(params.get("prompt"), 64);

	// 走到这里 redirect_uri 已验证，因此错误需要通过授权响应回传。
	const fail = (error: string, description: string) =>
		res.redirect(
			302,
			buildRedirectTarget(redirectUri, { error, error_description: description, state, iss: cfg.issuer }),
		);

	if (responseType !== "code") return fail("unsupported_response_type", "仅支持 response_type=code");
	if (!scope) return fail("invalid_scope", "缺少或非法的 scope 参数");
	if (!scope.split(" ").includes("openid")) return fail("invalid_scope", "scope 必须包含 openid");
	if (codeChallengeMethod && codeChallengeMethod !== "S256") {
		return fail("invalid_request", "仅支持 code_challenge_method=S256");
	}
	if (codeChallenge && !/^[A-Za-z0-9_-]{43}$/u.test(codeChallenge)) {
		return fail("invalid_request", "code_challenge 格式非法");
	}
	if (codeChallenge && codeChallengeMethod !== "S256") {
		// 提供 challenge 却不声明 S256 时按规范默认 plain，这里不支持 plain，直接拒绝。
		return fail("invalid_request", "缺少 code_challenge_method=S256");
	}
	if (client.requirePkce && !codeChallenge) {
		return fail("invalid_request", "该客户端要求 PKCE（code_challenge）");
	}

	const context = await loadAuthContext(deps, req);
	const promptValues = (prompt ?? "").split(/\s+/u).filter(Boolean);
	const wantsNone = promptValues.includes("none");
	// prompt=login / create / select_account 都表示"必须走一次交互"，不能用已有会话静默签码。
	const forcesInteraction =
		promptValues.includes("login") ||
		promptValues.includes("create") ||
		promptValues.includes("select_account") ||
		promptValues.includes("consent");

	if (wantsNone && !context) {
		return fail("login_required", "当前没有可用的登录会话");
	}

	if (context && !forcesInteraction) {
		// 已有 SSO 会话（含 prompt=none）：静默签发授权码，实现真正的单点登录。
		const code = await issueAuthorizationCode(deps, {
			client,
			user: context.user,
			session: context.session,
			redirectUri,
			scope,
			nonce,
			codeChallenge,
			codeChallengeMethod: codeChallenge ? "S256" : null,
			authTime: Math.floor(Date.parse(context.session.createdAt) / 1000),
		});
		return res.redirect(302, buildRedirectTarget(redirectUri, { code, state, iss: cfg.issuer }));
	}

	// 需要用户交互：落一条 10 分钟有效的 tx，再跳到登录或注册页。
	const createdAt = now(deps);
	const txId = randomUUID();
	await deps.store.createTx({
		id: txId,
		clientId: client.clientId,
		redirectUri,
		scope,
		state,
		nonce,
		codeChallenge,
		codeChallengeMethod: codeChallenge ? "S256" : null,
		prompt: prompt ?? null,
		expiresAt: new Date(createdAt.getTime() + AUTH_TX_TTL_SECONDS * 1000).toISOString(),
		createdAt: createdAt.toISOString(),
	});
	// 顺手清理过期 tx，避免表无限增长（失败不影响主流程）。
	await deps.store.purgeExpiredTx(createdAt).catch(() => undefined);

	const target = promptValues.includes("create") ? "/register" : "/login";
	return res.redirect(302, `${target}?tx=${encodeURIComponent(txId)}`);
}

export async function handleToken(deps: OidcDeps, req: Request, res: Response) {
	const cfg = deps.config;
	res.set(NO_STORE);
	res.type("application/json");

	// express.urlencoded 已把标准表单解析成对象；这里统一收集成 URLSearchParams。
	const body = new URLSearchParams();
	if (req.body && typeof req.body === "object") {
		for (const [key, value] of Object.entries(req.body as Record<string, unknown>)) {
			if (typeof value === "string") body.append(key, value);
		}
	}

	const auth = await authenticateClient(deps, req, body);
	if (!auth.ok) {
		res.set("WWW-Authenticate", 'Basic realm="jayson-auth", charset="UTF-8"');
		res.status(401).send(JSON.stringify({ error: auth.error, error_description: auth.description }));
		return;
	}
	const { client } = auth;

	if (body.get("grant_type") !== "authorization_code") {
		res.status(400).send(JSON.stringify({ error: "unsupported_grant_type", error_description: "仅支持 authorization_code" }));
		return;
	}

	const codeParam = body.get("code");
	if (!codeParam || codeParam.length > 512) {
		res.status(400).send(JSON.stringify({ error: "invalid_request", error_description: "缺少 code" }));
		return;
	}
	const redirectUri = body.get("redirect_uri");
	if (!redirectUri) {
		res.status(400).send(JSON.stringify({ error: "invalid_request", error_description: "缺少 redirect_uri" }));
		return;
	}
	const codeVerifier = body.get("code_verifier");

	// 原子消费：同一条 code 只可能被一个请求拿到，天然防并发重放。
	const consumed = await deps.store.consumeCode(sha256Hex(codeParam), now(deps));
	if (!consumed.ok) {
		const description =
			consumed.reason === "used" ? "授权码已被使用" : consumed.reason === "expired" ? "授权码已过期" : "授权码无效";
		res.status(400).send(JSON.stringify({ error: "invalid_grant", error_description: description }));
		return;
	}
	const { code } = consumed;

	if (code.clientId !== client.clientId) {
		res.status(400).send(JSON.stringify({ error: "invalid_grant", error_description: "授权码不属于该客户端" }));
		return;
	}
	if (code.redirectUri !== redirectUri) {
		res.status(400).send(JSON.stringify({ error: "invalid_grant", error_description: "redirect_uri 与授权请求不一致" }));
		return;
	}
	if (code.codeChallenge) {
		if (!codeVerifier || !verifyPkceS256(codeVerifier, code.codeChallenge)) {
			res.status(400).send(JSON.stringify({ error: "invalid_grant", error_description: "code_verifier 校验失败" }));
			return;
		}
	} else if (client.requirePkce) {
		res.status(400).send(JSON.stringify({ error: "invalid_grant", error_description: "该客户端要求 PKCE" }));
		return;
	}

	const user = await deps.store.findUserById(code.userId);
	if (!user?.isActive) {
		res.status(400).send(JSON.stringify({ error: "invalid_grant", error_description: "账号不可用" }));
		return;
	}

	const issuedAt = now(deps);
	const nowSeconds = Math.floor(issuedAt.getTime() / 1000);
	const { active } = await deps.signingKeys();
	const idToken = signRs256Jwt(
		buildIdTokenClaims({
			issuer: cfg.issuer,
			user,
			clientId: client.clientId,
			nonce: code.nonce,
			authTime: code.authTime || nowSeconds,
			nowSeconds,
			scope: code.scope,
		}),
		active.privatePem,
		active.kid,
	);

	// access_token 是不透明随机串，数据库只保存摘要。
	const accessToken = randomToken(32);
	await deps.store.createAccessToken({
		tokenHash: sha256Hex(accessToken),
		clientId: client.clientId,
		userId: user.id,
		sessionId: code.sessionId,
		scope: code.scope,
		expiresAt: new Date(issuedAt.getTime() + ACCESS_TOKEN_TTL_SECONDS * 1000).toISOString(),
		revokedAt: null,
		createdAt: issuedAt.toISOString(),
	});
	await deps.store.upsertGrant({ userId: user.id, clientId: client.clientId, scope: code.scope, at: issuedAt });

	res.status(200).send(
		JSON.stringify({
			access_token: accessToken,
			token_type: "Bearer",
			expires_in: ACCESS_TOKEN_TTL_SECONDS,
			id_token: idToken,
			scope: code.scope,
		}),
	);
}

function extractBearer(req: Request) {
	const header = req.get("authorization");
	if (!header) return null;
	const match = /^Bearer\s+(.+)$/iu.exec(header.trim());
	return match?.[1]?.trim() || null;
}

export async function handleUserInfo(deps: OidcDeps, req: Request, res: Response) {
	const cfg = deps.config;
	res.set({ ...NO_STORE, "Access-Control-Allow-Origin": "*" });
	res.type("application/json");

	const bodyToken = req.body && typeof req.body === "object" ? (req.body as Record<string, unknown>).access_token : undefined;
	const token = extractBearer(req) ?? (typeof bodyToken === "string" ? bodyToken : null);
	if (!token || token.length > 512) {
		res.set("WWW-Authenticate", 'Bearer error="invalid_token"');
		res.status(401).send(JSON.stringify({ error: "invalid_token", error_description: "缺少 access_token" }));
		return;
	}

	const record = await deps.store.findAccessToken(sha256Hex(token));
	if (!record || record.revokedAt || Date.parse(record.expiresAt) <= now(deps).getTime()) {
		res.set("WWW-Authenticate", 'Bearer error="invalid_token"');
		res.status(401).send(JSON.stringify({ error: "invalid_token", error_description: "access_token 无效或已过期" }));
		return;
	}
	const user = await deps.store.findUserById(record.userId);
	if (!user?.isActive) {
		res.status(401).send(JSON.stringify({ error: "invalid_token", error_description: "账号不可用" }));
		return;
	}
	res.status(200).send(JSON.stringify(buildUserInfoClaims(cfg.issuer, user)));
}

export async function handleLogout(deps: OidcDeps, req: Request, res: Response) {
	const cfg = deps.config;
	const params = collectParams(req);
	res.set(NO_STORE);

	// 结束 SSO 会话：登录态只在这里被撤销，清除 Cookie 只是顺带的清理。
	const context = await loadAuthContext(deps, req);
	if (context) await deps.store.revokeSession(context.session.id, now(deps));
	clearSessionCookie(res, cfg);

	const postLogout = boundedString(params.get("post_logout_redirect_uri"), 1024);
	const clientId = boundedString(params.get("client_id"), 128);
	const state = boundedString(params.get("state"), 512);

	if (postLogout) {
		if (clientId) {
			const client = await deps.store.findClient(clientId);
			if (client?.enabled && matchPostLogoutRedirect(client, postLogout)) {
				res.redirect(302, buildRedirectTarget(postLogout, { state }));
				return;
			}
		} else {
			// 未指定 client_id 时，只要地址命中任一已启用客户端的白名单也允许。
			for (const client of await deps.store.listClients()) {
				if (client.enabled && matchPostLogoutRedirect(client, postLogout)) {
					res.redirect(302, buildRedirectTarget(postLogout, { state }));
					return;
				}
			}
		}
	}

	res.redirect(302, "/login?loggedOut=1");
}

/**
 * 供账号中心复用：把一次已完成的登录兑换成授权码，
 * 返回重定向地址供前端跳回应用。
 */
export async function completeTx(deps: OidcDeps, input: { txId: string; user: AuthUser; session: AuthSession | null }) {
	const tx = await deps.store.findTx(input.txId);
	if (!tx) return null;
	const client = await deps.store.findClient(tx.clientId);
	if (!client?.enabled) return null;
	const authTime = input.session
		? Math.floor(Date.parse(input.session.createdAt) / 1000)
		: Math.floor(now(deps).getTime() / 1000);
	const code = await issueAuthorizationCode(deps, {
		client,
		user: input.user,
		session: input.session,
		redirectUri: tx.redirectUri,
		scope: tx.scope,
		nonce: tx.nonce,
		codeChallenge: tx.codeChallenge,
		codeChallengeMethod: tx.codeChallengeMethod,
		authTime,
	});
	// tx 一次性：兑换后立即删除，防止重复签码。
	await deps.store.deleteTx(tx.id);
	return {
		redirectUrl: buildRedirectTarget(tx.redirectUri, { code, state: tx.state, iss: deps.config.issuer }),
		clientId: client.clientId,
	};
}
