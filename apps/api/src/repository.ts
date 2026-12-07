import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { ResultSetHeader, RowDataPacket } from "mysql2";
import type mysql from "mysql2/promise";
import nodemailer from "nodemailer";
import { commentEmailCodeDigest, createEmailCode, emailCodeMatches, type EmailCodeScope } from "./emailCode.js";
import { renderVerificationCodeEmail, renderNotificationEmail } from "./mailTemplates.js";
import { resolveAccessSecret } from "./accessPassword.js";
import { derivePassword } from "./passwordKdf.js";
import { UserDeletionBlockedError, userOwnsKnowledgeData } from "./knowledge/index.js";
import { pool } from "./db.js";
import { displayIpLocation, locateIp } from "./ipLocation.js";
import { config } from "./config.js";
import { migrateUserFile } from "./storage.js";
import type { AuthorActivityDay, AuthorLearningProgress, AuthorProfile, AuthorProfileDetails, AuthorSkill, Category, Changelog, ClipboardContentType, FeedbackEntry, FriendLink, ManagedPage, ManagedPageKey, Paginated, Post, PostSummary, Tag, UserClipboard, UserStorageItem } from "./types.js";

const ADMIN_PASSWORD_KEYLEN = 64;
const ADMIN_SESSION_DAYS = 7;
const COMMENT_PASSWORD_KEYLEN = 64;
const COMMENT_SESSION_DAYS = 30;
export const OIDC_ONLY_COMMENT_PASSWORD = "oidc";
const COMMENT_EMAIL_CODE_TTL_MINUTES = 15;
export const USER_SPACE_SERVER_LIMIT_BYTES = 30 * 1024 * 1024;
export const USER_SPACE_CF_LIMIT_BYTES = 50 * 1024 * 1024;
export const USER_SPACE_LIMIT_BYTES = USER_SPACE_SERVER_LIMIT_BYTES;

export async function getUserSpaceQuotaLimit(userId: number, conn?: mysql.Connection | mysql.PoolConnection): Promise<number> {
	const client = (conn || pool) as mysql.Connection;
	const [[row]] = await client.query<RowDataPacket[]>(
		"SELECT storage_location FROM comment_users WHERE id = ? LIMIT 1",
		[userId]
	);
	if (row?.storage_location === "cloudflare") {
		return USER_SPACE_CF_LIMIT_BYTES;
	}
	return USER_SPACE_SERVER_LIMIT_BYTES;
}
export const PRESET_AVATAR_PATHS = Object.freeze([
	...Array.from({ length: 14 }, (_, index) => `/avatars/头像 女孩 (${index}).svg`),
	...Array.from({ length: 7 }, (_, index) => `/avatars/头像 男孩 (${index}).svg`),
]);

type CommentMailSettings = {
	host: string;
	port: number;
	secure: boolean;
	user: string;
	password: string;
	from: string;
	siteName: string;
	notificationEmails: string[];
};

let commentMailer: { key: string; transport: nodemailer.Transporter } | null = null;

function readMailFlag(value: unknown, fallback: boolean) {
	if (typeof value === "boolean") return value;
	if (typeof value === "number") return value !== 0;
	if (typeof value === "string") {
		const text = value.trim().toLowerCase();
		if (["true", "1", "yes", "on"].includes(text)) return true;
		if (["false", "0", "no", "off"].includes(text)) return false;
	}
	return fallback;
}

function isMailbox(value: string) {
	return /^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(value);
}

// Port 465 speaks TLS immediately. Ports 25, 587 and 2525 start in cleartext and
// upgrade with STARTTLS. The admin switch means "encrypt this connection".
function smtpConnectionMode(port: number, secureRequested: boolean) {
	if (port === 465) return { secure: true, requireTLS: false };
	if (port === 25 || port === 587 || port === 2525) return { secure: false, requireTLS: secureRequested };
	return { secure: secureRequested, requireTLS: false };
}

function describeCommentMailError(error: unknown, password: string) {
	const err = error && typeof error === "object" ? error as { code?: unknown; responseCode?: unknown; response?: unknown; message?: unknown } : {};
	const raw = String(err.response || err.message || error || "邮件发送失败");
	const response = (password ? raw.split(password).join("******") : raw).replace(/\s+/g, " ").trim().slice(0, 280);
	const code = String(err.code ?? "");
	const responseCode = Number(err.responseCode);
	if (code === "EAUTH" || responseCode === 535 || responseCode === 534) return `邮箱服务器拒绝了登录，请核对 SMTP 用户名和授权码。${response ? `（${response}）` : ""}`;
	if (/certificate|self[- ]signed|UNABLE_TO_VERIFY|altnames/i.test(response)) return `连接邮箱服务器时证书校验失败。${response ? `（${response}）` : ""}`;
	if (code === "ETLS" || /STARTTLS|wrong version number|ssl routines/i.test(response)) return `邮箱服务器的加密方式不匹配，请核对端口和 SSL / TLS 开关。${response ? `（${response}）` : ""}`;
	if (["ETIMEDOUT", "ESOCKET", "ECONNECTION", "EDNS", "ECONNREFUSED", "ENOTFOUND"].includes(code)) return `无法连接邮箱服务器，请核对主机、端口和加密方式。${response ? `（${response}）` : ""}`;
	return `验证码邮件发送失败：${response || "邮件服务器没有接受这封邮件"}`;
}

async function commentMailSettings(): Promise<CommentMailSettings> {
	const stored = await getSiteSetting("comments");
	const value = stored && typeof stored === "object" ? stored as Record<string, unknown> : {};
	const env = process.env;
	const host = String(value.smtpHost ?? env.SMTP_HOST ?? "").trim();
	const port = Number(value.smtpPort ?? env.SMTP_PORT ?? 465) || 465;
	const secure = readMailFlag(value.smtpSecure, readMailFlag(env.SMTP_SECURE, port === 465));
	const user = String(value.smtpUsername ?? env.SMTP_USER ?? "").trim();
	const password = String(value.smtpPassword ?? env.SMTP_PASSWORD ?? "").trim();
	const configuredFrom = String(value.senderEmail ?? value.smtpFrom ?? env.SMTP_FROM ?? "").trim();
	const from = isMailbox(configuredFrom) ? configuredFrom : user;
	const notificationValue = value.notificationEmails ?? value.adminNotificationEmail ?? env.ADMIN_NOTIFICATION_EMAIL ?? "";
	const notificationEmails = (Array.isArray(notificationValue) ? notificationValue : String(notificationValue).split(/[;,\n]/u)).map(String).map((item) => item.trim()).filter((item) => /^\S+@\S+\.\S+$/u.test(item)).slice(0, 30);
	return { host, port, secure, user, password, from, siteName: String(value.senderName ?? env.SMTP_SITE_NAME ?? "Jayson's Blog").replace(/[\r\n]+/g, " ").trim() || "Jayson's Blog", notificationEmails };
}

async function sendCommentMail(to: string | string[], subject: string, text: string, html?: string) {
	const settings = await commentMailSettings();
	if (!settings.host || !settings.user || !settings.password || !isMailbox(settings.from)) return { sent: false, error: "邮箱服务还没有配置完整，请在后台填写 SMTP 主机、用户名、授权码和发件邮箱。" };
	const mode = smtpConnectionMode(settings.port, settings.secure);
	// Strict providers accept mail only when the visible sender is the authenticated mailbox.
	const address = isMailbox(settings.user) ? settings.user : settings.from;
	const recipients = (Array.isArray(to) ? to : [to]).map((item) => item.trim()).filter(Boolean);
	const key = [settings.host, settings.port, mode.secure, mode.requireTLS, settings.user, settings.password, address].join("\n");
	if (!commentMailer || commentMailer.key !== key) {
		commentMailer = { key, transport: nodemailer.createTransport({ host: settings.host, port: settings.port, secure: mode.secure, requireTLS: mode.requireTLS, auth: { user: settings.user, pass: settings.password }, connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 20_000, tls: { servername: settings.host } }) };
	}
	try {
		const fullSubject = subject.startsWith("【") ? subject : `${settings.siteName} ${subject}`.trim();
		await commentMailer.transport.sendMail({
			from: { name: settings.siteName, address },
			to: recipients,
			envelope: { from: address, to: recipients },
			subject: fullSubject,
			text,
			...(html ? { html } : {}),
		});
		return { sent: true };
	} catch (error) {
		commentMailer = null;
		console.warn("[comment-mail] send failed:", error instanceof Error ? error.message : error);
		return { sent: false, error: describeCommentMailError(error, settings.password) };
	}
}

async function notifyCommentAdmins(subject: string, lines: string[], enabledKey?: string) {
	try {
		const settings = await commentMailSettings();
		if (enabledKey) {
			const stored = await getSiteSetting("comments");
			const value = stored && typeof stored === "object" ? stored as Record<string, unknown> : {};
			if (value[enabledKey] === false) return;
		}
		if (!settings.notificationEmails.length) return;
		const siteUrl = process.env.CLIENT_ORIGIN || "https://blog.fjayson.com";
		const rendered = renderNotificationEmail({ siteName: settings.siteName, title: subject, lines, siteUrl });
		const result = await sendCommentMail(settings.notificationEmails, rendered.subject, rendered.text, rendered.html);
		if (!result.sent) console.warn("[comment-mail] notification failed:", result.error);
	} catch (error) {
		console.warn("[comment-mail] notification failed:", error instanceof Error ? error.message : error);
	}
}

const AUDIT_IP_SQL = "CASE WHEN ip LIKE '::ffff:%' THEN SUBSTRING(ip, 8) ELSE ip END";
const AUDIT_TEXT_LIMITS = {
	ip: 128,
	method: 16,
	path: 512,
	action: 255,
	actorRole: 32,
	actorId: 128,
	actorAccount: 128,
	clientName: 255,
	clientUa: 512,
} as const;
const AUDIT_SENSITIVE_FIELD = /pass(word)?|secret|token|authorization|cookie|session|credential|private[-_]?key|api[-_]?key|otp|captcha|verification[-_]?code|email[-_]?code|recovery|challenge|grant|access|ticket|signature|content|markdown|body/i;

export type AuditLogInput = {
	createdAt?: Date | string;
	ip?: unknown;
	method?: unknown;
	path?: unknown;
	action?: unknown;
	statusCode?: unknown;
	actorRole?: unknown;
	actorId?: unknown;
	actorAccount?: unknown;
	clientName?: unknown;
	clientUa?: unknown;
	requestPayload?: unknown;
	durationMs?: unknown;
};

export type AuditLogFilters = {
	page?: number;
	limit?: number;
	keyword?: string;
	method?: string;
	actorRole?: string;
	isAdmin?: boolean;
	path?: string;
	viewMode?: "timeline" | "ip";
	groupLogPreviewLimit?: number;
};

export type AdminUser = {
	id: number;
	username: string;
	displayName: string;
	role: "admin" | "superadmin";
	isActive: boolean;
	createdAt: string;
	updatedAt: string;
	lastLoginAt: string | null;
};

export type AdminPrincipal = AdminUser | { id: null; username: string; displayName: string; role: "legacy"; isActive: true };

const DUMMY_PASSWORD_SALT = "11".repeat(16);

async function hashAdminPassword(password: string, salt = randomBytes(16).toString("hex")) {
	const derived = (await derivePassword(password, salt, ADMIN_PASSWORD_KEYLEN)).toString("hex");
	return `scrypt$${salt}$${derived}`;
}

async function verifyAdminPassword(password: string, encoded: string | null) {
	return verifyScryptPassword(password, encoded);
}

async function verifyScryptPassword(password: string, encoded: string | null) {
	const parts = encoded?.split("$") ?? [];
	const wellFormed = parts.length === 3 && parts[0] === "scrypt" && parts[1] && parts[2] && parts[2].length % 2 === 0;
	const salt = wellFormed ? parts[1]! : DUMMY_PASSWORD_SALT;
	const keylen = wellFormed ? parts[2]!.length / 2 : 64;
	const actual = await derivePassword(password, salt, keylen);
	if (!wellFormed) return false;
	const expected = Buffer.from(parts[2]!, "hex");
	return actual.length === expected.length && timingSafeEqual(actual, expected);
}

function mapAdminUser(row: RowDataPacket): AdminUser {
	return {
		id: Number(row.id),
		username: String(row.username),
		displayName: String(row.display_name || row.username),
		role: row.role === "superadmin" ? "superadmin" : "admin",
		isActive: Boolean(Number(row.is_active)),
		createdAt: String(row.created_at),
		updatedAt: String(row.updated_at),
		lastLoginAt: row.last_login_at ? String(row.last_login_at) : null,
	};
}

function sessionHash(token: string) {
	return createHash("sha256").update(token).digest("hex");
}

export async function hashCommentPassword(password: string, salt = randomBytes(16).toString("hex")) {
	const derived = (await derivePassword(password, salt, COMMENT_PASSWORD_KEYLEN)).toString("hex");
	return `scrypt$${salt}$${derived}`;
}

export async function verifyCommentPassword(password: string, encoded: string | null) {
	return verifyScryptPassword(password, encoded);
}

export function randomPresetAvatar() {
	return PRESET_AVATAR_PATHS[Math.floor(Math.random() * PRESET_AVATAR_PATHS.length)] ?? PRESET_AVATAR_PATHS[0];
}

export function presetAvatarForSeed(seed: number) {
	const index = Math.abs(Math.trunc(seed)) % PRESET_AVATAR_PATHS.length;
	return PRESET_AVATAR_PATHS[index] ?? PRESET_AVATAR_PATHS[0];
}

function mapCommentUser(row: RowDataPacket) {
	return {
		id: Number(row.id),
		account: String(row.account),
		username: String(row.account),
		nickname: String(row.nickname),
		displayName: String(row.nickname),
		avatar: String(row.avatar_url || randomPresetAvatar()),
		email: row.email ? String(row.email) : null,
		isAdmin: Boolean(Number(row.is_admin)),
		storageLocation: (row.storage_location as "server" | "cloudflare" | null) || null,
		storageLocationSwitchedAt: row.storage_location_switched_at ? String(row.storage_location_switched_at) : null,
		storageLocationSelected: Boolean(row.storage_location),
		createdAt: String(row.created_at),
		lastLoginAt: row.last_login_at ? String(row.last_login_at) : null,
	};
}

type RawPost = RowDataPacket & {
	id: number;
	slug: string;
	filename: string | null;
	title: string;
	excerpt: string;
	content?: string;
	cover: string | null;
	top_image: string | null;
	access_password_hash: string | null;
	access_password_hint: string | null;
	limit_views_per_client?: number | boolean | null;
	max_views_per_client?: number | null;
	category_id: number | null;
	category_name: string | null;
	category_slug: string | null;
	categories_json: string | null;
	tags_json: string | null;
	pinned: number;
	views: number;
	words: number;
	minutes: number;
	published_at: string | null;
	updated_at: string;
};

const tagProjection = `
  COALESCE((
    SELECT JSON_ARRAYAGG(JSON_OBJECT('id', t.id, 'name', t.name, 'slug', t.slug))
    FROM post_tags pt
    INNER JOIN tags t ON t.id = pt.tag_id
    WHERE pt.post_id = p.id
  ), JSON_ARRAY()) AS tags_json`;

const categoryProjection = `
  COALESCE((
    SELECT JSON_ARRAYAGG(JSON_OBJECT('id', c2.id, 'name', c2.name, 'slug', c2.slug))
    FROM post_categories pc
    INNER JOIN categories c2 ON c2.id = pc.category_id
    WHERE pc.post_id = p.id
  ), JSON_ARRAY()) AS categories_json`;

function parseTags(value: unknown): Tag[] {
	if (Array.isArray(value)) return value as Tag[];
	if (typeof value !== "string" || !value) return [];
	try {
		const parsed: unknown = JSON.parse(value);
		return Array.isArray(parsed) ? (parsed as Tag[]) : [];
	} catch {
		return [];
	}
}

function parseCategories(value: unknown): Pick<Category, "name" | "slug">[] {
	if (Array.isArray(value)) return value as Pick<Category, "name" | "slug">[];
	if (typeof value !== "string" || !value) return [];
	try {
		const parsed: unknown = JSON.parse(value);
		return Array.isArray(parsed) ? parsed as Pick<Category, "name" | "slug">[] : [];
	} catch {
		return [];
	}
}

function parseJsonArray<T>(value: unknown): T[] {
	if (Array.isArray(value)) return value as T[];
	if (typeof value !== "string" || !value) return [];
	try {
		const parsed: unknown = JSON.parse(value);
		return Array.isArray(parsed) ? (parsed as T[]) : [];
	} catch {
		return [];
	}
}

function parseJsonObject(value: unknown): Record<string, unknown> {
	if (typeof value === "object" && value !== null && !Array.isArray(value)) return value as Record<string, unknown>;
	if (typeof value !== "string" || !value) return {};
	try {
		const parsed: unknown = JSON.parse(value);
		return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
	} catch {
		return {};
	}
}

function profileText(value: unknown, maximum: number) {
	return typeof value === "string" ? value.trim().slice(0, maximum) : "";
}

function profileNumber(value: unknown) {
	const number = Number(value);
	return Number.isFinite(number) ? Math.max(0, Math.min(100, Math.round(number))) : 0;
}

function normalizeAuthorProfile(value: unknown): AuthorProfileDetails {
	const profile = parseJsonObject(value);
	const skills = Array.isArray(profile.skills) ? profile.skills.slice(0, 24).flatMap((item): AuthorSkill[] => {
		const skill = parseJsonObject(item);
		const name = profileText(skill.name, 80);
		return name ? [{ name, level: profileNumber(skill.level), description: profileText(skill.description, 240), icon: profileText(skill.icon, 80) || null }] : [];
	}) : [];
	const learningProgress = Array.isArray(profile.learningProgress) ? profile.learningProgress.slice(0, 24).flatMap((item): AuthorLearningProgress[] => {
		const learning = parseJsonObject(item);
		const name = profileText(learning.name, 120);
		return name ? [{ name, progress: profileNumber(learning.progress), description: profileText(learning.description, 240), status: profileText(learning.status, 80) || null }] : [];
	}) : [];
	return {
		headline: profileText(profile.headline, 160),
		introduction: profileText(profile.introduction, 5000),
		location: profileText(profile.location, 120),
		website: profileText(profile.website, 2000) || null,
		skills,
		learningProgress,
	};
}

function mapAuthor(row: RowDataPacket | undefined): AuthorProfile | null {
	if (!row) return null;
	return {
		name: String(row.name),
		bio: String(row.bio),
		avatar: String(row.avatar),
		email: row.email ? String(row.email) : null,
		githubUrl: row.github_url ? String(row.github_url) : null,
		qqUrl: row.qq_url ? String(row.qq_url) : null,
		rssUrl: row.rss_url ? String(row.rss_url) : null,
		links: parseJsonArray<{ label: string; url: string; icon?: string | null }>(row.links),
		profile: normalizeAuthorProfile(row.profile),
	};
}

function mapPost(row: RawPost): Post {
	const categories = parseCategories(row.categories_json);
	const legacyCategory = row.category_name && row.category_slug
		? { id: Number(row.category_id), name: row.category_name, slug: row.category_slug }
		: null;
	const normalizedCategories = categories.length ? categories : (legacyCategory ? [legacyCategory] : []);
	const hasAccessPassword = Boolean(row.access_password_hash);
	return {
		id: row.id,
		slug: row.slug,
		filename: row.filename || row.slug,
		title: row.title,
		excerpt: row.excerpt,
		content: row.content ?? "",
		cover: row.cover,
		topImage: row.top_image,
		hasAccessPassword,
		accessPasswordHint: hasAccessPassword ? (row.access_password_hint?.trim() || "") : "",
		accessPasswordHash: row.access_password_hash ?? null,
		limitViewsPerClient: Boolean(Number(row.limit_views_per_client)),
		maxViewsPerClient: row.max_views_per_client !== null && row.max_views_per_client !== undefined ? Number(row.max_views_per_client) : null,
		// Keep the legacy category_id projection stable for existing clients;
		// categories carries the complete multi-category association.
		category: legacyCategory ?? normalizedCategories[0] ?? null,
		categories: normalizedCategories,
		tags: parseTags(row.tags_json),
		pinned: Boolean(row.pinned),
		views: row.views,
		words: row.words,
		minutes: row.minutes,
		publishedAt: row.published_at,
		updatedAt: row.updated_at,
	};
}

function summary(post: Post): PostSummary {
	const { content: _content, accessPasswordHash: _hash, ...value } = post;
	return value;
}

export type ListPostFilters = {
	page: number;
	pageSize: number;
	category?: string;
	tag?: string;
	query?: string;
};

export async function listPosts(filters: ListPostFilters): Promise<Paginated<PostSummary>> {
	const where = ["p.status = 'published'"];
	const params: Array<string | number> = [];

	if (filters.category) {
		where.push("(c.slug = ? OR c.name = ? OR EXISTS (SELECT 1 FROM post_categories fpc INNER JOIN categories fc ON fc.id = fpc.category_id WHERE fpc.post_id = p.id AND (fc.slug = ? OR fc.name = ?)))");
		params.push(filters.category);
		params.push(filters.category);
		params.push(filters.category);
		params.push(filters.category);
	}
	if (filters.tag) {
		where.push("EXISTS (SELECT 1 FROM post_tags fpt INNER JOIN tags ft ON ft.id = fpt.tag_id WHERE fpt.post_id = p.id AND (ft.slug = ? OR ft.name = ?))");
		params.push(filters.tag);
		params.push(filters.tag);
	}
	if (filters.query) {
		where.push("(p.title LIKE ? OR p.excerpt LIKE ? OR p.content LIKE ?)");
		const value = `%${filters.query}%`;
		params.push(value, value, value);
	}

	const clause = `WHERE ${where.join(" AND ")}`;
	const [[count]] = await pool.query<RowDataPacket[]>(
		`SELECT COUNT(*) AS total FROM posts p LEFT JOIN categories c ON c.id = p.category_id ${clause}`,
		params,
	);
	const total = Number(count.total ?? 0);
	const offset = (filters.page - 1) * filters.pageSize;
	const [rows] = await pool.query<RawPost[]>(
		`SELECT p.id, p.slug, p.filename, p.title, p.excerpt, p.cover, p.top_image, p.access_password_hash, p.access_password_hint, p.limit_views_per_client, p.max_views_per_client, p.category_id, p.pinned, p.views, p.words, p.minutes,
			 p.published_at, p.updated_at, c.name AS category_name, c.slug AS category_slug, ${categoryProjection}, ${tagProjection}
		 FROM posts p LEFT JOIN categories c ON c.id = p.category_id
		 ${clause}
		 ORDER BY p.pinned DESC,
			CASE p.slug
				WHEN 'journal' THEN 0
				WHEN 'guide/index' THEN 1
				WHEN 'code-examples' THEN 2
				WHEN 'guide/layout-system' THEN 3
				WHEN 'guide/wiki-link' THEN 4
				WHEN 'encrypted-demo' THEN 5
				WHEN 'katex-math-example' THEN 6
				WHEN 'mdx-example' THEN 7
				WHEN 'markdown-extended' THEN 8
				WHEN 'markdown-mermaid' THEN 9
				WHEN 'markdown-plantuml' THEN 10
				WHEN 'markdown-tutorial' THEN 11
				WHEN 'video' THEN 12
				ELSE 999
			END ASC,
			p.published_at DESC, p.id DESC
		 LIMIT ? OFFSET ?`,
		[...params, filters.pageSize, offset],
	);

	return {
		items: rows.map((row) => summary(mapPost(row))),
		page: filters.page,
		pageSize: filters.pageSize,
		total,
		totalPages: Math.max(1, Math.ceil(total / filters.pageSize)),
	};
}

export async function getPostBySlug(slug: string, countView = true) {
	const [rows] = await pool.query<RawPost[]>(
		`SELECT p.id, p.slug, p.filename, p.title, p.excerpt, p.content, p.cover, p.top_image, p.access_password_hash, p.access_password_hint, p.limit_views_per_client, p.max_views_per_client, p.category_id, p.pinned, p.views, p.words, p.minutes,
			 p.published_at, p.updated_at, c.name AS category_name, c.slug AS category_slug, ${categoryProjection}, ${tagProjection}
		 FROM posts p LEFT JOIN categories c ON c.id = p.category_id
		 WHERE p.slug = ? AND p.status = 'published' LIMIT 1`,
		[slug],
	);
	if (!rows[0]) return null;
	if (countView) {
		await pool.execute("UPDATE posts SET views = views + 1 WHERE id = ?", [rows[0].id]);
		rows[0].views += 1;
	}
	return mapPost(rows[0]);
}

export async function listCategories(): Promise<Category[]> {
	const [rows] = await pool.query<RowDataPacket[]>(
		`SELECT c.id, c.name, c.slug, c.description, COUNT(DISTINCT p.id) AS postCount
		 FROM categories c LEFT JOIN post_categories pc ON pc.category_id = c.id
		 LEFT JOIN posts p ON p.id = pc.post_id AND p.status = 'published'
		 GROUP BY c.id HAVING COUNT(DISTINCT p.id) > 0 ORDER BY postCount DESC, c.name ASC`,
	);
	return rows.map((row) => ({
		id: Number(row.id),
		name: String(row.name),
		slug: String(row.slug),
		description: String(row.description),
		postCount: Number(row.postCount),
	}));
}

export async function listTags(): Promise<Tag[]> {
	const [rows] = await pool.query<RowDataPacket[]>(
		`SELECT t.id, t.name, t.slug, COUNT(p.id) AS postCount
		 FROM tags t LEFT JOIN post_tags pt ON pt.tag_id = t.id
		 LEFT JOIN posts p ON p.id = pt.post_id AND p.status = 'published'
		 GROUP BY t.id HAVING COUNT(p.id) > 0 ORDER BY postCount DESC, t.name ASC`,
	);
	return rows.map((row) => ({
		id: Number(row.id),
		name: String(row.name),
		slug: String(row.slug),
		postCount: Number(row.postCount),
	}));
}

export async function archivePosts() {
	const [rows] = await pool.query<RowDataPacket[]>(
		`SELECT YEAR(p.published_at) AS year, p.id, p.slug, p.title, p.published_at, c.name AS category, p.access_password_hash
		 FROM posts p LEFT JOIN categories c ON c.id = p.category_id
		 WHERE p.status = 'published'
		 ORDER BY CASE p.slug
			WHEN 'journal' THEN 0
			WHEN 'guide/index' THEN 1
			WHEN 'code-examples' THEN 2
			WHEN 'guide/layout-system' THEN 3
			WHEN 'guide/wiki-link' THEN 4
			WHEN 'encrypted-demo' THEN 5
			WHEN 'katex-math-example' THEN 6
			WHEN 'mdx-example' THEN 7
			WHEN 'markdown-extended' THEN 8
			WHEN 'markdown-mermaid' THEN 9
			WHEN 'markdown-plantuml' THEN 10
			WHEN 'markdown-tutorial' THEN 11
			WHEN 'video' THEN 12
			ELSE 999
		 END ASC, p.published_at DESC`,
	);
	return rows.map((row) => ({
		year: Number(row.year),
		id: Number(row.id),
		slug: String(row.slug),
		title: String(row.title),
		publishedAt: String(row.published_at),
		category: row.category ? String(row.category) : null,
		hasAccessPassword: Boolean(row.access_password_hash),
	}));
}

export async function siteSummary() {
	const [[postCount]] = await pool.query<RowDataPacket[]>(
		`SELECT
			COUNT(*) AS total,
			COALESCE(SUM(views), 0) AS views,
			COALESCE(SUM(words), 0) AS totalWords,
			MIN(CASE
				WHEN published_at >= '2000-01-01 00:00:00' THEN published_at
				ELSE created_at
			END) AS startDate,
			MAX(GREATEST(COALESCE(published_at, created_at), updated_at, created_at)) AS lastActivityAt
		 FROM posts
		 WHERE status = 'published'`,
	);
	const [[author]] = await pool.query<RowDataPacket[]>("SELECT * FROM authors ORDER BY id LIMIT 1");
	const [dynamics] = await pool.query<RowDataPacket[]>(
		"SELECT id, body, images, published_at AS publishedAt FROM dynamics ORDER BY published_at DESC LIMIT 5",
	);
	const [[siteSetting]] = await pool.query<RowDataPacket[]>(
		"SELECT setting_value AS value FROM site_settings WHERE setting_key = 'site' LIMIT 1",
	);
	let site: Record<string, unknown> & {
		title?: string;
		subtitle?: string;
		description?: string;
		hue?: number;
		siteFavicon?: string;
		videoUploadMaxSizeMb?: number;
		videoAutoTranscodeEnabled?: boolean;
	} = {};
	if (siteSetting?.value) {
		try {
			site = typeof siteSetting.value === "string" ? JSON.parse(siteSetting.value) : siteSetting.value;
		} catch {
			site = {};
		}
	}
	return {
		site,
		stats: {
			posts: Number(postCount.total),
			views: Number(postCount.views),
			totalWords: Number(postCount.totalWords),
			startDate: postCount.startDate ? String(postCount.startDate) : null,
			lastActivityAt: postCount.lastActivityAt ? String(postCount.lastActivityAt) : null,
		},
		author: mapAuthor(author),
		dynamics: dynamics.map((row) => ({
			id: Number(row.id),
			body: String(row.body),
			images: parseJsonArray<string>(row.images),
			publishedAt: String(row.publishedAt),
		})),
	};
}

export type CommentPrincipal = ReturnType<typeof mapCommentUser>;

function mapPublicComment(row: RowDataPacket) {
	return {
		id: Number(row.id),
		postId: row.post_id === null || row.post_id === undefined ? null : Number(row.post_id),
		parentId: row.parent_id === null || row.parent_id === undefined ? null : Number(row.parent_id),
		body: String(row.body),
		authorName: String(row.author_name),
		authorEmail: row.author_email ? String(row.author_email) : null,
		avatar: String(row.author_avatar || row.avatar_url || randomPresetAvatar()),
		createdAt: String(row.created_at),
		ipLocation: row.ip_location ? String(row.ip_location) : null,
		ip: row.client_ip ? String(row.client_ip) : null,
		device: row.client_device ? String(row.client_device) : null,
		browser: row.client_browser ? String(row.client_browser) : null,
		isAdmin: Boolean(Number(row.is_admin)),
		badge: Boolean(Number(row.is_admin)) ? "管理员" : null,
		images: parseJsonArray<string>(row.images),
		status: String(row.status),
	};
}

export async function getComments(postId: number) {
	const [rows] = await pool.query<RowDataPacket[]>(
		`SELECT c.id, c.post_id, c.parent_id, c.author_name, c.author_email, c.author_avatar, c.body,
		 c.created_at, c.status, c.client_ip, c.ip_location, c.client_device, c.client_browser, c.images,
		 COALESCE(c.is_admin, u.is_admin, 0) AS is_admin, u.avatar_url
		 FROM comments c LEFT JOIN comment_users u ON u.id = c.user_id
		 WHERE c.post_id = ? AND c.status = 'approved' ORDER BY c.created_at ASC, c.id ASC`,
		[postId],
	);
	const flat = await Promise.all(rows.map(async (row) => {
		const mapped = mapPublicComment(row);
		mapped.ipLocation = await displayIpLocation(row.ip_location, row.client_ip);
		return mapped;
	}));
	type PublicComment = ReturnType<typeof mapPublicComment> & { children: PublicComment[] };
	const byId = new Map<number, PublicComment>();
	const roots: PublicComment[] = [];
	for (const item of flat) { byId.set(item.id, { ...item, children: [] }); }
	for (const item of flat) {
		const mapped = byId.get(item.id);
		if (!mapped) continue;
		const parent = item.parentId ? byId.get(item.parentId) : undefined;
		if (parent) parent.children.push(mapped);
		else roots.push(mapped);
	}
	return roots;
}

export async function createComment(input: {
	postId: number;
	userId?: number | null;
	authorName: string;
	authorEmail?: string;
	authorAvatar?: string;
	body: string;
	parentId?: number | null;
	images?: string[];
	clientIp?: string;
	ipLocation?: string;
	clientBrowser?: string;
	clientOs?: string;
	clientDevice?: string;
	clientUa?: string;
	status?: "pending" | "approved" | "spam";
	isAdmin?: boolean;
	stickerId?: number | null;
	personalStickerId?: number | null;
}) {
	const [result] = await pool.execute<ResultSetHeader>(
		`INSERT INTO comments
		 (post_id, user_id, parent_id, author_name, author_email, author_avatar, body, status,
		  client_ip, ip_location, client_browser, client_os, client_device, client_ua, images,
		  is_admin, sticker_id, personal_sticker_id)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		[input.postId, input.userId ?? null, input.parentId ?? null, input.authorName, input.authorEmail ?? null,
		 input.authorAvatar ?? randomPresetAvatar(), input.body, input.status ?? "pending", input.clientIp ?? "",
		 input.ipLocation ?? "", input.clientBrowser ?? "", input.clientOs ?? "", input.clientDevice ?? "",
		 input.clientUa ?? "", JSON.stringify((input.images ?? []).slice(0, 3)), Boolean(input.isAdmin),
		 input.stickerId ?? null, input.personalStickerId ?? null],
	);
	void notifyCommentAdmins(input.status === "pending" ? "有新的待审核评论" : "有新的评论", [
		`文章编号：${input.postId}`,
		`评论者：${input.authorName}`,
		`内容：${input.body.slice(0, 500)}`,
	], input.status === "pending" ? "notifyPendingComment" : "notifyNewComment");
	return result.insertId;
}

export async function getCommentSettings() {
	const value = await getSiteSetting("comments");
	const source = value && typeof value === "object" ? value as Record<string, unknown> : {};
	const avatarPresets = Array.isArray(source.avatarPresets) && source.avatarPresets.length
		? source.avatarPresets.map(String).filter((item) => item.length <= 512)
		: [...PRESET_AVATAR_PATHS];
	return {
		commentsEnabled: source.commentsEnabled !== false,
		commentRegistrationEnabled: source.commentRegistrationEnabled !== false,
		commentModerationEnabled: source.commentModerationEnabled === true || source.requireModeration === true,
		allowAnonymous: source.allowAnonymous === true,
		emailRegistrationEnabled: source.emailRegistrationEnabled === true,
		avatarPresets,
	};
}

export async function verifyCommentUserCredentials(accountOrEmail: string, password: string) {
	const login = accountOrEmail.trim().toLowerCase();
	if (!login || !password) return null;
	const [[row]] = await pool.query<RowDataPacket[]>(
		"SELECT * FROM comment_users WHERE (LOWER(account) = ? OR LOWER(email) = ?) AND is_active <> 0 LIMIT 1",
		[login, login],
	);
	const passwordOk = await verifyCommentPassword(password, row ? String(row.password_hash) : null);
	if (!row || !passwordOk) return null;
	const user = { ...mapCommentUser(row), is_active: true, isActive: true };
	// 非枚举：只把本次校验读到的哈希交给调用方，登录接口的 JSON 不会带出。
	Object.defineProperty(user, "passwordHash", { value: String(row.password_hash), enumerable: false });
	return user as typeof user & { readonly passwordHash: string };
}

export async function getCommentPasswordState(accountOrEmail: string): Promise<{ passwordHash: string; isActive: boolean } | null> {
	const login = accountOrEmail.trim().toLowerCase();
	if (!login) return null;
	const [[row]] = await pool.query<RowDataPacket[]>(
		"SELECT password_hash, is_active FROM comment_users WHERE (LOWER(account) = ? OR LOWER(email) = ?) LIMIT 1",
		[login, login],
	);
	if (!row || row.password_hash == null) return null;
	return { passwordHash: String(row.password_hash), isActive: Boolean(Number(row.is_active)) };
}

export async function authenticateCommentUser(accountOrEmail: string, password: string) {
	const login = accountOrEmail.trim().toLowerCase();
	const [[row]] = await pool.query<RowDataPacket[]>(
		"SELECT * FROM comment_users WHERE (LOWER(account) = ? OR LOWER(email) = ?) AND is_active <> 0 LIMIT 1",
		[login, login],
	);
	const passwordOk = await verifyCommentPassword(password, row ? String(row.password_hash) : null);
	if (!row || !passwordOk) return null;
	return createCommentSession(row);
}

export async function createCommentSession(row: RowDataPacket, connection: mysql.Pool | mysql.PoolConnection = pool) {
	const user = mapCommentUser(row);
	await connection.execute("UPDATE comment_users SET last_login_at = NOW() WHERE id = ?", [user.id]);
	const token = randomBytes(32).toString("base64url");
	await connection.execute(`INSERT INTO comment_sessions (token_hash, user_id, expires_at) VALUES (?, ?, DATE_ADD(NOW(), INTERVAL ${COMMENT_SESSION_DAYS} DAY))`, [sessionHash(token), user.id]);
	return { token, user: { ...user, lastLoginAt: new Date().toISOString() }, expiresIn: `${COMMENT_SESSION_DAYS}d` };
}

export async function getCommentSession(token: string): Promise<CommentPrincipal | null> {
	if (!token.trim()) return null;
	const [[row]] = await pool.query<RowDataPacket[]>(
		"SELECT u.* FROM comment_sessions s INNER JOIN comment_users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires_at > NOW() AND u.is_active <> 0 LIMIT 1",
		[sessionHash(token)],
	);
	if (!row) return null;
	await pool.execute("UPDATE comment_sessions SET last_used_at = NOW() WHERE token_hash = ?", [sessionHash(token)]);
	return mapCommentUser(row);
}

export async function revokeCommentSession(token: string) {
	if (token.trim()) await pool.execute("DELETE FROM comment_sessions WHERE token_hash = ?", [sessionHash(token)]);
}

export async function registerCommentUser(input: {
	account: string;
	nickname: string;
	password: string;
	email?: string | null;
	avatar?: string | null;
	avatarSource?: "preset" | "upload" | "url";
	registrationIp?: string;
}) {
	const avatar = input.avatar?.trim() || randomPresetAvatar();
	const [result] = await pool.execute<ResultSetHeader>(
		"INSERT INTO comment_users (account, nickname, email, password_hash, avatar_url, avatar_source, registration_ip) VALUES (?, ?, ?, ?, ?, ?, ?)",
		[input.account.trim(), input.nickname.trim(), input.email?.trim().toLowerCase() || null, await hashCommentPassword(input.password), avatar, input.avatarSource ?? "preset", input.registrationIp ?? ""],
	);
	const [[row]] = await pool.query<RowDataPacket[]>("SELECT * FROM comment_users WHERE id = ? LIMIT 1", [result.insertId]);
	const user = mapCommentUser(row);
	notifyNewCommentUser(user);
	return user;
}

export function notifyNewCommentUser(user: CommentPrincipal) {
	void notifyCommentAdmins("有新用户注册", [`账号：${user.account}`, `昵称：${user.nickname}`, `邮箱：${user.email ?? "未填写"}`], "notifyNewUser");
}

export async function requestCommentEmailCode(email: string, purpose = "注册验证码", scope: EmailCodeScope = "register") {
	const normalized = email.trim().toLowerCase();
	const code = createEmailCode();
	const hash = commentEmailCodeDigest(code, scope);
	await pool.execute(
		`INSERT INTO comment_email_codes (email, scope, code_hash, attempts, sent_at, expires_at)
		 VALUES (?, ?, ?, 0, NOW(), DATE_ADD(NOW(), INTERVAL ${COMMENT_EMAIL_CODE_TTL_MINUTES} MINUTE))
		 ON DUPLICATE KEY UPDATE code_hash = VALUES(code_hash), attempts = 0, sent_at = NOW(), expires_at = VALUES(expires_at)`,
		[normalized, scope, hash],
	);
	const settings = await commentMailSettings();
	const siteUrl = process.env.CLIENT_ORIGIN || "https://blog.fjayson.com";
	const rendered = renderVerificationCodeEmail({
		siteName: settings.siteName,
		code,
		ttlMinutes: COMMENT_EMAIL_CODE_TTL_MINUTES,
		email: normalized,
		purpose,
		siteUrl,
	});
	const delivery = await sendCommentMail(normalized, rendered.subject, rendered.text, rendered.html);
	const sent = delivery.sent;
	return { ok: sent, sent, error: sent ? undefined : delivery.error, expiresInSeconds: COMMENT_EMAIL_CODE_TTL_MINUTES * 60, debugCode: !sent && process.env.NODE_ENV !== "production" ? code : undefined, mailConfigured: Boolean(settings.host && settings.user && settings.password && isMailbox(settings.from)) };
}

export async function verifyCommentEmailCode(email: string, code: string, scope: EmailCodeScope = "register") {
	const normalized = email.trim().toLowerCase();
	const [[row]] = await pool.query<RowDataPacket[]>("SELECT code_hash, attempts, expires_at FROM comment_email_codes WHERE email = ? AND scope = ? LIMIT 1", [normalized, scope]);
	if (!row || Number(row.attempts) >= 5 || new Date(String(row.expires_at)).getTime() <= Date.now()) return false;
	const valid = emailCodeMatches(code, String(row.code_hash), scope);
	if (!valid) await pool.execute("UPDATE comment_email_codes SET attempts = attempts + 1 WHERE email = ? AND scope = ?", [normalized, scope]);
	else await pool.execute("DELETE FROM comment_email_codes WHERE email = ? AND scope = ?", [normalized, scope]);
	return valid;
}

const PASSWORD_RESET_ACK = {
	ok: true,
	sent: true,
	message: "如果该账号已绑定邮箱，验证码已发送，请查收。",
	expiresInSeconds: COMMENT_EMAIL_CODE_TTL_MINUTES * 60,
};

async function findCommentUserForRecovery(accountOrEmail: string) {
	const login = accountOrEmail.trim().toLowerCase();
	if (!login) return null;
	const [[row]] = await pool.query<RowDataPacket[]>(
		"SELECT id, account, email, is_active, password_hash FROM comment_users WHERE (LOWER(account) = ? OR LOWER(email) = ?) LIMIT 1",
		[login, login],
	);
	if (!row || row.password_hash === OIDC_ONLY_COMMENT_PASSWORD) return null;
	return {
		id: Number(row.id),
		account: String(row.account),
		email: row.email ? String(row.email).trim().toLowerCase() : "",
		isActive: Number(row.is_active) !== 0,
	};
}

/** 无论账号是否存在，成功时都返回同一句话，避免别人靠接口探测账号。 */
export async function requestPasswordResetCode(accountOrEmail: string) {
	const user = await findCommentUserForRecovery(accountOrEmail);
	if (!user?.isActive || !user.email) return PASSWORD_RESET_ACK;
	const delivery = await requestCommentEmailCode(user.email, "密码找回", "reset");
	if (!delivery.sent) {
		return {
			ok: false,
			sent: false,
			error: delivery.error || "验证码发送失败，请检查邮箱服务配置",
			debugCode: delivery.debugCode,
			mailConfigured: delivery.mailConfigured,
		};
	}
	return PASSWORD_RESET_ACK;
}

export async function resetPasswordWithEmailCode(accountOrEmail: string, code: string, password: string) {
	const user = await findCommentUserForRecovery(accountOrEmail);
	if (!user?.isActive || !user.email) return null;
	const valid = await verifyCommentEmailCode(user.email, code, "reset");
	if (!valid) return null;
	const updated = await resetCommentUserPassword(user.id, password);
	if (!updated) return null;
	return authenticateCommentUser(user.account, password);
}

export async function listCommentStickers(userId?: number | null) {
	const [shared] = await pool.query<RowDataPacket[]>("SELECT id, name, image_url AS url, NULL AS owner_id FROM comment_stickers WHERE is_active <> 0 ORDER BY sort_order ASC, id ASC");
	if (!userId) return shared.map((row) => ({ id: Number(row.id), name: String(row.name), url: String(row.url), ownerId: null }));
	const [personal] = await pool.query<RowDataPacket[]>("SELECT id, name, image_url AS url, user_id AS owner_id FROM comment_user_stickers WHERE user_id = ? ORDER BY created_at DESC, id DESC", [userId]);
	return [...personal, ...shared].map((row) => ({ id: Number(row.id), name: String(row.name), url: String(row.url), ownerId: row.owner_id === null ? null : Number(row.owner_id) }));
}

export async function createUserSticker(input: { userId: number; name: string; imageUrl: string; mimeType?: string; byteSize: number }) {
	const connection = await pool.getConnection();
	try {
		await connection.beginTransaction();
		const limitBytes = await getUserSpaceQuotaLimit(input.userId, connection);
		if (!Number.isFinite(input.byteSize) || input.byteSize < 0 || input.byteSize > limitBytes) throw new Error("文件大小无效");
		const byteSize = Math.floor(input.byteSize);
		const usage = await lockedUserUsage(connection, input.userId);
		if (usage.total + byteSize > limitBytes) throw new Error(`用户共享空间不足（上限 ${Math.round(limitBytes / 1024 / 1024)}MB）`);
		const [result] = await connection.execute<ResultSetHeader>("INSERT INTO comment_user_stickers (user_id, name, image_url, mime_type, byte_size) VALUES (?, ?, ?, ?, ?)", [input.userId, input.name.slice(0, 120), input.imageUrl, input.mimeType ?? "image/png", byteSize]);
		await connection.commit();
		return { id: Number(result.insertId), name: input.name, url: input.imageUrl, ownerId: input.userId };
	} catch (error) { await connection.rollback(); throw error; } finally { connection.release(); }
}

function mapUserStorageItem(row: RowDataPacket): UserStorageItem {
	const token = row.public_token ? String(row.public_token) : null;
	const hasAccessPassword = Boolean(row.access_password_hash);
	const publicUrl = !token ? null : hasAccessPassword ? `/share/${encodeURIComponent(token)}` : `/api/public/resources/${encodeURIComponent(token)}`;
	const storageKey = String(row.storage_key ?? "");
	const ownerUrl = storageKey ? `/api/user/storage/${Number(row.id)}/file` : String(row.storage_url);
	return { id: Number(row.id), userId: row.user_id === undefined ? undefined : Number(row.user_id), kind: String(row.kind), name: String(row.name ?? ""), url: Boolean(Number(row.is_public)) && publicUrl ? publicUrl : ownerUrl, storageKey, mimeType: String(row.mime_type ?? "application/octet-stream"), byteSize: Number(row.byte_size ?? 0), isPublic: Boolean(Number(row.is_public)), publicToken: token, publicUrl, hasAccessPassword, accessPasswordHint: hasAccessPassword ? String(row.access_password_hint ?? "").trim() : "", viewCount: Number(row.view_count ?? 0), limitViews: Boolean(Number(row.limit_views)), maxViews: row.max_views !== null && row.max_views !== undefined ? Number(row.max_views) : null, createdAt: String(row.created_at), updatedAt: String(row.updated_at) };
}

export const CLIPBOARD_CONTENT_TYPES = ["text", "markdown", "code"] as const;
export const CLIPBOARD_LANGUAGES = ["plaintext", "javascript", "typescript", "python", "java", "c", "cpp", "csharp", "go", "rust", "php", "ruby", "kotlin", "swift", "bash", "sql", "json", "html", "css", "yaml", "xml", "markdown"] as const;

export function normalizeClipboardContentType(value: unknown): ClipboardContentType {
	const raw = String(value ?? "").trim().toLowerCase();
	if (raw === "markdown" || raw === "md") return "markdown";
	if (raw === "code") return "code";
	return "text";
}

export function normalizeClipboardLanguage(contentType: ClipboardContentType, value: unknown) {
	if (contentType !== "code") return "";
	const raw = String(value ?? "").trim().toLowerCase();
	return (CLIPBOARD_LANGUAGES as readonly string[]).includes(raw) ? raw : "plaintext";
}

function mapUserClipboard(row: RowDataPacket): UserClipboard {
	const token = row.public_token ? String(row.public_token) : null;
	const contentType = normalizeClipboardContentType(row.content_type);
	return {
		id: Number(row.id),
		userId: row.user_id === undefined ? undefined : Number(row.user_id),
		title: String(row.title ?? ""),
		content: row.content === undefined ? undefined : String(row.content ?? ""),
		contentType,
		language: normalizeClipboardLanguage(contentType, row.language),
		byteSize: Number(row.byte_size ?? 0),
		isPublic: Boolean(Number(row.is_public)),
		publicToken: token,
		publicUrl: token ? `/share/${encodeURIComponent(token)}` : null,
		hasAccessPassword: Boolean(row.access_password_hash),
		accessPasswordHint: row.access_password_hash ? String(row.access_password_hint ?? "").trim() : "",
		viewCount: Number(row.view_count ?? 0),
		limitViews: Boolean(Number(row.limit_views)),
		maxViews: row.max_views !== null && row.max_views !== undefined ? Number(row.max_views) : null,
		createdAt: String(row.created_at),
		updatedAt: String(row.updated_at),
	};
}

// The WebDAV tables arrive with a manual migration on older installations. A
// missing table must not break the existing image/clipboard upload paths, so it
// is treated as "no drive bytes" until the migration has run.
async function readDriveBytesForUser(client: mysql.Connection | mysql.Pool, userId: number) {
	try {
		const [[row]] = await (client as mysql.Connection).query<RowDataPacket[]>(
			"SELECT COALESCE(SUM(byte_size), 0) AS bytes FROM drive_nodes WHERE owner_type = 'user' AND owner_id = ?",
			[userId]
		);
		return Number(row?.bytes ?? 0);
	} catch (error) {
		if ((error as { code?: string }).code === "ER_NO_SUCH_TABLE") return 0;
		throw error;
	}
}

export async function lockedUserUsage(connection: Awaited<ReturnType<typeof pool.getConnection>>, userId: number) {
	await connection.query<RowDataPacket[]>("SELECT id FROM comment_users WHERE id = ? FOR UPDATE", [userId]);
	const [[row]] = await connection.query<RowDataPacket[]>(`SELECT
		COALESCE((SELECT SUM(byte_size) FROM user_storage_items WHERE user_id = ?), 0) AS images,
		COALESCE((SELECT SUM(byte_size) FROM user_clipboards WHERE user_id = ?), 0) AS clipboards,
		COALESCE((SELECT SUM(byte_size) FROM comment_user_stickers WHERE user_id = ?), 0) AS stickers`, [userId, userId, userId]);
	const images = Number(row?.images ?? 0);
	const clipboards = Number(row?.clipboards ?? 0);
	const stickers = Number(row?.stickers ?? 0);
	const drive = await readDriveBytesForUser(connection, userId);
	return { images, clipboards, stickers, drive, total: images + clipboards + stickers + drive };
}

export async function getActiveStorageMigration(userId: number) {
	const [[row]] = await pool.query<RowDataPacket[]>(
		"SELECT * FROM storage_migrations WHERE user_id = ? ORDER BY id DESC LIMIT 1",
		[userId]
	);
	if (!row) return null;
	return {
		id: Number(row.id),
		fromLocation: row.from_location as "server" | "cloudflare",
		toLocation: row.to_location as "server" | "cloudflare",
		status: row.status as "pending" | "in_progress" | "completed" | "failed",
		totalFiles: Number(row.total_files),
		migratedFiles: Number(row.migrated_files),
		totalBytes: Number(row.total_bytes),
		migratedBytes: Number(row.migrated_bytes),
		currentFile: row.current_file ? String(row.current_file) : "",
		errorMessage: row.error_message ? String(row.error_message) : null,
		createdAt: String(row.created_at),
		completedAt: row.completed_at ? String(row.completed_at) : null,
	};
}

export async function getUserSpace(userId: number) {
	const [[userRow]] = await pool.query<RowDataPacket[]>(
		"SELECT storage_location, storage_location_switched_at FROM comment_users WHERE id = ? LIMIT 1",
		[userId]
	);
	const storageLocation = (userRow?.storage_location as "server" | "cloudflare" | null) || null;
	const limitBytes = storageLocation === "cloudflare" ? USER_SPACE_CF_LIMIT_BYTES : USER_SPACE_SERVER_LIMIT_BYTES;

	const [[row]] = await pool.query<RowDataPacket[]>(`SELECT
		COALESCE((SELECT SUM(byte_size) FROM user_storage_items WHERE user_id = ?), 0) AS images,
		COALESCE((SELECT SUM(byte_size) FROM user_storage_items WHERE user_id = ? AND kind = 'image_host'), 0) AS imageHost,
		COALESCE((SELECT SUM(byte_size) FROM user_storage_items WHERE user_id = ? AND kind = 'comment_image'), 0) AS commentImages,
		COALESCE((SELECT SUM(byte_size) FROM user_storage_items WHERE user_id = ? AND kind = 'avatar'), 0) AS avatars,
		COALESCE((SELECT SUM(byte_size) FROM user_clipboards WHERE user_id = ?), 0) AS clipboards,
		COALESCE((SELECT SUM(byte_size) FROM comment_user_stickers WHERE user_id = ?), 0) AS stickers`, [userId, userId, userId, userId, userId, userId]);
	const driveBytes = await readDriveBytesForUser(pool, userId);
	const categories = {
		images: Number(row?.images ?? 0),
		imageHost: Number(row?.imageHost ?? 0),
		commentImages: Number(row?.commentImages ?? 0),
		avatars: Number(row?.avatars ?? 0),
		clipboards: Number(row?.clipboards ?? 0),
		stickers: Number(row?.stickers ?? 0),
		drive: driveBytes,
	};
	const usedBytes = categories.images + categories.clipboards + categories.stickers + categories.drive;

	let canSwitchLocation = true;
	let nextSwitchAvailableAt: string | null = null;
	if (userRow?.storage_location_switched_at) {
		const switchedAt = new Date(userRow.storage_location_switched_at).getTime();
		const cooldownMs = 30 * 24 * 60 * 60 * 1000;
		const nextAvailable = switchedAt + cooldownMs;
		if (Date.now() < nextAvailable) {
			canSwitchLocation = false;
			nextSwitchAvailableAt = new Date(nextAvailable).toISOString();
		}
	}

	const activeMigration = await getActiveStorageMigration(userId);

	return {
		limitBytes,
		usedBytes,
		remainingBytes: Math.max(0, limitBytes - usedBytes),
		categories,
		storageLocation,
		storageLocationSelected: Boolean(storageLocation),
		canSwitchLocation,
		nextSwitchAvailableAt,
		activeMigration,
	};
}

export async function setUserInitialStorageLocation(userId: number, location: "server" | "cloudflare") {
	if (location !== "server" && location !== "cloudflare") {
		throw new Error("存储位置选项无效");
	}
	const user = await getCommentUserById(userId);
	if (!user) throw new Error("用户不存在");
	if (user.storageLocation) {
		throw new Error("您已设置过存储位置，如需变更请使用切换功能");
	}
	await pool.execute(
		"UPDATE comment_users SET storage_location = ?, storage_location_switched_at = NOW() WHERE id = ?",
		[location, userId]
	);
	return getUserSpace(userId);
}

export type StorageMigrationOptions = {
	ignoreCooldown?: boolean;
	ignoreQuotaCheck?: boolean;
	onProgress?: (progress: { current: number; total: number; currentFile: string }) => void;
};

export async function executeUserStorageMigration(
	userId: number,
	targetLocation: "server" | "cloudflare",
	optionsOrProgress?: StorageMigrationOptions | ((progress: { current: number; total: number; currentFile: string }) => void)
) {
	const options: StorageMigrationOptions = typeof optionsOrProgress === "function"
		? { onProgress: optionsOrProgress }
		: (optionsOrProgress ?? {});

	const { ignoreCooldown = false, ignoreQuotaCheck = false, onProgress } = options;

	if (targetLocation !== "server" && targetLocation !== "cloudflare") {
		throw new Error("目标存储位置无效");
	}
	const user = await getCommentUserById(userId);
	if (!user) throw new Error("用户不存在");
	const fromLocation = user.storageLocation || "server";
	if (fromLocation === targetLocation) {
		return { success: true, message: "存储位置未改变", targetLocation, totalFiles: 0, migratedFiles: 0, migratedBytes: 0 };
	}

	// 1. 每月只能更改一次存储位置（非管理员强制时）
	if (!ignoreCooldown && user.storageLocationSwitchedAt) {
		const switchedAt = new Date(user.storageLocationSwitchedAt).getTime();
		const cooldownMs = 30 * 24 * 60 * 60 * 1000;
		const nextAvailable = switchedAt + cooldownMs;
		if (Date.now() < nextAvailable) {
			const dateStr = new Date(nextAvailable).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai" });
			throw new Error(`每个用户每个月只能更改一次存储位置，下次可更改时间为：${dateStr}`);
		}
	}

	// 2. CF 转服务器限制：已使用空间超 30MB 则不能转回（非管理员强制时）
	const space = await getUserSpace(userId);
	if (!ignoreQuotaCheck && targetLocation === "server" && space.usedBytes > USER_SPACE_SERVER_LIMIT_BYTES) {
		const usedMb = (space.usedBytes / (1024 * 1024)).toFixed(1);
		throw new Error(`当前已使用存储空间为 ${usedMb}MB，超过服务器存储的 30MB 空间上限，无法转回服务器存储。请先清理文件至 30MB 以下后再进行切换。`);
	}

	// 3. 查询待迁移文件
	const [items] = await pool.query<RowDataPacket[]>(
		"SELECT id, storage_key, byte_size, is_public, name FROM user_storage_items WHERE user_id = ? ORDER BY id ASC",
		[userId]
	);

	const totalFiles = items.length;
	const totalBytes = items.reduce((sum, item) => sum + Number(item.byte_size || 0), 0);

	const [migrationResult] = await pool.execute<ResultSetHeader>(
		`INSERT INTO storage_migrations (user_id, from_location, to_location, status, total_files, migrated_files, total_bytes, migrated_bytes, current_file)
		 VALUES (?, ?, ?, 'in_progress', ?, 0, ?, 0, '')`,
		[userId, fromLocation, targetLocation, totalFiles, totalBytes]
	);
	const migrationId = Number(migrationResult.insertId);

	try {
		let migratedFiles = 0;
		let migratedBytes = 0;

		for (const item of items) {
			const storageKey = String(item.storage_key || "");
			const byteSize = Number(item.byte_size || 0);

			await pool.execute(
				`UPDATE storage_migrations 
				 SET current_file = ?, migrated_files = ?, migrated_bytes = ? 
				 WHERE id = ?`,
				[storageKey, migratedFiles, migratedBytes, migrationId]
			);
			if (onProgress) {
				onProgress({ current: migratedFiles, total: totalFiles, currentFile: storageKey });
			}

			if (storageKey) {
				await migrateUserFile(storageKey, fromLocation, targetLocation);
			}

			// 原有分享与访问链接失效：重新生成 public_token，并更新 storage_url
			const newPublicToken = item.is_public ? randomBytes(32).toString("base64url") : null;
			let newStorageUrl = "";
			if (targetLocation === "cloudflare") {
				newStorageUrl = config.storage.worker.url ? `${config.storage.worker.url}/user-space/${storageKey}` : "";
			} else {
				newStorageUrl = `/api/user/storage/${item.id}/file`;
			}

			await pool.execute(
				`UPDATE user_storage_items 
				 SET public_token = ?, storage_url = ? 
				 WHERE id = ?`,
				[newPublicToken, newStorageUrl, item.id]
			);

			migratedFiles++;
			migratedBytes += byteSize;
		}

		// 更新用户存储偏好与切换时间
		await pool.execute(
			`UPDATE comment_users 
			 SET storage_location = ?, storage_location_switched_at = NOW() 
			 WHERE id = ?`,
			[targetLocation, userId]
		);

		await pool.execute(
			`UPDATE storage_migrations 
			 SET status = 'completed', migrated_files = ?, migrated_bytes = ?, current_file = '', completed_at = NOW() 
			 WHERE id = ?`,
			[migratedFiles, migratedBytes, migrationId]
		);

		if (onProgress) {
			onProgress({ current: totalFiles, total: totalFiles, currentFile: "" });
		}

		return {
			success: true,
			migrationId,
			fromLocation,
			targetLocation,
			migratedFiles,
			totalFiles,
		};
	} catch (error: any) {
		await pool.execute(
			`UPDATE storage_migrations 
			 SET status = 'failed', error_message = ? 
			 WHERE id = ?`,
			[String(error?.message || error), migrationId]
		);
		throw error;
	}
}

export async function adminSetUserStorageLocation(
	userId: number,
	targetLocation: "server" | "cloudflare",
	options?: {
		migrateData?: boolean;
		ignoreCooldown?: boolean;
		ignoreQuotaCheck?: boolean;
	}
) {
	const { migrateData = true, ignoreCooldown = true, ignoreQuotaCheck = false } = options ?? {};
	const user = await getCommentUserById(userId);
	if (!user) throw new Error("用户不存在");

	if (migrateData) {
		const result = await executeUserStorageMigration(userId, targetLocation, {
			ignoreCooldown,
			ignoreQuotaCheck,
		});
		return { success: true, targetLocation, migrated: true, result };
	}

	// 仅更新配置，不执行物理迁移
	await pool.execute(
		`UPDATE comment_users 
		 SET storage_location = ?, storage_location_switched_at = NOW() 
		 WHERE id = ?`,
		[targetLocation, userId]
	);

	// 同步调整已有记录的 storage_url 格式
	const [items] = await pool.query<RowDataPacket[]>(
		"SELECT id, storage_key FROM user_storage_items WHERE user_id = ?",
		[userId]
	);
	for (const item of items) {
		const storageKey = String(item.storage_key || "");
		let newStorageUrl = "";
		if (targetLocation === "cloudflare") {
			newStorageUrl = config.storage.worker.url ? `${config.storage.worker.url}/user-space/${storageKey}` : "";
		} else {
			newStorageUrl = `/api/user/storage/${item.id}/file`;
		}
		await pool.execute("UPDATE user_storage_items SET storage_url = ? WHERE id = ?", [newStorageUrl, item.id]);
	}

	return { success: true, targetLocation, migrated: false };
}

export async function createUserStorageItem(input: { userId: number; kind?: string; name?: string; url: string; storageKey?: string; mimeType?: string; byteSize: number; isPublic?: boolean; accessPassword?: string | null; accessPasswordHint?: string | null; limitViews?: boolean; maxViews?: number | null }) {
	const connection = await pool.getConnection();
	try {
		await connection.beginTransaction();
		const limitBytes = await getUserSpaceQuotaLimit(input.userId, connection);
		if (!Number.isFinite(input.byteSize) || input.byteSize < 0 || input.byteSize > limitBytes) throw new Error("文件大小无效");
		const byteSize = Math.floor(input.byteSize);
		const usage = await lockedUserUsage(connection, input.userId);
		if (usage.total + byteSize > limitBytes) throw new Error(`用户共享空间不足（上限 ${Math.round(limitBytes / 1024 / 1024)}MB）`);
		const token = input.isPublic ? randomBytes(32).toString("base64url") : null;
		const secret = await resolveAccessSecret({ accessPassword: input.accessPassword ?? null, accessPasswordHint: input.accessPasswordHint ?? null });
		const limitViews = Boolean(input.limitViews);
		const maxViews = limitViews && input.maxViews ? Math.max(1, Math.floor(input.maxViews)) : null;
		const [result] = await connection.execute<ResultSetHeader>("INSERT INTO user_storage_items (user_id, kind, name, storage_url, storage_key, mime_type, byte_size, is_public, public_token, access_password_hash, access_password_hint, limit_views, max_views) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", [input.userId, input.kind ?? "image_host", (input.name ?? "").slice(0, 255), input.url, input.storageKey ?? "", input.mimeType ?? "application/octet-stream", byteSize, Boolean(input.isPublic), token, secret.passwordHash, secret.hint, limitViews, maxViews]);
		await connection.commit();
		const [[row]] = await pool.query<RowDataPacket[]>("SELECT * FROM user_storage_items WHERE id = ?", [result.insertId]);
		return row ? mapUserStorageItem(row) : null;
	} catch (error) { await connection.rollback(); throw error; } finally { connection.release(); }
}

export async function listUserStorageItems(userId: number) {
	const [rows] = await pool.query<RowDataPacket[]>("SELECT * FROM user_storage_items WHERE user_id = ? ORDER BY created_at DESC, id DESC", [userId]);
	return rows.map(mapUserStorageItem);
}

export async function getUserStorageItem(userId: number, id: number) {
	const [[row]] = await pool.query<RowDataPacket[]>("SELECT * FROM user_storage_items WHERE id = ? AND user_id = ? LIMIT 1", [id, userId]);
	return row ? mapUserStorageItem(row) : null;
}

export async function updateUserStorageSettings(userId: number, id: number, input: { isPublic?: boolean; accessPassword?: string | null; accessPasswordHint?: string | null; limitViews?: boolean; maxViews?: number | null; regenerateShareToken?: boolean }) {
	const connection = await pool.getConnection();
	try {
		await connection.beginTransaction();
		const [[row]] = await connection.query<RowDataPacket[]>("SELECT * FROM user_storage_items WHERE id = ? AND user_id = ? FOR UPDATE", [id, userId]);
		if (!row) { await connection.rollback(); return null; }
		const regenerate = Boolean(input.regenerateShareToken);
		const isPublic = input.isPublic === undefined ? (regenerate ? true : Boolean(Number(row.is_public))) : input.isPublic;
		const token = isPublic
			? (regenerate || !row.public_token ? randomBytes(32).toString("base64url") : String(row.public_token))
			: null;
		const secret = await resolveAccessSecret({ accessPassword: input.accessPassword, accessPasswordHint: input.accessPasswordHint, existingHash: row.access_password_hash ? String(row.access_password_hash) : null, existingHint: row.access_password_hint ? String(row.access_password_hint) : null });
		const limitViews = input.limitViews !== undefined ? Boolean(input.limitViews) : Boolean(Number(row.limit_views));
		const rawMaxViews = input.maxViews !== undefined ? input.maxViews : (row.max_views !== null ? Number(row.max_views) : null);
		const maxViews = limitViews && rawMaxViews ? Math.max(1, Math.floor(rawMaxViews)) : null;
		const wasExpired = Boolean(Number(row.limit_views)) && row.max_views !== null && Number(row.view_count ?? 0) >= Number(row.max_views);
		const shouldResetViews = regenerate || (isPublic && (!Boolean(Number(row.is_public)) || wasExpired));
		const resetViewSql = shouldResetViews ? ", view_count = 0" : "";
		await connection.execute(`UPDATE user_storage_items SET is_public = ?, public_token = ?, access_password_hash = ?, access_password_hint = ?, limit_views = ?, max_views = ?${resetViewSql} WHERE id = ? AND user_id = ?`, [isPublic, token, secret.passwordHash, secret.hint, limitViews, maxViews, id, userId]);
		await connection.commit();
		const [[updated]] = await pool.query<RowDataPacket[]>("SELECT * FROM user_storage_items WHERE id = ?", [id]);
		return updated ? mapUserStorageItem(updated) : null;
	} catch (error) { await connection.rollback(); throw error; } finally { connection.release(); }
}

export async function deleteUserStorageItem(userId: number, id: number) {
	const [[row]] = await pool.query<RowDataPacket[]>("SELECT storage_url, storage_key FROM user_storage_items WHERE id = ? AND user_id = ?", [id, userId]);
	if (!row) return null;
	const [result] = await pool.execute<ResultSetHeader>("DELETE FROM user_storage_items WHERE id = ? AND user_id = ?", [id, userId]);
	return result.affectedRows ? { url: String(row.storage_url), storageKey: String(row.storage_key ?? "") } : null;
}

export async function createUserClipboard(input: { userId: number; title?: string; content: string; contentType?: ClipboardContentType; language?: string; isPublic?: boolean; accessPassword?: string | null; accessPasswordHint?: string | null; limitViews?: boolean; maxViews?: number | null }) {
	const byteSize = Buffer.byteLength(input.content, "utf8");
	const contentType = normalizeClipboardContentType(input.contentType);
	const language = normalizeClipboardLanguage(contentType, input.language);
	const connection = await pool.getConnection();
	try {
		await connection.beginTransaction();
		const limitBytes = await getUserSpaceQuotaLimit(input.userId, connection);
		const usage = await lockedUserUsage(connection, input.userId);
		if (usage.total + byteSize > limitBytes) throw new Error(`用户共享空间不足（上限 ${Math.round(limitBytes / 1024 / 1024)}MB）`);
		const token = input.isPublic ? randomBytes(32).toString("base64url") : null;
		const secret = await resolveAccessSecret({ accessPassword: input.accessPassword ?? null, accessPasswordHint: input.accessPasswordHint ?? null });
		const limitViews = Boolean(input.limitViews);
		const maxViews = limitViews && input.maxViews ? Math.max(1, Math.floor(input.maxViews)) : null;
		const [result] = await connection.execute<ResultSetHeader>("INSERT INTO user_clipboards (user_id, title, content, content_type, language, byte_size, is_public, public_token, access_password_hash, access_password_hint, limit_views, max_views) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", [input.userId, (input.title ?? "未命名剪贴板").slice(0, 255), input.content, contentType, language, byteSize, Boolean(input.isPublic), token, secret.passwordHash, secret.hint, limitViews, maxViews]);
		await connection.commit();
		const [[row]] = await pool.query<RowDataPacket[]>("SELECT * FROM user_clipboards WHERE id = ?", [result.insertId]);
		return row ? mapUserClipboard(row) : null;
	} catch (error) { await connection.rollback(); throw error; } finally { connection.release(); }
}

export async function listUserClipboards(userId: number) {
	const [rows] = await pool.query<RowDataPacket[]>("SELECT * FROM user_clipboards WHERE user_id = ? ORDER BY updated_at DESC, id DESC", [userId]);
	return rows.map(mapUserClipboard);
}

export async function getUserClipboard(userId: number, id: number) {
	const [[row]] = await pool.query<RowDataPacket[]>("SELECT * FROM user_clipboards WHERE id = ? AND user_id = ? LIMIT 1", [id, userId]);
	return row ? mapUserClipboard(row) : null;
}

export async function updateUserClipboard(userId: number, id: number, input: { title?: string; content?: string; contentType?: ClipboardContentType; language?: string; isPublic?: boolean; accessPassword?: string | null; accessPasswordHint?: string | null; limitViews?: boolean; maxViews?: number | null; regenerateShareToken?: boolean }) {
	const connection = await pool.getConnection();
	try {
		await connection.beginTransaction();
		const limitBytes = await getUserSpaceQuotaLimit(userId, connection);
		const usage = await lockedUserUsage(connection, userId);
		const [[row]] = await connection.query<RowDataPacket[]>("SELECT * FROM user_clipboards WHERE id = ? AND user_id = ? FOR UPDATE", [id, userId]);
		if (!row) { await connection.rollback(); return null; }
		const existing = mapUserClipboard(row);
		const content = input.content === undefined ? String(existing.content ?? "") : input.content;
		const contentType = input.contentType === undefined ? existing.contentType : normalizeClipboardContentType(input.contentType);
		const language = normalizeClipboardLanguage(contentType, input.language === undefined ? existing.language : input.language);
		const byteSize = Buffer.byteLength(content, "utf8");
		if (usage.total - existing.byteSize + byteSize > limitBytes) throw new Error(`用户共享空间不足（上限 ${Math.round(limitBytes / 1024 / 1024)}MB）`);
		const regenerate = Boolean(input.regenerateShareToken);
		const isPublic = input.isPublic === undefined ? (regenerate ? true : existing.isPublic) : input.isPublic;
		const token = isPublic ? (regenerate || !existing.publicToken ? randomBytes(32).toString("base64url") : existing.publicToken) : null;
		const secret = await resolveAccessSecret({ accessPassword: input.accessPassword, accessPasswordHint: input.accessPasswordHint, existingHash: row.access_password_hash ? String(row.access_password_hash) : null, existingHint: row.access_password_hint ? String(row.access_password_hint) : null });
		const limitViews = input.limitViews !== undefined ? Boolean(input.limitViews) : existing.limitViews;
		const rawMaxViews = input.maxViews !== undefined ? input.maxViews : existing.maxViews;
		const maxViews = limitViews && rawMaxViews ? Math.max(1, Math.floor(rawMaxViews)) : null;
		const wasExpired = Boolean(Number(row.limit_views)) && row.max_views !== null && Number(row.view_count ?? 0) >= Number(row.max_views);
		const shouldResetViews = regenerate || (isPublic && (!existing.isPublic || wasExpired));
		const resetViewSql = shouldResetViews ? ", view_count = 0" : "";
		await connection.execute(`UPDATE user_clipboards SET title = ?, content = ?, content_type = ?, language = ?, byte_size = ?, is_public = ?, public_token = ?, access_password_hash = ?, access_password_hint = ?, limit_views = ?, max_views = ?${resetViewSql} WHERE id = ? AND user_id = ?`, [input.title === undefined ? existing.title : input.title.slice(0, 255), content, contentType, language, byteSize, isPublic, token, secret.passwordHash, secret.hint, limitViews, maxViews, id, userId]);
		await connection.commit();
		return getUserClipboard(userId, id);
	} catch (error) { await connection.rollback(); throw error; } finally { connection.release(); }
}

export async function deleteUserClipboard(userId: number, id: number) {
	const [result] = await pool.execute<ResultSetHeader>("DELETE FROM user_clipboards WHERE id = ? AND user_id = ?", [id, userId]);
	return result.affectedRows > 0;
}

export async function findPublicUserResource(token: string) {
	const [[image]] = await pool.query<RowDataPacket[]>("SELECT * FROM user_storage_items WHERE public_token = ? AND is_public <> 0 LIMIT 1", [token]);
	if (image) {
		if (Boolean(Number(image.limit_views)) && image.max_views !== null && Number(image.view_count ?? 0) >= Number(image.max_views)) {
			await pool.execute("UPDATE user_storage_items SET is_public = 0, public_token = NULL WHERE id = ?", [image.id]);
			return null;
		}
		return { type: "image" as const, accessPasswordHash: image.access_password_hash ? String(image.access_password_hash) : null, item: mapUserStorageItem(image) };
	}
	const [[clipboard]] = await pool.query<RowDataPacket[]>("SELECT * FROM user_clipboards WHERE public_token = ? AND is_public <> 0 LIMIT 1", [token]);
	if (clipboard) {
		if (Boolean(Number(clipboard.limit_views)) && clipboard.max_views !== null && Number(clipboard.view_count ?? 0) >= Number(clipboard.max_views)) {
			await pool.execute("UPDATE user_clipboards SET is_public = 0, public_token = NULL WHERE id = ?", [clipboard.id]);
			return null;
		}
		return { type: "clipboard" as const, accessPasswordHash: clipboard.access_password_hash ? String(clipboard.access_password_hash) : null, item: mapUserClipboard(clipboard) };
	}
	return null;
}

export type PublicResourceIncrementResult = {
	counted: boolean;
	newViewCount: number;
	expiredNow: boolean;
	limitViews: boolean;
	maxViews: number | null;
	remainingViews: number | null;
};

export async function incrementPublicResourceView(type: "image" | "clipboard", id: number): Promise<PublicResourceIncrementResult> {
	const table = type === "image" ? "user_storage_items" : "user_clipboards";
	await pool.execute(`UPDATE ${table} SET view_count = view_count + 1 WHERE id = ?`, [id]);
	const [[row]] = await pool.query<RowDataPacket[]>(`SELECT view_count, limit_views, max_views FROM ${table} WHERE id = ?`, [id]);
	if (!row) return { counted: false, newViewCount: 0, expiredNow: false, limitViews: false, maxViews: null, remainingViews: null };
	const newViewCount = Number(row.view_count ?? 0);
	const limitViews = Boolean(Number(row.limit_views));
	const maxViews = row.max_views !== null && row.max_views !== undefined ? Number(row.max_views) : null;
	const expiredNow = Boolean(limitViews && maxViews !== null && maxViews > 0 && newViewCount >= maxViews);
	if (expiredNow) {
		await pool.execute(`UPDATE ${table} SET is_public = 0, public_token = NULL WHERE id = ?`, [id]);
	}
	const remainingViews = limitViews && maxViews !== null ? Math.max(0, maxViews - newViewCount) : null;
	return { counted: true, newViewCount, expiredNow, limitViews, maxViews, remainingViews };
}

export type PostClientIdentifier = { type: "user" | "ip"; id: string };

export async function getPostClientViewCount(postId: number, identifiers: PostClientIdentifier[]): Promise<number> {
	if (!identifiers.length) return 0;
	let maxCount = 0;
	for (const id of identifiers) {
		const [[row]] = await pool.query<RowDataPacket[]>(
			"SELECT view_count FROM post_client_views WHERE post_id = ? AND client_type = ? AND client_identifier = ? LIMIT 1",
			[postId, id.type, id.id.slice(0, 128)],
		);
		if (row) {
			maxCount = Math.max(maxCount, Number(row.view_count ?? 0));
		}
	}
	return maxCount;
}

export async function recordPostClientView(postId: number, identifiers: PostClientIdentifier[]): Promise<number> {
	if (!identifiers.length) return 0;
	for (const id of identifiers) {
		await pool.execute(
			`INSERT INTO post_client_views (post_id, client_type, client_identifier, view_count, last_viewed_at)
			 VALUES (?, ?, ?, 1, NOW())
			 ON DUPLICATE KEY UPDATE
			   view_count = IF(TIMESTAMPDIFF(SECOND, last_viewed_at, NOW()) > 3, view_count + 1, view_count),
			   last_viewed_at = NOW()`,
			[postId, id.type, id.id.slice(0, 128)],
		);
	}
	return getPostClientViewCount(postId, identifiers);
}

export async function listAdminUserSpace() {
	const [users] = await pool.query<RowDataPacket[]>("SELECT id, account, nickname, email, avatar_url AS avatar, is_active, created_at FROM comment_users ORDER BY created_at DESC");
	return Promise.all(users.map(async (user) => ({ id: Number(user.id), account: String(user.account), nickname: String(user.nickname), email: user.email ? String(user.email) : null, avatar: String(user.avatar ?? ""), isActive: Boolean(Number(user.is_active)), createdAt: String(user.created_at), space: await getUserSpace(Number(user.id)) })));
}

export async function listAdminUserResources(userId: number) {
	const [items] = await pool.query<RowDataPacket[]>("SELECT * FROM user_storage_items WHERE user_id = ? ORDER BY created_at DESC, id DESC", [userId]);
	const [clipboards] = await pool.query<RowDataPacket[]>("SELECT * FROM user_clipboards WHERE user_id = ? ORDER BY updated_at DESC, id DESC", [userId]);
	const [stickers] = await pool.query<RowDataPacket[]>("SELECT id, user_id, name, image_url AS url, mime_type AS mimeType, byte_size AS byteSize, created_at AS createdAt FROM comment_user_stickers WHERE user_id = ? ORDER BY created_at DESC, id DESC", [userId]);
	return { space: await getUserSpace(userId), items: items.map(mapUserStorageItem), clipboards: clipboards.map(mapUserClipboard), stickers: stickers.map((row) => ({ id: Number(row.id), userId: Number(row.user_id), name: String(row.name), url: String(row.url), mimeType: String(row.mimeType), byteSize: Number(row.byteSize), createdAt: String(row.createdAt) })) };
}

export async function deleteUserSticker(userId: number, id: number) {
	const [[row]] = await pool.query<RowDataPacket[]>("SELECT image_url FROM comment_user_stickers WHERE id = ? AND user_id = ? LIMIT 1", [id, userId]);
	if (!row) return null;
	const [result] = await pool.execute<ResultSetHeader>("DELETE FROM comment_user_stickers WHERE id = ? AND user_id = ?", [id, userId]);
	return result.affectedRows ? { url: String(row.image_url) } : null;
}

export async function getCommentUserById(id: number) {
	const [[row]] = await pool.query<RowDataPacket[]>("SELECT * FROM comment_users WHERE id = ? LIMIT 1", [id]);
	return row ? mapCommentUser(row) : null;
}

export async function verifyCommentUserPassword(id: number, password: string) {
	const [[row]] = await pool.query<RowDataPacket[]>("SELECT password_hash FROM comment_users WHERE id = ? LIMIT 1", [id]);
	const passwordOk = await verifyCommentPassword(password, row ? String(row.password_hash) : null);
	return Boolean(row) && passwordOk;
}

export async function listAdminCommentUsers() {
	const [rows] = await pool.query<RowDataPacket[]>("SELECT u.id, u.account, u.nickname, u.email, u.avatar_url AS avatar, u.is_active AS isActive, u.storage_location AS storageLocation, u.storage_location_switched_at AS storageLocationSwitchedAt, u.created_at AS createdAt, u.last_login_at AS lastLoginAt, COUNT(c.id) AS commentCount, IF(g.user_id IS NULL, 0, 1) AS knowledgeOpen FROM comment_users u LEFT JOIN comments c ON c.user_id = u.id LEFT JOIN kb_admin_grants g ON g.user_id = u.id GROUP BY u.id, g.user_id ORDER BY u.created_at DESC");
	return rows.map((row) => {
		const count = Number(row.commentCount);
		return {
			id: Number(row.id),
			account: String(row.account),
			nickname: String(row.nickname),
			email: row.email ? String(row.email) : null,
			avatar: String(row.avatar),
			isActive: Boolean(Number(row.isActive)),
			status: Number(row.isActive) ? "active" : "disabled",
			storageLocation: (row.storageLocation as "server" | "cloudflare" | null) ?? null,
			storageLocationSwitchedAt: row.storageLocationSwitchedAt ? String(row.storageLocationSwitchedAt) : null,
			createdAt: String(row.createdAt),
			lastLoginAt: row.lastLoginAt ? String(row.lastLoginAt) : null,
			commentCount: count,
			commentsCount: count,
			knowledgeOpen: Boolean(Number(row.knowledgeOpen))
		};
	});
}

export async function updateCommentUser(id: number, input: { account?: string; nickname?: string; email?: string | null; avatar?: string | null; password?: string; isActive?: boolean; isAdmin?: boolean; storageLocation?: "server" | "cloudflare" | null }) {
	const fields: string[] = [];
	const values: Array<string | number | boolean | null> = [];
	if (input.account !== undefined) { fields.push("account = ?"); values.push(input.account.trim()); }
	if (input.nickname !== undefined) { fields.push("nickname = ?"); values.push(input.nickname.trim()); }
	if (input.email !== undefined) { fields.push("email = ?"); values.push(input.email?.trim().toLowerCase() || null); }
	if (input.avatar !== undefined) { fields.push("avatar_url = ?"); values.push(input.avatar?.trim() || randomPresetAvatar()); }
	if (input.password !== undefined) { fields.push("password_hash = ?"); values.push(await hashCommentPassword(input.password)); }
	if (input.isActive !== undefined) { fields.push("is_active = ?"); values.push(input.isActive); }
	if (input.isAdmin !== undefined) { fields.push("is_admin = ?"); values.push(input.isAdmin); }
	if (input.storageLocation !== undefined) {
		fields.push("storage_location = ?");
		values.push(input.storageLocation);
		fields.push("storage_location_switched_at = NOW()");
	}
	if (!fields.length) return false;
	values.push(id);
	const [result] = await pool.execute<ResultSetHeader>(`UPDATE comment_users SET ${fields.join(", ")} WHERE id = ?`, values);
	if (input.password !== undefined || input.isActive === false) {
		await pool.execute("DELETE FROM comment_sessions WHERE user_id = ?", [id]);
		await pool.execute("UPDATE kb_user_grants SET revoked_at = NOW() WHERE user_id = ? AND revoked_at IS NULL", [id]);
	}
	return result.affectedRows > 0;
}

export async function deleteCommentUser(id: number) {
	if (await userOwnsKnowledgeData(id)) {
		throw new UserDeletionBlockedError();
	}
	const [result] = await pool.execute<ResultSetHeader>("DELETE FROM comment_users WHERE id = ?", [id]);
	return result.affectedRows > 0;
}

export async function resetCommentUserPassword(id: number, password: string) {
	const [result] = await pool.execute<ResultSetHeader>("UPDATE comment_users SET password_hash = ? WHERE id = ?", [await hashCommentPassword(password), id]);
	if (result.affectedRows) {
		await pool.execute("DELETE FROM comment_sessions WHERE user_id = ?", [id]);
		await pool.execute("UPDATE kb_user_grants SET revoked_at = NOW() WHERE user_id = ? AND revoked_at IS NULL", [id]);
	}
	return result.affectedRows > 0;
}

export async function createSharedCommentSticker(input: { name: string; imageUrl: string; mimeType?: string; byteSize?: number }) {
	const [result] = await pool.execute<ResultSetHeader>("INSERT INTO comment_stickers (name, image_url, mime_type, byte_size) VALUES (?, ?, ?, ?)", [input.name.trim(), input.imageUrl, input.mimeType ?? "image/png", input.byteSize ?? 0]);
	return Number(result.insertId);
}

export async function deleteSharedCommentSticker(id: number) {
	const [result] = await pool.execute<ResultSetHeader>("DELETE FROM comment_stickers WHERE id = ?", [id]);
	return result.affectedRows > 0;
}

export type AdminPostInput = {
	slug: string;
	filename?: string | null;
	title: string;
	excerpt: string;
	content: string;
	cover?: string | null;
	topImage?: string | null;
	accessPassword?: string | null;
	accessPasswordHint?: string | null;
	clearAccessPassword?: boolean;
	limitViewsPerClient?: boolean;
	maxViewsPerClient?: number | null;
	categorySlug?: string | null;
	categoryName?: string | null;
	categoryNames?: string[];
	tagSlugs?: string[];
	tagNames?: string[];
	publishedAt?: string | null;
	pinned?: boolean;
	status?: "draft" | "published";
};

export async function createPost(input: AdminPostInput) {
	const connection = await pool.getConnection();
	try {
		await connection.beginTransaction();
		const categoryIds = await resolveCategoryIds(connection, input.categoryNames, input.categoryName, input.categorySlug);
		const categoryId = categoryIds[0] ?? null;
		const words = input.content.trim() ? input.content.trim().split(/\s+/u).length : 0;
		const status = input.status ?? "published";
		const secret = await resolveAccessSecret({
			accessPassword: input.accessPassword,
			accessPasswordHint: input.accessPasswordHint,
		});
		const limitViewsPerClient = Boolean(input.limitViewsPerClient);
		const maxViewsPerClient = limitViewsPerClient && input.maxViewsPerClient ? Math.max(1, Math.floor(input.maxViewsPerClient)) : null;
		const [result] = await connection.execute<ResultSetHeader>(
			`INSERT INTO posts (slug, filename, title, excerpt, content, cover, top_image, access_password_hash, access_password_hint, limit_views_per_client, max_views_per_client, category_id, status, pinned, words, minutes, published_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			[input.slug, input.filename?.trim() || input.slug, input.title, input.excerpt ?? "", input.content, input.cover ?? null, input.topImage ?? null, secret.passwordHash, secret.hint, limitViewsPerClient, maxViewsPerClient, categoryId, status, Boolean(input.pinned), words, Math.max(1, Math.ceil(words / 200)), postPublishedDate(input.publishedAt, status)],
		);
		await replacePostCategories(connection, result.insertId, categoryIds);
		await replacePostTags(connection, result.insertId, input.tagSlugs, input.tagNames);
		await connection.commit();
		return result.insertId;
	} catch (error) {
		await connection.rollback();
		throw error;
	} finally {
		connection.release();
	}
}

export async function deletePost(id: number) {
	const [result] = await pool.execute<ResultSetHeader>("DELETE FROM posts WHERE id = ?", [id]);
	return result.affectedRows > 0;
}

function mapAdminPost(row: RawPost & { status?: string }) {
	return { ...mapPost(row), status: row.status === "draft" ? "draft" : "published" };
}

export async function listAdminPosts(filters: { page: number; pageSize: number; status?: string; query?: string }) {
	const where = ["1 = 1"];
	const params: Array<string | number> = [];
	if (filters.status === "draft" || filters.status === "published") {
		where.push("p.status = ?");
		params.push(filters.status);
	}
	if (filters.query) {
		where.push("(p.title LIKE ? OR p.slug LIKE ? OR p.excerpt LIKE ?)");
		const value = `%${filters.query}%`;
		params.push(value, value, value);
	}
	const clause = `WHERE ${where.join(" AND ")}`;
	const [[count]] = await pool.query<RowDataPacket[]>(`SELECT COUNT(*) AS total FROM posts p ${clause}`, params);
	const offset = (filters.page - 1) * filters.pageSize;
	const [rows] = await pool.query<(RawPost & { status: string })[]>(
		`SELECT p.id, p.slug, p.filename, p.title, p.excerpt, p.content, p.cover, p.top_image, p.access_password_hash, p.access_password_hint, p.limit_views_per_client, p.max_views_per_client, p.category_id, p.status, p.pinned, p.views, p.words, p.minutes,
			 p.published_at, p.updated_at, c.name AS category_name, c.slug AS category_slug, ${categoryProjection}, ${tagProjection}
		 FROM posts p LEFT JOIN categories c ON c.id = p.category_id ${clause}
		 ORDER BY p.pinned DESC, p.updated_at DESC, p.id DESC LIMIT ? OFFSET ?`,
		[...params, filters.pageSize, offset],
	);
	return {
		items: rows.map(mapAdminPost),
		page: filters.page,
		pageSize: filters.pageSize,
		total: Number(count.total ?? 0),
		totalPages: Math.max(1, Math.ceil(Number(count.total ?? 0) / filters.pageSize)),
	};
}

export async function getAdminPost(id: number) {
	const [rows] = await pool.query<(RawPost & { status: string })[]>(
		`SELECT p.id, p.slug, p.filename, p.title, p.excerpt, p.content, p.cover, p.top_image, p.access_password_hash, p.access_password_hint, p.limit_views_per_client, p.max_views_per_client, p.category_id, p.status, p.pinned, p.views, p.words, p.minutes,
			 p.published_at, p.updated_at, c.name AS category_name, c.slug AS category_slug, ${categoryProjection}, ${tagProjection}
		 FROM posts p LEFT JOIN categories c ON c.id = p.category_id WHERE p.id = ? LIMIT 1`,
		[id],
	);
	return rows[0] ? mapAdminPost(rows[0]) : null;
}

type TaxonomyConnection = Awaited<ReturnType<typeof pool.getConnection>>;

function taxonomySlug(value: string) {
	const normalized = value.trim().toLowerCase().replace(/[^a-z0-9]+/gu, "-").replace(/^-+|-+$/gu, "").slice(0, 88);
	if (normalized) return normalized;
	const bytes = Buffer.from(value.trim(), "utf8").toString("hex").slice(0, 88);
	return `item-${bytes || "untitled"}`.slice(0, 100);
}

async function resolveTaxonomyId(connection: TaxonomyConnection, table: "categories" | "tags", rawValue: string | null | undefined) {
	const value = String(rawValue ?? "").trim();
	if (!value) return null;
	const [existing] = await connection.query<RowDataPacket[]>(`SELECT id FROM ${table} WHERE slug = ? OR name = ? ORDER BY (name = ?) DESC LIMIT 1`, [value, value, value]);
	if (existing[0]) return Number(existing[0].id);
	const name = value.slice(0, 80);
	let slug = taxonomySlug(value);
	const [slugRows] = await connection.query<RowDataPacket[]>(`SELECT id, name FROM ${table} WHERE slug = ? LIMIT 1`, [slug]);
	if (slugRows[0] && String(slugRows[0].name) !== name) {
		const suffix = Buffer.from(value, "utf8").toString("hex").slice(-10);
		slug = `${slug.slice(0, Math.max(1, 89 - suffix.length))}-${suffix}`.slice(0, 100);
	}
	try {
		const [result] = await connection.execute<ResultSetHeader>(`INSERT INTO ${table} (name, slug${table === "categories" ? ", description" : ""}) VALUES (?, ?${table === "categories" ? ", ''" : ""}) ON DUPLICATE KEY UPDATE id = LAST_INSERT_ID(id)`, [name, slug]);
		return Number(result.insertId);
	} catch (error) {
		const [retry] = await connection.query<RowDataPacket[]>(`SELECT id FROM ${table} WHERE slug = ? OR name = ? LIMIT 1`, [slug, name]);
		if (retry[0]) return Number(retry[0].id);
		throw error;
	}
}

async function resolveCategoryId(connection: TaxonomyConnection, value: string | null | undefined) {
	return resolveTaxonomyId(connection, "categories", value);
}

function normalizePostDate(value: string | Date | null | undefined): Date | null {
	if (value === null || value === undefined || (typeof value === "string" && !value.trim())) return null;
	if (value instanceof Date) {
		if (Number.isNaN(value.getTime())) throw new Error("Invalid post date");
		return value;
	}
	const date = new Date(value);
	if (Number.isNaN(date.getTime())) throw new Error("Invalid post date");
	return date;
}

function splitTaxonomyValues(values: Array<string | null | undefined>) {
	return [...new Set(values.flatMap((value) => String(value ?? "").split(/[,，]/u).map((item) => item.trim()).filter(Boolean)))];
}

async function resolveCategoryIds(connection: TaxonomyConnection, categoryNames?: string[], categoryName?: string | null, categorySlug?: string | null) {
	// Prefer the new multi-value field when present. Legacy callers retain the
	// original categoryName-over-categorySlug precedence.
	const values = categoryNames !== undefined
		? splitTaxonomyValues(categoryNames)
		: splitTaxonomyValues([categoryName?.trim() || categorySlug]);
	const ids: number[] = [];
	for (const value of values) {
		const id = await resolveCategoryId(connection, value);
		if (id !== null) ids.push(id);
	}
	return ids;
}

async function resolveTagIds(connection: TaxonomyConnection, tagSlugs?: string[], tagNames?: string[]) {
	const values = [...(tagNames ?? []), ...(tagSlugs ?? [])].map((item) => String(item).trim()).filter(Boolean);
	const unique = [...new Set(values)];
	const ids: number[] = [];
	for (const value of unique) {
		const id = await resolveTaxonomyId(connection, "tags", value);
		if (id !== null) ids.push(id);
	}
	return ids;
}

async function replacePostTags(connection: TaxonomyConnection, postId: number, tagSlugs?: string[], tagNames?: string[]) {
	await connection.execute("DELETE FROM post_tags WHERE post_id = ?", [postId]);
	const ids = await resolveTagIds(connection, tagSlugs, tagNames);
	for (const id of ids) await connection.execute("INSERT IGNORE INTO post_tags (post_id, tag_id) VALUES (?, ?)", [postId, id]);
}

async function replacePostCategories(connection: TaxonomyConnection, postId: number, categoryIds: number[]) {
	await connection.execute("DELETE FROM post_categories WHERE post_id = ?", [postId]);
	for (const id of categoryIds) await connection.execute("INSERT IGNORE INTO post_categories (post_id, category_id) VALUES (?, ?)", [postId, id]);
}

// mysql DATETIME has no timezone component. Passing the ISO string from the
// admin form directly makes MySQL reject the value because of its trailing
// offset; let mysql2 format a validated Date instance for the configured
// connection timezone instead.
function postPublishedDate(value: string | null | undefined, status: "draft" | "published") {
	return normalizePostDate(value) ?? (status === "published" ? new Date() : null);
}

export async function updatePost(id: number, input: AdminPostInput) {
	const connection = await pool.getConnection();
	try {
		await connection.beginTransaction();
		const [existing] = await connection.query<RowDataPacket[]>("SELECT id, access_password_hash, access_password_hint FROM posts WHERE id = ? FOR UPDATE", [id]);
		if (!existing[0]) {
			await connection.rollback();
			return null;
		}
		const categoryIds = await resolveCategoryIds(connection, input.categoryNames, input.categoryName, input.categorySlug);
		const categoryId = categoryIds[0] ?? null;
		const words = input.content.trim() ? input.content.trim().split(/\s+/u).length : 0;
		const status = input.status ?? "published";
		const accessPassword = input.clearAccessPassword && !input.accessPassword ? null : input.accessPassword;
		const secret = await resolveAccessSecret({
			accessPassword,
			accessPasswordHint: input.accessPasswordHint,
			existingHash: existing[0].access_password_hash ? String(existing[0].access_password_hash) : null,
			existingHint: existing[0].access_password_hint ? String(existing[0].access_password_hint) : null,
		});
		const limitViewsPerClient = input.limitViewsPerClient !== undefined ? Boolean(input.limitViewsPerClient) : false;
		const maxViewsPerClient = limitViewsPerClient && input.maxViewsPerClient ? Math.max(1, Math.floor(input.maxViewsPerClient)) : null;
		await connection.execute(
			`UPDATE posts SET slug = ?, filename = ?, title = ?, excerpt = ?, content = ?, cover = ?, top_image = ?, access_password_hash = ?, access_password_hint = ?, limit_views_per_client = ?, max_views_per_client = ?, category_id = ?, status = ?, pinned = ?, words = ?, minutes = ?, published_at = ? WHERE id = ?`,
			[input.slug, input.filename?.trim() || input.slug, input.title, input.excerpt ?? "", input.content, input.cover ?? null, input.topImage ?? null, secret.passwordHash, secret.hint, limitViewsPerClient, maxViewsPerClient, categoryId, status, Boolean(input.pinned), words, Math.max(1, Math.ceil(words / 200)), postPublishedDate(input.publishedAt, status), id],
		);
		await replacePostCategories(connection, id, categoryIds);
		await replacePostTags(connection, id, input.tagSlugs, input.tagNames);
		await connection.commit();
	} catch (error) {
		await connection.rollback();
		throw error;
	} finally {
		connection.release();
	}
	return getAdminPost(id);
}

function parseStoredDate(value: unknown) {
	if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
	if (value === null || value === undefined || value === "") return null;
	const text = String(value).trim();
	const date = new Date(text.includes("T") ? text : text.replace(" ", "T"));
	return Number.isNaN(date.getTime()) ? null : date;
}

// Agent writes must not clear access passwords, view limits, header images or filenames.
export async function reviseManagedPost(id: number, input: {
	slug: string;
	title: string;
	excerpt: string;
	content: string;
	cover?: string | null;
	categoryNames?: string[];
	tagNames?: string[];
	pinned?: boolean;
	status: "draft" | "published";
	words: number;
}) {
	const connection = await pool.getConnection();
	try {
		await connection.beginTransaction();
		const [existing] = await connection.query<RowDataPacket[]>(
			"SELECT id, cover, category_id, pinned, status, published_at FROM posts WHERE id = ? FOR UPDATE",
			[id],
		);
		if (!existing[0]) {
			await connection.rollback();
			return null;
		}
		const row = existing[0];
		const categoryIds = input.categoryNames !== undefined
			? await resolveCategoryIds(connection, input.categoryNames, null, null)
			: await existingCategoryIds(connection, id, row.category_id);
		const cover = input.cover === undefined ? (row.cover ? String(row.cover) : null) : input.cover;
		const pinned = input.pinned === undefined ? Boolean(Number(row.pinned)) : Boolean(input.pinned);
		const publishedAt = input.status === "published"
			? parseStoredDate(row.published_at) ?? new Date()
			: parseStoredDate(row.published_at);
		await connection.execute(
			`UPDATE posts SET slug = ?, title = ?, excerpt = ?, content = ?, cover = ?, category_id = ?, status = ?, pinned = ?, words = ?, minutes = ?, published_at = ? WHERE id = ?`,
			[input.slug, input.title, input.excerpt, input.content, cover, categoryIds[0] ?? null, input.status, pinned, input.words, Math.max(1, Math.ceil(input.words / 400)), publishedAt, id],
		);
		await replacePostCategories(connection, id, categoryIds);
		if (input.tagNames !== undefined) await replacePostTags(connection, id, undefined, input.tagNames);
		await connection.commit();
	} catch (error) {
		await connection.rollback();
		throw error;
	} finally {
		connection.release();
	}
	return getAdminPost(id);
}

async function existingCategoryIds(connection: TaxonomyConnection, postId: number, legacyCategoryId: unknown) {
	const [linked] = await connection.query<RowDataPacket[]>("SELECT category_id FROM post_categories WHERE post_id = ? ORDER BY category_id ASC", [postId]);
	const ids = linked.map((item) => Number(item.category_id)).filter((item) => Number.isInteger(item) && item > 0);
	if (ids.length) return ids;
	const legacy = Number(legacyCategoryId);
	return Number.isInteger(legacy) && legacy > 0 ? [legacy] : [];
}

export async function updatePostReadingStats(id: number, words: number) {
	await pool.execute("UPDATE posts SET words = ?, minutes = ? WHERE id = ?", [words, Math.max(1, Math.ceil(words / 400)), id]);
}

export async function listAllTags(): Promise<Tag[]> {
	const [rows] = await pool.query<RowDataPacket[]>("SELECT t.id, t.name, t.slug, COUNT(pt.post_id) AS postCount FROM tags t LEFT JOIN post_tags pt ON pt.tag_id = t.id GROUP BY t.id ORDER BY t.name ASC");
	return rows.map((row) => ({ id: Number(row.id), name: String(row.name), slug: String(row.slug), postCount: Number(row.postCount) }));
}

export async function listAllCategories(): Promise<Category[]> {
	const [rows] = await pool.query<RowDataPacket[]>(
		`SELECT c.id, c.name, c.slug, c.description, COUNT(DISTINCT p.id) AS postCount
		 FROM categories c LEFT JOIN post_categories pc ON pc.category_id = c.id
		 LEFT JOIN posts p ON p.id = pc.post_id
		 GROUP BY c.id ORDER BY c.name ASC`,
	);
	return rows.map((row) => ({
		id: Number(row.id),
		name: String(row.name),
		slug: String(row.slug),
		description: String(row.description ?? ""),
		postCount: Number(row.postCount),
	}));
}

export async function createCategory(input: { name: string; slug: string; description?: string }) {
	const [result] = await pool.execute<ResultSetHeader>("INSERT INTO categories (name, slug, description) VALUES (?, ?, ?)", [input.name, input.slug, input.description ?? ""]);
	return result.insertId;
}

export async function updateCategory(id: number, input: { name: string; slug: string; description?: string }) {
	const [result] = await pool.execute<ResultSetHeader>("UPDATE categories SET name = ?, slug = ?, description = ? WHERE id = ?", [input.name, input.slug, input.description ?? "", id]);
	return result.affectedRows > 0;
}

export async function deleteCategory(id: number) {
	const [result] = await pool.execute<ResultSetHeader>("DELETE FROM categories WHERE id = ?", [id]);
	return result.affectedRows > 0;
}

export async function createTag(input: { name: string; slug: string }) {
	const [result] = await pool.execute<ResultSetHeader>("INSERT INTO tags (name, slug) VALUES (?, ?)", [input.name, input.slug]);
	return result.insertId;
}

export async function updateTag(id: number, input: { name: string; slug: string }) {
	const [result] = await pool.execute<ResultSetHeader>("UPDATE tags SET name = ?, slug = ? WHERE id = ?", [input.name, input.slug, id]);
	return result.affectedRows > 0;
}

export async function deleteTag(id: number) {
	const [result] = await pool.execute<ResultSetHeader>("DELETE FROM tags WHERE id = ?", [id]);
	return result.affectedRows > 0;
}

export async function listAllDynamics() {
	const [rows] = await pool.query<RowDataPacket[]>("SELECT id, body, images, published_at AS publishedAt, created_at AS createdAt FROM dynamics ORDER BY published_at DESC, id DESC");
	return rows.map((row) => ({ id: Number(row.id), body: String(row.body), images: parseJsonArray<string>(row.images), publishedAt: String(row.publishedAt), createdAt: String(row.createdAt) }));
}

export async function createDynamic(input: { body: string; images?: string[]; publishedAt?: string }) {
	const [result] = await pool.execute<ResultSetHeader>("INSERT INTO dynamics (body, images, published_at) VALUES (?, ?, COALESCE(?, NOW()))", [input.body, JSON.stringify(input.images ?? []), input.publishedAt ?? null]);
	return result.insertId;
}

export async function updateDynamic(id: number, input: { body: string; images?: string[]; publishedAt?: string }) {
	const [result] = await pool.execute<ResultSetHeader>("UPDATE dynamics SET body = ?, images = ?, published_at = COALESCE(?, published_at) WHERE id = ?", [input.body, JSON.stringify(input.images ?? []), input.publishedAt ?? null, id]);
	return result.affectedRows > 0;
}

export async function deleteDynamic(id: number) {
	const [result] = await pool.execute<ResultSetHeader>("DELETE FROM dynamics WHERE id = ?", [id]);
	return result.affectedRows > 0;
}

const managedPageDefaults: Record<ManagedPageKey, { title: string; content: string }> = {
	about: { title: "关于", content: "# 关于\n\n这里是站点的关于页面。" },
	transfer: { title: "传送", content: "# 传送\n\n这里是站点的传送页。" },
	issues: { title: "问题总结", content: "# 问题总结\n\n这里记录常见问题与解决方案。" },
};

function normalizeManagedPageKey(value: unknown): ManagedPageKey | null {
	return value === "about" || value === "transfer" || value === "issues" ? value : null;
}

function normalizeFriendLinks(value: unknown): FriendLink[] {
	let source: unknown = value;
	if (typeof source === "string") {
		try { source = JSON.parse(source); } catch { source = []; }
	}
	if (!Array.isArray(source)) return [];
	return source.slice(0, 50).map((item) => {
		const row = item && typeof item === "object" ? item as Record<string, unknown> : {};
		const url = String(row.url ?? row.href ?? row.link ?? "").trim().slice(0, 2000);
		const logo = String(row.logo ?? row.icon ?? row.image ?? "").trim().slice(0, 2000);
		return {
			name: String(row.name ?? row.title ?? row.label ?? "").trim().slice(0, 120),
			url,
			logo,
			description: String(row.description ?? row.text ?? "").trim().slice(0, 500),
		};
	}).filter((item) => {
		if (!item.name || !item.url) return false;
		try {
			const parsed = item.url.startsWith("/") ? null : new URL(item.url);
			if (parsed && !["http:", "https:"].includes(parsed.protocol.toLowerCase())) return false;
		} catch { return false; }
		if (item.logo) {
			try {
				const parsedLogo = item.logo.startsWith("/") ? null : new URL(item.logo);
				if (parsedLogo && !["http:", "https:"].includes(parsedLogo.protocol.toLowerCase())) return false;
			} catch { return false; }
		}
		return true;
	});
}

function mapManagedPage(row: RowDataPacket | undefined, page: ManagedPageKey): ManagedPage {
	const defaults = managedPageDefaults[page];
	return {
		page,
		title: String(row?.title ?? defaults.title),
		content: String(row?.content ?? defaults.content),
		friendLinksIntro: String(row?.friendLinksIntro ?? row?.friend_links_intro ?? ""),
		friendLinks: normalizeFriendLinks(row?.friendLinks ?? row?.friend_links),
		updatedAt: String(row?.updatedAt ?? row?.updated_at ?? ""),
	};
}

export async function getManagedPage(pageInput: unknown): Promise<ManagedPage | null> {
	const page = normalizeManagedPageKey(pageInput);
	if (!page) return null;
	const [rows] = await pool.query<RowDataPacket[]>("SELECT page_key AS page, title, content, friend_links_intro AS friendLinksIntro, friend_links AS friendLinks, updated_at AS updatedAt FROM managed_pages WHERE page_key = ? LIMIT 1", [page]);
	return mapManagedPage(rows[0], page);
}

export async function listManagedPages(): Promise<ManagedPage[]> {
	const [rows] = await pool.query<RowDataPacket[]>("SELECT page_key AS page, title, content, friend_links_intro AS friendLinksIntro, friend_links AS friendLinks, updated_at AS updatedAt FROM managed_pages ORDER BY page_key ASC");
	const byPage = new Map(rows.map((row) => [String(row.page), row]));
	return (["about", "transfer", "issues"] as ManagedPageKey[]).map((page) => mapManagedPage(byPage.get(page), page));
}

export async function saveManagedPage(input: { page: ManagedPageKey; title: string; content: string; friendLinksIntro?: string; friendLinks?: FriendLink[] }) {
	const page = normalizeManagedPageKey(input.page);
	if (!page) return null;
	const title = input.title.trim().slice(0, 255);
	const content = input.content.trim();
	const friendLinksIntro = page === "transfer" ? String(input.friendLinksIntro ?? "").trim().slice(0, 500) : "";
	const friendLinks = page === "transfer" ? normalizeFriendLinks(input.friendLinks) : [];
	await pool.execute("INSERT INTO managed_pages (page_key, title, content, friend_links_intro, friend_links) VALUES (?, ?, ?, ?, ?) ON DUPLICATE KEY UPDATE title = VALUES(title), content = VALUES(content), friend_links_intro = VALUES(friend_links_intro), friend_links = VALUES(friend_links)", [page, title, content, friendLinksIntro, JSON.stringify(friendLinks)]);
	return getManagedPage(page);
}

export async function deleteManagedPage(pageInput: unknown) {
	const page = normalizeManagedPageKey(pageInput);
	if (!page) return false;
	const [result] = await pool.execute<ResultSetHeader>("DELETE FROM managed_pages WHERE page_key = ?", [page]);
	return result.affectedRows > 0;
}

function mapChangelog(row: RowDataPacket): Changelog {
	return {
		id: Number(row.id),
		slug: String(row.slug ?? ""),
		title: String(row.title ?? ""),
		version: String(row.version ?? ""),
		date: String(row.date ?? row.releaseDate ?? row.release_date ?? ""),
		published: Boolean(Number(row.published)),
		content: String(row.content ?? ""),
		updatedAt: String(row.updatedAt ?? row.updated_at ?? ""),
	};
}

export async function listChangelogs(options: { publishedOnly?: boolean; limit?: number } = {}): Promise<Changelog[]> {
	const limit = Math.max(1, Math.min(200, Math.trunc(options.limit ?? 100)));
	const where = options.publishedOnly ? "WHERE published <> 0" : "";
	const sql = "SELECT id, slug, title, version, release_date AS date, published, content, updated_at AS updatedAt FROM changelogs " + where + " ORDER BY release_date DESC, id DESC LIMIT ?";
	const [rows] = await pool.query<RowDataPacket[]>(sql, [limit]);
	return rows.map(mapChangelog);
}

export async function getChangelog(idOrSlug: number | string): Promise<Changelog | null> {
	const parsedId = typeof idOrSlug === "number" || /^\d+$/u.test(String(idOrSlug)) ? Number(idOrSlug) : null;
	const byId = parsedId !== null && Number.isSafeInteger(parsedId);
	const sql = "SELECT id, slug, title, version, release_date AS date, published, content, updated_at AS updatedAt FROM changelogs WHERE " + (byId ? "id = ?" : "slug = ?") + " LIMIT 1";
	const [rows] = await pool.query<RowDataPacket[]>(sql, [byId ? parsedId : String(idOrSlug)]);
	return rows[0] ? mapChangelog(rows[0]) : null;
}

export async function createChangelog(input: { slug: string; title: string; version?: string; date?: string | null; published?: boolean; content: string }) {
	const [result] = await pool.execute<ResultSetHeader>("INSERT INTO changelogs (slug, title, version, release_date, published, content) VALUES (?, ?, ?, COALESCE(?, NOW()), ?, ?)", [input.slug, input.title, input.version ?? "", input.date ?? null, input.published ? 1 : 0, input.content]);
	return getChangelog(Number(result.insertId));
}

export async function updateChangelog(id: number, input: { slug?: string; title?: string; version?: string; date?: string | null; published?: boolean; content?: string }) {
	const current = await getChangelog(id);
	if (!current) return null;
	const published = input.published === undefined ? (current.published ? 1 : 0) : (input.published ? 1 : 0);
	await pool.execute("UPDATE changelogs SET slug = ?, title = ?, version = ?, release_date = COALESCE(?, release_date), published = ?, content = ? WHERE id = ?", [input.slug ?? current.slug, input.title ?? current.title, input.version ?? current.version, input.date ?? null, published, input.content ?? current.content, id]);
	return getChangelog(id);
}

export async function deleteChangelog(id: number) {
	const [result] = await pool.execute<ResultSetHeader>("DELETE FROM changelogs WHERE id = ?", [id]);
	return result.affectedRows > 0;
}

function mapFeedback(row: RowDataPacket): FeedbackEntry {
	const status = row.status === "processing" || row.status === "resolved" ? row.status : "open";
	return { id: Number(row.id), category: String(row.category ?? "other"), subject: String(row.subject ?? ""), content: String(row.content ?? ""), contact: String(row.contact ?? ""), pageUrl: String(row.pageUrl ?? row.page_url ?? ""), status, clientIp: String(row.clientIp ?? row.client_ip ?? ""), clientUa: String(row.clientUa ?? row.client_ua ?? ""), createdAt: String(row.createdAt ?? row.created_at ?? ""), updatedAt: String(row.updatedAt ?? row.updated_at ?? "") };
}

export async function createFeedback(input: { category?: string; subject: string; content: string; contact?: string; pageUrl?: string; clientIp?: string; clientUa?: string }) {
	const [result] = await pool.execute<ResultSetHeader>("INSERT INTO feedback_entries (category, subject, content, contact, page_url, status, client_ip, client_ua) VALUES (?, ?, ?, ?, ?, 'open', ?, ?)", [input.category ?? "other", input.subject, input.content, input.contact ?? "", input.pageUrl ?? "", input.clientIp ?? "", input.clientUa ?? ""]);
	return getFeedback(Number(result.insertId));
}

export async function getFeedback(id: number): Promise<FeedbackEntry | null> {
	const [rows] = await pool.query<RowDataPacket[]>("SELECT id, category, subject, content, contact, page_url AS pageUrl, status, client_ip AS clientIp, client_ua AS clientUa, created_at AS createdAt, updated_at AS updatedAt FROM feedback_entries WHERE id = ? LIMIT 1", [id]);
	return rows[0] ? mapFeedback(rows[0]) : null;
}

export async function listAdminFeedback(options: { page?: number; limit?: number; status?: string; keyword?: string } = {}) {
	const page = Math.max(1, Math.min(100000, Math.trunc(options.page ?? 1)));
	const limit = Math.max(1, Math.min(100, Math.trunc(options.limit ?? 20)));
	const params: Array<string | number> = [];
	const where: string[] = [];
	if (options.status && ["open", "processing", "resolved"].includes(options.status)) { where.push("status = ?"); params.push(options.status); }
	if (options.keyword?.trim()) { const keyword = "%" + options.keyword.trim().slice(0, 120) + "%"; where.push("(subject LIKE ? OR content LIKE ? OR contact LIKE ? OR page_url LIKE ?)"); params.push(keyword, keyword, keyword, keyword); }
	const clause = where.length ? "WHERE " + where.join(" AND ") : "";
	const [[count]] = await pool.query<RowDataPacket[]>("SELECT COUNT(*) AS total FROM feedback_entries " + clause, params);
	const [rows] = await pool.query<RowDataPacket[]>("SELECT id, category, subject, content, contact, page_url AS pageUrl, status, client_ip AS clientIp, client_ua AS clientUa, created_at AS createdAt, updated_at AS updatedAt FROM feedback_entries " + clause + " ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?", [...params, limit, (page - 1) * limit]);
	const total = Number(count?.total ?? 0);
	return { items: rows.map(mapFeedback), page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) };
}

export async function updateFeedbackStatus(id: number, status: "open" | "processing" | "resolved") {
	const [result] = await pool.execute<ResultSetHeader>("UPDATE feedback_entries SET status = ? WHERE id = ?", [status, id]);
	return result.affectedRows > 0 ? getFeedback(id) : null;
}

export async function deleteFeedback(id: number) {
	const [result] = await pool.execute<ResultSetHeader>("DELETE FROM feedback_entries WHERE id = ?", [id]);
	return result.affectedRows > 0;
}

export async function listAdminComments(status?: string) {
	const params: string[] = [];
	const validStatus = status === "pending" || status === "approved" || status === "spam" ? status : undefined;
	const clause = validStatus ? "WHERE c.status = ?" : "";
	if (validStatus) params.push(validStatus);
	const [rows] = await pool.query<RowDataPacket[]>(`SELECT c.id, c.post_id AS postId, c.user_id AS userId, c.parent_id AS parentId, c.author_name AS authorName, c.author_email AS authorEmail, c.author_avatar AS authorAvatar, c.body, c.status, c.created_at AS createdAt, c.client_ip AS ip, c.ip_location AS ipLocation, c.client_device AS device, c.client_browser AS browser, c.client_ua AS userAgent, c.is_admin AS isAdmin, p.title AS postTitle FROM comments c LEFT JOIN posts p ON p.id = c.post_id ${clause} ORDER BY c.created_at DESC`, params);
	return Promise.all(rows.map(async (row) => ({ id: Number(row.id), postId: row.postId ? Number(row.postId) : null, userId: row.userId ? Number(row.userId) : null, parentId: row.parentId ? Number(row.parentId) : null, authorName: String(row.authorName), authorEmail: row.authorEmail ? String(row.authorEmail) : null, authorAvatar: row.authorAvatar ? String(row.authorAvatar) : null, body: String(row.body), status: String(row.status), createdAt: String(row.createdAt), ip: row.ip ? String(row.ip) : null, ipLocation: await displayIpLocation(row.ipLocation, row.ip), device: row.device ? String(row.device) : null, browser: row.browser ? String(row.browser) : null, userAgent: row.userAgent ? String(row.userAgent) : null, isAdmin: Boolean(Number(row.isAdmin)), postTitle: row.postTitle ? String(row.postTitle) : null })));
}

export async function getCommentUserId(id: number): Promise<number | null> {
	const [[row]] = await pool.query<RowDataPacket[]>("SELECT user_id FROM comments WHERE id = ? LIMIT 1", [id]);
	const userId = Number(row?.user_id);
	return Number.isFinite(userId) && userId > 0 ? userId : null;
}

export async function updateCommentStatus(id: number, status: "pending" | "approved" | "spam") {
	const [result] = await pool.execute<ResultSetHeader>("UPDATE comments SET status = ? WHERE id = ?", [status, id]);
	return result.affectedRows > 0;
}

export async function deleteComment(id: number) {
	const [result] = await pool.execute<ResultSetHeader>("DELETE FROM comments WHERE id = ?", [id]);
	return result.affectedRows > 0;
}

export async function verifyAdminCredentials(username: string, password: string): Promise<AdminUser | null> {
	const login = username.trim();
	if (!login || !password) return null;
	const [[row]] = await pool.query<RowDataPacket[]>("SELECT * FROM admin_users WHERE username = ? LIMIT 1", [login]);
	const passwordOk = await verifyAdminPassword(password, row ? String(row.password_hash) : null);
	if (!row || !Boolean(Number(row.is_active)) || !passwordOk) return null;
	const user = mapAdminUser(row);
	// 非枚举：只把本次校验读到的哈希交给调用方，避免序列化进接口响应。
	Object.defineProperty(user, "passwordHash", { value: String(row.password_hash), enumerable: false });
	return user;
}

export async function getAdminPasswordState(username: string): Promise<{ passwordHash: string; isActive: boolean } | null> {
	const login = username.trim();
	if (!login) return null;
	const [[row]] = await pool.query<RowDataPacket[]>(
		"SELECT password_hash, is_active FROM admin_users WHERE username = ? LIMIT 1",
		[login],
	);
	if (!row || row.password_hash == null) return null;
	return { passwordHash: String(row.password_hash), isActive: Boolean(Number(row.is_active)) };
}

export async function authenticateAdmin(username: string, password: string) {
	const [[row]] = await pool.query<RowDataPacket[]>("SELECT * FROM admin_users WHERE username = ? LIMIT 1", [username]);
	const passwordOk = await verifyAdminPassword(password, row ? String(row.password_hash) : null);
	if (!row || !Boolean(Number(row.is_active)) || !passwordOk) return null;
	const user = mapAdminUser(row);
	await pool.execute("UPDATE admin_users SET last_login_at = NOW() WHERE id = ?", [user.id]);
	const token = randomBytes(32).toString("base64url");
	await pool.execute(`INSERT INTO admin_sessions (token_hash, user_id, expires_at) VALUES (?, ?, DATE_ADD(NOW(), INTERVAL ${ADMIN_SESSION_DAYS} DAY))`, [sessionHash(token), user.id]);
	return { token, user: { ...user, lastLoginAt: new Date().toISOString() }, expiresIn: `${ADMIN_SESSION_DAYS}d` };
}

export async function getAdminSession(token: string): Promise<AdminUser | null> {
	if (!token.trim()) return null;
	const [[row]] = await pool.query<RowDataPacket[]>(
		"SELECT u.* FROM admin_sessions s INNER JOIN admin_users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires_at > NOW() AND u.is_active <> 0 LIMIT 1",
		[sessionHash(token)],
	);
	if (!row) return null;
	await pool.execute("UPDATE admin_sessions SET last_used_at = NOW() WHERE token_hash = ?", [sessionHash(token)]);
	return mapAdminUser(row);
}

export async function revokeAdminSession(token: string) {
	if (!token.trim()) return;
	await pool.execute("DELETE FROM admin_sessions WHERE token_hash = ?", [sessionHash(token)]);
}

export async function listAdminUsers() {
	const [rows] = await pool.query<RowDataPacket[]>("SELECT id, username, display_name, role, is_active, created_at, updated_at, last_login_at FROM admin_users ORDER BY username ASC");
	return rows.map(mapAdminUser);
}

export async function createAdminUser(input: { username: string; password: string; displayName?: string; role?: "admin" | "superadmin" }) {
	const [result] = await pool.execute<ResultSetHeader>(
		"INSERT INTO admin_users (username, display_name, password_hash, role, is_active) VALUES (?, ?, ?, ?, TRUE)",
		[input.username, input.displayName?.trim() || input.username, await hashAdminPassword(input.password), input.role ?? "admin"],
	);
	return Number(result.insertId);
}

async function assertRetainsActiveSuperadmin(db: { query: mysql.Pool["query"] }, targetId: number, next: { role?: "admin" | "superadmin"; isActive?: boolean; deleted?: boolean }) {
	// 锁住全部启用的超级管理员行，避免两个请求同时看到「还有另一个」然后都降级。
	await db.query("SELECT id FROM admin_users WHERE role = 'superadmin' AND is_active <> 0 FOR UPDATE");
	const [[row]] = await db.query<RowDataPacket[]>(
		"SELECT role, is_active AS isActive FROM admin_users WHERE id = ? LIMIT 1",
		[targetId],
	);
	if (!row || row.role !== "superadmin" || Number(row.isActive) === 0) return;
	const removesSuperadmin = next.deleted === true || next.isActive === false || (next.role !== undefined && next.role !== "superadmin");
	if (!removesSuperadmin) return;
	const [[countRow]] = await db.query<RowDataPacket[]>(
		"SELECT COUNT(*) AS total FROM admin_users WHERE role = 'superadmin' AND is_active <> 0 AND id <> ?",
		[targetId],
	);
	if (Number(countRow?.total ?? 0) < 1) {
		throw Object.assign(new Error("至少保留一个启用的超级管理员"), { statusCode: 409 });
	}
}

export async function updateAdminUser(id: number, input: { username?: string; password?: string; displayName?: string; role?: "admin" | "superadmin"; isActive?: boolean }) {
	const passwordHash = input.password !== undefined ? await hashAdminPassword(input.password) : undefined;
	const fields: string[] = [];
	const values: Array<string | number | boolean> = [];
	if (input.username !== undefined) { fields.push("username = ?"); values.push(input.username); }
	if (passwordHash !== undefined) { fields.push("password_hash = ?"); values.push(passwordHash); }
	if (input.displayName !== undefined) { fields.push("display_name = ?"); values.push(input.displayName.trim() || input.username || ""); }
	if (input.role !== undefined) { fields.push("role = ?"); values.push(input.role); }
	if (input.isActive !== undefined) { fields.push("is_active = ?"); values.push(input.isActive); }
	if (!fields.length) return false;
	const connection = await pool.getConnection();
	try {
		await connection.beginTransaction();
		await assertRetainsActiveSuperadmin(connection, id, { role: input.role, isActive: input.isActive });
		const [[existing]] = await connection.query<RowDataPacket[]>("SELECT id FROM admin_users WHERE id = ? LIMIT 1", [id]);
		if (!existing) {
			await connection.rollback();
			return false;
		}
		values.push(id);
		await connection.execute(`UPDATE admin_users SET ${fields.join(", ")} WHERE id = ?`, values);
		if (passwordHash !== undefined || input.isActive === false) {
			await connection.execute("DELETE FROM admin_sessions WHERE user_id = ?", [id]);
		}
		await connection.commit();
		return true;
	} catch (error) {
		await connection.rollback();
		throw error;
	} finally {
		connection.release();
	}
}

export async function resetAdminPassword(id: number, password: string) {
	const passwordHash = await hashAdminPassword(password);
	const connection = await pool.getConnection();
	try {
		await connection.beginTransaction();
		await assertRetainsActiveSuperadmin(connection, id, {});
		const [result] = await connection.execute<ResultSetHeader>("UPDATE admin_users SET password_hash = ? WHERE id = ?", [passwordHash, id]);
		if (result.affectedRows) await connection.execute("DELETE FROM admin_sessions WHERE user_id = ?", [id]);
		await connection.commit();
		return result.affectedRows > 0;
	} catch (error) {
		await connection.rollback();
		throw error;
	} finally {
		connection.release();
	}
}

export async function deleteAdminUser(id: number) {
	const connection = await pool.getConnection();
	try {
		await connection.beginTransaction();
		await assertRetainsActiveSuperadmin(connection, id, { deleted: true });
		await connection.execute("DELETE FROM admin_sessions WHERE user_id = ?", [id]);
		const [result] = await connection.execute<ResultSetHeader>("DELETE FROM admin_users WHERE id = ?", [id]);
		await connection.commit();
		return result.affectedRows > 0;
	} catch (error) {
		await connection.rollback();
		throw error;
	} finally {
		connection.release();
	}
}

export type AdminDriveRecord = {
	id: number;
	originalName: string;
	storageName: string;
	mimeType: string;
	byteSize: number;
	publicToken: string;
	accessPasswordHash: string | null;
	accessPasswordHint: string | null;
	downloadCount: number;
	createdAt: string;
};

type DriveOwner = { id: number | null; username: string };

function mapAdminDrive(row: RowDataPacket): AdminDriveRecord {
	return {
		id: Number(row.id),
		originalName: String(row.originalName),
		storageName: String(row.storageName),
		mimeType: String(row.mimeType),
		byteSize: Number(row.byteSize),
		publicToken: String(row.publicToken),
		accessPasswordHash: row.accessPasswordHash ? String(row.accessPasswordHash) : null,
		accessPasswordHint: row.accessPasswordHash && row.accessPasswordHint ? String(row.accessPasswordHint).trim() : null,
		downloadCount: Number(row.downloadCount),
		createdAt: String(row.createdAt),
	};
}

const adminDriveProjection = "id, original_name AS originalName, storage_name AS storageName, mime_type AS mimeType, byte_size AS byteSize, public_token AS publicToken, access_password_hash AS accessPasswordHash, access_password_hint AS accessPasswordHint, download_count AS downloadCount, created_at AS createdAt";

function driveOwnerClause(owner: DriveOwner, alias = "") {
	const column = (name: string) => alias ? `${alias}.${name}` : name;
	if (owner.id !== null) return { sql: `${column("owner_admin_id")} = ?`, params: [owner.id] as Array<string | number> };
	return { sql: `${column("owner_admin_id")} IS NULL AND ${column("owner_username")} = ?`, params: [owner.username] };
}

export async function createAdminDriveFile(input: {
	ownerAdminId: number | null;
	ownerUsername: string;
	originalName: string;
	storageName: string;
	mimeType: string;
	byteSize: number;
	publicToken: string;
	accessPassword?: string | null;
	accessPasswordHint?: string | null;
}) {
	const secret = await resolveAccessSecret({ accessPassword: input.accessPassword ?? null, accessPasswordHint: input.accessPasswordHint ?? null });
	const [result] = await pool.execute<ResultSetHeader>(
		"INSERT INTO admin_drive_files (owner_admin_id, owner_username, original_name, storage_name, mime_type, byte_size, public_token, access_password_hash, access_password_hint) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
		[input.ownerAdminId, input.ownerUsername, input.originalName, input.storageName, input.mimeType, input.byteSize, input.publicToken, secret.passwordHash, secret.hint],
	);
	const [[row]] = await pool.query<RowDataPacket[]>(`SELECT ${adminDriveProjection} FROM admin_drive_files WHERE id = ? LIMIT 1`, [result.insertId]);
	if (!row) throw new Error("Drive file was not stored");
	return mapAdminDrive(row);
}

export async function listAdminDriveFiles(owner: DriveOwner) {
	const clause = driveOwnerClause(owner);
	const [[count]] = await pool.query<RowDataPacket[]>(`SELECT COUNT(*) AS total FROM admin_drive_files WHERE ${clause.sql}`, clause.params);
	const [rows] = await pool.query<RowDataPacket[]>(
		`SELECT ${adminDriveProjection} FROM admin_drive_files WHERE ${clause.sql} ORDER BY created_at DESC, id DESC LIMIT 500`,
		clause.params,
	);
	return { items: rows.map(mapAdminDrive), total: Number(count?.total ?? 0) };
}

export async function getAdminDriveFileByToken(token: string) {
	const [[row]] = await pool.query<RowDataPacket[]>(`SELECT ${adminDriveProjection} FROM admin_drive_files WHERE public_token = ? LIMIT 1`, [token]);
	return row ? mapAdminDrive(row) : null;
}

export async function updateAdminDriveAccessPassword(id: number, owner: DriveOwner, input: { accessPassword?: string | null; accessPasswordHint?: string | null }) {
	const clause = driveOwnerClause(owner);
	const [[existing]] = await pool.query<RowDataPacket[]>(`SELECT ${adminDriveProjection} FROM admin_drive_files WHERE id = ? AND ${clause.sql} LIMIT 1`, [id, ...clause.params]);
	if (!existing) return null;
	const current = mapAdminDrive(existing);
	const secret = await resolveAccessSecret({ accessPassword: input.accessPassword, accessPasswordHint: input.accessPasswordHint, existingHash: current.accessPasswordHash, existingHint: current.accessPasswordHint });
	await pool.execute(
		`UPDATE admin_drive_files SET access_password_hash = ?, access_password_hint = ? WHERE id = ? AND ${clause.sql}`,
		[secret.passwordHash, secret.hint, id, ...clause.params],
	);
	return mapAdminDrive({ ...existing, accessPasswordHash: secret.passwordHash, accessPasswordHint: secret.hint });
}

export async function incrementAdminDriveDownload(id: number) {
	await pool.execute("UPDATE admin_drive_files SET download_count = download_count + 1 WHERE id = ?", [id]);
}

export async function deleteAdminDriveFile(id: number, owner: DriveOwner) {
	const clause = driveOwnerClause(owner);
	const [[row]] = await pool.query<RowDataPacket[]>(
		`SELECT storage_name AS storageName FROM admin_drive_files WHERE id = ? AND ${clause.sql} LIMIT 1`,
		[id, ...clause.params],
	);
	if (!row) return null;
	const [result] = await pool.execute<ResultSetHeader>(`DELETE FROM admin_drive_files WHERE id = ? AND ${clause.sql}`, [id, ...clause.params]);
	if (!result.affectedRows) return null;
	return { storageName: String(row.storageName) };
}

export async function listAdminDriveStorageNames(ownerAdminId: number) {
	const [rows] = await pool.query<RowDataPacket[]>("SELECT storage_name AS storageName FROM admin_drive_files WHERE owner_admin_id = ?", [ownerAdminId]);
	return rows.map((row) => String(row.storageName));
}

export type AdminDriveUploadRecord = {
	id: string;
	originalName: string;
	storageName: string;
	mimeType: string;
	byteSize: number;
	receivedBytes: number;
};

const adminDriveUploadProjection = "id, original_name AS originalName, storage_name AS storageName, mime_type AS mimeType, byte_size AS byteSize, received_bytes AS receivedBytes";

function mapAdminDriveUpload(row: RowDataPacket): AdminDriveUploadRecord {
	return {
		id: String(row.id),
		originalName: String(row.originalName),
		storageName: String(row.storageName),
		mimeType: String(row.mimeType),
		byteSize: Number(row.byteSize),
		receivedBytes: Number(row.receivedBytes),
	};
}

export async function createAdminDriveUpload(input: {
	id: string;
	ownerAdminId: number | null;
	ownerUsername: string;
	originalName: string;
	storageName: string;
	mimeType: string;
	byteSize: number;
}) {
	await pool.execute(
		"INSERT INTO admin_drive_uploads (id, owner_admin_id, owner_username, original_name, storage_name, mime_type, byte_size, received_bytes) VALUES (?, ?, ?, ?, ?, ?, ?, 0)",
		[input.id, input.ownerAdminId, input.ownerUsername, input.originalName, input.storageName, input.mimeType, input.byteSize],
	);
	return getAdminDriveUpload(input.id, { id: input.ownerAdminId, username: input.ownerUsername });
}

export async function getAdminDriveUpload(id: string, owner: DriveOwner) {
	const clause = driveOwnerClause(owner);
	const [[row]] = await pool.query<RowDataPacket[]>(
		`SELECT ${adminDriveUploadProjection} FROM admin_drive_uploads WHERE id = ? AND ${clause.sql} LIMIT 1`,
		[id, ...clause.params],
	);
	return row ? mapAdminDriveUpload(row) : null;
}

export async function advanceAdminDriveUpload(id: string, owner: DriveOwner, fromBytes: number, addedBytes: number) {
	const clause = driveOwnerClause(owner);
	const [result] = await pool.execute<ResultSetHeader>(
		`UPDATE admin_drive_uploads SET received_bytes = received_bytes + ? WHERE id = ? AND received_bytes = ? AND ${clause.sql}`,
		[addedBytes, id, fromBytes, ...clause.params],
	);
	return result.affectedRows > 0;
}

export async function discardAdminDriveUpload(id: string, owner: DriveOwner) {
	const clause = driveOwnerClause(owner, "u");
	const [[row]] = await pool.query<RowDataPacket[]>(
		`SELECT u.storage_name AS storageName
		 FROM admin_drive_uploads u
		 LEFT JOIN admin_drive_files f ON f.storage_name = u.storage_name
		 WHERE u.id = ? AND f.id IS NULL AND ${clause.sql}
		 LIMIT 1`,
		[id, ...clause.params],
	);
	if (!row) return null;
	const [result] = await pool.execute<ResultSetHeader>(
		`DELETE u FROM admin_drive_uploads u
		 LEFT JOIN admin_drive_files f ON f.storage_name = u.storage_name
		 WHERE u.id = ? AND f.id IS NULL AND ${clause.sql}`,
		[id, ...clause.params],
	);
	if (!result.affectedRows) return null;
	return { storageName: String(row.storageName) };
}

export async function removeAdminDriveUploadRow(id: string, owner: DriveOwner) {
	const clause = driveOwnerClause(owner);
	const [result] = await pool.execute<ResultSetHeader>(`DELETE FROM admin_drive_uploads WHERE id = ? AND ${clause.sql}`, [id, ...clause.params]);
	return result.affectedRows > 0;
}

export async function listAdminDriveUploadStorageNames(ownerAdminId: number) {
	const [rows] = await pool.query<RowDataPacket[]>("SELECT storage_name AS storageName FROM admin_drive_uploads WHERE owner_admin_id = ?", [ownerAdminId]);
	return rows.map((row) => String(row.storageName));
}

export async function listExpiredAdminDriveUploads(olderThanHours: number) {
	const hours = Math.trunc(olderThanHours);
	if (!Number.isInteger(hours) || hours < 1 || hours > 24 * 30) throw new Error("Invalid upload expiry");
	const [rows] = await pool.query<RowDataPacket[]>(
		`SELECT u.id AS id, u.storage_name AS storageName
		 FROM admin_drive_uploads u
		 LEFT JOIN admin_drive_files f ON f.storage_name = u.storage_name
		 WHERE f.id IS NULL AND u.updated_at < DATE_SUB(NOW(), INTERVAL ${hours} HOUR)`,
	);
	return rows.map((row) => ({ id: String(row.id), storageName: String(row.storageName) }));
}

export async function deleteAdminDriveUploadById(id: string) {
	const [result] = await pool.execute<ResultSetHeader>("DELETE FROM admin_drive_uploads WHERE id = ?", [id]);
	return result.affectedRows > 0;
}

function auditText(value: unknown, maximum: number) {
	const text = value === null || value === undefined ? "" : String(value).trim();
	return text.length > maximum ? text.slice(0, Math.max(0, maximum - 3)) + "..." : text;
}

function normalizeAuditIp(value: unknown) {
	let ip = auditText(value, AUDIT_TEXT_LIMITS.ip);
	if (ip.includes(",")) ip = ip.split(",", 1)[0]?.trim() ?? "";
	if (ip.startsWith("[") && ip.includes("]")) ip = ip.slice(1, ip.indexOf("]"));
	const zoneIndex = ip.indexOf("%");
	if (zoneIndex >= 0) ip = ip.slice(0, zoneIndex);
	// IPv6 text is case-insensitive. Lowercase it before unwrapping mapped IPv4
	// addresses so equivalent spellings share one audit group.
	if (ip.includes(":")) ip = ip.toLowerCase();
	if (ip.startsWith("::ffff:")) ip = ip.slice(7);
	return auditText(ip, AUDIT_TEXT_LIMITS.ip);
}

function redactAuditValue(value: unknown, depth = 0): unknown {
	if (depth > 4) return "[MaxDepth]";
	if (value === null || value === undefined) return value;
	if (typeof value === "string") return auditText(value, 240);
	if (typeof value === "number" || typeof value === "boolean") return value;
	if (Buffer.isBuffer(value)) return "[Binary]";
	if (Array.isArray(value)) return value.slice(0, 50).map((item) => redactAuditValue(item, depth + 1));
	if (typeof value === "object") {
		const output: Record<string, unknown> = {};
		for (const [key, item] of Object.entries(value as Record<string, unknown>).slice(0, 50)) {
			output[key] = AUDIT_SENSITIVE_FIELD.test(key) ? "[REDACTED]" : redactAuditValue(item, depth + 1);
		}
		return output;
	}
	return auditText(value, 240);
}

function serializeAuditPayload(value: unknown) {
	if (value === undefined || value === null) return "";
	if (typeof value === "string") {
		const text = auditText(value, 12000);
		try {
			return auditText(JSON.stringify(redactAuditValue(JSON.parse(text))), 6000);
		} catch {
			return AUDIT_SENSITIVE_FIELD.test(text) ? "[REDACTED]" : auditText(text, 6000);
		}
	}
	try {
		return auditText(JSON.stringify(redactAuditValue(value)), 6000);
	} catch {
		return "";
	}
}

function auditNumber(value: unknown, fallback = 0, maximum = 2_147_483_647) {
	const parsed = Number(value);
	if (!Number.isFinite(parsed)) return fallback;
	return Math.min(maximum, Math.max(0, Math.trunc(parsed)));
}

function auditNullableText(value: unknown, maximum: number) {
	return auditText(value, maximum);
}

function mapAuditLogRow(row: RowDataPacket) {
	const statusCode = auditNumber(row.statusCode ?? row.status_code);
	const durationMs = auditNumber(row.durationMs ?? row.duration_ms);
	return {
		id: String(row.id),
		createdAt: String(row.createdAt ?? row.created_at ?? ""),
		ip: normalizeAuditIp(row.ip),
		method: auditNullableText(row.method, AUDIT_TEXT_LIMITS.method),
		path: auditNullableText(row.path, AUDIT_TEXT_LIMITS.path),
		action: auditNullableText(row.action ?? row.action_name, AUDIT_TEXT_LIMITS.action),
		statusCode,
		status: statusCode,
		actorRole: auditNullableText(row.actorRole ?? row.actor_role, AUDIT_TEXT_LIMITS.actorRole),
		actorId: auditNullableText(row.actorId ?? row.actor_id, AUDIT_TEXT_LIMITS.actorId),
		actorAccount: auditNullableText(row.actorAccount ?? row.actor_account, AUDIT_TEXT_LIMITS.actorAccount),
		clientName: auditNullableText(row.clientName ?? row.client_name, AUDIT_TEXT_LIMITS.clientName),
		clientUa: auditNullableText(row.clientUa ?? row.client_ua, AUDIT_TEXT_LIMITS.clientUa),
		durationMs,
		duration: durationMs,
	};
}

function normalizeAuditPage(value: unknown, fallback: number, maximum: number) {
	const parsed = Number(value);
	if (!Number.isInteger(parsed) || parsed < 1) return fallback;
	return Math.min(parsed, maximum);
}

function auditQueryString(value: unknown) {
	if (Array.isArray(value)) return auditText(value[0], 200);
	return auditText(value, 200);
}

export async function writeAuditLog(input: AuditLogInput) {
	try {
		const createdAt = input.createdAt instanceof Date ? input.createdAt : new Date(input.createdAt ?? Date.now());
		const safeDate = Number.isNaN(createdAt.getTime()) ? new Date() : createdAt;
		const method = auditText(input.method, AUDIT_TEXT_LIMITS.method).toUpperCase();
		const path = auditText(input.path, AUDIT_TEXT_LIMITS.path) || "/";
		await pool.execute(
			"INSERT INTO audit_logs (created_at, ip, method, path, action_name, status_code, actor_role, actor_id, actor_account, client_name, client_ua, request_payload, duration_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
			[
				safeDate,
				normalizeAuditIp(input.ip),
				method,
				path,
				auditText(input.action ?? (method + " " + path), AUDIT_TEXT_LIMITS.action),
				auditNumber(input.statusCode),
				auditText(input.actorRole, AUDIT_TEXT_LIMITS.actorRole),
				auditText(input.actorId, AUDIT_TEXT_LIMITS.actorId),
				auditText(input.actorAccount, AUDIT_TEXT_LIMITS.actorAccount),
				auditText(input.clientName, AUDIT_TEXT_LIMITS.clientName),
				auditText(input.clientUa, AUDIT_TEXT_LIMITS.clientUa),
				serializeAuditPayload(input.requestPayload),
				auditNumber(input.durationMs),
			],
		);
	} catch (error) {
		// Observability must never turn a successful request into a failed one.
		console.warn("[audit-log] write failed:", error instanceof Error ? error.message : error);
	}
}

export async function listAuditLogs(filters: AuditLogFilters = {}) {
	const page = normalizeAuditPage(filters.page, 1, 1_000_000);
	const limit = normalizeAuditPage(filters.limit, 50, 200);
	const groupLogPreviewLimit = normalizeAuditPage(filters.groupLogPreviewLimit, 5, 50);
	const viewMode = filters.viewMode === "ip" ? "ip" : "timeline";
	const where: string[] = ["1 = 1"];
	const params: Array<string | number> = [];
	const keyword = auditQueryString(filters.keyword);
	if (keyword) {
		const pattern = "%" + keyword + "%";
		where.push("(" + AUDIT_IP_SQL + " LIKE ? OR action_name LIKE ? OR path LIKE ? OR actor_account LIKE ? OR actor_id LIKE ? OR client_name LIKE ? OR client_ua LIKE ? OR request_payload LIKE ?)");
		params.push(pattern, pattern, pattern, pattern, pattern, pattern, pattern, pattern);
	}
	const method = auditQueryString(filters.method).toUpperCase();
	if (method) { where.push("method = ?"); params.push(method); }
	const actorRole = auditQueryString(filters.actorRole).toLowerCase();
	if (actorRole) { where.push("LOWER(actor_role) = ?"); params.push(actorRole); }
	if (filters.isAdmin === true) where.push("COALESCE(actor_role, '') <> ''");
	if (filters.isAdmin === false) where.push("COALESCE(actor_role, '') = ''");
	const path = auditQueryString(filters.path);
	if (path) { where.push("path LIKE ?"); params.push("%" + path + "%"); }
	const whereSql = "WHERE " + where.join(" AND ");

	const [[summaryRow]] = await pool.query<RowDataPacket[]>(
		"SELECT COUNT(*) AS totalLogs, COUNT(DISTINCT " + AUDIT_IP_SQL + ") AS uniqueIpCount FROM audit_logs " + whereSql,
		params,
	);
	const summary = { totalLogs: Number(summaryRow?.totalLogs ?? 0), uniqueIpCount: Number(summaryRow?.uniqueIpCount ?? 0) };
	const offset = (page - 1) * limit;

	if (viewMode === "ip") {
		const [[totalRow]] = await pool.query<RowDataPacket[]>(
			"SELECT COUNT(*) AS total FROM (SELECT " + AUDIT_IP_SQL + " AS groupedIp FROM audit_logs " + whereSql + " GROUP BY groupedIp) grouped",
			params,
		);
		const total = Number(totalRow?.total ?? 0);
		const [groupRows] = await pool.query<RowDataPacket[]>(
			"SELECT grouped.groupedIp AS ip, grouped.hitCount, grouped.errorCount, grouped.avgDurationMs, grouped.maxDurationMs, " +
			"latestLog.id AS latestId, latestLog.created_at AS latestAt, latestLog.method AS latestMethod, latestLog.path AS latestPath, " +
			"latestLog.action_name AS latestAction, latestLog.status_code AS latestStatusCode, latestLog.actor_role AS latestActorRole, " +
			"latestLog.actor_account AS latestActorAccount, latestLog.client_name AS latestClientName " +
			"FROM (SELECT " + AUDIT_IP_SQL + " AS groupedIp, COUNT(*) AS hitCount, " +
			"SUM(CASE WHEN status_code >= 400 THEN 1 ELSE 0 END) AS errorCount, AVG(duration_ms) AS avgDurationMs, " +
			"MAX(duration_ms) AS maxDurationMs, MAX(id) AS latestId FROM audit_logs " + whereSql +
			" GROUP BY groupedIp ORDER BY latestId DESC LIMIT ? OFFSET ?) grouped " +
			"INNER JOIN audit_logs latestLog ON latestLog.id = grouped.latestId ORDER BY grouped.latestId DESC",
			[...params, limit, offset],
		);
		const groups = await Promise.all(groupRows.map(async (row) => ({
			ip: normalizeAuditIp(row.ip),
			ipLocation: await locateIp(normalizeAuditIp(row.ip)),
			hitCount: Number(row.hitCount ?? 0),
			errorCount: Number(row.errorCount ?? 0),
			avgDurationMs: Number.isFinite(Number(row.avgDurationMs)) ? Math.round(Number(row.avgDurationMs)) : 0,
			maxDurationMs: auditNumber(row.maxDurationMs),
			latestAt: String(row.latestAt ?? ""),
			latestMethod: auditNullableText(row.latestMethod, AUDIT_TEXT_LIMITS.method),
			latestPath: auditNullableText(row.latestPath, AUDIT_TEXT_LIMITS.path),
			latestAction: auditNullableText(row.latestAction, AUDIT_TEXT_LIMITS.action),
			latestStatusCode: auditNumber(row.latestStatusCode),
			latestActorRole: auditNullableText(row.latestActorRole, AUDIT_TEXT_LIMITS.actorRole),
			latestActorAccount: auditNullableText(row.latestActorAccount, AUDIT_TEXT_LIMITS.actorAccount),
			latestClientName: auditNullableText(row.latestClientName, AUDIT_TEXT_LIMITS.clientName),
			recent: [] as Array<ReturnType<typeof mapAuditLogRow> & { ipLocation: Awaited<ReturnType<typeof locateIp>> }>,
		})));
		if (groups.length) {
			const ips = groups.map((item) => item.ip);
			const placeholders = ips.map(() => "?").join(", ");
			const [recentRows] = await pool.query<RowDataPacket[]>(
				"SELECT * FROM (SELECT id, created_at AS createdAt, ip, method, path, action_name AS action, status_code AS statusCode, " +
				"actor_role AS actorRole, actor_id AS actorId, actor_account AS actorAccount, client_name AS clientName, client_ua AS clientUa, " +
				"duration_ms AS durationMs, ROW_NUMBER() OVER (PARTITION BY " + AUDIT_IP_SQL + " ORDER BY id DESC) AS rowNumber " +
				"FROM audit_logs " + whereSql + " AND " + AUDIT_IP_SQL + " IN (" + placeholders + ")) ranked " +
				"WHERE rowNumber <= ? ORDER BY id DESC",
				[...params, ...ips, groupLogPreviewLimit],
			);
			const recentByIp = new Map<string, Array<ReturnType<typeof mapAuditLogRow> & { ipLocation: Awaited<ReturnType<typeof locateIp>> }>>();
			for (const row of recentRows) {
				const ip = normalizeAuditIp(row.ip);
				const list = recentByIp.get(ip) ?? [];
				list.push({ ...mapAuditLogRow(row), ipLocation: await locateIp(ip) });
				recentByIp.set(ip, list);
			}
			for (const group of groups) group.recent = recentByIp.get(group.ip) ?? [];
		}
		return { page, limit, groupLogPreviewLimit, total, viewMode, summary, items: groups };
	}

	const [rows] = await pool.query<RowDataPacket[]>(
		"SELECT id, created_at AS createdAt, ip, method, path, action_name AS action, status_code AS statusCode, " +
		"actor_role AS actorRole, actor_id AS actorId, actor_account AS actorAccount, client_name AS clientName, " +
		"client_ua AS clientUa, duration_ms AS durationMs FROM audit_logs " + whereSql + " ORDER BY id DESC LIMIT ? OFFSET ?",
		[...params, limit, offset],
	);
	const items = await Promise.all(rows.map(async (row) => {
		const mapped = mapAuditLogRow(row);
		return { ...mapped, ipLocation: await locateIp(mapped.ip) };
	}));
	return { page, limit, groupLogPreviewLimit, total: summary.totalLogs, viewMode, summary, items };
}

export async function clearAuditLogs() {
	try {
		const [result] = await pool.execute<ResultSetHeader>("DELETE FROM audit_logs");
		return Number(result.affectedRows ?? 0);
	} catch (error) {
		console.warn("[audit-log] clear failed:", error instanceof Error ? error.message : error);
		throw error;
	}
}

export async function getSiteSetting(key: string) {
	const [[row]] = await pool.query<RowDataPacket[]>("SELECT setting_value AS value FROM site_settings WHERE setting_key = ? LIMIT 1", [key]);
	if (!row?.value) return null;
	if (typeof row.value !== "string") return row.value;
	try { return JSON.parse(row.value); } catch { return null; }
}

export async function saveSiteSetting(key: string, value: unknown) {
	await pool.execute("INSERT INTO site_settings (setting_key, setting_value) VALUES (?, ?) ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value)", [key, JSON.stringify(value)]);
}

export async function deleteSiteSetting(key: string) {
	await pool.execute("DELETE FROM site_settings WHERE setting_key = ?", [key]);
}


export async function getAuthorProfile() {
	const [[row]] = await pool.query<RowDataPacket[]>("SELECT * FROM authors ORDER BY id LIMIT 1");
	return mapAuthor(row);
}

function shanghaiDateKey(value = new Date()) {
	return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit" }).format(value);
}

export async function getAuthorProfileActivity(daysInput = 365) {
	const days = Math.max(28, Math.min(730, Math.trunc(daysInput)));
	const todayKey = shanghaiDateKey();
	const [year, month, day] = todayKey.split("-").map(Number);
	const start = new Date(year, month - 1, day - days + 1);
	const startKey = `${start.getFullYear()}-${String(start.getMonth() + 1).padStart(2, "0")}-${String(start.getDate()).padStart(2, "0")}`;
	const [rows] = await pool.query<RowDataPacket[]>(
		"SELECT DATE_FORMAT(published_at, '%Y-%m-%d') AS date, COUNT(*) AS count FROM posts WHERE status = 'published' AND published_at IS NOT NULL AND published_at >= ? GROUP BY DATE_FORMAT(published_at, '%Y-%m-%d') ORDER BY date ASC",
		[`${startKey} 00:00:00`],
	);
	const counts = new Map(rows.map((row) => [String(row.date), Number(row.count)]));
	const activity: AuthorActivityDay[] = [];
	for (let index = 0; index < days; index += 1) {
		const date = new Date(start.getFullYear(), start.getMonth(), start.getDate() + index);
		const key = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
		activity.push({ date: key, count: counts.get(key) ?? 0 });
	}
	return {
		from: activity[0]?.date ?? null,
		to: activity.at(-1)?.date ?? null,
		totalPosts: activity.reduce((total, day) => total + day.count, 0),
		days: activity,
	};
}

export type AuthorProfileInput = {
	name: string;
	bio: string;
	avatar: string;
	email?: string | null;
	githubUrl?: string | null;
	qqUrl?: string | null;
	rssUrl?: string | null;
	links?: Array<{ label: string; url: string; icon?: string | null }>;
	// API requests may carry a partial profile; normalizeAuthorProfile makes the
	// persisted document complete and clamps all public-facing values.
	profile?: unknown;
};

export async function saveSiteConfiguration(value: unknown, author?: AuthorProfileInput | null) {
	const connection = await pool.getConnection();
	try {
		await connection.beginTransaction();
		await connection.execute("INSERT INTO site_settings (setting_key, setting_value) VALUES ('site', ?) ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value)", [JSON.stringify(value)]);
		if (author) {
			const [[existing]] = await connection.query<RowDataPacket[]>("SELECT id FROM authors ORDER BY id LIMIT 1 FOR UPDATE");
			const values = [author.name, author.bio, author.avatar, author.email ?? null, author.githubUrl ?? null, author.qqUrl ?? null, author.rssUrl ?? null, JSON.stringify(author.links ?? []), JSON.stringify(normalizeAuthorProfile(author.profile))];
			if (existing) {
				await connection.execute("UPDATE authors SET name = ?, bio = ?, avatar = ?, email = ?, github_url = ?, qq_url = ?, rss_url = ?, links = ?, profile = ? WHERE id = ?", [...values, existing.id]);
			} else {
				await connection.execute("INSERT INTO authors (name, bio, avatar, email, github_url, qq_url, rss_url, links, profile) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)", values);
			}
		}
		await connection.commit();
	} catch (error) {
		await connection.rollback();
		throw error;
	} finally {
		connection.release();
	}
}

type AnnouncementHistoryRecord = {
	id: number | string;
	content: string;
	publishedAt: string;
	updatedAt: string;
	isVisible: boolean;
	isPinned: boolean;
	sortOrder: number;
	isCurrent?: boolean;
	readOnly?: boolean;
};

export type AnnouncementResponse = {
	content: string;
	updatedAt: string;
	historyId: number | null;
	storage: "mysql";
	displayItems: AnnouncementHistoryRecord[];
};

type AnnouncementConnection = Awaited<ReturnType<typeof pool.getConnection>>;
type AnnouncementDb = typeof pool | AnnouncementConnection;

const announcementHistoryProjection =
	"id, content, published_at AS publishedAt, updated_at AS updatedAt, is_visible AS isVisible, is_pinned AS isPinned, sort_order AS sortOrder";

function announcementEnabled(value: unknown) {
	if (typeof value === "boolean") return value;
	if (typeof value === "bigint") return value !== 0n;
	const numeric = Number(value);
	return Number.isFinite(numeric) && numeric !== 0;
}

function announcementSortValue(value: unknown) {
	const numeric = typeof value === "number" ? value : Number(value);
	return Number.isInteger(numeric) && numeric >= -100000 && numeric <= 100000 ? numeric : 0;
}

function mapAnnouncementHistory(row: RowDataPacket): AnnouncementHistoryRecord {
	return {
		id: Number(row.id),
		content: String(row.content ?? ""),
		publishedAt: String(row.publishedAt ?? row.published_at ?? ""),
		updatedAt: String(row.updatedAt ?? row.updated_at ?? ""),
		isVisible: announcementEnabled(row.isVisible ?? row.is_visible ?? 0),
		isPinned: announcementEnabled(row.isPinned ?? row.is_pinned ?? 0),
		sortOrder: announcementSortValue(row.sortOrder ?? row.sort_order ?? 0),
		...(row.isCurrent === undefined ? {} : { isCurrent: Boolean(row.isCurrent) }),
	};
}

function parseAnnouncementSetting(value: unknown): { content: string; historyId: number | null } {
	let parsed: unknown = value;
	if (typeof parsed === "string") {
		try {
			parsed = JSON.parse(parsed);
		} catch {
			return { content: String(parsed), historyId: null };
		}
	}
	if (typeof parsed === "string") return { content: parsed, historyId: null };
	if (!parsed || typeof parsed !== "object") return { content: "", historyId: null };
	const record = parsed as { content?: unknown; historyId?: unknown };
	const historyId = Number(record.historyId);
	return {
		content: typeof record.content === "string" ? record.content : "",
		historyId: Number.isInteger(historyId) && historyId > 0 ? historyId : null,
	};
}

function parseAnnouncementDate(value: string | Date | null | undefined): Date {
	if (value instanceof Date) return value;
	if (!value || !String(value).trim()) return new Date();
	const date = new Date(value);
	if (Number.isNaN(date.getTime())) throw new Error("Invalid announcement date");
	return date;
}

async function readAnnouncementSetting(connection: AnnouncementDb = pool, forUpdate = false) {
	const [[row]] = await connection.query<RowDataPacket[]>(
		"SELECT setting_value AS value, updated_at AS updatedAt FROM site_settings WHERE setting_key = 'announcement' LIMIT 1" + (forUpdate ? " FOR UPDATE" : ""),
	);
	const setting = parseAnnouncementSetting(row?.value);
	return { ...setting, updatedAt: String(row?.updatedAt ?? "") };
}

async function lockAnnouncementSetting(connection: AnnouncementConnection) {
	await connection.execute(
		"INSERT INTO site_settings (setting_key, setting_value) VALUES ('announcement', ?) ON DUPLICATE KEY UPDATE setting_key = VALUES(setting_key)",
		[JSON.stringify({ content: "", historyId: null })],
	);
	return readAnnouncementSetting(connection, true);
}

async function writeAnnouncementSetting(connection: AnnouncementConnection, content: string, historyId: number | null) {
	await connection.execute(
		"UPDATE site_settings SET setting_value = ? WHERE setting_key = 'announcement'",
		[JSON.stringify({ content, historyId })],
	);
}

async function readAnnouncementHistoryById(connection: AnnouncementDb, id: number, forUpdate = false) {
	const [rows] = await connection.query<RowDataPacket[]>(
		"SELECT " + announcementHistoryProjection + " FROM announcement_history WHERE id = ? LIMIT 1" + (forUpdate ? " FOR UPDATE" : ""),
		[id],
	);
	return rows[0] ?? null;
}

async function archiveUnlinkedCurrent(connection: AnnouncementConnection, current: Awaited<ReturnType<typeof readAnnouncementSetting>>) {
	const content = current.content.trim();
	if (current.historyId !== null || !content) return null;
	const [result] = await connection.execute<ResultSetHeader>(
		"INSERT INTO announcement_history (content, published_at, is_visible, is_pinned, sort_order) VALUES (?, ?, TRUE, FALSE, 0)",
		[content, parseAnnouncementDate(current.updatedAt)],
	);
	return Number(result.insertId);
}

async function frontAnnouncementSortOrder(connection: AnnouncementDb, exceptId?: number) {
	const sql = exceptId
		? "SELECT MIN(sort_order) AS minSort FROM announcement_history WHERE is_visible <> 0 AND is_pinned = 0 AND id <> ?"
		: "SELECT MIN(sort_order) AS minSort FROM announcement_history WHERE is_visible <> 0 AND is_pinned = 0";
	const [[row]] = await connection.query<RowDataPacket[]>(sql, exceptId ? [exceptId] : []);
	const minSort = row?.minSort == null || row.minSort === "" ? null : Number(row.minSort);
	if (minSort == null || !Number.isInteger(minSort)) return 0;
	return Math.max(-100000, minSort - 1);
}

async function readAnnouncementDisplayItems(connection: AnnouncementDb = pool) {
	const [rows] = await connection.query<RowDataPacket[]>(
		"SELECT " + announcementHistoryProjection + " FROM announcement_history WHERE is_visible = 1 ORDER BY is_pinned DESC, sort_order ASC, published_at DESC, id DESC LIMIT 50",
	);
	return rows.map((row) => mapAnnouncementHistory(row));
}

async function readAnnouncementResponse(connection: AnnouncementDb = pool): Promise<AnnouncementResponse> {
	const current = await readAnnouncementSetting(connection);
	const displayItems = await readAnnouncementDisplayItems(connection);
	return {
		content: current.content,
		updatedAt: current.updatedAt,
		historyId: current.historyId,
		storage: "mysql",
		displayItems: displayItems.map((item) => ({ ...item, isCurrent: item.id === current.historyId })),
	};
}

async function ensureLinkedCurrentAnnouncement() {
	const preview = await readAnnouncementSetting();
	if (preview.historyId !== null || !preview.content.trim()) return;
	const connection = await pool.getConnection();
	try {
		await connection.beginTransaction();
		const current = await lockAnnouncementSetting(connection);
		const content = current.content.trim();
		if (current.historyId !== null || !content) {
			await connection.commit();
			return;
		}
		const [matches] = await connection.query<RowDataPacket[]>(
			"SELECT id FROM announcement_history WHERE TRIM(content) = ? ORDER BY published_at DESC, id DESC LIMIT 1",
			[content],
		);
		let historyId = Number(matches[0]?.id ?? 0);
		if (!Number.isInteger(historyId) || historyId < 1) {
			const [result] = await connection.execute<ResultSetHeader>(
				"INSERT INTO announcement_history (content, published_at, is_visible, is_pinned, sort_order) VALUES (?, ?, TRUE, FALSE, 0)",
				[content, parseAnnouncementDate(current.updatedAt)],
			);
			historyId = Number(result.insertId);
		} else {
			await connection.execute("UPDATE announcement_history SET is_visible = TRUE WHERE id = ?", [historyId]);
		}
		await writeAnnouncementSetting(connection, content, historyId);
		await connection.commit();
	} catch (error) {
		await connection.rollback();
		throw error;
	} finally {
		connection.release();
	}
}

export async function getCurrentAnnouncement(): Promise<AnnouncementResponse> {
	await ensureLinkedCurrentAnnouncement();
	return readAnnouncementResponse();
}

export async function saveAnnouncement(content: string, publishedAt?: string | Date | null) {
	const normalized = String(content ?? "").trim();
	const connection = await pool.getConnection();
	try {
		await connection.beginTransaction();
		const current = await lockAnnouncementSetting(connection);
		await archiveUnlinkedCurrent(connection, current);

		let historyId: number | null = null;
		if (normalized) {
			const sortOrder = await frontAnnouncementSortOrder(connection);
			const [historyResult] = await connection.execute<ResultSetHeader>(
				"INSERT INTO announcement_history (content, published_at, is_visible, is_pinned, sort_order) VALUES (?, ?, TRUE, FALSE, ?)",
				[normalized, parseAnnouncementDate(publishedAt), sortOrder],
			);
			historyId = Number(historyResult.insertId);
		}
		await writeAnnouncementSetting(connection, normalized, historyId);
		const response = await readAnnouncementResponse(connection);
		await connection.commit();
		return response;
	} catch (error) {
		await connection.rollback();
		throw error;
	} finally {
		connection.release();
	}
}

export async function listAnnouncementHistory(filters: { page: number; limit: number; keyword?: string }, visibleOnly = false) {
	await ensureLinkedCurrentAnnouncement();
	const where: string[] = [];
	const params: Array<string | number> = [];
	if (filters.keyword) {
		where.push("content LIKE ?");
		params.push("%" + filters.keyword + "%");
	}
	if (visibleOnly) where.push("is_visible = 1");
	const clause = where.length ? "WHERE " + where.join(" AND ") : "";
	const current = await readAnnouncementSetting();
	const [[count]] = await pool.query<RowDataPacket[]>("SELECT COUNT(*) AS total FROM announcement_history " + clause, params);
	const keyword = filters.keyword?.toLocaleLowerCase();
	const includeReadOnlyCurrent =
		!visibleOnly &&
		current.historyId === null &&
		Boolean(current.content.trim()) &&
		(!keyword || current.content.toLocaleLowerCase().includes(keyword));
	const logicalOffset = (filters.page - 1) * filters.limit;
	// The legacy unlinked current announcement is a virtual row. Its chronological
	// position, rather than an always-first position, keeps every page consistent.
	let virtualIndex = -1;
	if (includeReadOnlyCurrent) {
		const [[before]] = await pool.query<RowDataPacket[]>(
			"SELECT COUNT(*) AS total FROM announcement_history " + clause + (clause ? " AND " : "WHERE ") + "published_at > ?",
			[...params, current.updatedAt],
		);
		virtualIndex = Number(before?.total ?? 0);
	}
	const includeVirtualOnPage = virtualIndex >= logicalOffset && virtualIndex < logicalOffset + filters.limit;
	const historyOffset = logicalOffset - (virtualIndex >= 0 && logicalOffset > virtualIndex ? 1 : 0);
	const historyLimit = Math.max(0, filters.limit - (includeVirtualOnPage ? 1 : 0));
	const [rows] = historyLimit > 0
		? await pool.query<RowDataPacket[]>(
			"SELECT " + announcementHistoryProjection + " FROM announcement_history " + clause + " ORDER BY published_at DESC, id DESC LIMIT ? OFFSET ?",
			[...params, historyLimit, historyOffset],
		)
		: [[] as RowDataPacket[]];
	const items: AnnouncementHistoryRecord[] = rows.map((row) => mapAnnouncementHistory({ ...row, isCurrent: Number(row.id) === current.historyId }));
	if (includeVirtualOnPage) {
		items.splice(virtualIndex - logicalOffset, 0, {
			id: "current",
			content: current.content,
			publishedAt: current.updatedAt,
			updatedAt: current.updatedAt,
			isVisible: false,
			isPinned: false,
			sortOrder: 0,
			isCurrent: true,
			readOnly: true,
		});
	}
	return { items, total: Number(count?.total ?? 0) + (includeReadOnlyCurrent ? 1 : 0), page: filters.page, limit: filters.limit, storage: "mysql" as const };
}

export async function createAnnouncementHistory(input: { content: string; publishedAt?: string | null }) {
	const content = String(input.content ?? "").trim();
	if (!content) throw new Error("Announcement content cannot be empty");
	const [result] = await pool.execute<ResultSetHeader>(
		"INSERT INTO announcement_history (content, published_at, is_visible, is_pinned, sort_order) VALUES (?, ?, FALSE, FALSE, 0)",
		[content, parseAnnouncementDate(input.publishedAt)],
	);
	const row = await readAnnouncementHistoryById(pool, Number(result.insertId));
	return row ? mapAnnouncementHistory(row) : null;
}

export async function updateAnnouncementHistory(id: number, input: { content: string; publishedAt?: string | null }) {
	const content = String(input.content ?? "").trim();
	if (!content) throw new Error("Announcement content cannot be empty");
	const connection = await pool.getConnection();
	try {
		await connection.beginTransaction();
		const current = await lockAnnouncementSetting(connection);
		const existing = await readAnnouncementHistoryById(connection, id, true);
		if (!existing) {
			await connection.rollback();
			return null;
		}
		await connection.execute("UPDATE announcement_history SET content = ?, published_at = ? WHERE id = ?", [content, parseAnnouncementDate(input.publishedAt ?? String(existing.publishedAt ?? "")), id]);
		if (current.historyId === id) await writeAnnouncementSetting(connection, content, id);
		const updated = await readAnnouncementHistoryById(connection, id);
		await connection.commit();
		return updated ? mapAnnouncementHistory(updated) : null;
	} catch (error) {
		await connection.rollback();
		throw error;
	} finally {
		connection.release();
	}
}

export async function updateAnnouncementHistoryDisplay(id: number, changes: { isVisible?: boolean; isPinned?: boolean; sortOrder?: number }) {
	const connection = await pool.getConnection();
	try {
		await connection.beginTransaction();
		await lockAnnouncementSetting(connection);
		const existing = await readAnnouncementHistoryById(connection, id, true);
		if (!existing) {
			await connection.rollback();
			return null;
		}
		const currentVisible = announcementEnabled(existing.isVisible);
		const currentPinned = announcementEnabled(existing.isPinned);
		let isVisible = changes.isVisible ?? currentVisible;
		let isPinned = changes.isPinned ?? currentPinned;
		if (isPinned) isVisible = true;
		if (!isVisible) isPinned = false;
		if (isPinned && !currentPinned) await connection.execute("UPDATE announcement_history SET is_pinned = FALSE WHERE id <> ? AND is_pinned <> FALSE", [id]);
		const assignments: string[] = [];
		const params: Array<boolean | number> = [];
		if (changes.isVisible !== undefined || changes.isPinned !== undefined || isVisible !== currentVisible || isPinned !== currentPinned) {
			assignments.push("is_visible = ?", "is_pinned = ?");
			params.push(isVisible, isPinned);
		}
		if (changes.sortOrder !== undefined) {
			assignments.push("sort_order = ?");
			params.push(announcementSortValue(changes.sortOrder));
		}
		if (assignments.length) await connection.execute("UPDATE announcement_history SET " + assignments.join(", ") + " WHERE id = ?", [...params, id]);
		const updated = await readAnnouncementHistoryById(connection, id);
		await connection.commit();
		return updated ? mapAnnouncementHistory(updated) : null;
	} catch (error) {
		await connection.rollback();
		throw error;
	} finally {
		connection.release();
	}
}

export async function deleteAnnouncementHistory(id: number) {
	const connection = await pool.getConnection();
	try {
		await connection.beginTransaction();
		const current = await lockAnnouncementSetting(connection);
		const existing = await readAnnouncementHistoryById(connection, id, true);
		if (!existing) {
			await connection.rollback();
			return false;
		}
		if (current.historyId === id) await writeAnnouncementSetting(connection, "", null);
		await connection.execute("DELETE FROM announcement_history WHERE id = ?", [id]);
		await connection.commit();
		return true;
	} catch (error) {
		await connection.rollback();
		throw error;
	} finally {
		connection.release();
	}
}

export async function publishAnnouncementHistory(id: number) {
	const connection = await pool.getConnection();
	try {
		await connection.beginTransaction();
		const current = await lockAnnouncementSetting(connection);
		const history = await readAnnouncementHistoryById(connection, id, true);
		if (!history) {
			await connection.rollback();
			return null;
		}
		await archiveUnlinkedCurrent(connection, current);
		const sortOrder = announcementEnabled(history.isPinned) ? announcementSortValue(history.sortOrder) : await frontAnnouncementSortOrder(connection, id);
		await connection.execute("UPDATE announcement_history SET is_visible = TRUE, sort_order = ? WHERE id = ?", [sortOrder, id]);
		await writeAnnouncementSetting(connection, String(history.content), id);
		const response = await readAnnouncementResponse(connection);
		await connection.commit();
		return response;
	} catch (error) {
		await connection.rollback();
		throw error;
	} finally {
		connection.release();
	}
}
