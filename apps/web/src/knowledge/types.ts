export type EntitlementStatus =
	| "locked"
	| "eligible"
	| "active"
	| "grace"
	| "read_only"
	| "suspended";

export type KbVisibility = "private" | "unlisted" | "public";
export type KbDocumentKind = "document" | "folder";
export type KbAccessMode = "inherit" | "members_only" | "restricted";

/** 库级成员角色（后端 kb_members.role 的取值域） */
export type KbMemberRole = "manager" | "editor" | "commenter" | "viewer";
/** 当前用户对某个库的生效角色：库成员角色 + 库所有者 */
export type KbEffectiveRole = KbMemberRole | "owner";
/** 文档级显式授权角色：库 manager 不能下放到单篇文档，故排除 */
export type KbDocumentAccessRole = Exclude<KbMemberRole, "manager">;

export interface LibrarySummary {
	id: number;
	ownerUserId: number;
	title: string;
	description: string;
	coverUrl: string;
	visibility: KbVisibility;
	discoveryEnabled: boolean;
	publicCommentsEnabled: boolean;
	documentCount: number;
	role?: KbEffectiveRole;
	createdAt: string;
	updatedAt: string;
}

/** TreeNode 与 DocumentDetail 共有的节点元数据（不含标题与时间戳） */
interface KbNodeBase {
	id: number;
	libraryId: number;
	parentId: number | null;
	kind: KbDocumentKind;
	sortOrder: number;
	accessMode: KbAccessMode;
	version: number;
	currentRevisionId: number | null;
	publishedRevisionId: number | null;
	deletedAt: string | null;
}

export interface TreeNode extends KbNodeBase {
	title: string;
}

export interface DocumentDetail extends KbNodeBase {
	title: string;
	// 下面这几个编辑态字段后端对 folder 也会返回（repository 用 COALESCE(r.markdown,'') /
	// COALESCE(r.byte_size,0) 兜底），folder 上分别是空串 / 空数组 / 0，不是 undefined。
	markdown: string;
	tags: string[];
	sourceUrl: string;
	contentHash: string;
	byteSize: number;
	actorUserId: number | null;
	createdAt: string;
	updatedAt: string;
}

export interface RevisionSummary {
	id: number;
	documentId: number;
	version: number;
	title: string;
	tags: string[];
	sourceUrl: string;
	byteSize: number;
	actorUserId: number | null;
	createdAt: string;
}

export interface AttachmentSummary {
	id: number;
	libraryId: number;
	documentId: number;
	filename: string;
	mimeType: string;
	byteSize: number;
	status: "staged" | "bound" | "marked_delete";
	url?: string;
	createdAt: string;
}

export interface SearchResultItem {
	documentId: number;
	libraryId: number;
	libraryTitle: string;
	title: string;
	excerpt: string;
	version: number;
	updatedAt: string;
}

export interface KbEligibilityResponse {
	userId: number;
	status: EntitlementStatus;
	isQualified: boolean;
	isAgeQualified: boolean;
	isActivityQualified: boolean;
	registrationAgeDays: number;
	/**
	 * 统计窗口截止 statDateCutoff（UTC 昨天，不含今天）时的四项实测值。
	 * 后缀即后端 calculateActivityScore 的入参：D 登录天数、U 服务积分、S 服务天数、W 命中的 7 天时段数。
	 */
	metrics: {
		/** 综合分，后端已经 round 过 */
		score: number;
		/** D：窗口内有效登录天数（同一天多次登录只算 1 天） */
		loginDaysD: number;
		/** U：窗口内服务行为累计积分，计分时按 min(U/60, 1) 封顶 */
		serviceScoreU: number;
		/** S：窗口内至少完成 1 次有效服务行为的天数 */
		serviceDaysS: number;
		/** W：30 天窗口按 7 天切段后，有服务行为的段数（最多 4 段） */
		timeWindowsW: number;
	};
	/** 后端下发的达标阈值，与 metrics 同口径；前端文案一律插值这些值，不要另写数字 */
	thresholds: {
		/** 综合分达标线 */
		minScore: number;
		/** D 达标线 */
		minLoginDaysD: number;
		/** S 达标线 */
		minServiceDaysS: number;
		/** W 达标线 */
		minTimeWindowsW: number;
		/** 注册时长达标线（天） */
		minAgeDays: number;
	};
	missingConditions: string[];
	statDateCutoff: string;
	graceDaysRemaining: number | null;
	ruleVersion: string;
	/** 后端恒返回（apps/api/src/knowledge/service.ts 中 grantedOpen 必定赋值），非可选 */
	adminGranted: boolean;
}

export interface KbQuotaUsage {
	usedBytes: number;
	maxBytes: number;
	breakdown: {
		revisions: number;
		comments: number;
		attachments: number;
	};
}

export interface TrashedDocumentItem {
	id: number;
	libraryId: number;
	parentId: number | null;
	kind: KbDocumentKind;
	title: string;
	version: number;
	deletedAt: string;
}

export interface KbMemberItem {
	id: number;
	libraryId: number;
	userId: number;
	username: string;
	nickname: string;
	avatar: string;
	role: KbMemberRole;
	createdAt: string;
}

export interface KbDocumentAccessItem {
	id: number;
	documentId: number;
	userId: number;
	username: string;
	nickname: string;
	avatar: string;
	role: KbDocumentAccessRole;
	createdAt: string;
}

export interface KbShareLinkItem {
	id: number;
	libraryId: number;
	targetDocumentId: number | null;
	// 列表接口（repository.listDocumentShareLinks）只回 id/过期/撤销/创建时间，不含 token 与 url；
	// 分享凭据只在 POST /documents/:id/share 的创建响应里下发一次，见 kbApi.createShareLink。
	expiresAt: string | null;
	revokedAt: string | null;
	includeDescendants: boolean;
	createdAt: string;
}

export interface KbCommentItem {
	id: number;
	libraryId: number;
	documentId: number;
	revisionId: number;
	parentId: number | null;
	authorUserId: number;
	authorName: string;
	authorAvatar: string;
	body: string;
	byteSize: number;
	channel: "internal" | "public";
	moderationStatus: "pending" | "approved" | "spam";
	resolvedAt: string | null;
	version: number;
	createdAt: string;
	updatedAt: string;
}

export interface PublicDocumentSnapshot {
	id: number;
	libraryId: number;
	libraryTitle: string;
	title: string;
	markdown: string;
	tags: string[];
	// 必填非空：公开快照由 repository.getPublicDocumentSnapshot 用
	// INNER JOIN kb_revisions ON r.id = d.published_revision_id 取出，未发布文档根本查不到。
	publishedRevisionId: number;
	version: number;
	authorName: string;
	authorAvatar: string;
	updatedAt: string;
	createdAt: string;
}



/** 知识库 MCP 智能体连接（GET /api/knowledge/agent/connections 的 connections 项） */
export interface KbAgentConnectionItem {
	id: number;
	clientName: string;
	scopes: string[];
	allowedLibraryIds: number[];
	expiresAt: string;
	lastUsedAt: string | null;
	createdAt: string;
}

export type KbOpenApplicationStatus = "pending" | "approved" | "rejected";

export interface KbOpenApplication {
	id: number;
	userId: number;
	account: string;
	nickname: string;
	reason: string;
	status: KbOpenApplicationStatus;
	adminId: number | null;
	adminNote: string | null;
	createdAt: string;
	reviewedAt: string | null;
}
