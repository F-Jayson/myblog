import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { ResultSetHeader, RowDataPacket } from "mysql2";
import { pool } from "./repository.js";
import { ALL_KB_SCOPES, KbAgentError } from "./agentStore.js";

function sha256(value: string): string {
	return createHash("sha256").update(value).digest("hex");
}

function base64url(buffer: Buffer): string {
	return buffer.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/**
 * 解析库里以 JSON 字符串（或已是数组）形态存储的列表字段。
 * 历史数据写坏时按空数组处理，不能让整条查询跟着失败
 */
function parseStoredJsonList(value: unknown): string[] {
	if (Array.isArray(value)) {
		return value.filter((item): item is string => typeof item === "string");
	}
	if (typeof value !== "string" || value.trim() === "") {
		return [];
	}
	try {
		const parsed = JSON.parse(value) as unknown;
		return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
	} catch {
		return [];
	}
}

function parseStoredNumberList(value: unknown): number[] {
	let parsed: unknown = value;
	if (typeof value === "string") {
		if (!value.trim()) return [];
		try {
			parsed = JSON.parse(value) as unknown;
		} catch {
			return [];
		}
	}
	if (!Array.isArray(parsed)) return [];
	return parsed
		.map((item) => Number(item))
		.filter((item) => Number.isInteger(item) && item > 0);
}

/**
 * PKCE S256 的 code_challenge 长度下限：S256 输出是 43 个 base64url 字符，
 * 这里校验 authorize 阶段与签发阶段用同一常量，避免两处阈值漂移。
 */
export const PKCE_MIN_CHALLENGE_LENGTH = 40;

// refresh_token 家族的绝对有效期：轮换不延长，到点必须重新授权
const REFRESH_FAMILY_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export interface OAuthClient {
	clientId: string;
	clientName: string;
	redirectUris: string[];
	isConfidential: boolean;
	createdAt: string;
}

export interface OAuthTokenResponse {
	access_token: string;
	token_type: "Bearer";
	expires_in: number;
	refresh_token: string;
	scope: string;
}

/**
 * 1. 注册 OAuth 客户端 (RFC 7591)
 */
export async function registerOAuthClient(input: {
	clientName: string;
	redirectUris: string[];
	isConfidential?: boolean;
}): Promise<OAuthClient & { clientSecret?: string }> {
	const clientName = input.clientName.trim();
	if (!clientName) throw new KbAgentError("invalid_client_metadata", "客户端名称不能为空", 400);
	if (!Array.isArray(input.redirectUris) || input.redirectUris.length === 0) {
		throw new KbAgentError("invalid_redirect_uri", "至少需要一个合法的 redirect_uri", 400);
	}

	for (const uri of input.redirectUris) {
		try {
			const parsed = new URL(uri);
			const isLocalHttp = parsed.protocol === "http:" && ["localhost", "127.0.0.1"].includes(parsed.hostname);
			// http 只允许 localhost（本机回环调试）；对外必须是 https 或专用协议
			const isSupported =
				isLocalHttp || parsed.protocol === "https:" || uri.startsWith("cursor:") || uri.startsWith("vscode:");
			if (!isSupported) {
				throw new Error("Protocol not supported");
			}
		} catch {
			throw new KbAgentError("invalid_redirect_uri", `非法的 redirect_uri: ${uri}`, 400);
		}
	}

	const clientId = `kbc_${randomBytes(16).toString("hex")}`;
	let clientSecret: string | undefined;
	let secretHash: string | null = null;

	if (input.isConfidential) {
		clientSecret = `kbcs_${randomBytes(32).toString("hex")}`;
		secretHash = sha256(clientSecret);
	}

	await pool.execute(
		`INSERT INTO kb_oauth_clients (client_id, client_name, redirect_uris, client_secret_hash, is_confidential)
		 VALUES (?, ?, ?, ?, ?)`,
		[clientId, clientName, JSON.stringify(input.redirectUris), secretHash, Boolean(input.isConfidential)],
	);

	return {
		clientId,
		clientName,
		redirectUris: input.redirectUris,
		isConfidential: Boolean(input.isConfidential),
		clientSecret,
		createdAt: new Date().toISOString(),
	};
}

/**
 * 2. 查询 OAuth 客户端
 */
export async function getOAuthClient(clientId: string): Promise<OAuthClient | null> {
	if (!clientId || !clientId.trim()) return null;
	const [rows] = await pool.query<RowDataPacket[]>(
		`SELECT client_id AS clientId, client_name AS clientName, redirect_uris AS redirectUris, is_confidential AS isConfidential, created_at AS createdAt
		 FROM kb_oauth_clients WHERE client_id = ?`,
		[clientId.trim()],
	);

	if (rows.length === 0) return null;
	const row = rows[0];
	return {
		clientId: row.clientId,
		clientName: row.clientName,
		redirectUris: parseStoredJsonList(row.redirectUris),
		isConfidential: Boolean(row.isConfidential),
		createdAt: String(row.createdAt),
	};
}

/**
 * 查询机密客户端的 client_secret 哈希（仅用于 token 端点认证，不对外下发）
 */
export async function getOAuthClientSecretHash(clientId: string): Promise<string | null> {
	if (!clientId || !clientId.trim()) return null;
	const [rows] = await pool.query<RowDataPacket[]>(
		`SELECT client_secret_hash FROM kb_oauth_clients WHERE client_id = ?`,
		[clientId.trim()],
	);
	if (rows.length === 0) return null;
	return typeof rows[0].client_secret_hash === "string" ? rows[0].client_secret_hash : null;
}

/**
 * 3. 严格比对 redirect_uri
 */
// 查询参数按 key=value 排序后比较：参数顺序不同不算不一致，但参数集合必须相同。
function sameRedirectQuery(a: URL, b: URL): boolean {
	const normalize = (url: URL) =>
		[...url.searchParams.entries()]
			.map(([key, value]) => `${key}=${value}`)
			.sort()
			.join("&");
	return normalize(a) === normalize(b);
}

export function validateRedirectUri(client: OAuthClient, redirectUri: string): boolean {
	if (!redirectUri) return false;
	try {
		const targetUrl = new URL(redirectUri);
		return client.redirectUris.some((allowed) => {
			const allowedUrl = new URL(allowed);
			// 回环回调：RFC 8252 §7.3 / §8.4 要求除端口外全部精确匹配 —— 客户端每次授权
			// 临时监听一个空闲端口，所以端口必须放开；反过来 host 不能再放宽：
			// localhost 与 127.0.0.1 各自独立匹配，不做互认，否则「注册 127.0.0.1 的回调」
			// 会被 localhost 命中，等同于把严格比对削弱成同机任意主机名。
			if (
				(targetUrl.hostname === "localhost" || targetUrl.hostname === "127.0.0.1") &&
				targetUrl.hostname === allowedUrl.hostname
			) {
				return (
					targetUrl.protocol === allowedUrl.protocol &&
					targetUrl.pathname === allowedUrl.pathname &&
					sameRedirectQuery(targetUrl, allowedUrl)
				);
			}
			return allowed === redirectUri;
		});
	} catch {
		return false;
	}
}

/**
 * 4. 生成 OAuth 授权码 (含 PKCE S256 挑战)
 */
export async function createAuthorizationCode(params: {
	clientId: string;
	userId: number;
	redirectUri: string;
	codeChallenge: string;
	codeChallengeMethod?: string;
	scopes: string[];
	allowedLibraryIds: number[];
}): Promise<string> {
	const method = params.codeChallengeMethod || "S256";
	if (method !== "S256") {
		throw new KbAgentError("invalid_request", "仅支持 S256 PKCE 验证方式", 400);
	}
	if (!params.codeChallenge || params.codeChallenge.length < PKCE_MIN_CHALLENGE_LENGTH) {
		throw new KbAgentError("invalid_request", "code_challenge 长度不合规", 400);
	}
	// scope 白名单：超出系统能力范围的 scope 不允许落库
	const validScopes = params.scopes.filter((scope) => (ALL_KB_SCOPES as readonly string[]).includes(scope));
	if (validScopes.length === 0) {
		throw new KbAgentError("invalid_scope", "至少需要一个合法的授权范围", 400);
	}

	const plainCode = `kboc_${randomBytes(32).toString("hex")}`;
	const codeHash = sha256(plainCode);

	await pool.execute(
		`INSERT INTO kb_oauth_codes
		 (code_hash, client_id, user_id, redirect_uri, code_challenge, code_challenge_method, scopes, allowed_library_ids, expires_at)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?, DATE_ADD(NOW(), INTERVAL 10 MINUTE))`,
		[
			codeHash,
			params.clientId,
			params.userId,
			params.redirectUri,
			params.codeChallenge,
			method,
			JSON.stringify(validScopes),
			JSON.stringify(params.allowedLibraryIds),
		],
	);

	return plainCode;
}

/**
 * 5. 校验 PKCE code_verifier
 */
export function verifyPkce(codeVerifier: string, codeChallenge: string): boolean {
	const calculatedChallenge = base64url(createHash("sha256").update(codeVerifier).digest());
	// 常量时间比较：避免按字节提前返回泄露 challenge 前缀
	const a = Buffer.from(calculatedChallenge);
	const b = Buffer.from(codeChallenge);
	return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * 6. 使用授权码换取令牌 (grant_type=authorization_code)
 */
export async function exchangeAuthorizationCode(params: {
	code: string;
	clientId: string;
	redirectUri: string;
	codeVerifier: string;
}): Promise<OAuthTokenResponse> {
	const codeHash = sha256(params.code.trim());
	const conn = await pool.getConnection();
	// 记录事务是否已 commit：commit 之后业务性抛错时不能再回滚
	let committed = false;

	try {
		await conn.beginTransaction();

		const [rows] = await conn.query<RowDataPacket[]>(
			`SELECT * FROM kb_oauth_codes WHERE code_hash = ? FOR UPDATE`,
			[codeHash],
		);

		if (rows.length === 0) {
			throw new KbAgentError("invalid_grant", "授权码不存在或无效", 400);
		}

		const codeRow = rows[0];

		if (codeRow.used_at) {
			throw new KbAgentError("invalid_grant", "授权码已被使用", 400);
		}

		if (new Date(codeRow.expires_at).getTime() < Date.now()) {
			throw new KbAgentError("invalid_grant", "授权码已过期", 400);
		}

		if (codeRow.client_id !== params.clientId) {
			throw new KbAgentError("invalid_grant", "client_id 不匹配", 400);
		}

		if (codeRow.redirect_uri !== params.redirectUri) {
			throw new KbAgentError("invalid_grant", "redirect_uri 不匹配", 400);
		}

		// PKCE 校验
		if (!verifyPkce(params.codeVerifier, codeRow.code_challenge)) {
			throw new KbAgentError("invalid_grant", "PKCE 校验失败 (code_verifier 不匹配)", 400);
		}

		// 标记授权码已消费
		await conn.execute(`UPDATE kb_oauth_codes SET used_at = NOW() WHERE id = ?`, [codeRow.id]);

		// 解析 scope 与 libraryIds（历史数据可能是 JSON 字符串，解析失败按空处理）
		const scopes: string[] = parseStoredJsonList(codeRow.scopes);
		const allowedLibraryIds: number[] = parseStoredNumberList(codeRow.allowed_library_ids);

		// 查客户端名称
		const [clientRows] = await conn.query<RowDataPacket[]>(
			`SELECT client_name FROM kb_oauth_clients WHERE client_id = ?`,
			[params.clientId],
		);
		const clientName = clientRows[0]?.client_name || "Remote MCP Client";

		// 签发短期 access_token (默认 10 分钟，600 秒)
		const plainAccessToken = `kbt_${randomBytes(32).toString("hex")}`;
		const tokenHash = sha256(plainAccessToken);

		const [grantRes] = await conn.execute<ResultSetHeader>(
			`INSERT INTO kb_user_grants
			 (user_id, token_hash, client_name, scopes, allowed_library_ids, expires_at)
			 VALUES (?, ?, ?, ?, ?, DATE_ADD(NOW(), INTERVAL 10 MINUTE))`,
			[codeRow.user_id, tokenHash, clientName, JSON.stringify(scopes), JSON.stringify(allowedLibraryIds)],
		);
		const grantId = grantRes.insertId;

		// 签发所属家族的 refresh_token (最长 30 天)
		const familyId = `fam_${randomBytes(16).toString("hex")}`;
		const plainRefreshToken = `kbrt_${randomBytes(32).toString("hex")}`;
		const rtHash = sha256(plainRefreshToken);

		await conn.execute(
			`INSERT INTO kb_oauth_refresh_tokens
			 (family_id, token_hash, grant_id, user_id, client_id, is_used, expires_at)
			 VALUES (?, ?, ?, ?, ?, 0, DATE_ADD(NOW(), INTERVAL 30 DAY))`,
			[familyId, rtHash, grantId, codeRow.user_id, params.clientId],
		);

		await conn.commit();
		committed = true;

		return {
			access_token: plainAccessToken,
			token_type: "Bearer",
			expires_in: 600,
			refresh_token: plainRefreshToken,
			scope: scopes.join(" "),
		};
	} catch (error) {
		// commit 后抛出的业务性失败（如重放检测）不需要再回滚：
		// 事务已结束，再发 ROLLBACK 会变成空操作，而 rollback 自身抛错时
		// 会把这个 KbAgentError 覆盖成底层驱动错误，导致 400 变 500。
		if (!committed) {
			await conn.rollback().catch(() => undefined);
		}
		throw error;
	} finally {
		conn.release();
	}
}

/**
 * 7. Refresh Token 轮换与家族重用检测 (grant_type=refresh_token)
 */
export async function rotateRefreshToken(params: {
	refreshToken: string;
	clientId: string;
}): Promise<OAuthTokenResponse> {
	const rtHash = sha256(params.refreshToken.trim());
	const conn = await pool.getConnection();
	// 记录事务是否已 commit：重放检测分支是 commit 后再抛业务错误
	let committed = false;

	try {
		await conn.beginTransaction();

		const [rows] = await conn.query<RowDataPacket[]>(
			`SELECT * FROM kb_oauth_refresh_tokens WHERE token_hash = ? FOR UPDATE`,
			[rtHash],
		);

		if (rows.length === 0) {
			throw new KbAgentError("invalid_grant", "Refresh Token 无效或不存在", 400);
		}

		const rtRow = rows[0];

		if (rtRow.client_id !== params.clientId) {
			throw new KbAgentError("invalid_grant", "client_id 不匹配", 400);
		}

		if (rtRow.revoked_at || new Date(rtRow.expires_at).getTime() < Date.now()) {
			throw new KbAgentError("invalid_grant", "Refresh Token 已过期或已被撤销", 400);
		}

		// 重用攻击检测 (Replay Attack Detection)：
		// 若发现一个已经被消费过的 refresh_token 再次请求，说明可能发生了令牌窃听重放！
		// 必须立即吊销该家族全部令牌与关联的 Grant！
		if (rtRow.is_used) {
			await conn.execute(
				`UPDATE kb_oauth_refresh_tokens SET revoked_at = NOW() WHERE family_id = ? AND revoked_at IS NULL`,
				[rtRow.family_id],
			);
			await conn.execute(
				`UPDATE kb_user_grants SET revoked_at = NOW() WHERE id = ? AND revoked_at IS NULL`,
				[rtRow.grant_id],
			);
			await conn.commit();
			committed = true;
			throw new KbAgentError("invalid_grant", "检测到 Refresh Token 异常重用，为保障账号安全已撤销该连接家族全部授权", 400);
		}

		// 将旧 Refresh Token 标记为已消费
		await conn.execute(`UPDATE kb_oauth_refresh_tokens SET is_used = 1 WHERE id = ?`, [rtRow.id]);

		// 获取旧 Grant 信息
		const [grantRows] = await conn.query<RowDataPacket[]>(
			`SELECT * FROM kb_user_grants WHERE id = ?`,
			[rtRow.grant_id],
		);

		if (grantRows.length === 0 || grantRows[0].revoked_at) {
			throw new KbAgentError("invalid_grant", "对应的授权 Grant 已被撤销", 400);
		}
		const grant = grantRows[0];

		// 签发新的短期 access_token (10 分钟)
		const newAccessToken = `kbt_${randomBytes(32).toString("hex")}`;
		const newTokenHash = sha256(newAccessToken);

		// 更新 Grant 表中的 token_hash 与过期时间
		await conn.execute(
			`UPDATE kb_user_grants SET token_hash = ?, expires_at = DATE_ADD(NOW(), INTERVAL 10 MINUTE) WHERE id = ?`,
			[newTokenHash, grant.id],
		);

		// 签发新的轮转 Refresh Token（相同 familyId）：
		// 设计意图是「refresh 家族绝对有效期固定 30 天」——轮换只换发新的 access_token，
		// 不延长 refresh_token 的寿命。因此这里取 min(原到期时间, now+30d)：
		// 原 token 本就是 30 天内签发的，结果恒等于原到期时间，家族到点整体失效，
		// 活跃客户端也必须在首次授权满 30 天后重新授权（避免令牌泄漏后无限续期）。
		const newRefreshToken = `kbrt_${randomBytes(32).toString("hex")}`;
		const newRtHash = sha256(newRefreshToken);
		const originalExpiryMs = new Date(rtRow.expires_at).getTime();
		const refreshedExpiry = Math.min(
			originalExpiryMs,
			Date.now() + REFRESH_FAMILY_TTL_MS,
		);

		await conn.execute(
			`INSERT INTO kb_oauth_refresh_tokens
			 (family_id, token_hash, grant_id, user_id, client_id, is_used, expires_at)
			 VALUES (?, ?, ?, ?, ?, 0, ?)`,
			[rtRow.family_id, newRtHash, grant.id, rtRow.user_id, params.clientId, new Date(refreshedExpiry)],
		);

		await conn.commit();
		committed = true;

		const scopes: string[] = parseStoredJsonList(grant.scopes);

		return {
			access_token: newAccessToken,
			token_type: "Bearer",
			expires_in: 600,
			refresh_token: newRefreshToken,
			scope: scopes.join(" "),
		};
	} catch (error) {
		// 同 exchangeAuthorizationCode：commit 后的业务性失败（重放检测）不再回滚；
		// rollback 自身失败也不能覆盖原始的 KbAgentError（否则 400 被吞成 500）。
		if (!committed) {
			await conn.rollback().catch(() => undefined);
		}
		throw error;
	} finally {
		conn.release();
	}
}

/**
 * 8. 撤销 OAuth 令牌 (RFC 7009)
 */
export async function revokeOAuthToken(token: string, clientId?: string): Promise<boolean> {
	if (!token || !token.trim()) return false;
	const tokenHash = sha256(token.trim());

	// 吊销必须是一个原子操作：先撤 grant 再撤 refresh 家族，若中间失败，
	// refresh_token 仍能轮换出新的 grant，撤销等于没生效；而下次调用又被
	// `revoked_at IS NULL` 过滤掉该 grant，无法补偿。
	const conn = await pool.getConnection();
	try {
		await conn.beginTransaction();

		// RFC 7009：先确认 token 属于请求方客户端，再执行吊销，避免跨客户端吊销。
		const [ownedGrantRows] = await conn.query<RowDataPacket[]>(
			`SELECT g.id, (
				SELECT rt.client_id FROM kb_oauth_refresh_tokens rt WHERE rt.grant_id = g.id LIMIT 1
			 ) AS client_id
			 FROM kb_user_grants g WHERE g.token_hash = ? AND g.revoked_at IS NULL`,
			[tokenHash],
		);
		if (ownedGrantRows.length > 0 && clientId) {
			const ownerClientId = String(ownedGrantRows[0].client_id ?? "");
			// 归属无法确定时默认拒绝：kb_oauth_refresh_tokens.client_id 是 NOT NULL，
			// 取到空串只可能来自「该 grant 没有 refresh 记录」，而 OAuth 颁发的 grant 必然
			// 与 refresh 记录同事务写入 —— 此时 `ownerClientId &&` 会静默放行，
			// 等于任何已注册客户端都能吊销他人授权。
			if (ownerClientId !== clientId) {
				await conn.rollback();
				return false;
			}
		}

		const [grantRes] = await conn.execute<ResultSetHeader>(
			`UPDATE kb_user_grants SET revoked_at = NOW() WHERE token_hash = ? AND revoked_at IS NULL`,
			[tokenHash],
		);

		if (grantRes.affectedRows > 0) {
			// 级联吊销该 grant 关联的全部 refresh 家族
			await conn.execute(
				`UPDATE kb_oauth_refresh_tokens rt
				 JOIN kb_user_grants g ON g.id = rt.grant_id
				 SET rt.revoked_at = NOW()
				 WHERE g.token_hash = ? AND rt.revoked_at IS NULL`,
				[tokenHash],
			);
			await conn.commit();
			return true;
		}

		// 再尝试按 refresh_token 撤销
		const [rtRows] = await conn.query<RowDataPacket[]>(
			`SELECT family_id, grant_id, client_id FROM kb_oauth_refresh_tokens WHERE token_hash = ?`,
			[tokenHash],
		);

		if (rtRows.length > 0 && clientId && String(rtRows[0].client_id ?? "") && String(rtRows[0].client_id) !== clientId) {
			await conn.rollback();
			return false;
		}

		if (rtRows.length > 0) {
			const { family_id, grant_id } = rtRows[0];
			await conn.execute(
				`UPDATE kb_oauth_refresh_tokens SET revoked_at = NOW() WHERE family_id = ? AND revoked_at IS NULL`,
				[family_id],
			);
			await conn.execute(
				`UPDATE kb_user_grants SET revoked_at = NOW() WHERE id = ? AND revoked_at IS NULL`,
				[grant_id],
			);
			await conn.commit();
			return true;
		}

		await conn.rollback();
		return false;
	} catch (error) {
		await conn.rollback().catch(() => undefined);
		throw error;
	} finally {
		conn.release();
	}
}
