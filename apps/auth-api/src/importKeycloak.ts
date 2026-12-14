import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { pool } from "./db.js";
import { hashPassword, hashPasswordKeycloak } from "./crypto.js";
import { migrate } from "./migrate.js";

/**
 * Keycloak 导出导入工具。
 *
 * 支持两种输入：
 *   - `kcadm get users -r <realm>` / `kcadm get clients -r <realm>` 输出的数组
 *   - 包含 `users` / `clients` 字段的整包导出（realm partial export）
 *
 * 用法：
 *   tsx src/importKeycloak.ts backup.json
 *   cat backup.json | tsx src/importKeycloak.ts
 *   tsx src/importKeycloak.ts backup.json --dry-run
 */

type KeycloakCredential = {
	type?: string;
	algorithm?: string;
	hashedSaltedValue?: string;
	salt?: string;
	hashIterations?: number;
	digestAlgorithm?: string;
	additionalParameters?: Record<string, string[] | string>;
	value?: string;
};

type KeycloakUser = {
	id?: string;
	username?: string;
	email?: string;
	emailVerified?: boolean;
	enabled?: boolean;
	firstName?: string;
	lastName?: string;
	attributes?: Record<string, string[] | string>;
	credentials?: KeycloakCredential[];
	realmRoles?: string[];
};

type KeycloakClient = {
	clientId?: string;
	name?: string;
	secret?: string;
	publicClient?: boolean;
	redirectUris?: string[];
	attributes?: Record<string, string>;
	webOrigins?: string[];
	enabled?: boolean;
	surrogateAuthRequired?: boolean;
};

type ImportPayload = {
	users?: KeycloakUser[];
	clients?: KeycloakClient[];
};

function firstAttribute(attributes: Record<string, string[] | string> | undefined, key: string) {
	if (!attributes) return null;
	const value = attributes[key];
	if (typeof value === "string") return value;
	if (Array.isArray(value) && typeof value[0] === "string") return value[0];
	return null;
}

function cleanText(value: unknown, max: number) {
	if (typeof value !== "string") return null;
	// 去掉控制字符，避免把换行/零宽字符带进数据库。
	const normalized = Array.from(value.replace(/\p{Cc}/gu, "").trim()).slice(0, max).join("");
	return normalized || null;
}

/**
 * Keycloak 的 pbkdf2-sha256 凭据是 `salt + hash` 的 base64 拼接。
 * 这里把它原样存成可校验的 `keycloak-pbkdf2$...` 格式，登录成功后再升级为 scrypt。
 */
function convertCredential(credentials: KeycloakCredential[] | undefined) {
	const credential = credentials?.find((item) => item.type === "password");
	if (!credential) return null;
	if (credential.hashedSaltedValue && credential.salt) {
		const algorithm = (credential.algorithm ?? "pbkdf2-sha256").toLowerCase();
		if (algorithm === "argon2" || algorithm.startsWith("argon2")) {
			const param = (key: string, fallback: string) => {
				const raw = credential.additionalParameters?.[key];
				if (typeof raw === "string") return raw;
				if (Array.isArray(raw) && typeof raw[0] === "string") return raw[0];
				return fallback;
			};
			const rawType = param("type", "id").toLowerCase();
			const variant = rawType === "i" ? "argon2i" : rawType === "d" ? "argon2d" : "argon2id";
			const rawVer = param("version", "1.3");
			const version = rawVer === "1.0" || rawVer === "16" ? 16 : 19;
			const memory = Number(param("memory", "7168")) || 7168;
			const parallelism = Number(param("parallelism", "1")) || 1;
			const iterations = credential.hashIterations ?? 5;
			return `$${variant}$v=${version}$m=${memory},t=${iterations},p=${parallelism}$${credential.salt}$${credential.hashedSaltedValue}`;
		}
		const digest = algorithm.includes("sha512") ? "sha512" : "sha256";
		// Keycloak 的 digestAlgorithm 可能单独覆盖；只有明确写 sha512 才改。
		const declared = (credential.digestAlgorithm ?? "").toLowerCase();
		const finalDigest = declared === "sha512" ? "sha512" : digest;
		const iterations = credential.hashIterations ?? 27_500;
		return `keycloak-pbkdf2$${finalDigest}$${iterations}$${credential.salt}$${credential.hashedSaltedValue}`;
	}
	if (credential.value) {
		// 明文凭据（极少见，仅在 admin 重置时出现）：直接升级为 scrypt。
		return { plaintext: credential.value };
	}
	return null;
}

async function importUsers(users: KeycloakUser[], dryRun: boolean) {
	let imported = 0;
	let skipped = 0;
	for (const user of users) {
		const username = cleanText(user.username, 64);
		const email = cleanText(user.email, 190)?.toLowerCase() ?? null;
		if (!username || !email) {
			console.warn(`[import] 跳过缺少 username/email 的用户：${user.id ?? "(no id)"}`);
			skipped += 1;
			continue;
		}
		// 保留原 id 作为 sub，博客端已存储的 iss+sub 映射才能继续命中。
		const id = typeof user.id === "string" && /^[\w.-]{1,64}$/u.test(user.id) ? user.id : randomUUID();
		const nickname =
			cleanText(firstAttribute(user.attributes, "nickname"), 64) ??
			cleanText([user.firstName, user.lastName].filter(Boolean).join(" ") || null, 64) ??
			username;
		const picture = cleanText(firstAttribute(user.attributes, "picture"), 512);
		const avatarSourceRaw = cleanText(firstAttribute(user.attributes, "jayson_registration_picture_source"), 16);
		const avatarSource = avatarSourceRaw === "preset" || avatarSourceRaw === "upload" ? avatarSourceRaw : picture ? "upload" : null;

		const credential = convertCredential(user.credentials);
		let passwordHash: string;
		if (!credential) {
			// 没有可用凭据时写入一个无法匹配的占位哈希，账号只能通过重置密码激活。
			passwordHash = `scrypt$16384$8$1$${createHash("sha256").update(id).digest("base64")}`;
			console.warn(`[import] ${username} 没有可迁移的密码凭据，需要重置密码后登录`);
		} else if (typeof credential === "string") {
			passwordHash = credential;
		} else {
			passwordHash = await hashPasswordKeycloak(credential.plaintext);
		}

		const role = (user.realmRoles ?? []).includes("admin") ? "admin" : "user";
		const sql = `INSERT INTO auth_users
			(id, username, email, email_verified, nickname, avatar_url, avatar_source, password_hash, role, is_active)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
			ON DUPLICATE KEY UPDATE
			  username = VALUES(username), email = VALUES(email), email_verified = VALUES(email_verified),
			  nickname = VALUES(nickname),
			  avatar_url = COALESCE(VALUES(avatar_url), avatar_url),
			  avatar_source = COALESCE(VALUES(avatar_source), avatar_source)`;
		const params = [
			id,
			username,
			email,
			user.emailVerified ? 1 : 0,
			nickname,
			picture,
			avatarSource,
			passwordHash,
			role,
			user.enabled === false ? 0 : 1,
		];
		if (dryRun) {
			console.log(`[import:dry-run] user ${username} <${email}> id=${id} role=${role}`);
		} else {
			await pool.execute(sql, params);
		}
		imported += 1;
	}
	return { imported, skipped };
}

async function importClients(clients: KeycloakClient[], dryRun: boolean) {
	let imported = 0;
	let skipped = 0;
	for (const client of clients) {
		const clientId = cleanText(client.clientId, 128);
		if (!clientId) {
			skipped += 1;
			continue;
		}
		const isPublic = Boolean(client.publicClient);
		const name = cleanText(client.name ?? client.clientId, 128) ?? clientId;
		const redirectUris = (client.redirectUris ?? []).filter((uri) => typeof uri === "string" && uri.length <= 1024);
		const postLogout = (client.attributes?.["post.logout.redirect.uris"] ?? "")
			.split("##")
			.map((uri) => uri.trim())
			.filter(Boolean);
		const webOrigins = (client.webOrigins ?? []).filter((origin) => typeof origin === "string" && origin !== "+");
		// Keycloak 的 PKCE 配置在 attributes 里（S256 / empty）。
		const pkce = (client.attributes?.["pkce.code.challenge.method"] ?? "").toUpperCase() === "S256";
		const secret = typeof client.secret === "string" && client.secret ? client.secret : null;
		const secretHash = !isPublic && secret ? createHash("sha256").update(secret).digest("hex") : null;

		const sql = `INSERT INTO auth_clients
			(client_id, name, secret_hash, is_public, redirect_uris, post_logout_redirect_uris, web_origins, require_pkce, enabled)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
			ON DUPLICATE KEY UPDATE
			  name = VALUES(name), secret_hash = COALESCE(VALUES(secret_hash), secret_hash),
			  is_public = VALUES(is_public), redirect_uris = VALUES(redirect_uris),
			  post_logout_redirect_uris = VALUES(post_logout_redirect_uris),
			  web_origins = VALUES(web_origins), require_pkce = VALUES(require_pkce), enabled = VALUES(enabled)`;
		const params = [
			clientId,
			name,
			secretHash,
			isPublic ? 1 : 0,
			JSON.stringify(redirectUris),
			JSON.stringify(postLogout),
			JSON.stringify(webOrigins),
			// 公共客户端必须强制 PKCE；机密客户端沿用原配置。
			isPublic || pkce ? 1 : 0,
			client.enabled === false ? 0 : 1,
		];
		if (dryRun) {
			console.log(`[import:dry-run] client ${clientId} (${name}) public=${isPublic} pkce=${pkce}`);
		} else {
			await pool.execute(sql, params);
		}
		imported += 1;
	}
	return { imported, skipped };
}

async function readInput() {
	const filePath = process.argv.slice(2).find((arg) => !arg.startsWith("--"));
	if (filePath) return readFileSync(filePath, "utf8");
	const chunks: Buffer[] = [];
	for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk as Buffer));
	const raw = Buffer.concat(chunks).toString("utf8");
	if (!raw.trim()) throw new Error("没有输入：请提供文件路径或通过 stdin 传入 JSON");
	return raw;
}

async function main() {
	const dryRun = process.argv.includes("--dry-run");
	const raw = await readInput();
	let parsed: ImportPayload | KeycloakUser[] | KeycloakClient[];
	try {
		parsed = JSON.parse(raw) as ImportPayload | KeycloakUser[] | KeycloakClient[];
	} catch (error) {
		throw new Error(`输入不是合法 JSON：${error instanceof Error ? error.message : String(error)}`);
	}
	if (!dryRun) await migrate();

	let users: KeycloakUser[] = [];
	let clients: KeycloakClient[] = [];
	if (Array.isArray(parsed)) {
		// 数组形式时靠字段形状区分用户与客户端。
		users = parsed.filter((item): item is KeycloakUser => "username" in item || "email" in item);
		clients = parsed.filter((item): item is KeycloakClient => "clientId" in item);
	} else {
		users = parsed.users ?? [];
		clients = parsed.clients ?? [];
	}

	const userResult = await importUsers(users, dryRun);
	const clientResult = await importClients(clients, dryRun);
	console.log(
		`[import] 用户 ${userResult.imported} 条（跳过 ${userResult.skipped}），客户端 ${clientResult.imported} 条（跳过 ${clientResult.skipped}）${dryRun ? " [dry-run]" : ""}`,
	);
}

const isEntryPoint = process.argv[1]?.endsWith("importKeycloak.ts") || process.argv[1]?.endsWith("importKeycloak.js");
if (isEntryPoint) {
	main()
		.catch((error: unknown) => {
			console.error("[import] 失败", error);
			process.exitCode = 1;
		})
		.finally(() => {
			void pool.end().catch(() => undefined);
		});
}

export { importClients, importUsers, convertCredential, hashPassword };
