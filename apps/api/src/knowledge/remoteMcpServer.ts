import type { Request, RequestHandler, Response } from "express";
import { Router } from "express";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { SSEServerTransport } from "@modelcontextprotocol/sdk/server/sse.js";
import { z } from "zod";
import {
	addCommentService,
	createKnowledgeDocument,
	createShareLinkService,
	getKnowledgeDocument,
	getKnowledgeDocumentRevisions,
	getUserLibraryTree,
	listCommentsService,
	listUserLibraries,
	moveKnowledgeDocument,
	publishKnowledgeDocumentService,
	resolveCommentService,
	restoreDocumentRevision,
	restoreKnowledgeDocument,
	revokeShareLinkService,
	saveKnowledgeDocument,
	searchKnowledge,
	trashKnowledgeDocument,
	unpublishKnowledgeDocumentService,
} from "./service.js";
import { getDocumentDetail, getShareLinkById } from "./repository.js";
import { getKbGrantByToken, withIdempotency, type KbAgentGrant } from "./agentStore.js";
import { KbAccessDeniedError, KbNotFoundError, KbVersionConflictError } from "./errors.js";
import { grantAllowsLibrary } from "./grantScope.js";

export const remoteMcpRouter = Router();

interface RemoteMcpSession {
	transport: SSEServerTransport;
	server: McpServer;
	grant: KbAgentGrant;
	token: string;
	createdAt: number;
	response: Response;
}

const activeSessions = new Map<string, RemoteMcpSession>();

// 会话表上限：SSE 是长连接，异常断网（进程被杀、NAT 超时、代理层丢弃）时
// req 的 close 事件不保证到达，只靠事件回调兜底会让 Map 无界增长。
// 这里在每次建连时做一次零定时器裁剪，并给硬上限兜底。
const MAX_ACTIVE_SESSIONS = 200;

function sessionIsDead(session: RemoteMcpSession, now: number): boolean {
	const expiresMs = Date.parse(session.grant.expiresAt);
	if (Number.isFinite(expiresMs) && expiresMs <= now) return true;
	const socket = session.response.socket;
	// req 的 close 在异常断网时不一定到达，但套接字被销毁后不能再占名额。
	return !socket || socket.destroyed || session.response.writableEnded;
}

function dropMcpSession(id: string, session: RemoteMcpSession): void {
	if (!activeSessions.delete(id)) return;
	void session.server.close().catch(() => undefined);
	void session.transport.close().catch(() => undefined);
}

function pruneActiveSessions(now = Date.now()): void {
	for (const [id, session] of activeSessions) {
		if (sessionIsDead(session, now)) dropMcpSession(id, session);
	}
}

function textResponse(text: string, isError = false) {
	return {
		content: [{ type: "text" as const, text }],
		isError,
	};
}

function jsonResponse(data: unknown) {
	return {
		content: [{ type: "text" as const, text: typeof data === "string" ? data : JSON.stringify(data, null, 2) }],
	};
}

function handleFailure(error: unknown) {
	if (error instanceof KbVersionConflictError) {
		return textResponse(`[409 版本冲突] ${error.message}，请重新获取最新版本合并后再保存。`, true);
	}
	if (error instanceof KbAccessDeniedError) {
		return textResponse(`[403 权限拒绝] ${error.message}`, true);
	}
	if (error instanceof KbNotFoundError) {
		return textResponse(`[404 资源不存在] ${error.message}`, true);
	}
	// [203] 未知异常只回通用文案：内部 message 可能携带 SQL/路径等敏感信息
	if (error instanceof Error) console.error("[remote-mcp] 操作失败:", error);
	return textResponse("[错误] 操作执行失败，请稍后重试", true);
}

/**
 * 校验 Scope 权限辅助
 */
function assertScope(grant: KbAgentGrant, requiredScope: string) {
	if (!grant.scopes.includes(requiredScope)) {
		throw new KbAccessDeniedError(`缺少必需的操作权限 Scope: ${requiredScope}`);
	}
}

/**
 * 校验知识库在授权范围内辅助
 */
function assertLibrary(grant: KbAgentGrant, libraryId: number) {
	if (!grantAllowsLibrary(grant.allowedLibraryIds, libraryId)) {
		throw new KbAccessDeniedError(`知识库 ID ${libraryId} 不在该客户端授权访问列表中`);
	}
}

/**
 * 集合相等比较：scopes / allowedLibraryIds 是「集合」语义，顺序不应影响判定。
 * 用 join(',') 直接比较会把 ["kb:read","kb:write"] 与 ["kb:write","kb:read"] 判成不同，
 * 导致已建立的长连接被无谓地踢掉。
 */
function sameScopeSet<T extends string | number>(
	a: readonly T[] | null | undefined,
	b: readonly T[] | null | undefined,
): boolean {
	const left = new Set<T>(a ?? []);
	const right = new Set<T>(b ?? []);
	if (left.size !== right.size) return false;
	for (const item of left) {
		if (!right.has(item)) return false;
	}
	return true;
}

/**
 * 为指定授权会话创建并初始化 McpServer 实例
 */
export function createRemoteKnowledgeMcpServer(grant: KbAgentGrant): McpServer {
	const server = new McpServer({
		name: "jayson-blog-remote-knowledge-mcp",
		version: "1.1.0",
	});

	const userId = grant.userId;

	// 1. kb_status
	server.tool("kb_status", "查看当前远程连接状态、授权账号、库范围与 Scope 列表", {}, async () => {
		const libraryLabel = grant.allowedLibraryIds.length > 0 ? grant.allowedLibraryIds.join(", ") : "无";
		return textResponse(
			`[远程知识库 MCP 已连接]\n客户端名称: ${grant.clientName}\n授权账号: ${grant.user?.nickname || grant.user?.username} (ID: ${userId})\n授权知识库: ${libraryLabel}\n生效 Scope: ${grant.scopes.join(", ")}\n有效期至: ${grant.expiresAt}`,
		);
	});

	// 2. kb_list_libraries
	server.tool(
		"kb_list_libraries",
		"获取当前用户有权访问的知识库列表",
		{},
		async () => {
			try {
				assertScope(grant, "kb:read");
				const list = await listUserLibraries(userId);
				const filtered = list.filter((library) => grantAllowsLibrary(grant.allowedLibraryIds, library.id));
				return jsonResponse({
					total: filtered.length,
					items: filtered,
				});
			} catch (err) {
				return handleFailure(err);
			}
		},
	);

	// 3. kb_get_tree
	server.tool(
		"kb_get_tree",
		"获取指定知识库的完整文档目录树结构",
		{ libraryId: z.number().int().positive() },
		async ({ libraryId }) => {
			try {
				assertScope(grant, "kb:read");
				assertLibrary(grant, libraryId);
				const tree = await getUserLibraryTree(userId, libraryId);
				return jsonResponse(tree);
			} catch (err) {
				return handleFailure(err);
			}
		},
	);

	// 4. kb_search
	server.tool(
		"kb_search",
		"在知识库已授权文档中进行关键词检索",
		{
			query: z.string().trim().min(1),
			libraryId: z.number().int().positive().optional(),
		},
		async ({ query, libraryId }) => {
			try {
				assertScope(grant, "kb:read");
				if (libraryId) assertLibrary(grant, libraryId);
				const results = await searchKnowledge(userId, query, libraryId);
				// 未传 libraryId 时检索会扫过用户全部可见库，返回前必须裁到授权列表；空列表不放行任何库
				const scopedResults = results.filter((item) => grantAllowsLibrary(grant.allowedLibraryIds, item.libraryId));
				return jsonResponse(scopedResults);
			} catch (err) {
				return handleFailure(err);
			}
		},
	);

	// 5. kb_get_document
	server.tool(
		"kb_get_document",
		"获取指定知识库文档的详细内容、当前版本与元数据",
		{ documentId: z.number().int().positive() },
		async ({ documentId }) => {
			try {
				assertScope(grant, "kb:read");
				const doc = await getKnowledgeDocument(userId, documentId);
				assertLibrary(grant, doc.libraryId);
				return jsonResponse(doc);
			} catch (err) {
				return handleFailure(err);
			}
		},
	);

	// 6. kb_create_document
	server.tool(
		"kb_create_document",
		"在指定知识库下创建新文档或文件夹",
		{
			libraryId: z.number().int().positive(),
			parentId: z.number().int().positive().nullable().optional(),
			kind: z.enum(["document", "folder"]).default("document"),
			title: z.string().trim().min(1).max(255),
			markdown: z.string().optional().default(""),
			idempotencyKey: z.string().trim().optional(),
		},
		async ({ libraryId, parentId, kind, title, markdown, idempotencyKey }) => {
			try {
				assertScope(grant, "kb:write");
				assertLibrary(grant, libraryId);

				return await withIdempotency(
					userId,
					grant.id,
					"doc_create",
					idempotencyKey,
					{ libraryId, parentId, kind, title, markdown },
					async () => {
						const doc = await createKnowledgeDocument(userId, {
							libraryId,
							parentId: parentId ?? null,
							kind,
							title,
							markdown,
						});
						return jsonResponse({
							status: "created",
							documentId: doc.id,
							title: doc.title,
							version: doc.version,
						});
					},
				);
			} catch (err) {
				return handleFailure(err);
			}
		},
	);

	// 7. kb_update_document
	server.tool(
		"kb_update_document",
		"更新知识库文档 Markdown 正文或标题 (必须提供 expectedVersion 乐观锁)",
		{
			documentId: z.number().int().positive(),
			expectedVersion: z.number().int().positive(),
			title: z.string().trim().min(1).max(255).optional(),
			markdown: z.string().optional(),
			idempotencyKey: z.string().trim().optional(),
		},
		async ({ documentId, expectedVersion, title, markdown, idempotencyKey }) => {
			try {
				assertScope(grant, "kb:write");
				const docInfo = await getDocumentDetail(documentId);
				if (!docInfo) throw new KbNotFoundError("文档不存在");
				assertLibrary(grant, docInfo.libraryId);

				return await withIdempotency(
					userId,
					grant.id,
					"doc_update",
					idempotencyKey,
					{ documentId, expectedVersion, title, markdown },
					async () => {
						const currentDoc = await getKnowledgeDocument(userId, documentId);
						const saved = await saveKnowledgeDocument(userId, documentId, {
							expectedVersion,
							title: title ?? currentDoc.title,
							markdown: markdown ?? currentDoc.markdown,
						});
						return jsonResponse({
							status: saved.status,
							documentId,
							version: saved.version,
						});
					},
				);
			} catch (err) {
				return handleFailure(err);
			}
		},
	);

	// 8. kb_move_document
	server.tool(
		"kb_move_document",
		"移动文档节点到新父节点或调整同级排序 (防循环移动)",
		{
			documentId: z.number().int().positive(),
			targetParentId: z.number().int().positive().nullable(),
			targetSortOrder: z.number().int().optional(),
		},
		async ({ documentId, targetParentId, targetSortOrder }) => {
			try {
				assertScope(grant, "kb:write");
				// 文档不存在时必须直接拒绝，绝不能让 fail-open 分支把越权操作漏过去
				const docInfo = await getDocumentDetail(documentId);
				if (!docInfo) throw new KbNotFoundError("文档不存在");
				assertLibrary(grant, docInfo.libraryId);

				await moveKnowledgeDocument(userId, documentId, targetParentId, targetSortOrder ?? 0);
				return textResponse(`文档 ID ${documentId} 已成功移动至新目标位置。`);
			} catch (err) {
				return handleFailure(err);
			}
		},
	);

	// 9. kb_list_revisions
	server.tool(
		"kb_list_revisions",
		"查看指定文档的不可变历史修订版本列表",
		{ documentId: z.number().int().positive() },
		async ({ documentId }) => {
			try {
				assertScope(grant, "kb:read");
				const docInfo = await getDocumentDetail(documentId);
				if (!docInfo) throw new KbNotFoundError("文档不存在");
				assertLibrary(grant, docInfo.libraryId);

				const revs = await getKnowledgeDocumentRevisions(userId, documentId);
				return jsonResponse(revs);
			} catch (err) {
				return handleFailure(err);
			}
		},
	);

	// 10. kb_restore_revision
	server.tool(
		"kb_restore_revision",
		"将文档历史版本回滚生成为最新的当前版本",
		{
			documentId: z.number().int().positive(),
			revisionId: z.number().int().positive(),
			expectedVersion: z.number().int().positive(),
		},
		async ({ documentId, revisionId, expectedVersion }) => {
			try {
				assertScope(grant, "kb:write");
				const docInfo = await getDocumentDetail(documentId);
				if (!docInfo) throw new KbNotFoundError("文档不存在");
				assertLibrary(grant, docInfo.libraryId);

				const restored = await restoreDocumentRevision(userId, documentId, revisionId, expectedVersion);
				return jsonResponse({
					status: "restored",
					documentId,
					version: restored.version,
				});
			} catch (err) {
				return handleFailure(err);
			}
		},
	);

	// 11. kb_publish_document
	server.tool(
		"kb_publish_document",
		"将文档当前快照公开发布 (需敏感权限 kb:publish)",
		{ documentId: z.number().int().positive() },
		async ({ documentId }) => {
			try {
				assertScope(grant, "kb:publish");
				const docInfo = await getDocumentDetail(documentId);
				if (!docInfo) throw new KbNotFoundError("文档不存在");
				assertLibrary(grant, docInfo.libraryId);

				await publishKnowledgeDocumentService(userId, documentId);
				return textResponse(`文档 ID ${documentId} 已成功发布公开快照。`);
			} catch (err) {
				return handleFailure(err);
			}
		},
	);

	// 12. kb_unpublish_document
	server.tool(
		"kb_unpublish_document",
		"撤回文档的公开发布快照 (公开通道立即失效 404)",
		{ documentId: z.number().int().positive() },
		async ({ documentId }) => {
			try {
				assertScope(grant, "kb:publish");
				const docInfo = await getDocumentDetail(documentId);
				if (!docInfo) throw new KbNotFoundError("文档不存在");
				assertLibrary(grant, docInfo.libraryId);

				await unpublishKnowledgeDocumentService(userId, documentId);
				return textResponse(`文档 ID ${documentId} 已撤销公开快照，公开接口立即失效。`);
			} catch (err) {
				return handleFailure(err);
			}
		},
	);

	// 13. kb_create_share_link
	server.tool(
		"kb_create_share_link",
		"创建高熵只读分享链接 (需敏感权限 kb:share)",
		{
			documentId: z.number().int().positive(),
			expireDays: z.number().int().min(1).max(30).default(7),
		},
		async ({ documentId, expireDays }) => {
			try {
				assertScope(grant, "kb:share");
				const docInfo = await getDocumentDetail(documentId);
				if (!docInfo) throw new KbNotFoundError("文档不存在");
				assertLibrary(grant, docInfo.libraryId);

				const link = await createShareLinkService(userId, documentId, { expiresInDays: expireDays });
				return jsonResponse(link);
			} catch (err) {
				return handleFailure(err);
			}
		},
	);

	// 14. kb_revoke_share_link
	server.tool(
		"kb_revoke_share_link",
		"立即撤销指定的分享链接",
		{ linkId: z.number().int().positive() },
		async ({ linkId }) => {
			try {
				assertScope(grant, "kb:share");
				// 撤销分享前必须先校验链接所属库在授权范围内
				const link = await getShareLinkById(linkId);
				if (!link) throw new KbNotFoundError("分享链接不存在");
				assertLibrary(grant, link.libraryId);
				await revokeShareLinkService(userId, linkId);
				return textResponse(`分享链接 ID ${linkId} 已成功撤销。`);
			} catch (err) {
				return handleFailure(err);
			}
		},
	);

	// 15. kb_trash_document
	server.tool(
		"kb_trash_document",
		"将文档移入回收站 (需敏感权限 kb:delete)",
		{ documentId: z.number().int().positive() },
		async ({ documentId }) => {
			try {
				assertScope(grant, "kb:delete");
				const docInfo = await getDocumentDetail(documentId);
				if (!docInfo) throw new KbNotFoundError("文档不存在");
				assertLibrary(grant, docInfo.libraryId);

				await trashKnowledgeDocument(userId, documentId);
				return textResponse(`文档 ID ${documentId} 已移入回收站。`);
			} catch (err) {
				return handleFailure(err);
			}
		},
	);

	// 16. kb_restore_document
	server.tool(
		"kb_restore_document",
		"从回收站恢复已删除的文档",
		{ documentId: z.number().int().positive() },
		async ({ documentId }) => {
			try {
				assertScope(grant, "kb:write");
				// 回收站文档也要校验库范围：getDocumentDetail 不筛 deleted_at，正好可用于此处
				const docInfo = await getDocumentDetail(documentId);
				if (!docInfo) throw new KbNotFoundError("文档不存在");
				assertLibrary(grant, docInfo.libraryId);
				await restoreKnowledgeDocument(userId, documentId);
				return textResponse(`文档 ID ${documentId} 已从回收站成功恢复。`);
			} catch (err) {
				return handleFailure(err);
			}
		},
	);

	// 17. kb_list_comments
	server.tool(
		"kb_list_comments",
		"查看指定文档的评论列表 (支持 internal 内部协作者评论与 public 公开评论)",
		{
			documentId: z.number().int().positive(),
			channel: z.enum(["internal", "public"]).default("internal"),
		},
		async ({ documentId, channel }) => {
			try {
				assertScope(grant, "kb:read");
				const docInfo = await getDocumentDetail(documentId);
				if (!docInfo) throw new KbNotFoundError("文档不存在");
				assertLibrary(grant, docInfo.libraryId);

				const comments = await listCommentsService(userId, documentId, channel);
				return jsonResponse(comments);
			} catch (err) {
				return handleFailure(err);
			}
		},
	);

	// 18. kb_add_comment
	server.tool(
		"kb_add_comment",
		"在文档下发表内部或公开评论",
		{
			documentId: z.number().int().positive(),
			channel: z.enum(["internal", "public"]).default("internal"),
			body: z.string().trim().min(1).max(5000),
			parentId: z.number().int().positive().optional(),
		},
		async ({ documentId, channel, body, parentId }) => {
			try {
				assertScope(grant, "kb:comment");
				const docInfo = await getDocumentDetail(documentId);
				if (!docInfo) throw new KbNotFoundError("文档不存在");
				assertLibrary(grant, docInfo.libraryId);

				const commentId = await addCommentService(userId, documentId, {
					channel,
					body,
					parentId: parentId ?? null,
				});
				return jsonResponse({
					status: "comment_added",
					commentId,
				});
			} catch (err) {
				return handleFailure(err);
			}
		},
	);

	return server;
}

// =============================================================================
// 远程 Streamable HTTP / SSE MCP 路由中间件
// =============================================================================

// 从请求头解析 Bearer 令牌
async function extractGrant(req: Request): Promise<{ grant: KbAgentGrant; token: string } | null> {
	const auth = req.headers.authorization;
	if (!auth || !auth.startsWith("Bearer ")) return null;
	const token = auth.slice(7).trim();
	if (!token) return null;
	const grant = await getKbGrantByToken(token);
	if (!grant) return null;
	return { grant, token };
}

/**
 * GET /mcp/knowledge/sse
 * 建立 Server-Sent Events 流
 */
remoteMcpRouter.get("/sse", async (req: Request, res: Response) => {
	let sessionId: string | null = null;
	let transport: SSEServerTransport | null = null;
	let server: ReturnType<typeof createRemoteKnowledgeMcpServer> | null = null;
	try {
		const authResult = await extractGrant(req);
		if (!authResult) {
			res.status(401).json({
				error: "unauthorized",
				message: "远程 MCP 连接需要有效的 Bearer Access Token",
			});
			return;
		}

		const { grant, token } = authResult;
		// 建连前先裁剪：先清掉授权已过期的僵尸会话，再判断是否触及硬上限
		pruneActiveSessions();
		if (activeSessions.size >= MAX_ACTIVE_SESSIONS) {
			res.status(503).json({
				error: "mcp_session_limit",
				message: "远程 MCP 会话数已达上限，请稍后重试",
			});
			return;
		}
		// endpoint 必须与真实挂载点一致：SSEServerTransport 只会把 pathname 写进
		// endpoint 事件（它用 dummy base 解析后取 pathname），所以传相对路径 "/messages"
		// 客户端会 POST 到站点根；写死 "/mcp/knowledge/messages" 则在挂载点变更或
		// 反向代理改写前缀时失效。用 baseUrl 动态拼接两者兼顾。
		const messagesEndpoint = `${req.baseUrl.replace(/\/+$/u, "")}/messages`;
		transport = new SSEServerTransport(messagesEndpoint, res);
		server = createRemoteKnowledgeMcpServer(grant);

		sessionId = transport.sessionId;
		const session: RemoteMcpSession = {
			transport,
			server,
			grant,
			token,
			createdAt: Date.now(),
			response: res,
		};
		activeSessions.set(sessionId, session);

		const activeSessionId = sessionId;
		const drop = () => dropMcpSession(activeSessionId, session);
		req.on("close", drop);
		req.socket?.on("close", drop);

		await server.connect(transport);
	} catch (error) {
		// 连接建立失败必须清理会话并兜底响应，避免悬挂的 SSE 与未处理异常。
		// SSE 可能已经写出响应头，此时再写 JSON 会二次抛错；也绝不 rethrow，
		// 否则 Express 默认错误处理会直接销毁客户端连接。
		if (sessionId) activeSessions.delete(sessionId);
		await server?.close().catch(() => undefined);
		await transport?.close().catch(() => undefined);
		if (!res.headersSent) res.status(500).json({ error: "mcp_session_failed", message: "远程 MCP 会话建立失败" });
		else res.end();
		console.error("[knowledge-mcp] SSE session failed:", error);
	}
});

/**
 * POST /mcp/knowledge/messages
 * 接收客户端 JSON-RPC 消息请求
 */
remoteMcpRouter.post("/messages", async (req: Request, res: Response) => {
	try {
		const sessionId = String(req.query.sessionId ?? "").trim();
		if (!sessionId) {
			res.status(400).end("Missing sessionId query parameter");
			return;
		}

		const session = activeSessions.get(sessionId);
		if (!session) {
			res.status(404).end("Session not found or expired");
			return;
		}

		// sessionId 会出现在 SSE 的 endpoint 事件里，属于可被转发/记入日志的值。
		// 只有它，泄漏即可被他人复用该会话的全部工具能力（含写/发布/删除）；因此每次都要求
		// 请求自带的 Bearer 与会话建立时的令牌完全一致。
		const liveGrant = await extractGrant(req);
		if (!liveGrant || liveGrant.token !== session.token) {
			res.status(401).end("Bearer token does not match this MCP session");
			return;
		}

		// 实时复核令牌状态 (改密、吊销后立即阻断)
		const grantLive = await getKbGrantByToken(session.token);
		if (!grantLive) {
			activeSessions.delete(sessionId);
			// 只关 transport 会让 McpServer 实例与已注册 tool/notification 状态一直驻留；
			// 两者都要显式释放，且 close 失败不能影响 401 响应。
			await session.server.close().catch(() => undefined);
			await session.transport.close().catch(() => undefined);
			res.status(401).end("Token revoked or expired");
			return;
		}
		// [206] 会话存活期间授权范围若被收紧（scopes/库范围快照变化），旧会话必须失效重建
		if (
			!sameScopeSet(grantLive.scopes, session.grant.scopes) ||
			!sameScopeSet(grantLive.allowedLibraryIds, session.grant.allowedLibraryIds)
		) {
			activeSessions.delete(sessionId);
			await session.server.close().catch(() => undefined);
			await session.transport.close().catch(() => undefined);
			res.status(401).end("Grant scope changed, please reconnect");
			return;
		}

		await session.transport.handlePostMessage(req, res, req.body);
	} catch (error) {
		// transport 内部异常不能变成 unhandled rejection 打挂进程；响应头已发送时
		// 再抛给 Express 默认处理器会直接销毁连接，因此只记录并结束响应。
		if (!res.headersSent) res.status(500).end("Internal MCP transport error");
		console.error("[knowledge-mcp] transport error:", error);
	}
});
