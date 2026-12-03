import mysql from "mysql2/promise";
import { config } from "./config.js";
import { DATABASE_STATUS_SQL, getLastDatabaseActivityAt, getLastDatabaseWriteAt, recordSql } from "./telemetry.js";

export const pool = mysql.createPool({
	...config.db,
	charset: "utf8mb4",
	dateStrings: true,
	waitForConnections: true,
});

// mysql2's promise facade delegates to this callback pool. Instrument it once so
// repository queries and transaction-bound connection queries share SQL timings.
// `_allConnections` / `_freeConnections` / `config.connectionLimit` are mysql2 internals:
// 升级 mysql2 小版本时必须复核这些字段仍然存在，否则连接数会静默变成 null（不报错）。
const rawPool = pool.pool as unknown as {
	query: (...args: unknown[]) => unknown;
	execute: (...args: unknown[]) => unknown;
	on: (event: string, listener: (connection: unknown) => void) => void;
	_allConnections?: { length: number };
	_freeConnections?: { length: number };
	config?: { connectionLimit?: number };
};

function instrumentQueryMethod(target: { [key: string]: unknown }, name: "query" | "execute") {
	const original = target[name];
	if (typeof original !== "function" || (original as { __blogInstrumented?: boolean }).__blogInstrumented) return;
	const wrapped = function (this: unknown, ...args: unknown[]) {
		const started = performance.now();
		const statement = typeof args[0] === "string" ? args[0] : String((args[0] as { sql?: unknown })?.sql ?? name);
		const callbackIndex = [...args].reverse().findIndex((argument) => typeof argument === "function");
		if (callbackIndex >= 0) {
			const index = args.length - 1 - callbackIndex;
			const callback = args[index] as (...callbackArgs: unknown[]) => unknown;
			args[index] = (...callbackArgs: unknown[]) => { recordSql(statement, performance.now() - started, Boolean(callbackArgs[0])); return callback(...callbackArgs); };
		}
		return (original as (...methodArgs: unknown[]) => unknown).apply(this, args);
	};
	(wrapped as { __blogInstrumented?: boolean }).__blogInstrumented = true;
	target[name] = wrapped;
}

// mysql2 的 Promise 门面最终都会落到连接对象上执行，因此只给连接挂载计时，
// 避免 Pool 与 Connection 两层同时包装造成同一条 SQL 被记录两次。
rawPool.on("connection", (connection) => {
	const rawConnection = connection as { [key: string]: unknown };
	instrumentQueryMethod(rawConnection, "query");
	instrumentQueryMethod(rawConnection, "execute");
});

export async function pingDatabase() {
	await pool.query("SELECT 1");
}

export async function getDatabaseStatus() {
	const checkedAt = new Date().toISOString();
	const configuredConnectionLimit = rawPool.config?.connectionLimit ?? config.db.connectionLimit;
	const connectionSnapshot = () => {
		const totalConnections = rawPool._allConnections?.length ?? null;
		const idleConnections = rawPool._freeConnections?.length ?? null;
		const activeConnections = totalConnections === null || idleConnections === null ? null : Math.max(0, totalConnections - idleConnections);
		return { activeConnections, idleConnections, totalConnections };
	};
	// 成功与失败分支共用一次组装，避免后续加字段时只改一处导致两种返回形状不一致
	const buildStatus = (database: { name: string; host: string; version: string | null }) => ({
		connected: database.version !== null,
		checkedAt,
		lastActivityAt: getLastDatabaseActivityAt(),
		lastWriteAt: getLastDatabaseWriteAt(),
		database: { ...database, configuredConnectionLimit, ...connectionSnapshot() },
	});
	try {
		const [[row]] = await pool.query<mysql.RowDataPacket[]>(DATABASE_STATUS_SQL);
		return buildStatus({ name: String(row?.name ?? config.db.database), host: String(row?.host ?? config.db.host), version: String(row?.version ?? "unknown") });
	} catch (error) {
		// 探测失败本身不能抛出，但必须留下现场信息，否则监控面板只剩 connected:false
		console.warn("[db] 数据库状态探测失败", error);
		return buildStatus({ name: config.db.database, host: config.db.host, version: null });
	}
}
