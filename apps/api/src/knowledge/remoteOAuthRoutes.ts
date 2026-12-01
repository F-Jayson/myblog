import { createHash, timingSafeEqual } from "node:crypto";
import type { NextFunction, Request, RequestHandler, Response } from "express";
import { Router } from "express";
import { z } from "zod";
import { publicRequestOrigin } from "../clientIp.js";
import { config } from "../config.js";
import type { RowDataPacket } from "mysql2/promise";
import { pool } from "../db.js";
import type { KbScope } from "./types.js";
import { KB_DEFAULTS } from "./constants.js";
import { libraryIdsAreGrantable } from "./grantScope.js";
import { ALL_KB_SCOPES, DEFAULT_KB_SCOPES, SENSITIVE_KB_SCOPES, KbAgentError } from "./agentStore.js";
import {
	createAuthorizationCode,
	exchangeAuthorizationCode,
	getOAuthClient,
	getOAuthClientSecretHash,
	PKCE_MIN_CHALLENGE_LENGTH,
	registerOAuthClient,
	revokeOAuthToken,
	rotateRefreshToken,
	validateRedirectUri,
} from "./remoteOAuthStore.js";

export const remoteOAuthRoutes = Router();

function sha256Hex(value: string): string {
	return createHash("sha256").update(value).digest("hex");
}

/**
 * 常量时间比较，避免通过响应耗时逐字节猜测 client_secret 哈希。
 * 长度不等直接返回 false（长度本身不是秘密）。
 */
function safeEqualHex(a: string, b: string): boolean {
	const left = Buffer.from(a, "utf8");
	const right = Buffer.from(b, "utf8");
	return left.length === right.length && timingSafeEqual(left, right);
}

/**
 * 机密客户端 (token_endpoint_auth_method=client_secret_post) 在 token/revoke 端点必须出示 client_secret。
 * PKCE 防的是授权码拦截，替代不了客户端身份认证
 */
async function assertClientAuthenticated(
	req: Request,
	clientId: string,
	res: Response,
): Promise<{ ok: true } | { ok: false }> {
	const client = await getOAuthClient(clientId);
	if (!client) {
		res.status(401).json({ error: "invalid_client", error_description: "客户端不存在" });
		return { ok: false };
	}
	if (client.isConfidential) {
		const clientSecret = String(req.body.client_secret ?? "").trim();
		const secretHash = await getOAuthClientSecretHash(clientId);
		if (!clientSecret || !secretHash || !safeEqualHex(sha256Hex(clientSecret), secretHash)) {
			res.status(401).json({ error: "invalid_client", error_description: "机密客户端必须提供有效的 client_secret" });
			return { ok: false };
		}
	}
	return { ok: true };
}

// OAuth 端点使用 RFC 6749 的 error/error_description 形状，不能让 KbAgentError 落到全局 500。
function handleOAuthError(res: Response, error: unknown, next: NextFunction) {
	if (error instanceof KbAgentError) {
		res.status(error.status).json({ error: error.code, error_description: error.message });
		return;
	}
	next(error);
}

/**
 * RFC 6749 §4.1.2.1：redirect_uri 已通过校验后，authorize 阶段的错误必须回跳客户端
 * 并带上 error/error_description/state。否则 OAuth 客户端拿不到错误（也拿不到 state），
 * 用户只会看到一个 JSON 错误页，整个授权流程卡死。
 */
function redirectOAuthError(
	res: Response,
	redirectUri: string,
	error: string,
	description: string,
	state: string,
): void {
	try {
		const url = new URL(redirectUri);
		url.searchParams.set("error", error);
		url.searchParams.set("error_description", description);
		if (state) url.searchParams.set("state", state);
		res.redirect(url.toString());
	} catch {
		// redirect_uri 无法解析时只能退回 JSON，宁可少跳一次也不能跳到未校验地址
		res.status(400).json({ error, error_description: description });
	}
}

// 工具函数：获取基础 Issuer URL
function getIssuer(req: Request): string {
	const origin = publicRequestOrigin(req);
	const host = origin.host || `localhost:${config.port}`;
	return `${origin.protocol}://${host}`;
}

/**
 * 元数据里声明的 scope 必须与 POST /consent 真正能签发的集合一致。
 * 敏感 scope（发布/分享/删除/导出）只能由用户在前台单独确认，永远不会经 OAuth 静默授予，
 * 若仍写进 scopes_supported，客户端会据此申请然后收 invalid_scope。
 */
const OAUTH_GRANTABLE_SCOPES: readonly string[] = ALL_KB_SCOPES.filter(
	(scope) => !(SENSITIVE_KB_SCOPES as readonly string[]).includes(scope),
);

/** 同意页能勾选、授权码会写入的 scope。敏感项直接丢掉，不认识的项单独返回。 */
export function filterOauthGrantableScopes(requested: readonly string[]) {
	const unknown = requested.filter((scope) => !(ALL_KB_SCOPES as readonly string[]).includes(scope));
	const granted = requested.filter(
		(scope): scope is KbScope =>
			(ALL_KB_SCOPES as readonly string[]).includes(scope) &&
			!(SENSITIVE_KB_SCOPES as readonly string[]).includes(scope),
	);
	return { unknown, granted };
}

// =============================================================================
// 1. RFC 8414 授权服务器元数据发现
// =============================================================================
export const oauthMetadataHandler: RequestHandler = (req: Request, res: Response) => {
	const issuer = getIssuer(req);
	res.json({
		issuer,
		authorization_endpoint: `${issuer}/oauth/authorize`,
		token_endpoint: `${issuer}/oauth/token`,
		revocation_endpoint: `${issuer}/oauth/revoke`,
		registration_endpoint: `${issuer}/oauth/register`,
		response_types_supported: ["code"],
		grant_types_supported: ["authorization_code", "refresh_token"],
		code_challenge_methods_supported: ["S256"],
		token_endpoint_auth_methods_supported: ["none", "client_secret_post"],
		scopes_supported: [...OAUTH_GRANTABLE_SCOPES],
		service_documentation: `${issuer}/docs/remote-mcp.md`,
	});
};

// =============================================================================
// 2. 受保护资源元数据发现 (OAuth Protected Resource Metadata)
// =============================================================================
export const oauthResourceMetadataHandler: RequestHandler = (req: Request, res: Response) => {
	const issuer = getIssuer(req);
	res.json({
		resource: `${issuer}/mcp/knowledge`,
		authorization_servers: [issuer],
		scopes_supported: [...OAUTH_GRANTABLE_SCOPES],
		bearer_methods_supported: ["header"],
	});
};

// =============================================================================
// 3. RFC 7591 客户端动态注册
// =============================================================================
remoteOAuthRoutes.post("/register", async (req: Request, res: Response, next: NextFunction) => {
	try {
		const schema = z.object({
			client_name: z.string().trim().min(1).max(120),
			redirect_uris: z.array(z.string().trim().min(1)).min(1),
			token_endpoint_auth_method: z.enum(["none", "client_secret_post"]).optional(),
		});

		const body = schema.parse(req.body);
		const isConfidential = body.token_endpoint_auth_method === "client_secret_post";

		const registered = await registerOAuthClient({
			clientName: body.client_name,
			redirectUris: body.redirect_uris,
			isConfidential,
		});

		res.status(201).json({
			client_id: registered.clientId,
			client_name: registered.clientName,
			redirect_uris: registered.redirectUris,
			token_endpoint_auth_method: isConfidential ? "client_secret_post" : "none",
			...(registered.clientSecret ? { client_secret: registered.clientSecret } : {}),
		});
	} catch (error) {
		handleOAuthError(res, error, next);
	}
});

// =============================================================================
// 4. 授权端点 (GET /oauth/authorize)
// =============================================================================
remoteOAuthRoutes.get("/authorize", async (req: Request, res: Response, next: NextFunction) => {
	try {
		const clientId = String(req.query.client_id ?? "").trim();
		const redirectUri = String(req.query.redirect_uri ?? "").trim();
		const responseType = String(req.query.response_type ?? "").trim();
		const scope = String(req.query.scope ?? "").trim();
		const state = String(req.query.state ?? "").trim();
		const codeChallenge = String(req.query.code_challenge ?? "").trim();
		const codeChallengeMethod = String(req.query.code_challenge_method ?? "").trim() || "S256";

		if (!clientId) {
			res.status(400).json({ error: "invalid_request", error_description: "缺少必需的 client_id" });
			return;
		}

		const client = await getOAuthClient(clientId);
		if (!client) {
			res.status(400).json({ error: "unauthorized_client", error_description: "未识别的 client_id" });
			return;
		}

		if (!validateRedirectUri(client, redirectUri)) {
			res.status(400).json({ error: "invalid_redirect_uri", error_description: "重定向 URI 未在客户端注册名单中" });
			return;
		}

		// 以下错误发生在 redirect_uri 通过校验之后：按 RFC 6749 §4.1.2.1 必须回跳客户端
		if (responseType !== "code") {
			redirectOAuthError(res, redirectUri, "unsupported_response_type", "仅支持 response_type=code", state);
			return;
		}

		if (!codeChallenge) {
			redirectOAuthError(res, redirectUri, "invalid_request", "必须提供 code_challenge (PKCE 强制要求)", state);
			return;
		}

		// PKCE 只实现 S256：把 method 校验提前到 authorize 阶段，避免用户走完同意页才被 /consent 拒绝。
		if (codeChallengeMethod !== "S256") {
			redirectOAuthError(res, redirectUri, "invalid_request", "仅支持 code_challenge_method=S256", state);
			return;
		}

		if (codeChallenge.length < PKCE_MIN_CHALLENGE_LENGTH) {
			redirectOAuthError(res, redirectUri, "invalid_request", "code_challenge 长度不足", state);
			return;
		}

		// 构建前端授权同意页面 URL
		const webBase = config.clientOrigin.replace(/\/+$/, "");
		const consentUrl = new URL(`${webBase}/knowledge/oauth-authorize`);
		consentUrl.searchParams.set("client_id", clientId);
		consentUrl.searchParams.set("client_name", client.clientName);
		consentUrl.searchParams.set("redirect_uri", redirectUri);
		consentUrl.searchParams.set("scope", scope || DEFAULT_KB_SCOPES.join(" "));
		consentUrl.searchParams.set("state", state);
		consentUrl.searchParams.set("code_challenge", codeChallenge);
		consentUrl.searchParams.set("code_challenge_method", codeChallengeMethod);

		res.redirect(consentUrl.toString());
	} catch (error) {
		handleOAuthError(res, error, next);
	}
});

// =============================================================================
// 5. 授权同意处理 (POST /oauth/consent - 需用户会话登录)
// =============================================================================
remoteOAuthRoutes.post("/consent", async (req: Request, res: Response, next: NextFunction) => {
	try {
		const user = (req as Request & { commentUser?: { id: number } }).commentUser;
		if (!user?.id) {
			res.status(401).json({ error: "unauthorized", error_description: "请先登录普通用户账号" });
			return;
		}

		const schema = z.object({
			client_id: z.string().trim().min(1),
			redirect_uri: z.string().trim().min(1),
			code_challenge: z.string().trim().min(1),
			code_challenge_method: z.string().trim().default("S256"),
			state: z.string().trim().optional(),
			scopes: z.array(z.string()).optional(),
			allowed_library_ids: z.array(z.number().int().positive()).min(1).max(KB_DEFAULTS.MAX_LIBRARIES_PER_USER),
		});

		const body = schema.parse(req.body);
		const client = await getOAuthClient(body.client_id);

		if (!client) {
			res.status(400).json({ error: "unauthorized_client", error_description: "客户端不存在" });
			return;
		}

		if (!validateRedirectUri(client, body.redirect_uri)) {
			res.status(400).json({ error: "invalid_redirect_uri", error_description: "redirect_uri 不合法" });
			return;
		}

		// scope 处理分两类，不能混为一谈：
		// 1) 系统压根不认识的 scope 是客户端参数错误 → RFC 6749 §4.1.2.1 要求回 invalid_scope，
		//    静默替换成 kb:read 等于签发了用户没请求的权限，客户端还无从得知。
		// 2) 敏感 scope（发布/分享/删除/导出）只在用户于前台逐次确认时才生效，OAuth 授权
		//    不授予，属于「授权服务器缩减授权范围」；RFC 6749 §3.3 允许，前提是令牌响应里
		//    回带最终的 scope —— exchangeAuthorizationCode / rotateRefreshToken 都做了。
		const requestedScopes = body.scopes ?? [...DEFAULT_KB_SCOPES];
		const { unknown, granted } = filterOauthGrantableScopes(requestedScopes);
		if (unknown.length > 0) {
			res.status(400).json({
				error: "invalid_scope",
				error_description: `不支持的 scope: ${unknown.join(", ")}`,
			});
			return;
		}
		if (granted.length === 0) {
			res.status(400).json({
				error: "invalid_scope",
				error_description: "至少需要授予一项可经 OAuth 申请的操作权限（如 kb:read）",
			});
			return;
		}

		// 授权的库必须未删除，且当前用户是拥有者或成员。空列表已由 schema.min(1) 拒绝。
		const [libRows] = await pool.query<RowDataPacket[]>(
			`SELECT k.id
			 FROM knowledge_bases k
			 LEFT JOIN kb_members m ON m.library_id = k.id AND m.user_id = ?
			 WHERE k.deleted_at IS NULL
			   AND k.id IN (${body.allowed_library_ids.map(() => "?").join(",")})
			   AND (k.owner_user_id = ? OR m.user_id IS NOT NULL)`,
			[user.id, ...body.allowed_library_ids, user.id],
		);
		const invalid = libraryIdsAreGrantable(body.allowed_library_ids, libRows.map((row) => Number(row.id)));
		if (invalid.length > 0) {
			res.status(403).json({ error: "invalid_target", error_description: "授权范围包含不存在的知识库或你不能访问的知识库" });
			return;
		}

		const code = await createAuthorizationCode({
			clientId: body.client_id,
			userId: user.id,
			redirectUri: body.redirect_uri,
			codeChallenge: body.code_challenge,
			codeChallengeMethod: body.code_challenge_method,
			scopes: granted,
			allowedLibraryIds: body.allowed_library_ids,
		});

		const redirectUrl = new URL(body.redirect_uri);
		redirectUrl.searchParams.set("code", code);
		if (body.state) {
			redirectUrl.searchParams.set("state", body.state);
		}

		res.json({
			redirect_url: redirectUrl.toString(),
			code,
			state: body.state,
		});
	} catch (error) {
		handleOAuthError(res, error, next);
	}
});

// =============================================================================
// 6. 令牌端点 (POST /oauth/token)
// =============================================================================
remoteOAuthRoutes.post("/token", async (req: Request, res: Response, next: NextFunction) => {
	try {
		const grantType = String(req.body.grant_type ?? "").trim();
		const clientId = String(req.body.client_id ?? "").trim();

		if (!grantType) {
			res.status(400).json({ error: "invalid_request", error_description: "缺少必需的 grant_type" });
			return;
		}

		if (!clientId) {
			res.status(400).json({ error: "invalid_request", error_description: "缺少必需的 client_id" });
			return;
		}

		// 机密客户端必须先通过 client_secret 认证（公开客户端靠 PKCE）
		const auth = await assertClientAuthenticated(req, clientId, res);
		if (!auth.ok) return;

		if (grantType === "authorization_code") {
			const code = String(req.body.code ?? "").trim();
			const redirectUri = String(req.body.redirect_uri ?? "").trim();
			const codeVerifier = String(req.body.code_verifier ?? "").trim();

			if (!code || !redirectUri || !codeVerifier) {
				res.status(400).json({
					error: "invalid_request",
					error_description: "缺少 code、redirect_uri 或 code_verifier (PKCE)",
				});
				return;
			}

			const tokens = await exchangeAuthorizationCode({
				code,
				clientId,
				redirectUri,
				codeVerifier,
			});

			res.json(tokens);
			return;
		}

		if (grantType === "refresh_token") {
			const refreshToken = String(req.body.refresh_token ?? "").trim();
			if (!refreshToken) {
				res.status(400).json({ error: "invalid_request", error_description: "缺少 refresh_token" });
				return;
			}

			const tokens = await rotateRefreshToken({
				refreshToken,
				clientId,
			});

			res.json(tokens);
			return;
		}

		res.status(400).json({ error: "unsupported_grant_type", error_description: `不支持的 grant_type: ${grantType}` });
	} catch (error) {
		handleOAuthError(res, error, next);
	}
});

// =============================================================================
// 7. 令牌撤销端点 (POST /oauth/revoke - RFC 7009)
// =============================================================================
remoteOAuthRoutes.post("/revoke", async (req: Request, res: Response, next: NextFunction) => {
	try {
		const token = String(req.body.token ?? "").trim();
		if (!token) {
			res.status(400).json({ error: "invalid_request", error_description: "缺少 token 参数" });
			return;
		}

		// RFC 7009：撤销请求必须标识客户端，机密客户端还要通过 client_secret 认证；
		// client_id 可选会让攻击者用泄露的 token 绕过认证直接吊销他人授权。
		const clientId = String(req.body.client_id ?? "").trim();
		if (!clientId) {
			res.status(400).json({ error: "invalid_request", error_description: "缺少 client_id 参数" });
			return;
		}
		const auth = await assertClientAuthenticated(req, clientId, res);
		if (!auth.ok) return;

		await revokeOAuthToken(token, clientId);
		res.status(200).json({ ok: true, message: "Token 已成功吊销" });
	} catch (error) {
		handleOAuthError(res, error, next);
	}
});
