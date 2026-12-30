import { fallbackPosts, fallbackPostsFor, fallbackSite } from "./data";
import { getBrowserFingerprint, getCachedFingerprint, getOrCreateDeviceId } from "./fingerprint";
import { absoluteMediaUrl } from "./media";
import type { AuthorHeatmap, AuthorProfile, AuthorProfilePayload, ChangelogEntry, ClipboardContentType, CommentRecord, CommentSettings, CompilerRunRequest, CompilerRunResult, EmojiSticker, FeatureSettings, FeedbackSettings, GameLeaderboard, GameScoreResult, GamesHome, ManagedPage, ManagedPageKey, Paginated, Post, PostSummary, PublicUser, SiteData, StorageMigrationRecord, UserClipboard, UserSpaceStats, UserStorageItem } from "./types";
import type { GithubAccelConfig, GithubAccelRates, GithubAccelRoute, GithubCloneInfo, GithubDownloadTicket, GithubRelease, GithubReleaseAsset, GithubResolved } from "./githubAccel";
import type { LlmFingerprintAnalysis, LlmFingerprintDetectInput, LlmFingerprintDetectResult, LlmFingerprintStatus, ManualOutput } from "./llmFingerprint";

export type PublicResourcePayload = {
	locked?: boolean;
	type?: string;
	error?: string;
	hasAccessPassword?: boolean;
	passwordHint?: string;
	accessGrant?: string;
	id?: number;
	title?: string;
	name?: string;
	content?: string;
	contentType?: ClipboardContentType;
	language?: string;
	mimeType?: string;
	byteSize?: number;
	viewCount?: number;
	limitViews?: boolean;
	maxViews?: number | null;
	remainingViews?: number | null;
	expired?: boolean;
	updatedAt?: string;
	inCooldown?: boolean;
	remainingAttempts?: number;
	cooldownSeconds?: number;
	lockedUntil?: number;
};

const REQUEST_TIMEOUT_MS = 15_000;
const UPLOAD_TIMEOUT_MS = 120_000;
const REQUEST_RETRY_DELAY_MS = 10_000;
const API_ORIGIN = (import.meta.env.VITE_API_ORIGIN ?? "").trim().replace(/\/+$/u, "");
const requestCache = new Map<string, Promise<unknown>>();
const retryAfter = new Map<string, number>();

const USER_TOKEN_KEY = "site-user-token";
const GAME_GUEST_KEY = "site-game-guest";

export function ensureGameGuestToken() {
	try {
		const existing = localStorage.getItem(GAME_GUEST_KEY)?.trim().toLowerCase() ?? "";
		if (/^[a-f0-9]{32,64}$/u.test(existing)) return existing;
		const bytes = new Uint8Array(16);
		const cryptoApi = globalThis.crypto;
		if (cryptoApi?.getRandomValues) cryptoApi.getRandomValues(bytes);
		else for (let index = 0; index < bytes.length; index += 1) bytes[index] = Math.floor(Math.random() * 256);
		const token = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
		localStorage.setItem(GAME_GUEST_KEY, token);
		return token;
	} catch {
		return "";
	}
}

function gameGuestHeader(): Record<string, string> {
	try {
		const token = localStorage.getItem(GAME_GUEST_KEY)?.trim().toLowerCase() ?? "";
		if (!/^[a-f0-9]{32,64}$/u.test(token)) return {};
		return { "x-game-guest": token };
	} catch {
		return {};
	}
}

function userToken() {
	try { return localStorage.getItem(USER_TOKEN_KEY) ?? ""; } catch { return ""; }
}

function authHeaders(headers?: HeadersInit) {
	const result = new Headers(headers);
	const token = userToken();
	if (token && !result.has("authorization")) result.set("authorization", `Bearer ${token}`);
	const deviceId = getOrCreateDeviceId();
	if (deviceId && !result.has("x-device-id")) result.set("x-device-id", deviceId);
	const fp = getCachedFingerprint();
	if (fp && !result.has("x-client-fingerprint")) result.set("x-client-fingerprint", fp);
	return result;
}

function isAbortError(error: unknown) {
	return typeof error === "object" && error !== null && "name" in error && (error as { name?: unknown }).name === "AbortError";
}

async function request<T>(path: string, init: RequestInit = {}, timeoutMs = REQUEST_TIMEOUT_MS, origin = API_ORIGIN): Promise<T> {
	const isUpload = typeof FormData !== "undefined" && init.body instanceof FormData;
	const waitMs = timeoutMs === REQUEST_TIMEOUT_MS && isUpload ? UPLOAD_TIMEOUT_MS : timeoutMs;
	const controller = new AbortController();
	const timeout = window.setTimeout(() => controller.abort(), waitMs);
	try {
		const headers = authHeaders(init.headers);
		let body = init.body;
		if (body && typeof body === "object" && !(body instanceof FormData) && !(body instanceof Blob) && !(body instanceof URLSearchParams) && !(body instanceof ArrayBuffer)) {
			if (!headers.has("content-type")) headers.set("content-type", "application/json");
			if (headers.get("content-type")?.includes("application/json")) body = JSON.stringify(body);
		}
		const response = await fetch(`${origin}${path}`, { ...init, headers, body, signal: controller.signal });
		const text = await response.text();
		let payload: unknown = null;
		if (text) { try { payload = JSON.parse(text); } catch { payload = text; } }
		if (!response.ok) {
			const message = payload && typeof payload === "object" && ("error" in payload || "message" in payload)
				? String((payload as { error?: unknown; message?: unknown }).error ?? (payload as { message?: unknown }).message ?? "")
				: "";
			const err = new Error(message || `${response.status} ${response.statusText}`);
			Object.assign(err, { status: response.status, payload });
			throw err;
		}
		return payload as T;
	} catch (error) {
		if (isAbortError(error)) throw new Error(isUpload ? "上传超时，请稍后重试" : "请求超时，请稍后重试");
		throw error;
	} finally {
		window.clearTimeout(timeout);
	}
}

function jsonRequest<T>(path: string, method: string, body: unknown) {
	return request<T>(path, { method, body: body as BodyInit });
}

// 登录态变化时广播一次，让已经加载过鉴权图片的组件重新拉取
export const AUTH_CHANGED_EVENT = "site-auth-changed";

function notifyAuthChanged() {
	if (typeof window !== "undefined") window.dispatchEvent(new Event(AUTH_CHANGED_EVENT));
}

function putUserToken(token: unknown) {
	if (typeof token !== "string" || !token.trim()) return;
	try { localStorage.setItem(USER_TOKEN_KEY, token.trim()); } catch { /* storage can be unavailable in private contexts */ }
	notifyAuthChanged();
}

function clearUserToken() {
	try { localStorage.removeItem(USER_TOKEN_KEY); } catch { /* ignore */ }
	notifyAuthChanged();
}

function cachedRequest<T>(cacheKey: string, path: string): Promise<T> {
	const cached = requestCache.get(cacheKey) as Promise<T> | undefined;
	if (cached) return cached;
	const nextRetryAt = retryAfter.get(cacheKey);
	if (nextRetryAt && nextRetryAt > Date.now()) return Promise.reject(new Error("Request retry is delayed"));
	retryAfter.delete(cacheKey);

	const pending = request<T>(path);
	requestCache.set(cacheKey, pending);
	void pending.catch(() => {
		if (requestCache.get(cacheKey) === pending) requestCache.delete(cacheKey);
		retryAfter.set(cacheKey, Date.now() + REQUEST_RETRY_DELAY_MS);
	});
	return pending;
}

async function requestFirst<T>(paths: string[], init: RequestInit = {}): Promise<T> {
	// 只有读取型请求才无条件换下一条路径；写请求必须先确认「这条路由不存在」，
	// 否则首个路径超时（服务端可能已经执行完）再打第二条路径会造成重复提交。
	const idempotent = !init.method || init.method === "GET" || init.method === "HEAD";
	let lastError: unknown = null;
	for (const path of paths) {
		try {
			return await request<T>(path, init);
		} catch (error) {
			lastError = error;
			const status = (error as { status?: unknown } | null)?.status;
			if (!idempotent && status !== 404 && status !== 405) throw error;
		}
	}
	throw lastError instanceof Error ? lastError : new Error("公开内容接口暂不可用");
}

function unwrapPayload(value: unknown): unknown {
	if (!value || typeof value !== "object" || Array.isArray(value)) return value;
	const record = value as Record<string, unknown>;
	return record.data ?? record.item ?? record.result ?? value;
}

/** 解码 URL 末段文件名。非法转义（例如名字里带裸 %）不能抛 URIError 打断整个解析流程。 */
function safeDecodeSegment(segment: string | undefined): string {
	const value = (segment ?? "").trim();
	if (!value) return "";
	try { return decodeURIComponent(value); } catch { return value; }
}

/** 取出对象形态的载荷；服务端返回空体/错误体时给出空对象，避免调用方解引用 null 直接崩。 */
function unwrapRecord<T>(value: unknown): T {
	const unwrapped = unwrapPayload(value);
	return (unwrapped && typeof unwrapped === "object" && !Array.isArray(unwrapped) ? unwrapped : {}) as T;
}

function mapClipboard(item: Record<string, unknown>): UserClipboard {
	const contentType = String(item.contentType ?? item.content_type ?? "text").toLowerCase();
	return {
		id: item.id as number | string,
		title: String(item.title ?? ""),
		content: String(item.content ?? ""),
		contentType: contentType === "markdown" || contentType === "code" ? contentType : "text",
		language: String(item.language ?? ""),
		sizeBytes: Number(item.sizeBytes ?? item.byteSize ?? 0),
		isPublic: Boolean(item.isPublic ?? item.is_public),
		publicToken: typeof item.publicToken === "string" ? item.publicToken : typeof item.public_token === "string" ? item.public_token : null,
		publicUrl: typeof item.publicUrl === "string" ? item.publicUrl : null,
		hasAccessPassword: Boolean(item.hasAccessPassword ?? item.has_access_password),
		accessPasswordHint: typeof item.accessPasswordHint === "string" ? item.accessPasswordHint : typeof item.access_password_hint === "string" ? item.access_password_hint : "",
		accessCount: Number(item.accessCount ?? item.viewCount ?? 0),
		limitViews: Boolean(item.limitViews ?? item.limit_views),
		maxViews: item.maxViews !== undefined && item.maxViews !== null ? Number(item.maxViews) : item.max_views !== undefined && item.max_views !== null ? Number(item.max_views) : null,
		createdAt: typeof item.createdAt === "string" ? item.createdAt : typeof item.created_at === "string" ? item.created_at : undefined,
		updatedAt: typeof item.updatedAt === "string" ? item.updatedAt : typeof item.updated_at === "string" ? item.updated_at : undefined,
	};
}

function normalizeManagedPage(value: unknown, page: ManagedPageKey): ManagedPage | null {
	const candidate = unwrapPayload(value);
	if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) return null;
	const record = candidate as Record<string, unknown>;
	const title = String(record.title ?? "").trim();
	const content = String(record.content ?? record.body ?? "");
	if (!title && !content && !Array.isArray(record.friendLinks)) return null;
	const rawFriendLinks = Array.isArray(record.friendLinks)
		? record.friendLinks
		: typeof record.friendLinks === "string"
			? (() => { try { const parsed = JSON.parse(record.friendLinks as string); return Array.isArray(parsed) ? parsed : []; } catch { return []; } })()
			: [];
	const friendLinks = rawFriendLinks.flatMap((item) => {
		if (!item || typeof item !== "object") return [];
		const link = item as Record<string, unknown>;
		const name = String(link.name ?? link.label ?? "").trim();
		const url = String(link.url ?? link.href ?? "").trim();
		if (!name || !url) return [];
		return [{
			name,
			url,
			logo: String(link.logo ?? link.logoUrl ?? link.image ?? link.icon ?? "").trim() || null,
			description: String(link.description ?? link.text ?? link.summary ?? "").trim() || null,
		}];
	});
	return {
		page,
		title,
		content,
		friendLinksIntro: String(record.friendLinksIntro ?? record.friend_links_intro ?? ""),
		friendLinks,
		updatedAt: String(record.updatedAt ?? record.updated_at ?? ""),
		relativePath: String(record.relativePath ?? record.relative_path ?? ""),
	};
}

function normalizeChangelogEntries(value: unknown): ChangelogEntry[] {
	const candidate = unwrapPayload(value);
	const list = Array.isArray(candidate)
		? candidate
		: candidate && typeof candidate === "object" && Array.isArray((candidate as Record<string, unknown>).items)
			? (candidate as Record<string, unknown>).items as unknown[]
			: [];
	return list.flatMap((item) => {
		if (!item || typeof item !== "object") return [];
		const record = item as Record<string, unknown>;
		const title = String(record.title ?? "").trim();
		const content = String(record.content ?? record.body ?? "");
		if (!title && !content) return [];
		return [{
			fileName: String(record.fileName ?? record.filename ?? "").trim() || undefined,
			slug: String(record.slug ?? "").trim() || undefined,
			title: title || "更新日志",
			version: String(record.version ?? "").trim() || undefined,
			date: String(record.date ?? record.publishedAt ?? record.published_at ?? record.updatedAt ?? "").trim() || undefined,
			published: record.published === undefined ? true : Boolean(record.published),
			content,
			updatedAt: String(record.updatedAt ?? record.updated_at ?? "").trim() || undefined,
		} satisfies ChangelogEntry];
	});
}

function normalizeAuthorProfile(value: unknown): AuthorProfilePayload | null {
	const candidate = unwrapPayload(value);
	if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) return null;
	const envelope = candidate as Record<string, unknown>;
	const authorRecord = envelope.author && typeof envelope.author === "object" && !Array.isArray(envelope.author)
		? envelope.author as Record<string, unknown>
		: envelope;
	const profileRecord = authorRecord.profile && typeof authorRecord.profile === "object" && !Array.isArray(authorRecord.profile)
		? authorRecord.profile as Record<string, unknown>
		: authorRecord;
	const skills = (value: unknown): AuthorProfile["skills"] => Array.isArray(value) ? value.flatMap((item) => {
		if (!item || typeof item !== "object") return [];
		const entry = item as Record<string, unknown>;
		const name = String(entry.name ?? entry.title ?? entry.label ?? "").trim();
		if (!name) return [];
		const rawLevel = Number(entry.level ?? entry.progress ?? entry.value ?? 0);
		const level = Number.isFinite(rawLevel) ? Math.max(0, Math.min(100, Math.round(rawLevel))) : 0;
		const description = String(entry.description ?? entry.summary ?? entry.detail ?? "").trim() || null;
		const icon = String(entry.icon ?? "").trim() || null;
		return [{ name, level, description, icon }];
	}) : [];
	const learning = (value: unknown): AuthorProfile["learning"] => Array.isArray(value) ? value.flatMap((item) => {
		if (!item || typeof item !== "object") return [];
		const entry = item as Record<string, unknown>;
		const name = String(entry.name ?? entry.title ?? entry.label ?? "").trim();
		if (!name) return [];
		const rawProgress = Number(entry.progress ?? entry.level ?? entry.value ?? 0);
		const progress = Number.isFinite(rawProgress) ? Math.max(0, Math.min(100, Math.round(rawProgress))) : 0;
		const description = String(entry.description ?? entry.summary ?? entry.detail ?? "").trim() || null;
		const status = String(entry.status ?? "").trim() || null;
		return [{ name, progress, description, status }];
	}) : [];
	const links = Array.isArray(authorRecord.links) ? authorRecord.links.flatMap((item) => {
		if (!item || typeof item !== "object") return [];
		const entry = item as Record<string, unknown>;
		const label = String(entry.label ?? entry.name ?? "").trim();
		const url = String(entry.url ?? entry.href ?? "").trim();
		if (!label || !url) return [];
		return [{ label, url, icon: String(entry.icon ?? "").trim() || null }];
	}) : [];
	const name = String(authorRecord.name ?? authorRecord.displayName ?? authorRecord.nickname ?? "").trim();
	const bio = String(authorRecord.bio ?? authorRecord.summary ?? "").trim();
	const avatar = String(authorRecord.avatar ?? authorRecord.avatarUrl ?? "").trim();
	if (!name && !bio && !avatar && !Array.isArray(profileRecord.skills) && !Array.isArray(profileRecord.learningProgress)) return null;
	const author: AuthorProfile = {
		name, bio, avatar,
		email: String(authorRecord.email ?? "").trim() || null,
		githubUrl: String(authorRecord.githubUrl ?? authorRecord.github_url ?? "").trim() || null,
		qqUrl: String(authorRecord.qqUrl ?? authorRecord.qq_url ?? "").trim() || null,
		rssUrl: String(authorRecord.rssUrl ?? authorRecord.rss_url ?? "").trim() || null,
		links,
		headline: String(profileRecord.headline ?? profileRecord.title ?? profileRecord.role ?? "").trim() || null,
		location: String(profileRecord.location ?? "").trim() || null,
		website: String(profileRecord.website ?? profileRecord.url ?? "").trim() || null,
		introduction: String(profileRecord.introduction ?? profileRecord.content ?? profileRecord.description ?? "").trim() || null,
		skills: skills(profileRecord.skills ?? profileRecord.expertise),
		learning: learning(profileRecord.learning ?? profileRecord.learningProgress ?? profileRecord.learning_progress),
	};
	const rawHeatmap = envelope.heatmap && typeof envelope.heatmap === "object" && !Array.isArray(envelope.heatmap)
		? envelope.heatmap as Record<string, unknown>
		: {};
	const days = Array.isArray(rawHeatmap.days) ? rawHeatmap.days.flatMap((item) => {
		if (!item || typeof item !== "object") return [];
		const entry = item as Record<string, unknown>;
		const date = String(entry.date ?? "").trim();
		if (!/^\d{4}-\d{2}-\d{2}$/u.test(date)) return [];
		const count = Number(entry.count);
		return [{ date, count: Number.isFinite(count) ? Math.max(0, Math.round(count)) : 0 }];
	}) : [];
	const heatmap: AuthorHeatmap = {
		from: String(rawHeatmap.from ?? "").trim() || days[0]?.date || null,
		to: String(rawHeatmap.to ?? "").trim() || days.at(-1)?.date || null,
		totalPosts: Number.isFinite(Number(rawHeatmap.totalPosts))
			? Math.max(0, Math.round(Number(rawHeatmap.totalPosts)))
			: days.reduce((total, day) => total + day.count, 0),
		days,
	};
	return { author, heatmap };
}

export type StorageLocationState = {
	storageLocation: "server" | "cloudflare" | null;
	storageLocationSwitchedAt: string | null;
	storageLocationSelected: boolean;
	canSwitchLocation: boolean;
	nextSwitchAvailableAt: string | null;
	switchBlockReason: string | null;
	activeMigration: StorageMigrationRecord | null;
};

export type StorageLocationSelectionResult = {
	success: boolean;
	storageLocation: "server" | "cloudflare";
	limitBytes: number;
};

export type StorageLocationSwitchResult = {
	success: boolean;
	targetLocation: "server" | "cloudflare";
	result?: {
		totalFiles: number;
		migratedFiles: number;
		migratedBytes: number;
	};
};

export type StorageMigrationProgress = { migration: StorageMigrationRecord | null };

export const api = {
	async site(): Promise<SiteData> {
		return cachedRequest<SiteData>("site", "/api/site").catch(() => fallbackSite);
	},
	async authorProfile(): Promise<AuthorProfilePayload | null> {
		try {
			const payload = await requestFirst<unknown>(["/api/site/author-profile", "/api/author-profile", "/api/site/blogger"]);
			return normalizeAuthorProfile(payload);
		} catch {
			return null;
		}
	},
	async posts(params: { page?: number; pageSize?: number; category?: string; tag?: string; q?: string } = {}) {
		const search = new URLSearchParams();
		for (const [key, value] of Object.entries(params)) {
			if (value !== undefined && value !== "") search.set(key, String(value));
		}
		const cacheKey = search.toString();
		return cachedRequest<Paginated<PostSummary>>(`posts:${cacheKey}`, `/api/posts?${cacheKey}`).catch(() => fallbackPostsFor(params));
	},
	async post(slug: string, grant?: string): Promise<Post | null> {
		const sessionGrant = typeof sessionStorage !== "undefined" ? (sessionStorage.getItem("post_grant_" + slug) ?? "") : "";
		const effectiveGrant = grant || sessionGrant;
		const headers = effectiveGrant ? { "x-access-grant": effectiveGrant } : undefined;
		try {
			return await request<Post>(`/api/posts/${encodeURIComponent(slug)}`, headers ? { headers } : {});
		} catch (error: unknown) {
			const status = (error as { status?: number })?.status;
			const payload = (error as { payload?: { clientLimitReached?: boolean; error?: string } })?.payload;
			if (status === 403 || payload?.clientLimitReached) {
				throw error;
			}
			return fallbackPosts.find((item) => item.slug === slug) ?? null;
		}
	},
	async unlockPost(slug: string, password: string): Promise<Post> {
		const fp = await getBrowserFingerprint();
		const deviceId = getOrCreateDeviceId();
		const res = await request<Post>(`/api/posts/${encodeURIComponent(slug)}/unlock`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ password, fingerprint: fp, deviceId }),
		});
		if (res.accessGrant && typeof sessionStorage !== "undefined") {
			sessionStorage.setItem("post_grant_" + slug, res.accessGrant);
		}
		return res;
	},
	async page(page: ManagedPageKey): Promise<ManagedPage | null> {
		const key = encodeURIComponent(page);
		try {
			const payload = await requestFirst<unknown>([
				"/api/site/pages/" + key,
				"/api/pages/" + key,
				"/api/site/pages/content?page=" + key,
				"/api/pages/content?page=" + key,
			]);
			return normalizeManagedPage(payload, page);
		} catch {
			return null;
		}
	},
	async changelogs(limit = 100): Promise<ChangelogEntry[]> {
		const query = "?limit=" + Math.max(1, Math.min(200, Math.floor(limit))) + "&publishedOnly=true";
		try {
			const payload = await requestFirst<unknown>(["/api/site/changelog" + query, "/api/changelog" + query]);
			return normalizeChangelogEntries(payload);
		} catch {
			return [];
		}
	},
	async feedbackSettings(): Promise<FeedbackSettings> {
		try {
			const payload = unwrapPayload(await requestFirst<unknown>(["/api/site/feedback/settings", "/api/feedback/settings"]));
			const record = payload && typeof payload === "object" ? payload as Record<string, unknown> : {};
			return {
				enabled: record.enabled === undefined ? record.feedbackEnabled !== false : record.enabled === true,
				maxFiles: Number(record.maxFiles ?? 2) || 2,
				maxFileSizeMb: Number(record.maxFileSizeMb ?? 20) || 20,
			};
		} catch {
			return { enabled: true, maxFiles: 2, maxFileSizeMb: 20 };
		}
	},
	async submitFeedback(input: { category: string; subject: string; content: string; contact?: string; pageUrl?: string }) {
		return requestFirst<{ id?: string | number; ok?: boolean }>(["/api/site/feedback", "/api/feedback"], { method: "POST", body: JSON.stringify(input), headers: { "content-type": "application/json" } });
	},
	async authMe(): Promise<PublicUser | null> {
		if (!userToken()) return null;
		try {
			const payload = await request<{ user?: PublicUser | null }>("/api/auth/me");
			return payload.user ?? null;
		} catch (error) {
			// 只有服务端明确否认这个 token 才清；5xx/超时/断网不代表登录态失效，
			// 无条件清会让弱网用户被静默登出。
			const status = (error as { status?: unknown } | null)?.status;
			if (status === 401 || status === 403) clearUserToken();
			return null;
		}
	},
	async authLogin(input: { username: string; password: string }): Promise<PublicUser> {
		const payload = await jsonRequest<{ token?: string; user?: PublicUser }>("/api/auth/login", "POST", input);
		if (!payload.user) throw new Error("登录响应缺少用户信息");
		putUserToken(payload.token);
		return payload.user;
	},
	async authRegister(input: { username: string; nickname: string; password: string; email?: string; emailCode?: string; avatar?: string; captchaId?: string; captchaCode?: string }): Promise<PublicUser> {
		const payload = await jsonRequest<{ token?: string; user?: PublicUser }>("/api/auth/register", "POST", input);
		if (!payload.user) throw new Error("注册响应缺少用户信息");
		putUserToken(payload.token);
		return payload.user;
	},
	async authCaptcha() {
		return request<{ id: string; image: string; expiresInSeconds: number }>("/api/auth/captcha");
	},
	async authEmailCode(email: string, captcha: { captchaId: string; captchaCode: string }) {
		return jsonRequest<{ ok?: boolean; sent?: boolean; error?: string; debugCode?: string; expiresInSeconds?: number }>("/api/auth/email-code", "POST", { email, ...captcha });
	},
	async authPasswordResetCode(account: string, captcha: { captchaId: string; captchaCode: string }) {
		return jsonRequest<{ ok?: boolean; sent?: boolean; error?: string; debugCode?: string; message?: string; expiresInSeconds?: number }>("/api/auth/password-reset/code", "POST", { account, ...captcha });
	},
	async authPasswordReset(input: { account: string; emailCode: string; password: string }): Promise<PublicUser> {
		const payload = await jsonRequest<{ token?: string; user?: PublicUser }>("/api/auth/password-reset", "POST", input);
		if (!payload.user) throw new Error("密码已重置，请使用新密码登录");
		putUserToken(payload.token);
		return payload.user;
	},
	async authLogout() {
		try { await request<void>("/api/auth/logout", { method: "POST" }); } finally { clearUserToken(); }
	},
	async authOidcComplete(input: { action: "login" | "create" } | { action: "bind"; account: string; password: string }) {
		const result = await request<{ returnTo: string; token: string } | { returnTo: string; canCreate: boolean }>(
			"/api/auth/oidc/complete", {
				method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify(input),
			}, REQUEST_TIMEOUT_MS, "",
		);
		if ("token" in result) putUserToken(result.token);
		return result;
	},
	async commentSettings(): Promise<CommentSettings> {
		const fallback: CommentSettings = { commentsEnabled: true, commentRegistrationEnabled: true, commentModerationEnabled: false, allowAnonymous: false, emailRegistrationEnabled: false, avatarPresets: [] };
		try {
			const result = await request<Partial<CommentSettings>>("/api/comment-settings");
			return { ...fallback, ...result, avatarPresets: Array.isArray(result.avatarPresets) ? result.avatarPresets : [] };
		} catch { return fallback; }
	},
	async features(): Promise<FeatureSettings> {
		const fallback: FeatureSettings = { commentsEnabled: true, registrationEnabled: true, loginEnabled: true, imageHostingEnabled: true, clipboardEnabled: true, userCenterEnabled: true, publicResourcesEnabled: true, compilerEnabled: true, gamesEnabled: true, webdavEnabled: true, githubAccelEnabled: true };
		try {
			const result = await request<Partial<FeatureSettings>>("/api/features");
			return { ...fallback, ...result };
		} catch { return fallback; }
	},
	async compilerRun(input: CompilerRunRequest): Promise<CompilerRunResult> {
		return request<CompilerRunResult>("/api/compiler/run", { method: "POST", body: JSON.stringify(input), headers: { "content-type": "application/json" } }, 35_000);
	},
	async compilerFormat(input: { language: string; code: string }): Promise<{ language: string; code: string }> {
		return request<{ language: string; code: string }>("/api/compiler/format", { method: "POST", body: JSON.stringify(input), headers: { "content-type": "application/json" } });
	},
	async comments(postId: number): Promise<CommentRecord[]> {
		try {
			const result = await request<CommentRecord[] | { items?: CommentRecord[]; comments?: CommentRecord[] }>(`/api/posts/${postId}/comments`);
			return Array.isArray(result) ? result : result.items ?? result.comments ?? [];
		} catch { return []; }
	},
	async createComment(input: { postId: number; body: string; parentId?: number | string | null; authorName?: string; avatar?: string; images?: string[] }) {
		return jsonRequest<{ id: number | string; status?: string }>("/api/comments", "POST", input);
	},
	async uploadAvatar(file: File) { return uploadFile("/api/uploads/avatar", file); },
	async uploadCommentImage(file: File) { return uploadFile("/api/uploads/comment-image", file); },
	async emojis(): Promise<EmojiSticker[]> {
		try {
			const result = await request<EmojiSticker[] | { items?: EmojiSticker[] }>("/api/emojis");
			return Array.isArray(result) ? result : result.items ?? [];
		} catch { return []; }
	},
	async userStickers(): Promise<EmojiSticker[]> {
		try {
			const result = await request<EmojiSticker[] | { items?: EmojiSticker[] }>("/api/auth/me/stickers");
			return Array.isArray(result) ? result : result.items ?? [];
		} catch { return []; }
	},
	async uploadSticker(file: File, name?: string) {
		const form = new FormData();
		form.append("file", file);
		if (name?.trim()) form.append("name", name.trim());
		return request<EmojiSticker>("/api/user/stickers", { method: "POST", body: form });
	},
	async userSpace(): Promise<UserSpaceStats> {
		const payload = await request<unknown>("/api/user/space");
		// 服务端异常时 payload 可能是 null/字符串/数组，直接解引用会抛 TypeError 把用户中心整页打挂，
		// 这里先收敛成普通对象再取值。
		const unwrapped = unwrapPayload(payload);
		const value = (unwrapped && typeof unwrapped === "object" && !Array.isArray(unwrapped) ? unwrapped : {}) as Record<string, unknown>;
		return {
			limitBytes: Number(value.limitBytes ?? value.limit ?? 30 * 1024 * 1024),
			usedBytes: Number(value.usedBytes ?? value.used ?? 0),
			remainingBytes: Number(value.remainingBytes ?? value.remaining ?? 0),
			categories: (value.categories && typeof value.categories === "object") ? value.categories as Record<string, number> : {},
			storageLocation: value.storageLocation === "cloudflare" ? "cloudflare" : value.storageLocation === "server" ? "server" : null,
			storageLocationSwitchedAt: (value.storageLocationSwitchedAt as string | null | undefined) ?? null,
			storageLocationSelected: Boolean(value.storageLocationSelected),
			canSwitchLocation: Boolean(value.canSwitchLocation),
			nextSwitchAvailableAt: (value.nextSwitchAvailableAt as string | null | undefined) ?? null,
			switchBlockReason: (value.switchBlockReason as string | null | undefined) ?? null,
			activeMigration: (value.activeMigration as StorageMigrationRecord | null | undefined) ?? null,
		};
	},
	async getStorageLocation(): Promise<StorageLocationState> {
		const payload = await request<unknown>("/api/user/storage-location");
		return unwrapRecord<StorageLocationState>(payload);
	},
	async setInitialStorageLocation(location: "server" | "cloudflare"): Promise<StorageLocationSelectionResult> {
		const payload = await request<unknown>("/api/user/storage-location/initial", {
			method: "POST",
			body: JSON.stringify({ location }),
			headers: { "content-type": "application/json" },
		});
		return unwrapRecord<StorageLocationSelectionResult>(payload);
	},
	async switchStorageLocation(targetLocation: "server" | "cloudflare", confirmLinkInvalidation: boolean): Promise<StorageLocationSwitchResult> {
		const payload = await request<unknown>("/api/user/storage-location/switch", {
			method: "POST",
			body: JSON.stringify({ targetLocation, confirmLinkInvalidation }),
			headers: { "content-type": "application/json" },
		});
		return unwrapRecord<StorageLocationSwitchResult>(payload);
	},
	async getStorageMigrationProgress(): Promise<StorageMigrationProgress> {
		const payload = await request<unknown>("/api/user/storage-location/migration-progress");
		return unwrapRecord<StorageMigrationProgress>(payload);
	},
	async userStorage(): Promise<UserStorageItem[]> {
		const payload = await request<unknown>("/api/user/storage"); const value = unwrapPayload(payload);
		const list = Array.isArray(value) ? value : (value && typeof value === "object" && Array.isArray((value as Record<string, unknown>).items) ? (value as Record<string, unknown>).items : []);
		return (list as Record<string, unknown>[]).map((item) => ({ ...item, storageKey: typeof item.storageKey === "string" ? item.storageKey : undefined, url: String(item.url ?? item.publicUrl ?? "") || null, sizeBytes: Number(item.sizeBytes ?? item.byteSize ?? 0), accessCount: Number(item.accessCount ?? item.viewCount ?? 0), hasAccessPassword: Boolean(item.hasAccessPassword ?? item.has_access_password), accessPasswordHint: typeof item.accessPasswordHint === "string" ? item.accessPasswordHint : typeof item.access_password_hint === "string" ? item.access_password_hint : "", limitViews: Boolean(item.limitViews ?? item.limit_views), maxViews: item.maxViews !== undefined && item.maxViews !== null ? Number(item.maxViews) : item.max_views !== undefined && item.max_views !== null ? Number(item.max_views) : null })) as UserStorageItem[];
	},
	async uploadUserStorage(file: File, name?: string, isPublic = true, accessPassword?: string, accessPasswordHint?: string, limitViews?: boolean, maxViews?: number): Promise<UserStorageItem> {
		const form = new FormData(); form.append("file", file); if (name?.trim()) form.append("name", name.trim()); form.append("isPublic", String(isPublic)); if (accessPassword) form.append("accessPassword", accessPassword); if (accessPasswordHint) form.append("accessPasswordHint", accessPasswordHint); if (limitViews !== undefined) form.append("limitViews", String(limitViews)); if (maxViews !== undefined && maxViews !== null) form.append("maxViews", String(maxViews));
		return request<UserStorageItem>("/api/user/storage", { method: "POST", body: form });
	},
	async updateUserStorage(id: number | string, input: { isPublic?: boolean; name?: string; accessPassword?: string; accessPasswordHint?: string | null; clearAccessPassword?: boolean; limitViews?: boolean; maxViews?: number | null; regenerateShareToken?: boolean }) { return request<UserStorageItem>(`/api/user/storage/${encodeURIComponent(String(id))}`, { method: "PATCH", body: JSON.stringify(input), headers: { "content-type": "application/json" } }); },
	async deleteUserStorage(id: number | string) { return request<void>(`/api/user/storage/${encodeURIComponent(String(id))}`, { method: "DELETE" }); },
	async userStorageFile(id: number | string) { return request<{ url?: string }>(`/api/user/storage/${encodeURIComponent(String(id))}/file`); },
	async userClipboards(): Promise<UserClipboard[]> {
		const payload = await request<unknown>("/api/user/clipboards"); const value = unwrapPayload(payload);
		const list = Array.isArray(value) ? value : (value && typeof value === "object" && Array.isArray((value as Record<string, unknown>).items) ? (value as Record<string, unknown>).items : []);
		return (list as Record<string, unknown>[]).map(mapClipboard);
	},
	async createClipboard(input: { title: string; content: string; contentType?: ClipboardContentType; language?: string; isPublic?: boolean; accessPassword?: string; accessPasswordHint?: string; limitViews?: boolean; maxViews?: number | null }) { return request<UserClipboard>("/api/user/clipboards", { method: "POST", body: JSON.stringify({ isPublic: true, ...input }), headers: { "content-type": "application/json" } }); },
	async updateClipboard(id: number | string, input: Partial<{ title: string; content: string; contentType: ClipboardContentType; language: string; isPublic: boolean; accessPassword: string; accessPasswordHint: string | null; clearAccessPassword: boolean; limitViews: boolean; maxViews: number | null; regenerateShareToken: boolean }>) { return request<UserClipboard>(`/api/user/clipboards/${encodeURIComponent(String(id))}`, { method: "PATCH", body: JSON.stringify(input), headers: { "content-type": "application/json" } }); },
	async deleteClipboard(id: number | string) { return request<void>(`/api/user/clipboards/${encodeURIComponent(String(id))}`, { method: "DELETE" }); },
	async publicClipboard(token: string) { return request<{ type?: string; id?: number; title?: string; content?: string; contentType?: ClipboardContentType; language?: string; byteSize?: number; viewCount?: number; updatedAt?: string }>(`/api/public/resources/${encodeURIComponent(token)}`); },
	async inspectPublicResource(token: string) {
		// 这条路径要读图片二进制，不能复用 request()（它会把响应当文本吃成 payload）；
		// 但同样需要超时，否则服务端卡住时调用方的 loading 永远不结束。
		const controller = new AbortController();
		const timeout = window.setTimeout(() => controller.abort(), UPLOAD_TIMEOUT_MS);
		let response: Response;
		try {
			response = await fetch(`${API_ORIGIN}/api/public/resources/${encodeURIComponent(token)}`, { headers: authHeaders(), signal: controller.signal });
		} catch (error) {
			if (isAbortError(error)) throw new Error("请求超时，请稍后重试");
			throw error;
		} finally {
			window.clearTimeout(timeout);
		}
		const contentType = response.headers.get("content-type") ?? "";
		if (contentType.startsWith("image/")) {
			if (!response.ok) {
				// 非 2xx 时不要把 body 当图片吞掉：交给调用方按 status 走错误分支。
				return { status: response.status, contentType, payload: null as PublicResourcePayload | null, blob: null as Blob | null };
			}
			const blob = await response.blob();
			return { status: response.status, contentType, payload: { locked: false, type: "image" } as PublicResourcePayload, blob };
		}
		const text = await response.text();
		let payload: PublicResourcePayload | null = null;
		if (text) { try { payload = JSON.parse(text) as PublicResourcePayload; } catch { payload = null; } }
		return { status: response.status, contentType, payload, blob: null as Blob | null };
	},
	async unlockPublicResource(token: string, password: string) {
		const fp = await getBrowserFingerprint();
		const deviceId = getOrCreateDeviceId();
		return request<PublicResourcePayload>(`/api/public/resources/${encodeURIComponent(token)}/unlock`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ password, fingerprint: fp, deviceId }),
		});
	},
	async publicResourceFile(token: string, accessGrant: string) {
		const response = await fetch(`${API_ORIGIN}/api/public/resources/${encodeURIComponent(token)}`, { headers: authHeaders({ "x-access-grant": accessGrant }) });
		if (!response.ok || !(response.headers.get("content-type") ?? "").startsWith("image/")) throw new Error("无法打开图片");
		return response.blob();
	},
	clipboardShareUrl(token: string) {
		const path = `/share/${encodeURIComponent(token)}`;
		if (typeof window !== "undefined" && window.location?.origin) return `${window.location.origin}${path}`;
		return path;
	},
	async userProfile(): Promise<PublicUser> { return request<PublicUser>("/api/user/profile"); },
	async updateUserProfile(input: Record<string, unknown>) { return request<PublicUser>("/api/user/profile", { method: "PATCH", body: JSON.stringify(input), headers: { "content-type": "application/json" } }); },
	async userProfileEmailCode(email: string, captcha: { captchaId: string; captchaCode: string }) { return jsonRequest<{ sent?: boolean; error?: string; debugCode?: string }>("/api/user/profile/email-code", "POST", { email, ...captcha }); },
	publicResourceUrl(token: string) { return absoluteMediaUrl(`/api/public/resources/${encodeURIComponent(token)}`); },
	async archive() {
		return cachedRequest<Array<{ year: number; id: number; slug: string; title: string; publishedAt: string; category: string | null }>>("archive", "/api/archive").catch(() => fallbackPosts.map((post) => ({
				year: Number((post.publishedAt ?? "2026").slice(0, 4)),
				id: post.id,
				slug: post.slug,
				title: post.title,
				publishedAt: post.publishedAt ?? "",
				category: post.category?.name ?? null,
			})));
	},
	async gamesHome() {
		return request<GamesHome>("/api/games", { headers: gameGuestHeader() });
	},
	async gameLeaderboard(game: string, difficulty?: string) {
		const query = difficulty ? `?difficulty=${encodeURIComponent(difficulty)}` : "";
		return request<GameLeaderboard>(`/api/games/${encodeURIComponent(game)}/leaderboard${query}`, { headers: gameGuestHeader() });
	},
	async recordGameScore(game: string, input: { score: number; durationMs: number; difficulty?: "beginner" | "intermediate" | "expert" | "easy" | "normal" | "hard" }) {
		return request<GameScoreResult>(`/api/games/${encodeURIComponent(game)}/scores`, {
			method: "POST",
			headers: { ...gameGuestHeader(), "content-type": "application/json" },
			body: JSON.stringify(input),
			keepalive: true,
		});
	},
	async fetchWallpaper(): Promise<{ blob: Blob; filename: string }> {
		const controller = new AbortController();
		const timeout = window.setTimeout(() => controller.abort(), 15_000);
		try {
			const response = await fetch(`${API_ORIGIN}/api/wallpaper?t=${Date.now()}`, { cache: "no-store", signal: controller.signal });
			if (!response.ok) throw new Error("壁纸加载失败");
			const blob = await response.blob();
			if (blob.size < 32) throw new Error("壁纸内容无效");
			const disposition = response.headers.get("content-disposition") || "";
			const utfName = /filename\*=UTF-8''([^;]+)/iu.exec(disposition);
			const plainName = /filename="?([^";]+)"?/iu.exec(disposition);
			const encoded = (utfName?.[1] || plainName?.[1] || "").trim();
			let filename = "wallpaper.jpg";
			if (encoded) {
				try { filename = decodeURIComponent(encoded.replace(/["']/gu, "")); } catch { filename = encoded.replace(/["']/gu, ""); }
			} else if (blob.type.includes("png")) filename = "wallpaper.png";
			else if (blob.type.includes("webp")) filename = "wallpaper.webp";
			else if (blob.type.includes("avif")) filename = "wallpaper.avif";
			else if (blob.type.includes("gif")) filename = "wallpaper.gif";
			return { blob, filename };
		} finally {
			window.clearTimeout(timeout);
		}
	},
};

async function uploadFile(path: string, file: File): Promise<string> {
	const form = new FormData();
	form.append("file", file);
	const payload = await request<{ url?: string; path?: string; src?: string }>(path, { method: "POST", body: form });
	const url = payload.url ?? payload.path ?? payload.src;
	if (!url) throw new Error("上传响应缺少图片地址");
	return url;
}

// [plantuml] 渲染接口：语法错误也走 200 + ok:false，所以这里不能用 request()（它对非 2xx 直接抛错）
export type PumlRenderEngine = "local" | "remote";

export type PumlRenderOk = {
	ok: true;
	svg: string;
	engine: PumlRenderEngine;
	ms: number;
	width: number | null;
	height: number | null;
	cached: boolean;
};

export type PumlRenderFail = {
	ok: false;
	engine?: PumlRenderEngine | null;
	error: { message: string; line?: number | null; raw?: string; hint?: string };
	ms?: number;
};

export type PumlRenderResult = PumlRenderOk | PumlRenderFail;

export type PumlEngineStatus = {
	available: boolean;
	engine: PumlRenderEngine | null;
	java: { found: boolean; path: string | null };
	jar: { found: boolean; path: string; size: number | null };
	running: boolean;
	version: string | null;
	remoteFallback: boolean;
};

const PUML_TIMEOUT_MS = 25_000;

export async function renderPuml(source: string, signal?: AbortSignal): Promise<PumlRenderResult> {
	const controller = new AbortController();
	const timer = window.setTimeout(() => controller.abort(), PUML_TIMEOUT_MS);
	const relayAbort = () => controller.abort();
	signal?.addEventListener("abort", relayAbort, { once: true });
	try {
		const response = await fetch(`${API_ORIGIN}/api/tools/puml/render`, {
			method: "POST",
			headers: authHeaders({ "content-type": "application/json" }),
			body: JSON.stringify({ source }),
			signal: controller.signal,
		});
		const text = await response.text();
		let payload: unknown = null;
		if (text) { try { payload = JSON.parse(text); } catch { payload = null; } }
		if (payload && typeof payload === "object" && "ok" in payload) return payload as PumlRenderResult;
		const fallbackMessage = (payload && typeof payload === "object" && "error" in payload)
			? String((payload as { error?: unknown }).error ?? "")
			: "";
		return { ok: false, error: { message: fallbackMessage || `渲染服务返回了异常响应（HTTP ${response.status}）` } };
	} catch (error) {
		if (isAbortError(error)) {
			return { ok: false, error: { message: signal?.aborted ? "渲染已取消" : "渲染超时，请稍后重试" } };
		}
		return { ok: false, error: { message: "无法连接渲染服务，请确认后端服务已启动" } };
	} finally {
		window.clearTimeout(timer);
		signal?.removeEventListener("abort", relayAbort);
	}
}

export async function getPumlStatus(): Promise<PumlEngineStatus | null> {
	try {
		const payload = await request<Partial<PumlEngineStatus> & { ok?: boolean }>("/api/tools/puml/status");
		if (!payload || typeof payload.available !== "boolean") return null;
		return {
			available: payload.available,
			engine: payload.engine ?? null,
			java: payload.java ?? { found: false, path: null },
			jar: payload.jar ?? { found: false, path: "", size: null },
			running: payload.running === true,
			version: payload.version ?? null,
			remoteFallback: payload.remoteFallback === true,
		};
	} catch {
		return null;
	}
}

// ---------------------------------------------------------------------------
// GitHub 加速下载（docs/github-accelerator.md 第 4 节）
// 主站只做解析、签票和 302，文件字节由加速节点直传浏览器，所以这里的请求都是
// 轻量的 JSON 调用；真正的大流量发生在 window.location.assign 之后。
// 主站与加速节点可能返回 camelCase 或 GitHub 原始 snake_case，统一在这里归一化，
// 页面就只需要面向 ./githubAccel 里的类型编程。
// ---------------------------------------------------------------------------

function recordOf(value: unknown): Record<string, unknown> | null {
	return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function pickText(record: Record<string, unknown>, keys: string[]): string {
	for (const key of keys) {
		const value = record[key];
		if (typeof value === "string" && value.trim()) return value.trim();
	}
	return "";
}

function pickNumber(record: Record<string, unknown>, keys: string[]): number {
	for (const key of keys) {
		const value = record[key];
		if (value === null || value === undefined || value === "") continue;
		const parsed = Number(value);
		if (Number.isFinite(parsed)) return parsed;
	}
	return 0;
}

/** 时间字段可能给 ISO 字符串，也可能给秒/毫秒时间戳；统一成 ISO 交给页面格式化。 */
function pickTime(record: Record<string, unknown>, keys: string[]): string {
	for (const key of keys) {
		const value = record[key];
		if (typeof value === "string" && value.trim()) {
			const parsed = Date.parse(value);
			if (!Number.isNaN(parsed)) return new Date(parsed).toISOString();
			continue;
		}
		if (typeof value === "number" && Number.isFinite(value)) {
			return new Date(value < 1e12 ? value * 1000 : value).toISOString();
		}
	}
	return "";
}

/**
 * 档位速率：主站把节点 /api/health 的 guestBytesPerSecond / memberBytesPerSecond 折成
 * rates 下发，旧版主站或节点未升级时整个字段缺省。任一档位不是有效数字就整块丢弃，
 * 交给页面用默认档位兜底；0 是"不限速"的合法值，不能当缺省处理。
 */
function normalizeGithubRates(record: Record<string, unknown> | null): GithubAccelRates | undefined {
	const rates = recordOf(record?.rates);
	if (!rates) return undefined;
	const guest = pickRate(rates, ["guest", "guestBytesPerSecond"]);
	const member = pickRate(rates, ["member", "memberBytesPerSecond"]);
	if (guest === undefined || member === undefined) return undefined;
	return { guest, member };
}

function pickRate(record: Record<string, unknown>, keys: string[]): number | undefined {
	for (const key of keys) {
		const value = record[key];
		if (value === null || value === undefined || value === "") continue;
		const parsed = Number(value);
		if (Number.isFinite(parsed) && parsed >= 0) return parsed;
	}
	return undefined;
}

function normalizeGithubRoutes(record: Record<string, unknown> | null): GithubAccelRoute[] {
	const routes: GithubAccelRoute[] = [];
	const seen = new Set<string>();
	const raw = Array.isArray(record?.acceleratorRoutes) ? record.acceleratorRoutes : Array.isArray(record?.routes) ? record.routes : [];
	for (const entry of raw) {
		const item = recordOf(entry);
		if (!item) continue;
		const baseUrl = pickText(item, ["baseUrl", "url"]);
		if (!baseUrl) continue;
		let host = "";
		try {
			host = new URL(baseUrl).host.toLowerCase();
		} catch {
			continue;
		}
		const id = pickText(item, ["id"]) || host;
		if (!id || seen.has(id)) continue;
		seen.add(id);
		routes.push({ id, baseUrl });
	}
	if (routes.length > 0) return routes;
	// 兼容旧后端：只下发 acceleratorBase 时仍可当作单线路使用。
	const base = record ? pickText(record, ["acceleratorBase", "baseUrl", "base"]) : "";
	if (!base) return [];
	let id = base;
	try {
		id = new URL(base).host.toLowerCase() || base;
	} catch {
		// 保留原字符串作为标识；真正发起请求时由后端/浏览器继续校验。
	}
	return [{ id, baseUrl: base }];
}

function normalizeGithubConfig(payload: unknown): GithubAccelConfig {
	const record = recordOf(unwrapPayload(payload));
	const routes = normalizeGithubRoutes(record);
	return {
		// 旧版主站不下发该字段时视为开启，与 webdavEnabled 的处理保持一致
		enabled: record?.enabled !== false,
		configured: record?.configured === true,
		online: record?.online === true,
		acceleratorBase: (record ? pickText(record, ["acceleratorBase", "baseUrl", "base"]) : "") || routes[0]?.baseUrl || "",
		routes,
		publicAllowed: record?.publicAllowed === true,
		ticketTtlMinutes: (record && pickNumber(record, ["ticketTtlMinutes", "ticketTtl"])) || 30,
		rates: normalizeGithubRates(record),
	};
}

function normalizeGithubResolved(payload: unknown): GithubResolved {
	const outer = recordOf(payload);
	const record = recordOf(outer?.resolved) ?? recordOf(unwrapPayload(payload));
	if (!record) return { kind: "invalid", error: "解析服务返回了无法识别的结果。" };
	const owner = pickText(record, ["owner"]);
	const repo = pickText(record, ["repo"]);
	const kind = pickText(record, ["kind"]);
	if (kind === "invalid") return { kind: "invalid", error: pickText(record, ["error", "message"]) || "无法识别这个地址。" };
	if (kind === "file") {
		const url = pickText(record, ["url", "downloadUrl"]);
		if (!owner || !repo || !url) return { kind: "invalid", error: "解析结果缺少仓库或文件地址。" };
		const origin = pickText(record, ["origin"]);
		const resolved: GithubResolved = {
			kind: "file",
			owner,
			repo,
			fileName: pickText(record, ["fileName", "filename", "name"]) || safeDecodeSegment(url.split("/").pop()) || "下载文件",
			url,
			origin: origin === "archive" || origin === "raw" ? origin : "release",
		};
		const tag = pickText(record, ["tag"]);
		const ref = pickText(record, ["ref"]);
		if (tag) resolved.tag = tag;
		if (ref) resolved.ref = ref;
		return resolved;
	}
	if (!owner || !repo) return { kind: "invalid", error: "解析结果缺少仓库信息。" };
	const repoUrl = pickText(record, ["repoUrl", "htmlUrl"]) || `https://github.com/${owner}/${repo}`;
	if (kind === "release") {
		const tag = pickText(record, ["tag"]);
		if (!tag) return { kind: "invalid", error: "解析结果缺少版本标签。" };
		return { kind: "release", owner, repo, tag, repoUrl };
	}
	if (kind === "repo") return { kind: "repo", owner, repo, repoUrl };
	return { kind: "invalid", error: "解析服务返回了未知的结果类型。" };
}

function normalizeGithubAssets(value: unknown): GithubReleaseAsset[] {
	if (!Array.isArray(value)) return [];
	return value.flatMap((entry) => {
		const record = recordOf(entry);
		if (!record) return [];
		const name = pickText(record, ["name", "fileName", "filename"]);
		const url = pickText(record, ["url", "downloadUrl", "browserDownloadUrl", "browser_download_url"]);
		if (!name || !url) return [];
		return [{
			name,
			size: pickNumber(record, ["size", "byteSize", "bytes"]),
			downloadCount: pickNumber(record, ["downloadCount", "download_count", "downloads"]),
			url,
		}];
	});
}

function normalizeGithubReleases(payload: unknown): GithubRelease[] {
	const candidate = unwrapPayload(payload);
	const direct = Array.isArray(candidate) ? candidate : null;
	const nested = direct ? null : recordOf(candidate);
	const list = direct ?? (nested ? [nested.releases, nested.items, nested.list].find(Array.isArray) as unknown[] | undefined : undefined) ?? [];
	return list.flatMap((entry) => {
		const record = recordOf(entry);
		if (!record) return [];
		const tag = pickText(record, ["tag", "tagName", "tag_name"]);
		if (!tag) return [];
		return [{
			tag,
			name: pickText(record, ["name"]) || tag,
			publishedAt: pickTime(record, ["publishedAt", "published_at", "createdAt", "created_at", "date"]),
			prerelease: record.prerelease === true || record.isPrerelease === true || record.is_prerelease === true,
			assets: normalizeGithubAssets(record.assets),
		}];
	});
}

function normalizeGithubTicket(payload: unknown): GithubDownloadTicket {
	const record = recordOf(unwrapPayload(payload));
	const downloadPath = record ? pickText(record, ["downloadPath", "path", "url", "downloadUrl"]) : "";
	if (!downloadPath) throw new Error("下载接口没有返回可用的下载地址");
	return {
		downloadPath,
		fileName: (record && pickText(record, ["fileName", "filename", "name"])) || "GitHub 下载",
		expiresAt: record ? pickTime(record, ["expiresAt", "expires_at", "expiresAtMs"]) : "",
	};
}

function normalizeGithubClone(payload: unknown): GithubCloneInfo {
	const record = recordOf(unwrapPayload(payload));
	const cloneUrl = record ? pickText(record, ["cloneUrl", "clone_url", "url"]) : "";
	const command = (record && pickText(record, ["command", "cloneCommand"])) || (cloneUrl ? `git clone ${cloneUrl}` : "");
	if (!cloneUrl || !command) throw new Error("克隆接口没有返回可用的地址");
	return { cloneUrl, command, insteadOf: record ? pickText(record, ["insteadOf", "instead_of", "config"]) : "" };
}

/** 节点的功能开关、是否配置、是否可达；节点没配置时 configured=false，页面按"未配置"展示。 */
export async function fetchGithubAccelConfig(): Promise<GithubAccelConfig> {
	return normalizeGithubConfig(await request<unknown>("/api/tools/github/config"));
}

/** 解析用户粘贴的地址，返回 repo / release / file / invalid 四选一。 */
export async function resolveGithubInput(input: string): Promise<GithubResolved> {
	return normalizeGithubResolved(await jsonRequest<unknown>("/api/tools/github/resolve", "POST", { input }));
}

/** Release 列表由主站代理节点获取（节点侧有 60 秒缓存），这里只负责拉和归一化。 */
export async function fetchGithubReleases(owner: string, repo: string): Promise<GithubRelease[]> {
	const query = new URLSearchParams({ owner, repo });
	return normalizeGithubReleases(await request<unknown>(`/api/tools/github/releases?${query.toString()}`));
}

/** 签发票据，拿到主站短链；调用方随后用 window.location.assign 交给浏览器。 */
export async function createGithubDownload(url: string, routeId?: string): Promise<GithubDownloadTicket> {
	const body: Record<string, string> = { url };
	if (routeId) body.route = routeId;
	return normalizeGithubTicket(await jsonRequest<unknown>("/api/tools/github/download", "POST", body));
}

// 下载短链与同源预检两条路径一一对应（见 apps/api/src/githubAccel.ts 的
// GITHUB_ACCEL_DL_PATH / GITHUB_ACCEL_PROBE_PATH），把 /dl/ 换成 /probe/ 就是预检地址。
const GITHUB_DL_SEGMENT = "/api/tools/github/dl/";
const GITHUB_PROBE_SEGMENT = "/api/tools/github/probe/";

/**
 * 触发下载前先预检一次：主站替浏览器 HEAD 加速节点，把状态码翻成中文原因以同源 JSON 回来。
 * 不能让页面自己 HEAD 下载短链 —— 短链 302 到加速节点，主站与节点域名不同，
 * 跨域响应读不到节点的错误正文，预检等于白做（线上实测只能拿到一个 CORS 失败）。
 * 返回空字符串表示"放行"：预检自己出错（限流、断网、主站 5xx）时一律不拦，交给真下载去试。
 */
export async function probeGithubDownload(downloadPath: string): Promise<string> {
	const probePath = downloadPath.replace(GITHUB_DL_SEGMENT, GITHUB_PROBE_SEGMENT);
	if (probePath === downloadPath) return "";
	let payload: unknown;
	try {
		payload = await (await fetch(probePath, { cache: "no-store" })).json();
	} catch {
		return "";
	}
	const record = payload && typeof payload === "object" ? (payload as Record<string, unknown>) : null;
	// ok:true 是节点通了；ticket 本身被拒时主站直接回 { error, code }（没有 ok 字段），
	// 两种都要把 error 交回页面，其余形状一律放行。
	if (!record || record.ok === true) return "";
	const message = typeof record.error === "string" ? record.error.trim() : "";
	return message;
}

/** 生成 clone 命令与 insteadOf 全局配置。 */
export async function createGithubClone(owner: string, repo: string, routeId?: string): Promise<GithubCloneInfo> {
	const body: Record<string, string> = { owner, repo };
	if (routeId) body.route = routeId;
	return normalizeGithubClone(await jsonRequest<unknown>("/api/tools/github/clone", "POST", body));
}

export class LlmFingerprintApiError extends Error {
	status: number;
	code: string;

	constructor(message: string, status: number, code = "") {
		super(message);
		this.name = "LlmFingerprintApiError";
		this.status = status;
		this.code = code;
	}
}

/** 查询指纹库状态；首次请求会触发服务端懒加载参考数据。 */
export async function getLlmFingerprintStatus(): Promise<LlmFingerprintStatus> {
	return request<LlmFingerprintStatus>("/api/tools/llm-fingerprint/status");
}

/** 提交 1–3 条已经粘贴好的模型回复，只评分，不访问任何上游。 */
export async function scoreLlmFingerprint(outputs: ManualOutput[]): Promise<LlmFingerprintAnalysis> {
	const payload = await request<{ analysis: LlmFingerprintAnalysis }>(
		"/api/tools/llm-fingerprint/score",
		{ method: "POST", body: { outputs } as unknown as BodyInit },
		60_000,
	);
	return payload.analysis;
}

/**
 * 让本站后端代调上游模型并做流式数字指纹检测。
 * 不经过通用的 request 封装：它固定 15 秒超时且不接受外部取消信号。
 * API Key 只存在于本次请求体里，不写本地存储、不进入日志或错误文案。
 */
export async function detectLlmFingerprint(
	input: LlmFingerprintDetectInput,
	options: { signal?: AbortSignal; timeoutMs?: number } = {},
): Promise<LlmFingerprintDetectResult> {
	const controller = new AbortController();
	let timedOut = false;
	const count = Math.max(1, Math.min(3, Number.isInteger(input.count) ? input.count ?? 3 : 3));
	const sampleTimeoutSeconds = Math.max(5, Math.min(300, Number.isInteger(input.timeout) ? input.timeout ?? 120 : 120));
	const timeoutMs = options.timeoutMs ?? count * sampleTimeoutSeconds * 1000 + 30_000;
	const timeout = window.setTimeout(() => {
		timedOut = true;
		controller.abort();
	}, timeoutMs);
	const externalSignal = options.signal;
	const onExternalAbort = () => controller.abort();
	if (externalSignal) {
		if (externalSignal.aborted) controller.abort();
		else externalSignal.addEventListener("abort", onExternalAbort, { once: true });
	}
	try {
		const response = await fetch(`${API_ORIGIN}/api/tools/llm-fingerprint/detect`, {
			method: "POST",
			headers: authHeaders({ "content-type": "application/json" }),
			body: JSON.stringify(input),
			signal: controller.signal,
		});
		const text = await response.text();
		let payload: unknown = null;
		if (text) {
			try { payload = JSON.parse(text); } catch { payload = null; }
		}
		if (!response.ok) {
			const record = payload && typeof payload === "object" ? payload as Record<string, unknown> : null;
			const message = typeof record?.error === "string" ? record.error : `检测请求失败（HTTP ${response.status}）`;
			const code = typeof record?.code === "string" ? record.code : "";
			throw new LlmFingerprintApiError(message, response.status, code);
		}
		if (!payload || typeof payload !== "object" || !("result" in payload)) {
			throw new LlmFingerprintApiError("检测接口返回了无法识别的数据", response.status, "INVALID_RESPONSE");
		}
		return (payload as { result: LlmFingerprintDetectResult }).result;
	} catch (error) {
		if (isAbortError(error) && timedOut) {
			throw new LlmFingerprintApiError("检测等待超时，请缩短单次超时时间或减少样本数后重试", 0, "CLIENT_TIMEOUT");
		}
		throw error;
	} finally {
		window.clearTimeout(timeout);
		externalSignal?.removeEventListener("abort", onExternalAbort);
	}
}

export { USER_TOKEN_KEY };
