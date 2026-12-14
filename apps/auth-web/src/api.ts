import {
	AuthApiError,
	type AdminUser,
	type AuthConfig,
	type AuthUser,
	type AuthorizedApp,
	type AvatarOption,
	type CaptchaChallenge,
	type ChangePasswordInput,
	type CreateClientInput,
	type CreateClientResult,
	type DeviceSession,
	type LoginInput,
	type LoginResult,
	type OidcClient,
	type PasswordResetCodeInput,
	type PasswordResetInput,
	type RegisterInput,
	type RegisterResult,
	type SessionUserResponse,
	type UpdateClientInput,
	type UpdateProfileInput,
} from "./types";

/** 开发环境走 Vite 代理，生产环境与认证站点同源，因此统一使用相对路径。 */
const API_BASE = "/api/auth";

/** 认证接口可能返回 { data: ... } / 裸对象，这里统一拆一层。 */
function unwrap<T>(payload: unknown): T {
	if (payload && typeof payload === "object" && !Array.isArray(payload)) {
		const record = payload as Record<string, unknown>;
		if (record.data !== undefined) return record.data as T;
	}
	return payload as T;
}

function errorMessage(payload: unknown, fallback: string): string {
	if (payload && typeof payload === "object") {
		const record = payload as Record<string, unknown>;
		const candidate = record.error ?? record.message ?? record.error_description;
		if (typeof candidate === "string" && candidate.trim()) return candidate.trim();
	}
	if (typeof payload === "string" && payload.trim()) return payload.trim().slice(0, 300);
	return fallback;
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
	const headers: Record<string, string> = { Accept: "application/json" };
	if (init.body) headers["Content-Type"] = "application/json";
	let response: Response;
	try {
		response = await fetch(`${API_BASE}${path}`, {
			...init,
			credentials: "include",
			headers,
		});
	} catch {
		throw new AuthApiError("无法连接统一认证服务，请检查网络后重试。", 0, {});
	}

	const contentType = response.headers.get("content-type") || "";
	const raw = contentType.includes("application/json") ? await response.json().catch(() => null) : await response.text().catch(() => "");

	if (!response.ok) {
		throw new AuthApiError(
			errorMessage(raw, `请求失败（HTTP ${response.status}）`),
			response.status,
			(raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>,
		);
	}
	if (response.status === 204) return undefined as T;
	return unwrap<T>(raw);
}

function post<T>(path: string, body?: unknown): Promise<T> {
	return request<T>(path, { method: "POST", body: body === undefined ? undefined : JSON.stringify(body) });
}

function record(value: unknown): Record<string, unknown> {
	return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function text(value: unknown): string {
	return typeof value === "string" ? value : "";
}

function asStringList(value: unknown): string[] {
	if (Array.isArray(value)) return value.filter((item): item is string => typeof item === "string" && item.trim().length > 0);
	if (typeof value === "string") {
		return value
			.split(/[\s,]+/u)
			.map((item) => item.trim())
			.filter(Boolean);
	}
	return [];
}

/** auth-api `publicUser()` 用 username / avatarUrl / isActive，这里同时兼容旧字段名。 */
function asUser(value: unknown): AuthUser | null {
	const source = record(value);
	if (!Object.keys(source).length) return null;
	const account = text(source.username) || text(source.account) || text(source.preferred_username);
	const email = text(source.email);
	if (!account && !email) return null;
	const roleRaw = (text(source.role) || (source.isAdmin === true ? "admin" : "user")).toLowerCase();
	const avatar = text(source.avatarUrl) || text(source.avatar);
	const active = source.isActive ?? source.enabled;
	return {
		id: text(source.id) || text(source.sub) || account || email,
		account,
		email,
		emailVerified: Boolean(source.emailVerified ?? source.email_verified ?? source.verified),
		nickname: text(source.nickname) || text(source.displayName) || text(source.name) || account || email.split("@")[0] || "用户",
		avatar: avatar.trim() ? avatar.trim() : null,
		avatarSource: text(source.avatarSource) || null,
		role: roleRaw === "admin" ? "admin" : "user",
		enabled: active === undefined ? true : Boolean(active),
		createdAt: text(source.createdAt) || null,
		lastLoginAt: text(source.lastLoginAt) || null,
	};
}

function asAdminUsers(value: unknown): AdminUser[] {
	const list = Array.isArray(value) ? value : [];
	return list.flatMap((item) => {
		const user = asUser(item);
		if (!user) return [];
		return [{
			id: user.id,
			account: user.account,
			email: user.email,
			nickname: user.nickname,
			role: user.role,
			enabled: user.enabled,
			emailVerified: user.emailVerified,
			createdAt: user.createdAt ?? "",
			lastLoginAt: user.lastLoginAt ?? null,
		}];
	});
}

function asClient(value: unknown): OidcClient {
	const source = record(value);
	const clientId = text(source.clientId) || text(source.id);
	return {
		id: clientId,
		clientId,
		name: text(source.name) || text(source.clientName) || clientId || "未命名客户端",
		redirectUris: asStringList(source.redirectUris),
		publicClient: Boolean(source.isPublic ?? source.publicClient),
		hasSecret: Boolean(source.hasSecret ?? !(source.isPublic ?? source.publicClient)),
		createdAt: text(source.createdAt) || null,
	};
}

/* -------------------------------------------------------------------------- */
/*                           User-Agent 解析（设备列表）                       */
/* -------------------------------------------------------------------------- */

function detectBrowser(ua: string): string {
	if (!ua) return "未知浏览器";
	// 顺序敏感：Edge/Opera/Chrome 的 UA 里都带 Safari/Chrome 字样
	if (/Edg(?:e|A|iOS)?\//iu.test(ua)) return "Microsoft Edge";
	if (/OPR\/|Opera/iu.test(ua)) return "Opera";
	if (/Vivaldi/iu.test(ua)) return "Vivaldi";
	if (/YaBrowser/iu.test(ua)) return "Yandex";
	if (/Firefox\/|FxiOS/iu.test(ua)) return "Firefox";
	if (/CriOS/iu.test(ua)) return "Chrome";
	if (/Chrome\//iu.test(ua)) return "Chrome";
	if (/Safari\//iu.test(ua)) return "Safari";
	if (/curl\//iu.test(ua)) return "curl";
	if (/PostmanRuntime/iu.test(ua)) return "Postman";
	return "未知浏览器";
}

function detectOs(ua: string): string {
	if (!ua) return "未知系统";
	if (/Windows NT 10\.0/iu.test(ua)) return "Windows 10/11";
	if (/Windows NT 6\.3/iu.test(ua)) return "Windows 8.1";
	if (/Windows NT 6\.1/iu.test(ua)) return "Windows 7";
	if (/Windows/iu.test(ua)) return "Windows";
	if (/iPhone|iPod/iu.test(ua)) return "iOS";
	if (/iPad/iu.test(ua)) return "iPadOS";
	if (/Android/iu.test(ua)) return "Android";
	if (/Mac OS X|Macintosh/iu.test(ua)) return "macOS";
	if (/CrOS/iu.test(ua)) return "ChromeOS";
	if (/Linux/iu.test(ua)) return "Linux";
	return "未知系统";
}

function detectDeviceLabel(ua: string, os: string): string {
	if (!ua) return "浏览器会话";
	if (/iPhone/iu.test(ua)) return "iPhone";
	if (/iPad/iu.test(ua)) return "iPad";
	if (/Android/iu.test(ua)) return /Mobile/iu.test(ua) ? "Android 手机" : "Android 平板";
	if (/Mobile/iu.test(ua)) return "移动设备";
	if (os === "Windows 10/11" || os === "Windows") return "Windows 电脑";
	if (os === "macOS") return "Mac";
	if (os === "Linux" || os === "ChromeOS") return "桌面设备";
	return "浏览器会话";
}

/** 把 UA 解析成「浏览器 / 系统 / 设备」三段可读文案。 */
function describeUserAgent(ua: string) {
	const os = detectOs(ua);
	return { browser: detectBrowser(ua), os, deviceLabel: detectDeviceLabel(ua, os) };
}

/* -------------------------------------------------------------------------- */
/*                                     API                                    */
/* -------------------------------------------------------------------------- */

export const api = {
	/** GET /auth/session?tx= -> { user, tx } */
	async session(tx?: string | null): Promise<SessionUserResponse> {
		const query = tx ? `?tx=${encodeURIComponent(tx)}` : "";
		const payload = record(await request<unknown>(`/session${query}`));
		const user = asUser(payload.user);
		const txRaw = record(payload.tx ?? payload.transaction);
		const clientName = text(txRaw.clientName) || text(txRaw.client);
		const transaction = clientName || text(txRaw.id) || text(txRaw.clientId)
			? {
				id: text(txRaw.id) || undefined,
				clientId: text(txRaw.clientId) || undefined,
				clientName: clientName || "第三方应用",
				redirectUrl: text(txRaw.redirectUrl) || undefined,
			}
			: null;
		return { user, transaction };
	},

	/** GET /auth/config -> { siteName, issuer, registrationEnabled, passwordResetEnabled, mailEnabled, avatar, accountPath } */
	async config(): Promise<AuthConfig> {
		const payload = record(await request<unknown>("/config"));
		const avatar = record(payload.avatar);
		return {
			avatarEndpoint: text(avatar.presetsEndpoint) || text(avatar.presetsUrl) || "https://blog.fjayson.com/api/auth/oidc/avatars",
			uploadEnabled: avatar.uploadEnabled === undefined ? true : Boolean(avatar.uploadEnabled),
			registerEnabled: payload.registrationEnabled === undefined ? true : Boolean(payload.registrationEnabled),
			passwordResetEnabled: payload.passwordResetEnabled === undefined ? true : Boolean(payload.passwordResetEnabled),
			mailEnabled: Boolean(payload.mailEnabled),
			passwordMinLength: 8,
			siteName: text(payload.siteName) || undefined,
			issuer: text(payload.issuer) || undefined,
			accountPath: text(payload.accountPath) || undefined,
		};
	},

	/** GET {presetsEndpoint} -> { presets: [{ url, selection }], uploadEnabled } */
	async avatars(endpoint: string): Promise<AvatarOption[]> {
		const response = await fetch(endpoint, { credentials: "omit", headers: { Accept: "application/json" } });
		if (!response.ok) throw new AuthApiError("预设头像加载失败", response.status);
		const payload = record(await response.json());
		const presets = Array.isArray(payload.presets) ? payload.presets : Array.isArray(payload.avatars) ? payload.avatars : [];
		return presets.flatMap((item, index) => {
			if (typeof item === "string") return [{ id: `avatar-${index}`, url: item }];
			const entry = record(item);
			const url = text(entry.url) || text(entry.src) || text(entry.image);
			if (!url) return [];
			const selection = text(entry.selection) || text(entry.token);
			return [{ id: selection ? `sel-${index}` : url, url, selection: selection || undefined }];
		});
	},

	/** POST {presetsEndpoint}（multipart/form-data, field=file）-> { url, selection } */
	async uploadAvatar(endpoint: string, file: File): Promise<{ url: string; selection?: string }> {
		const form = new FormData();
		form.append("file", file);
		let response: Response;
		try {
			response = await fetch(endpoint, { method: "POST", body: form, credentials: "omit", headers: { Accept: "application/json" } });
		} catch {
			throw new AuthApiError("头像上传失败，请检查网络后重试", 0, {});
		}
		const contentType = response.headers.get("content-type") || "";
		const payload = contentType.includes("application/json") ? record(await response.json().catch(() => null)) : {};
		if (!response.ok) throw new AuthApiError(errorMessage(payload, "头像上传失败"), response.status, payload);
		const url = text(payload.url);
		if (!url) throw new AuthApiError("头像上传失败：服务端未返回地址", 500, payload);
		return { url, selection: text(payload.selection) || undefined };
	},

	/** GET /auth/captcha */
	captcha(): Promise<CaptchaChallenge> {
		return request<CaptchaChallenge>("/captcha");
	},

	/** POST /auth/login -> { user, redirectUrl? } */
	async login(input: LoginInput): Promise<LoginResult> {
		const payload = record(
			await post<unknown>("/login", {
				login: input.account,
				password: input.password,
				rememberMe: input.remember,
				...(input.tx ? { tx: input.tx } : {}),
			}),
		);
		const user = asUser(payload.user) ?? asUser(payload);
		if (!user) throw new AuthApiError("登录失败：服务端未返回账号信息", 500, {});
		return { user, redirectUrl: text(payload.redirectUrl) || undefined };
	},

	/** POST /auth/register -> { user, redirectUrl? } */
	async register(input: RegisterInput): Promise<RegisterResult> {
		const payload = record(
			await post<unknown>("/register", {
				username: input.account,
				email: input.email,
				nickname: input.nickname,
				emailCode: input.emailCode,
				password: input.password,
				...(input.tx ? { tx: input.tx } : {}),
				...(input.avatarSelection ? { avatarSelection: input.avatarSelection } : {}),
			}),
		);
		const user = asUser(payload.user) ?? asUser(payload);
		if (!user) throw new AuthApiError("注册失败：服务端未返回账号信息", 500, {});
		return { user, redirectUrl: text(payload.redirectUrl) || undefined };
	},

	/** POST /auth/register/send-code -> { ok, resendAfterSeconds, expiresInSeconds } */
	sendRegisterCode(input: { email: string; captchaId: string; captchaCode: string }): Promise<{ ok?: boolean; message?: string; debugCode?: string; resendAfterSeconds?: number; expiresInSeconds?: number }> {
		return post("/register/send-code", { email: input.email, captchaId: input.captchaId, captchaCode: input.captchaCode });
	},

	/** POST /auth/password/send-reset-code */
	sendPasswordResetCode(input: PasswordResetCodeInput): Promise<{ ok?: boolean; message?: string; debugCode?: string; resendAfterSeconds?: number; expiresInSeconds?: number }> {
		return post("/password/send-reset-code", { email: input.email, captchaId: input.captchaId, captchaCode: input.captchaCode });
	},

	/** POST /auth/password/reset -> { ok, message } */
	completePasswordReset(input: PasswordResetInput): Promise<{ ok?: boolean; message?: string }> {
		return post("/password/reset", { email: input.email, emailCode: input.code, password: input.password });
	},

	/** POST /auth/logout */
	logout(): Promise<void> {
		return post<void>("/logout");
	},

	/** PUT /auth/account/profile -> { user } */
	async updateProfile(input: UpdateProfileInput): Promise<AuthUser> {
		const payload = record(
			await request<unknown>("/account/profile", {
				method: "PUT",
				body: JSON.stringify({
					nickname: input.nickname,
					...(input.avatarSelection
						? { avatarSelection: input.avatarSelection }
						: input.avatar !== undefined
							? { avatarUrl: input.avatar }
							: {}),
				}),
			}),
		);
		const user = asUser(payload.user) ?? asUser(payload);
		if (!user) throw new AuthApiError("资料更新失败：服务端未返回账号信息", 500, {});
		return user;
	},

	/** POST /auth/account/password -> { ok, revokedSessions } */
	changePassword(input: ChangePasswordInput): Promise<{ ok?: boolean; revokedSessions?: number }> {
		return post("/account/password", {
			currentPassword: input.currentPassword,
			newPassword: input.newPassword,
			logoutOtherSessions: input.logoutOtherDevices,
		});
	},

	/** GET /auth/account/sessions -> { sessions: [{ id, current, userAgent, ipAddress, rememberMe, createdAt, lastSeenAt, expiresAt }] } */
	async sessions(): Promise<DeviceSession[]> {
		const payload = record(await request<unknown>("/account/sessions"));
		const list = Array.isArray(payload.sessions) ? payload.sessions : [];
		return list.flatMap((item, index) => {
			const source = record(item);
			if (!Object.keys(source).length) return [];
			const userAgent = text(source.userAgent);
			const described = describeUserAgent(userAgent);
			return [{
				id: text(source.id) || `session-${index}`,
				current: Boolean(source.current),
				browser: described.browser,
				os: described.os,
				deviceLabel: described.deviceLabel,
				ip: text(source.ipAddress) || text(source.ip) || "未知地址",
				rememberMe: Boolean(source.rememberMe),
				createdAt: text(source.createdAt),
				lastActiveAt: text(source.lastSeenAt) || text(source.lastActiveAt) || text(source.createdAt),
				expiresAt: text(source.expiresAt) || undefined,
				userAgent: userAgent || undefined,
			}];
		});
	},

	/** DELETE /auth/account/sessions/:id */
	revokeSession(id: string): Promise<void> {
		return request<void>(`/account/sessions/${encodeURIComponent(id)}`, { method: "DELETE" });
	},

	/** POST /auth/account/sessions/revoke-others */
	revokeOtherSessions(): Promise<void> {
		return post<void>("/account/sessions/revoke-others");
	},

	/** GET /auth/account/grants -> { grants: [{ clientId, clientName, scope, firstGrantedAt, lastUsedAt }] } */
	async authorizedApps(): Promise<AuthorizedApp[]> {
		const payload = record(await request<unknown>("/account/grants"));
		const list = Array.isArray(payload.grants) ? payload.grants : [];
		return list.flatMap((item, index) => {
			const source = record(item);
			const clientId = text(source.clientId);
			if (!clientId) return [];
			return [{
				id: clientId || `grant-${index}`,
				name: text(source.clientName) || clientId,
				clientId,
				logo: null,
				firstUsedAt: text(source.firstGrantedAt) || text(source.createdAt),
				lastUsedAt: text(source.lastUsedAt) || text(source.firstGrantedAt),
				scopes: asStringList(source.scope),
			}];
		});
	},

	/** DELETE /auth/account/grants/:clientId */
	revokeAuthorizedApp(clientId: string): Promise<void> {
		return request<void>(`/account/grants/${encodeURIComponent(clientId)}`, { method: "DELETE" });
	},

	/** GET /auth/admin/users -> { users: [...] } */
	async adminUsers(): Promise<AdminUser[]> {
		const payload = record(await request<unknown>("/admin/users"));
		return asAdminUsers(payload.users);
	},

	/** PATCH /auth/admin/users/:id -> { isActive } */
	setUserEnabled(id: string, enabled: boolean): Promise<void> {
		return request<void>(`/admin/users/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify({ isActive: enabled }) });
	},

	/** GET /auth/admin/clients -> { clients: [{ clientId, name, isPublic, hasSecret, redirectUris, ... }] } */
	async adminClients(): Promise<OidcClient[]> {
		const payload = record(await request<unknown>("/admin/clients"));
		const list = Array.isArray(payload.clients) ? payload.clients : [];
		return list.map(asClient);
	},

	/** POST /auth/admin/clients -> { client, secret? } */
	async createClient(input: CreateClientInput): Promise<CreateClientResult> {
		const payload = record(
			await post<unknown>("/admin/clients", {
				clientId: input.clientId,
				name: input.name,
				isPublic: input.publicClient,
				redirectUris: input.redirectUris,
			}),
		);
		return { client: asClient(payload.client), clientSecret: text(payload.secret) || undefined };
	},

	/** PATCH /auth/admin/clients/:clientId -> { client } */
	updateClient(clientId: string, input: UpdateClientInput): Promise<void> {
		return request<void>(`/admin/clients/${encodeURIComponent(clientId)}`, {
			method: "PATCH",
			body: JSON.stringify({ ...(input.name ? { name: input.name } : {}), ...(input.redirectUris ? { redirectUris: input.redirectUris } : {}) }),
		});
	},

	/** POST /auth/admin/clients/:clientId/rotate-secret -> { client, secret } */
	async resetClientSecret(clientId: string): Promise<{ clientSecret: string }> {
		const payload = record(await post<unknown>(`/admin/clients/${encodeURIComponent(clientId)}/rotate-secret`));
		return { clientSecret: text(payload.secret) };
	},
};

export { describeUserAgent };
