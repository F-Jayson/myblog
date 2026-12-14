import { pathToFileURL } from "node:url";
import type { Pool, PoolConnection, RowDataPacket } from "mysql2/promise";
import { pool } from "./db.js";

/**
 * 幂等 schema。全部使用 `CREATE TABLE IF NOT EXISTS`，
 * 因此可以在每次启动/部署时无条件执行。
 */
export const SCHEMA_STATEMENTS: readonly string[] = [
	`CREATE TABLE IF NOT EXISTS auth_users (
		id CHAR(36) PRIMARY KEY,
		username VARCHAR(64) NOT NULL UNIQUE,
		email VARCHAR(190) NOT NULL UNIQUE,
		email_verified TINYINT(1) NOT NULL DEFAULT 0,
		nickname VARCHAR(64) NOT NULL,
		avatar_url VARCHAR(512) NULL,
		avatar_source VARCHAR(16) NULL,
		password_hash VARCHAR(512) NOT NULL,
		role ENUM('user','admin') NOT NULL DEFAULT 'user',
		is_active TINYINT(1) NOT NULL DEFAULT 1,
		last_login_at DATETIME NULL,
		created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
		updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
	) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin`,

	`CREATE TABLE IF NOT EXISTS auth_sessions (
		id CHAR(36) PRIMARY KEY,
		user_id CHAR(36) NOT NULL,
		token_hash CHAR(64) NOT NULL UNIQUE,
		user_agent VARCHAR(512) NULL,
		ip_address VARCHAR(64) NULL,
		remember_me TINYINT(1) NOT NULL DEFAULT 0,
		created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
		last_seen_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
		expires_at DATETIME NOT NULL,
		revoked_at DATETIME NULL,
		INDEX idx_user_active (user_id, revoked_at, expires_at)
	) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin`,

	`CREATE TABLE IF NOT EXISTS auth_clients (
		client_id VARCHAR(128) PRIMARY KEY,
		name VARCHAR(128) NOT NULL,
		secret_hash CHAR(64) NULL,
		is_public TINYINT(1) NOT NULL DEFAULT 0,
		redirect_uris JSON NOT NULL,
		post_logout_redirect_uris JSON NOT NULL,
		web_origins JSON NOT NULL,
		require_pkce TINYINT(1) NOT NULL DEFAULT 1,
		enabled TINYINT(1) NOT NULL DEFAULT 1,
		created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
		updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
	) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin`,

	`CREATE TABLE IF NOT EXISTS auth_tx (
		id CHAR(36) PRIMARY KEY,
		client_id VARCHAR(128) NOT NULL,
		redirect_uri VARCHAR(1024) NOT NULL,
		scope VARCHAR(255) NOT NULL,
		state VARCHAR(512) NULL,
		nonce VARCHAR(512) NULL,
		code_challenge VARCHAR(256) NULL,
		code_challenge_method VARCHAR(16) NULL,
		prompt VARCHAR(64) NULL,
		expires_at DATETIME NOT NULL,
		created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
	) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin`,

	`CREATE TABLE IF NOT EXISTS auth_codes (
		code_hash CHAR(64) PRIMARY KEY,
		client_id VARCHAR(128) NOT NULL,
		user_id CHAR(36) NOT NULL,
		session_id CHAR(36) NULL,
		redirect_uri VARCHAR(1024) NOT NULL,
		scope VARCHAR(255) NOT NULL,
		nonce VARCHAR(512) NULL,
		code_challenge VARCHAR(256) NULL,
		code_challenge_method VARCHAR(16) NULL,
		auth_time BIGINT NOT NULL,
		used TINYINT(1) NOT NULL DEFAULT 0,
		expires_at DATETIME NOT NULL,
		created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
	) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin`,

	`CREATE TABLE IF NOT EXISTS auth_access_tokens (
		token_hash CHAR(64) PRIMARY KEY,
		client_id VARCHAR(128) NOT NULL,
		user_id CHAR(36) NOT NULL,
		session_id CHAR(36) NULL,
		scope VARCHAR(255) NOT NULL,
		expires_at DATETIME NOT NULL,
		revoked_at DATETIME NULL,
		created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
	) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin`,

	`CREATE TABLE IF NOT EXISTS auth_grants (
		user_id CHAR(36) NOT NULL,
		client_id VARCHAR(128) NOT NULL,
		scope VARCHAR(255) NOT NULL,
		first_granted_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
		last_used_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
		revoked_at DATETIME NULL,
		PRIMARY KEY (user_id, client_id)
	) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin`,

	`CREATE TABLE IF NOT EXISTS auth_signing_keys (
		kid VARCHAR(64) PRIMARY KEY,
		private_pem TEXT NOT NULL,
		public_jwk JSON NOT NULL,
		active TINYINT(1) NOT NULL DEFAULT 1,
		created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
	) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin`,

	`CREATE TABLE IF NOT EXISTS auth_email_codes (
		id CHAR(36) PRIMARY KEY,
		purpose ENUM('register','reset_password') NOT NULL,
		email VARCHAR(190) NOT NULL,
		code_hash CHAR(64) NOT NULL,
		attempts INT NOT NULL DEFAULT 0,
		expires_at DATETIME NOT NULL,
		used_at DATETIME NULL,
		created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
		INDEX idx_email_purpose (email, purpose, created_at)
	) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin`,
];

async function tableExists(connection: Pool | PoolConnection, name: string) {
	const [rows] = await connection.query<RowDataPacket[]>(
		"SELECT 1 FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = ? LIMIT 1",
		[name],
	);
	return rows.length > 0;
}

/** 执行全部 schema 语句（幂等）。 */
export async function migrate(target: Pool | PoolConnection = pool) {
	for (const statement of SCHEMA_STATEMENTS) {
		await target.query(statement);
	}
}

/** 确认所有表都在位；返回缺失的表名，便于启动时快速失败。 */
export async function missingTables(target: Pool | PoolConnection = pool) {
	const required = [
		"auth_users",
		"auth_sessions",
		"auth_clients",
		"auth_tx",
		"auth_codes",
		"auth_access_tokens",
		"auth_grants",
		"auth_signing_keys",
		"auth_email_codes",
	];
	const missing: string[] = [];
	for (const name of required) {
		if (!(await tableExists(target, name))) missing.push(name);
	}
	return missing;
}

const isEntryPoint =
	process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isEntryPoint) {
	const started = Date.now();
	try {
		await migrate();
		const missing = await missingTables();
		if (missing.length) throw new Error(`迁移后仍缺少表：${missing.join(", ")}`);
		console.log(`[auth-api] schema 就绪（${Date.now() - started}ms）`);
		await pool.end();
	} catch (error) {
		console.error("[auth-api] 迁移失败", error);
		await pool.end().catch(() => undefined);
		process.exitCode = 1;
	}
}
