import { chmod, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export type PendingAuthorization = {
	deviceCode: string;
	userCode: string;
	verificationUriComplete: string;
	expiresAt: string;
	interval: number;
};

export type SiteCredential = {
	accessToken?: string;
	expiresAt?: string;
	scopes?: string[];
	clientName?: string;
	pending?: PendingAuthorization;
};

type Store = { version: 1; sites: Record<string, SiteCredential> };

const filePath = join(homedir(), ".jayson-blog", "credentials.json");

/** 授权文件内容写坏：需要靠类型区分，不能靠 message 前缀（对外文案随时会改） */
class CorruptedStoreError extends Error {
	constructor() {
		super(`授权文件已损坏（JSON 解析失败），请删除 ${filePath} 后重新授权`);
		this.name = "CorruptedStoreError";
	}
}

function emptyStore(): Store {
	return { version: 1, sites: {} };
}

async function readStore(): Promise<Store> {
	try {
		const raw = await readFile(filePath, "utf8");
		let parsed: Partial<Store>;
		try {
			parsed = JSON.parse(raw) as Partial<Store>;
		} catch {
			// [275] 文件写坏时给出明确路径与处理方式，而不是笼统的"无法读取"
			throw new CorruptedStoreError();
		}
		// sites 必须是对象：JSON 里写成数组也会通过 typeof 判断，但数组没有站点键语义
		if (!parsed || typeof parsed !== "object" || !parsed.sites || typeof parsed.sites !== "object" || Array.isArray(parsed.sites)) {
			return emptyStore();
		}
		return { version: 1, sites: parsed.sites };
	} catch (error) {
		// 文件损坏的提示已经包含具体路径与处理方式，不能被下面的通用错误覆盖。
		if (error instanceof CorruptedStoreError) throw error;
		if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") return emptyStore();
		throw new Error("本机授权文件无法读取，请检查 ~/.jayson-blog/credentials.json");
	}
}

async function writeStore(store: Store) {
	const directory = dirname(filePath);
	await mkdir(directory, { recursive: true, mode: 0o700 });
	// mkdir 的 mode 只在目录首次创建时生效；老版本或手工创建的 ~/.jayson-blog 可能是 0755，
	// 这里显式收敛一次。Windows 上 chmod 只影响只读位，失败不影响凭据读写，所以吞掉错误。
	await chmod(directory, 0o700).catch(() => undefined);
	// [274] 原子写：直接覆盖会在崩溃时留下截断的 JSON，原凭据也随之丢失
	const tempPath = `${filePath}.${process.pid}.tmp`;
	try {
		await writeFile(tempPath, JSON.stringify(store, null, 2), { encoding: "utf8", mode: 0o600 });
		await chmod(tempPath, 0o600);
		await rename(tempPath, filePath);
	} catch (error) {
		await rm(tempPath, { force: true }).catch(() => undefined);
		throw error;
	}
}

export function blogOrigin() {
	const value = process.env.BLOG_ORIGIN?.trim();
	if (!value) throw new Error("未配置 BLOG_ORIGIN。请在 MCP 配置的 env 里填写博客 API 地址，例如 http://127.0.0.1:5180");
	let url: URL;
	try { url = new URL(value); } catch { throw new Error("BLOG_ORIGIN 不是有效地址"); }
	if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("BLOG_ORIGIN 需要使用 http 或 https");
	if (url.username || url.password) throw new Error("BLOG_ORIGIN 不能包含账号或密码");
	if (url.pathname !== "/" || url.search || url.hash) throw new Error("BLOG_ORIGIN 只填写源，例如 https://blog.example.com，不要带路径");
	return url.origin;
}

export async function readCredential(origin = blogOrigin()) {
	const store = await readStore();
	return store.sites[origin] ?? {};
}

export async function writeCredential(patch: SiteCredential, origin = blogOrigin()) {
	const store = await readStore();
	store.sites[origin] = { ...store.sites[origin], ...patch };
	await writeStore(store);
	return store.sites[origin];
}

export async function clearCredential(origin = blogOrigin()) {
	const store = await readStore();
	delete store.sites[origin];
	await writeStore(store);
}
