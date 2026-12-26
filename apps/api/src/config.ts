import dotenv from "dotenv";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

dotenv.config({ path: fileURLToPath(new URL("../../../.env", import.meta.url)) });

// 仓库根目录：.env 与 data/ 都相对它定位，避免受当前工作目录影响
const repositoryRoot = fileURLToPath(new URL("../../../", import.meta.url));

function numberFromEnv(value: string | undefined, fallback: number) {
	const trimmed = value?.trim();
	// `Number("")` is 0 rather than NaN, so an empty variable must fall back
	// instead of silently configuring a zero port or a zero-sized pool.
	if (!trimmed) return fallback;
	const parsed = Number(trimmed);
	return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function nonNegativeNumberFromEnv(value: string | undefined, fallback: number) {
	const trimmed = value?.trim();
	if (!trimmed) return fallback;
	const parsed = Number(trimmed);
	return Number.isFinite(parsed) && parsed >= 0 ? Math.floor(parsed) : fallback;
}

function booleanFromEnv(value: string | undefined, fallback = false) {
	const normalized = value?.trim().toLowerCase();
	if (!normalized) return fallback;
	return normalized === "true" || normalized === "1" || normalized === "yes" || normalized === "on";
}

const configuredLegacyAdminToken = (process.env.ADMIN_API_TOKEN ?? "").trim();

function databasePasswordFromEnv() {
	const encoded = process.env.MYSQL_PASSWORD_BASE64?.trim();
	if (!encoded) return process.env.MYSQL_PASSWORD ?? "";

	// The deployment manager encodes this value so systemd cannot reinterpret
	// special characters while reading the EnvironmentFile.
	const decoded = Buffer.from(encoded, "base64");
	const normalizedInput = encoded.replace(/=+$/, "");
	const normalizedOutput = decoded.toString("base64").replace(/=+$/, "");
	if (!decoded.length || normalizedInput !== normalizedOutput) {
		throw new Error("MYSQL_PASSWORD_BASE64 must be valid base64");
	}
	// Base64 validity alone does not prove the payload is UTF-8: invalid bytes
	// are silently rewritten to U+FFFD, which turns into an unexplainable
	// authentication failure later on.
	const text = decoded.toString("utf8");
	if (!Buffer.from(text, "utf8").equals(decoded)) {
		throw new Error("MYSQL_PASSWORD_BASE64 must decode to valid UTF-8");
	}
	return text;
}

const storageDrivers = ["local", "r2", "worker"] as const;
type StorageDriver = (typeof storageDrivers)[number];

function storageDriverFromEnv(): StorageDriver {
	const raw = process.env.STORAGE_DRIVER?.trim().toLowerCase();
	if (!raw) return "local";
	const matched = storageDrivers.find((driver) => driver === raw);
	if (!matched) {
		// An unknown value used to fall through to the auto-detect branch in
		// storage.ts, silently activating a backend the operator never chose.
		throw new Error(`STORAGE_DRIVER must be one of ${storageDrivers.join(", ")}, received "${raw}"`);
	}
	return matched;
}

const compilerMaxTimeoutMs = numberFromEnv(process.env.COMPILER_MAX_TIMEOUT_MS, 30_000);

/**
 * 加速线路按配置顺序排列。GITHUB_ACCEL_BASE_URLS 优先，未设置或为空时兼容旧的单地址变量。
 * 只接受纯 http(s) 源站，路由标识使用 host，非法配置直接阻止服务带着错误线路启动。
 */
export function parseGithubAccelBaseUrls(listValue: string | undefined, singleValue: string | undefined): string[] {
	const listItems = (listValue ?? "").split(/[\s,]+/u).map((item) => item.trim()).filter(Boolean);
	const rawItems = listItems.length > 0 ? listItems : [singleValue?.trim() ?? ""];
	const origins: string[] = [];
	const seenHosts = new Set<string>();
	for (const raw of rawItems) {
		const item = raw.trim();
		if (!item) continue;
		let url: URL;
		try {
			url = new URL(item);
		} catch {
			throw new Error(`GITHUB_ACCEL_BASE_URLS 含无效地址："${item}"`);
		}
		if (url.protocol !== "http:" && url.protocol !== "https:") {
			throw new Error(`GITHUB_ACCEL_BASE_URLS 只支持 http/https 地址："${item}"`);
		}
		if (url.username || url.password) {
			throw new Error("GITHUB_ACCEL_BASE_URLS 不能包含用户名或密码");
		}
		if (url.pathname !== "/" || url.search || url.hash) {
			throw new Error(`GITHUB_ACCEL_BASE_URLS 只接受不带路径、查询或片段的源站地址："${item}"`);
		}
		if (seenHosts.has(url.host)) continue;
		seenHosts.add(url.host);
		origins.push(url.origin);
	}
	return origins;
}

const githubAccelBaseUrls = parseGithubAccelBaseUrls(process.env.GITHUB_ACCEL_BASE_URLS, process.env.GITHUB_ACCEL_BASE_URL);

export const config = {
	host: process.env.API_HOST?.trim() || "127.0.0.1",
	port: numberFromEnv(process.env.API_PORT, 5180),
	clientOrigin: process.env.CLIENT_ORIGIN ?? "http://localhost:5174",
	// 只有明确部署在反向代理后面才信任 X-Forwarded-For，否则按直连地址计限流
	trustProxy: booleanFromEnv(process.env.TRUST_PROXY),
	// `change-me` was the old example value and must never enable a real login.
	adminToken: configuredLegacyAdminToken === "change-me" ? "" : configuredLegacyAdminToken,
	// 知识库 Agent 设备交付令牌的加密密钥，缺省时退回复用 ADMIN_API_TOKEN
	kbAgentTokenSecret: (process.env.KB_AGENT_TOKEN_SECRET ?? "").trim(),
	adminName: process.env.ADMIN_DISPLAY_NAME?.trim() || "admin",
	// [128] 不再把业务域名硬编码为默认值：漏配时回退到请求来源，而不是生成指向他人域名的公开链接
	filesPublicOrigin: (process.env.FILES_PUBLIC_ORIGIN?.trim() ?? "").replace(/\/+$/u, ""),
	monitorSlowRequestMs: numberFromEnv(process.env.MONITOR_SLOW_REQUEST_MS, 1000),
	monitorSlowSqlMs: numberFromEnv(process.env.MONITOR_SLOW_SQL_MS, 200),
	agentGrantDays: Math.min(365, Math.max(1, numberFromEnv(process.env.AGENT_GRANT_DAYS, 90))),
	compiler: {
		dockerBinary: process.env.COMPILER_DOCKER_BIN?.trim() || "docker",
		network: process.env.COMPILER_DOCKER_NETWORK?.trim() || "none",
		// This directory must be visible to the Docker daemon. Deployments set it
		// below the application directory instead of using a PrivateTmp path.
		workDirectory: process.env.COMPILER_WORKDIR?.trim() || ".compiler-work",
		// Keep the default below the ceiling, otherwise validateOptions trims it
		// to an arbitrary value and the sandbox timeout becomes unpredictable.
		defaultTimeoutMs: Math.min(numberFromEnv(process.env.COMPILER_TIMEOUT_MS, 20_000), compilerMaxTimeoutMs),
		maxTimeoutMs: compilerMaxTimeoutMs,
		maxSourceBytes: numberFromEnv(process.env.COMPILER_MAX_SOURCE_BYTES, 256 * 1024),
		maxStdinBytes: numberFromEnv(process.env.COMPILER_MAX_STDIN_BYTES, 64 * 1024),
		maxConcurrentJobs: numberFromEnv(process.env.COMPILER_MAX_CONCURRENT, 2),
		maxQueuedJobs: numberFromEnv(process.env.COMPILER_MAX_QUEUED, 8),
		memoryLimit: process.env.COMPILER_MEMORY_LIMIT?.trim() || "256m",
		cpuLimit: process.env.COMPILER_CPU_LIMIT?.trim() || "1",
	},
	githubAccel: {
		// 首条线路作为默认线路，baseUrls 保留完整的可选线路；都为空表示未配置
		baseUrl: githubAccelBaseUrls[0] ?? "",
		baseUrls: githubAccelBaseUrls,
		// 与加速节点的 ACCEL_SECRET 必须是同一个值；两端都配了才能签发出可用 ticket
		secret: (process.env.GITHUB_ACCEL_SECRET ?? "").trim(),
		timeoutMs: numberFromEnv(process.env.GITHUB_ACCEL_TIMEOUT_MS, 8_000),
		ticketTtlMinutes: numberFromEnv(process.env.GITHUB_ACCEL_TICKET_TTL_MINUTES, 30),
	},
	puml: {
		// 整个 PlantUML 功能的开关；关闭后本地引擎与远程回退都不会被调用
		enabled: booleanFromEnv(process.env.PUML_ENABLED, true),
		// 留空表示自动探测：PATH -> JAVA_HOME/bin -> 常见安装目录
		javaPath: process.env.PUML_JAVA?.trim() || "",
		// 相对路径按仓库根解析，默认使用 `pnpm puml:install` 下载的位置
		jarPath: resolve(repositoryRoot, process.env.PUML_JAR?.trim() || "data/plantuml/plantuml.jar"),
		// 远程渲染服务地址（例如 https://www.plantuml.com/plantuml），留空表示禁用回退
		serverUrl: (process.env.PUML_SERVER_URL?.trim() || "").replace(/\/+$/u, ""),
		timeoutMs: numberFromEnv(process.env.PUML_TIMEOUT_MS, 8_000),
	},
	db: {
		host: process.env.MYSQL_HOST ?? "127.0.0.1",
		port: numberFromEnv(process.env.MYSQL_PORT, 3306),
		database: process.env.MYSQL_DATABASE ?? "jayson_blog",
		user: process.env.MYSQL_USER ?? "root",
		password: databasePasswordFromEnv(),
		connectionLimit: numberFromEnv(process.env.MYSQL_CONNECTION_LIMIT, 10),
	},
	storage: {
		driver: storageDriverFromEnv(),
		r2: {
			accountId: process.env.R2_ACCOUNT_ID?.trim() || "",
			accessKeyId: process.env.R2_ACCESS_KEY_ID?.trim() || "",
			secretAccessKey: process.env.R2_SECRET_ACCESS_KEY?.trim() || "",
			bucketName: process.env.R2_BUCKET_NAME?.trim() || "",
			publicUrl: (process.env.R2_PUBLIC_URL?.trim() || "").replace(/\/+$/u, ""),
			endpoint: process.env.R2_ENDPOINT?.trim() || "",
			region: process.env.R2_REGION?.trim() || "auto",
			keepLocalCopy: booleanFromEnv(process.env.R2_KEEP_LOCAL_COPY),
		},
		worker: {
			url: (process.env.WORKER_STORAGE_URL?.trim() || "").replace(/\/+$/u, ""),
			token: process.env.WORKER_STORAGE_TOKEN?.trim() || "",
			keepLocalCopy: booleanFromEnv(process.env.WORKER_KEEP_LOCAL_COPY),
		},
	},
	scheduleReleaseSync: {
		githubRepo: (process.env.SCHEDULE_RELEASE_GITHUB_REPO?.trim() || "F-Jayson/MobileSchedule").replace(/^\/+|\/+$/gu, ""),
		githubToken: (process.env.SCHEDULE_RELEASE_GITHUB_TOKEN ?? process.env.GITHUB_TOKEN ?? "").trim(),
		syncToken: (process.env.SCHEDULE_RELEASE_SYNC_TOKEN ?? "").trim(),
		autoSyncMinutes: nonNegativeNumberFromEnv(process.env.SCHEDULE_RELEASE_AUTO_SYNC_MINUTES, 360),
	},
};

function warnIncompleteStorageConfig() {
	const { driver, r2, worker } = config.storage;
	if (driver === "r2") {
		const missing = [
			["R2_ACCOUNT_ID", r2.accountId],
			["R2_ACCESS_KEY_ID", r2.accessKeyId],
			["R2_SECRET_ACCESS_KEY", r2.secretAccessKey],
			["R2_BUCKET_NAME", r2.bucketName],
		].filter(([, value]) => !value).map(([name]) => name);
		if (missing.length) console.warn(`[config] STORAGE_DRIVER=r2 但缺少 ${missing.join(", ")}，存储功能将不可用`);
	}
	if (driver === "worker") {
		const missing = [["WORKER_STORAGE_URL", worker.url], ["WORKER_STORAGE_TOKEN", worker.token]]
			.filter(([, value]) => !value)
			.map(([name]) => name);
		if (missing.length) console.warn(`[config] STORAGE_DRIVER=worker 但缺少 ${missing.join(", ")}，存储功能将不可用`);
	}
}

warnIncompleteStorageConfig();

if (process.env.NODE_ENV === "production") {
	if (!config.adminToken) {
		console.warn("[config] ADMIN_API_TOKEN 未配置：传统管理员登录接口已关闭");
	} else if (config.adminToken.length < 16) {
		console.warn("[config] ADMIN_API_TOKEN 长度不足 16 位，存在被暴力枚举的风险");
	}
	// 交付令牌加密密钥缺失时设备授权流程会直接失败，这里提前提示而不是静默降级
	if (!config.kbAgentTokenSecret && !config.adminToken) {
		console.warn("[config] KB_AGENT_TOKEN_SECRET 与 ADMIN_API_TOKEN 都未配置：知识库 Agent 设备授权将不可用");
	}
}
