import mysql from "mysql2/promise";
import type { Pool, PoolConnection } from "mysql2/promise";
import { config } from "./config.js";

export const pool: Pool = mysql.createPool({
	host: config.db.host,
	port: config.db.port,
	user: config.db.user,
	password: config.db.password,
	database: config.db.database,
	connectionLimit: config.db.connectionLimit,
	waitForConnections: true,
	charset: "utf8mb4",
	// 统一按字符串取 DATETIME，避免驱动把时间解析成进程时区的 Date 后在比较时漂移。
	dateStrings: true,
	timezone: "Z",
	enableKeepAlive: true,
	namedPlaceholders: false,
});

/**
 * 把所有连接的会话时区固定为 UTC。
 *
 * 关键点：写入的时间戳一律是 UTC 字符串（`YYYY-MM-DD HH:MM:SS`），而
 * `CURRENT_TIMESTAMP` 默认值与 `NOW()` 都按会话时区计算。若服务器时区不是
 * UTC，`expires_at > NOW()` 这类比较会整体偏移数小时（表现为验证码"永不
 * 过期"或"刚发出就过期"），因此必须在连接建立时统一到 UTC。
 */
const rawPool = pool.pool as unknown as {
	on: (event: string, listener: (connection: { query: (sql: string, cb?: unknown) => unknown }) => void) => void;
};

rawPool.on("connection", (connection) => {
	// 该查询会排在本连接上的所有业务查询之前，因此不必等待回调。
	connection.query("SET time_zone = '+00:00'");
});

/** 事务包装：异常自动回滚，连接必定归还。 */
export async function withTransaction<T>(handler: (connection: PoolConnection) => Promise<T>): Promise<T> {
	const connection = await pool.getConnection();
	try {
		await connection.beginTransaction();
		const result = await handler(connection);
		await connection.commit();
		return result;
	} catch (error) {
		try {
			await connection.rollback();
		} catch {
			// 回滚失败不能覆盖原始错误，否则现场信息会丢失。
		}
		throw error;
	} finally {
		connection.release();
	}
}

export async function pingDatabase() {
	await pool.query("SELECT 1");
}

export async function closeDatabase() {
	await pool.end();
}
