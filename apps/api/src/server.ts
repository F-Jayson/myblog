import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { lookup } from "node:dns/promises";
import { createReadStream } from "node:fs";
import { mkdir, open, readFile, stat, unlink, writeFile } from "node:fs/promises";
import { isIP } from "node:net";
import { dirname, extname, resolve, sep } from "node:path";
import type { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import cors from "cors";
import express, { type NextFunction, type Request, type RequestHandler, type Response } from "express";
import multer from "multer";
import { z } from "zod";
import {
	AccessPasswordError,
	accessGrantsFromRequest,
	allowAccessAttempt,
	checkAccessCooldown,
	driveAccessCookie,
	drivePasswordPage,
	formatCooldownTime,
	issueAccessGrant,
	parseAccessPassword,
	parseAccessPasswordHint,
	readAccessGrant,
	readSubmittedAccessPassword,
	verifyAccessPassword,
	verifyAndApplyAccessPassword,
} from "./accessPassword.js";
import { ADMIN_DRIVE_CHUNK_BYTES, ADMIN_DRIVE_MAX_BYTES, adminDriveFilePath, contentDispositionAttachment, countsAsDriveDownload, driveDownloadUrl, isDriveToken, normalizeDriveFileName, parseSingleByteRange, safeDriveMimeType } from "./adminDrive.js";
import { canManageAdminAccounts } from "./adminRoles.js";
import { mountAgentRoutes } from "./agentRoutes.js";
import {
	DriveError,
	createDriveFolder,
	deleteDriveNode,
	driveBreadcrumbs,
	driveEtagHeader,
	getDriveNode,
	getDriveQuota,
	joinDrivePath,
	listDriveChildren,
	moveDriveNode,
	normalizeDrivePath,
	normalizeDriveSegment,
	openDriveFile,
	renameDriveNode,
	saveDriveStream,
	toDriveItem,
	userDriveOwner,
	adminDriveOwner,
	copyDriveNode,
	type DriveOwner,
} from "./driveStore.js";
import { createWebDavRouter, DRIVE_DAV_MOUNT } from "./webdav.js";
import { config } from "./config.js";
import {
	getScheduleGithubSyncStatus,
	syncScheduleReleaseFromGithub,
	verifySyncToken,
} from "./scheduleReleaseSync.js";
import { deletePublicFile, deleteUserSpaceFile, getR2ObjectStream, isR2Configured, savePublicFile, saveUserSpaceFile } from "./storage.js";
import { pool } from "./db.js";
import { getDatabaseStatus, pingDatabase } from "./db.js";
import { getProcessSnapshot, getRequestMetrics, recordRequest } from "./telemetry.js";
import { CompilerError, executeCompiler, formatCompilerCode, listCompilerLanguages } from "./compiler.js";
import { PUML_MAX_SOURCE_BYTES, PumlError, getPumlStatus, renderPuml, shutdownPuml } from "./puml.js";
import { createLlmFingerprintTool } from "./llmFingerprint.js";
import {
	GithubAccelError,
	buildCloneInfo,
	buildDownloadRedirect,
	buildDownloadTicket,
	configRatesField,
	fetchAcceleratorReleases,
	getAcceleratorStatus,
	getAcceleratorRoutes,
	parseGithubInput,
	probeDownloadTarget,
	requireAcceleratorBaseUrl,
	requireAcceleratorRoute,
	requireGithubAccelRate,
	verifyTicket,
} from "./githubAccel.js";
import {
	knowledgeRoutes,
	kbAgentRoutes,
	setKbAdminGrant,
	UserDeletionBlockedError,
	recordUserDailyLogin,
	recordWhitelistActivity,
	getTodayUtcDate,
	listOpenApplications,
	reviewOpenApplication,
	oauthMetadataHandler,
	oauthResourceMetadataHandler,
	remoteOAuthRoutes,
	remoteMcpRouter,
} from "./knowledge/index.js";
import { gameRouter } from "./games.js";
import { locateIp, warmIpLocation } from "./ipLocation.js";
import { publicRequestOrigin, resolveClientIp } from "./clientIp.js";
import { ImageRejectedError, promoteStoredImage, sniffImageMime } from "./imageSignature.js";
import { emailCaptcha } from "./captcha.js";
import { loginGate } from "./loginThrottle.js";
import { blogOidcConfig, createCommentOidcRouter } from "./commentOidc.js";
import { registrationAvatarUrl, signRegistrationAvatar } from "./registrationAvatar.js";
import { registrationNeedsCaptcha, USER_PASSWORD_MIN_LENGTH } from "./registrationPolicy.js";
import { KbError } from "./knowledge/errors.js";
import {
	archivePosts,
	authenticateAdmin,
	authenticateCommentUser,
	verifyCommentUserCredentials,
	clearAuditLogs,
	createAdminUser,
	createAnnouncementHistory,
	createChangelog,
	createComment,
	createSharedCommentSticker,
	deleteSharedCommentSticker,
	createUserSticker,
	createUserStorageItem,
	listUserStorageItems,
	getUserStorageItem,
	updateUserStorageSettings,
	deleteUserStorageItem,
	getUserSpace,
	setUserInitialStorageLocation,
	executeUserStorageMigration,
	adminSetUserStorageLocation,
	getActiveStorageMigration,
	createUserClipboard,
	listUserClipboards,
	getUserClipboard,
	updateUserClipboard,
	deleteUserClipboard,
	normalizeClipboardContentType,
	normalizeClipboardLanguage,
	findPublicUserResource,
	incrementPublicResourceView,
	getPostClientViewCount,
	recordPostClientView,
	listAdminUserSpace,
	listAdminUserResources,
	deleteUserSticker,
	getCommentUserById,
	verifyCommentUserPassword,
	createCategory,
	createDynamic,
	createFeedback,
	createPost,
	createTag,
	deleteCategory,
	deleteComment,
	deleteCommentUser,
	deleteDynamic,
	deletePost,
	deleteTag,
	deleteAnnouncementHistory,
	deleteAdminUser,
	createAdminDriveFile,
	listAdminDriveFiles,
	getAdminDriveFileByToken,
	incrementAdminDriveDownload,
	deleteAdminDriveFile,
	updateAdminDriveAccessPassword,
	listAdminDriveStorageNames,
	createAdminDriveUpload,
	getAdminDriveUpload,
	advanceAdminDriveUpload,
	discardAdminDriveUpload,
	removeAdminDriveUploadRow,
	listAdminDriveUploadStorageNames,
	listExpiredAdminDriveUploads,
	deleteAdminDriveUploadById,
	getCurrentAnnouncement,
	getChangelog,
	getFeedback,
	getAdminPost,
	getAdminSession,
	getCommentSession,
	getCommentSettings,
	getComments,
	getCommentUserId,
	getAuthorProfile,
	getAuthorProfileActivity,
	getManagedPage,
	getSiteSetting,
	deleteSiteSetting,
	listAdminComments,
	listAdminCommentUsers,
	listAdminFeedback,
	listCommentStickers,
	listAuditLogs,
	listAdminUsers,
	listAdminPosts,
	listAllCategories,
	listAllDynamics,
	listAllTags,
	listAnnouncementHistory,
	listChangelogs,
	listManagedPages,
	getPostBySlug,
	listCategories,
	listPosts,
	listTags,
	saveSiteSetting,
	saveSiteConfiguration,
	saveAnnouncement,
	saveManagedPage,
	siteSummary,
	updateCategory,
	updateChangelog,
	updateCommentStatus,
	updateDynamic,
	updateFeedbackStatus,
	updatePost,
	updateTag,
	updateAnnouncementHistory,
	updateAnnouncementHistoryDisplay,
	updateAdminUser,
	updateCommentUser,
	deleteChangelog,
	deleteFeedback,
	publishAnnouncementHistory,
	resetAdminPassword,
	resetCommentUserPassword,
	revokeAdminSession,
	revokeCommentSession,
	registerCommentUser,
	requestCommentEmailCode,
	requestPasswordResetCode,
	resetPasswordWithEmailCode,
	verifyCommentEmailCode,
	writeAuditLog,
} from "./repository.js";

type ApplicationMetadata = { name: string; version: string };

async function readApplicationMetadata(): Promise<ApplicationMetadata> {
	try {
		const packagePath = fileURLToPath(new URL("../../../package.json", import.meta.url));
		const value: unknown = JSON.parse(await readFile(packagePath, "utf8"));
		if (value && typeof value === "object" && !Array.isArray(value)) {
			const metadata = value as Record<string, unknown>;
			const name = typeof metadata.name === "string" ? metadata.name.trim() : "";
			const version = typeof metadata.version === "string" ? metadata.version.trim() : "";
			if (name && version) return { name: "Jayson's Blog", version };
		}
	} catch {
		// The site remains available when a deployment intentionally omits package.json.
	}
	return { name: "Jayson's Blog", version: "unknown" };
}

const applicationMetadata = await readApplicationMetadata();

const app = express();
const uploadsDirectory = fileURLToPath(new URL("../../../uploads/", import.meta.url));
await mkdir(uploadsDirectory, { recursive: true });
const adminDriveRoot = fileURLToPath(new URL("../../../uploads/admin-drive/", import.meta.url));
await mkdir(adminDriveRoot, { recursive: true });

async function removeStoredDriveFile(storageName: string) {
	const full = adminDriveFilePath(adminDriveRoot, storageName);
	if (!full) return;
	await unlink(full).catch(() => undefined);
}

const publicImageUpload = (maxFileSize: number) => multer({
	storage: multer.diskStorage({
		destination: uploadsDirectory,
		filename: (_req, file, callback) => callback(null, `${Date.now()}-${randomUUID()}${extname(file.originalname).toLowerCase() || ".bin"}`),
	}),
	limits: { files: 1, fileSize: maxFileSize },
	fileFilter: (_req, file, callback) => callback(null, /^image\/(?:jpeg|png|gif|webp|avif)$/iu.test(file.mimetype)),
});
const avatarUpload = publicImageUpload(3 * 1024 * 1024);
const agentImageUpload = publicImageUpload(8 * 1024 * 1024);
const commentImageUpload = publicImageUpload(5 * 1024 * 1024);
const stickerUpload = publicImageUpload(5 * 1024 * 1024);
const userStorageUploadRoot = fileURLToPath(new URL("../../../uploads/user-space/", import.meta.url));
const USER_SPACE_QUOTA_BYTES = 30 * 1024 * 1024;
const USER_STORAGE_KINDS = ["image", "image_host", "avatar", "comment_image", "sticker", "other"] as const;
type UserStorageKind = typeof USER_STORAGE_KINDS[number];
await mkdir(userStorageUploadRoot, { recursive: true });

const userStorageUpload = multer({
	storage: multer.diskStorage({
		destination: userStorageUploadRoot,
		filename: (_req, file, callback) => callback(null, `${Date.now()}-${randomUUID()}${extname(file.originalname).toLowerCase() || ".bin"}`),
	}),
	limits: { files: 1, fileSize: USER_SPACE_QUOTA_BYTES },
	fileFilter: (_req, file, callback) => callback(null, /^image\/(?:jpeg|png|gif|webp|avif)$/iu.test(file.mimetype)),
});

app.disable("x-powered-by");
const corsMiddleware = cors({ origin: config.clientOrigin.split(","), credentials: false });
const blogSitePath = "/api/site";
const blogSiteCors = blogOidcConfig && cors({
	origin: [...config.clientOrigin.split(","), blogOidcConfig.issuerUrl.origin],
	methods: ["GET", "HEAD"],
});
const registrationAvatarPath = "/api/auth/oidc/avatars";
const registrationAvatarCors = blogOidcConfig && cors({ origin: blogOidcConfig.issuerUrl.origin, methods: ["GET", "POST"] });
app.use((req, res, next) => {
	// WebDAV clients depend on the DAV-specific OPTIONS response; the generic
	// CORS preflight handler would otherwise answer OPTIONS /dav before the
	// DAV router sees it.
	if (req.path === DRIVE_DAV_MOUNT || req.path.startsWith(`${DRIVE_DAV_MOUNT}/`)) { next(); return; }
	if (registrationAvatarCors && req.path === registrationAvatarPath) { registrationAvatarCors(req, res, next); return; }
	if (blogSiteCors && req.path === blogSitePath) { blogSiteCors(req, res, next); return; }
	corsMiddleware(req, res, next);
});
const jsonBodyParser = express.json({ limit: "32mb" });
app.use((req, res, next) => {
	// WebDAV request bodies are XML/propfind payloads or raw file bytes; the
	// JSON parser would either reject or consume them before the DAV router.
	if (req.path === DRIVE_DAV_MOUNT || req.path.startsWith(`${DRIVE_DAV_MOUNT}/`)) { next(); return; }
	// Drive uploads stream raw bytes straight into the storage layer.
	if (req.path === "/api/user/drive/upload" || req.path === "/api/admin/webdav/upload") { next(); return; }
	jsonBodyParser(req, res, next);
});
app.use("/api/uploads/user-space", (_req, res) => { res.status(404).end(); });
app.use("/api/uploads/admin-drive", (_req, res) => { res.status(404).end(); });
app.use("/api/uploads", express.static(uploadsDirectory, {
	fallthrough: true,
	index: false,
	maxAge: "1d",
	setHeaders(response) {
		response.setHeader("X-Content-Type-Options", "nosniff");
		response.setHeader("Content-Security-Policy", "default-src 'none'; sandbox");
	},
}));
function auditExcludedRequest(method: string, path: string) {
	if (path === "/api/health" || path === "/api/wallpaper" || path.startsWith("/api/uploads/")) return true;
	// Compiler source and stdin are user code; never persist them in the audit
	// payload, while the request metrics middleware still records duration/status.
	if (path.startsWith("/api/compiler/") || path.startsWith("/api/user/compiler/")) return true;
	// PlantUML diagrams are user content too and can be large; keep them out of
	// the audit trail while metrics still record duration and status.
	if (path.startsWith("/api/tools/puml/")) return true;
	// LLM fingerprint requests contain API keys and raw model replies. They must
	// never reach audit storage; metrics still record only duration and status.
	if (path.startsWith("/api/tools/llm-fingerprint/")) return true;
	// Agent bodies contain article markdown and one-time device secrets.
	if (path.startsWith("/api/agent/")) return true;
	// Knowledge base bodies contain private notes, search terms, and tokens.
	if (
		path.startsWith("/api/knowledge/") ||
		path.startsWith("/api/kb-agent/") ||
		path.startsWith("/api/auth/oidc/") ||
		path.startsWith("/oauth/") ||
		path.startsWith("/mcp/") ||
		path.startsWith("/.well-known/")
	) {
		return true;
	}
	// Reading the audit stream must not add another row on every refresh. Keep
	// mutating audit actions (such as clear) observable through the same hook.
	if ((method === "GET" || method === "HEAD") && (path === "/api/admin/audit-logs" || path === "/api/admin/audit")) return true;
	if (path === DRIVE_DAV_MOUNT || path.startsWith(`${DRIVE_DAV_MOUNT}/`)) return true;
	if ((method === "GET" || method === "HEAD") && path.startsWith("/api/files/")) return true;
	if ((method === "GET" || method === "HEAD") && path.startsWith("/api/games")) return true;
	return false;
}
function requestClientIp(req: Request) {
	return resolveClientIp(req);
}

function beginScopedAttempt(req: Request, res: Response, scope: string, account: string) {
	const ip = resolveClientIp(req) || "unknown";
	const normalized = account.trim().toLowerCase() || "unknown";
	const decision = loginGate.check(scope, ip, normalized);
	if (!decision.allowed) {
		res.setHeader("Retry-After", String(decision.retryAfterSeconds));
		res.status(429).json({ error: "尝试次数过多，请稍后再试" });
		return null;
	}
	return { ip, account: normalized };
}

function beginPasswordAttempt(req: Request, res: Response, account: string) {
	return beginScopedAttempt(req, res, "password", account);
}

function acceptEmailCaptcha(req: Request, res: Response) {
	const body = req.body && typeof req.body === "object" ? req.body as Record<string, unknown> : {};
	const captchaId = typeof body.captchaId === "string" ? body.captchaId : "";
	const captchaCode = typeof body.captchaCode === "string" ? body.captchaCode : "";
	const decision = emailCaptcha.verify(resolveClientIp(req) || "unknown", captchaId, captchaCode);
	if (decision.ok) return true;
	if (decision.retryAfterSeconds) res.setHeader("Retry-After", String(decision.retryAfterSeconds));
	res.status(decision.status).json({ error: decision.error, retryAfterSeconds: decision.retryAfterSeconds, remainingAttempts: decision.remainingAttempts });
	return false;
}
function requestAuditPayload(req: Request) {
	return req.method === "GET" || req.method === "HEAD" ? req.query : req.body;
}
app.use((req, res, next) => {
	// Do not let observability probes count themselves as application traffic.
	if (["/api/health", "/api/admin/monitoring", "/api/admin/db-status", "/api/admin/dashboard"].includes(req.path)) return next();
	const started = performance.now();
	res.on("finish", () => {
		const durationMs = Math.round(performance.now() - started);
		// originalUrl keeps the full path (including /dav) even while a mounted
		// router has temporarily stripped it from req.url.
		const auditPath = (req.originalUrl || req.url).split("?")[0] || req.path;
		const metricPath = auditPath.startsWith("/api/files/") ? "/api/files/:token" : auditPath;
		recordRequest({ method: req.method, path: metricPath, status: res.statusCode, durationMs });
		if (auditExcludedRequest(req.method, auditPath)) return;
		const admin = (req as RequestWithAdmin).adminUser;
		void writeAuditLog({
			ip: requestClientIp(req),
			method: req.method,
			path: auditPath,
			action: req.method + " " + auditPath,
			statusCode: res.statusCode,
			actorRole: admin?.role,
			actorId: admin?.id,
			actorAccount: admin?.username || admin?.displayName,
			clientName: req.header("sec-ch-ua") || req.header("user-agent"),
			clientUa: req.header("user-agent"),
			requestPayload: requestAuditPayload(req),
			durationMs,
		}).catch((error) => {
			console.warn("[audit-log] request hook failed:", error instanceof Error ? error.message : error);
		});
	});
	next();
});

app.use(
	DRIVE_DAV_MOUNT,
	createWebDavRouter({
		isUserWebDavEnabled: async () => (await getFeatureSettings()).webdavEnabled,
	}),
);

function parsePositiveInteger(value: unknown, fallback: number, max: number) {
	const parsed = Number(value);
	if (!Number.isInteger(parsed) || parsed < 1) return fallback;
	return Math.min(parsed, max);
}
function queryText(value: unknown) {
	return typeof value === "string" ? value : undefined;
}

type RequestWithAdmin = Request & { adminUser?: import("./repository.js").AdminPrincipal };
type RequestWithCommentUser = Request & { commentUser?: import("./repository.js").CommentPrincipal };

const FEATURE_KEYS = [
	"commentsEnabled",
	"registrationEnabled",
	"loginEnabled",
	"imageHostingEnabled",
	"clipboardEnabled",
	"userCenterEnabled",
	"publicResourcesEnabled",
	"compilerEnabled",
	"gamesEnabled",
	"webdavEnabled",
	"githubAccelEnabled",
] as const;
type FeatureKey = typeof FEATURE_KEYS[number];
type FeatureSettings = Record<FeatureKey, boolean>;
const DEFAULT_FEATURE_SETTINGS: FeatureSettings = {
	commentsEnabled: true,
	registrationEnabled: true,
	loginEnabled: true,
	imageHostingEnabled: true,
	clipboardEnabled: true,
	userCenterEnabled: true,
	publicResourcesEnabled: true,
	compilerEnabled: true,
	gamesEnabled: true,
	webdavEnabled: true,
	githubAccelEnabled: true,
};

function normalizeFeatureSettings(value: unknown): FeatureSettings {
	const source = value && typeof value === "object" ? value as Record<string, unknown> : {};
	return FEATURE_KEYS.reduce((result, key) => {
		result[key] = source[key] !== false;
		return result;
	}, { ...DEFAULT_FEATURE_SETTINGS });
}

async function getFeatureSettings() {
	return normalizeFeatureSettings(await getSiteSetting("features"));
}

function requireFeature(key: FeatureKey, message: string) {
	return async (_req: Request, res: Response, next: NextFunction) => {
		try {
			const settings = await getFeatureSettings();
			if (!settings[key]) { res.status(403).json({ error: message }); return; }
			next();
		} catch (error) {
			next(error);
		}
	};
}

async function requireAdmin(req: RequestWithAdmin, res: Response, next: NextFunction) {
	const token = req.header("authorization")?.replace(/^Bearer\s+/iu, "").trim() ?? "";
	if (config.adminToken && token === config.adminToken) {
		req.adminUser = { id: null, username: config.adminName, displayName: config.adminName, role: "legacy", isActive: true };
		next();
		return;
	}
	try {
		const user = await getAdminSession(token);
		if (!user) { res.status(401).json({ error: "登录状态已失效，请重新登录" }); return; }
		req.adminUser = user;
		next();
	} catch (error) {
		next(error);
	}
}

async function requireSuperAdmin(req: RequestWithAdmin, res: Response, next: NextFunction) {
	await requireAdmin(req, res, (error) => {
		if (error) { next(error); return; }
		if (!canManageAdminAccounts(req.adminUser?.role)) {
			res.status(403).json({ error: "需要超级管理员权限" });
			return;
		}
		next();
	});
}

async function loadCommentUser(req: RequestWithCommentUser, _res: Response, next: NextFunction) {
	const token = req.header("authorization")?.replace(/^Bearer\s+/iu, "").trim() ?? "";
	if (!token) { next(); return; }
	try { req.commentUser = await getCommentSession(token) ?? undefined; next(); } catch (error) { next(error); }
}

async function requireCommentUser(req: RequestWithCommentUser, res: Response, next: NextFunction) {
	await loadCommentUser(req, res, (error?: unknown) => {
		if (error) { next(error); return; }
		if (!req.commentUser) { res.status(401).json({ error: "请先登录后再进行此操作" }); return; }
		next();
	});
}

function parseBooleanInput(value: unknown, fallback = false) {
	if (value === undefined || value === null || value === "") return fallback;
	if (typeof value === "boolean") return value;
	return /^(?:1|true|yes|on)$/iu.test(String(value));
}

function parseUserStorageKind(value: unknown, fallback: UserStorageKind = "image_host"): UserStorageKind {
	const kind = String(value ?? fallback) as UserStorageKind;
	return USER_STORAGE_KINDS.includes(kind) ? kind : fallback;
}

function safeUserStoragePath(storageKey: string) {
	const root = resolve(userStorageUploadRoot);
	const candidate = resolve(root, storageKey);
	if (!storageKey || (candidate !== root && !candidate.startsWith(root + sep))) return null;
	return candidate;
}

async function removeUserStorageFile(storageKey: string | undefined) {
	if (!storageKey) return;
	const filePath = safeUserStoragePath(storageKey);
	if (filePath) await unlink(filePath).catch(() => undefined);
	await deleteUserSpaceFile(storageKey).catch(() => undefined);
}

/**
 * 图床成功上传真实文件后按内容指纹计 1 分，同内容同 UTC 日只记一次。
 * 计分失败绝不能影响上传结果，因此这里吞掉所有异常。
 */
async function hashFileContent(filePath: string): Promise<string> {
	try {
		return createHash("sha256").update(await readFile(filePath)).digest("hex");
	} catch {
		return "";
	}
}

async function recordFileUploadActivity(userId: number, fingerprint: string): Promise<void> {
	if (!fingerprint) return;
	try {
		await recordWhitelistActivity({
			userId,
			activityType: "image_upload",
			idempotencyKey: `image_upload_${fingerprint}_${getTodayUtcDate()}`,
			fingerprint,
		});
	} catch {
		// 忽略计分失败
	}
}

function userImageUploadRoute(kind: UserStorageKind, defaultPublic: boolean) {
	return (req: RequestWithCommentUser, res: Response, next: NextFunction) => {
		userStorageUpload.single("file")(req, res, async (uploadError) => {
			if (uploadError) { next(uploadError); return; }
			if (!req.file || !req.commentUser) { res.status(400).json({ error: "请选择图片文件" }); return; }
			const isPublic = parseBooleanInput(req.body?.isPublic, defaultPublic);
			const name = typeof req.body?.name === "string" && req.body.name.trim() ? req.body.name.trim().slice(0, 255) : req.file.originalname.slice(0, 255);
			try {
				const accessPassword = parseAccessPassword(req.body?.accessPassword);
				const accessPasswordHint = parseAccessPasswordHint(req.body?.accessPasswordHint);
				const limitViews = parseBooleanInput(req.body?.limitViews, false);
				const rawMaxViews = req.body?.maxViews !== undefined ? Number(req.body.maxViews) : null;
				const maxViews = limitViews && rawMaxViews && Number.isFinite(rawMaxViews) ? Math.max(1, Math.floor(rawMaxViews)) : null;
				const image = await promoteStoredImage(req.file.path, req.file.filename);
				req.file.filename = image.filename;
				req.file.path = image.path;
				req.file.mimetype = image.mimeType;
				// 内容指纹必须在落盘/上传前计算：Cloudflare 存储会删除本地临时文件
				const fingerprint = await hashFileContent(req.file.path);
				const targetStorage = req.commentUser.storageLocation === "cloudflare" ? "cloudflare" : "server";
				const saved = await saveUserSpaceFile({
					filename: req.file.filename,
					localPath: req.file.path,
					mimeType: req.file.mimetype,
					targetStorage,
				});
				const item = await createUserStorageItem({ userId: req.commentUser.id, kind, name, url: saved.url || "", storageKey: req.file.filename, mimeType: req.file.mimetype, byteSize: req.file.size, isPublic, accessPassword: accessPassword ?? null, accessPasswordHint: accessPasswordHint ?? null, limitViews, maxViews });
				if (!item) throw new Error("图片记录创建失败");
				void recordFileUploadActivity(req.commentUser.id, fingerprint);
				res.status(201).json(item);
			} catch (error) {
				await removeUserStorageFile(req.file.filename);
				next(error);
			}
		});
	};
}

function uploadResponse(file: Express.Multer.File, customUrl?: string) {
	const url = customUrl ?? `/api/uploads/${encodeURIComponent(file.filename)}`;
	return { url, path: url, src: url, name: file.originalname, size: file.size, mimeType: file.mimetype };
}

function requestClientDevice(userAgent: string) {
	if (/tablet|ipad|playbook|silk/i.test(userAgent) || (/android/i.test(userAgent) && !/mobile/i.test(userAgent))) return "平板";
	if (/mobile|iphone|ipod|android/i.test(userAgent)) return "手机";
	return "电脑";
}

function requestClientBrowser(userAgent: string) {
	if (/edg\//i.test(userAgent)) return "Edge";
	if (/chrome\//i.test(userAgent)) return "Chrome";
	if (/firefox\//i.test(userAgent)) return "Firefox";
	if (/safari\//i.test(userAgent) && !/chrome\//i.test(userAgent)) return "Safari";
	if (/opera|opr\//i.test(userAgent)) return "Opera";
	return "未知浏览器";
}

function requestClientOs(userAgent: string) {
	if (/windows/i.test(userAgent)) return "Windows";
	if (/android/i.test(userAgent)) return "Android";
	if (/iphone|ipad|ios/i.test(userAgent)) return "iOS";
	if (/mac os|macintosh/i.test(userAgent)) return "macOS";
	if (/linux/i.test(userAgent)) return "Linux";
	return "未知系统";
}

app.post("/api/admin/login", async (req, res, next) => {
	try {
		const username = typeof req.body?.username === "string" ? req.body.username.trim() : "";
		const password = typeof req.body?.password === "string" ? req.body.password : "";
		const legacyToken = typeof req.body?.token === "string" ? req.body.token.trim() : "";
		const attempt = beginPasswordAttempt(req, res, username || "legacy");
		if (!attempt) return;
		const legacyTokenBytes = Buffer.from(legacyToken);
		const adminTokenBytes = Buffer.from(config.adminToken);
		const legacyMatches = Boolean(legacyToken && config.adminToken && legacyTokenBytes.length === adminTokenBytes.length && timingSafeEqual(legacyTokenBytes, adminTokenBytes));
		if (legacyMatches) {
			loginGate.succeed("password", attempt.ip, attempt.account);
			(req as RequestWithAdmin).adminUser = { id: null, username: config.adminName, displayName: config.adminName, role: "legacy", isActive: true };
			res.json({ token: legacyToken, username: config.adminName, user: { id: null, username: config.adminName, displayName: config.adminName, role: "legacy" }, expiresIn: "session" });
			return;
		}
		if (legacyToken && config.adminToken) loginGate.fail("password", attempt.ip, attempt.account);
		if (!username || !password) {
			res.status(legacyToken ? 401 : 400).json({ error: legacyToken ? "账号或密码错误" : "请输入管理员账号和密码" });
			return;
		}
		const result = await authenticateAdmin(username, password);
		if (!result) { loginGate.fail("password", attempt.ip, attempt.account); res.status(401).json({ error: "账号或密码错误" }); return; }
		loginGate.succeed("password", attempt.ip, attempt.account);
		(req as RequestWithAdmin).adminUser = result.user;
		res.json({ ...result, username: result.user.username });
	} catch (error) {
		next(error);
	}
});

app.post("/api/admin/logout", requireAdmin, async (req, res, next) => {
	try {
		const token = req.header("authorization")?.replace(/^Bearer\s+/iu, "").trim() ?? "";
		if (token && token !== config.adminToken) await revokeAdminSession(token);
		res.status(204).end();
	} catch (error) { next(error); }
});

app.get("/api/admin/me", requireAdmin, (req: RequestWithAdmin, res) => {
	res.json({ user: req.adminUser ?? null });
});

app.use("/api/games", requireFeature("gamesEnabled", "小游戏当前已关闭"), loadCommentUser, gameRouter);
app.use("/api/knowledge", loadCommentUser, knowledgeRoutes);
app.use("/api/kb-agent", loadCommentUser, kbAgentRoutes);

// RFC 8414 & OAuth 2.1 远程端点
app.get("/.well-known/oauth-authorization-server", oauthMetadataHandler);
app.get("/.well-known/oauth-protected-resource", oauthResourceMetadataHandler);
app.use("/oauth", loadCommentUser, remoteOAuthRoutes);

// Streamable HTTP / SSE 远程知识库 MCP 服务
app.use("/mcp/knowledge", remoteMcpRouter);

if (blogOidcConfig) app.use("/api/auth/oidc", createCommentOidcRouter(blogOidcConfig, getFeatureSettings));

app.get("/api/features", async (_req, res, next) => {
	try {
		res.json({ ...await getFeatureSettings(), oidcLoginEnabled: Boolean(blogOidcConfig) });
	} catch (error) {
		next(error);
	}
});

const commentRegistrationInput = z.object({
	username: z.string().trim().min(3).max(64).regex(/^[a-zA-Z0-9_.-]+$/u).optional(),
	account: z.string().trim().min(3).max(64).regex(/^[a-zA-Z0-9_.-]+$/u).optional(),
	nickname: z.string().trim().min(1).max(120),
	password: z.string().min(USER_PASSWORD_MIN_LENGTH).max(200),
	email: z.string().trim().email().max(190).optional().nullable(),
	emailCode: z.string().trim().regex(/^\d{6}$/u).optional(),
	avatar: z.string().trim().max(512).regex(/^(?:https?:\/\/|\/)/iu, "头像地址必须是 http(s) 或站内路径").optional().nullable(),
	avatarSource: z.enum(["preset", "upload", "url"]).optional(),
});
const commentLoginInput = z.object({ username: z.string().trim().min(1).max(190).optional(), account: z.string().trim().min(1).max(190).optional(), email: z.string().trim().email().max(190).optional(), password: z.string().min(1).max(200) });

app.get("/api/comment-settings", async (_req, res, next) => {
	try { res.json(await getCommentSettings()); } catch (error) { next(error); }
});

app.get(["/api/auth/captcha", "/api/user/auth/captcha"], (req, res) => {
	const issued = emailCaptcha.issue(resolveClientIp(req) || "unknown");
	res.setHeader("cache-control", "no-store");
	if (!issued.ok) {
		res.setHeader("Retry-After", String(issued.retryAfterSeconds));
		res.status(429).json({ error: issued.error, retryAfterSeconds: issued.retryAfterSeconds });
		return;
	}
	res.json({ id: issued.id, image: issued.image, expiresInSeconds: issued.expiresInSeconds });
});

const sendRegistrationEmailCode: RequestHandler = async (req, res, next) => {
	try {
		if (blogOidcConfig) { res.status(409).json({ error: "请前往统一账号中心注册" }); return; }
		const features = await getFeatureSettings();
		if (!features.registrationEnabled) { res.status(403).json({ error: "用户注册功能未开启" }); return; }
		const settings = await getCommentSettings();
		if (!settings.emailRegistrationEnabled) { res.status(400).json({ error: "邮箱注册功能未开启" }); return; }
		const email = z.string().email().max(190).parse(req.body?.email);
		if (!acceptEmailCaptcha(req, res)) return;
		res.json(await requestCommentEmailCode(email));
	} catch (error) { next(error); }
};
app.post("/api/auth/email-code", sendRegistrationEmailCode);
app.post("/api/user/auth/verification-code", sendRegistrationEmailCode);
app.post("/api/auth/send-code", sendRegistrationEmailCode);
app.post("/api/user/auth/send-code", sendRegistrationEmailCode);

const registerCommentAccount: RequestHandler = async (req: RequestWithCommentUser, res, next) => {
	try {
		if (blogOidcConfig) { res.status(409).json({ error: "请前往统一账号中心注册" }); return; }
		const features = await getFeatureSettings();
		if (!features.registrationEnabled) { res.status(403).json({ error: "用户注册功能未开启" }); return; }
		const settings = await getCommentSettings();
		if (!settings.commentRegistrationEnabled) { res.status(403).json({ error: "用户注册功能未开启" }); return; }
		const input = commentRegistrationInput.parse(req.body);
		const account = (input.account ?? input.username ?? "").trim();
		if (!account) { res.status(400).json({ error: "请输入账号" }); return; }
		if (settings.emailRegistrationEnabled) {
			if (!input.email || !input.emailCode || !(await verifyCommentEmailCode(input.email, input.emailCode))) { res.status(400).json({ error: "邮箱验证码错误或已过期" }); return; }
		}
		if (registrationNeedsCaptcha(settings.emailRegistrationEnabled) && !acceptEmailCaptcha(req, res)) return;
		const attempt = beginScopedAttempt(req, res, "register", requestClientIp(req) || "unknown");
		if (!attempt) return;
		loginGate.fail("register", attempt.ip, attempt.account);
		const avatar = input.avatar?.trim() || undefined;
		const user = await registerCommentUser({ account, nickname: input.nickname, password: input.password, email: input.email, avatar, avatarSource: input.avatarSource, registrationIp: requestClientIp(req) });
		const login = features.loginEnabled ? await authenticateCommentUser(account, input.password) : null;
		if (features.loginEnabled && !login) { res.status(500).json({ error: "注册成功但登录会话创建失败" }); return; }
		res.status(201).json({ ...(login ?? {}), user });
	} catch (error) { next(error); }
};

app.post("/api/auth/register", registerCommentAccount);
app.post("/api/user/auth/register", registerCommentAccount);

app.post("/api/auth/login", async (req, res, next) => {
	try {
		const features = await getFeatureSettings();
		if (!features.loginEnabled) { res.status(403).json({ error: "用户登录功能未开启" }); return; }
		const input = commentLoginInput.parse(req.body);
		const account = input.account ?? input.username ?? input.email ?? "";
		const attempt = beginPasswordAttempt(req, res, account);
		if (!attempt) return;
		const result = await authenticateCommentUser(account, input.password);
		if (!result) { loginGate.fail("password", attempt.ip, attempt.account); res.status(401).json({ error: "账号或密码错误" }); return; }
		loginGate.succeed("password", attempt.ip, attempt.account);
		void recordUserDailyLogin(result.user.id).catch(() => undefined);
		res.json(result);
	} catch (error) { next(error); }
});
app.post("/api/auth/verify-password", async (req, res, next) => {
	try {
		const features = await getFeatureSettings();
		if (!features.loginEnabled) { res.status(403).json({ error: "用户登录功能未开启" }); return; }
		const input = commentLoginInput.parse(req.body);
		const account = input.account ?? input.username ?? input.email ?? "";
		const attempt = beginPasswordAttempt(req, res, account);
		if (!attempt) return;
		const user = await verifyCommentUserCredentials(account, input.password);
		if (!user) { loginGate.fail("password", attempt.ip, attempt.account); res.status(401).json({ error: "账号或密码错误" }); return; }
		loginGate.succeed("password", attempt.ip, attempt.account);
		res.json({ user });
	} catch (error) { next(error); }
});
app.post("/api/user/auth/login", async (req, res, next) => {
	try {
		const features = await getFeatureSettings();
		if (!features.loginEnabled) { res.status(403).json({ error: "用户登录功能未开启" }); return; }
		const input = commentLoginInput.parse(req.body);
		const account = input.account ?? input.username ?? input.email ?? "";
		const attempt = beginPasswordAttempt(req, res, account);
		if (!attempt) return;
		const result = await authenticateCommentUser(account, input.password);
		if (!result) { loginGate.fail("password", attempt.ip, attempt.account); res.status(401).json({ error: "账号或密码错误" }); return; }
		loginGate.succeed("password", attempt.ip, attempt.account);
		void recordUserDailyLogin(result.user.id).catch(() => undefined);
		res.json(result);
	} catch (error) { next(error); }
});

const passwordResetIdentityInput = z.object({
	username: z.string().trim().max(190).optional(),
	account: z.string().trim().max(190).optional(),
	email: z.string().trim().max(190).optional(),
});

function passwordResetLogin(input: { username?: string; account?: string; email?: string }) {
	return (input.account ?? input.username ?? input.email ?? "").trim();
}

const sendPasswordResetCode: RequestHandler = async (req, res, next) => {
	try {
		const features = await getFeatureSettings();
		if (!features.loginEnabled) { res.status(403).json({ error: "用户登录功能未开启" }); return; }
		const input = passwordResetIdentityInput.parse(req.body ?? {});
		const account = passwordResetLogin(input);
		if (!account) { res.status(400).json({ error: "请输入账号或邮箱" }); return; }
		if (!acceptEmailCaptcha(req, res)) return;
		const attempt = beginScopedAttempt(req, res, "reset-send", account);
		if (!attempt) return;
		loginGate.fail("reset-send", attempt.ip, attempt.account);
		res.json(await requestPasswordResetCode(account));
	} catch (error) { next(error); }
};

const completePasswordReset: RequestHandler = async (req, res, next) => {
	try {
		const features = await getFeatureSettings();
		if (!features.loginEnabled) { res.status(403).json({ error: "用户登录功能未开启" }); return; }
		const input = passwordResetIdentityInput.extend({
			emailCode: z.string().trim().max(16).optional(),
			password: z.string().max(200).optional(),
		}).parse(req.body ?? {});
		const account = passwordResetLogin(input);
		const emailCode = input.emailCode?.trim() ?? "";
		const password = input.password ?? "";
		if (!account) { res.status(400).json({ error: "请输入账号或邮箱" }); return; }
		if (!/^\d{6}$/u.test(emailCode)) { res.status(400).json({ error: "请输入 6 位邮箱验证码" }); return; }
		if (password.length < 8) { res.status(400).json({ error: "密码至少需要 8 个字符" }); return; }
		const attempt = beginScopedAttempt(req, res, "reset-confirm", account);
		if (!attempt) return;
		const result = await resetPasswordWithEmailCode(account, emailCode, password);
		if (!result) {
			loginGate.fail("reset-confirm", attempt.ip, attempt.account);
			res.status(400).json({ error: "验证码错误或已过期" });
			return;
		}
		loginGate.succeed("reset-confirm", attempt.ip, attempt.account);
		void recordUserDailyLogin(result.user.id).catch(() => undefined);
		res.json(result);
	} catch (error) { next(error); }
};

app.post("/api/auth/password-reset/code", sendPasswordResetCode);
app.post("/api/user/auth/password-reset/code", sendPasswordResetCode);
app.post("/api/auth/password-reset", completePasswordReset);
app.post("/api/user/auth/password-reset", completePasswordReset);
app.get("/api/auth/me", loadCommentUser, (req: RequestWithCommentUser, res) => res.json({ user: req.commentUser ?? null }));
app.get("/api/user/auth/me", loadCommentUser, (req: RequestWithCommentUser, res) => res.json({ user: req.commentUser ?? null }));
app.post("/api/auth/logout", loadCommentUser, async (req, res, next) => {
	try { const token = req.header("authorization")?.replace(/^Bearer\s+/iu, "").trim() ?? ""; await revokeCommentSession(token); res.status(204).end(); } catch (error) { next(error); }
});
app.post("/api/user/auth/logout", loadCommentUser, async (req, res, next) => {
	try { const token = req.header("authorization")?.replace(/^Bearer\s+/iu, "").trim() ?? ""; await revokeCommentSession(token); res.status(204).end(); } catch (error) { next(error); }
});

// The compiler is intentionally behind both the feature flag and the normal
// comment-user session guard. Keeping the aliases here lets the frontend use
// either the historical /api/compiler path or the /api/user namespace.
const compilerRequestInput = z.object({
	language: z.string().trim().min(1).max(32),
	code: z.string().min(1).max(config.compiler.maxSourceBytes),
	stdin: z.string().max(config.compiler.maxStdinBytes).optional(),
	timeoutMs: z.coerce.number().int().min(250).max(config.compiler.maxTimeoutMs).optional(),
	breakpoints: z.array(z.coerce.number().int().min(1).max(100000)).max(200).optional(),
	debug: z.boolean().optional(),
}).strict();
const compilerRoutePaths = (name: string) => [`/api/compiler/${name}`, `/api/user/compiler/${name}`];

/**
 * 编译器成功执行（exitCode === 0）才计 2 分，同代码与输入指纹同日只记一次。
 * 只奖励"跑通了"的行为，语法错误或超时不计分。
 */
function recordCompilerActivity(userId: number, input: { language: string; code: string; stdin?: string }): void {
	const fingerprint = createHash("sha256")
		.update(`${input.language}\n${input.code}\n${input.stdin ?? ""}`)
		.digest("hex");
	void recordWhitelistActivity({
		userId,
		activityType: "compiler_run",
		idempotencyKey: `compiler_run_${fingerprint}_${getTodayUtcDate()}`,
		fingerprint,
	}).catch(() => undefined);
}

function compilerErrorResponse(error: unknown, res: Response, next: NextFunction) {
	if (error instanceof CompilerError) {
		res.status(error.statusCode).json({ error: error.message, code: error.code });
		return;
	}
	next(error);
}

app.get(compilerRoutePaths("languages"), requireFeature("compilerEnabled", "在线编译功能当前已关闭"), requireCommentUser, (_req: RequestWithCommentUser, res) => {
	const languages = listCompilerLanguages();
	res.json({ items: languages, languages });
});

app.post(compilerRoutePaths("run"), requireFeature("compilerEnabled", "在线编译功能当前已关闭"), requireCommentUser, async (req: RequestWithCommentUser, res, next) => {
	try {
		const input = compilerRequestInput.parse(req.body);
		const result = await executeCompiler({ ...input, debug: input.debug === true });
		if (result.exitCode === 0) recordCompilerActivity(req.commentUser!.id, input);
		res.json(result);
	} catch (error) {
		compilerErrorResponse(error, res, next);
	}
});

app.post(compilerRoutePaths("debug"), requireFeature("compilerEnabled", "在线编译功能当前已关闭"), requireCommentUser, async (req: RequestWithCommentUser, res, next) => {
	try {
		const input = compilerRequestInput.parse(req.body);
		const result = await executeCompiler({ ...input, debug: true });
		if (result.exitCode === 0) recordCompilerActivity(req.commentUser!.id, input);
		res.json(result);
	} catch (error) {
		compilerErrorResponse(error, res, next);
	}
});

app.post(compilerRoutePaths("format"), requireFeature("compilerEnabled", "在线编译功能当前已关闭"), requireCommentUser, (req: RequestWithCommentUser, res, next) => {
	try {
		const input = z.object({ language: z.string().trim().min(1).max(32), code: z.string() }).strict().parse(req.body);
		const formattedCode = formatCompilerCode(input.language, input.code);
		res.json({ language: input.language.trim().toLowerCase(), code: formattedCode, formattedCode });
	} catch (error) {
		compilerErrorResponse(error, res, next);
	}
});

// PlantUML rendering for the /tools/puml page. Deliberately not behind a
// feature flag: it is a public drawing helper, and the render queue plus the
// per-IP window inside puml.ts are what keep it from being abused.
const pumlRenderInput = z.object({ source: z.string().min(1).max(PUML_MAX_SOURCE_BYTES) }).strict();

app.get("/api/tools/puml/status", (_req: Request, res: Response) => {
	res.json(getPumlStatus());
});

app.post("/api/tools/puml/render", async (req: Request, res: Response, next: NextFunction) => {
	try {
		const input = pumlRenderInput.parse(req.body);
		// Syntax errors are a normal tool result, so they come back as 200 with
		// `ok: false`; only transport-level problems use a 4xx/5xx status.
		res.json(await renderPuml(input.source, { ip: req.ip ?? "" }));
	} catch (error) {
		if (error instanceof PumlError) {
			res.status(error.statusCode).json({ ok: false, error: { message: error.message, hint: error.hint, code: error.code } });
			return;
		}
		next(error);
	}
});

// LLM 指纹检测：参考库懒加载、手动评分与 API 实测。路由模块自行处理
// 输入校验、公网 HTTPS 校验、每 IP 限流和错误响应，且不把密钥或回答写入审计。
const llmFingerprintTool = createLlmFingerprintTool();
app.use("/api/tools/llm-fingerprint", llmFingerprintTool.router);

// GitHub 下载加速：解析、ticket 签发与克隆命令生成。文件字节永远不经过主站，
// 这里只做输入校验 + HMAC 签名 + 302，所以每条路由都用每 IP 窗口限流兜住被刷的风险。
const githubAccelDisabledMessage = "GitHub 加速下载功能当前已关闭";
const githubResolveInput = z.object({ input: z.string().trim().min(1).max(2000) }).strict();
const githubDownloadInput = z.object({
	url: z.string().trim().min(1).max(2000),
	route: z.string().trim().min(1).max(300).optional(),
}).strict();
const githubCloneInput = z.object({
	owner: z.string().trim().min(1).max(100),
	repo: z.string().trim().min(1).max(100),
	route: z.string().trim().min(1).max(300).optional(),
}).strict();

// 统一成文档约定的 { error, code }：GithubAccelError 自带状态码与 code，
// ZodError 只说明参数不合法，其余异常仍交给全局错误处理。
function sendGithubAccelError(res: Response, error: unknown) {
	if (error instanceof GithubAccelError) {
		if (error.retryAfterSeconds) res.setHeader("Retry-After", String(error.retryAfterSeconds));
		res.status(error.statusCode).json({ error: error.message, code: error.code });
		return true;
	}
	if (error instanceof z.ZodError) {
		const field = error.issues[0]?.path.join(".") || "body";
		res.status(400).json({ error: `请求参数不合法：${field}`, code: "GITHUB_ACCEL_INVALID_INPUT" });
		return true;
	}
	return false;
}

app.get("/api/tools/github/config", requireFeature("githubAccelEnabled", githubAccelDisabledMessage), async (_req: Request, res: Response, next: NextFunction) => {
	try {
		const status = await getAcceleratorStatus();
		res.json({
			enabled: true,
			configured: status.configured,
			online: status.online,
			acceleratorBase: config.githubAccel.baseUrl,
			acceleratorRoutes: getAcceleratorRoutes(),
			publicAllowed: status.publicAllowed,
			ticketTtlMinutes: config.githubAccel.ticketTtlMinutes,
			// 节点还没升级时不带这两个数字：整段缺省比编一个 0（= 不限速）安全。
			...configRatesField(status),
		});
	} catch (error) {
		next(error);
	}
});

app.post("/api/tools/github/resolve", requireFeature("githubAccelEnabled", githubAccelDisabledMessage), (req: Request, res: Response, next: NextFunction) => {
	try {
		requireGithubAccelRate("resolve", resolveClientIp(req));
		const input = githubResolveInput.parse(req.body);
		res.json({ resolved: parseGithubInput(input.input) });
	} catch (error) {
		if (!sendGithubAccelError(res, error)) next(error);
	}
});

app.get("/api/tools/github/releases", requireFeature("githubAccelEnabled", githubAccelDisabledMessage), async (req: Request, res: Response, next: NextFunction) => {
	try {
		requireGithubAccelRate("resolve", resolveClientIp(req));
		const owner = (queryText(req.query.owner) ?? "").trim();
		const repo = (queryText(req.query.repo) ?? "").trim();
		if (!owner || !repo) {
			res.status(400).json({ error: "缺少 owner 或 repo 参数", code: "GITHUB_ACCEL_INVALID_INPUT" });
			return;
		}
		// Release 列表由加速节点缓存 10 分钟、主站再缓存 60 秒，避免反复打 GitHub API。
		res.json(await fetchAcceleratorReleases(owner, repo));
	} catch (error) {
		if (!sendGithubAccelError(res, error)) next(error);
	}
});

app.post("/api/tools/github/download", requireFeature("githubAccelEnabled", githubAccelDisabledMessage), loadCommentUser, (req: RequestWithCommentUser, res: Response, next: NextFunction) => {
	try {
		requireGithubAccelRate(req.commentUser ? "issue" : "issue-guest", resolveClientIp(req));
		// 节点地址为空时签出来的 ticket 无人能验证，直接按"未配置"返回 503。
		requireAcceleratorBaseUrl();
		const input = githubDownloadInput.parse(req.body);
		const route = requireAcceleratorRoute(input.route);
		// 档位写进签名里，游客改不了；具体带宽由节点按 t 决定，主站不感知。
		res.json(buildDownloadTicket(input.url, { tier: req.commentUser ? "member" : "guest", routeId: route.id }));
	} catch (error) {
		if (!sendGithubAccelError(res, error)) next(error);
	}
});

// 这个地址是 <a download> 的目标，浏览器会直接跳转过去；302 到节点由节点验签并回源，
// 主站只负责把 ticket 转交出去，因此不缓存也不读文件。
app.get("/api/tools/github/dl/:ticket", requireFeature("githubAccelEnabled", githubAccelDisabledMessage), (req: Request, res: Response, next: NextFunction) => {
	try {
		const ticket = String(req.params.ticket ?? "");
		// 先验签再跳转：过期或伪造的 ticket 在这里就 401，不会把用户丢到节点的错误页。
		const verified = verifyTicket(ticket, "file");
		if (!verified.ok) {
			res.status(401).json({ error: verified.error, code: verified.code });
			return;
		}
		const route = requireAcceleratorRoute(queryText(req.query.route));
		res.redirect(302, buildDownloadRedirect(ticket, route.baseUrl));
	} catch (error) {
		if (!sendGithubAccelError(res, error)) next(error);
	}
});

// 页面在触发下载前先问这里：浏览器到节点是跨域的，读不到节点返回的错误正文，
// 由主站 HEAD 一次节点、把状态码翻成中文原因回来，失败时用户看到的才是一句人话。
// 走 resolve 这一档限流（同样会打到上游），避免预检被拿来白嫖节点带宽。
app.get("/api/tools/github/probe/:ticket", requireFeature("githubAccelEnabled", githubAccelDisabledMessage), async (req: Request, res: Response, next: NextFunction) => {
	try {
		requireGithubAccelRate("resolve", resolveClientIp(req));
		const ticket = String(req.params.ticket ?? "");
		// 先验签：伪造的 ticket 不必再浪费节点一次上游请求。
		const verified = verifyTicket(ticket, "file");
		if (!verified.ok) {
			res.status(401).json({ error: verified.error, code: verified.code });
			return;
		}
		const route = requireAcceleratorRoute(queryText(req.query.route));
		res.json(await probeDownloadTarget(ticket, { baseUrl: route.baseUrl }));
	} catch (error) {
		if (!sendGithubAccelError(res, error)) next(error);
	}
});

app.post("/api/tools/github/clone", requireFeature("githubAccelEnabled", githubAccelDisabledMessage), loadCommentUser, async (req: RequestWithCommentUser, res: Response, next: NextFunction) => {
	try {
		requireGithubAccelRate(req.commentUser ? "issue" : "issue-guest", resolveClientIp(req));
		const input = githubCloneInput.parse(req.body);
		const route = requireAcceleratorRoute(input.route);
		// publicAllowed 决定 clone 地址是明文仓库路径还是带 ticket 的路径，必须现场问节点。
		// 公开模式的路径没有 ticket，节点只能按游客限速。
		const status = await getAcceleratorStatus();
		res.json(buildCloneInfo(input.owner, input.repo, { publicAllowed: status.publicAllowed, baseUrl: route.baseUrl, tier: req.commentUser ? "member" : "guest" }));
	} catch (error) {
		if (!sendGithubAccelError(res, error)) next(error);
	}
});

const userProfilePatchInput = z.object({
	nickname: z.string().trim().min(1).max(120).optional(),
	account: z.string().trim().min(3).max(64).regex(/^[a-zA-Z0-9_.-]+$/u).optional(),
	email: z.union([z.string().trim().email().max(190), z.literal(""), z.null()]).optional(),
	avatar: z.union([z.string().trim().max(1000).refine((value) => /^(?:https?:\/\/|\/)/iu.test(value), "头像地址必须是 http(s) 或站内路径"), z.literal(""), z.null()]).optional(),
	password: z.string().min(USER_PASSWORD_MIN_LENGTH).max(200).optional(),
	currentPassword: z.string().max(200).optional(),
	emailCode: z.string().trim().regex(/^\d{6}$/u).optional(),
});

app.get("/api/user/space", requireFeature("userCenterEnabled", "用户中心功能当前已关闭"), requireCommentUser, async (req: RequestWithCommentUser, res, next) => {
	try { res.json(await getUserSpace(req.commentUser!.id)); } catch (error) { next(error); }
});

const driveFolderInput = z.object({
	path: z.string().trim().max(700).optional(),
	name: z.string().trim().min(1).max(240),
}).strict();
const driveRenameInput = z.object({
	path: z.string().trim().min(1).max(700),
	name: z.string().trim().min(1).max(240),
}).strict();

function driveRequestPath(req: Request) {
	return normalizeDrivePath(queryText(req.query.path) ?? "/");
}

function driveUploadContentLength(req: Request) {
	const raw = req.header("content-length");
	if (!raw) return undefined;
	const value = Number(raw);
	return Number.isFinite(value) && value >= 0 ? value : undefined;
}

function driveWebDavEndpoint(req: Request) {
	const origin = publicRequestOrigin(req);
	const host = origin.host || `localhost:${config.port}`;
	return `${origin.protocol}://${host}${DRIVE_DAV_MOUNT}`;
}

function driveWebDavInfo(req: Request, owner: DriveOwner) {
	return { url: driveWebDavEndpoint(req), username: owner.username, root: "/" };
}

function userDriveOwnerFromRequest(req: RequestWithCommentUser) {
	const user = req.commentUser!;
	return userDriveOwner({ id: user.id, account: user.account, nickname: user.nickname, storageLocation: user.storageLocation });
}

async function adminDriveOwnerFromRequest(req: RequestWithAdmin) {
	const admin = req.adminUser!;
	return adminDriveOwner({ id: admin.id, username: admin.username, displayName: admin.displayName });
}

async function respondDriveListing(req: Request, res: Response, owner: DriveOwner) {
	const path = driveRequestPath(req);
	const node = await getDriveNode(owner, path);
	if (!node) throw new DriveError(404, "路径不存在");
	if (node.type !== "folder") throw new DriveError(400, "路径不是目录");
	const [items, quota] = await Promise.all([listDriveChildren(owner, path), getDriveQuota(owner)]);
	res.json({
		path,
		breadcrumbs: driveBreadcrumbs(path),
		items: items.map(toDriveItem),
		quota,
		webdav: driveWebDavInfo(req, owner),
		storageLocation: owner.storageLocation,
	});
}

async function respondDriveInfo(req: Request, res: Response, owner: DriveOwner) {
	const path = driveRequestPath(req);
	const node = await getDriveNode(owner, path);
	if (!node) throw new DriveError(404, "路径不存在");
	res.json({
		path,
		breadcrumbs: driveBreadcrumbs(path),
		item: path === "/" ? null : toDriveItem(node),
		quota: await getDriveQuota(owner),
		webdav: driveWebDavInfo(req, owner),
		storageLocation: owner.storageLocation,
	});
}

async function respondDriveUpload(req: Request, res: Response, owner: DriveOwner) {
	const parent = driveRequestPath(req);
	const rawName = queryText(req.query.name);
	if (!rawName) throw new DriveError(400, "缺少文件名");
	const target = joinDrivePath(parent, normalizeDriveSegment(rawName));
	const result = await saveDriveStream(owner, target, req as unknown as Readable, {
		mimeType: req.header("content-type"),
		contentLength: driveUploadContentLength(req),
	});
	res.status(201).json({ item: toDriveItem(result.node), quota: await getDriveQuota(owner) });
}

async function respondDriveFolder(req: Request, res: Response, owner: DriveOwner) {
	const input = driveFolderInput.parse(req.body);
	const target = joinDrivePath(normalizeDrivePath(input.path ?? "/"), normalizeDriveSegment(input.name));
	const node = await createDriveFolder(owner, target);
	res.status(201).json({ item: toDriveItem(node), quota: await getDriveQuota(owner) });
}

async function respondDriveRename(req: Request, res: Response, owner: DriveOwner) {
	const input = driveRenameInput.parse(req.body);
	const node = await renameDriveNode(owner, normalizeDrivePath(input.path), input.name);
	res.json({ item: toDriveItem(node), quota: await getDriveQuota(owner) });
}

async function respondDriveDelete(req: Request, res: Response, owner: DriveOwner) {
	const deleted = await deleteDriveNode(owner, driveRequestPath(req));
	res.json({ ok: true, deleted, quota: await getDriveQuota(owner) });
}

function driveEtagMatches(header: string | undefined, etag: string) {
	if (!header) return false;
	const quoted = driveEtagHeader(etag);
	return header.split(",").map((value) => value.trim()).some((value) => value === "*" || value === quoted);
}

async function respondDriveFile(req: Request, res: Response, owner: DriveOwner) {
	const handle = await openDriveFile(owner, driveRequestPath(req));
	const etag = driveEtagHeader(handle.node.etag);
	if (driveEtagMatches(req.header("if-none-match"), handle.node.etag)) {
		res.status(304).setHeader("ETag", etag).end();
		return;
	}
	let start = 0;
	let end = Math.max(0, handle.size - 1);
	let status = 200;
	const rangeHeader = req.header("range");
	if (rangeHeader && handle.localPath) {
		const range = parseSingleByteRange(rangeHeader, handle.size);
		if (range === "unsatisfiable") {
			res.status(416).setHeader("Content-Range", `bytes */${handle.size}`).end();
			return;
		}
		if (range) {
			start = range.start;
			end = range.end;
			status = 206;
			res.setHeader("Content-Range", `bytes ${start}-${end}/${handle.size}`);
		}
	}
	res.status(status);
	res.setHeader("Content-Type", handle.node.mimeType || "application/octet-stream");
	res.setHeader("Content-Length", String(handle.stream ? handle.size : Math.max(0, end - start + 1)));
	res.setHeader("Content-Disposition", contentDispositionAttachment(handle.node.name));
	res.setHeader("Accept-Ranges", "bytes");
	res.setHeader("ETag", etag);
	res.setHeader("Cache-Control", "private, no-cache");
	const updated = handle.node.updatedAt ? new Date(handle.node.updatedAt.replace(" ", "T")) : null;
	if (updated && !Number.isNaN(updated.getTime())) res.setHeader("Last-Modified", updated.toUTCString());
	if (req.method === "HEAD") { res.end(); return; }
	if (handle.stream) { handle.stream.pipe(res); return; }
	if (handle.localPath) { createReadStream(handle.localPath, { start, end }).pipe(res); return; }
	res.end();
}

function registerDriveRoutes(
	prefix: string,
	guards: RequestHandler[],
	ownerOf: (req: Request) => Promise<DriveOwner> | DriveOwner,
) {
	app.get(prefix, ...guards, async (req, res, next) => {
		try { await respondDriveListing(req, res, await ownerOf(req)); } catch (error) { next(error); }
	});
	app.get(`${prefix}/info`, ...guards, async (req, res, next) => {
		try { await respondDriveInfo(req, res, await ownerOf(req)); } catch (error) { next(error); }
	});
	app.get(`${prefix}/file`, ...guards, async (req, res, next) => {
		try { await respondDriveFile(req, res, await ownerOf(req)); } catch (error) { next(error); }
	});
	app.post(`${prefix}/upload`, ...guards, async (req, res, next) => {
		try { await respondDriveUpload(req, res, await ownerOf(req)); } catch (error) { next(error); }
	});
	app.post(`${prefix}/folder`, ...guards, async (req, res, next) => {
		try { await respondDriveFolder(req, res, await ownerOf(req)); } catch (error) { next(error); }
	});
	app.patch(prefix, ...guards, async (req, res, next) => {
		try { await respondDriveRename(req, res, await ownerOf(req)); } catch (error) { next(error); }
	});
	app.delete(prefix, ...guards, async (req, res, next) => {
		try { await respondDriveDelete(req, res, await ownerOf(req)); } catch (error) { next(error); }
	});
}

registerDriveRoutes(
	"/api/user/drive",
	[requireFeature("webdavEnabled", "WebDAV 云盘当前已关闭"), requireCommentUser],
	(req) => userDriveOwnerFromRequest(req as RequestWithCommentUser),
);
registerDriveRoutes(
	"/api/admin/webdav",
	[requireAdmin],
	(req) => adminDriveOwnerFromRequest(req as RequestWithAdmin),
);


app.get("/api/user/storage-location", requireFeature("userCenterEnabled", "用户中心功能当前已关闭"), requireCommentUser, async (req: RequestWithCommentUser, res, next) => {
	try {
		res.json(await getUserSpace(req.commentUser!.id));
	} catch (error) { next(error); }
});

const initialStorageLocationInput = z.object({
	location: z.enum(["server", "cloudflare"]),
});

app.post("/api/user/storage-location/initial", requireFeature("userCenterEnabled", "用户中心功能当前已关闭"), requireCommentUser, async (req: RequestWithCommentUser, res, next) => {
	try {
		const input = initialStorageLocationInput.parse(req.body);
		const updated = await setUserInitialStorageLocation(req.commentUser!.id, input.location);
		res.json(updated);
	} catch (error) { next(error); }
});

const switchStorageLocationInput = z.object({
	location: z.enum(["server", "cloudflare"]),
	confirmLinkInvalidation: z.boolean(),
});

app.post("/api/user/storage-location/switch", requireFeature("userCenterEnabled", "用户中心功能当前已关闭"), requireCommentUser, async (req: RequestWithCommentUser, res, next) => {
	try {
		const input = switchStorageLocationInput.parse(req.body);
		if (!input.confirmLinkInvalidation) {
			res.status(400).json({ error: "请确认原有资源链接失效风险后继续操作" });
			return;
		}
		const result = await executeUserStorageMigration(req.commentUser!.id, input.location);
		res.json(result);
	} catch (error) { next(error); }
});

app.get("/api/user/storage-location/migration-progress", requireFeature("userCenterEnabled", "用户中心功能当前已关闭"), requireCommentUser, async (req: RequestWithCommentUser, res, next) => {
	try {
		const migration = await getActiveStorageMigration(req.commentUser!.id);
		res.json({ migration });
	} catch (error) { next(error); }
});
app.get("/api/user/storage", requireFeature("userCenterEnabled", "用户中心功能当前已关闭"), requireFeature("imageHostingEnabled", "图床功能当前已关闭"), requireCommentUser, async (req: RequestWithCommentUser, res, next) => {
	try { res.json(await listUserStorageItems(req.commentUser!.id)); } catch (error) { next(error); }
});
app.post("/api/user/storage", requireFeature("userCenterEnabled", "用户中心功能当前已关闭"), requireFeature("imageHostingEnabled", "图床功能当前已关闭"), requireCommentUser, userImageUploadRoute("image_host", true));
app.get("/api/user/storage/:id/file", requireFeature("userCenterEnabled", "用户中心功能当前已关闭"), requireFeature("imageHostingEnabled", "图床功能当前已关闭"), requireCommentUser, async (req: RequestWithCommentUser, res, next) => {
	try {
		const id = parseCommentUserId(String(req.params.id));
		if (!id) { res.status(400).json({ error: "资源编号无效" }); return; }
		const item = await getUserStorageItem(req.commentUser!.id, id);
		if (!item) { res.status(404).json({ error: "资源不存在" }); return; }
		const filePath = safeUserStoragePath(item.storageKey ?? "");
		let localExists = false;
		if (filePath) {
			try {
				const st = await stat(filePath);
				localExists = st.isFile();
			} catch {}
		}
		if (localExists && filePath) {
			res.type(item.mimeType || "application/octet-stream");
			res.setHeader("Content-Disposition", "inline");
			res.setHeader("Cache-Control", "private, max-age=60");
			res.sendFile(filePath, (error) => { if (error && !res.headersSent) next(error); });
			return;
		}
		const stream = await getR2ObjectStream(`user-space/${item.storageKey}`);
		if (stream) {
			res.type(item.mimeType || "application/octet-stream");
			res.setHeader("Content-Disposition", "inline");
			res.setHeader("Cache-Control", "private, max-age=60");
			stream.pipe(res);
			return;
		}
		res.status(404).json({ error: "资源文件不存在" });
	} catch (error) { next(error); }
});
app.patch("/api/user/storage/:id", requireFeature("userCenterEnabled", "用户中心功能当前已关闭"), requireFeature("imageHostingEnabled", "图床功能当前已关闭"), requireCommentUser, async (req: RequestWithCommentUser, res, next) => {
	try {
		const id = parseCommentUserId(String(req.params.id));
		if (!id) { res.status(400).json({ error: "资源编号无效" }); return; }
		const body = req.body && typeof req.body === "object" ? req.body as Record<string, unknown> : {};
		const isPublic = typeof body.isPublic === "boolean" ? body.isPublic : undefined;
		const hasPassword = body.accessPassword !== undefined || body.clearAccessPassword === true;
		const hasHint = Object.hasOwn(body, "accessPasswordHint");
		if (isPublic === undefined && !hasPassword && !hasHint) { res.status(400).json({ error: "公开状态无效" }); return; }
		if (body.isPublic !== undefined && isPublic === undefined) { res.status(400).json({ error: "公开状态无效" }); return; }
		const accessPassword = body.clearAccessPassword === true && !body.accessPassword ? null : parseAccessPassword(body.accessPassword);
		const accessPasswordHint = hasHint ? parseAccessPasswordHint(body.accessPasswordHint) : undefined;
		const limitViews = typeof body.limitViews === "boolean" ? body.limitViews : undefined;
		const rawMaxViews = body.maxViews !== undefined ? Number(body.maxViews) : undefined;
		const maxViews = rawMaxViews !== undefined && Number.isFinite(rawMaxViews) && rawMaxViews > 0 ? Math.max(1, Math.floor(rawMaxViews)) : rawMaxViews === null ? null : undefined;
		const regenerateShareToken = body.regenerateShareToken === true;
		const item = await updateUserStorageSettings(req.commentUser!.id, id, { isPublic, accessPassword, accessPasswordHint, limitViews, maxViews, regenerateShareToken });
		if (!item) { res.status(404).json({ error: "资源不存在" }); return; }
		res.json(item);
	} catch (error) { next(error); }
});
app.delete("/api/user/storage/:id", requireFeature("userCenterEnabled", "用户中心功能当前已关闭"), requireFeature("imageHostingEnabled", "图床功能当前已关闭"), requireCommentUser, async (req: RequestWithCommentUser, res, next) => {
	try {
		const id = parseCommentUserId(String(req.params.id));
		if (!id) { res.status(400).json({ error: "资源编号无效" }); return; }
		const deleted = await deleteUserStorageItem(req.commentUser!.id, id);
		if (!deleted) { res.status(404).json({ error: "资源不存在" }); return; }
		await removeUserStorageFile(deleted.storageKey);
		res.status(204).end();
	} catch (error) { next(error); }
});

app.get("/api/user/clipboards", requireFeature("userCenterEnabled", "用户中心功能当前已关闭"), requireFeature("clipboardEnabled", "在线剪贴板功能当前已关闭"), requireCommentUser, async (req: RequestWithCommentUser, res, next) => {
	try { res.json(await listUserClipboards(req.commentUser!.id)); } catch (error) { next(error); }
});
app.post("/api/user/clipboards", requireFeature("userCenterEnabled", "用户中心功能当前已关闭"), requireFeature("clipboardEnabled", "在线剪贴板功能当前已关闭"), requireCommentUser, async (req: RequestWithCommentUser, res, next) => {
	try {
		const input = z.object({
			title: z.string().trim().max(255).optional(),
			content: z.string().max(USER_SPACE_QUOTA_BYTES).default(""),
			contentType: z.string().trim().max(16).optional(),
			language: z.string().trim().max(32).optional(),
			isPublic: z.boolean().optional(),
			accessPassword: z.string().max(64).optional(),
			accessPasswordHint: z.string().max(80).nullable().optional(),
			clearAccessPassword: z.boolean().optional(),
			limitViews: z.boolean().optional(),
			maxViews: z.number().int().min(1).nullable().optional(),
		}).parse(req.body);
		const contentType = normalizeClipboardContentType(input.contentType);
		const accessPassword = input.clearAccessPassword && !input.accessPassword ? null : parseAccessPassword(input.accessPassword);
		const accessPasswordHint = parseAccessPasswordHint(input.accessPasswordHint);
		const item = await createUserClipboard({
			userId: req.commentUser!.id,
			title: input.title,
			content: input.content,
			contentType,
			language: normalizeClipboardLanguage(contentType, input.language),
			isPublic: input.isPublic ?? true,
			accessPassword: accessPassword ?? null,
			accessPasswordHint: accessPasswordHint ?? null,
			limitViews: input.limitViews,
			maxViews: input.maxViews,
		});
		if (!item) throw new Error("剪贴板创建失败");
		void recordWhitelistActivity({
			userId: req.commentUser!.id,
			activityType: "clipboard_save",
			idempotencyKey: `clipboard_save_${item.id}_${getTodayUtcDate()}`,
		}).catch(() => undefined);
		res.status(201).json(item);
	} catch (error) { next(error); }
});
app.get("/api/user/clipboards/:id", requireFeature("userCenterEnabled", "用户中心功能当前已关闭"), requireFeature("clipboardEnabled", "在线剪贴板功能当前已关闭"), requireCommentUser, async (req: RequestWithCommentUser, res, next) => {
	try {
		const id = parseCommentUserId(String(req.params.id));
		if (!id) { res.status(400).json({ error: "剪贴板编号无效" }); return; }
		const item = await getUserClipboard(req.commentUser!.id, id);
		if (!item) { res.status(404).json({ error: "剪贴板不存在" }); return; }
		res.json(item);
	} catch (error) { next(error); }
});
app.patch("/api/user/clipboards/:id", requireFeature("userCenterEnabled", "用户中心功能当前已关闭"), requireFeature("clipboardEnabled", "在线剪贴板功能当前已关闭"), requireCommentUser, async (req: RequestWithCommentUser, res, next) => {
	try {
		const id = parseCommentUserId(String(req.params.id));
		if (!id) { res.status(400).json({ error: "剪贴板编号无效" }); return; }
		const input = z.object({
			title: z.string().trim().max(255).optional(),
			content: z.string().max(USER_SPACE_QUOTA_BYTES).optional(),
			contentType: z.string().trim().max(16).optional(),
			language: z.string().trim().max(32).optional(),
			isPublic: z.boolean().optional(),
			accessPassword: z.string().max(64).optional(),
			accessPasswordHint: z.string().max(80).nullable().optional(),
			clearAccessPassword: z.boolean().optional(),
			limitViews: z.boolean().optional(),
			maxViews: z.number().int().min(1).nullable().optional(),
			regenerateShareToken: z.boolean().optional(),
		}).parse(req.body);
		const contentType = input.contentType === undefined ? undefined : normalizeClipboardContentType(input.contentType);
		const accessPassword = input.clearAccessPassword && !input.accessPassword ? null : parseAccessPassword(input.accessPassword);
		const accessPasswordHint = input.accessPasswordHint === undefined ? undefined : parseAccessPasswordHint(input.accessPasswordHint);
		const item = await updateUserClipboard(req.commentUser!.id, id, {
			title: input.title,
			content: input.content,
			contentType,
			language: contentType ? normalizeClipboardLanguage(contentType, input.language) : input.language,
			isPublic: input.isPublic,
			accessPassword,
			accessPasswordHint,
			limitViews: input.limitViews,
			maxViews: input.maxViews,
			regenerateShareToken: input.regenerateShareToken,
		});
		if (!item) { res.status(404).json({ error: "剪贴板不存在" }); return; }
		if (input.content !== undefined) {
			void recordWhitelistActivity({
				userId: req.commentUser!.id,
				activityType: "clipboard_save",
				idempotencyKey: `clipboard_save_${id}_${getTodayUtcDate()}`,
			}).catch(() => undefined);
		}
		res.json(item);
	} catch (error) { next(error); }
});
app.delete("/api/user/clipboards/:id", requireFeature("userCenterEnabled", "用户中心功能当前已关闭"), requireFeature("clipboardEnabled", "在线剪贴板功能当前已关闭"), requireCommentUser, async (req: RequestWithCommentUser, res, next) => {
	try {
		const id = parseCommentUserId(String(req.params.id));
		if (!id) { res.status(400).json({ error: "剪贴板编号无效" }); return; }
		const ok = await deleteUserClipboard(req.commentUser!.id, id);
		res.status(ok ? 204 : 404).end();
	} catch (error) { next(error); }
});

function publicResourceKey(result: { type: "image" | "clipboard"; item: { id: number } }) {
	return `${result.type}:${result.item.id}`;
}

async function revealPublicResource(req: Request, token: string, password: string | undefined) {
	const found = await findPublicUserResource(token);
	if (!found) return null;
	if (!found.accessPasswordHash) return { found, locked: false, grant: "" };
	const resourceKey = publicResourceKey(found);
	if (password !== undefined) {
		const grant = await verifyAndApplyAccessPassword(resourceKey, password, found.accessPasswordHash, req);
		return { found, locked: false, grant };
	}
	const grant = req.header("x-access-grant")?.trim() ?? "";
	if (grant && readAccessGrant(grant, resourceKey, found.accessPasswordHash)) return { found, locked: false, grant };
	return { found, locked: true, grant: "" };
}

async function deliverPublicResource(req: Request, res: Response, next: NextFunction, token: string, password: string | undefined) {
	const opened = await revealPublicResource(req, token, password);
	if (!opened) { res.status(404).json({ error: "公开资源不存在或已关闭" }); return; }
	if (opened.locked) {
		const passwordHint = opened.found.item.accessPasswordHint.trim();
		const cooldown = await checkAccessCooldown(publicResourceKey(opened.found), req);
		res.status(401).json({
			locked: true,
			type: opened.found.type,
			error: cooldown.allowed ? "需要访问密码" : `密码错误次数过多，已被限制访问 24 小时（剩余 ${formatCooldownTime(cooldown.cooldownSeconds ?? 86400)}）`,
			...(passwordHint ? { passwordHint } : {}),
			inCooldown: !cooldown.allowed,
			remainingAttempts: cooldown.remainingAttempts,
			cooldownSeconds: cooldown.cooldownSeconds,
			lockedUntil: cooldown.lockedUntil,
		});
		return;
	}
	const protectedResource = Boolean(opened.found.accessPasswordHash);
	if (opened.found.type === "image") {
		if (password !== undefined) {
			res.json({
				locked: false,
				type: "image",
				hasAccessPassword: protectedResource,
				name: opened.found.item.name,
				mimeType: opened.found.item.mimeType,
				byteSize: opened.found.item.byteSize,
				viewCount: opened.found.item.viewCount,
				limitViews: opened.found.item.limitViews,
				maxViews: opened.found.item.maxViews,
				accessGrant: opened.grant || undefined,
			});
			return;
		}
		const filePath = safeUserStoragePath(opened.found.item.storageKey ?? "");
		let localExists = false;
		if (filePath) {
			try {
				const st = await stat(filePath);
				localExists = st.isFile();
			} catch {}
		}
		if (localExists && filePath) {
			await incrementPublicResourceView("image", opened.found.item.id);
			res.type(opened.found.item.mimeType || "application/octet-stream");
			res.setHeader("Content-Disposition", "inline");
			res.setHeader("X-Content-Type-Options", "nosniff");
			res.setHeader("Referrer-Policy", "no-referrer");
			if (protectedResource) res.setHeader("Cache-Control", "private, no-store");
			res.sendFile(filePath, (error) => { if (error && !res.headersSent) next(error); });
			return;
		}
		const stream = await getR2ObjectStream(`user-space/${opened.found.item.storageKey}`);
		if (stream) {
			await incrementPublicResourceView("image", opened.found.item.id);
			res.type(opened.found.item.mimeType || "application/octet-stream");
			res.setHeader("Content-Disposition", "inline");
			res.setHeader("X-Content-Type-Options", "nosniff");
			res.setHeader("Referrer-Policy", "no-referrer");
			if (protectedResource) res.setHeader("Cache-Control", "private, no-store");
			stream.pipe(res);
			return;
		}
		res.status(404).json({ error: "公开资源文件不存在" });
		return;
	}
	const clipboard = opened.found.item;
	if (clipboard.content === undefined) { res.status(404).json({ error: "公开资源不存在或已关闭" }); return; }
	const counted = await incrementPublicResourceView("clipboard", clipboard.id);
	res.setHeader("Cache-Control", protectedResource ? "private, no-store" : "no-store");
	res.json({
		locked: false,
		type: "clipboard",
		hasAccessPassword: protectedResource,
		id: clipboard.id,
		title: clipboard.title,
		content: clipboard.content,
		contentType: clipboard.contentType,
		language: clipboard.language,
		byteSize: clipboard.byteSize,
		viewCount: counted.newViewCount,
		limitViews: clipboard.limitViews,
		maxViews: clipboard.maxViews,
		remainingViews: counted.remainingViews,
		expired: counted.expiredNow,
		updatedAt: clipboard.updatedAt,
		...(opened.grant ? { accessGrant: opened.grant } : {}),
	});
}

app.get("/api/public/resources/:token", requireFeature("publicResourcesEnabled", "公开资源访问当前已关闭"), async (req, res, next) => {
	try {
		const token = String(req.params.token ?? "").trim();
		if (!/^[A-Za-z0-9_-]{20,80}$/u.test(token)) { res.status(404).json({ error: "公开资源不存在" }); return; }
		await deliverPublicResource(req, res, next, token, undefined);
	} catch (error) { next(error); }
});
app.post("/api/public/resources/:token/unlock", requireFeature("publicResourcesEnabled", "公开资源访问当前已关闭"), async (req, res, next) => {
	try {
		const token = String(req.params.token ?? "").trim();
		if (!/^[A-Za-z0-9_-]{20,80}$/u.test(token)) { res.status(404).json({ error: "公开资源不存在" }); return; }
		const password = typeof req.body?.password === "string" ? req.body.password : "";
		await deliverPublicResource(req, res, next, token, password);
	} catch (error) { next(error); }
});

app.get("/api/user/profile", requireFeature("userCenterEnabled", "用户中心功能当前已关闭"), requireCommentUser, async (req: RequestWithCommentUser, res, next) => {
	try {
		const user = await getCommentUserById(req.commentUser!.id);
		if (!user) { res.status(404).json({ error: "用户不存在" }); return; }
		res.json(user);
	} catch (error) { next(error); }
});
app.post("/api/user/profile/email-code", requireFeature("userCenterEnabled", "用户中心功能当前已关闭"), requireCommentUser, async (req: RequestWithCommentUser, res, next) => {
	try {
		const settings = await getCommentSettings();
		if (!settings.emailRegistrationEnabled) { res.status(400).json({ error: "邮箱验证码功能未开启" }); return; }
		const user = await getCommentUserById(req.commentUser!.id);
		const requested = typeof req.body?.email === "string" ? req.body.email.trim().toLowerCase() : "";
		const email = user?.email || requested;
		if (!email) { res.status(400).json({ error: "请先填写邮箱" }); return; }
		const parsedEmail = z.string().email().max(190).parse(email);
		if (!acceptEmailCaptcha(req, res)) return;
		res.json(await requestCommentEmailCode(parsedEmail, "修改资料验证码"));
	} catch (error) { next(error); }
});
app.patch("/api/user/profile", requireFeature("userCenterEnabled", "用户中心功能当前已关闭"), requireCommentUser, async (req: RequestWithCommentUser, res, next) => {
	try {
		const input = userProfilePatchInput.parse(req.body);
		const current = await getCommentUserById(req.commentUser!.id);
		if (!current) { res.status(404).json({ error: "用户不存在" }); return; }
		const sensitive = input.account !== undefined || input.email !== undefined || input.password !== undefined;
		if (input.password !== undefined && (!input.currentPassword || !(await verifyCommentUserPassword(current.id, input.currentPassword)))) { res.status(400).json({ error: "修改密码需要填写正确的当前密码" }); return; }
		if (sensitive && (await getCommentSettings()).emailRegistrationEnabled) {
			const verificationEmail = current.email || (typeof input.email === "string" ? input.email : "");
			if (!verificationEmail || !input.emailCode || !(await verifyCommentEmailCode(verificationEmail, input.emailCode))) { res.status(400).json({ error: "邮箱验证码错误或已过期" }); return; }
		}
		const ok = await updateCommentUser(current.id, { account: input.account, nickname: input.nickname, email: input.email === undefined ? undefined : (input.email || null), avatar: input.avatar === undefined ? undefined : (input.avatar || null), password: input.password });
		if (!ok) { res.status(400).json({ error: "资料未发生变化" }); return; }
		res.json(await getCommentUserById(current.id));
	} catch (error) { next(error); }
});

function handlePublicUpload(upload: multer.Multer, field: string, details?: (url: string) => object) {
	return (req: Request, res: Response, next: NextFunction) => {
		upload.single(field)(req, res, async (error) => {
			if (error) { next(error); return; }
			if (!req.file) { res.status(400).json({ error: "请选择图片文件" }); return; }
			try {
				const image = await promoteStoredImage(req.file.path, req.file.filename);
				req.file.filename = image.filename;
				req.file.path = image.path;
				req.file.mimetype = image.mimeType;
				const stored = await savePublicFile({
					filename: req.file.filename,
					localPath: req.file.path,
					mimeType: req.file.mimetype,
				});
				res.status(201).json({ ...uploadResponse(req.file, stored.url), ...details?.(stored.url) });
			} catch (err) {
				if (req.file?.path) await unlink(req.file.path).catch(() => undefined);
				next(err);
			}
		});
	};
}

if (blogOidcConfig) {
	const { issuerUrl, blogUrl, secret } = blogOidcConfig;
	app.use(registrationAvatarPath, async (req, res, next) => {
		if (req.get("origin") !== issuerUrl.origin) { res.status(403).json({ error: "来源校验失败" }); return; }
		res.set("Cache-Control", "no-store");
		const [features, comments] = await Promise.all([getFeatureSettings(), getCommentSettings()]);
		if (!features.loginEnabled || !features.registrationEnabled || !comments.commentRegistrationEnabled) {
			res.status(403).json({ error: "注册暂未开放" });
			return;
		}
		res.locals.registrationAvatars = comments.avatarPresets;
		res.locals.registrationAvatarUploadEnabled = features.userCenterEnabled && features.imageHostingEnabled;
		next();
	});
	app.get(registrationAvatarPath, (_req, res) => {
		const presets = (res.locals.registrationAvatars as string[]).flatMap((preset) => {
			const url = registrationAvatarUrl(preset, blogUrl);
			return url ? [signRegistrationAvatar(url, "preset", secret)] : [];
		});
		res.json({ presets, uploadEnabled: res.locals.registrationAvatarUploadEnabled });
	});
	const uploadRegistrationAvatar = handlePublicUpload(avatarUpload, "file", (stored) => {
		const url = registrationAvatarUrl(stored, blogUrl);
		if (!url) throw new Error("Invalid public avatar URL");
		return signRegistrationAvatar(url, "upload", secret);
	});
	app.post(registrationAvatarPath, (req, res, next) => {
		if (!res.locals.registrationAvatarUploadEnabled) { res.status(403).json({ error: "头像上传功能当前已关闭" }); return; }
		const attempt = beginScopedAttempt(req, res, "oidc-avatar", "registration");
		if (!attempt) return;
		loginGate.fail("oidc-avatar", attempt.ip, attempt.account);
		uploadRegistrationAvatar(req, res, next);
	});
}

app.post("/api/uploads/avatar", requireFeature("userCenterEnabled", "用户中心功能当前已关闭"), requireFeature("imageHostingEnabled", "图片上传功能当前已关闭"), loadCommentUser, (req: RequestWithCommentUser, res, next) => {
	if (req.commentUser) { userImageUploadRoute("avatar", true)(req, res, next); return; }
	handlePublicUpload(avatarUpload, "file")(req, res, next);
});
app.post("/api/uploads/avatar/comment-image", requireFeature("commentsEnabled", "评论功能当前已关闭"), requireFeature("imageHostingEnabled", "图片上传功能当前已关闭"), loadCommentUser, (req: RequestWithCommentUser, res, next) => {
	if (req.commentUser) { userImageUploadRoute("comment_image", true)(req, res, next); return; }
	handlePublicUpload(commentImageUpload, "file")(req, res, next);
});
app.post("/api/uploads/comment-image", requireFeature("commentsEnabled", "评论功能当前已关闭"), requireFeature("imageHostingEnabled", "图片上传功能当前已关闭"), loadCommentUser, (req: RequestWithCommentUser, res, next) => {
	if (req.commentUser) { userImageUploadRoute("comment_image", true)(req, res, next); return; }
	handlePublicUpload(commentImageUpload, "file")(req, res, next);
});

app.get("/api/emojis", requireFeature("commentsEnabled", "评论功能当前已关闭"), loadCommentUser, async (req: RequestWithCommentUser, res, next) => {
	try { res.json(await listCommentStickers(req.commentUser?.id ?? null)); } catch (error) { next(error); }
});
app.get("/api/auth/me/stickers", requireFeature("commentsEnabled", "评论功能当前已关闭"), requireFeature("userCenterEnabled", "用户中心功能当前已关闭"), requireCommentUser, async (req: RequestWithCommentUser, res, next) => {
	try { res.json(await listCommentStickers(req.commentUser?.id ?? null)); } catch (error) { next(error); }
});
app.get("/api/user/stickers", requireFeature("commentsEnabled", "评论功能当前已关闭"), requireFeature("userCenterEnabled", "用户中心功能当前已关闭"), requireCommentUser, async (req: RequestWithCommentUser, res, next) => {
	try { res.json(await listCommentStickers(req.commentUser?.id ?? null)); } catch (error) { next(error); }
});
app.post("/api/user/stickers", requireFeature("commentsEnabled", "评论功能当前已关闭"), requireFeature("userCenterEnabled", "用户中心功能当前已关闭"), requireFeature("imageHostingEnabled", "图片上传功能当前已关闭"), requireCommentUser, (req: RequestWithCommentUser, res, next) => {
	stickerUpload.single("file")(req, res, async (error) => {
		if (error) { next(error); return; }
		try {
			if (!req.file || !req.commentUser) { res.status(400).json({ error: "请选择表情图片" }); return; }
			const image = await promoteStoredImage(req.file.path, req.file.filename);
			req.file.filename = image.filename;
			req.file.path = image.path;
			req.file.mimetype = image.mimeType;
			const name = typeof req.body?.name === "string" && req.body.name.trim() ? req.body.name.trim().slice(0, 120) : "我的表情";
			const stored = await savePublicFile({
				filename: req.file.filename,
				localPath: req.file.path,
				mimeType: req.file.mimetype,
			});
			const item = await createUserSticker({ userId: req.commentUser.id, name, imageUrl: stored.url, mimeType: req.file.mimetype, byteSize: req.file.size });
			res.status(201).json(item);
		} catch (uploadError) {
			if (req.file?.path) await unlink(req.file.path).catch(() => undefined);
			next(uploadError);
		}
	});
});

app.get("/api/admin/audit-logs", requireAdmin, async (req, res, next) => {
	try {
		const rawIsAdmin = typeof req.query.isAdmin === "string" ? req.query.isAdmin.trim().toLowerCase() : "";
		const isAdmin = rawIsAdmin === "true" || rawIsAdmin === "1" ? true : rawIsAdmin === "false" || rawIsAdmin === "0" ? false : undefined;
		const viewMode = req.query.viewMode === "ip" ? "ip" : "timeline";
		const actorRole = typeof req.query.actorRole === "string"
			? req.query.actorRole
			: typeof req.query.role === "string" ? req.query.role : undefined;
		res.json(await listAuditLogs({
			page: parsePositiveInteger(req.query.page, 1, 1_000_000),
			limit: parsePositiveInteger(req.query.limit, 50, 200),
			groupLogPreviewLimit: parsePositiveInteger(req.query.groupLogPreviewLimit, 5, 50),
			keyword: queryText(req.query.keyword),
			method: queryText(req.query.method),
			actorRole,
			isAdmin,
			path: queryText(req.query.path),
			viewMode,
		}));
	} catch (error) { next(error); }
});

app.post("/api/admin/audit-logs/clear", requireAdmin, async (_req, res, next) => {
	try {
		const deleted = await clearAuditLogs();
		res.json({ ok: true, deleted });
	} catch (error) { next(error); }
});

app.delete("/api/admin/audit-logs/clear", requireAdmin, async (_req, res, next) => {
	try {
		const deleted = await clearAuditLogs();
		res.json({ ok: true, deleted });
	} catch (error) { next(error); }
});

function databaseErrorCode(error: unknown) {
	if (typeof error !== "object" || error === null || !("code" in error)) return null;
	return String((error as { code?: unknown }).code ?? "") || null;
}

const unavailableDatabaseErrors = new Set([
	"ECONNREFUSED",
	"ECONNRESET",
	"ETIMEDOUT",
	"ENOTFOUND",
	"EAI_AGAIN",
	"PROTOCOL_CONNECTION_LOST",
	"PROTOCOL_ENQUEUE_AFTER_FATAL_ERROR",
	"PROTOCOL_PACKETS_OUT_OF_ORDER",
]);

const conflictingDatabaseErrors = new Set([
	"ER_DUP_ENTRY",
	"ER_NO_REFERENCED_ROW_2",
	"ER_ROW_IS_REFERENCED_2",
	"ER_CHECK_CONSTRAINT_VIOLATED",
]);

const invalidDatabaseValueErrors = new Set([
	"ER_BAD_NULL_ERROR",
	"ER_DATA_TOO_LONG",
	"ER_TRUNCATED_WRONG_VALUE",
	"ER_WARN_DATA_OUT_OF_RANGE",
]);

app.get("/api/health", async (_req, res) => {
	try {
		await pingDatabase();
		res.json({ status: "ok", database: "connected" });
	} catch {
		res.status(503).json({ status: "degraded", database: "unavailable" });
	}
});

app.get(blogSitePath, async (_req, res, next) => {
	try {
		const [summary, categories, tags, announcement] = await Promise.all([siteSummary(), listCategories(), listTags(), getCurrentAnnouncement()]);
		const favicon = typeof summary.site.siteFavicon === "string" ? summary.site.siteFavicon.trim() : "";
		const siteLogo = typeof summary.site.siteLogo === "string" ? summary.site.siteLogo.trim() : "";
		const siteLogoDark = typeof summary.site.siteLogoDark === "string" ? summary.site.siteLogoDark.trim() : "";
		const videoUploadLimit = Number(summary.site.videoUploadMaxSizeMb);
		res.json({
			...summary.site,
			title: summary.site.title ?? "Jayson's Blog",
			subtitle: summary.site.subtitle ?? "Demo site",
			description: summary.site.description ?? "Jayson's Blog 是一个个人博客。",
			hue: summary.site.hue ?? 240,
			siteFavicon: favicon,
			siteLogo,
			siteLogoDark,
			videoUploadMaxSizeMb: Number.isInteger(videoUploadLimit) && videoUploadLimit >= 1 && videoUploadLimit <= 2048 ? videoUploadLimit : 1024,
			videoAutoTranscodeEnabled: summary.site.videoAutoTranscodeEnabled === true,
			runtime: {
				application: applicationMetadata,
				node: process.version,
				platform: process.platform,
				architecture: process.arch,
				startedAt: new Date(Date.now() - process.uptime() * 1000).toISOString(),
			},
			...summary,
			categories,
			tags,
			announcement: {
				content: announcement.content,
				updatedAt: announcement.updatedAt,
				historyId: announcement.historyId,
				displayItems: announcement.displayItems,
			},
		});
	} catch (error) {
		next(error);
	}
});

async function respondAuthorProfile(_req: Request, res: Response, next: NextFunction) {
	try {
		const [author, heatmap] = await Promise.all([getAuthorProfile(), getAuthorProfileActivity()]);
		res.json({ author, heatmap });
	} catch (error) { next(error); }
}

app.get("/api/author-profile", respondAuthorProfile);
app.get("/api/site/author-profile", respondAuthorProfile);

const WALLPAPER_FETCH_TIMEOUT_MS = 12_000;
const WALLPAPER_MAX_BYTES = 12 * 1024 * 1024;
const WALLPAPER_MAX_REDIRECTS = 5;

function isPrivateIpAddress(address: string) {
	const ip = address.toLowerCase();
	if (ip === "::1" || ip === "::" || ip === "0.0.0.0") return true;
	if (ip.startsWith("::ffff:")) return isPrivateIpAddress(ip.slice(7));
	if (ip.startsWith("127.") || ip.startsWith("10.") || ip.startsWith("192.168.") || ip.startsWith("169.254.")) return true;
	if (/^172\.(1[6-9]|2\d|3[0-1])\./u.test(ip)) return true;
	if (ip.startsWith("fc") || ip.startsWith("fd") || ip.startsWith("fe80:")) return true;
	return false;
}

async function assertPublicHttpUrl(value: string) {
	let parsed: URL;
	try { parsed = new URL(value); } catch { throw new Error("壁纸地址无效"); }
	if (parsed.protocol !== "http:" && parsed.protocol !== "https:") throw new Error("壁纸地址无效");
	if (parsed.username || parsed.password) throw new Error("壁纸地址无效");
	const hostname = parsed.hostname.toLowerCase();
	if (!hostname || hostname === "localhost" || hostname.endsWith(".local") || hostname.endsWith(".internal") || hostname.endsWith(".localhost")) {
		throw new Error("壁纸地址不可用");
	}
	const addresses = isIP(hostname) ? [hostname] : (await lookup(hostname, { all: true })).map((item) => item.address);
	if (!addresses.length || addresses.some(isPrivateIpAddress)) throw new Error("壁纸地址不可用");
	return parsed;
}

function sniffImageType(buffer: Buffer) {
	return sniffImageMime(buffer);
}

function wallpaperFilename(url: URL, contentType: string) {
	const raw = decodeURIComponent(url.pathname.split("/").filter(Boolean).pop() || "");
	if (/\.(?:jpe?g|png|gif|webp|avif|bmp)$/iu.test(raw)) return raw.slice(-120);
	if (contentType.includes("png")) return "wallpaper.png";
	if (contentType.includes("webp")) return "wallpaper.webp";
	if (contentType.includes("avif")) return "wallpaper.avif";
	if (contentType.includes("gif")) return "wallpaper.gif";
	return "wallpaper.jpg";
}

async function fetchRemoteWallpaper(initialUrl: string) {
	let current = initialUrl;
	for (let hop = 0; hop <= WALLPAPER_MAX_REDIRECTS; hop++) {
		const url = await assertPublicHttpUrl(current);
		const controller = new AbortController();
		const timeout = setTimeout(() => controller.abort(), WALLPAPER_FETCH_TIMEOUT_MS);
		try {
			const response = await fetch(url, {
				method: "GET",
				redirect: "manual",
				signal: controller.signal,
				headers: { accept: "image/avif,image/webp,image/*,*/*;q=0.8", "user-agent": "JaysonsBlogWallpaper/1.0" },
			});
			if (response.status >= 300 && response.status < 400) {
				const location = response.headers.get("location");
				if (!location) throw new Error("壁纸跳转失败");
				current = new URL(location, url).href;
				continue;
			}
			if (!response.ok) throw new Error("壁纸获取失败");
			const declaredLength = Number(response.headers.get("content-length") || 0);
			if (declaredLength > WALLPAPER_MAX_BYTES) throw new Error("壁纸文件过大");
			const buffer = Buffer.from(await response.arrayBuffer());
			if (buffer.length > WALLPAPER_MAX_BYTES) throw new Error("壁纸文件过大");
			const sniffed = sniffImageType(buffer);
			const reported = (response.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
			const contentType = sniffed || (reported.startsWith("image/") ? reported : "");
			if (!contentType) throw new Error("壁纸不是图片");
			return { buffer, contentType, filename: wallpaperFilename(url, contentType) };
		} finally {
			clearTimeout(timeout);
		}
	}
	throw new Error("壁纸跳转次数过多");
}

app.get("/api/wallpaper", async (_req, res, next) => {
	try {
		const summary = await siteSummary();
		const cover = summary.site.cover && typeof summary.site.cover === "object" && !Array.isArray(summary.site.cover)
			? summary.site.cover as Record<string, unknown>
			: {};
		const mode = cover.mode === "api" || cover.mode === "url" || cover.mode === "upload" ? cover.mode : "";
		const source = String(mode === "api" ? (cover.apiUrl || cover.value || "") : (cover.value || "")).trim();
		if (!source || source.startsWith("/")) {
			res.status(404).json({ error: "当前未使用在线壁纸接口" });
			return;
		}
		const wallpaper = await fetchRemoteWallpaper(source);
		res.setHeader("content-type", wallpaper.contentType);
		res.setHeader("cache-control", "no-store");
		res.setHeader("content-disposition", `inline; filename="${wallpaper.filename.replace(/["\\\r\n]/gu, "")}"`);
		res.send(wallpaper.buffer);
	} catch (error) {
		next(error);
	}
});

const managedPageKeyInput = z.enum(["about", "transfer", "issues"]);
const friendLinkUrlInput = z.string().trim().min(1).max(2000).refine((value) => {
	if (value.startsWith("/")) return true;
	try { return ["http:", "https:"].includes(new URL(value).protocol.toLowerCase()); } catch { return false; }
}, "友情链接地址必须是站内路径或 http(s) 地址");
const friendLinkInput = z.object({
	name: z.string().trim().min(1).max(120),
	url: friendLinkUrlInput,
	logo: friendLinkUrlInput.optional().or(z.literal("")),
	description: z.string().trim().max(500).optional(),
});
const managedPageInput = z.object({
	page: managedPageKeyInput,
	title: z.string().trim().min(1).max(255),
	content: z.string().max(200000),
	friendLinksIntro: z.string().trim().max(500).optional(),
	friendLinks: z.array(friendLinkInput).max(50).optional(),
});

function requestedManagedPage(req: Request) {
	return typeof req.params.page === "string" ? req.params.page : typeof req.query.page === "string" ? req.query.page : typeof req.body?.page === "string" ? req.body.page : "";
}

async function respondManagedPage(req: Request, res: Response, next: NextFunction) {
	try {
		const page = managedPageKeyInput.safeParse(requestedManagedPage(req));
		if (!page.success) { res.status(404).json({ error: "页面不存在" }); return; }
		const item = await getManagedPage(page.data);
		if (!item) { res.status(404).json({ error: "页面不存在" }); return; }
		res.json(item);
	} catch (error) { next(error); }
}

app.get("/api/site/pages/content", respondManagedPage);
app.get("/api/pages/content", respondManagedPage);
app.get("/api/site/pages/:page", respondManagedPage);
app.get("/api/pages/:page", respondManagedPage);

function changelogPublicResponse(item: Awaited<ReturnType<typeof getChangelog>>) {
	if (!item) return null;
	return { ...item, publishedAt: item.date, status: item.published ? "published" : "draft" };
}

app.get("/api/site/changelog", async (req, res, next) => {
	try {
		const limit = parsePositiveInteger(req.query.limit, 100, 200);
		res.json((await listChangelogs({ publishedOnly: true, limit })).map((item) => changelogPublicResponse(item)));
	} catch (error) { next(error); }
});
app.get("/api/changelog", async (req, res, next) => {
	try {
		const limit = parsePositiveInteger(req.query.limit, 100, 200);
		res.json((await listChangelogs({ publishedOnly: true, limit })).map((item) => changelogPublicResponse(item)));
	} catch (error) { next(error); }
});

async function respondFeedbackSettings(_req: Request, res: Response, next: NextFunction) {
	try {
		const setting = await getSiteSetting("feedback");
		const value = isRecord(setting) ? setting : {};
		res.json({ enabled: value.enabled !== false && value.feedbackEnabled !== false, maxFiles: Number(value.maxFiles ?? 2) || 2, maxFileSizeMb: Number(value.maxFileSizeMb ?? 20) || 20 });
	} catch (error) { next(error); }
}
app.get("/api/site/feedback/settings", respondFeedbackSettings);
app.get("/api/feedback/settings", respondFeedbackSettings);

const publicFeedbackInput = z.object({
	category: z.string().trim().min(1).max(32).optional(),
	subject: z.string().trim().min(1).max(160),
	content: z.string().trim().min(1).max(20000),
	contact: z.string().trim().max(254).optional(),
	pageUrl: z.string().trim().max(1024).optional(),
});
async function submitPublicFeedback(req: Request, res: Response, next: NextFunction) {
	try {
		const setting = await getSiteSetting("feedback");
		const value = isRecord(setting) ? setting : {};
		if (value.enabled === false || value.feedbackEnabled === false) { res.status(403).json({ error: "反馈入口当前未开放" }); return; }
		const input = publicFeedbackInput.parse(req.body);
		const item = await createFeedback({ ...input, clientIp: requestClientIp(req), clientUa: (req.header("user-agent") ?? "").slice(0, 512) });
		res.status(201).json({ ok: true, id: item?.id ?? null, item });
	} catch (error) { next(error); }
}
app.post("/api/site/feedback", submitPublicFeedback);
app.post("/api/feedback", submitPublicFeedback);

async function respondAdminManagedPage(req: Request, res: Response, next: NextFunction) {
	try {
		const rawPage = typeof req.query.page === "string" ? req.query.page : undefined;
		if (!rawPage) { res.json(await listManagedPages()); return; }
		const page = managedPageKeyInput.safeParse(rawPage);
		if (!page.success) { res.status(400).json({ error: "页面标识无效" }); return; }
		const item = await getManagedPage(page.data);
		if (!item) { res.status(404).json({ error: "页面不存在" }); return; }
		res.json(item);
	} catch (error) { next(error); }
}

async function saveAdminManagedPage(req: Request, res: Response, next: NextFunction) {
	try {
		const input = managedPageInput.parse({ ...(isRecord(req.body) ? req.body : {}), page: req.body?.page ?? req.query.page });
		const item = await saveManagedPage({
			...input,
			friendLinks: input.friendLinks?.map((link) => ({ ...link, logo: link.logo ?? "", description: link.description ?? "" })),
		});
		if (!item) { res.status(400).json({ error: "页面标识无效" }); return; }
		res.json(item);
	} catch (error) { next(error); }
}

app.get("/api/admin/pages/content", requireAdmin, respondAdminManagedPage);
app.post("/api/admin/pages/content", requireAdmin, saveAdminManagedPage);
app.put("/api/admin/pages/content", requireAdmin, saveAdminManagedPage);

const changelogDateInput = z.union([
	z.string().trim().max(80).refine((value) => !Number.isNaN(Date.parse(value)), "日期格式无效"),
	z.null(),
]).optional();
const adminChangelogInput = z.object({
	slug: z.string().trim().max(180).regex(/^[a-zA-Z0-9][a-zA-Z0-9-]*$/u).optional(),
	title: z.string().trim().min(1).max(255).optional(),
	version: z.string().trim().max(80).optional(),
	publishedAt: changelogDateInput,
	date: changelogDateInput,
	status: z.enum(["draft", "published"]).optional(),
	published: z.boolean().optional(),
	content: z.string().max(200000).optional(),
}).passthrough();

function sqlDate(value: string | null | undefined) {
	if (value === undefined) return undefined;
	if (value === null || value.trim() === "") return null;
	const date = new Date(value);
	if (Number.isNaN(date.getTime())) return null;
	const pad = (part: number) => String(part).padStart(2, "0");
	return String(date.getUTCFullYear()) + "-" + pad(date.getUTCMonth() + 1) + "-" + pad(date.getUTCDate()) + " " + pad(date.getUTCHours()) + ":" + pad(date.getUTCMinutes()) + ":" + pad(date.getUTCSeconds());
}

function changelogSlug(title: string, version: string, provided?: string) {
	const base = (provided ?? (title + "-" + version)).toLowerCase().replace(/[^a-z0-9]+/gu, "-").replace(/^-+|-+$/gu, "");
	return (base || "changelog") + "-" + Date.now().toString(36);
}

function adminChangelogResponse(item: Awaited<ReturnType<typeof getChangelog>>) {
	if (!item) return null;
	return { ...item, date: item.date, published: item.published, publishedAt: item.date, status: item.published ? "published" : "draft" };
}

app.get("/api/admin/changelog", requireAdmin, async (req, res, next) => {
	try {
		const limit = parsePositiveInteger(req.query.limit, 200, 200);
		res.json({ items: (await listChangelogs({ limit })).map(adminChangelogResponse) });
	} catch (error) { next(error); }
});
app.get("/api/admin/changelog/:id", requireAdmin, async (req, res, next) => {
	try {
		const id = Number(req.params.id);
		if (!Number.isSafeInteger(id) || id < 1) { res.status(400).json({ error: "更新日志编号无效" }); return; }
		const item = await getChangelog(id);
		if (!item) { res.status(404).json({ error: "更新日志不存在" }); return; }
		res.json(adminChangelogResponse(item));
	} catch (error) { next(error); }
});
app.post("/api/admin/changelog", requireAdmin, async (req, res, next) => {
	try {
		const input = adminChangelogInput.parse(req.body);
		if (!input.title?.trim() || input.content === undefined) { res.status(400).json({ error: "标题和正文不能为空" }); return; }
		const published = input.published ?? input.status === "published";
		const item = await createChangelog({ slug: changelogSlug(input.title, input.version ?? "", input.slug), title: input.title, version: input.version ?? "", date: sqlDate(input.publishedAt ?? input.date), published, content: input.content });
		res.status(201).json(adminChangelogResponse(item));
	} catch (error) { next(error); }
});
async function updateAdminChangelog(req: Request, res: Response, next: NextFunction) {
	try {
		const id = Number(req.params.id);
		if (!Number.isSafeInteger(id) || id < 1) { res.status(400).json({ error: "更新日志编号无效" }); return; }
		const input = adminChangelogInput.parse(req.body);
		const item = await updateChangelog(id, { slug: input.slug, title: input.title, version: input.version, date: sqlDate(input.publishedAt ?? input.date), published: input.published ?? (input.status === undefined ? undefined : input.status === "published"), content: input.content });
		if (!item) { res.status(404).json({ error: "更新日志不存在" }); return; }
		res.json(adminChangelogResponse(item));
	} catch (error) { next(error); }
}
app.put("/api/admin/changelog/:id", requireAdmin, updateAdminChangelog);
app.patch("/api/admin/changelog/:id", requireAdmin, updateAdminChangelog);
app.delete("/api/admin/changelog/:id", requireAdmin, async (req, res, next) => {
	try {
		const id = Number(req.params.id);
		if (!Number.isSafeInteger(id) || id < 1) { res.status(400).json({ error: "更新日志编号无效" }); return; }
		res.status(await deleteChangelog(id) ? 204 : 404).end();
	} catch (error) { next(error); }
});

app.get("/api/admin/feedback", requireAdmin, async (req, res, next) => {
	try {
		const status = typeof req.query.status === "string" ? z.enum(["open", "processing", "resolved"]).parse(req.query.status) : undefined;
		res.json(await listAdminFeedback({ page: parsePositiveInteger(req.query.page, 1, 100000), limit: parsePositiveInteger(req.query.limit, 20, 100), status, keyword: queryText(req.query.keyword) }));
	} catch (error) { next(error); }
});
app.get("/api/admin/feedback/:id", requireAdmin, async (req, res, next) => {
	try {
		const id = Number(req.params.id);
		if (!Number.isSafeInteger(id) || id < 1) { res.status(400).json({ error: "反馈编号无效" }); return; }
		const item = await getFeedback(id);
		if (!item) { res.status(404).json({ error: "反馈不存在" }); return; }
		res.json(item);
	} catch (error) { next(error); }
});
const feedbackStatusInput = z.object({ status: z.enum(["open", "processing", "resolved"]) });
async function updateAdminFeedback(req: Request, res: Response, next: NextFunction) {
	try {
		const id = Number(req.params.id);
		if (!Number.isSafeInteger(id) || id < 1) { res.status(400).json({ error: "反馈编号无效" }); return; }
		const item = await updateFeedbackStatus(id, feedbackStatusInput.parse(req.body).status);
		if (!item) { res.status(404).json({ error: "反馈不存在" }); return; }
		res.json(item);
	} catch (error) { next(error); }
}
app.patch("/api/admin/feedback/:id", requireAdmin, updateAdminFeedback);
app.put("/api/admin/feedback/:id", requireAdmin, updateAdminFeedback);
app.delete("/api/admin/feedback/:id", requireAdmin, async (req, res, next) => {
	try {
		const id = Number(req.params.id);
		if (!Number.isSafeInteger(id) || id < 1) { res.status(400).json({ error: "反馈编号无效" }); return; }
		res.status(await deleteFeedback(id) ? 204 : 404).end();
	} catch (error) { next(error); }
});

// =============================================================================
// 知识库「直接开通」申请审核
// =============================================================================

app.get("/api/admin/kb-applications", requireAdmin, async (req, res, next) => {
	try {
		const rawStatus = typeof req.query.status === "string" ? req.query.status : "";
		const status = ["pending", "approved", "rejected"].includes(rawStatus)
			? rawStatus as "pending" | "approved" | "rejected"
			: undefined;
		const page = Math.max(1, Number(req.query.page) || 1);
		const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 20));
		res.json(await listOpenApplications({ status, page, limit }));
	} catch (error) { next(error); }
});

app.patch("/api/admin/kb-applications/:id", requireAdmin, async (req, res, next) => {
	try {
		const input = z.object({
			status: z.enum(["approved", "rejected"]),
			adminNote: z.string().trim().max(500).optional().nullable(),
		}).parse(req.body);
		const admin = (req as RequestWithAdmin).adminUser;
		const item = await reviewOpenApplication({
			id: Number(req.params.id),
			adminId: admin?.id ?? null,
			status: input.status,
			adminNote: input.adminNote?.trim() ? input.adminNote.trim() : null,
		});
		res.json(item);
	} catch (error) { next(error); }
});

app.get("/api/posts", async (req, res, next) => {
	try {
		const page = parsePositiveInteger(req.query.page, 1, 100000);
		const pageSize = parsePositiveInteger(req.query.pageSize, 10, 50);
		const category = typeof req.query.category === "string" ? req.query.category : undefined;
		const tag = typeof req.query.tag === "string" ? req.query.tag : undefined;
		const query = typeof req.query.q === "string" ? req.query.q.trim().slice(0, 100) : undefined;
		res.json(await listPosts({ page, pageSize, category, tag, query }));
	} catch (error) {
		next(error);
	}
});

async function isRequestAdmin(req: Request): Promise<boolean> {
	const token = req.header("authorization")?.replace(/^Bearer\s+/iu, "").trim() ?? "";
	if (config.adminToken && token === config.adminToken) return true;
	if (token) {
		try {
			const user = await getAdminSession(token);
			if (user?.isActive) return true;
		} catch {
			// ignore
		}
	}
	return false;
}

async function extractPostClientIdentifiers(req: Request): Promise<Array<{ type: "user" | "ip"; id: string }>> {
	const list: Array<{ type: "user" | "ip"; id: string }> = [];
	const token = req.header("authorization")?.replace(/^Bearer\s+/iu, "").trim() ?? "";
	if (token) {
		try {
			const commentUser = await getCommentSession(token);
			if (commentUser?.id) {
				list.push({ type: "user", id: String(commentUser.id) });
			}
		} catch {
			// ignore
		}
	}
	const ip = requestClientIp(req);
	if (ip) {
		list.push({ type: "ip", id: ip });
	}
	return list;
}

app.get("/api/posts/:slug", async (req, res, next) => {
	try {
		const slug = String(req.params.slug ?? "").trim();
		const post = await getPostBySlug(slug, false);
		if (!post) {
			res.status(404).json({ error: "Post not found" });
			return;
		}
		const isAdmin = await isRequestAdmin(req);
		const clientIdentifiers = await extractPostClientIdentifiers(req);
		const currentClientViews = await getPostClientViewCount(post.id, clientIdentifiers);
		const clientLimitEnabled = Boolean(post.limitViewsPerClient && post.maxViewsPerClient && post.maxViewsPerClient > 0);

		if (!isAdmin && clientLimitEnabled && currentClientViews >= post.maxViewsPerClient!) {
			res.status(403).json({
				error: `您已达到该文章的单IP/账号最大查看次数限制（已查看 ${currentClientViews} 次）`,
				clientLimitReached: true,
				clientViewCount: currentClientViews,
				maxViewsPerClient: post.maxViewsPerClient,
			});
			return;
		}

		if (post.accessPasswordHash) {
			const grants = accessGrantsFromRequest(req.header("cookie"), req.header("x-access-grant"), typeof req.query.grant === "string" ? req.query.grant : undefined);
			const unlocked = grants.some((grant) => readAccessGrant(grant, `post:${post.id}`, post.accessPasswordHash!));
			if (unlocked) {
				const recordedViews = isAdmin ? currentClientViews : await recordPostClientView(post.id, clientIdentifiers);
				await pool.execute("UPDATE posts SET views = views + 1 WHERE id = ?", [post.id]);
				post.views += 1;
				const { accessPasswordHash: _hash, ...safePost } = post;
				res.json({
					...safePost,
					locked: false,
					hasAccessPassword: true,
					clientViewCount: recordedViews,
					remainingClientViews: clientLimitEnabled ? Math.max(0, post.maxViewsPerClient! - recordedViews) : null,
				});
				return;
			}
			const cooldown = await checkAccessCooldown(`post:${post.id}`, req);
			const { content: _content, accessPasswordHash: _hash, ...safePost } = post;
			res.json({
				...safePost,
				content: "",
				locked: true,
				hasAccessPassword: true,
				passwordHint: post.accessPasswordHint || undefined,
				clientViewCount: currentClientViews,
				remainingClientViews: clientLimitEnabled ? Math.max(0, post.maxViewsPerClient! - currentClientViews) : null,
				inCooldown: !cooldown.allowed,
				remainingAttempts: cooldown.remainingAttempts,
				cooldownSeconds: cooldown.cooldownSeconds,
				lockedUntil: cooldown.lockedUntil,
			});
			return;
		}

		const recordedViews = isAdmin ? currentClientViews : await recordPostClientView(post.id, clientIdentifiers);
		await pool.execute("UPDATE posts SET views = views + 1 WHERE id = ?", [post.id]);
		post.views += 1;
		const { accessPasswordHash: _hash, ...safePost } = post;
		res.json({
			...safePost,
			locked: false,
			hasAccessPassword: false,
			clientViewCount: recordedViews,
			remainingClientViews: clientLimitEnabled ? Math.max(0, post.maxViewsPerClient! - recordedViews) : null,
		});
	} catch (error) {
		next(error);
	}
});

app.post("/api/posts/:slug/unlock", async (req, res, next) => {
	try {
		const slug = String(req.params.slug ?? "").trim();
		const post = await getPostBySlug(slug, false);
		if (!post) {
			res.status(404).json({ error: "Post not found" });
			return;
		}
		const isAdmin = await isRequestAdmin(req);
		const clientIdentifiers = await extractPostClientIdentifiers(req);
		const currentClientViews = await getPostClientViewCount(post.id, clientIdentifiers);
		const clientLimitEnabled = Boolean(post.limitViewsPerClient && post.maxViewsPerClient && post.maxViewsPerClient > 0);

		if (!isAdmin && clientLimitEnabled && currentClientViews >= post.maxViewsPerClient!) {
			res.status(403).json({
				error: `您已达到该文章的单IP/账号最大查看次数限制（已查看 ${currentClientViews} 次）`,
				clientLimitReached: true,
				clientViewCount: currentClientViews,
				maxViewsPerClient: post.maxViewsPerClient,
			});
			return;
		}

		if (!post.accessPasswordHash) {
			const recordedViews = isAdmin ? currentClientViews : await recordPostClientView(post.id, clientIdentifiers);
			const { accessPasswordHash: _hash, ...safePost } = post;
			res.json({
				...safePost,
				locked: false,
				hasAccessPassword: false,
				clientViewCount: recordedViews,
				remainingClientViews: clientLimitEnabled ? Math.max(0, post.maxViewsPerClient! - recordedViews) : null,
			});
			return;
		}

		const grant = await verifyAndApplyAccessPassword(`post:${post.id}`, req.body?.password, post.accessPasswordHash, req);
		const recordedViews = isAdmin ? currentClientViews : await recordPostClientView(post.id, clientIdentifiers);
		await pool.execute("UPDATE posts SET views = views + 1 WHERE id = ?", [post.id]);
		post.views += 1;
		const { accessPasswordHash: _hash, ...safePost } = post;
		res.json({
			...safePost,
			locked: false,
			hasAccessPassword: true,
			accessGrant: grant,
			clientViewCount: recordedViews,
			remainingClientViews: clientLimitEnabled ? Math.max(0, post.maxViewsPerClient! - recordedViews) : null,
		});
	} catch (error) {
		next(error);
	}
});

app.get("/api/categories", async (_req, res, next) => {
	try {
		res.json(await listCategories());
	} catch (error) {
		next(error);
	}
});

app.get("/api/tags", async (_req, res, next) => {
	try {
		res.json(await listTags());
	} catch (error) {
		next(error);
	}
});

app.get("/api/archive", async (_req, res, next) => {
	try {
		res.json(await archivePosts());
	} catch (error) {
		next(error);
	}
});

app.get("/api/dynamics", async (_req, res, next) => {
	try {
		const { dynamics } = await siteSummary();
		res.json(dynamics);
	} catch (error) {
		next(error);
	}
});

app.get("/api/allPostMeta.json", async (_req, res, next) => {
	try {
		const posts = await listPosts({ page: 1, pageSize: 50 });
		res.json(posts.items);
	} catch (error) {
		next(error);
	}
});

app.get("/api/rss.xml", async (_req, res, next) => {
	try {
		const [posts, summary] = await Promise.all([listPosts({ page: 1, pageSize: 50 }), siteSummary()]);
		const escapeXml = (value: string) => value.replace(/&/gu, "&amp;").replace(/</gu, "&lt;").replace(/>/gu, "&gt;").replace(/"/gu, "&quot;").replace(/'/gu, "&apos;");
		const siteOrigin = config.clientOrigin.split(",")[0].trim().replace(/\/+$/u, "");
		const channelTitle = typeof summary.site.title === "string" && summary.site.title.trim() ? summary.site.title.trim() : "Jayson's Blog";
		const channelDescription = typeof summary.site.description === "string" && summary.site.description.trim() ? summary.site.description.trim() : channelTitle;
		const items = posts.items.map((post) => `<item><title>${escapeXml(post.title)}</title><link>${siteOrigin}/posts/${post.slug}</link><description>${escapeXml(post.excerpt)}</description><pubDate>${post.publishedAt ?? ""}</pubDate><guid>${post.slug}</guid></item>`).join("");
		res.type("application/rss+xml").send(`<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>${escapeXml(channelTitle)}</title><link>${siteOrigin}/</link><description>${escapeXml(channelDescription)}</description>${items}</channel></rss>`);
	} catch (error) {
		next(error);
	}
});

app.get("/api/posts/:postId/comments", requireFeature("commentsEnabled", "评论功能当前已关闭"), async (req, res, next) => {
	try {
		const postId = Number(req.params.postId);
		if (!Number.isInteger(postId) || postId < 1) {
			res.status(400).json({ error: "Invalid post id" });
			return;
		}
		res.json(await getComments(postId));
	} catch (error) {
		next(error);
	}
});

const commentInput = z.object({
	postId: z.coerce.number().int().positive(),
	authorName: z.string().trim().min(1).max(120).optional(),
	authorEmail: z.string().email().max(190).optional().nullable(),
	avatar: z.string().trim().max(512).optional().nullable(),
	body: z.string().trim().min(1).max(20000),
	parentId: z.coerce.number().int().positive().optional().nullable(),
	images: z.array(z.string().trim().min(1).max(2000).refine((value) => /^(?:https?:|\/api\/uploads\/|\/api\/public\/resources\/[A-Za-z0-9_-]{20,80}$)/iu.test(value), "Unsupported image URL")).max(3).optional(),
	stickerId: z.coerce.number().int().positive().optional().nullable(),
	personalStickerId: z.coerce.number().int().positive().optional().nullable(),
});

app.post("/api/comments", requireFeature("commentsEnabled", "评论功能当前已关闭"), loadCommentUser, async (req: RequestWithCommentUser, res, next) => {
	try {
		const settings = await getCommentSettings();
		if (!settings.commentsEnabled) { res.status(403).json({ error: "评论功能当前已关闭" }); return; }
		const input = commentInput.parse(req.body);
		if (!req.commentUser && !settings.allowAnonymous) { res.status(401).json({ error: "请登录后发表评论" }); return; }
		const ua = req.header("user-agent") ?? "";
		const user = req.commentUser;
		const clientIp = requestClientIp(req);
		const ipLocation = await locateIp(clientIp);
		const id = await createComment({
			postId: input.postId,
			userId: user?.id,
			authorName: user?.nickname ?? input.authorName ?? "匿名用户",
			authorEmail: user?.email ?? input.authorEmail ?? undefined,
			authorAvatar: user?.avatar ?? input.avatar ?? undefined,
			body: input.body,
			parentId: input.parentId,
			images: input.images,
			clientIp,
			ipLocation: ipLocation.type === "unknown" || ipLocation.type === "invalid" ? "" : ipLocation.label,
			clientBrowser: requestClientBrowser(ua),
			clientOs: requestClientOs(ua),
			clientDevice: requestClientDevice(ua),
			clientUa: ua.slice(0, 512),
			status: settings.commentModerationEnabled ? "pending" : "approved",
			isAdmin: user?.isAdmin,
			stickerId: input.stickerId,
			personalStickerId: input.personalStickerId,
		});
		res.status(201).json({ id, status: settings.commentModerationEnabled ? "pending" : "approved" });
	} catch (error) {
		next(error);
	}
});

app.post("/api/uploads/comment-images", requireFeature("commentsEnabled", "评论功能当前已关闭"), requireFeature("imageHostingEnabled", "图片上传功能当前已关闭"), (req, res, next) => {
	commentImageUpload.array("files", 3)(req, res, async (error) => {
		if (error) { next(error); return; }
		const files = (req.files as Express.Multer.File[] | undefined) ?? [];
		if (!files.length) { res.status(400).json({ error: "请选择图片" }); return; }
		try {
			const items = await Promise.all(files.map(async (file) => {
				const image = await promoteStoredImage(file.path, file.filename);
				file.filename = image.filename;
				file.path = image.path;
				file.mimetype = image.mimeType;
				const stored = await savePublicFile({
					filename: file.filename,
					localPath: file.path,
					mimeType: file.mimetype,
				});
				return uploadResponse(file, stored.url);
			}));
			res.status(201).json({ items });
		} catch (err) {
			await Promise.all(files.map((f) => unlink(f.path).catch(() => undefined)));
			next(err);
		}
	});
});

const postInput = z.object({
	slug: z.string().trim().regex(/^[a-z0-9][a-z0-9/-]*$/u).max(180),
	filename: z.string().trim().max(255).nullable().optional(),
	title: z.string().trim().min(1).max(255),
	excerpt: z.string().trim().min(1).max(5000),
	content: z.string().trim().min(1),
	cover: z.string().trim().max(500).nullable().optional(),
	topImage: z.string().trim().max(500).nullable().optional(),
	categorySlug: z.string().trim().max(100).nullable().optional(),
	categoryName: z.string().trim().max(80).nullable().optional(),
	categoryNames: z.preprocess((value) => typeof value === "string" ? value.split(/[,，]/u) : value, z.array(z.string().trim().max(80)).max(24)).optional(),
	tagSlugs: z.array(z.string().trim().max(100)).max(12).optional(),
	tagNames: z.preprocess((value) => typeof value === "string" ? value.split(/[,，]/u) : value, z.array(z.string().trim().max(80)).max(12)).optional(),
	publishedAt: z.string().datetime({ offset: true }).nullable().optional(),
	pinned: z.boolean().optional(),
	status: z.enum(["draft", "published"]).optional(),
	accessPassword: z.string().max(64).nullable().optional(),
	accessPasswordHint: z.string().max(40).nullable().optional(),
	clearAccessPassword: z.boolean().optional(),
	limitViewsPerClient: z.boolean().optional(),
	maxViewsPerClient: z.number().int().min(1).nullable().optional(),
});

const taxonomyInput = z.object({
	name: z.string().trim().min(1).max(80),
	slug: z.string().trim().regex(/^[a-z0-9][a-z0-9-]*$/u).max(100),
});
const categoryInput = taxonomyInput.extend({ description: z.string().trim().max(255).optional() });
const dynamicInput = z.object({
	body: z.string().trim().min(1).max(10000),
	images: z.array(z.string().trim().min(1).max(2000).refine((value) => /^(?:https?:|\/)/iu.test(value), "Unsupported image URL")).max(9).optional(),
	publishedAt: z.string().datetime({ offset: true }).optional(),
});
const announcementContent = z.string().trim().min(1).max(20000);
const currentAnnouncementContent = z.string().trim().max(20000);
const announcementDate = z.string().trim().max(80).datetime({ offset: true });
const announcementInput = z.object({ content: announcementContent, publishedAt: announcementDate.optional().nullable() });
const currentAnnouncementInput = z.object({ content: currentAnnouncementContent, publishedAt: announcementDate.optional().nullable() });
const announcementDisplayInput = z.object({ isVisible: z.boolean().optional(), isPinned: z.boolean().optional(), sortOrder: z.number().int().min(-100000).max(100000).optional() });

app.post("/api/admin/posts", requireAdmin, async (req, res, next) => {
	try {
		const raw = postInput.parse(req.body);
		const accessPassword = parseAccessPassword(raw.accessPassword);
		const accessPasswordHint = parseAccessPasswordHint(raw.accessPasswordHint);
		const id = await createPost({ ...raw, accessPassword, accessPasswordHint });
		res.status(201).json({ id });
	} catch (error) {
		next(error);
	}
});

app.get("/api/admin/posts", requireAdmin, async (req, res, next) => {
	try {
		const page = parsePositiveInteger(req.query.page, 1, 100000);
		const pageSize = parsePositiveInteger(req.query.pageSize, 20, 100);
		const status = typeof req.query.status === "string" ? req.query.status : undefined;
		const query = typeof req.query.q === "string" ? req.query.q.trim().slice(0, 100) : undefined;
		res.json(await listAdminPosts({ page, pageSize, status, query }));
	} catch (error) { next(error); }
});

app.get("/api/admin/posts/:id", requireAdmin, async (req, res, next) => {
	try {
		const id = Number(req.params.id);
		if (!Number.isInteger(id) || id < 1) { res.status(400).json({ error: "Invalid post id" }); return; }
		const post = await getAdminPost(id);
		if (!post) { res.status(404).json({ error: "Post not found" }); return; }
		res.json(post);
	} catch (error) { next(error); }
});

app.put("/api/admin/posts/:id", requireAdmin, async (req, res, next) => {
	try {
		const id = Number(req.params.id);
		if (!Number.isInteger(id) || id < 1) { res.status(400).json({ error: "Invalid post id" }); return; }
		const raw = postInput.parse(req.body);
		const accessPassword = raw.clearAccessPassword && !raw.accessPassword ? null : parseAccessPassword(raw.accessPassword);
		const accessPasswordHint = raw.accessPasswordHint !== undefined ? parseAccessPasswordHint(raw.accessPasswordHint) : undefined;
		const post = await updatePost(id, { ...raw, accessPassword, accessPasswordHint, clearAccessPassword: raw.clearAccessPassword });
		if (!post) { res.status(404).json({ error: "Post not found" }); return; }
		res.json(post);
	} catch (error) { next(error); }
});

app.delete("/api/admin/posts/:id", requireAdmin, async (req, res, next) => {
	try {
		const id = Number(req.params.id);
		if (!Number.isInteger(id) || id < 1) {
			res.status(400).json({ error: "Invalid post id" });
			return;
		}
		const deleted = await deletePost(id);
		res.status(deleted ? 204 : 404).end();
	} catch (error) {
		next(error);
	}
});

app.get("/api/admin/taxonomy", requireAdmin, async (_req, res, next) => {
	try { res.json({ categories: await listAllCategories(), tags: await listAllTags() }); } catch (error) { next(error); }
});
app.post("/api/admin/categories", requireAdmin, async (req, res, next) => {
	try { res.status(201).json({ id: await createCategory(categoryInput.parse(req.body)) }); } catch (error) { next(error); }
});
app.put("/api/admin/categories/:id", requireAdmin, async (req, res, next) => {
	try { const ok = await updateCategory(Number(req.params.id), categoryInput.parse(req.body)); res.status(ok ? 204 : 404).end(); } catch (error) { next(error); }
});
app.delete("/api/admin/categories/:id", requireAdmin, async (req, res, next) => {
	try { const ok = await deleteCategory(Number(req.params.id)); res.status(ok ? 204 : 404).end(); } catch (error) { next(error); }
});
app.post("/api/admin/tags", requireAdmin, async (req, res, next) => {
	try { res.status(201).json({ id: await createTag(taxonomyInput.parse(req.body)) }); } catch (error) { next(error); }
});
app.put("/api/admin/tags/:id", requireAdmin, async (req, res, next) => {
	try { const ok = await updateTag(Number(req.params.id), taxonomyInput.parse(req.body)); res.status(ok ? 204 : 404).end(); } catch (error) { next(error); }
});
app.delete("/api/admin/tags/:id", requireAdmin, async (req, res, next) => {
	try { const ok = await deleteTag(Number(req.params.id)); res.status(ok ? 204 : 404).end(); } catch (error) { next(error); }
});

app.get("/api/admin/dynamics", requireAdmin, async (_req, res, next) => {
	try { res.json(await listAllDynamics()); } catch (error) { next(error); }
});
app.post("/api/admin/dynamics", requireAdmin, async (req, res, next) => {
	try { res.status(201).json({ id: await createDynamic(dynamicInput.parse(req.body)) }); } catch (error) { next(error); }
});
app.put("/api/admin/dynamics/:id", requireAdmin, async (req, res, next) => {
	try { const ok = await updateDynamic(Number(req.params.id), dynamicInput.parse(req.body)); res.status(ok ? 204 : 404).end(); } catch (error) { next(error); }
});
app.delete("/api/admin/dynamics/:id", requireAdmin, async (req, res, next) => {
	try { const ok = await deleteDynamic(Number(req.params.id)); res.status(ok ? 204 : 404).end(); } catch (error) { next(error); }
});

app.get("/api/admin/comments", requireAdmin, async (req, res, next) => {
	try { res.json(await listAdminComments(typeof req.query.status === "string" ? req.query.status : undefined)); } catch (error) { next(error); }
});

// Comment system administration is kept separate from the site presentation
// settings so a deployment can turn moderation and mail notifications on
// without changing the public site payload.
const adminCommentSettingsInput = z.object({
	commentsEnabled: z.boolean().optional(),
	commentRegistrationEnabled: z.boolean().optional(),
	commentModerationEnabled: z.boolean().optional(),
	allowAnonymous: z.boolean().optional(),
	emailRegistrationEnabled: z.boolean().optional(),
	avatarPresets: z.array(z.string().trim().min(1).max(512)).max(100).optional(),
	smtpHost: z.string().trim().max(255).optional(),
	smtpPort: z.coerce.number().int().min(1).max(65535).optional(),
	smtpSecure: z.boolean().optional(),
	smtpUsername: z.string().trim().max(255).optional(),
	smtpPassword: z.string().max(255).optional(),
	senderEmail: z.union([z.string().trim().email().max(190), z.literal("")]).optional(),
	senderName: z.string().trim().max(120).optional(),
	notificationEmails: z.union([z.array(z.string().trim().email().max(190)).max(30), z.string().max(4000)]).optional(),
	notifyNewUser: z.boolean().optional(),
	notifyNewComment: z.boolean().optional(),
	notifyPendingComment: z.boolean().optional(),
}).passthrough();

function normalizeNotificationEmails(value: unknown) {
	const values = Array.isArray(value) ? value : typeof value === "string" ? value.split(/[;,\n]/u) : [];
	return values.map((item) => String(item).trim().toLowerCase()).filter(Boolean).slice(0, 30);
}

function publicCommentSettings(value: Record<string, unknown>, basic: unknown) {
	const safe = { ...value };
	delete safe.smtpPassword;
	return { ...safe, ...(basic && typeof basic === "object" ? basic : {}), smtpPassword: "", notificationEmails: normalizeNotificationEmails(value.notificationEmails) };
}

app.get("/api/admin/comment-settings", requireAdmin, async (_req, res, next) => {
	try {
		const [stored, basic] = await Promise.all([getSiteSetting("comments"), getCommentSettings()]);
		const value = stored && typeof stored === "object" ? stored as Record<string, unknown> : {};
		res.json(publicCommentSettings(value, basic));
	} catch (error) { next(error); }
});

const featureSettingsInput = z.object({
	commentsEnabled: z.boolean().optional(),
	registrationEnabled: z.boolean().optional(),
	loginEnabled: z.boolean().optional(),
	imageHostingEnabled: z.boolean().optional(),
	clipboardEnabled: z.boolean().optional(),
	userCenterEnabled: z.boolean().optional(),
	publicResourcesEnabled: z.boolean().optional(),
	compilerEnabled: z.boolean().optional(),
	gamesEnabled: z.boolean().optional(),
	webdavEnabled: z.boolean().optional(),
	githubAccelEnabled: z.boolean().optional(),
}).strict();

app.get("/api/admin/features", requireAdmin, async (_req, res, next) => {
	try {
		res.json(await getFeatureSettings());
	} catch (error) {
		next(error);
	}
});

async function saveAdminFeatures(req: Request, res: Response, next: NextFunction) {
	try {
		const patch = featureSettingsInput.parse(req.body);
		const value = { ...await getFeatureSettings(), ...patch };
		await saveSiteSetting("features", value);
		res.json(normalizeFeatureSettings(value));
	} catch (error) {
		next(error);
	}
}

app.patch("/api/admin/features", requireAdmin, saveAdminFeatures);
app.put("/api/admin/features", requireAdmin, saveAdminFeatures);

app.get("/api/admin/settings/comments", requireAdmin, async (_req, res, next) => {
	try {
		const [stored, basic] = await Promise.all([getSiteSetting("comments"), getCommentSettings()]);
		const value = stored && typeof stored === "object" ? stored as Record<string, unknown> : {};
		res.json(publicCommentSettings(value, basic));
	} catch (error) { next(error); }
});
async function saveAdminCommentSettings(req: Request, res: Response, next: NextFunction) {
	try {
		const patch = adminCommentSettingsInput.parse(req.body);
		const existingValue = await getSiteSetting("comments");
		const existing = existingValue && typeof existingValue === "object" ? existingValue as Record<string, unknown> : {};
		const value: Record<string, unknown> = { ...existing, ...patch };
		if (patch.notificationEmails !== undefined) value.notificationEmails = normalizeNotificationEmails(patch.notificationEmails);
		// An empty password from the UI means “keep the current secret”.
		if (patch.smtpPassword === "" && typeof existing.smtpPassword === "string" && existing.smtpPassword) value.smtpPassword = existing.smtpPassword;
		await saveSiteSetting("comments", value);
		res.json(publicCommentSettings(value, await getCommentSettings()));
	} catch (error) { next(error); }
}
app.put("/api/admin/comment-settings", requireAdmin, saveAdminCommentSettings);
app.put("/api/admin/settings/comments", requireAdmin, saveAdminCommentSettings);

const adminCommentUserBaseInput = z.object({
	username: z.string().trim().min(3).max(64).regex(/^[a-zA-Z0-9_.-]+$/u).optional(),
	account: z.string().trim().min(3).max(64).regex(/^[a-zA-Z0-9_.-]+$/u).optional(),
	nickname: z.string().trim().min(1).max(120),
	email: z.union([z.string().trim().email().max(190), z.literal(""), z.null()]).optional(),
	avatar: z.union([z.string().trim().max(512).regex(/^(?:https?:\/\/|\/)/iu), z.literal(""), z.null()]).optional(),
	password: z.string().min(USER_PASSWORD_MIN_LENGTH).max(200).optional(),
	isActive: z.boolean().optional(),
	role: z.string().trim().max(40).optional(),
	isAdmin: z.boolean().optional(),
	storageLocation: z.enum(["server", "cloudflare"]).nullable().optional(),
});
const adminCommentUserInput = adminCommentUserBaseInput.refine((value) => Boolean(value.username?.trim() || value.account?.trim()), { message: "请输入用户账号", path: ["username"] });
const adminCommentUserUpdateInput = z.object({
	username: z.string().trim().min(3).max(64).regex(/^[a-zA-Z0-9_.-]+$/u).optional(),
	account: z.string().trim().min(3).max(64).regex(/^[a-zA-Z0-9_.-]+$/u).optional(),
	nickname: z.string().trim().min(1).max(120).optional(),
	email: z.union([z.string().trim().email().max(190), z.literal(""), z.null()]).optional(),
	avatar: z.union([z.string().trim().max(512).regex(/^(?:https?:\/\/|\/)/iu), z.literal(""), z.null()]).optional(),
	password: z.string().min(USER_PASSWORD_MIN_LENGTH).max(200).optional(),
	isActive: z.boolean().optional(),
	role: z.string().trim().max(40).optional(),
	isAdmin: z.boolean().optional(),
	storageLocation: z.enum(["server", "cloudflare"]).nullable().optional(),
});
const adminCommentUserCreateInput = adminCommentUserBaseInput.extend({ password: z.string().min(USER_PASSWORD_MIN_LENGTH).max(200) }).refine((value) => Boolean(value.username?.trim() || value.account?.trim()), { message: "请输入用户账号", path: ["username"] });
const adminCommentPasswordInput = z.object({ password: z.string().min(USER_PASSWORD_MIN_LENGTH).max(200) });
function parseCommentUserId(value: string) { const id = Number(value); return Number.isSafeInteger(id) && id > 0 ? id : null; }
function commentUserAccount(input: { username?: string; account?: string }) { return (input.account ?? input.username ?? "").trim(); }
function commentUserIsAdmin(input: { role?: string; isAdmin?: boolean }) { return input.isAdmin ?? (input.role === "admin" || input.role === "moderator"); }
app.get("/api/admin/users", requireAdmin, async (_req, res, next) => { try { res.json(await listAdminCommentUsers()); } catch (error) { next(error); } });
app.get("/api/admin/comment-users", requireAdmin, async (_req, res, next) => { try { res.json(await listAdminCommentUsers()); } catch (error) { next(error); } });
app.post("/api/admin/users", requireAdmin, async (req, res, next) => {
	try {
		const input = adminCommentUserCreateInput.parse(req.body);
		const user = await registerCommentUser({ account: commentUserAccount(input), nickname: input.nickname, password: input.password, email: input.email, avatar: input.avatar, avatarSource: input.avatar ? "url" : "preset", registrationIp: requestClientIp(req) });
		if (commentUserIsAdmin(input)) await updateCommentUser(user.id, { isAdmin: true });
		res.status(201).json({ id: user.id });
	} catch (error) { next(error); }
});
app.post("/api/admin/comment-users", requireAdmin, async (req, res, next) => {
	try {
		const input = adminCommentUserCreateInput.parse(req.body);
		const user = await registerCommentUser({ account: commentUserAccount(input), nickname: input.nickname, password: input.password, email: input.email, avatar: input.avatar, avatarSource: input.avatar ? "url" : "preset", registrationIp: requestClientIp(req) });
		if (commentUserIsAdmin(input)) await updateCommentUser(user.id, { isAdmin: true });
		res.status(201).json({ id: user.id });
	} catch (error) { next(error); }
});
async function updateCommentUserRoute(req: Request, res: Response, next: NextFunction) {
	try {
		const id = parseCommentUserId(String(req.params.id)); if (!id) { res.status(400).json({ error: "用户编号无效" }); return; }
		const input = adminCommentUserUpdateInput.parse(req.body);
		const patch: Parameters<typeof updateCommentUser>[1] = {};
		if (input.account !== undefined || input.username !== undefined) patch.account = input.account ?? input.username;
		if (input.nickname !== undefined) patch.nickname = input.nickname;
		if (input.email !== undefined) patch.email = input.email;
		if (input.avatar !== undefined) patch.avatar = input.avatar;
		if (input.password !== undefined) patch.password = input.password;
		if (input.isActive !== undefined) patch.isActive = input.isActive;
		if (input.isAdmin !== undefined || input.role !== undefined) patch.isAdmin = commentUserIsAdmin(input);
		if (input.storageLocation !== undefined) patch.storageLocation = input.storageLocation;
		const ok = await updateCommentUser(id, patch);
		res.status(ok ? 204 : 404).end();
	} catch (error) { next(error); }
}
const adminKnowledgeGrantInput = z.object({ enabled: z.boolean() });
async function setCommentUserKnowledgeRoute(req: RequestWithAdmin, res: Response, next: NextFunction) {
	try {
		const id = parseCommentUserId(String(req.params.id));
		if (!id) { res.status(400).json({ error: "用户编号无效" }); return; }
		const { enabled } = adminKnowledgeGrantInput.parse(req.body);
		const [rows] = await pool.query("SELECT id FROM comment_users WHERE id = ? LIMIT 1", [id]);
		if (!Array.isArray(rows) || rows.length === 0) { res.status(404).json({ error: "用户不存在" }); return; }
		await setKbAdminGrant(id, enabled, req.adminUser?.id ?? null);
		res.json({ id, knowledgeOpen: enabled });
	} catch (error) { next(error); }
}
app.patch("/api/admin/users/:id/knowledge", requireAdmin, setCommentUserKnowledgeRoute);
app.patch("/api/admin/comment-users/:id/knowledge", requireAdmin, setCommentUserKnowledgeRoute);
app.patch("/api/admin/users/:id", requireAdmin, updateCommentUserRoute);
app.put("/api/admin/users/:id", requireAdmin, updateCommentUserRoute);
app.patch("/api/admin/comment-users/:id", requireAdmin, updateCommentUserRoute);
app.put("/api/admin/comment-users/:id", requireAdmin, updateCommentUserRoute);

function adminSpaceResourceUrl(userId: number, itemId: number) {
	return `/api/admin/user-space/${userId}/items/${itemId}/file`;
}

app.get("/api/admin/user-space", requireAdmin, async (_req, res, next) => {
	try { res.json(await listAdminUserSpace()); } catch (error) { next(error); }
});
app.get("/api/admin/user-space/:userId", requireAdmin, async (req, res, next) => {
	try {
		const userId = parseCommentUserId(String(req.params.userId));
		if (!userId) { res.status(400).json({ error: "用户编号无效" }); return; }
		if (!await getCommentUserById(userId)) { res.status(404).json({ error: "用户不存在" }); return; }
		const detail = await listAdminUserResources(userId);
		res.json({ ...detail, items: detail.items.map((item) => ({ ...item, url: item.storageKey ? adminSpaceResourceUrl(userId, Number(item.id)) : item.url })) });
	} catch (error) { next(error); }
});
app.get("/api/admin/user-space/:userId/items/:itemId/file", requireAdmin, async (req, res, next) => {
	try {
		const userId = parseCommentUserId(String(req.params.userId));
		const itemId = parseCommentUserId(String(req.params.itemId));
		if (!userId || !itemId) { res.status(400).json({ error: "资源编号无效" }); return; }
		const item = await getUserStorageItem(userId, itemId);
		if (!item) { res.status(404).json({ error: "资源不存在" }); return; }
		const filePath = safeUserStoragePath(item.storageKey ?? "");
		let localExists = false;
		if (filePath) {
			try {
				const st = await stat(filePath);
				localExists = st.isFile();
			} catch {}
		}
		if (localExists && filePath) {
			res.type(item.mimeType || "application/octet-stream");
			res.setHeader("Content-Disposition", "inline");
			res.setHeader("Cache-Control", "private, max-age=60");
			res.sendFile(filePath, (error) => { if (error && !res.headersSent) next(error); });
			return;
		}
		const stream = await getR2ObjectStream(`user-space/${item.storageKey}`);
		if (stream) {
			res.type(item.mimeType || "application/octet-stream");
			res.setHeader("Content-Disposition", "inline");
			res.setHeader("Cache-Control", "private, max-age=60");
			stream.pipe(res);
			return;
		}
		res.status(404).json({ error: "资源文件不存在" });
	} catch (error) { next(error); }
});
app.delete("/api/admin/user-space/:userId/items/:itemId", requireAdmin, async (req, res, next) => {
	try {
		const userId = parseCommentUserId(String(req.params.userId));
		const itemId = parseCommentUserId(String(req.params.itemId));
		if (!userId || !itemId) { res.status(400).json({ error: "资源编号无效" }); return; }
		const deleted = await deleteUserStorageItem(userId, itemId);
		if (!deleted) { res.status(404).json({ error: "资源不存在" }); return; }
		await removeUserStorageFile(deleted.storageKey);
		res.status(204).end();
	} catch (error) { next(error); }
});
app.delete("/api/admin/user-space/:userId/clipboards/:clipboardId", requireAdmin, async (req, res, next) => {
	try {
		const userId = parseCommentUserId(String(req.params.userId));
		const clipboardId = parseCommentUserId(String(req.params.clipboardId));
		if (!userId || !clipboardId) { res.status(400).json({ error: "剪贴板编号无效" }); return; }
		const deleted = await deleteUserClipboard(userId, clipboardId);
		res.status(deleted ? 204 : 404).end();
	} catch (error) { next(error); }
});
app.delete("/api/admin/user-space/:userId/stickers/:stickerId", requireAdmin, async (req, res, next) => {
	try {
		const userId = parseCommentUserId(String(req.params.userId));
		const stickerId = parseCommentUserId(String(req.params.stickerId));
		if (!userId || !stickerId) { res.status(400).json({ error: "表情编号无效" }); return; }
		const deleted = await deleteUserSticker(userId, stickerId);
		if (deleted?.url) {
			await deletePublicFile(deleted.url).catch(() => undefined);
		}
		res.status(deleted ? 204 : 404).end();
	} catch (error) { next(error); }
});

app.get("/api/admin/user-space/:userId/storage-location", requireAdmin, async (req, res, next) => {
	try {
		const userId = parseCommentUserId(String(req.params.userId));
		if (!userId) { res.status(400).json({ error: "用户编号无效" }); return; }
		const user = await getCommentUserById(userId);
		if (!user) { res.status(404).json({ error: "用户不存在" }); return; }
		const space = await getUserSpace(userId);
		const [migrations] = await pool.query<any[]>(
			"SELECT * FROM storage_migrations WHERE user_id = ? ORDER BY id DESC LIMIT 10",
			[userId]
		);
		res.json({
			user: {
				id: user.id,
				account: user.account,
				nickname: user.nickname,
				storageLocation: user.storageLocation,
				storageLocationSwitchedAt: user.storageLocationSwitchedAt,
			},
			space,
			recentMigrations: (migrations as any[]).map((row) => ({
				id: row.id,
				userId: row.user_id,
				fromLocation: row.from_location,
				toLocation: row.to_location,
				status: row.status,
				totalFiles: Number(row.total_files || 0),
				migratedFiles: Number(row.migrated_files || 0),
				totalBytes: Number(row.total_bytes || 0),
				migratedBytes: Number(row.migrated_bytes || 0),
				currentFile: row.current_file || "",
				errorMessage: row.error_message ?? null,
				createdAt: row.created_at ? new Date(row.created_at).toISOString() : "",
				completedAt: row.completed_at ? new Date(row.completed_at).toISOString() : null,
			})),
		});
	} catch (error) { next(error); }
});

const adminUserStorageLocationInput = z.object({
	targetLocation: z.enum(["server", "cloudflare"]),
	migrateData: z.boolean().default(true),
	ignoreCooldown: z.boolean().default(true),
	ignoreQuotaCheck: z.boolean().default(false),
});

app.post("/api/admin/user-space/:userId/storage-location", requireAdmin, async (req, res, next) => {
	try {
		const userId = parseCommentUserId(String(req.params.userId));
		if (!userId) { res.status(400).json({ error: "用户编号无效" }); return; }
		const user = await getCommentUserById(userId);
		if (!user) { res.status(404).json({ error: "用户不存在" }); return; }
		const input = adminUserStorageLocationInput.parse(req.body);

		const result = await adminSetUserStorageLocation(userId, input.targetLocation, {
			migrateData: input.migrateData,
			ignoreCooldown: input.ignoreCooldown,
			ignoreQuotaCheck: input.ignoreQuotaCheck,
		});

		res.json(result);
	} catch (error) { next(error); }
});
async function resetCommentUserRoute(req: Request, res: Response, next: NextFunction) {
	try { const id = parseCommentUserId(String(req.params.id)); if (!id) { res.status(400).json({ error: "用户编号无效" }); return; } const ok = await resetCommentUserPassword(id, adminCommentPasswordInput.parse(req.body).password); res.status(ok ? 204 : 404).end(); } catch (error) { next(error); }
}
app.post("/api/admin/users/:id/reset-password", requireAdmin, resetCommentUserRoute);
app.post("/api/admin/comment-users/:id/reset-password", requireAdmin, resetCommentUserRoute);
async function deleteCommentUserRoute(req: Request, res: Response, next: NextFunction) {
	try {
		const id = parseCommentUserId(String(req.params.id));
		if (!id) { res.status(400).json({ error: "用户编号无效" }); return; }
		const ok = await deleteCommentUser(id);
		res.status(ok ? 204 : 404).end();
	} catch (error) {
		if (error instanceof UserDeletionBlockedError) {
			res.status(409).json({ error: error.code, message: error.message });
			return;
		}
		next(error);
	}
}
app.delete("/api/admin/users/:id", requireAdmin, deleteCommentUserRoute);
app.delete("/api/admin/comment-users/:id", requireAdmin, deleteCommentUserRoute);

app.get("/api/admin/emojis", requireAdmin, async (_req, res, next) => { try { res.json(await listCommentStickers()); } catch (error) { next(error); } });
app.get("/api/admin/comment-emojis", requireAdmin, async (_req, res, next) => { try { res.json(await listCommentStickers()); } catch (error) { next(error); } });
const adminEmojiInput = z.object({ name: z.string().trim().min(1).max(120), url: z.string().trim().min(1).max(1000), imageUrl: z.string().trim().min(1).max(1000).optional(), mimeType: z.string().trim().max(128).optional(), size: z.coerce.number().int().min(0).max(20 * 1024 * 1024).optional(), byteSize: z.coerce.number().int().min(0).max(20 * 1024 * 1024).optional() });
async function createAdminEmojiRoute(req: Request, res: Response, next: NextFunction) { try { const input = adminEmojiInput.parse(req.body); const id = await createSharedCommentSticker({ name: input.name, imageUrl: input.imageUrl ?? input.url, mimeType: input.mimeType, byteSize: input.byteSize ?? input.size }); res.status(201).json({ id, name: input.name, url: input.imageUrl ?? input.url }); } catch (error) { next(error); } }
app.post("/api/admin/emojis", requireAdmin, createAdminEmojiRoute);
app.post("/api/admin/comment-emojis", requireAdmin, createAdminEmojiRoute);
async function deleteAdminEmojiRoute(req: Request, res: Response, next: NextFunction) { try { const id = parseCommentUserId(String(req.params.id)); if (!id) { res.status(400).json({ error: "表情编号无效" }); return; } const ok = await deleteSharedCommentSticker(id); res.status(ok ? 204 : 404).end(); } catch (error) { next(error); } }
app.delete("/api/admin/emojis/:id", requireAdmin, deleteAdminEmojiRoute);
app.delete("/api/admin/comment-emojis/:id", requireAdmin, deleteAdminEmojiRoute);

const adminUserCreateInput = z.object({ username: z.string().trim().min(3).max(60).regex(/^[a-zA-Z0-9_.-]+$/u), password: z.string().min(8).max(200), displayName: z.string().trim().max(120).optional(), role: z.enum(["admin", "superadmin"]).optional() });
const adminUserUpdateInput = z.object({ username: z.string().trim().min(3).max(60).regex(/^[a-zA-Z0-9_.-]+$/u).optional(), password: z.string().min(8).max(200).optional(), displayName: z.string().trim().max(120).optional(), role: z.enum(["admin", "superadmin"]).optional(), isActive: z.boolean().optional() });
const adminPasswordInput = z.object({ password: z.string().min(8).max(200) });
function parseAdminUserId(value: string) {
	const id = Number(value);
	return Number.isSafeInteger(id) && id > 0 ? id : null;
}
function ensureOtherUser(req: RequestWithAdmin, res: Response, id: number | null): id is number {
	if (id === null) { res.status(400).json({ error: "管理员账号编号无效" }); return false; }
	if (req.adminUser?.id !== null && req.adminUser?.id === id) { res.status(400).json({ error: "不能管理当前登录账号" }); return false; }
	return true;
}
app.get("/api/admin/accounts", requireAdmin, async (req: RequestWithAdmin, res, next) => {
	try { res.json(await listAdminUsers()); } catch (error) { next(error); }
});
app.post("/api/admin/accounts", requireSuperAdmin, async (req: RequestWithAdmin, res, next) => {
	try { const input = adminUserCreateInput.parse(req.body); const id = await createAdminUser(input); res.status(201).json({ id }); } catch (error) { next(error); }
});
app.put("/api/admin/accounts/:id", requireSuperAdmin, async (req: RequestWithAdmin, res, next) => {
	try { const id = parseAdminUserId(typeof req.params.id === "string" ? req.params.id : ""); if (!ensureOtherUser(req, res, id)) return; const ok = await updateAdminUser(id, adminUserUpdateInput.parse(req.body)); res.status(ok ? 204 : 404).end(); } catch (error) { next(error); }
});
app.post("/api/admin/accounts/:id/reset-password", requireSuperAdmin, async (req: RequestWithAdmin, res, next) => {
	try { const id = parseAdminUserId(typeof req.params.id === "string" ? req.params.id : ""); if (!ensureOtherUser(req, res, id)) return; const ok = await resetAdminPassword(id, adminPasswordInput.parse(req.body).password); res.status(ok ? 204 : 404).end(); } catch (error) { next(error); }
});
app.delete("/api/admin/accounts/:id", requireSuperAdmin, async (req: RequestWithAdmin, res, next) => {
	try {
		const id = parseAdminUserId(typeof req.params.id === "string" ? req.params.id : "");
		if (!ensureOtherUser(req, res, id)) return;
		const storageNames = [...await listAdminDriveStorageNames(id), ...await listAdminDriveUploadStorageNames(id)];
		const ok = await deleteAdminUser(id);
		if (ok) await Promise.all(storageNames.map((storageName) => removeStoredDriveFile(storageName)));
		res.status(ok ? 204 : 404).end();
	} catch (error) { next(error); }
});
app.patch("/api/admin/comments/:id", requireAdmin, async (req, res, next) => {
	try {
		const status = z.enum(["pending", "approved", "spam"]).parse(req.body?.status);
		const commentId = Number(req.params.id);
		const ok = await updateCommentStatus(commentId, status);
		if (ok && status === "approved") {
			const authorUserId = await getCommentUserId(commentId);
			if (authorUserId) {
				void recordWhitelistActivity({
					userId: authorUserId,
					activityType: "approved_comment",
					idempotencyKey: `approved_comment_${commentId}`,
				}).catch(() => undefined);
			}
		}
		res.status(ok ? 204 : 404).end();
	} catch (error) { next(error); }
});
app.delete("/api/admin/comments/:id", requireAdmin, async (req, res, next) => {
	try { const ok = await deleteComment(Number(req.params.id)); res.status(ok ? 204 : 404).end(); } catch (error) { next(error); }
});

async function respondWithAdminSite(_req: Request, res: Response, next: NextFunction) {
	try {
		const [setting, author] = await Promise.all([getSiteSetting("site"), getAuthorProfile()]);
		res.json({ ...(isRecord(setting) ? setting : {}), author });
	} catch (error) { next(error); }
}

app.get("/api/admin/site", requireAdmin, respondWithAdminSite);
app.get("/api/admin/site-settings", requireAdmin, respondWithAdminSite);

app.get("/api/admin/dashboard", requireAdmin, async (_req, res, next) => {
	try {
		const database = await getDatabaseStatus();
		res.json({ administrator: { name: config.adminName }, startedAt: new Date(Date.now() - process.uptime() * 1000).toISOString(), checkedAt: database.checkedAt, lastSyncAt: database.lastWriteAt, lastDatabaseActivityAt: database.lastActivityAt, database });
	} catch (error) { next(error); }
});

app.get("/api/admin/db-status", requireAdmin, async (_req, res, next) => {
	try {
		const database = await getDatabaseStatus();
		res.json({ administrator: { name: config.adminName }, checkedAt: database.checkedAt, lastSyncAt: database.lastWriteAt, lastDatabaseActivityAt: database.lastActivityAt, database });
	} catch (error) { next(error); }
});

app.get("/api/admin/monitoring", requireAdmin, async (req, res, next) => {
	try {
		const hoursValue = Number(req.query.hours);
		const hours = hoursValue === 1 || hoursValue === 6 || hoursValue === 24 || hoursValue === 168 ? hoursValue : 24;
		const range = ({ 1: "1h", 6: "6h", 24: "24h", 168: "7d" } as const)[hours];
		const [database] = await Promise.all([getDatabaseStatus()]);
		const metrics = getRequestMetrics(range, config.monitorSlowRequestMs, config.monitorSlowSqlMs);
		res.json({
			available: true,
			hours,
			generatedAt: new Date().toISOString(),
			thresholds: { slowRequestMs: config.monitorSlowRequestMs, slowSqlMs: config.monitorSlowSqlMs },
			resources: { server: getProcessSnapshot(), project: { name: "blog-api", startedAt: metrics.collectedSince, database } },
			summary: { ...metrics.requests, slowSql: metrics.sql.slow, sql: metrics.sql },
			trend: metrics.trends,
			paths: metrics.frequentPaths,
			recent: metrics.recentExceptions,
			retention: metrics.retention,
			dataScope: metrics.retention.truncated
				? "当前时间范围已超过内存保留上限；请求和 SQL 各仅保留最近 " + metrics.retention.maxRecordsPerStream + " 条记录。"
				: "请求和 SQL 指标从本次 API 进程启动后开始在内存中采集，每类最多保留 " + metrics.retention.maxRecordsPerStream + " 条记录。",
		});
	} catch (error) { next(error); }
});

app.get("/api/admin/announcement", requireAdmin, async (_req, res, next) => {
	try { res.json(await getCurrentAnnouncement()); } catch (error) { next(error); }
});
app.post("/api/admin/announcement", requireAdmin, async (req, res, next) => {
	try {
		const input = currentAnnouncementInput.parse(req.body);
		res.json(await saveAnnouncement(input.content, input.publishedAt));
	} catch (error) { next(error); }
});
app.get("/api/admin/announcements/history", requireAdmin, async (req, res, next) => {
	try {
		const page = parsePositiveInteger(req.query.page, 1, 100000);
		const limit = parsePositiveInteger(req.query.limit, 20, 100);
		const keyword = typeof req.query.keyword === "string" ? req.query.keyword.trim().slice(0, 200) : undefined;
		res.json(await listAnnouncementHistory({ page, limit, keyword }));
	} catch (error) { next(error); }
});
app.post("/api/admin/announcements/history", requireAdmin, async (req, res, next) => {
	try {
		const item = await createAnnouncementHistory(announcementInput.parse(req.body));
		if (!item) { res.status(500).json({ error: "Announcement history insert failed" }); return; }
		res.status(201).json({ ok: true, item });
	} catch (error) { next(error); }
});
app.put("/api/admin/announcements/history/:id", requireAdmin, async (req, res, next) => {
	try {
		const id = Number(req.params.id);
		if (!Number.isInteger(id) || id < 1) { res.status(400).json({ error: "Invalid announcement id" }); return; }
		const item = await updateAnnouncementHistory(id, announcementInput.parse(req.body));
		if (!item) { res.status(404).json({ error: "Announcement history not found" }); return; }
		res.json({ ok: true, item });
	} catch (error) { next(error); }
});
app.patch("/api/admin/announcements/history/:id/display", requireAdmin, async (req, res, next) => {
	try {
		const id = Number(req.params.id);
		if (!Number.isInteger(id) || id < 1) { res.status(400).json({ error: "Invalid announcement id" }); return; }
		const item = await updateAnnouncementHistoryDisplay(id, announcementDisplayInput.parse(req.body));
		if (!item) { res.status(404).json({ error: "Announcement history not found" }); return; }
		res.json({ ok: true, item });
	} catch (error) { next(error); }
});
app.delete("/api/admin/announcements/history/:id", requireAdmin, async (req, res, next) => {
	try {
		const id = Number(req.params.id);
		if (!Number.isInteger(id) || id < 1) { res.status(400).json({ error: "Invalid announcement id" }); return; }
		const deleted = await deleteAnnouncementHistory(id);
		res.status(deleted ? 204 : 404).end();
	} catch (error) { next(error); }
});
app.post("/api/admin/announcements/history/:id/publish", requireAdmin, async (req, res, next) => {
	try {
		const id = Number(req.params.id);
		if (!Number.isInteger(id) || id < 1) { res.status(400).json({ error: "Invalid announcement id" }); return; }
		const current = await publishAnnouncementHistory(id);
		if (!current) { res.status(404).json({ error: "Announcement history not found" }); return; }
		res.json({ ...current, sourceId: String(id) });
	} catch (error) { next(error); }
});
const optionalText = (maximum: number) => z.string().trim().max(maximum).optional();
const nullableText = (maximum: number) => z.string().trim().max(maximum).nullable().optional();
const safeUrl = (maximum: number) => z.string().trim().min(1).max(maximum).refine((value) => value.startsWith("/") || /^(?:https?:|mailto:|tel:)/iu.test(value), "Unsupported URL scheme");
const siteAssetUrl = z.string().trim().max(2000).refine((value) => {
	if (!value) return true;
	if (/[\\"'<>\u0000-\u001f\u007f]/u.test(value)) return false;
	if (/^\/(?!\/)/u.test(value)) return true;
	if (!/^https?:\/\//iu.test(value)) return false;
	try {
		const parsed = new URL(value);
		return ["http:", "https:"].includes(parsed.protocol.toLowerCase()) && !parsed.username && !parsed.password;
	} catch { return false; }
}, "Site asset URL must be an http(s) URL or site-relative path");
const authorLinkInput = z.object({ label: z.string().trim().min(1).max(80), url: safeUrl(2000), icon: nullableText(80) });
const authorPatchInput = z.object({
	name: optionalText(120),
	bio: optionalText(255),
	avatar: optionalText(2000),
	email: z.union([z.string().trim().email().max(190), z.literal(""), z.null()]).optional(),
	githubUrl: nullableText(2000),
	qqUrl: nullableText(2000),
	rssUrl: nullableText(2000),
	links: z.array(authorLinkInput).max(24).optional(),
	profile: z.object({
		headline: optionalText(160),
		introduction: optionalText(5000),
		location: optionalText(120),
		website: z.union([safeUrl(2000), z.literal(""), z.null()]).optional(),
		skills: z.array(z.object({ name: z.string().trim().min(1).max(80), level: z.coerce.number().min(0).max(100), description: optionalText(240), icon: nullableText(80) })).max(24).optional(),
		learningProgress: z.array(z.object({ name: z.string().trim().min(1).max(120), progress: z.coerce.number().min(0).max(100), description: optionalText(240), status: nullableText(80) })).max(24).optional(),
	}).partial().optional(),
}).passthrough();
const siteSettingsInput = z.object({
	title: optionalText(120),
	subtitle: optionalText(255),
	description: optionalText(10000),
	hue: z.number().int().min(0).max(360).optional(),
	siteFavicon: siteAssetUrl.optional(),
	siteLogo: siteAssetUrl.optional(),
	siteLogoDark: siteAssetUrl.optional(),
	videoUploadMaxSizeMb: z.number().int().min(1).max(2048).optional(),
	videoAutoTranscodeEnabled: z.boolean().optional(),
	cover: z.object({ mode: z.enum(["upload", "url", "api"]), value: z.string().trim().max(2000), apiUrl: optionalText(2000), position: optionalText(120) }).passthrough().nullable().optional(),
	titleConfig: z.object({
		title: optionalText(120), subtitle: optionalText(500), subtitleMode: z.enum(["text", "hitokoto"]).optional(), hitokotoApi: optionalText(2000),
		titleFontUrl: optionalText(2000), subtitleFontUrl: optionalText(2000), bodyFontUrl: optionalText(2000), postTitleFontUrl: optionalText(2000), postContentFontUrl: optionalText(2000), tagFontUrl: optionalText(2000),
	}).passthrough().nullable().optional(),
	music: z.object({ enabled: z.boolean().optional(), src: optionalText(2000), title: optionalText(255), artist: optionalText(255), cover: optionalText(2000), autoplay: z.boolean().optional(), loop: z.boolean().optional() }).passthrough().nullable().optional(),
	author: authorPatchInput.nullable().optional(),
}).passthrough();

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function mergeSettings(base: Record<string, unknown>, patch: Record<string, unknown>): Record<string, unknown> {
	const merged = { ...base };
	for (const [key, value] of Object.entries(patch)) {
		merged[key] = isRecord(value) && isRecord(merged[key]) ? mergeSettings(merged[key] as Record<string, unknown>, value) : value;
	}
	return merged;
}

async function saveAdminSite(req: Request, res: Response, next: NextFunction) {
	try {
		const parsed = siteSettingsInput.parse(req.body);
		const { author: authorPatch, ...sitePatch } = parsed;
		const [currentSetting, currentAuthor] = await Promise.all([getSiteSetting("site"), getAuthorProfile()]);
		const value = mergeSettings(isRecord(currentSetting) ? currentSetting : {}, sitePatch);
		const author = authorPatch
			? {
				name: authorPatch.name ?? currentAuthor?.name ?? "Jayson",
				bio: authorPatch.bio ?? currentAuthor?.bio ?? "",
				avatar: authorPatch.avatar ?? currentAuthor?.avatar ?? "",
				email: authorPatch.email === "" ? null : (authorPatch.email ?? currentAuthor?.email ?? null),
				githubUrl: authorPatch.githubUrl ?? currentAuthor?.githubUrl ?? null, qqUrl: authorPatch.qqUrl ?? currentAuthor?.qqUrl ?? null, rssUrl: authorPatch.rssUrl ?? currentAuthor?.rssUrl ?? null,
				links: authorPatch.links ?? currentAuthor?.links ?? [],
				profile: { ...currentAuthor?.profile, ...authorPatch.profile },
			}
			: undefined;
		await saveSiteConfiguration(value, author);
		res.json({ ...value, author: author ?? currentAuthor });
	} catch (error) { next(error); }
}

app.put("/api/admin/site", requireAdmin, saveAdminSite);
app.put("/api/admin/site-settings", requireAdmin, saveAdminSite);

// The standalone endpoint is intentionally strict about its writable shape.
// Site settings preserve their legacy passthrough behavior independently.
const authorProfileOnlyInput = authorPatchInput.strip().refine((value) => Object.keys(value).length > 0, "author profile patch is required");

app.get("/api/admin/author-profile", requireAdmin, async (_req, res, next) => {
	try {
		const [author, heatmap] = await Promise.all([getAuthorProfile(), getAuthorProfileActivity()]);
		res.json({ author, heatmap });
	} catch (error) { next(error); }
});

app.put("/api/admin/author-profile", requireAdmin, async (req, res, next) => {
	try {
		const patch = authorProfileOnlyInput.parse(req.body);
		const [currentSetting, currentAuthor] = await Promise.all([getSiteSetting("site"), getAuthorProfile()]);
		const author = {
			name: patch.name ?? currentAuthor?.name ?? "Jayson", bio: patch.bio ?? currentAuthor?.bio ?? "", avatar: patch.avatar ?? currentAuthor?.avatar ?? "",
			email: patch.email === "" ? null : (patch.email ?? currentAuthor?.email ?? null), githubUrl: patch.githubUrl ?? currentAuthor?.githubUrl ?? null, qqUrl: patch.qqUrl ?? currentAuthor?.qqUrl ?? null, rssUrl: patch.rssUrl ?? currentAuthor?.rssUrl ?? null, links: patch.links ?? currentAuthor?.links ?? [],
			profile: { ...currentAuthor?.profile, ...patch.profile },
		};
		await saveSiteConfiguration(isRecord(currentSetting) ? currentSetting : {}, author);
		const [saved, heatmap] = await Promise.all([getAuthorProfile(), getAuthorProfileActivity()]);
		res.json({ author: saved, heatmap });
	} catch (error) { next(error); }
});

type AdminMediaType = { extension: string; kind: "image" | "font" | "audio" };
const svgMediaType: AdminMediaType = { extension: ".svg", kind: "image" };
const iconMediaType: AdminMediaType = { extension: ".ico", kind: "image" };
const mediaTypes: Record<string, AdminMediaType> = {
	"image/jpeg": { extension: ".jpg", kind: "image" }, "image/png": { extension: ".png", kind: "image" }, "image/gif": { extension: ".gif", kind: "image" }, "image/webp": { extension: ".webp", kind: "image" }, "image/avif": { extension: ".avif", kind: "image" },
	"image/svg+xml": svgMediaType, "application/xml": svgMediaType, "text/xml": svgMediaType,
	"image/x-icon": iconMediaType, "image/vnd.microsoft.icon": iconMediaType, "image/ico": iconMediaType, "image/icon": iconMediaType, "application/ico": iconMediaType,
	"font/woff": { extension: ".woff", kind: "font" }, "font/woff2": { extension: ".woff2", kind: "font" }, "font/ttf": { extension: ".ttf", kind: "font" }, "font/otf": { extension: ".otf", kind: "font" }, "application/font-woff": { extension: ".woff", kind: "font" }, "application/x-font-ttf": { extension: ".ttf", kind: "font" },
	"audio/mpeg": { extension: ".mp3", kind: "audio" }, "audio/wav": { extension: ".wav", kind: "audio" }, "audio/x-wav": { extension: ".wav", kind: "audio" }, "audio/ogg": { extension: ".ogg", kind: "audio" }, "audio/mp4": { extension: ".m4a", kind: "audio" }, "audio/flac": { extension: ".flac", kind: "audio" },
};
const mediaTypesByExtension: Record<string, AdminMediaType> = {
	".jpg": mediaTypes["image/jpeg"], ".jpeg": mediaTypes["image/jpeg"], ".png": mediaTypes["image/png"], ".gif": mediaTypes["image/gif"], ".webp": mediaTypes["image/webp"], ".avif": mediaTypes["image/avif"],
	".svg": svgMediaType, ".ico": iconMediaType,
	".woff": mediaTypes["font/woff"], ".woff2": mediaTypes["font/woff2"], ".ttf": mediaTypes["font/ttf"], ".otf": mediaTypes["font/otf"],
	".mp3": mediaTypes["audio/mpeg"], ".wav": mediaTypes["audio/wav"], ".ogg": mediaTypes["audio/ogg"], ".oga": mediaTypes["audio/ogg"], ".m4a": mediaTypes["audio/mp4"], ".flac": mediaTypes["audio/flac"],
};

const SVG_MAX_BYTES = 2 * 1024 * 1024;
const ICO_MAX_BYTES = 5 * 1024 * 1024;
const svgMimeTypes = new Set(["image/svg+xml", "application/xml", "text/xml", "application/octet-stream"]);
const icoMimeTypes = new Set(["image/x-icon", "image/vnd.microsoft.icon", "image/ico", "image/icon", "application/ico", "application/octet-stream"]);

function inferMediaType(originalName: string, mimeType: string, requestedKind?: unknown) {
	const normalizedMime = mimeType.toLowerCase();
	const extension = extname(originalName).toLowerCase();
	const byMime = mediaTypes[normalizedMime];
	const byExtension = mediaTypesByExtension[extension];
	if (extension === ".svg" && !svgMimeTypes.has(normalizedMime)) return null;
	if (extension === ".ico" && !icoMimeTypes.has(normalizedMime)) return null;
	if (byMime === svgMediaType && extension !== ".svg") return null;
	if (byMime === iconMediaType && extension !== ".ico") return null;
	const inferred = extension === ".svg" || extension === ".ico" ? byExtension : (byMime ?? byExtension);
	if (!inferred) return null;
	// A multipart `kind` field is advisory, but never permits a mismatched type.
	if (requestedKind === "image" || requestedKind === "font" || requestedKind === "audio") {
		if (inferred.kind !== requestedKind) return null;
	}
	return inferred;
}

function validateSvg(data: Buffer) {
	if (!data.length || data.length > SVG_MAX_BYTES) return "SVG favicon must be between 1 byte and 2 MB";
	const source = data.toString("utf8").replace(/^\uFEFF/u, "").trim();
	if (!source || source.includes("\u0000") || source.includes("\uFFFD")) return "SVG favicon is not valid UTF-8 text";
	const document = source.replace(/^<\?xml\s+[\s\S]*?\?>\s*/iu, "").replace(/^(?:\s|<!--[\s\S]*?-->)+/u, "");
	if (!/^<svg(?:\s|>)/iu.test(document)) return "SVG favicon must have an svg root element";
	if (/<!DOCTYPE|<!ENTITY|<\?(?!xml\s)/iu.test(source)) return "SVG favicon contains unsupported XML declarations";
	if (/<(?:[a-z][\w.-]*:)?(?:script|foreignObject|iframe|object|embed|link|image|audio|video|canvas|style|a|animate|animateMotion|animateTransform|set|discard)\b/iu.test(source)) return "SVG favicon contains active or external content";
	if (/\bon[a-z][\w:.-]*\s*=/iu.test(source) || /(?:javascript|vbscript)\s*:/iu.test(source) || /(?:@import|expression\s*\(|-moz-binding|behavior\s*:)/iu.test(source)) return "SVG favicon contains executable content";
	for (const match of source.matchAll(/\b(?:href|xlink:href|src)\s*=\s*(["'])([\s\S]*?)\1/giu)) {
		if (match[2].trim() && !match[2].trim().startsWith("#")) return "SVG favicon may only use internal fragment references";
	}
	for (const match of source.matchAll(/url\(\s*(["']?)(.*?)\1\s*\)/giu)) {
		if (!match[2].trim().startsWith("#")) return "SVG favicon may only use internal fragment URLs";
	}
	return null;
}

function validateIco(data: Buffer) {
	if (!data.length || data.length > ICO_MAX_BYTES) return "ICO favicon must be between 1 byte and 5 MB";
	if (data.length < 22 || data.readUInt16LE(0) !== 0 || data.readUInt16LE(2) !== 1) return "ICO favicon has an invalid file header";
	const imageCount = data.readUInt16LE(4);
	const directoryEnd = 6 + imageCount * 16;
	if (imageCount < 1 || imageCount > 256 || data.length < directoryEnd) return "ICO favicon has an invalid image directory";
	for (let index = 0; index < imageCount; index += 1) {
		const entry = 6 + index * 16;
		const byteSize = data.readUInt32LE(entry + 8);
		const offset = data.readUInt32LE(entry + 12);
		if (!byteSize || offset < directoryEnd || offset + byteSize > data.length) return "ICO favicon contains an invalid image entry";
	}
	return null;
}

function validateSensitiveMedia(data: Buffer, originalName: string, mimeType: string, media: AdminMediaType) {
	const extension = extname(originalName).toLowerCase();
	const normalizedMime = mimeType.toLowerCase();
	if (media === svgMediaType) {
		if (extension !== ".svg" || !svgMimeTypes.has(normalizedMime)) return "SVG favicon extension and MIME type do not match";
		return validateSvg(data);
	}
	if (media === iconMediaType) {
		if (extension !== ".ico" || !icoMimeTypes.has(normalizedMime)) return "ICO favicon extension and MIME type do not match";
		return validateIco(data);
	}
	return null;
}
const mediaUpload = multer({
	storage: multer.diskStorage({ destination: uploadsDirectory, filename: (req, file, callback) => { const media = inferMediaType(file.originalname, file.mimetype, req.body?.kind); callback(null, `${Date.now()}-${randomUUID()}${media?.extension ?? extname(file.originalname).toLowerCase()}`); } }),
	limits: { files: 1, fileSize: 50 * 1024 * 1024 },
	fileFilter: (req, file, callback) => inferMediaType(file.originalname, file.mimetype, req.body?.kind) ? callback(null, true) : callback(new multer.MulterError("LIMIT_UNEXPECTED_FILE", "file")),
});
const dataUploadInput = z.object({ dataUrl: z.string().max(11_000_000), name: z.string().trim().min(1).max(255) });

function mediaResponse(name: string, originalName: string, size: number, mimeType: string, media = mediaTypes[mimeType.toLowerCase()] ?? mediaTypesByExtension[extname(originalName).toLowerCase()], customUrl?: string) {
	const url = customUrl ?? `/api/uploads/${encodeURIComponent(name)}`;
	return { url, path: url, kind: media?.kind ?? "image", name: originalName, fileName: name, size, mimeType };
}

function uploadMedia(req: Request, res: Response, next: NextFunction) {
	mediaUpload.single("file")(req, res, async (uploadError) => {
		if (uploadError) { next(uploadError); return; }
		try {
			if (req.file) {
				const media = inferMediaType(req.file.originalname, req.file.mimetype);
				const requestedKind = req.body?.kind;
				if (!media || ((requestedKind === "image" || requestedKind === "font" || requestedKind === "audio") && media.kind !== requestedKind)) {
					await unlink(req.file.path).catch(() => undefined);
					res.status(400).json({ error: "Media kind does not match upload" });
					return;
				}
				const exceedsSensitiveLimit = (media === svgMediaType && req.file.size > SVG_MAX_BYTES)
					|| (media === iconMediaType && req.file.size > ICO_MAX_BYTES);
				const validationError = exceedsSensitiveLimit
					? media === svgMediaType ? "SVG favicon must be between 1 byte and 2 MB" : "ICO favicon must be between 1 byte and 5 MB"
					: media === svgMediaType || media === iconMediaType
						? validateSensitiveMedia(await readFile(req.file.path), req.file.originalname, req.file.mimetype, media)
						: null;
				if (validationError) {
					await unlink(req.file.path).catch(() => undefined);
					res.status(400).json({ error: validationError });
					return;
				}
				const stored = await savePublicFile({
					filename: req.file.filename,
					localPath: req.file.path,
					mimeType: req.file.mimetype,
				});
				res.status(201).json(mediaResponse(req.file.filename, req.file.originalname, req.file.size, req.file.mimetype, media, stored.url));
				return;
			}
			const input = dataUploadInput.parse(req.body);
			const matched = /^data:([^;,]+);base64,([A-Za-z0-9+/=\r\n]+)$/u.exec(input.dataUrl);
			if (!matched) { res.status(400).json({ error: "Unsupported media data URL" }); return; }
			const data = Buffer.from(matched[2], "base64");
			if (!data.length || data.length > 8 * 1024 * 1024) { res.status(400).json({ error: "Invalid media size" }); return; }
			const media = inferMediaType(input.name, matched[1]);
			if (!media) { res.status(400).json({ error: "Unsupported media data URL" }); return; }
			const requestedKind = req.body?.kind;
			if ((requestedKind === "image" || requestedKind === "font" || requestedKind === "audio") && media.kind !== requestedKind) { res.status(400).json({ error: "Media kind does not match data URL" }); return; }
			const validationError = validateSensitiveMedia(data, input.name, matched[1], media);
			if (validationError) { res.status(400).json({ error: validationError }); return; }
			const fileName = `${Date.now()}-${randomUUID()}${media.extension}`;
			const stored = await savePublicFile({
				filename: fileName,
				buffer: data,
				mimeType: matched[1],
			});
			res.status(201).json(mediaResponse(fileName, input.name, data.length, matched[1], media, stored.url));
		} catch (error) {
			if (req.file) await unlink(req.file.path).catch(() => undefined);
			next(error);
		}
	});
}

app.post("/api/admin/media/upload", requireAdmin, uploadMedia);
app.post("/api/admin/uploads", requireAdmin, uploadMedia);

const adminDriveUpload = multer({
	storage: multer.diskStorage({
		destination: adminDriveRoot,
		filename: (_req, _file, callback) => callback(null, randomBytes(32).toString("hex")),
	}),
	limits: { files: 1, fileSize: ADMIN_DRIVE_MAX_BYTES, fields: 4, fieldSize: 1024 },
});

function driveOwner(admin: NonNullable<RequestWithAdmin["adminUser"]>) {
	if (admin.id === null) {
		const error = new Error("当前登录方式不支持网盘管理，请使用数据库管理员账号登录") as Error & { statusCode?: number };
		error.statusCode = 403;
		throw error;
	}
	return { id: admin.id, username: admin.username.slice(0, 60) };
}

function presentDriveFile(file: { id: number; originalName: string; mimeType: string; byteSize: number; publicToken: string; downloadCount: number; createdAt: string; accessPasswordHash?: string | null; accessPasswordHint?: string | null }, publicOrigin: string) {
	return {
		id: file.id,
		name: file.originalName,
		mimeType: file.mimeType,
		byteSize: file.byteSize,
		downloadCount: file.downloadCount,
		downloadUrl: driveDownloadUrl(publicOrigin, file.publicToken, file.originalName),
		createdAt: file.createdAt,
		hasAccessPassword: Boolean(file.accessPasswordHash),
		accessPasswordHint: file.accessPasswordHash ? (file.accessPasswordHint?.trim() ?? "") : "",
	};
}

app.get("/api/admin/drive", requireAdmin, async (req: RequestWithAdmin, res, next) => {
	try {
		if (!req.adminUser) { res.status(401).json({ error: "登录状态已失效，请重新登录" }); return; }
		const listed = await listAdminDriveFiles(driveOwner(req.adminUser));
		const publicOrigin = config.filesPublicOrigin || `${req.protocol}://${req.get("host") ?? ""}`;
	res.json({ items: listed.items.map((file) => presentDriveFile(file, publicOrigin)), total: listed.total, maxBytes: ADMIN_DRIVE_MAX_BYTES, publicOrigin });
	} catch (error) { next(error); }
});

app.post("/api/admin/drive", requireAdmin, (req: RequestWithAdmin, res, next) => {
	req.setTimeout(0);
	res.setTimeout(0);
	adminDriveUpload.single("file")(req, res, async (uploadError) => {
		const uploadedPath = req.file?.path;
		const removeUpload = () => uploadedPath ? unlink(uploadedPath).catch(() => undefined) : Promise.resolve();
		if (uploadError) {
			await removeUpload();
			next(uploadError);
			return;
		}
		if (!req.file || !req.adminUser) {
			await removeUpload();
			res.status(req.adminUser ? 400 : 401).json({ error: req.adminUser ? "请选择要上传的文件" : "登录状态已失效，请重新登录" });
			return;
		}
		if (req.file.size > ADMIN_DRIVE_MAX_BYTES) {
			await removeUpload();
			res.status(413).json({ error: "文件不能超过 2GB" });
			return;
		}
		const storageName = req.file.filename;
		if (!adminDriveFilePath(adminDriveRoot, storageName)) {
			await removeUpload();
			res.status(500).json({ error: "文件保存失败" });
			return;
		}
		try {
			let saved = null;
			for (let attempt = 0; attempt < 2 && !saved; attempt += 1) {
				const publicToken = randomBytes(32).toString("base64url");
				try {
					const accessPassword = parseAccessPassword(req.body?.accessPassword);
					const accessPasswordHint = parseAccessPasswordHint(req.body?.accessPasswordHint);
					saved = await createAdminDriveFile({
						ownerAdminId: req.adminUser.id,
						ownerUsername: req.adminUser.username.slice(0, 60),
						originalName: normalizeDriveFileName(req.file.originalname),
						storageName,
						mimeType: safeDriveMimeType(req.file.mimetype),
						byteSize: req.file.size,
						publicToken,
						accessPassword: accessPassword ?? null,
						accessPasswordHint: accessPasswordHint ?? null,
					});
				} catch (error) {
					if (attempt === 0 && databaseErrorCode(error) === "ER_DUP_ENTRY") continue;
					throw error;
				}
			}
			if (!saved) throw new Error("Drive file was not stored");
			res.status(201).json(presentDriveFile(saved, config.filesPublicOrigin || `${req.protocol}://${req.get("host") ?? ""}`));
		} catch (error) {
			await removeUpload();
			next(error);
		}
	});
});

const driveUploadLocks = new Set<string>();
const driveSessionInput = z.object({
	name: z.string().trim().min(1).max(255),
	byteSize: z.number().int().min(0).max(ADMIN_DRIVE_MAX_BYTES),
	mimeType: z.string().trim().max(127).optional(),
});

function isDriveUploadId(value: string) {
	return /^[a-f0-9]{32}$/.test(value);
}

async function cleanupExpiredDriveUploads() {
	const expired = await listExpiredAdminDriveUploads(24);
	for (const item of expired) {
		await removeStoredDriveFile(item.storageName);
		await deleteAdminDriveUploadById(item.id);
	}
}

async function writeDriveChunk(req: Request, filePath: string, offset: number, maxBytes: number) {
	const handle = await open(filePath, "r+");
	try {
		await handle.truncate(offset);
		let written = 0;
		let tooLarge = false;
		try {
			for await (const piece of req) {
				const buffer = Buffer.isBuffer(piece) ? piece : Buffer.from(piece);
				if (written + buffer.length > maxBytes) {
					tooLarge = true;
					req.destroy();
					break;
				}
				await handle.write(buffer, 0, buffer.length, offset + written);
				written += buffer.length;
			}
		} catch (error) {
			if (!tooLarge) throw error;
		}
		if (tooLarge) {
			const error = new Error("Drive chunk is too large") as Error & { statusCode?: number };
			error.statusCode = 413;
			throw error;
		}
		return written;
	} finally {
		await handle.close();
	}
}

app.post("/api/admin/drive/sessions", requireAdmin, async (req: RequestWithAdmin, res, next) => {
	let storedPath = "";
	try {
		if (!req.adminUser) { res.status(401).json({ error: "登录状态已失效，请重新登录" }); return; }
		const input = driveSessionInput.parse(req.body);
		await cleanupExpiredDriveUploads().catch((error) => console.error(error));
		const storageName = randomBytes(32).toString("hex");
		const full = adminDriveFilePath(adminDriveRoot, storageName);
		if (!full) { res.status(500).json({ error: "文件保存失败" }); return; }
		await writeFile(full, Buffer.alloc(0), { flag: "wx" });
		storedPath = full;
		const created = await createAdminDriveUpload({
			id: randomBytes(16).toString("hex"),
			ownerAdminId: req.adminUser.id,
			ownerUsername: req.adminUser.username.slice(0, 60),
			originalName: normalizeDriveFileName(input.name),
			storageName,
			mimeType: safeDriveMimeType(input.mimeType || "application/octet-stream"),
			byteSize: input.byteSize,
		});
		if (!created) throw new Error("Drive upload was not stored");
		storedPath = "";
		res.status(201).json({ uploadId: created.id, chunkSize: ADMIN_DRIVE_CHUNK_BYTES, receivedBytes: created.receivedBytes, byteSize: created.byteSize });
	} catch (error) {
		if (storedPath) await unlink(storedPath).catch(() => undefined);
		next(error);
	}
});

app.put("/api/admin/drive/sessions/:id", requireAdmin, async (req: RequestWithAdmin, res, next) => {
	req.setTimeout(0);
	res.setTimeout(0);
	const id = typeof req.params.id === "string" ? req.params.id : "";
	if (!isDriveUploadId(id)) { res.status(404).json({ error: "上传任务不存在或已失效" }); return; }
	if (driveUploadLocks.has(id)) { res.status(409).json({ error: "上一个分片还在保存，请稍候" }); return; }
	driveUploadLocks.add(id);
	try {
		if (!req.adminUser) { res.status(401).json({ error: "登录状态已失效，请重新登录" }); return; }
		const owner = driveOwner(req.adminUser);
		const upload = await getAdminDriveUpload(id, owner);
		if (!upload) { res.status(404).json({ error: "上传任务不存在或已失效" }); return; }
		if (upload.receivedBytes >= upload.byteSize) {
			res.status(409).json({ error: "文件已经上传完成", receivedBytes: upload.receivedBytes });
			return;
		}
		const headerOffset = Number(req.header("x-upload-offset"));
		if (!Number.isSafeInteger(headerOffset) || headerOffset !== upload.receivedBytes) {
			res.status(409).json({ error: "上传位置不正确，请重新选择文件", receivedBytes: upload.receivedBytes });
			return;
		}
		const limit = Math.min(ADMIN_DRIVE_CHUNK_BYTES, upload.byteSize - upload.receivedBytes);
		const declaredLength = req.header("content-length");
		if (declaredLength !== undefined) {
			const length = Number(declaredLength);
			if (!Number.isSafeInteger(length) || length < 1 || length > limit) {
				res.status(413).json({ error: "分片大小不正确" });
				return;
			}
		}
		const full = adminDriveFilePath(adminDriveRoot, upload.storageName);
		if (!full) { res.status(500).json({ error: "文件保存失败" }); return; }
		let written = 0;
		try {
			written = await writeDriveChunk(req, full, upload.receivedBytes, limit);
		} catch (error) {
			const statusCode = typeof error === "object" && error !== null && "statusCode" in error ? Number((error as { statusCode?: number }).statusCode) : 0;
			if (statusCode === 413) { res.status(413).json({ error: "分片不能超过 8MB" }); return; }
			throw error;
		}
		if (written < 1) { res.status(400).json({ error: "分片不能为空" }); return; }
		const advanced = await advanceAdminDriveUpload(id, owner, upload.receivedBytes, written);
		if (!advanced) {
			const current = await getAdminDriveUpload(id, owner);
			res.status(409).json({ error: "上传位置不正确，请重新选择文件", receivedBytes: current?.receivedBytes ?? upload.receivedBytes });
			return;
		}
		res.json({ receivedBytes: upload.receivedBytes + written });
	} catch (error) {
		next(error);
	} finally {
		driveUploadLocks.delete(id);
	}
});

app.post("/api/admin/drive/sessions/:id/complete", requireAdmin, async (req: RequestWithAdmin, res, next) => {
	try {
		if (!req.adminUser) { res.status(401).json({ error: "登录状态已失效，请重新登录" }); return; }
		const id = typeof req.params.id === "string" ? req.params.id : "";
		if (!isDriveUploadId(id)) { res.status(404).json({ error: "上传任务不存在或已失效" }); return; }
		const owner = driveOwner(req.adminUser);
		const upload = await getAdminDriveUpload(id, owner);
		if (!upload) { res.status(404).json({ error: "上传任务不存在或已失效" }); return; }
		if (upload.receivedBytes !== upload.byteSize) {
			res.status(409).json({ error: "文件还没有上传完成", receivedBytes: upload.receivedBytes });
			return;
		}
		const full = adminDriveFilePath(adminDriveRoot, upload.storageName);
		if (!full) { res.status(500).json({ error: "文件保存失败" }); return; }
		const info = await stat(full).catch(() => null);
		if (!info?.isFile() || info.size !== upload.byteSize) {
			res.status(409).json({ error: "服务器上的文件不完整，请重新上传" });
			return;
		}
		const accessPassword = parseAccessPassword(req.body?.accessPassword);
		const accessPasswordHint = parseAccessPasswordHint(req.body?.accessPasswordHint);
		let saved = null;
		for (let attempt = 0; attempt < 2 && !saved; attempt += 1) {
			try {
				saved = await createAdminDriveFile({
					ownerAdminId: req.adminUser.id,
					ownerUsername: req.adminUser.username.slice(0, 60),
					originalName: upload.originalName,
					storageName: upload.storageName,
					mimeType: upload.mimeType,
					byteSize: upload.byteSize,
					publicToken: randomBytes(32).toString("base64url"),
					accessPassword: accessPassword ?? null,
					accessPasswordHint: accessPasswordHint ?? null,
				});
			} catch (error) {
				if (attempt === 0 && databaseErrorCode(error) === "ER_DUP_ENTRY") continue;
				throw error;
			}
		}
		if (!saved) throw new Error("Drive file was not stored");
		await removeAdminDriveUploadRow(id, owner);
		res.status(201).json(presentDriveFile(saved, config.filesPublicOrigin || `${req.protocol}://${req.get("host") ?? ""}`));
	} catch (error) { next(error); }
});

app.delete("/api/admin/drive/sessions/:id", requireAdmin, async (req: RequestWithAdmin, res, next) => {
	try {
		if (!req.adminUser) { res.status(401).json({ error: "登录状态已失效，请重新登录" }); return; }
		const id = typeof req.params.id === "string" ? req.params.id : "";
		if (!isDriveUploadId(id)) { res.status(404).json({ error: "上传任务不存在或已失效" }); return; }
		const removed = await discardAdminDriveUpload(id, driveOwner(req.adminUser));
		if (!removed) { res.status(404).json({ error: "上传任务不存在或已失效" }); return; }
		await removeStoredDriveFile(removed.storageName);
		res.status(204).end();
	} catch (error) { next(error); }
});

app.patch("/api/admin/drive/:id", requireAdmin, async (req: RequestWithAdmin, res, next) => {
	try {
		if (!req.adminUser) { res.status(401).json({ error: "登录状态已失效，请重新登录" }); return; }
		const id = Number(req.params.id);
		if (!Number.isSafeInteger(id) || id < 1) { res.status(400).json({ error: "文件编号无效" }); return; }
		const body = req.body && typeof req.body === "object" ? req.body as Record<string, unknown> : {};
		const hasPassword = body.accessPassword !== undefined || body.clearAccessPassword === true;
		const hasHint = Object.hasOwn(body, "accessPasswordHint");
		if (!hasPassword && !hasHint) { res.status(400).json({ error: "请填写访问密码" }); return; }
		const accessPassword = body.clearAccessPassword === true && !body.accessPassword ? null : parseAccessPassword(body.accessPassword);
		const accessPasswordHint = hasHint ? parseAccessPasswordHint(body.accessPasswordHint) : undefined;
		const saved = await updateAdminDriveAccessPassword(id, driveOwner(req.adminUser), { accessPassword, accessPasswordHint });
		if (!saved) { res.status(404).json({ error: "文件不存在" }); return; }
		res.json(presentDriveFile(saved, config.filesPublicOrigin || `${req.protocol}://${req.get("host") ?? ""}`));
	} catch (error) { next(error); }
});

app.delete("/api/admin/drive/:id", requireAdmin, async (req: RequestWithAdmin, res, next) => {
	try {
		if (!req.adminUser) { res.status(401).json({ error: "登录状态已失效，请重新登录" }); return; }
		const id = Number(req.params.id);
		if (!Number.isSafeInteger(id) || id < 1) { res.status(400).json({ error: "文件编号无效" }); return; }
		const removed = await deleteAdminDriveFile(id, driveOwner(req.adminUser));
		if (!removed) { res.status(404).json({ error: "文件不存在" }); return; }
		await removeStoredDriveFile(removed.storageName);
		res.status(204).end();
	} catch (error) { next(error); }
});

async function sendPublicDriveFile(req: Request, res: Response, next: NextFunction) {
	try {
		const token = typeof req.params.token === "string" ? req.params.token : "";
		if (!isDriveToken(token)) {
			res.status(404).type("text/plain; charset=utf-8").send("文件不存在或链接已失效。");
			return;
		}
		const file = await getAdminDriveFileByToken(token);
		const full = file ? adminDriveFilePath(adminDriveRoot, file.storageName) : null;
		if (!file || !full) {
			res.status(404).type("text/plain; charset=utf-8").send("文件不存在或链接已失效。");
			return;
		}
		if (file.accessPasswordHash) {
			const grants = accessGrantsFromRequest(req.header("cookie"), req.header("x-access-grant"), typeof req.query.access === "string" ? req.query.access : undefined);
			const unlocked = grants.some((grant) => readAccessGrant(grant, `drive:${file.id}`, file.accessPasswordHash ?? ""));
			if (!unlocked) {
				res.setHeader("Cache-Control", "no-store");
				res.setHeader("X-Content-Type-Options", "nosniff");
				res.setHeader("Referrer-Policy", "no-referrer");
				res.setHeader("X-Frame-Options", "DENY");
				if (req.method === "HEAD") { res.status(401).end(); return; }
				const passwordHint = file.accessPasswordHint?.trim() ?? "";
				if ((req.header("accept") ?? "").includes("text/html")) {
					res.status(200).type("html").setHeader("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'self'").send(drivePasswordPage(passwordHint, token));
					return;
				}
				res.status(401).json({ locked: true, error: "需要访问密码", ...(passwordHint ? { passwordHint } : {}) });
				return;
			}
		}
		let info;
		try {
			info = await stat(full);
		} catch {
			res.status(404).type("text/plain; charset=utf-8").send("文件不存在或链接已失效。");
			return;
		}
		if (!info.isFile()) {
			res.status(404).type("text/plain; charset=utf-8").send("文件不存在或链接已失效。");
			return;
		}
		const size = info.size;
		const rangeHeader = req.header("range");
		let start = 0;
		let end = Math.max(0, size - 1);
		if (rangeHeader) {
			const parsed = parseSingleByteRange(rangeHeader, size);
			if (parsed === null || parsed === "unsatisfiable") {
				res.status(416).setHeader("Content-Range", `bytes */${size}`).type("text/plain; charset=utf-8").send("请求的下载范围无效。");
				return;
			}
			start = parsed.start;
			end = parsed.end;
			res.status(206);
			res.setHeader("Content-Range", `bytes ${start}-${end}/${size}`);
		} else {
			res.status(200);
		}
		res.setHeader("Content-Type", file.mimeType || "application/octet-stream");
		res.setHeader("Content-Disposition", contentDispositionAttachment(file.originalName));
		res.setHeader("Content-Length", String(size === 0 ? 0 : end - start + 1));
		res.setHeader("Accept-Ranges", "bytes");
		res.setHeader("Cache-Control", file.accessPasswordHash ? "private, no-store" : "no-store");
		res.setHeader("X-Content-Type-Options", "nosniff");
		res.setHeader("Content-Security-Policy", "default-src 'none'; sandbox");
		res.setHeader("Referrer-Policy", "no-referrer");
		res.setHeader("X-Download-Options", "noopen");
		if (req.method === "HEAD") {
			res.end();
			return;
		}
		if (countsAsDriveDownload(req.method, rangeHeader, size)) await incrementAdminDriveDownload(file.id);
		if (size === 0) {
			res.end();
			return;
		}
		await pipeline(createReadStream(full, { start, end, highWaterMark: 1024 * 1024 }), res);
	} catch (error) {
		if (res.headersSent || res.writableEnded) return;
		next(error);
	}
}

app.post("/api/files/:token/unlock", async (req, res, next) => {
	try {
		const token = typeof req.params.token === "string" ? req.params.token : "";
		if (!isDriveToken(token)) { res.status(404).json({ error: "文件不存在或链接已失效" }); return; }
		const file = await getAdminDriveFileByToken(token);
		if (!file) { res.status(404).json({ error: "文件不存在或链接已失效" }); return; }
		if (!file.accessPasswordHash) { res.json({ ok: true, locked: false }); return; }
		const grant = await verifyAndApplyAccessPassword(`drive:${file.id}`, req.body?.password, file.accessPasswordHash, req);
		const secure = publicRequestOrigin(req).secure || req.secure;
		res.setHeader("Cache-Control", "no-store");
		res.setHeader("Set-Cookie", driveAccessCookie(token, grant, secure));
		res.json({ ok: true, locked: false });
	} catch (error) { next(error); }
});

app.get("/api/files/:token", sendPublicDriveFile);
app.get("/api/files/:token/:fileName", sendPublicDriveFile);
app.head("/api/files/:token", sendPublicDriveFile);
app.head("/api/files/:token/:fileName", sendPublicDriveFile);

const appScheduleAssetInput = z.object({
	abi: z.string().trim().max(50).default("universal"),
	fileName: z.string().trim().min(1).max(255),
	downloadUrl: z.string().trim().min(1),
	byteSize: z.number().int().nonnegative().default(0),
	driveFileId: z.number().int().positive().nullable().optional(),
});

type AppScheduleAsset = z.infer<typeof appScheduleAssetInput>;

const appScheduleReleaseInput = z.object({
	versionName: z.string().trim().min(1, "版本名称不能为空").max(50),
	versionCode: z.number().int().min(1, "版本号必须为正整数"),
	releaseNotes: z.string().max(10000).default(""),
	driveFileId: z.number().int().positive().nullable().optional(),
	downloadUrl: z.string().trim().min(1, "下载链接不能为空"),
	fileName: z.string().trim().min(1, "文件名不能为空").max(255),
	byteSize: z.number().int().nonnegative().default(0),
	assets: z.array(appScheduleAssetInput).optional().default([]),
	forceUpdate: z.boolean().optional().default(false),
});

type AppScheduleRelease = {
	id: string;
	versionName: string;
	versionCode: number;
	releaseNotes: string;
	driveFileId: number | null;
	downloadUrl: string;
	fileName: string;
	byteSize: number;
	publishedAt: string;
	assets?: AppScheduleAsset[];
	isActive?: boolean;
	forceUpdate?: boolean;
};

async function getScheduleReleasesList(): Promise<AppScheduleRelease[]> {
	const stored = (await getSiteSetting("app_releases_schedule")) as AppScheduleRelease[] | null;
	if (Array.isArray(stored) && stored.length > 0) {
		return stored.map((r) => ({ ...r, forceUpdate: Boolean(r.forceUpdate) }));
	}
	// 兼容迁移：若尚未创建列表，检查是否有单个遗留版本
	const legacy = (await getSiteSetting("app_release_schedule")) as (AppScheduleRelease & { id?: string }) | null;
	if (legacy && legacy.versionName && legacy.downloadUrl) {
		const single: AppScheduleRelease = {
			...legacy,
			id: legacy.id || `rel_${Date.now()}`,
			isActive: true,
			forceUpdate: Boolean(legacy.forceUpdate),
		};
		await saveSiteSetting("app_releases_schedule", [single]);
		return [single];
	}
	return [];
}

async function getActiveScheduleRelease(): Promise<AppScheduleRelease | null> {
	const list = await getScheduleReleasesList();
	if (list.length === 0) return null;
	return list.find((r) => r.isActive) || list[0] || null;
}

// 公开接口：获取福建师大课表最新发布版本信息（支持多架构 assets）
app.get("/api/app/schedule/latest", async (_req, res, next) => {
	try {
		const release = await getActiveScheduleRelease();
		if (!release || !release.versionName || !release.downloadUrl) {
			res.status(404).json({ error: "尚未发布课表安装包" });
			return;
		}
		res.setHeader("Cache-Control", "no-cache");
		res.json({
			id: release.id,
			versionName: release.versionName,
			versionCode: release.versionCode,
			releaseNotes: release.releaseNotes || "",
			downloadUrl: release.downloadUrl,
			apkFileName: release.fileName,
			apkSize: release.byteSize,
			publishedAt: release.publishedAt || new Date().toISOString(),
			forceUpdate: Boolean(release.forceUpdate),
			assets: (release.assets && release.assets.length > 0)
				? release.assets.map((asset) => ({
					abi: asset.abi,
					fileName: asset.fileName,
					downloadUrl: asset.downloadUrl,
					apkSize: asset.byteSize,
				}))
				: [
					{
						abi: "universal",
						fileName: release.fileName,
						downloadUrl: release.downloadUrl,
						apkSize: release.byteSize,
					},
				],
		});
	} catch (error) { next(error); }
});

// 公开接口：直接重定向到课表 APK 下载链接（支持指定版本/架构）
app.get("/api/app/schedule/download", async (req, res, next) => {
	try {
		const list = await getScheduleReleasesList();
		const requestedVersion = typeof req.query.version === "string" ? req.query.version.trim() : "";
		const requestedId = typeof req.query.id === "string" ? req.query.id.trim() : "";

		let release: AppScheduleRelease | null = null;
		if (requestedId) {
			release = list.find((r) => r.id === requestedId) || null;
		} else if (requestedVersion) {
			release = list.find((r) => r.versionName === requestedVersion || `v${r.versionName}` === requestedVersion) || null;
		}
		if (!release) {
			release = await getActiveScheduleRelease();
		}

		if (!release || !release.downloadUrl) {
			res.status(404).type("text/plain; charset=utf-8").send("尚未发布课表安装包。");
			return;
		}
		const requestedAbi = typeof req.query.abi === "string" ? req.query.abi.trim().toLowerCase() : "";
		if (requestedAbi && release.assets && release.assets.length > 0) {
			const matched = release.assets.find((a) => a.abi.toLowerCase() === requestedAbi)
				|| release.assets.find((a) => a.abi.toLowerCase() === "universal");
			if (matched && matched.downloadUrl) {
				res.redirect(302, matched.downloadUrl);
				return;
			}
		}
		res.redirect(302, release.downloadUrl);
	} catch (error) { next(error); }
});

// 管理接口：获取课表版本列表（包含历史记录）、当前激活版本及网盘中的 APK 文件列表
app.get("/api/admin/app-releases/schedule", requireAdmin, async (req: RequestWithAdmin, res, next) => {
	try {
		if (!req.adminUser) { res.status(401).json({ error: "登录状态已失效，请重新登录" }); return; }
		const [releases, listed] = await Promise.all([
			getScheduleReleasesList(),
			listAdminDriveFiles(driveOwner(req.adminUser)),
		]);
		const activeRelease = releases.find((r) => r.isActive) || releases[0] || null;
		const publicOrigin = config.filesPublicOrigin || `${req.protocol}://${req.get("host") ?? ""}`;
		const apkFiles = listed.items
			.filter((file) => file.originalName.toLowerCase().endsWith(".apk"))
			.map((file) => presentDriveFile(file, publicOrigin));
		const allDriveFiles = listed.items.map((file) => presentDriveFile(file, publicOrigin));
		res.json({
			release: activeRelease,
			releases,
			apkFiles,
			allDriveFiles,
			publicOrigin,
			githubSync: getScheduleGithubSyncStatus(),
		});
	} catch (error) { next(error); }
});

const syncScheduleGithubInput = z.object({
	tag: z.string().trim().max(64).optional(),
	force: z.boolean().optional(),
	forceUpdate: z.boolean().optional(),
	versionCode: z.number().int().positive().max(2_000_000_000).optional(),
}).default({});

// 管理接口：管理员在后台一键从 GitHub Releases 拉取最新课表 APK 到网盘并发布
app.post("/api/admin/app-releases/schedule/sync-github", requireAdmin, async (req: RequestWithAdmin, res, next) => {
	try {
		if (!req.adminUser) { res.status(401).json({ error: "登录状态已失效，请重新登录" }); return; }
		const input = syncScheduleGithubInput.parse(req.body ?? {});
		const publicOrigin = config.filesPublicOrigin || `${req.protocol}://${req.get("host") ?? ""}`;
		const result = await syncScheduleReleaseFromGithub({
			adminDriveRoot,
			publicOrigin,
			ownerAdmin: { id: req.adminUser.id, username: req.adminUser.username },
			getReleasesList: getScheduleReleasesList,
			saveReleases: async (updatedList, active) => {
				await saveSiteSetting("app_releases_schedule", updatedList);
				await saveSiteSetting("app_release_schedule", active);
			},
			tag: input.tag,
			force: Boolean(input.force),
			forceUpdate: input.forceUpdate,
			versionCode: input.versionCode ?? null,
		});
		res.status(result.synced ? 201 : 200).json(result);
	} catch (error) { next(error); }
});

// 自动化接口：供 GitHub Actions Release 完成后携带密钥自动触发拉取并发布
app.post("/api/app/schedule/sync-github", async (req, res, next) => {
	try {
		const expectedToken = config.scheduleReleaseSync.syncToken;
		if (!expectedToken) {
			res.status(503).json({ error: "未配置 SCHEDULE_RELEASE_SYNC_TOKEN，自动同步回调未启用" });
			return;
		}
		const authHeader = req.get("authorization") ?? "";
		const bearer = /^Bearer\s+(.+)$/iu.exec(authHeader)?.[1] ?? "";
		const headerToken = req.get("x-sync-token") ?? "";
		if (!verifySyncToken(bearer || headerToken, expectedToken)) {
			res.status(401).json({ error: "同步密钥校验失败" });
			return;
		}
		const input = syncScheduleGithubInput.parse(req.body ?? {});
		const publicOrigin = config.filesPublicOrigin || `${req.protocol}://${req.get("host") ?? ""}`;
		const result = await syncScheduleReleaseFromGithub({
			adminDriveRoot,
			publicOrigin,
			getReleasesList: getScheduleReleasesList,
			saveReleases: async (updatedList, active) => {
				await saveSiteSetting("app_releases_schedule", updatedList);
				await saveSiteSetting("app_release_schedule", active);
			},
			tag: input.tag,
			force: Boolean(input.force),
			forceUpdate: input.forceUpdate,
			versionCode: input.versionCode ?? null,
		});
		res.status(result.synced ? 201 : 200).json(result);
	} catch (error) { next(error); }
});

// 管理接口：新建并发布课表版本（保留历史记录，追加到列表开头并设为当前生效版本）
app.post("/api/admin/app-releases/schedule", requireAdmin, async (req: RequestWithAdmin, res, next) => {
	try {
		if (!req.adminUser) { res.status(401).json({ error: "登录状态已失效，请重新登录" }); return; }
		const input = appScheduleReleaseInput.parse(req.body);
		const existingList = await getScheduleReleasesList();

		const newReleaseId = `rel_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
		const newRelease: AppScheduleRelease = {
			id: newReleaseId,
			versionName: input.versionName,
			versionCode: input.versionCode,
			releaseNotes: input.releaseNotes,
			driveFileId: input.driveFileId ?? null,
			downloadUrl: input.downloadUrl,
			fileName: input.fileName,
			byteSize: input.byteSize,
			publishedAt: new Date().toISOString(),
			assets: input.assets || [],
			isActive: true,
			forceUpdate: Boolean(input.forceUpdate),
		};

		// 设新发布的版本为激活状态，历史所有旧版本保留在列表中
		const updatedList = [
			newRelease,
			...existingList.map((r) => ({ ...r, isActive: false })),
		];

		await saveSiteSetting("app_releases_schedule", updatedList);
		await saveSiteSetting("app_release_schedule", newRelease);

		res.status(201).json(newRelease);
	} catch (error) { next(error); }
});

// 管理接口：将指定历史版本切换为当前生效版本（支持版本回滚或激活）
app.post("/api/admin/app-releases/schedule/:id/active", requireAdmin, async (req: RequestWithAdmin, res, next) => {
	try {
		if (!req.adminUser) { res.status(401).json({ error: "登录状态已失效，请重新登录" }); return; }
		const id = req.params.id;
		const list = await getScheduleReleasesList();
		const target = list.find((r) => r.id === id);
		if (!target) {
			res.status(404).json({ error: "未找到该历史发布版本" });
			return;
		}
		const updatedList = list.map((r) => ({
			...r,
			isActive: r.id === id,
		}));
		const newActive = updatedList.find((r) => r.id === id) || target;
		await saveSiteSetting("app_releases_schedule", updatedList);
		await saveSiteSetting("app_release_schedule", newActive);
		res.json({ success: true, activeRelease: newActive, releases: updatedList });
	} catch (error) { next(error); }
});

// 管理接口：删除指定的某一条历史发布版本
app.delete("/api/admin/app-releases/schedule/:id", requireAdmin, async (req: RequestWithAdmin, res, next) => {
	try {
		if (!req.adminUser) { res.status(401).json({ error: "登录状态已失效，请重新登录" }); return; }
		const id = req.params.id;
		const list = await getScheduleReleasesList();
		const remaining = list.filter((r) => r.id !== id);

		let activeRelease: AppScheduleRelease | null = null;
		if (remaining.length > 0) {
			if (!remaining.some((r) => r.isActive)) {
				remaining[0].isActive = true;
			}
			activeRelease = remaining.find((r) => r.isActive) || remaining[0];
			await saveSiteSetting("app_releases_schedule", remaining);
			await saveSiteSetting("app_release_schedule", activeRelease);
		} else {
			await deleteSiteSetting("app_releases_schedule");
			await deleteSiteSetting("app_release_schedule");
		}
		res.json({ success: true, remainingCount: remaining.length, activeRelease, releases: remaining });
	} catch (error) { next(error); }
});

// 管理接口：下架/清除全部课表版本下载源
app.delete("/api/admin/app-releases/schedule", requireAdmin, async (req: RequestWithAdmin, res, next) => {
	try {
		if (!req.adminUser) { res.status(401).json({ error: "登录状态已失效，请重新登录" }); return; }
		await deleteSiteSetting("app_releases_schedule");
		await deleteSiteSetting("app_release_schedule");
		res.json({ success: true });
	} catch (error) { next(error); }
});


mountAgentRoutes(app, { requireAdmin, imageUpload: agentImageUpload });

app.use((error: unknown, req: Request, res: Response, _next: NextFunction) => {
	if (error instanceof ImageRejectedError) {
		res.status(error.statusCode).json({ error: error.message });
		return;
	}
	if (error instanceof KbError) {
		res.status(error.statusCode).json({ error: error.code, message: error.message });
		return;
	}
	if (error instanceof DriveError) {
		res.status(error.status).json({ error: error.message });
		return;
	}
	if (error instanceof CompilerError) {
		res.status(error.statusCode).json({ error: error.message, code: error.code });
		return;
	}
	if (error instanceof multer.MulterError) {
		const driveUpload = req.path === "/api/admin/drive";
		if (error.code === "LIMIT_FILE_SIZE") {
			const message = driveUpload ? "文件不能超过 2GB" : req.path === "/api/agent/images" ? "图片不能超过 8MB" : "Media file is too large";
			res.status(413).json({ error: message });
			return;
		}
		res.status(400).json({ error: driveUpload ? "上传失败，请重新选择一个不超过 2GB 的文件" : "Unsupported media upload" });
		return;
	}
	if (error instanceof AccessPasswordError) {
		res.status(error.statusCode).json({
			error: error.message,
			locked: error.statusCode === 401 || error.statusCode === 429,
			inCooldown: error.statusCode === 429,
			remainingAttempts: error.remainingAttempts,
			cooldownSeconds: error.cooldownSeconds,
			lockedUntil: error.lockedUntil,
		});
		return;
	}
	if (error instanceof SyntaxError && "status" in error && (error as { status?: number }).status === 400) {
		res.status(400).json({ error: "invalid_request", message: "请求体不是有效的 JSON" });
		return;
	}
	if (error instanceof z.ZodError) {
		res.status(400).json({ error: "Invalid request", details: error.flatten() });
		return;
	}
	const code = databaseErrorCode(error);
	if (code && unavailableDatabaseErrors.has(code)) {
		res.status(503).json({ error: "Database unavailable" });
		return;
	}
	if (code && conflictingDatabaseErrors.has(code)) {
		res.status(409).json({ error: "Database conflict" });
		return;
	}
	if (code && invalidDatabaseValueErrors.has(code)) {
		res.status(400).json({ error: "Invalid database value" });
		return;
	}
	const osCode = typeof error === "object" && error !== null && "code" in error ? String((error as { code?: unknown }).code ?? "") : "";
	if (osCode === "ENOSPC") {
		res.status(507).json({ error: "服务器磁盘空间不足" });
		return;
	}
	if (error instanceof Error && "statusCode" in error && (error as { statusCode?: number }).statusCode === 409) {
		res.status(409).json({ error: error.message });
		return;
	}
	console.error(error);
	res.status(500).json({ error: "Internal server error" });
});

const server = app.listen(config.port, config.host, () => {
	const displayHost = config.host.includes(":") ? `[${config.host}]` : config.host;
	console.log(`Jayson's Blog API listening on http://${displayHost}:${config.port}`);
	warmIpLocation();

	const autoSyncMinutes = config.scheduleReleaseSync.autoSyncMinutes;
	if (autoSyncMinutes > 0 && config.filesPublicOrigin) {
		const runAutoSync = () => {
			void syncScheduleReleaseFromGithub({
				adminDriveRoot,
				publicOrigin: config.filesPublicOrigin,
				getReleasesList: getScheduleReleasesList,
				saveReleases: async (updatedList, active) => {
					await saveSiteSetting("app_releases_schedule", updatedList);
					await saveSiteSetting("app_release_schedule", active);
				},
			}).then((result) => {
				if (result.synced) {
					console.log(`[schedule-release-sync] ${result.message}`);
				}
			}).catch((error: unknown) => {
				const reason = error instanceof Error ? error.message : String(error);
				console.warn(`[schedule-release-sync] 定时检查 GitHub Releases 未同步：${reason}`);
			});
		};
		setTimeout(runAutoSync, 90_000).unref();
		setInterval(runAutoSync, autoSyncMinutes * 60_000).unref();
	}
});
server.requestTimeout = 2 * 60 * 60 * 1000;
server.timeout = 0;

// The PlantUML renderer is a separate JVM; make sure it dies with the API
// instead of lingering as an orphan (a SIGKILL still leaves it behind, which is
// what the idle shutdown in puml.ts is for).
process.once("exit", () => shutdownPuml());
for (const signal of ["SIGINT", "SIGTERM"] as const) {
	process.once(signal, () => {
		shutdownPuml();
		process.exit(0);
	});
}
