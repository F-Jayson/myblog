import { randomUUID } from "node:crypto";
import { Router, type Request, type RequestHandler, type Response } from "express";
import { z } from "zod";
import { type AuthRuntimeConfig, EMAIL_CODE_RESEND_SECONDS, EMAIL_CODE_TTL_SECONDS } from "./config.js";
import {
	CAPTCHA_TTL_MS,
	createCaptchaChallenge,
	hashPassword,
	randomToken,
	sha256Hex,
	verifyCaptchaChallenge,
	verifyPassword,
	verifyRegistrationAvatarToken,
} from "./crypto.js";
import type { Mailer } from "./mailer.js";
import { passwordResetEmail, verificationEmail } from "./mailer.js";
import { completeTx, type OidcDeps } from "./oidcRoutes.js";
import {
	emailCodeAddressLimiter,
	emailCodeEmailLimiter,
	loginAccountLimiter,
	loginAddressLimiter,
	resolveClientIp,
	sensitiveSubmitLimiter,
} from "./rateLimit.js";
import type { AuthClient, AuthUser, EmailCodePurpose } from "./repository.js";
import {
	clearSessionCookie,
	loadAuthContext,
	publicUser,
	type AuthContext,
	sameOriginGuard,
	startSession,
} from "./session.js";

/* -------------------------------------------------------------------------- */
/*                                 依赖定义                                    */
/* -------------------------------------------------------------------------- */

export type ApiDeps = OidcDeps & { mailer: Mailer };

const NO_STORE = { "Cache-Control": "no-store", "Pragma": "no-cache" } as const;

function currentDate(deps: ApiDeps) {
	return (deps.now ?? (() => new Date()))();
}

/* -------------------------------------------------------------------------- */
/*                                校验 Schema                                  */
/* -------------------------------------------------------------------------- */

const usernameSchema = z
	.string()
	.trim()
	.min(3, "账号至少 3 个字符")
	.max(64, "账号最多 64 个字符")
	.regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/u, "账号只能包含字母、数字、下划线、点和连字符，且以字母或数字开头");

const emailSchema = z
	.string()
	.trim()
	.toLowerCase()
	.max(190, "邮箱过长")
	.email("邮箱格式不正确");

const nicknameSchema = z
	.string()
	.trim()
	.min(1, "请填写昵称")
	.max(40, "昵称最多 40 个字符");

const passwordSchema = z
	.string()
	.min(8, "密码至少 8 位")
	.max(200, "密码最多 200 位")
	.regex(/[A-Za-z]/u, "密码必须包含字母")
	.regex(/\d/u, "密码必须包含数字");

const codeSchema = z.string().trim().regex(/^\d{6}$/u, "请输入 6 位邮箱验证码");

const loginSchema = z.object({
	login: z.string().trim().min(1, "请填写账号或邮箱").max(190),
	password: z.string().min(1, "请填写密码").max(200),
	rememberMe: z.boolean().optional().default(false),
	tx: z.string().trim().max(64).optional(),
});

const registerSchema = z.object({
	username: usernameSchema,
	email: emailSchema,
	nickname: nicknameSchema,
	emailCode: codeSchema,
	password: passwordSchema,
	tx: z.string().trim().max(64).optional(),
	avatarSelection: z.string().max(800).optional(),
});

const avatarUrlSchema = z.string().trim().max(512);

/* -------------------------------------------------------------------------- */
/*                                  工具函数                                   */
/* -------------------------------------------------------------------------- */

function clientName(cfg: AuthRuntimeConfig) {
	return cfg.siteName;
}

function badRequest(res: Response, error: string, extra?: Record<string, unknown>) {
	res.status(400).json({ error, ...extra });
}

function unauthorized(res: Response, error = "请先登录") {
	res.status(401).json({ error });
}

function forbidden(res: Response, error = "没有权限执行此操作") {
	res.status(403).json({ error });
}

/** 把 zod 错误压成一句中文提示，前端直接展示。 */
function zodMessage(error: z.ZodError) {
	const first = error.issues[0];
	return first?.message || "提交的内容不合法";
}

async function readContext(deps: ApiDeps, req: Request) {
	return loadAuthContext(deps, req);
}

function requireContextMiddleware(deps: ApiDeps): RequestHandler {
	return (req, res, next) => {
		void (async () => {
			const context = await readContext(deps, req);
			if (!context) {
				unauthorized(res);
				return;
			}
			res.locals.authContext = context;
			next();
		})().catch(next);
	};
}

function contextOf(res: Response): AuthContext {
	const context = res.locals.authContext as AuthContext | undefined;
	if (!context) throw new Error("authContext 未注入：请检查中间件顺序");
	return context;
}

function requestMeta(req: Request) {
	return {
		userAgent: (req.get("user-agent") ?? "").slice(0, 512) || null,
		ipAddress: resolveClientIp(req as never).slice(0, 64) || null,
	};
}

/** 提取 blog 前端（或其它受信来源）携带的返回地址，防止开放重定向。 */
function safeReturnPath(value: unknown) {
	if (typeof value !== "string" || !value) return null;
	if (value.length > 2000) return null;
	if (!/^\/(?!\/)/u.test(value)) return null;
	if (/[\\\p{Cc}]/u.test(value)) return null;
	return value;
}

/**
 * 解析头像选择：优先 HMAC 签名令牌（与 apps/api 契约一致），
 * 否则接受一个绝对 http(s) URL（账号中心内更换头像用）。
 */
function resolveAvatarInput(
	cfg: AuthRuntimeConfig,
	input: { avatarSelection?: unknown; avatarUrl?: unknown; allowUrl?: boolean },
): { ok: true; avatarUrl: string | null; avatarSource: string | null } | { ok: false; error: string } {
	if (input.avatarSelection !== undefined && input.avatarSelection !== null && input.avatarSelection !== "") {
		if (!cfg.avatar.signingSecret) return { ok: false, error: "头像服务未配置" };
		const verified = verifyRegistrationAvatarToken(input.avatarSelection, cfg.avatar.signingSecret);
		if (!verified) return { ok: false, error: "头像选择已过期，请重新选择" };
		return { ok: true, avatarUrl: verified.url, avatarSource: verified.source };
	}

	if (input.avatarUrl === undefined) return { ok: true, avatarUrl: null, avatarSource: null };
	if (!input.allowUrl) return { ok: true, avatarUrl: null, avatarSource: null };
	if (input.avatarUrl === null || input.avatarUrl === "") {
		return { ok: true, avatarUrl: null, avatarSource: null };
	}
	const parsed = avatarUrlSchema.safeParse(input.avatarUrl);
	if (!parsed.success) return { ok: false, error: "头像地址过长" };
	let url: URL;
	try {
		url = new URL(parsed.data);
	} catch {
		return { ok: false, error: "头像地址不合法" };
	}
	if (url.username || url.password) return { ok: false, error: "头像地址不合法" };
	const blogOrigin = cfg.avatar.blogOrigin;
	const sameBlog = url.origin === blogOrigin;
	if (url.protocol !== "https:" && !(sameBlog && url.protocol === "http:")) {
		return { ok: false, error: "头像地址必须是 HTTPS 链接" };
	}
	return { ok: true, avatarUrl: url.href, avatarSource: "upload" };
}

/* -------------------------------------------------------------------------- */
/*                              邮箱验证码流程                                 */
/* -------------------------------------------------------------------------- */

function emailCodeHash(purpose: EmailCodePurpose, code: string) {
	// 用途前缀把两种验证码隔离，注册码不能用于重置密码。
	return sha256Hex(`${purpose}:${code.trim()}`);
}

async function issueEmailCode(deps: ApiDeps, purpose: EmailCodePurpose, email: string) {
	const code = String(100000 + Math.floor(Math.random() * 900000));
	const createdAt = currentDate(deps);
	await deps.store.createEmailCode({
		id: randomUUID(),
		purpose,
		email,
		codeHash: emailCodeHash(purpose, code),
		attempts: 0,
		expiresAt: new Date(createdAt.getTime() + EMAIL_CODE_TTL_SECONDS * 1000).toISOString(),
		usedAt: null,
		createdAt: createdAt.toISOString(),
	});
	return code;
}

type EmailCodeCheck = { ok: true } | { ok: false; error: string; status: number };

async function checkEmailCode(deps: ApiDeps, purpose: EmailCodePurpose, email: string, code: string): Promise<EmailCodeCheck> {
	const record = await deps.store.findLatestEmailCode(email, purpose);
	if (!record) return { ok: false, error: "验证码已失效，请重新获取", status: 400 };
	if (record.attempts >= 5) return { ok: false, error: "验证码尝试次数过多，请重新获取", status: 429 };
	const matched = emailCodeHash(purpose, code) === record.codeHash;
	await deps.store.incrementEmailCodeAttempts(record.id);
	if (!matched) return { ok: false, error: "邮箱验证码不正确", status: 400 };
	await deps.store.markEmailCodeUsed(record.id, currentDate(deps));
	return { ok: true };
}

/* -------------------------------------------------------------------------- */
/*                                   路由                                      */
/* -------------------------------------------------------------------------- */

export function createApiRouter(deps: ApiDeps): Router {
	const router = Router();
	const cfg = deps.config;

	router.use((_req, res, next) => {
		res.set(NO_STORE);
		next();
	});
	router.use(sameOriginGuard(cfg));
	const requireAuth = requireContextMiddleware(deps);

	/* -------------------------------- health ------------------------------- */
	router.get("/auth/health", (_req, res) => {
		res.json({ ok: true, service: "@jayson-blog/auth-api", time: currentDate(deps).toISOString() });
	});

	/* -------------------------------- config ------------------------------- */
	router.get("/auth/config", (_req, res) => {
		res.json({
			siteName: clientName(cfg),
			issuer: cfg.issuer,
			registrationEnabled: cfg.registrationEnabled,
			passwordResetEnabled: cfg.passwordResetEnabled,
			mailEnabled: deps.mailer.enabled,
			avatar: {
				presetsEndpoint: `${cfg.avatar.blogOrigin}/api/auth/oidc/avatars`,
				uploadEnabled: Boolean(cfg.avatar.signingSecret),
			},
			accountPath: `${cfg.issuerPath}/account` || "/account",
		});
	});

	/* -------------------------------- session ------------------------------ */
	router.get("/auth/session", async (req, res, next) => {
		try {
			const context = await readContext(deps, req);
			const txId = typeof req.query.tx === "string" ? req.query.tx : null;
			let tx: { id: string; clientId: string; clientName: string } | null = null;
			if (txId && txId.length <= 64) {
				const record = await deps.store.findTx(txId);
				const client = record ? await deps.store.findClient(record.clientId) : null;
				if (record && client?.enabled) tx = { id: record.id, clientId: client.clientId, clientName: client.name };
			}
			res.json({ user: context ? publicUser(context.user) : null, tx });
		} catch (error) {
			next(error);
		}
	});

	/* -------------------------------- captcha ------------------------------ */
	router.get("/auth/captcha", (_req, res) => {
		const challenge = createCaptchaChallenge();
		res.json({
			id: challenge.id,
			image: challenge.image,
			expiresInSeconds: challenge.expiresInSeconds ?? Math.floor(CAPTCHA_TTL_MS / 1000),
		});
	});

	/* --------------------------------- login ------------------------------- */
	router.post("/auth/login", async (req, res, next) => {
		try {
			if (!deps.mailer.enabled && cfg.env === "production") {
				// 仅提示，不影响使用：SMTP 只用于邮箱验证码。
			}
			const parsed = loginSchema.safeParse(req.body);
			if (!parsed.success) return badRequest(res, zodMessage(parsed.error));
			const { login, password, rememberMe, tx: txId } = parsed.data;

			const ip = resolveClientIp(req as never);
			const accountKey = login.trim().toLowerCase();
			const accountDecision = loginAccountLimiter.check("login", accountKey);
			if (!accountDecision.allowed) {
				res.set("Retry-After", String(accountDecision.retryAfterSeconds)).status(429).json({
					error: `尝试次数过多，请 ${accountDecision.retryAfterSeconds} 秒后再试`,
				});
				return;
			}
			const addressDecision = loginAddressLimiter.check("login", ip);
			if (!addressDecision.allowed) {
				res.set("Retry-After", String(addressDecision.retryAfterSeconds)).status(429).json({
					error: `尝试次数过多，请 ${addressDecision.retryAfterSeconds} 秒后再试`,
				});
				return;
			}

			const user = await deps.store.findUserByLogin(login);
			// 统一错误文案，避免账号枚举。
			const failed = () => {
				loginAccountLimiter.fail("login", accountKey);
				loginAddressLimiter.fail("login", ip);
				res.status(401).json({ error: "账号或密码错误" });
			};
			if (!user) return failed();
			if (!user.isActive) return forbidden(res, "该账号已被停用");

			const verified = await verifyPassword(password, user.passwordHash);
			if (!verified.ok) return failed();

			loginAccountLimiter.succeed("login", accountKey);
			if (verified.needsRehash) {
				// Keycloak PBKDF2 透明升级为 scrypt，用户无感。
				await deps.store.updatePasswordHash(user.id, await hashPassword(password));
			}

			const issuedAt = currentDate(deps);
			await deps.store.touchLastLogin(user.id, issuedAt);
			const meta = requestMeta(req);
			const session = await startSession(
				{ store: deps.store, config: cfg, now: deps.now },
				{ user, res, rememberMe, userAgent: meta.userAgent, ipAddress: meta.ipAddress },
			);

			if (txId) {
				const completed = await completeTx(deps, { txId, user, session });
				if (!completed) {
					res.status(400).json({ error: "登录请求已过期，请重新从应用发起登录" });
					return;
				}
				res.json({ user: publicUser(user), redirectUrl: completed.redirectUrl });
				return;
			}
			res.json({ user: publicUser(user) });
		} catch (error) {
			next(error);
		}
	});

	/* -------------------------------- logout ------------------------------- */
	router.post("/auth/logout", async (req, res, next) => {
		try {
			const context = await readContext(deps, req);
			if (context) await deps.store.revokeSession(context.session.id, currentDate(deps));
			clearSessionCookie(res, cfg);
			const returnTo = safeReturnPath(req.body?.returnTo);
			res.json({ ok: true, returnTo });
		} catch (error) {
			next(error);
		}
	});

	/* --------------------------- register: send code ----------------------- */
	router.post("/auth/register/send-code", async (req, res, next) => {
		try {
			if (!cfg.registrationEnabled) return forbidden(res, "注册暂未开放");
			if (!deps.mailer.enabled) {
				res.status(503).json({ error: "邮件服务未配置，暂时无法发送验证码" });
				return;
			}
			const schema = z.object({
				email: emailSchema,
				captchaId: z.string().trim().min(1).max(128),
				captchaCode: z.string().trim().min(1).max(16),
			});
			const parsed = schema.safeParse(req.body);
			if (!parsed.success) return badRequest(res, zodMessage(parsed.error));
			const { email, captchaId, captchaCode } = parsed.data;

			const captcha = verifyCaptchaChallenge(captchaId, captchaCode);
			if (!captcha.ok) return badRequest(res, captcha.error);

			const ip = resolveClientIp(req as never);
			const emailDecision = emailCodeEmailLimiter.check("register", email);
			if (!emailDecision.allowed) {
				res.set("Retry-After", String(emailDecision.retryAfterSeconds))
					.status(429)
					.json({ error: `验证码发送过于频繁，请 ${emailDecision.retryAfterSeconds} 秒后再试` });
				return;
			}
			const addressDecision = emailCodeAddressLimiter.check("register", ip);
			if (!addressDecision.allowed) {
				res.set("Retry-After", String(addressDecision.retryAfterSeconds))
					.status(429)
					.json({ error: `验证码发送过于频繁，请 ${addressDecision.retryAfterSeconds} 秒后再试` });
				return;
			}

			// 冷却窗口：同一邮箱 60 秒内只能发一次。
			const lastSentAt = await deps.store.lastEmailCodeCreatedAt(email, "register");
			if (lastSentAt) {
				const elapsed = (currentDate(deps).getTime() - lastSentAt.getTime()) / 1000;
				if (elapsed < EMAIL_CODE_RESEND_SECONDS) {
					res.set("Retry-After", String(Math.ceil(EMAIL_CODE_RESEND_SECONDS - elapsed)));
					res.status(429).json({ error: `请 ${Math.ceil(EMAIL_CODE_RESEND_SECONDS - elapsed)} 秒后再获取验证码` });
					return;
				}
			}

			// 已注册邮箱不泄露存在性：仍返回成功，但只提示去登录。
			const existing = await deps.store.findUserByEmail(email);
			if (existing) {
				emailCodeEmailLimiter.hit("register", email);
				emailCodeAddressLimiter.hit("register", ip);
				res.json({ ok: true, resendAfterSeconds: EMAIL_CODE_RESEND_SECONDS });
				return;
			}

			const code = await issueEmailCode(deps, "register", email);
			const minutes = Math.floor(EMAIL_CODE_TTL_SECONDS / 60);
			await deps.mailer.send({ to: email, ...verificationEmail({ code, minutes }) });
			emailCodeEmailLimiter.hit("register", email);
			emailCodeAddressLimiter.hit("register", ip);
			res.json({ ok: true, resendAfterSeconds: EMAIL_CODE_RESEND_SECONDS, expiresInSeconds: EMAIL_CODE_TTL_SECONDS });
		} catch (error) {
			next(error);
		}
	});

	/* ------------------------------- register ------------------------------ */
	router.post("/auth/register", async (req, res, next) => {
		try {
			if (!cfg.registrationEnabled) return forbidden(res, "注册暂未开放");
			const parsed = registerSchema.safeParse(req.body);
			if (!parsed.success) return badRequest(res, zodMessage(parsed.error));
			const { username, email, nickname, emailCode, password, tx: txId, avatarSelection } = parsed.data;

			const ip = resolveClientIp(req as never);
			const decision = sensitiveSubmitLimiter.check("register", ip);
			if (!decision.allowed) {
				res.set("Retry-After", String(decision.retryAfterSeconds))
					.status(429)
					.json({ error: `操作过于频繁，请 ${decision.retryAfterSeconds} 秒后再试` });
				return;
			}
			sensitiveSubmitLimiter.hit("register", ip);

			if (await deps.store.findUserByUsername(username)) return badRequest(res, "该账号已被占用");
			if (await deps.store.findUserByEmail(email)) return badRequest(res, "该邮箱已被注册");

			const codeCheck = await checkEmailCode(deps, "register", email, emailCode);
			if (!codeCheck.ok) {
				res.status(codeCheck.status).json({ error: codeCheck.error });
				return;
			}

			const avatar = resolveAvatarInput(cfg, { avatarSelection, allowUrl: false });
			if (!avatar.ok) return badRequest(res, avatar.error);

			const created = await deps.store.createUser({
				id: randomUUID(),
				username,
				email,
				// 邮箱验证码已通过，直接视为已验证。
				emailVerified: true,
				nickname,
				avatarUrl: avatar.avatarUrl,
				avatarSource: avatar.avatarSource,
				passwordHash: await hashPassword(password),
				role: "user",
				isActive: true,
			});

			const issuedAt = currentDate(deps);
			await deps.store.touchLastLogin(created.id, issuedAt);
			const meta = requestMeta(req);
			const session = await startSession(
				{ store: deps.store, config: cfg, now: deps.now },
				{ user: created, res, rememberMe: false, userAgent: meta.userAgent, ipAddress: meta.ipAddress },
			);

			if (txId) {
				const completed = await completeTx(deps, { txId, user: created, session });
				res.status(201).json({
					user: publicUser(created),
					...(completed ? { redirectUrl: completed.redirectUrl } : {}),
				});
				return;
			}
			res.status(201).json({ user: publicUser(created) });
		} catch (error) {
			next(error);
		}
	});

	/* ---------------------- password: send reset code ---------------------- */
	router.post("/auth/password/send-reset-code", async (req, res, next) => {
		try {
			if (!cfg.passwordResetEnabled) return forbidden(res, "密码找回暂未开放");
			if (!deps.mailer.enabled) {
				res.status(503).json({ error: "邮件服务未配置，暂时无法发送验证码" });
				return;
			}
			const schema = z.object({
				email: emailSchema,
				captchaId: z.string().trim().min(1).max(128),
				captchaCode: z.string().trim().min(1).max(16),
			});
			const parsed = schema.safeParse(req.body);
			if (!parsed.success) return badRequest(res, zodMessage(parsed.error));
			const { email, captchaId, captchaCode } = parsed.data;

			const captcha = verifyCaptchaChallenge(captchaId, captchaCode);
			if (!captcha.ok) return badRequest(res, captcha.error);

			const ip = resolveClientIp(req as never);
			const emailDecision = emailCodeEmailLimiter.check("reset", email);
			const addressDecision = emailCodeAddressLimiter.check("reset", ip);
			if (!emailDecision.allowed || !addressDecision.allowed) {
				const retry = Math.max(
					emailDecision.allowed ? 0 : emailDecision.retryAfterSeconds,
					addressDecision.allowed ? 0 : addressDecision.retryAfterSeconds,
				);
				res.set("Retry-After", String(retry)).status(429).json({ error: `验证码发送过于频繁，请 ${retry} 秒后再试` });
				return;
			}

			const lastSentAt = await deps.store.lastEmailCodeCreatedAt(email, "reset_password");
			if (lastSentAt) {
				const elapsed = (currentDate(deps).getTime() - lastSentAt.getTime()) / 1000;
				if (elapsed < EMAIL_CODE_RESEND_SECONDS) {
					const retry = Math.ceil(EMAIL_CODE_RESEND_SECONDS - elapsed);
					res.set("Retry-After", String(retry)).status(429).json({ error: `请 ${retry} 秒后再获取验证码` });
					return;
				}
			}

			emailCodeEmailLimiter.hit("reset", email);
			emailCodeAddressLimiter.hit("reset", ip);

			// 防账号枚举：账号不存在也返回同一句提示，且不做任何写入。
			const user = await deps.store.findUserByEmail(email);
			if (user && user.isActive) {
				const code = await issueEmailCode(deps, "reset_password", email);
				const minutes = Math.floor(EMAIL_CODE_TTL_SECONDS / 60);
				await deps.mailer.send({ to: email, ...passwordResetEmail({ code, minutes }) });
			}
			res.json({
				ok: true,
				message: "如果该邮箱已注册，我们已发送验证码",
				resendAfterSeconds: EMAIL_CODE_RESEND_SECONDS,
				expiresInSeconds: EMAIL_CODE_TTL_SECONDS,
			});
		} catch (error) {
			next(error);
		}
	});

	/* --------------------------- password: reset --------------------------- */
	router.post("/auth/password/reset", async (req, res, next) => {
		try {
			if (!cfg.passwordResetEnabled) return forbidden(res, "密码找回暂未开放");
			const schema = z.object({ email: emailSchema, emailCode: codeSchema, password: passwordSchema });
			const parsed = schema.safeParse(req.body);
			if (!parsed.success) return badRequest(res, zodMessage(parsed.error));
			const { email, emailCode, password } = parsed.data;

			const ip = resolveClientIp(req as never);
			const decision = sensitiveSubmitLimiter.check("reset", ip);
			if (!decision.allowed) {
				res.set("Retry-After", String(decision.retryAfterSeconds))
					.status(429)
					.json({ error: `操作过于频繁，请 ${decision.retryAfterSeconds} 秒后再试` });
				return;
			}
			sensitiveSubmitLimiter.hit("reset", ip);

			const codeCheck = await checkEmailCode(deps, "reset_password", email, emailCode);
			if (!codeCheck.ok) {
				// 邮箱不存在时同样返回验证码错误，避免通过状态差异探测账号。
				res.status(codeCheck.status).json({ error: codeCheck.error });
				return;
			}

			const user = await deps.store.findUserByEmail(email);
			if (!user) return badRequest(res, "验证码不正确或已过期");

			await deps.store.updatePasswordHash(user.id, await hashPassword(password));
			// 重置密码后撤销全部历史会话，阻断已泄露会话的继续使用。
			await deps.store.revokeAllUserSessions(user.id, currentDate(deps));
			clearSessionCookie(res, cfg);
			res.json({ ok: true, message: "密码已重置，请使用新密码登录" });
		} catch (error) {
			next(error);
		}
	});

	/* ----------------------------- account/profile ------------------------- */
	router.get("/auth/account/profile", requireAuth, (req, res) => {
		const context = contextOf(res);
		res.json({ user: publicUser(context.user) });
	});

	router.put("/auth/account/profile", requireAuth, async (req, res, next) => {
		try {
			const context = contextOf(res);
			const schema = z.object({
				nickname: nicknameSchema.optional(),
				avatarUrl: z.string().max(512).nullable().optional(),
				avatarSelection: z.string().max(800).optional(),
			});
			const parsed = schema.safeParse(req.body);
			if (!parsed.success) return badRequest(res, zodMessage(parsed.error));

			const patch: { nickname?: string; avatarUrl?: string | null; avatarSource?: string | null } = {};
			if (parsed.data.nickname !== undefined) patch.nickname = parsed.data.nickname;

			const wantsAvatar = parsed.data.avatarSelection !== undefined || parsed.data.avatarUrl !== undefined;
			if (wantsAvatar) {
				const avatar = resolveAvatarInput(cfg, {
					avatarSelection: parsed.data.avatarSelection,
					avatarUrl: parsed.data.avatarUrl,
					allowUrl: true,
				});
				if (!avatar.ok) return badRequest(res, avatar.error);
				patch.avatarUrl = avatar.avatarUrl;
				patch.avatarSource = avatar.avatarSource;
			}
			if (!Object.keys(patch).length) return badRequest(res, "没有需要更新的内容");

			const updated = await deps.store.updateUser(context.user.id, patch);
			if (!updated) return unauthorized(res);
			res.json({ user: publicUser(updated) });
		} catch (error) {
			next(error);
		}
	});

	/* ---------------------------- account/password ------------------------- */
	router.post("/auth/account/password", requireAuth, async (req, res, next) => {
		try {
			const context = contextOf(res);
			const schema = z.object({
				currentPassword: z.string().min(1, "请填写当前密码").max(200),
				newPassword: passwordSchema,
				logoutOtherSessions: z.boolean().optional().default(true),
			});
			const parsed = schema.safeParse(req.body);
			if (!parsed.success) return badRequest(res, zodMessage(parsed.error));
			const { currentPassword, newPassword, logoutOtherSessions } = parsed.data;

			const ip = resolveClientIp(req as never);
			const decision = sensitiveSubmitLimiter.check("password-change", ip);
			if (!decision.allowed) {
				res.set("Retry-After", String(decision.retryAfterSeconds))
					.status(429)
					.json({ error: `操作过于频繁，请 ${decision.retryAfterSeconds} 秒后再试` });
				return;
			}
			sensitiveSubmitLimiter.hit("password-change", ip);

			const verified = await verifyPassword(currentPassword, context.user.passwordHash);
			if (!verified.ok) return badRequest(res, "当前密码不正确");
			if (currentPassword === newPassword) return badRequest(res, "新密码不能与当前密码相同");

			await deps.store.updatePasswordHash(context.user.id, await hashPassword(newPassword));
			let revoked = 0;
			if (logoutOtherSessions) {
				revoked = await deps.store.revokeAllUserSessions(context.user.id, currentDate(deps), context.session.id);
			}
			res.json({ ok: true, revokedSessions: revoked });
		} catch (error) {
			next(error);
		}
	});

	/* ---------------------------- account/sessions ------------------------- */
	router.get("/auth/account/sessions", requireAuth, async (req, res, next) => {
		try {
			const context = contextOf(res);
			const sessions = await deps.store.listUserSessions(context.user.id);
			res.json({
				sessions: sessions.map((session) => ({
					id: session.id,
					current: session.id === context.session.id,
					userAgent: session.userAgent,
					ipAddress: session.ipAddress,
					rememberMe: session.rememberMe,
					createdAt: session.createdAt,
					lastSeenAt: session.lastSeenAt,
					expiresAt: session.expiresAt,
				})),
			});
		} catch (error) {
			next(error);
		}
	});

	router.delete("/auth/account/sessions/:id", requireAuth, async (req, res, next) => {
		try {
			const context = contextOf(res);
			const sessionId = typeof req.params.id === "string" ? req.params.id : "";
			if (!sessionId || sessionId.length > 64) return badRequest(res, "会话标识不合法");
			const sessions = await deps.store.listUserSessions(context.user.id);
			// 只能撤销属于自己的会话。
			if (!sessions.some((session) => session.id === sessionId)) return forbidden(res, "会话不存在");
			await deps.store.revokeSession(sessionId, currentDate(deps));
			if (sessionId === context.session.id) clearSessionCookie(res, cfg);
			res.json({ ok: true, signedOut: sessionId === context.session.id });
		} catch (error) {
			next(error);
		}
	});

	router.post("/auth/account/sessions/revoke-others", requireAuth, async (req, res, next) => {
		try {
			const context = contextOf(res);
			const revoked = await deps.store.revokeAllUserSessions(context.user.id, currentDate(deps), context.session.id);
			res.json({ ok: true, revokedSessions: revoked });
		} catch (error) {
			next(error);
		}
	});

	/* ----------------------------- account/grants ------------------------- */
	router.get("/auth/account/grants", requireAuth, async (req, res, next) => {
		try {
			const context = contextOf(res);
			const grants = await deps.store.listGrants(context.user.id);
			const clients = await deps.store.listClients();
			const names = new Map(clients.map((client) => [client.clientId, client.name]));
			res.json({
				grants: grants.map((grant) => ({
					clientId: grant.clientId,
					clientName: names.get(grant.clientId) ?? grant.clientId,
					scope: grant.scope,
					firstGrantedAt: grant.firstGrantedAt,
					lastUsedAt: grant.lastUsedAt,
				})),
			});
		} catch (error) {
			next(error);
		}
	});

	router.delete("/auth/account/grants/:clientId", requireAuth, async (req, res, next) => {
		try {
			const context = contextOf(res);
			const clientId = typeof req.params.clientId === "string" ? req.params.clientId : "";
			if (!clientId || clientId.length > 128) return badRequest(res, "客户端标识不合法");
			// revokeGrant 同时失效该应用的 access token。
			await deps.store.revokeGrant(context.user.id, clientId, currentDate(deps));
			res.json({ ok: true });
		} catch (error) {
			next(error);
		}
	});

	/* ------------------------------- admin --------------------------------- */
	const requireAdmin: RequestHandler = (req, res, next) => {
		void (async () => {
			const context = await readContext(deps, req);
			if (!context) {
				unauthorized(res);
				return;
			}
			if (context.user.role !== "admin") {
				forbidden(res, "需要管理员权限");
				return;
			}
			res.locals.authContext = context;
			next();
		})().catch(next);
	};

	router.get("/auth/admin/users", requireAdmin, async (req, res, next) => {
		try {
			const limit = Math.min(Math.max(Number(req.query.limit ?? 100) || 100, 1), 500);
			const offset = Math.max(Number(req.query.offset ?? 0) || 0, 0);
			const users = await deps.store.listUsers({ limit, offset });
			res.json({ users: users.map(publicUser) });
		} catch (error) {
			next(error);
		}
	});

	router.patch("/auth/admin/users/:id", requireAdmin, async (req, res, next) => {
		try {
			const context = contextOf(res);
			const userId = typeof req.params.id === "string" ? req.params.id : "";
			if (!userId || userId.length > 64) return badRequest(res, "用户标识不合法");
			const schema = z.object({
				isActive: z.boolean().optional(),
				role: z.enum(["user", "admin"]).optional(),
			});
			const parsed = schema.safeParse(req.body);
			if (!parsed.success) return badRequest(res, zodMessage(parsed.error));
			if (!Object.keys(parsed.data).length) return badRequest(res, "没有需要更新的内容");

			const target = await deps.store.findUserById(userId);
			if (!target) return res.status(404).json({ error: "用户不存在" });
			// 防止管理员把自己锁在门外。
			if (target.id === context.user.id && (parsed.data.isActive === false || parsed.data.role === "user")) {
				return badRequest(res, "不能停用自己的账号或撤销自己的管理员权限");
			}
			const updated = await deps.store.updateUser(userId, parsed.data);
			if (!updated) return res.status(404).json({ error: "用户不存在" });
			if (parsed.data.isActive === false) {
				// 停用账号立即失效所有会话。
				await deps.store.revokeAllUserSessions(userId, currentDate(deps));
			}
			res.json({ user: publicUser(updated) });
		} catch (error) {
			next(error);
		}
	});

	router.get("/auth/admin/clients", requireAdmin, async (_req, res, next) => {
		try {
			const clients = await deps.store.listClients();
			res.json({ clients: clients.map(adminClientView) });
		} catch (error) {
			next(error);
		}
	});

	router.post("/auth/admin/clients", requireAdmin, async (req, res, next) => {
		try {
			const schema = z.object({
				clientId: z
					.string()
					.trim()
					.min(1, "请填写 client_id")
					.max(128)
					.regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/u, "client_id 只能包含字母、数字、点、下划线和连字符"),
				name: z.string().trim().min(1, "请填写客户端名称").max(128),
				isPublic: z.boolean().optional().default(false),
				redirectUris: z.array(uriSchema()).min(1, "至少填写一个回调地址").max(32),
				postLogoutRedirectUris: z.array(uriSchema()).max(32).optional().default([]),
				webOrigins: z.array(uriSchema()).max(32).optional().default([]),
				requirePkce: z.boolean().optional().default(true),
				enabled: z.boolean().optional().default(true),
			});
			const parsed = schema.safeParse(req.body);
			if (!parsed.success) return badRequest(res, zodMessage(parsed.error));
			if (await deps.store.findClient(parsed.data.clientId)) return badRequest(res, "该 client_id 已存在");

			const secret = parsed.data.isPublic ? null : randomToken(32);
			const client = await deps.store.createClient({
				clientId: parsed.data.clientId,
				name: parsed.data.name,
				secretHash: secret ? sha256Hex(secret) : null,
				isPublic: parsed.data.isPublic,
				redirectUris: parsed.data.redirectUris,
				postLogoutRedirectUris: parsed.data.postLogoutRedirectUris,
				webOrigins: parsed.data.webOrigins,
				requirePkce: parsed.data.requirePkce,
				enabled: parsed.data.enabled,
			});
			res.status(201).json({
				client: adminClientView(client),
				// 明文密钥只在创建时返回一次。
				...(secret ? { secret } : {}),
			});
		} catch (error) {
			next(error);
		}
	});

	router.patch("/auth/admin/clients/:clientId", requireAdmin, async (req, res, next) => {
		try {
			const clientId = typeof req.params.clientId === "string" ? req.params.clientId : "";
			if (!clientId || clientId.length > 128) return badRequest(res, "客户端标识不合法");
			const schema = z.object({
				name: z.string().trim().min(1).max(128).optional(),
				isPublic: z.boolean().optional(),
				redirectUris: z.array(uriSchema()).min(1).max(32).optional(),
				postLogoutRedirectUris: z.array(uriSchema()).max(32).optional(),
				webOrigins: z.array(uriSchema()).max(32).optional(),
				requirePkce: z.boolean().optional(),
				enabled: z.boolean().optional(),
			});
			const parsed = schema.safeParse(req.body);
			if (!parsed.success) return badRequest(res, zodMessage(parsed.error));
			if (!Object.keys(parsed.data).length) return badRequest(res, "没有需要更新的内容");
			const existing = await deps.store.findClient(clientId);
			if (!existing) return res.status(404).json({ error: "客户端不存在" });
			const updated = await deps.store.updateClient(clientId, parsed.data);
			if (!updated) return res.status(404).json({ error: "客户端不存在" });
			res.json({ client: adminClientView(updated) });
		} catch (error) {
			next(error);
		}
	});

	router.post("/auth/admin/clients/:clientId/rotate-secret", requireAdmin, async (req, res, next) => {
		try {
			const clientId = typeof req.params.clientId === "string" ? req.params.clientId : "";
			if (!clientId || clientId.length > 128) return badRequest(res, "客户端标识不合法");
			const existing = await deps.store.findClient(clientId);
			if (!existing) return res.status(404).json({ error: "客户端不存在" });
			if (existing.isPublic) return badRequest(res, "公共客户端没有客户端密钥");
			const secret = randomToken(32);
			const updated = await deps.store.updateClient(clientId, { secretHash: sha256Hex(secret) });
			if (!updated) return res.status(404).json({ error: "客户端不存在" });
			res.json({ client: adminClientView(updated), secret });
		} catch (error) {
			next(error);
		}
	});

	/* --------------------------- 未匹配的 /api 请求 ------------------------- */
	router.use((_req, res) => {
		res.status(404).json({ error: "接口不存在" });
	});

	return router;
}

function uriSchema() {
	return z
		.string()
		.trim()
		.min(1)
		.max(1024)
		.refine((value) => {
			if (value.endsWith("*")) return true;
			try {
				const url = new URL(value);
				return url.protocol === "https:" || url.protocol === "http:";
			} catch {
				return false;
			}
		}, "必须是合法的 http(s) 地址");
}

function adminClientView(client: AuthClient) {
	return {
		clientId: client.clientId,
		name: client.name,
		isPublic: client.isPublic,
		hasSecret: Boolean(client.secretHash),
		redirectUris: client.redirectUris,
		postLogoutRedirectUris: client.postLogoutRedirectUris,
		webOrigins: client.webOrigins,
		requirePkce: client.requirePkce,
		enabled: client.enabled,
		createdAt: client.createdAt,
		updatedAt: client.updatedAt,
	};
}
