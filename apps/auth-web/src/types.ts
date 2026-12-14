/** 统一认证前端与 apps/auth-api 之间的共享类型定义（与 apps/auth-api/src/apiRoutes.ts 严格对齐）。 */

export type AuthUserRole = "user" | "admin";

/** 对应 auth-api `publicUser()` 返回的字段（username / avatarUrl / isActive ...）。 */
export type AuthUser = {
	id: string;
	account: string;
	email: string;
	emailVerified: boolean;
	nickname: string;
	avatar: string | null;
	avatarSource?: string | null;
	role: AuthUserRole;
	enabled: boolean;
	createdAt?: string | null;
	lastLoginAt?: string | null;
};

/** `GET /api/auth/session?tx=` 里的 `tx` 字段。 */
export type LoginTransaction = {
	id?: string;
	clientId?: string;
	clientName: string;
	/** 登录完成后需要跳回客户端的地址（由 POST /login 的 redirectUrl 提供） */
	redirectUrl?: string;
};

/** `GET /api/auth/config` 返回结构映射。 */
export type AuthConfig = {
	/** avatar.presetsEndpoint，默认 https://blog.fjayson.com/api/auth/oidc/avatars */
	avatarEndpoint: string;
	/** avatar.uploadEnabled（取决于后端是否配置了 AVATAR_SIGNING_SECRET） */
	uploadEnabled: boolean;
	/** registrationEnabled */
	registerEnabled: boolean;
	/** passwordResetEnabled */
	passwordResetEnabled: boolean;
	mailEnabled: boolean;
	passwordMinLength: number;
	siteName?: string;
	issuer?: string;
	/** accountPath，例如 /realms/fjayson/account */
	accountPath?: string;
};

/** 博客 `/api/auth/oidc/avatars` 返回的每一项：{ url, selection }。 */
export type AvatarOption = {
	id: string;
	url: string;
	/** HMAC 签名的选择令牌，注册/改资料时必须原样回传 */
	selection?: string;
	label?: string;
};

export type AvatarChoice = {
	url: string;
	selection?: string;
};

export type SessionUserResponse = {
	user: AuthUser | null;
	transaction: LoginTransaction | null;
};

export type CaptchaChallenge = {
	id: string;
	image: string;
	expiresInSeconds: number;
};

export type LoginInput = {
	account: string;
	password: string;
	remember: boolean;
	tx?: string;
};

export type LoginResult = {
	user: AuthUser;
	redirectUrl?: string;
};

export type RegisterInput = {
	account: string;
	email: string;
	nickname: string;
	/** 头像地址（仅用于本地预览/回显） */
	avatar?: string | null;
	/** 博客签发的头像选择令牌 */
	avatarSelection?: string;
	password: string;
	emailCode: string;
	captchaId?: string;
	captchaCode?: string;
	tx?: string;
};

export type RegisterResult = {
	user: AuthUser;
	redirectUrl?: string;
};

export type PasswordResetCodeInput = {
	email: string;
	captchaId: string;
	captchaCode: string;
};

export type PasswordResetInput = {
	email: string;
	/** 邮箱收到的 6 位重置码 */
	code: string;
	password: string;
};

export type DeviceSession = {
	id: string;
	current: boolean;
	browser: string;
	os: string;
	deviceLabel: string;
	ip: string;
	rememberMe: boolean;
	createdAt: string;
	lastActiveAt: string;
	expiresAt?: string;
	userAgent?: string;
};

export type AuthorizedApp = {
	/** 等于 clientId，撤销授权时直接用作路径参数 */
	id: string;
	name: string;
	clientId: string;
	logo?: string | null;
	firstUsedAt: string;
	lastUsedAt: string;
	scopes: string[];
};

export type UpdateProfileInput = {
	nickname: string;
	/** 头像地址（清空/保留时使用） */
	avatar?: string | null;
	/** 博客签发的头像选择令牌（优先于 avatar） */
	avatarSelection?: string;
};

export type ChangePasswordInput = {
	currentPassword: string;
	newPassword: string;
	logoutOtherDevices: boolean;
};

export type AdminUser = {
	id: string;
	account: string;
	email: string;
	nickname: string;
	role: AuthUserRole;
	enabled: boolean;
	emailVerified: boolean;
	createdAt: string;
	lastLoginAt: string | null;
};

export type OidcClient = {
	id: string;
	clientId: string;
	name: string;
	redirectUris: string[];
	publicClient: boolean;
	hasSecret: boolean;
	createdAt?: string | null;
};

export type CreateClientInput = {
	clientId: string;
	name: string;
	redirectUris: string[];
	publicClient: boolean;
};

/** POST /admin/clients 的返回：{ client, secret? } */
export type CreateClientResult = {
	client: OidcClient;
	/** 明文密钥只返回一次 */
	clientSecret?: string;
};

export type UpdateClientInput = {
	name?: string;
	redirectUris?: string[];
};

/** 统一的接口错误：保留 HTTP 状态码与后端返回的原始负载。 */
export class AuthApiError extends Error {
	readonly status: number;
	readonly payload: Record<string, unknown>;

	constructor(message: string, status: number, payload: Record<string, unknown> = {}) {
		super(message);
		this.name = "AuthApiError";
		this.status = status;
		this.payload = payload;
	}
}
