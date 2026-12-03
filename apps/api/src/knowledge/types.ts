export type EntitlementStatus =
	| "locked" // 尚未激活且当前不达标，不能创建/编辑；仍可被邀请阅读/评论
	| "eligible" // 当前达标，可开通创建首个库
	| "active" // 已开通且当前达标
	| "grace" // 已开通后活跃下降，跌落起 14 天宽限，既有库可编辑，不可新建库或发布
	| "read_only" // 宽限到期仍不达标，本人名下库及本人全部写入暂停
	| "suspended"; // 账号禁用或知识库封禁

export type KbMemberRole = "manager" | "editor" | "commenter" | "viewer";
export type KbEffectiveRole = "owner" | "manager" | "editor" | "commenter" | "viewer";

export type KbAccessMode = "inherit" | "members_only" | "restricted";
export type KbVisibility = "private" | "unlisted" | "public";

export type KbScope =
	| "kb:read"
	| "kb:write"
	| "kb:comment"
	| "kb:attachments"
	| "kb:export"
	| "kb:publish"
	| "kb:share"
	| "kb:delete";

export type ActivityType =
	| "clipboard_save"
	| "image_upload"
	| "compiler_run"
	| "approved_comment"
	| "kb_manual_save";

export interface ActivityEventInput {
	userId: number;
	activityType: ActivityType;
	idempotencyKey: string;
	fingerprint: string;
}

export interface UserActivityDailyRecord {
	userId: number;
	activityDate: string; // YYYY-MM-DD
	ruleVersion: string;
	loginCount: number;
	clipboardScore: number;
	imageScore: number;
	compilerScore: number;
	commentScore: number;
	kbScore: number;
	totalServiceScore: number;
}

export interface KbEntitlement {
	userId: number;
	status: EntitlementStatus;
	score: number;
	loginDaysD: number;
	serviceScoreU: number;
	serviceDaysS: number;
	timeWindowsW: number;
	statDateCutoff: string; // YYYY-MM-DD
	ruleVersion: string;
	activatedAt: string | null;
	graceStartedAt: string | null;
	restrictionReason: string | null;
}

export interface KbEligibilityResponse {
	userId: number;
	status: EntitlementStatus;
	isQualified: boolean;
	isAgeQualified: boolean;
	isActivityQualified: boolean;
	registrationAgeDays: number;
	metrics: {
		score: number;
		loginDaysD: number;
		serviceScoreU: number;
		serviceDaysS: number;
		timeWindowsW: number;
	};
	thresholds: {
		minScore: number;
		minLoginDaysD: number;
		minServiceDaysS: number;
		minTimeWindowsW: number;
		minAgeDays: number;
	};
	missingConditions: string[];
	statDateCutoff: string;
	graceDaysRemaining: number | null;
	ruleVersion: string;
	adminGranted: boolean;
}

export interface KbGrantPayload {
	grantId: number;
	userId: number;
	scopes: KbScope[];
	/**
	 * 授权范围限定在哪些库。必须是非空数组：空数组不表示「全部库」。
	 * 设备授权入口用 `z.array(...).min(1)` 拒绝空列表；acl 与远程 MCP
	 * 都按白名单判定，不在列表中的库一律拒绝。
	 * 若将来要支持「全部库」占位，请显式改成可选字段，不要在仓库里塞空数组。
	 */
	allowedLibraryIds: number[];
}

export interface AccessEvaluationPrincipal {
	userId?: number;
	isSuspended?: boolean;
	grant?: KbGrantPayload;
	isShareLink?: boolean;
}

export interface AccessEvaluationContext {
	targetDocument?: {
		id: number;
		libraryId: number;
		accessMode: KbAccessMode;
		publishedRevisionId: number | null;
		deletedAt: string | null;
	};
	ancestors?: Array<{
		id: number;
		accessMode: KbAccessMode;
		deletedAt: string | null;
	}>;
	library: {
		id: number;
		ownerUserId: number;
		visibility: KbVisibility;
		deletedAt: string | null;
	};
	libraryMemberRole?: KbMemberRole | null;
	documentExplicitRoles?: Map<number, KbMemberRole>; // documentId -> explicit role
	actorEntitlement?: EntitlementStatus;
	ownerEntitlement?: EntitlementStatus;
}

export interface AccessEvaluationResult {
	canRead: boolean;
	canComment: boolean;
	canEdit: boolean;
	canPublish: boolean;
	canManage: boolean;
	canDelete: boolean;
	effectiveRole: KbEffectiveRole | null;
	denyReason?: string;
}

export type KbDocumentKind = "document" | "folder";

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

export interface TreeNode {
	id: number;
	libraryId: number;
	parentId: number | null;
	kind: KbDocumentKind;
	sortOrder: number;
	accessMode: KbAccessMode;
	title: string;
	version: number;
	currentRevisionId: number | null;
	publishedRevisionId: number | null;
	/** 已发布快照标题。公开目录用它替换工作版本标题，避免草稿标题外泄。 */
	publishedTitle?: string;
	deletedAt: string | null;
	children?: TreeNode[];
}

export interface DocumentDetail {
	id: number;
	libraryId: number;
	parentId: number | null;
	kind: KbDocumentKind;
	sortOrder: number;
	accessMode: KbAccessMode;
	version: number;
	currentRevisionId: number | null;
	publishedRevisionId: number | null;
	title: string;
	markdown: string;
	tags: string[];
	sourceUrl: string;
	contentHash: string;
	byteSize: number;
	actorUserId: number | null;
	deletedAt: string | null;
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

export interface SearchResultItem {
	documentId: number;
	libraryId: number;
	libraryTitle: string;
	title: string;
	excerpt: string;
	version: number;
	updatedAt: string;
}

export interface AttachmentSummary {
	id: number;
	libraryId: number;
	documentId: number;
	filename: string;
	mimeType: string;
	byteSize: number;
	status: "staged" | "bound" | "marked_delete";
	createdAt: string;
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
	role: Exclude<KbMemberRole, "manager">;
	createdAt: string;
}

export interface KbShareLinkItem {
	id: number;
	libraryId: number;
	targetDocumentId: number | null;
	/**
	 * 明文 token 只在「创建分享链接」的那一次响应里返回（service.ts:1253-1258），
	 * 之后 listDocumentShareLinks 等列表接口一律不回传，库里也只存哈希。
	 * 所以本字段是可选的：带 token 的对象只能来自创建分支，不可持久化/复用。
	 */
	token?: string;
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
	publishedRevisionId: number;
	version: number;
	authorName: string;
	authorAvatar: string;
	updatedAt: string;
	createdAt: string;
}


