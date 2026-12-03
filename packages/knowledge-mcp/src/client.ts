import { spawn } from "node:child_process";
import { readFile, stat } from "node:fs/promises";
import { basename } from "node:path";
import {
	blogOrigin,
	clearCredential,
	currentProfileName,
	readCredential,
	writeCredential,
	type KnowledgeCredential,
} from "./credentials.js";

export class KnowledgeApiError extends Error {
	readonly code: string;
	readonly status: number;
	readonly interval?: number;
	constructor(status: number, body: { error?: string; message?: string; interval?: number }) {
		super(body.message || body.error || `请求失败 (${status})`);
		this.name = "KnowledgeApiError";
		this.code = body.error || "request_failed";
		this.status = status;
		this.interval = body.interval;
	}
}

async function request<T>(
	path: string,
	options: {
		method?: string;
		token?: string;
		body?: unknown;
		formData?: FormData;
	} = {},
): Promise<T> {
	const origin = blogOrigin();
	const headers = new Headers();

	if (options.token) {
		headers.set("authorization", `Bearer ${options.token}`);
	}

	let body: BodyInit | undefined;
	if (options.formData) {
		body = options.formData;
	} else if (options.body !== undefined) {
		headers.set("content-type", "application/json");
		body = JSON.stringify(options.body);
	}

	const response = await fetch(`${origin}${path}`, {
		method: options.method || "GET",
		headers,
		body,
		signal: AbortSignal.timeout(60_000),
	});

	if (response.status === 204) {
		return undefined as T;
	}

	const isJson = response.headers.get("content-type")?.includes("application/json");
	if (isJson) {
		// 反代 502、登录页 HTML、被截断的响应体都会让 response.json() 抛原生 SyntaxError：
		// 归一化成 KnowledgeApiError，调用方才有 status 可判断，也能给出可操作提示。
		let payload: { error?: string; message?: string; interval?: number };
		try {
			payload = (await response.json()) as { error?: string; message?: string; interval?: number };
		} catch {
			throw new KnowledgeApiError(response.status, { error: "invalid_response", message: `服务端返回了无法解析的响应 (HTTP ${response.status})` });
		}
		if (!response.ok) {
			throw new KnowledgeApiError(response.status, payload);
		}
		return payload as T;
	}

	if (!response.ok) {
		const text = await response.text().catch(() => "");
		throw new KnowledgeApiError(response.status, { message: text || `HTTP ${response.status}` });
	}

	return (await response.text()) as T;
}

function openBrowser(url: string): boolean {
	try {
		// [286] 只放行 http/https：URL 由服务端下发并经环境变量拼出，不能信任其内容
		try {
			const parsed = new URL(url);
			if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
		} catch {
			return false;
		}
		// [286] spawn 失败以异步 error 事件抛出，必须监听，否则未捕获异常会打挂 MCP 进程
		// cmd.exe 会对参数做二次解析，URL 里出现 & | < > ^ " 就可能被当成命令分隔符；
		// 浏览器授权地址不需要这些字符，直接拒绝比转义可靠。
		if (process.platform === "win32" && /[&|<>^"]/u.test(url)) return false;
		const child = process.platform === "win32"
			? spawn("cmd", ["/c", "start", "", url], { detached: true, stdio: "ignore", windowsHide: true })
			: process.platform === "darwin"
				? spawn("open", [url], { detached: true, stdio: "ignore" })
				: spawn("xdg-open", [url], { detached: true, stdio: "ignore" });
		child.on("error", () => undefined);
		child.unref();
		return true;
	} catch {
		return false;
	}
}

// 与服务端 kb MAX_ATTACHMENT_BYTES 一致
const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;

function sleep(ms: number) {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * 获取当前授权信息
 */
export async function currentKnowledgeProfile(): Promise<{
	credential: KnowledgeCredential;
	agentInfo?: {
		clientName: string;
		scopes: string[];
		allowedLibraryIds: number[];
		expiresAt: string;
		user: { id: number; username: string; nickname: string };
	};
} | null> {
	const cred = await readCredential();
	if (!cred.accessToken) return null;

	try {
		const info = await request<{
			clientName: string;
			scopes: string[];
			allowedLibraryIds: number[];
			expiresAt: string;
			user: { id: number; username: string; nickname: string };
		}>("/api/knowledge/agent/me", { token: cred.accessToken });

		return { credential: cred, agentInfo: info };
	} catch (error) {
		if (error instanceof KnowledgeApiError && (error.status === 401 || error.status === 403)) {
			// Token 已被撤销或失效，清空本地存储
			await clearCredential();
			return null;
		}
		throw error;
	}
}

/**
 * 发起普通用户知识库设备授权并轮询等待结果
 */
export async function connectKnowledge(options: {
	force?: boolean;
	scopes?: string[];
	clientName?: string;
} = {}): Promise<{ message: string; scopes: string[]; allowedLibraryIds: number[] }> {
	if (!options.force) {
		const existing = await currentKnowledgeProfile();
		if (existing && existing.agentInfo) {
			return {
				message: `知识库智能体已处于连接状态。\n普通账号: ${existing.agentInfo.user.nickname || existing.agentInfo.user.username}\n已授权库: ${existing.agentInfo.allowedLibraryIds.join(", ")}\n权限: ${existing.agentInfo.scopes.join(", ")}\n到期时间: ${existing.agentInfo.expiresAt}`,
				scopes: existing.agentInfo.scopes,
				allowedLibraryIds: existing.agentInfo.allowedLibraryIds,
			};
		}
	}

	const origin = blogOrigin();
	const profileName = currentProfileName();
	const clientName = options.clientName || `Personal AI Agent (${profileName})`;

	// 1. 发起请求
	const deviceReq = await request<{
		deviceCode: string;
		userCode: string;
		verificationUri: string;
		verificationUriComplete: string;
		expiresIn: number;
		interval: number;
	}>("/api/knowledge/agent/device/code", {
		method: "POST",
		body: {
			clientName,
			requestedScopes: options.scopes,
		},
	});

	const fullAuthUrl = `${origin}${deviceReq.verificationUriComplete}`;

	// 在 stderr 输出提示，绝不污染 stdout (stdio 协议通道)
	process.stderr.write(
		`\n[Knowledge MCP] 请在浏览器中确认授权：\n授权配对码: ${deviceReq.userCode}\n授权地址: ${fullAuthUrl}\n`,
	);

	openBrowser(fullAuthUrl);

	// 2. 轮询等待用户在浏览器中授权
	const deadline = Date.now() + deviceReq.expiresIn * 1000;
	let pollIntervalMs = (deviceReq.interval || 5) * 1000;

	// 首轮不等待：用户往往已经在浏览器里点了授权，白等一个 interval 只是徒增延迟。
	let firstAttempt = true;
	let lastTransportError: unknown = null;
	while (Date.now() < deadline) {
		if (!firstAttempt) await sleep(pollIntervalMs);
		firstAttempt = false;

		try {
			const tokenResult = await request<{
				accessToken: string;
				tokenType: string;
				expiresIn: number;
				scopes: string[];
				allowedLibraryIds: number[];
				clientName: string;
			}>("/api/knowledge/agent/device/token", {
				method: "POST",
				body: { deviceCode: deviceReq.deviceCode },
			});

			// 授权成功，保存凭据
			const expiresAt = new Date(Date.now() + tokenResult.expiresIn * 1000).toISOString();
			await writeCredential({
				accessToken: tokenResult.accessToken,
				expiresAt,
				scopes: tokenResult.scopes,
				allowedLibraryIds: tokenResult.allowedLibraryIds,
				clientName: tokenResult.clientName,
			});

			return {
				message: `知识库授权成功！\n客户端: ${tokenResult.clientName}\n已授权库 ID: ${tokenResult.allowedLibraryIds.join(", ")}\n已授予权限: ${tokenResult.scopes.join(", ")}\n有效期至: ${expiresAt}`,
				scopes: tokenResult.scopes,
				allowedLibraryIds: tokenResult.allowedLibraryIds,
			};
		} catch (error) {
			if (error instanceof KnowledgeApiError) {
				if (error.code === "authorization_pending") {
					continue;
				}
				if (error.code === "slow_down") {
					pollIntervalMs = Math.max(pollIntervalMs + 2000, (error.interval || 7) * 1000);
					continue;
				}
				if (error.code === "access_denied") {
					throw new Error("用户在网页中拒绝了本次授权请求。");
				}
				if (error.code === "expired_token") {
					throw new Error("授权请求已超时过期，请重新调用 kb_connect。");
				}
			}
			// 网络抖动（fetch 抛 TypeError / AbortError）不该让玩家重新走一遍配对：
			// 只要还在 deadline 内就继续轮询，把最后一次错误留到超时后统一抛出。
			if (!(error instanceof KnowledgeApiError)) {
				lastTransportError = error;
				continue;
			}
			throw error;
		}
	}

	const suffix = lastTransportError instanceof Error ? `（最后一次网络错误：${lastTransportError.message}）` : "";
	throw new Error(`授权等待超时 (10 分钟已过)${suffix}。`);
}

/**
 * 撤销本地授权
 */
export async function disconnectKnowledge(): Promise<string> {
	const current = await readCredential();
	if (!current.accessToken) return "当前尚未连接任何知识库。";
	// 只删本地凭据并不算断开：服务端的授权仍然有效，直到撤销接口被调用。
	// 不能打 /oauth/revoke：那条是标准 OAuth 客户端通道，要求 client_id + client_secret，
	// 而 MCP 走的是设备授权，根本没有 kb_oauth_clients 记录，调用必然 400/401。
	// 这里改用 /api/kb-agent/connections/revoke-self，凭 Bearer 令牌撤销自己。
	let revokeFailed = false;
	try {
		await request<void>("/api/kb-agent/connections/revoke-self", { method: "POST", token: current.accessToken });
	} catch {
		revokeFailed = true;
	}
	await clearCredential();
	return revokeFailed
		? "已清除本地凭据，但服务端撤销失败（令牌会在过期后失效）；建议在博客知识库设置的授权连接里手动撤销。"
		: "已撤销服务端授权并清除本地凭据。";
}

/**
 * 带有 Token 校验的基础请求帮助函数
 */
/** 读取本地凭据并做存在性/过期校验，供所有需要令牌的调用共用。 */
async function requireCredential(): Promise<KnowledgeCredential> {
	const cred = await readCredential();
	if (!cred.accessToken) {
		throw new Error("尚未连接博客个人知识库。请先调用 kb_connect 完成普通用户浏览器配对授权。");
	}
	// 本地凭据带过期时间：过期后继续用只会得到 401，提前给出可操作的提示
	if (cred.expiresAt) {
		const expiresAt = Date.parse(cred.expiresAt);
		if (Number.isFinite(expiresAt) && expiresAt <= Date.now()) {
			throw new Error("本地知识库凭据已过期，请重新调用 kb_connect 完成配对授权。");
		}
	}
	return cred;
}

async function callApi<T>(path: string, method = "GET", body?: unknown): Promise<T> {
	const cred = await requireCredential();
	return request<T>(path, { method, token: cred.accessToken, body });
}

// =============================================================================
// 业务工具 API 调用封装
// =============================================================================

export async function apiListLibraries(): Promise<any[]> {
	const res = await callApi<{ libraries: any[] }>("/api/knowledge/libraries");
	return res.libraries;
}

export async function apiGetTree(libraryId: number): Promise<any[]> {
	const res = await callApi<{ tree: any[] }>(`/api/knowledge/libraries/${libraryId}/tree`);
	return res.tree;
}

export async function apiSearch(query: string, libraryId?: number): Promise<any[]> {
	const params = new URLSearchParams({ q: query });
	if (libraryId) params.set("libraryId", String(libraryId));
	const res = await callApi<{ items: any[] }>(`/api/knowledge/search?${params.toString()}`);
	return res.items;
}

export async function apiGetDocument(documentId: number): Promise<any> {
	return callApi<any>(`/api/knowledge/documents/${documentId}`);
}

export async function apiCreateDocument(data: {
	libraryId: number;
	parentId?: number | null;
	kind: "document" | "folder";
	title: string;
	markdown?: string;
	tags?: string[];
	idempotencyKey?: string;
}): Promise<any> {
	return callApi<any>("/api/knowledge/documents", "POST", data);
}

export async function apiUpdateDocument(
	documentId: number,
	data: {
		expectedVersion: number;
		title: string;
		markdown: string;
		tags?: string[];
		idempotencyKey?: string;
	},
): Promise<any> {
	return callApi<any>(`/api/knowledge/documents/${documentId}`, "PUT", data);
}

export async function apiMoveDocument(
	documentId: number,
	targetParentId: number | null,
	sortOrder = 0,
): Promise<any> {
	return callApi<any>(`/api/knowledge/documents/${documentId}/move`, "POST", {
		targetParentId,
		sortOrder,
	});
}

export async function apiTrashDocument(documentId: number): Promise<any> {
	return callApi<any>(`/api/knowledge/documents/${documentId}/trash`, "POST");
}

export async function apiRestoreDocument(documentId: number): Promise<any> {
	return callApi<any>(`/api/knowledge/documents/${documentId}/restore`, "POST");
}

export async function apiListRevisions(documentId: number): Promise<any[]> {
	const res = await callApi<{ revisions: any[] }>(`/api/knowledge/documents/${documentId}/revisions`);
	return res.revisions;
}

export async function apiRestoreRevision(
	documentId: number,
	revisionId: number,
	expectedVersion: number,
): Promise<any> {
	return callApi<any>(
		`/api/knowledge/documents/${documentId}/revisions/${revisionId}/restore`,
		"POST",
		{ expectedVersion },
	);
}

export async function apiListComments(
	documentId: number,
	channel: "internal" | "public" = "internal",
): Promise<any[]> {
	const res = await callApi<{ comments: any[] }>(
		`/api/knowledge/documents/${documentId}/comments?channel=${channel}`,
	);
	return res.comments;
}

export async function apiAddComment(
	documentId: number,
	body: string,
	channel: "internal" | "public" = "internal",
	parentId?: number | null,
): Promise<any> {
	return callApi<any>(`/api/knowledge/documents/${documentId}/comments`, "POST", {
		body,
		channel,
		parentId,
	});
}

export async function apiUploadAttachment(documentId: number, localFilePath: string): Promise<any> {
	// 复用 callApi 的凭据校验（含 expiresAt 提前拦截），避免这里漏掉过期检查后
	// 传完整个文件才收到 401。
	const cred = await requireCredential();

	// 与后端 MAX_ATTACHMENT_BYTES 对齐：先看大小再读文件，避免把超大文件整个读进内存
	const fileStat = await stat(localFilePath).catch(() => null);
	if (!fileStat || !fileStat.isFile()) throw new Error(`${localFilePath} 不是可读取的文件`);
	if (fileStat.size > MAX_ATTACHMENT_BYTES) {
		throw new Error(`附件超过 ${Math.round(MAX_ATTACHMENT_BYTES / 1024 / 1024)}MB 上限，请先压缩或拆分`);
	}
	const fileBuffer = await readFile(localFilePath);
	const fileName = basename(localFilePath);
	const formData = new FormData();
	formData.append("file", new Blob([fileBuffer]), fileName);

	return request<any>(`/api/knowledge/documents/${documentId}/attachments`, {
		method: "POST",
		token: cred.accessToken,
		formData,
	});
}

export async function apiPreviewPublication(documentId: number): Promise<any> {
	return callApi<any>(`/api/knowledge/public/documents/${documentId}`);
}

export async function apiPublishDocument(documentId: number, revisionId?: number): Promise<any> {
	return callApi<any>(`/api/knowledge/documents/${documentId}/publish`, "POST", {
		revisionId,
	});
}

export async function apiUnpublishDocument(documentId: number): Promise<any> {
	return callApi<any>(`/api/knowledge/documents/${documentId}/unpublish`, "POST");
}

export async function apiGetAccess(documentId: number): Promise<any> {
	return callApi<any>(`/api/knowledge/documents/${documentId}/access`);
}

export async function apiSetMember(
	libraryId: number,
	userId: number,
	role: "manager" | "editor" | "commenter" | "viewer",
): Promise<any> {
	return callApi<any>(`/api/knowledge/libraries/${libraryId}/members`, "POST", {
		userId,
		role,
	});
}

export async function apiSetDocumentAccess(
	documentId: number,
	data: {
		accessMode: "inherit" | "members_only" | "restricted";
		explicitRoles?: Array<{ userId: number; role: "editor" | "commenter" | "viewer" }>;
	},
): Promise<any> {
	return callApi<any>(`/api/knowledge/documents/${documentId}/access`, "PUT", data);
}

export async function apiCreateShareLink(
	documentId: number,
	options: { expiresInDays?: number; includeDescendants?: boolean } = {},
): Promise<any> {
	return callApi<any>(`/api/knowledge/documents/${documentId}/share`, "POST", options);
}

export async function apiRevokeShareLink(linkId: number): Promise<any> {
	return callApi<any>(`/api/knowledge/share-links/${linkId}`, "DELETE");
}

export async function apiExportMarkdown(documentId: number): Promise<string> {
	return callApi<string>(`/api/knowledge/documents/${documentId}/export`);
}
