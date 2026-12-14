import { createAuthApp } from "./app.js";
import { config } from "./config.js";
import { closeDatabase, pingDatabase } from "./db.js";
import { createMailer } from "./mailer.js";
import { migrate, missingTables } from "./migrate.js";
import { createMySqlAuthStore } from "./repository.js";
import { createDefaultSigningKeyManager } from "./signingKeys.js";

async function main() {
	await migrate();
	const missing = await missingTables();
	if (missing.length) throw new Error(`数据库缺少表：${missing.join(", ")}`);
	await pingDatabase();

	const store = createMySqlAuthStore();
	const mailer = createMailer();
	const signingKeys = createDefaultSigningKeyManager(store);
	// 提前加载/生成签名密钥：首次签发 token 时不再承担 RSA 生成延迟。
	await signingKeys();

	const app = createAuthApp({ store, mailer, signingKeys });
	const server = app.listen(config.port, config.host, () => {
		console.log(`[auth-api] listening on http://${config.host}:${config.port}`);
		console.log(`[auth-api] issuer: ${config.issuer}`);
		if (!mailer.enabled) console.warn("[auth-api] SMTP 未配置：注册与找回密码的邮箱验证码将无法发送");
	});

	// 优雅退出：停止接收新连接后再关闭连接池，避免部署时出现悬挂事务。
	let shuttingDown = false;
	const shutdown = (signal: string) => {
		if (shuttingDown) return;
		shuttingDown = true;
		console.log(`[auth-api] ${signal} 收到，正在退出`);
		server.close(() => {
			void closeDatabase()
				.catch((error: unknown) => console.error("[auth-api] 关闭数据库连接池失败", error))
				.finally(() => process.exit(0));
		});
		// 兜底：10 秒内没关完就强制退出。
		setTimeout(() => process.exit(1), 10_000).unref();
	};
	process.on("SIGTERM", () => shutdown("SIGTERM"));
	process.on("SIGINT", () => shutdown("SIGINT"));
}

main().catch((error: unknown) => {
	console.error("[auth-api] 启动失败", error);
	process.exitCode = 1;
});
