import { randomUUID } from "node:crypto";
import type { RowDataPacket } from "mysql2/promise";
import { pool, withTransaction } from "./db.js";
import { sha256Hex } from "./crypto.js";

/* -------------------------------------------------------------------------- */
/*                                   类型定义                                  */
/* -------------------------------------------------------------------------- */

export type UserRole = "user" | "admin";

export type AuthUser = {
	id: string;
	username: string;
	email: string;
	emailVerified: boolean;
	nickname: string;
	avatarUrl: string | null;
	avatarSource: string | null;
	passwordHash: string;
	role: UserRole;
	isActive: boolean;
	lastLoginAt: string | null;
	createdAt: string;
	updatedAt: string;
};

export type AuthSession = {
	id: string;
	userId: string;
	/** 仅创建时返回一次，之后只按 hash 查找。 */
	tokenHash: string;
	userAgent: string | null;
	ipAddress: string | null;
	rememberMe: boolean;
	createdAt: string;
	lastSeenAt: string;
	expiresAt: string;
	revokedAt: string | null;
};

export type AuthClient = {
	clientId: string;
	name: string;
	/** 只保存 `sha256(secret)`，绝不落明文。 */
	secretHash: string | null;
	isPublic: boolean;
	redirectUris: string[];
	postLogoutRedirectUris: string[];
	webOrigins: string[];
	requirePkce: boolean;
	enabled: boolean;
	createdAt: string;
	updatedAt: string;
};

export type AuthTx = {
	id: string;
	clientId: string;
	redirectUri: string;
	scope: string;
	state: string | null;
	nonce: string | null;
	codeChallenge: string | null;
	codeChallengeMethod: string | null;
	prompt: string | null;
	expiresAt: string;
	createdAt: string;
};

export type AuthCode = {
	codeHash: string;
	clientId: string;
	userId: string;
	sessionId: string | null;
	redirectUri: string;
	scope: string;
	nonce: string | null;
	codeChallenge: string | null;
	codeChallengeMethod: string | null;
	authTime: number;
	used: boolean;
	expiresAt: string;
	createdAt: string;
};

export type AccessTokenRecord = {
	tokenHash: string;
	clientId: string;
	userId: string;
	sessionId: string | null;
	scope: string;
	expiresAt: string;
	revokedAt: string | null;
	createdAt: string;
};

export type AuthGrant = {
	userId: string;
	clientId: string;
	scope: string;
	firstGrantedAt: string;
	lastUsedAt: string;
	revokedAt: string | null;
};

export type SigningKeyRecord = {
	kid: string;
	privatePem: string;
	publicJwk: Record<string, unknown>;
	active: boolean;
	createdAt: string;
};

export type EmailCodePurpose = "register" | "reset_password";

export type EmailCodeRecord = {
	id: string;
	purpose: EmailCodePurpose;
	email: string;
	codeHash: string;
	attempts: number;
	expiresAt: string;
	usedAt: string | null;
	createdAt: string;
};

export type NewUser = {
	id: string;
	username: string;
	email: string;
	emailVerified: boolean;
	nickname: string;
	avatarUrl: string | null;
	avatarSource: string | null;
	passwordHash: string;
	role: UserRole;
	isActive: boolean;
};

export type NewSession = {
	id: string;
	userId: string;
	tokenHash: string;
	userAgent: string | null;
	ipAddress: string | null;
	rememberMe: boolean;
	expiresAt: Date;
};

export type NewClient = {
	clientId: string;
	name: string;
	secretHash: string | null;
	isPublic: boolean;
	redirectUris: string[];
	postLogoutRedirectUris: string[];
	webOrigins: string[];
	requirePkce: boolean;
	enabled: boolean;
};

/* -------------------------------------------------------------------------- */
/*                           存储接口（便于无数据库单测）                        */
/* -------------------------------------------------------------------------- */

export type ConsumeCodeResult =
	| { ok: true; code: AuthCode }
	| { ok: false; reason: "not_found" | "expired" | "used" };

export interface AuthStore {
	// users
	findUserById(id: string): Promise<AuthUser | null>;
	findUserByLogin(login: string): Promise<AuthUser | null>;
	findUserByEmail(email: string): Promise<AuthUser | null>;
	findUserByUsername(username: string): Promise<AuthUser | null>;
	createUser(user: NewUser): Promise<AuthUser>;
	updateUser(id: string, patch: Partial<NewUser>): Promise<AuthUser | null>;
	updatePasswordHash(id: string, passwordHash: string): Promise<void>;
	touchLastLogin(id: string, at: Date): Promise<void>;
	listUsers(options?: { limit?: number; offset?: number }): Promise<AuthUser[]>;

	// sessions
	createSession(session: NewSession): Promise<AuthSession>;
	findSessionByTokenHash(tokenHash: string): Promise<AuthSession | null>;
	touchSession(id: string, seenAt: Date): Promise<void>;
	revokeSession(id: string, at: Date): Promise<void>;
	revokeAllUserSessions(userId: string, at: Date, exceptSessionId?: string): Promise<number>;
	listUserSessions(userId: string): Promise<AuthSession[]>;

	// clients
	findClient(clientId: string): Promise<AuthClient | null>;
	listClients(): Promise<AuthClient[]>;
	createClient(client: NewClient): Promise<AuthClient>;
	updateClient(clientId: string, patch: Partial<NewClient>): Promise<AuthClient | null>;

	// transactions (login/consent 中间态)
	createTx(tx: AuthTx): Promise<void>;
	findTx(id: string): Promise<AuthTx | null>;
	deleteTx(id: string): Promise<void>;
	purgeExpiredTx(now: Date): Promise<void>;

	// authorization codes
	createCode(code: AuthCode): Promise<void>;
	/** 原子消费：只有未使用且未过期时才标记 used，防并发重放。 */
	consumeCode(codeHash: string, now: Date): Promise<ConsumeCodeResult>;

	// access tokens
	createAccessToken(token: AccessTokenRecord): Promise<void>;
	findAccessToken(tokenHash: string): Promise<AccessTokenRecord | null>;
	revokeAccessTokensForSession(sessionId: string, at: Date): Promise<void>;
	revokeAccessTokensForUserClient(userId: string, clientId: string, at: Date): Promise<void>;

	// grants
	upsertGrant(grant: { userId: string; clientId: string; scope: string; at: Date }): Promise<void>;
	listGrants(userId: string): Promise<AuthGrant[]>;
	revokeGrant(userId: string, clientId: string, at: Date): Promise<void>;

	// signing keys
	listActiveSigningKeys(): Promise<SigningKeyRecord[]>;
	insertSigningKey(key: SigningKeyRecord): Promise<void>;

	// email codes
	createEmailCode(record: EmailCodeRecord): Promise<void>;
	findLatestEmailCode(email: string, purpose: EmailCodePurpose): Promise<EmailCodeRecord | null>;
	incrementEmailCodeAttempts(id: string): Promise<void>;
	markEmailCodeUsed(id: string, at: Date): Promise<void>;
	lastEmailCodeCreatedAt(email: string, purpose: EmailCodePurpose): Promise<Date | null>;
}

/* -------------------------------------------------------------------------- */
/*                                  工具函数                                   */
/* -------------------------------------------------------------------------- */

/**
 * 把 MySQL 的 DATETIME 字符串转成 ISO。
 * 连接层已把会话时区固定为 UTC，驱动返回 `YYYY-MM-DD HH:MM:SS`，
 * 因此这里显式按 UTC 解析（而不是让 `new Date()` 按进程本地时区猜）。
 */
function toIso(value: string | Date | null | undefined): string | null {
	if (value === null || value === undefined) return null;
	if (value instanceof Date) return value.toISOString();
	const normalized = value.trim().replace(" ", "T");
	if (!normalized) return null;
	const withZone = /(?:Z|[+-]\d{2}:?\d{2})$/u.test(normalized) ? normalized : `${normalized}Z`;
	const parsed = new Date(withZone);
	return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

function toIsoRequired(value: string | Date): string {
	const iso = toIso(value);
	if (!iso || Number.isNaN(Date.parse(iso))) throw new Error(`无法解析时间：${String(value)}`);
	return iso;
}

function toSqlDate(value: Date) {
	return value.toISOString().slice(0, 19).replace("T", " ");
}

function parseJsonArray(value: unknown): string[] {
	if (Array.isArray(value)) return value.filter((item): item is string => typeof item === "string");
	if (typeof value === "string") {
		try {
			const parsed: unknown = JSON.parse(value);
			return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
		} catch {
			return [];
		}
	}
	return [];
}

function parseJsonObject(value: unknown): Record<string, unknown> {
	if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
	if (typeof value === "string") {
		try {
			const parsed: unknown = JSON.parse(value);
			if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
		} catch {
			return {};
		}
	}
	return {};
}

/* -------------------------------------------------------------------------- */
/*                              MySQL 实现                                     */
/* -------------------------------------------------------------------------- */

type UserRow = RowDataPacket & {
	id: string;
	username: string;
	email: string;
	email_verified: number;
	nickname: string;
	avatar_url: string | null;
	avatar_source: string | null;
	password_hash: string;
	role: UserRole;
	is_active: number;
	last_login_at: string | null;
	created_at: string;
	updated_at: string;
};

type SessionRow = RowDataPacket & {
	id: string;
	user_id: string;
	token_hash: string;
	user_agent: string | null;
	ip_address: string | null;
	remember_me: number;
	created_at: string;
	last_seen_at: string;
	expires_at: string;
	revoked_at: string | null;
};

type ClientRow = RowDataPacket & {
	client_id: string;
	name: string;
	secret_hash: string | null;
	is_public: number;
	redirect_uris: unknown;
	post_logout_redirect_uris: unknown;
	web_origins: unknown;
	require_pkce: number;
	enabled: number;
	created_at: string;
	updated_at: string;
};

type TxRow = RowDataPacket & {
	id: string;
	client_id: string;
	redirect_uri: string;
	scope: string;
	state: string | null;
	nonce: string | null;
	code_challenge: string | null;
	code_challenge_method: string | null;
	prompt: string | null;
	expires_at: string;
	created_at: string;
};

type CodeRow = RowDataPacket & {
	code_hash: string;
	client_id: string;
	user_id: string;
	session_id: string | null;
	redirect_uri: string;
	scope: string;
	nonce: string | null;
	code_challenge: string | null;
	code_challenge_method: string | null;
	auth_time: string | number;
	used: number;
	expires_at: string;
	created_at: string;
};

type AccessTokenRow = RowDataPacket & {
	token_hash: string;
	client_id: string;
	user_id: string;
	session_id: string | null;
	scope: string;
	expires_at: string;
	revoked_at: string | null;
	created_at: string;
};

type GrantRow = RowDataPacket & {
	user_id: string;
	client_id: string;
	scope: string;
	first_granted_at: string;
	last_used_at: string;
	revoked_at: string | null;
};

type SigningKeyRow = RowDataPacket & {
	kid: string;
	private_pem: string;
	public_jwk: unknown;
	active: number;
	created_at: string;
};

type EmailCodeRow = RowDataPacket & {
	id: string;
	purpose: EmailCodePurpose;
	email: string;
	code_hash: string;
	attempts: number;
	expires_at: string;
	used_at: string | null;
	created_at: string;
};

function mapUser(row: UserRow): AuthUser {
	return {
		id: row.id,
		username: row.username,
		email: row.email,
		emailVerified: Number(row.email_verified) === 1,
		nickname: row.nickname,
		avatarUrl: row.avatar_url ?? null,
		avatarSource: row.avatar_source ?? null,
		passwordHash: row.password_hash,
		role: row.role === "admin" ? "admin" : "user",
		isActive: Number(row.is_active) === 1,
		lastLoginAt: toIso(row.last_login_at),
		createdAt: toIsoRequired(row.created_at),
		updatedAt: toIsoRequired(row.updated_at),
	};
}

function mapSession(row: SessionRow): AuthSession {
	return {
		id: row.id,
		userId: row.user_id,
		tokenHash: row.token_hash,
		userAgent: row.user_agent ?? null,
		ipAddress: row.ip_address ?? null,
		rememberMe: Number(row.remember_me) === 1,
		createdAt: toIsoRequired(row.created_at),
		lastSeenAt: toIsoRequired(row.last_seen_at),
		expiresAt: toIsoRequired(row.expires_at),
		revokedAt: toIso(row.revoked_at),
	};
}

function mapClient(row: ClientRow): AuthClient {
	return {
		clientId: row.client_id,
		name: row.name,
		secretHash: row.secret_hash ?? null,
		isPublic: Number(row.is_public) === 1,
		redirectUris: parseJsonArray(row.redirect_uris),
		postLogoutRedirectUris: parseJsonArray(row.post_logout_redirect_uris),
		webOrigins: parseJsonArray(row.web_origins),
		requirePkce: Number(row.require_pkce) === 1,
		enabled: Number(row.enabled) === 1,
		createdAt: toIsoRequired(row.created_at),
		updatedAt: toIsoRequired(row.updated_at),
	};
}

function mapTx(row: TxRow): AuthTx {
	return {
		id: row.id,
		clientId: row.client_id,
		redirectUri: row.redirect_uri,
		scope: row.scope,
		state: row.state ?? null,
		nonce: row.nonce ?? null,
		codeChallenge: row.code_challenge ?? null,
		codeChallengeMethod: row.code_challenge_method ?? null,
		prompt: row.prompt ?? null,
		expiresAt: toIsoRequired(row.expires_at),
		createdAt: toIsoRequired(row.created_at),
	};
}

function mapCode(row: CodeRow): AuthCode {
	return {
		codeHash: row.code_hash,
		clientId: row.client_id,
		userId: row.user_id,
		sessionId: row.session_id ?? null,
		redirectUri: row.redirect_uri,
		scope: row.scope,
		nonce: row.nonce ?? null,
		codeChallenge: row.code_challenge ?? null,
		codeChallengeMethod: row.code_challenge_method ?? null,
		authTime: Number(row.auth_time),
		used: Number(row.used) === 1,
		expiresAt: toIsoRequired(row.expires_at),
		createdAt: toIsoRequired(row.created_at),
	};
}

function mapAccessToken(row: AccessTokenRow): AccessTokenRecord {
	return {
		tokenHash: row.token_hash,
		clientId: row.client_id,
		userId: row.user_id,
		sessionId: row.session_id ?? null,
		scope: row.scope,
		expiresAt: toIsoRequired(row.expires_at),
		revokedAt: toIso(row.revoked_at),
		createdAt: toIsoRequired(row.created_at),
	};
}

function mapGrant(row: GrantRow): AuthGrant {
	return {
		userId: row.user_id,
		clientId: row.client_id,
		scope: row.scope,
		firstGrantedAt: toIsoRequired(row.first_granted_at),
		lastUsedAt: toIsoRequired(row.last_used_at),
		revokedAt: toIso(row.revoked_at),
	};
}

function mapSigningKey(row: SigningKeyRow): SigningKeyRecord {
	return {
		kid: row.kid,
		privatePem: row.private_pem,
		publicJwk: parseJsonObject(row.public_jwk),
		active: Number(row.active) === 1,
		createdAt: toIsoRequired(row.created_at),
	};
}

function mapEmailCode(row: EmailCodeRow): EmailCodeRecord {
	return {
		id: row.id,
		purpose: row.purpose,
		email: row.email,
		codeHash: row.code_hash,
		attempts: Number(row.attempts),
		expiresAt: toIsoRequired(row.expires_at),
		usedAt: toIso(row.used_at),
		createdAt: toIsoRequired(row.created_at),
	};
}

export class MySqlAuthStore implements AuthStore {
	async findUserById(id: string) {
		const [rows] = await pool.execute<UserRow[]>("SELECT * FROM auth_users WHERE id = ? LIMIT 1", [id]);
		return rows[0] ? mapUser(rows[0]) : null;
	}

	async findUserByLogin(login: string) {
		const normalized = login.trim().toLowerCase();
		const [rows] = await pool.execute<UserRow[]>(
			"SELECT * FROM auth_users WHERE LOWER(username) = ? OR email = ? LIMIT 1",
			[normalized, normalized],
		);
		return rows[0] ? mapUser(rows[0]) : null;
	}

	async findUserByEmail(email: string) {
		const [rows] = await pool.execute<UserRow[]>("SELECT * FROM auth_users WHERE email = ? LIMIT 1", [email.trim().toLowerCase()]);
		return rows[0] ? mapUser(rows[0]) : null;
	}

	async findUserByUsername(username: string) {
		const [rows] = await pool.execute<UserRow[]>("SELECT * FROM auth_users WHERE LOWER(username) = ? LIMIT 1", [
			username.trim().toLowerCase(),
		]);
		return rows[0] ? mapUser(rows[0]) : null;
	}

	async createUser(user: NewUser) {
		await pool.execute(
			`INSERT INTO auth_users (id, username, email, email_verified, nickname, avatar_url, avatar_source, password_hash, role, is_active)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			[
				user.id,
				user.username,
				user.email,
				user.emailVerified ? 1 : 0,
				user.nickname,
				user.avatarUrl,
				user.avatarSource,
				user.passwordHash,
				user.role,
				user.isActive ? 1 : 0,
			],
		);
		const created = await this.findUserById(user.id);
		if (!created) throw new Error("创建用户后无法读取记录");
		return created;
	}

	async updateUser(id: string, patch: Partial<NewUser>) {
		const sets: string[] = [];
		const values: (string | number | null)[] = [];
		const assign = (column: string, value: string | number | null) => {
			sets.push(`${column} = ?`);
			values.push(value);
		};
		if (patch.username !== undefined) assign("username", patch.username);
		if (patch.email !== undefined) assign("email", patch.email);
		if (patch.emailVerified !== undefined) assign("email_verified", patch.emailVerified ? 1 : 0);
		if (patch.nickname !== undefined) assign("nickname", patch.nickname);
		if (patch.avatarUrl !== undefined) assign("avatar_url", patch.avatarUrl);
		if (patch.avatarSource !== undefined) assign("avatar_source", patch.avatarSource);
		if (patch.passwordHash !== undefined) assign("password_hash", patch.passwordHash);
		if (patch.role !== undefined) assign("role", patch.role);
		if (patch.isActive !== undefined) assign("is_active", patch.isActive ? 1 : 0);
		if (!sets.length) return this.findUserById(id);
		values.push(id);
		await pool.execute(`UPDATE auth_users SET ${sets.join(", ")} WHERE id = ?`, values);
		return this.findUserById(id);
	}

	async updatePasswordHash(id: string, passwordHash: string) {
		await pool.execute("UPDATE auth_users SET password_hash = ? WHERE id = ?", [passwordHash, id]);
	}

	async touchLastLogin(id: string, at: Date) {
		await pool.execute("UPDATE auth_users SET last_login_at = ? WHERE id = ?", [toSqlDate(at), id]);
	}

	async listUsers(options?: { limit?: number; offset?: number }) {
		const limit = Math.min(Math.max(options?.limit ?? 100, 1), 500);
		const offset = Math.max(options?.offset ?? 0, 0);
		const [rows] = await pool.query<UserRow[]>(
			`SELECT * FROM auth_users ORDER BY created_at DESC LIMIT ${limit} OFFSET ${offset}`,
		);
		return rows.map(mapUser);
	}

	async createSession(session: NewSession) {
		await pool.execute(
			`INSERT INTO auth_sessions (id, user_id, token_hash, user_agent, ip_address, remember_me, expires_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?)`,
			[
				session.id,
				session.userId,
				session.tokenHash,
				session.userAgent,
				session.ipAddress,
				session.rememberMe ? 1 : 0,
				toSqlDate(session.expiresAt),
			],
		);
		const [rows] = await pool.execute<SessionRow[]>("SELECT * FROM auth_sessions WHERE id = ? LIMIT 1", [session.id]);
		if (!rows[0]) throw new Error("创建会话后无法读取记录");
		return mapSession(rows[0]);
	}

	async findSessionByTokenHash(tokenHash: string) {
		const [rows] = await pool.execute<SessionRow[]>("SELECT * FROM auth_sessions WHERE token_hash = ? LIMIT 1", [tokenHash]);
		return rows[0] ? mapSession(rows[0]) : null;
	}

	async touchSession(id: string, seenAt: Date) {
		await pool.execute("UPDATE auth_sessions SET last_seen_at = ? WHERE id = ?", [toSqlDate(seenAt), id]);
	}

	async revokeSession(id: string, at: Date) {
		await pool.execute("UPDATE auth_sessions SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL", [toSqlDate(at), id]);
		await this.revokeAccessTokensForSession(id, at);
	}

	async revokeAllUserSessions(userId: string, at: Date, exceptSessionId?: string) {
		const [result] = await pool.execute<import("mysql2").ResultSetHeader>(
			`UPDATE auth_sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL${exceptSessionId ? " AND id <> ?" : ""}`,
			exceptSessionId ? [toSqlDate(at), userId, exceptSessionId] : [toSqlDate(at), userId],
		);
		return result.affectedRows ?? 0;
	}

	async listUserSessions(userId: string) {
		const [rows] = await pool.execute<SessionRow[]>(
			"SELECT * FROM auth_sessions WHERE user_id = ? AND revoked_at IS NULL AND expires_at > NOW() ORDER BY last_seen_at DESC LIMIT 100",
			[userId],
		);
		return rows.map(mapSession);
	}

	async findClient(clientId: string) {
		const [rows] = await pool.execute<ClientRow[]>("SELECT * FROM auth_clients WHERE client_id = ? LIMIT 1", [clientId]);
		return rows[0] ? mapClient(rows[0]) : null;
	}

	async listClients() {
		const [rows] = await pool.query<ClientRow[]>("SELECT * FROM auth_clients ORDER BY client_id ASC");
		return rows.map(mapClient);
	}

	async createClient(client: NewClient) {
		await pool.execute(
			`INSERT INTO auth_clients (client_id, name, secret_hash, is_public, redirect_uris, post_logout_redirect_uris, web_origins, require_pkce, enabled)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			[
				client.clientId,
				client.name,
				client.secretHash,
				client.isPublic ? 1 : 0,
				JSON.stringify(client.redirectUris),
				JSON.stringify(client.postLogoutRedirectUris),
				JSON.stringify(client.webOrigins),
				client.requirePkce ? 1 : 0,
				client.enabled ? 1 : 0,
			],
		);
		const created = await this.findClient(client.clientId);
		if (!created) throw new Error("创建客户端后无法读取记录");
		return created;
	}

	async updateClient(clientId: string, patch: Partial<NewClient>) {
		const sets: string[] = [];
		const values: (string | number | null)[] = [];
		const assign = (column: string, value: string | number | null) => {
			sets.push(`${column} = ?`);
			values.push(value);
		};
		if (patch.name !== undefined) assign("name", patch.name);
		if (patch.secretHash !== undefined) assign("secret_hash", patch.secretHash);
		if (patch.isPublic !== undefined) assign("is_public", patch.isPublic ? 1 : 0);
		if (patch.redirectUris !== undefined) assign("redirect_uris", JSON.stringify(patch.redirectUris));
		if (patch.postLogoutRedirectUris !== undefined) {
			assign("post_logout_redirect_uris", JSON.stringify(patch.postLogoutRedirectUris));
		}
		if (patch.webOrigins !== undefined) assign("web_origins", JSON.stringify(patch.webOrigins));
		if (patch.requirePkce !== undefined) assign("require_pkce", patch.requirePkce ? 1 : 0);
		if (patch.enabled !== undefined) assign("enabled", patch.enabled ? 1 : 0);
		if (!sets.length) return this.findClient(clientId);
		values.push(clientId);
		await pool.execute(`UPDATE auth_clients SET ${sets.join(", ")} WHERE client_id = ?`, values);
		return this.findClient(clientId);
	}

	async createTx(tx: AuthTx) {
		await pool.execute(
			`INSERT INTO auth_tx (id, client_id, redirect_uri, scope, state, nonce, code_challenge, code_challenge_method, prompt, expires_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			[
				tx.id,
				tx.clientId,
				tx.redirectUri,
				tx.scope,
				tx.state,
				tx.nonce,
				tx.codeChallenge,
				tx.codeChallengeMethod,
				tx.prompt,
				toSqlDate(new Date(tx.expiresAt)),
			],
		);
	}

	async findTx(id: string) {
		const [rows] = await pool.execute<TxRow[]>("SELECT * FROM auth_tx WHERE id = ? AND expires_at > NOW() LIMIT 1", [id]);
		return rows[0] ? mapTx(rows[0]) : null;
	}

	async deleteTx(id: string) {
		await pool.execute("DELETE FROM auth_tx WHERE id = ?", [id]);
	}

	async purgeExpiredTx(now: Date) {
		await pool.execute("DELETE FROM auth_tx WHERE expires_at <= ? LIMIT 200", [toSqlDate(now)]);
	}

	async createCode(code: AuthCode) {
		await pool.execute(
			`INSERT INTO auth_codes (code_hash, client_id, user_id, session_id, redirect_uri, scope, nonce,
			  code_challenge, code_challenge_method, auth_time, used, expires_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`,
			[
				code.codeHash,
				code.clientId,
				code.userId,
				code.sessionId,
				code.redirectUri,
				code.scope,
				code.nonce,
				code.codeChallenge,
				code.codeChallengeMethod,
				code.authTime,
				toSqlDate(new Date(code.expiresAt)),
			],
		);
	}

	/**
	 * 原子消费：单条 UPDATE 抢锁，只有第一次请求能拿到 affectedRows = 1，
	 * 并发重放会看到 used 已经为 1。
	 */
	async consumeCode(codeHash: string, now: Date): Promise<ConsumeCodeResult> {
		return withTransaction(async (connection) => {
			const [rows] = await connection.execute<CodeRow[]>("SELECT * FROM auth_codes WHERE code_hash = ? FOR UPDATE", [codeHash]);
			const row = rows[0];
			if (!row) return { ok: false, reason: "not_found" as const };
			const code = mapCode(row);
			if (code.used) return { ok: false, reason: "used" as const };
			if (Date.parse(code.expiresAt) <= now.getTime()) return { ok: false, reason: "expired" as const };
			const [result] = await connection.execute<import("mysql2").ResultSetHeader>(
				"UPDATE auth_codes SET used = 1 WHERE code_hash = ? AND used = 0",
				[codeHash],
			);
			if (!result.affectedRows) return { ok: false, reason: "used" as const };
			return { ok: true as const, code };
		});
	}

	async createAccessToken(token: AccessTokenRecord) {
		await pool.execute(
			`INSERT INTO auth_access_tokens (token_hash, client_id, user_id, session_id, scope, expires_at)
			 VALUES (?, ?, ?, ?, ?, ?)`,
			[token.tokenHash, token.clientId, token.userId, token.sessionId, token.scope, toSqlDate(new Date(token.expiresAt))],
		);
	}

	async findAccessToken(tokenHash: string) {
		const [rows] = await pool.execute<AccessTokenRow[]>("SELECT * FROM auth_access_tokens WHERE token_hash = ? LIMIT 1", [
			tokenHash,
		]);
		return rows[0] ? mapAccessToken(rows[0]) : null;
	}

	async revokeAccessTokensForSession(sessionId: string, at: Date) {
		await pool.execute(
			"UPDATE auth_access_tokens SET revoked_at = ? WHERE session_id = ? AND revoked_at IS NULL",
			[toSqlDate(at), sessionId],
		);
	}

	async revokeAccessTokensForUserClient(userId: string, clientId: string, at: Date) {
		await pool.execute(
			"UPDATE auth_access_tokens SET revoked_at = ? WHERE user_id = ? AND client_id = ? AND revoked_at IS NULL",
			[toSqlDate(at), userId, clientId],
		);
	}

	async upsertGrant(grant: { userId: string; clientId: string; scope: string; at: Date }) {
		await pool.execute(
			`INSERT INTO auth_grants (user_id, client_id, scope, first_granted_at, last_used_at, revoked_at)
			 VALUES (?, ?, ?, ?, ?, NULL)
			 ON DUPLICATE KEY UPDATE scope = VALUES(scope), last_used_at = VALUES(last_used_at), revoked_at = NULL`,
			[grant.userId, grant.clientId, grant.scope, toSqlDate(grant.at), toSqlDate(grant.at)],
		);
	}

	async listGrants(userId: string) {
		const [rows] = await pool.execute<GrantRow[]>(
			"SELECT * FROM auth_grants WHERE user_id = ? AND revoked_at IS NULL ORDER BY last_used_at DESC",
			[userId],
		);
		return rows.map(mapGrant);
	}

	async revokeGrant(userId: string, clientId: string, at: Date) {
		await pool.execute(
			"UPDATE auth_grants SET revoked_at = ? WHERE user_id = ? AND client_id = ? AND revoked_at IS NULL",
			[toSqlDate(at), userId, clientId],
		);
		await this.revokeAccessTokensForUserClient(userId, clientId, at);
	}

	async listActiveSigningKeys() {
		const [rows] = await pool.query<SigningKeyRow[]>(
			"SELECT * FROM auth_signing_keys WHERE active = 1 ORDER BY created_at DESC",
		);
		return rows.map(mapSigningKey);
	}

	async insertSigningKey(key: SigningKeyRecord) {
		await pool.execute("INSERT INTO auth_signing_keys (kid, private_pem, public_jwk, active) VALUES (?, ?, ?, ?)", [
			key.kid,
			key.privatePem,
			JSON.stringify(key.publicJwk),
			key.active ? 1 : 0,
		]);
	}

	async createEmailCode(record: EmailCodeRecord) {
		await pool.execute(
			`INSERT INTO auth_email_codes (id, purpose, email, code_hash, attempts, expires_at)
			 VALUES (?, ?, ?, ?, ?, ?)`,
			[record.id, record.purpose, record.email, record.codeHash, record.attempts, toSqlDate(new Date(record.expiresAt))],
		);
	}

	async findLatestEmailCode(email: string, purpose: EmailCodePurpose) {
		const [rows] = await pool.execute<EmailCodeRow[]>(
			`SELECT * FROM auth_email_codes WHERE email = ? AND purpose = ? AND used_at IS NULL AND expires_at > NOW()
			 ORDER BY created_at DESC LIMIT 1`,
			[email, purpose],
		);
		return rows[0] ? mapEmailCode(rows[0]) : null;
	}

	async incrementEmailCodeAttempts(id: string) {
		await pool.execute("UPDATE auth_email_codes SET attempts = attempts + 1 WHERE id = ?", [id]);
	}

	async markEmailCodeUsed(id: string, at: Date) {
		await pool.execute("UPDATE auth_email_codes SET used_at = ? WHERE id = ? AND used_at IS NULL", [toSqlDate(at), id]);
	}

	async lastEmailCodeCreatedAt(email: string, purpose: EmailCodePurpose) {
		const [rows] = await pool.execute<RowDataPacket[]>(
			"SELECT created_at FROM auth_email_codes WHERE email = ? AND purpose = ? ORDER BY created_at DESC LIMIT 1",
			[email, purpose],
		);
		const value = rows[0]?.created_at as string | undefined;
		return value ? new Date(toIsoRequired(value)) : null;
	}
}

/* -------------------------------------------------------------------------- */
/*                            内存实现（单测专用）                              */
/* -------------------------------------------------------------------------- */

/**
 * 内存实现，行为与 MySQL 实现保持一致（含 code 一次性消费）。
 * 只用于单测与本地快速验证，不参与生产路径。
 */
export class MemoryAuthStore implements AuthStore {
	private users = new Map<string, AuthUser>();
	private sessions = new Map<string, AuthSession>();
	private clients = new Map<string, AuthClient>();
	private txs = new Map<string, AuthTx>();
	private codes = new Map<string, AuthCode>();
	private accessTokens = new Map<string, AccessTokenRecord>();
	private grants = new Map<string, AuthGrant>();
	private signingKeys = new Map<string, SigningKeyRecord>();
	private emailCodes = new Map<string, EmailCodeRecord>();

	constructor(private readonly clock: () => Date = () => new Date()) {}

	private now() {
		return this.clock().toISOString();
	}

	async findUserById(id: string) {
		return this.users.get(id) ?? null;
	}

	async findUserByLogin(login: string) {
		const normalized = login.trim().toLowerCase();
		for (const user of this.users.values()) {
			if (user.username.toLowerCase() === normalized || user.email === normalized) return user;
		}
		return null;
	}

	async findUserByEmail(email: string) {
		const normalized = email.trim().toLowerCase();
		for (const user of this.users.values()) if (user.email === normalized) return user;
		return null;
	}

	async findUserByUsername(username: string) {
		const normalized = username.trim().toLowerCase();
		for (const user of this.users.values()) if (user.username.toLowerCase() === normalized) return user;
		return null;
	}

	async createUser(user: NewUser) {
		if (await this.findUserByUsername(user.username)) throw Object.assign(new Error("duplicate username"), { code: "ER_DUP_ENTRY" });
		if (await this.findUserByEmail(user.email)) throw Object.assign(new Error("duplicate email"), { code: "ER_DUP_ENTRY" });
		const now = this.now();
		const record: AuthUser = { ...user, lastLoginAt: null, createdAt: now, updatedAt: now };
		this.users.set(record.id, record);
		return record;
	}

	async updateUser(id: string, patch: Partial<NewUser>) {
		const existing = this.users.get(id);
		if (!existing) return null;
		const updated: AuthUser = { ...existing, ...patch, updatedAt: this.now() };
		this.users.set(id, updated);
		return updated;
	}

	async updatePasswordHash(id: string, passwordHash: string) {
		const existing = this.users.get(id);
		if (existing) this.users.set(id, { ...existing, passwordHash, updatedAt: this.now() });
	}

	async touchLastLogin(id: string, at: Date) {
		const existing = this.users.get(id);
		if (existing) this.users.set(id, { ...existing, lastLoginAt: at.toISOString() });
	}

	async listUsers(options?: { limit?: number; offset?: number }) {
		const all = [...this.users.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
		return all.slice(options?.offset ?? 0, (options?.offset ?? 0) + (options?.limit ?? 100));
	}

	async createSession(session: NewSession) {
		const record: AuthSession = {
			id: session.id,
			userId: session.userId,
			tokenHash: session.tokenHash,
			userAgent: session.userAgent,
			ipAddress: session.ipAddress,
			rememberMe: session.rememberMe,
			createdAt: this.now(),
			lastSeenAt: this.now(),
			expiresAt: session.expiresAt.toISOString(),
			revokedAt: null,
		};
		this.sessions.set(record.id, record);
		return record;
	}

	async findSessionByTokenHash(tokenHash: string) {
		for (const session of this.sessions.values()) if (session.tokenHash === tokenHash) return session;
		return null;
	}

	async touchSession(id: string, seenAt: Date) {
		const existing = this.sessions.get(id);
		if (existing) this.sessions.set(id, { ...existing, lastSeenAt: seenAt.toISOString() });
	}

	async revokeSession(id: string, at: Date) {
		const existing = this.sessions.get(id);
		if (existing && !existing.revokedAt) this.sessions.set(id, { ...existing, revokedAt: at.toISOString() });
		await this.revokeAccessTokensForSession(id, at);
	}

	async revokeAllUserSessions(userId: string, at: Date, exceptSessionId?: string) {
		let count = 0;
		for (const [id, session] of this.sessions) {
			if (session.userId !== userId || session.revokedAt || id === exceptSessionId) continue;
			this.sessions.set(id, { ...session, revokedAt: at.toISOString() });
			count += 1;
		}
		return count;
	}

	async listUserSessions(userId: string) {
		const nowMs = this.clock().getTime();
		return [...this.sessions.values()]
			.filter((session) => session.userId === userId && !session.revokedAt && Date.parse(session.expiresAt) > nowMs)
			.sort((a, b) => b.lastSeenAt.localeCompare(a.lastSeenAt));
	}

	async findClient(clientId: string) {
		return this.clients.get(clientId) ?? null;
	}

	async listClients() {
		return [...this.clients.values()].sort((a, b) => a.clientId.localeCompare(b.clientId));
	}

	async createClient(client: NewClient) {
		const now = this.now();
		const record: AuthClient = { ...client, createdAt: now, updatedAt: now };
		this.clients.set(record.clientId, record);
		return record;
	}

	async updateClient(clientId: string, patch: Partial<NewClient>) {
		const existing = this.clients.get(clientId);
		if (!existing) return null;
		const updated: AuthClient = { ...existing, ...patch, updatedAt: this.now() };
		this.clients.set(clientId, updated);
		return updated;
	}

	async createTx(tx: AuthTx) {
		this.txs.set(tx.id, tx);
	}

	async findTx(id: string) {
		const tx = this.txs.get(id);
		if (!tx) return null;
		if (Date.parse(tx.expiresAt) <= this.clock().getTime()) {
			this.txs.delete(id);
			return null;
		}
		return tx;
	}

	async deleteTx(id: string) {
		this.txs.delete(id);
	}

	async purgeExpiredTx(now: Date) {
		for (const [id, tx] of this.txs) if (Date.parse(tx.expiresAt) <= now.getTime()) this.txs.delete(id);
	}

	async createCode(code: AuthCode) {
		this.codes.set(code.codeHash, code);
	}

	async consumeCode(codeHash: string, now: Date): Promise<ConsumeCodeResult> {
		const code = this.codes.get(codeHash);
		if (!code) return { ok: false, reason: "not_found" };
		if (code.used) return { ok: false, reason: "used" };
		if (Date.parse(code.expiresAt) <= now.getTime()) return { ok: false, reason: "expired" };
		this.codes.set(codeHash, { ...code, used: true });
		return { ok: true, code };
	}

	async createAccessToken(token: AccessTokenRecord) {
		this.accessTokens.set(token.tokenHash, token);
	}

	async findAccessToken(tokenHash: string) {
		return this.accessTokens.get(tokenHash) ?? null;
	}

	async revokeAccessTokensForSession(sessionId: string, at: Date) {
		for (const [hash, token] of this.accessTokens) {
			if (token.sessionId === sessionId && !token.revokedAt) {
				this.accessTokens.set(hash, { ...token, revokedAt: at.toISOString() });
			}
		}
	}

	async revokeAccessTokensForUserClient(userId: string, clientId: string, at: Date) {
		for (const [hash, token] of this.accessTokens) {
			if (token.userId === userId && token.clientId === clientId && !token.revokedAt) {
				this.accessTokens.set(hash, { ...token, revokedAt: at.toISOString() });
			}
		}
	}

	async upsertGrant(grant: { userId: string; clientId: string; scope: string; at: Date }) {
		const key = `${grant.userId}\n${grant.clientId}`;
		const existing = this.grants.get(key);
		this.grants.set(key, {
			userId: grant.userId,
			clientId: grant.clientId,
			scope: grant.scope,
			firstGrantedAt: existing?.firstGrantedAt ?? grant.at.toISOString(),
			lastUsedAt: grant.at.toISOString(),
			revokedAt: null,
		});
	}

	async listGrants(userId: string) {
		return [...this.grants.values()]
			.filter((grant) => grant.userId === userId && !grant.revokedAt)
			.sort((a, b) => b.lastUsedAt.localeCompare(a.lastUsedAt));
	}

	async revokeGrant(userId: string, clientId: string, at: Date) {
		const key = `${userId}\n${clientId}`;
		const existing = this.grants.get(key);
		if (existing) this.grants.set(key, { ...existing, revokedAt: at.toISOString() });
		await this.revokeAccessTokensForUserClient(userId, clientId, at);
	}

	async listActiveSigningKeys() {
		return [...this.signingKeys.values()].filter((key) => key.active).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
	}

	async insertSigningKey(key: SigningKeyRecord) {
		this.signingKeys.set(key.kid, key);
	}

	async createEmailCode(record: EmailCodeRecord) {
		this.emailCodes.set(record.id, record);
	}

	async findLatestEmailCode(email: string, purpose: EmailCodePurpose) {
		const nowMs = this.clock().getTime();
		return (
			[...this.emailCodes.values()]
				.filter(
					(record) =>
						record.email === email && record.purpose === purpose && !record.usedAt && Date.parse(record.expiresAt) > nowMs,
				)
				.sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0] ?? null
		);
	}

	async incrementEmailCodeAttempts(id: string) {
		const existing = this.emailCodes.get(id);
		if (existing) this.emailCodes.set(id, { ...existing, attempts: existing.attempts + 1 });
	}

	async markEmailCodeUsed(id: string, at: Date) {
		const existing = this.emailCodes.get(id);
		if (existing && !existing.usedAt) this.emailCodes.set(id, { ...existing, usedAt: at.toISOString() });
	}

	async lastEmailCodeCreatedAt(email: string, purpose: EmailCodePurpose) {
		let latest: string | null = null;
		for (const record of this.emailCodes.values()) {
			if (record.email !== email || record.purpose !== purpose) continue;
			if (!latest || record.createdAt > latest) latest = record.createdAt;
		}
		return latest ? new Date(latest) : null;
	}
}

/* -------------------------------------------------------------------------- */
/*                                   工厂                                      */
/* -------------------------------------------------------------------------- */

export function createMySqlAuthStore() {
	return new MySqlAuthStore();
}

export { randomUUID, sha256Hex };
