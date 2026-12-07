import { createHash, randomBytes } from "node:crypto";
import { Router, type CookieOptions, type Request, type Response } from "express";
import type { ResultSetHeader, RowDataPacket } from "mysql2";
import type { PoolConnection } from "mysql2/promise";
import * as oidc from "openid-client";
import { z } from "zod";
import { resolveClientIp } from "./clientIp.js";
import { config } from "./config.js";
import { pool } from "./db.js";
import { recordUserDailyLogin } from "./knowledge/index.js";
import { loginGate } from "./loginThrottle.js";
import { registrationAvatarUrl, type RegistrationAvatarSource } from "./registrationAvatar.js";
import {
	createCommentSession, getCommentSettings, notifyNewCommentUser, OIDC_ONLY_COMMENT_PASSWORD,
	randomPresetAvatar, verifyCommentUserCredentials,
} from "./repository.js";

const FLOW_MINUTES = 10;
const API_PATH = "/api/auth/oidc";
const COMPLETE_PAGE = "/auth/oidc";

function publicUrl(value: string) {
	const url = new URL(value);
	const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
	if (url.protocol !== "https:" && !(process.env.NODE_ENV !== "production" && local && url.protocol === "http:")) {
		throw new Error("Blog OIDC URLs require HTTPS (HTTP is allowed on loopback in development)");
	}
	if (url.username || url.password || url.search || url.hash) throw new Error("Invalid Blog OIDC URL");
	return url;
}

function readOidcConfig() {
	const issuer = process.env.BLOG_OIDC_ISSUER?.trim();
	const clientId = process.env.BLOG_OIDC_CLIENT_ID?.trim();
	const secret = process.env.BLOG_OIDC_CLIENT_SECRET?.trim();
	if (!issuer && !clientId && !secret) return null;
	if (!issuer || !clientId || !secret) throw new Error("Set BLOG_OIDC_ISSUER, BLOG_OIDC_CLIENT_ID and BLOG_OIDC_CLIENT_SECRET together");
	const issuerUrl = publicUrl(issuer);
	if (Buffer.byteLength(issuerUrl.href) > 512) throw new Error("BLOG_OIDC_ISSUER is too long");
	const blogUrl = publicUrl(process.env.BLOG_OIDC_PUBLIC_ORIGIN?.trim() || config.clientOrigin.trim());
	if (blogUrl.pathname !== "/") throw new Error("BLOG_OIDC_PUBLIC_ORIGIN must be a single site origin");
	return { issuerUrl, blogUrl, clientId, secret };
}

export const blogOidcConfig = readOidcConfig();

export function oidcReturnPath(value: unknown, origin: URL) {
	if (typeof value !== "string" || value.length > 2000 || !/^\/(?!\/)/u.test(value) || /[\\\p{Cc}]/u.test(value)) return "/";
	const parsed = new URL(value, origin);
	const path = parsed.pathname;
	if (parsed.origin !== origin.origin || path.startsWith("//") || /^\/(?:api|oauth|dav|admin)(?:\/|$)/iu.test(path) || /^\/auth\/oidc\/?$/iu.test(path)) return "/";
	const target = path + parsed.search + parsed.hash;
	return target.length <= 2048 ? target : "/";
}

type VerifiedIdentity = {
	issuer: string;
	subject: string;
	nickname: string;
	email: string | null;
	avatar?: { url: string; source: RegistrationAvatarSource };
};
type OidcFlow = RowDataPacket & {
	state: string;
	nonce: string;
	pkce_verifier: string;
	return_to: string;
	verified_identity: VerifiedIdentity | string | null;
};
const completionInput = z.discriminatedUnion("action", [
	z.object({ action: z.literal("login") }),
	z.object({ action: z.literal("create") }),
	z.object({ action: z.literal("bind"), account: z.string().trim().min(1).max(190), password: z.string().min(1).max(200) }),
]);

class OidcLoginError extends Error {
	constructor(readonly status: number, message: string) { super(message); }
}

function browserKey(req: Request, cookieName: string) {
	const key = req.get("cookie")?.split(";").map((item) => item.trim()).find((item) => item.startsWith(`${cookieName}=`))?.slice(cookieName.length + 1);
	return key && /^[a-zA-Z0-9_-]{43}$/u.test(key) ? createHash("sha256").update(key).digest("hex") : null;
}

function throttle(res: Response, scope: string, ip: string, account: string) {
	const decision = loginGate.check(scope, ip, account);
	if (decision.allowed) return true;
	res.set("Retry-After", String(decision.retryAfterSeconds)).status(429).json({ error: "尝试次数过多，请稍后再试" });
	return false;
}

async function findFlow(browserHash: string, connection?: PoolConnection) {
	const [rows] = await (connection ?? pool).execute<OidcFlow[]>(
		`SELECT * FROM comment_oidc_flows WHERE browser_hash = ? AND expires_at > NOW()${connection ? " FOR UPDATE" : ""}`,
		[browserHash],
	);
	return rows[0];
}

function flowIdentity(flow: OidcFlow | undefined, issuer: string): VerifiedIdentity {
	const stored = flow?.verified_identity;
	const identity: VerifiedIdentity | null = typeof stored === "string" ? JSON.parse(stored) : stored ?? null;
	if (!identity || new URL(identity.issuer).href !== issuer) throw new OidcLoginError(400, "统一登录已失效，请重新登录");
	return identity;
}

function transientDatabaseConflict(error: unknown) {
	return typeof error === "object" && error !== null && "code" in error &&
		["ER_DUP_ENTRY", "ER_LOCK_DEADLOCK"].includes(String(error.code));
}

async function finishLogin(input: {
	browserHash: string;
	issuer: string;
	action: "login" | "create" | "bind";
	canCreate: boolean;
	credentials?: { id: number; passwordHash: string };
	ip: string;
}) {
	const connection = await pool.getConnection();
	try {
		await connection.beginTransaction();
		const flow = await findFlow(input.browserHash, connection);
		const identity = flowIdentity(flow, input.issuer);
		const returnTo = flow.return_to;
		const [links] = await connection.execute<RowDataPacket[]>(
			"SELECT user_id FROM comment_oidc_identities WHERE issuer = ? AND subject = ?", [identity.issuer, identity.subject],
		);
		let userId = links[0]?.user_id ?? input.credentials?.id;
		if (input.action === "bind" && userId !== undefined && Number(userId) !== input.credentials?.id) {
			throw new OidcLoginError(409, "这个统一账号已绑定其他博客账号");
		}
		let created = false;
		if (userId === undefined) {
			if (input.action === "login") {
				await connection.commit();
				return { returnTo, canCreate: input.canCreate };
			}
			if (!input.canCreate) throw new OidcLoginError(403, "当前无法创建博客资料，请检查注册设置和账号中心的邮箱验证状态");
			if (identity.email) {
				const [[previous]] = await connection.execute<RowDataPacket[]>("SELECT id FROM comment_users WHERE email = ?", [identity.email]);
				if (previous) throw new OidcLoginError(409, "该邮箱已有博客账号，请验证原账号后绑定");
			}
			const [result] = await connection.execute<ResultSetHeader>(
				"INSERT INTO comment_users (account, nickname, email, password_hash, avatar_url, avatar_source, registration_ip) VALUES (?, ?, ?, ?, ?, ?, ?)",
				[`sso_${randomBytes(12).toString("hex")}`, identity.nickname, identity.email, OIDC_ONLY_COMMENT_PASSWORD, identity.avatar?.url ?? randomPresetAvatar(), identity.avatar?.source ?? "preset", input.ip],
			);
			userId = result.insertId;
			created = true;
		}
		const [[user]] = await connection.execute<RowDataPacket[]>("SELECT * FROM comment_users WHERE id = ? FOR UPDATE", [userId]);
		if (!user || Number(user.is_active) === 0) throw new OidcLoginError(403, "此博客账号当前不可用");
		if (input.credentials && user.password_hash !== input.credentials.passwordHash) {
			throw new OidcLoginError(401, "账号凭据已变化，请重新验证");
		}
		if (!links[0]) {
			const [[existing]] = await connection.execute<RowDataPacket[]>("SELECT user_id FROM comment_oidc_identities WHERE user_id = ? FOR UPDATE", [userId]);
			if (existing) throw new OidcLoginError(409, "这个博客账号已绑定其他统一账号");
			await connection.execute("INSERT INTO comment_oidc_identities (user_id, issuer, subject) VALUES (?, ?, ?)", [userId, identity.issuer, identity.subject]);
		}
		const session = await createCommentSession(user, connection);
		await connection.execute("DELETE FROM comment_oidc_flows WHERE browser_hash = ?", [input.browserHash]);
		await connection.commit();
		if (created) notifyNewCommentUser(session.user);
		void recordUserDailyLogin(session.user.id).catch(() => undefined);
		return { ...session, returnTo };
	} catch (error) {
		await connection.rollback();
		throw error;
	} finally {
		connection.release();
	}
}

export function createCommentOidcRouter(settings: NonNullable<typeof blogOidcConfig>, getFeatures: () => Promise<{ loginEnabled: boolean; registrationEnabled: boolean }>) {
	const router = Router();
	const callback = new URL(`${API_PATH}/callback`, settings.blogUrl);
	const cookie: CookieOptions = { httpOnly: true, secure: callback.protocol === "https:", sameSite: "lax", path: "/" };
	const cookieName = cookie.secure ? "__Host-blog-oidc" : "blog-oidc-dev";
	let discovery: Promise<oidc.Configuration> | undefined;
	function client() {
		return discovery ??= oidc.discovery(settings.issuerUrl, settings.clientId, {}, oidc.ClientSecretBasic(settings.secret), {
			execute: settings.issuerUrl.protocol === "http:" ? [oidc.allowInsecureRequests, oidc.enableNonRepudiationChecks] : [oidc.enableNonRepudiationChecks],
		}).catch((error: unknown) => {
			discovery = undefined;
			throw error;
		});
	}

	router.use((_req, res, next) => {
		res.set({ "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" });
		next();
	});

	router.get("/start", async (req, res) => {
		const returnTo = oidcReturnPath(req.query.returnTo, settings.blogUrl);
		const features = await getFeatures();
		if (!features.loginEnabled) return res.redirect(303, `${COMPLETE_PAGE}?error=disabled`);
		const ip = resolveClientIp(req);
		if (!throttle(res, "oidc-start", ip, "login")) return;
		loginGate.fail("oidc-start", ip, "login");
		const key = randomBytes(32).toString("base64url");
		const browserHash = createHash("sha256").update(key).digest("hex");
		const state = oidc.randomState();
		const nonce = oidc.randomNonce();
		const verifier = oidc.randomPKCECodeVerifier();
		const challenge = await oidc.calculatePKCECodeChallenge(verifier);
		let authorization: URL;
		try {
			const registration = req.query.intent === "register" && features.registrationEnabled && (await getCommentSettings()).commentRegistrationEnabled;
			authorization = oidc.buildAuthorizationUrl(await client(), {
				redirect_uri: callback.href, scope: "openid profile email", state, nonce,
				code_challenge: challenge, code_challenge_method: "S256",
				...(registration ? { prompt: "create" } : {}),
			});
		} catch {
			console.warn("[blog-oidc] Identity provider authorization endpoint unavailable");
			return res.redirect(303, `${COMPLETE_PAGE}?error=unavailable`);
		}
		await pool.execute("DELETE FROM comment_oidc_flows WHERE expires_at <= NOW() LIMIT 100");
		await pool.execute(
			`INSERT INTO comment_oidc_flows (browser_hash, state, nonce, pkce_verifier, return_to, expires_at)
			 VALUES (?, ?, ?, ?, ?, DATE_ADD(NOW(), INTERVAL ${FLOW_MINUTES} MINUTE))`,
			[browserHash, state, nonce, verifier, returnTo],
		);
		res.cookie(cookieName, key, { ...cookie, maxAge: FLOW_MINUTES * 60_000 }).redirect(303, authorization.href);
	});

	router.get("/callback", async (req, res) => {
		const browserHash = browserKey(req, cookieName);
		const state = req.query.state;
		if (!browserHash || typeof state !== "string" || state.length > 128) return res.redirect(303, `${COMPLETE_PAGE}?error=expired`);
		const [claimed] = await pool.execute<ResultSetHeader>(
			"UPDATE comment_oidc_flows SET callback_used = TRUE WHERE browser_hash = ? AND state = ? AND callback_used = FALSE AND expires_at > NOW()",
			[browserHash, state],
		);
		if (!claimed.affectedRows) return res.redirect(303, `${COMPLETE_PAGE}?error=expired`);
		const flow = await findFlow(browserHash);
		if (!flow) return res.redirect(303, `${COMPLETE_PAGE}?error=expired`);
		const url = new URL(callback);
		url.search = req.originalUrl.slice(req.originalUrl.indexOf("?") + 1);
		let claims: oidc.IDToken | undefined;
		try {
			const tokens = await oidc.authorizationCodeGrant(await client(), url, {
				pkceCodeVerifier: flow.pkce_verifier, expectedState: flow.state, expectedNonce: flow.nonce, idTokenExpected: true,
			});
			claims = tokens.claims();
		} catch {
			return res.redirect(303, `${COMPLETE_PAGE}?error=verification`);
		}
		if (!claims || !/^[\x21-\x7e]{1,255}$/u.test(claims.sub)) return res.redirect(303, `${COMPLETE_PAGE}?error=verification`);
		const normalizedEmail = typeof claims.email === "string" && claims.email_verified === true
			? z.string().email().max(190).safeParse(claims.email.trim().toLowerCase()) : null;
		const displayName = [claims.nickname, claims.name, claims.preferred_username].find((value): value is string => typeof value === "string" && value.trim().length > 0);
		const nickname = Array.from(displayName?.replace(/\p{Cc}/gu, "").trim() || "统一账号用户").slice(0, 120).join("");
		const identity: VerifiedIdentity = { issuer: claims.iss, subject: claims.sub, nickname, email: normalizedEmail?.success ? normalizedEmail.data : null };
		const source = claims.jayson_avatar_source;
		const picture = typeof claims.picture === "string" && /^https?:\/\//u.test(claims.picture)
			? registrationAvatarUrl(claims.picture, settings.blogUrl) : null;
		if (picture && (source === "preset" || source === "upload")) identity.avatar = { url: picture, source };
		await pool.execute("UPDATE comment_oidc_flows SET verified_identity = ? WHERE browser_hash = ?", [JSON.stringify(identity), browserHash]);
		res.redirect(303, COMPLETE_PAGE);
	});

	router.post("/complete", async (req, res, next) => {
		if (req.get("origin") !== settings.blogUrl.origin) return res.status(403).json({ error: "来源校验失败" });
		const browserHash = browserKey(req, cookieName);
		if (!browserHash) return res.status(400).json({ error: "统一登录已失效，请重新登录" });
		const input = completionInput.parse(req.body);
		const issuer = settings.issuerUrl.href;
		try {
			const [flow, features] = await Promise.all([findFlow(browserHash), getFeatures()]);
			const identity = flowIdentity(flow, issuer);
			if (!features.loginEnabled) throw new OidcLoginError(403, "用户登录功能未开启");
			const ip = resolveClientIp(req);
			let credentials: { id: number; passwordHash: string } | undefined;
			if (input.action === "bind") {
				if (!throttle(res, "password", ip, input.account)) return;
				credentials = await verifyCommentUserCredentials(input.account, input.password) ?? undefined;
				if (!credentials) {
					loginGate.fail("password", ip, input.account);
					throw new OidcLoginError(401, "博客账号或密码错误");
				}
				loginGate.succeed("password", ip, input.account);
			}
			const registration = features.registrationEnabled && input.action !== "bind" ? await getCommentSettings() : null;
			const canCreate = Boolean(registration?.commentRegistrationEnabled && (!registration.emailRegistrationEnabled || identity.email));
			const args = { browserHash, issuer, action: input.action, credentials, canCreate, ip };
			const result = await finishLogin(args).catch((error: unknown) => {
				if (transientDatabaseConflict(error)) return finishLogin(args);
				throw error;
			});
			if ("token" in result) res.clearCookie(cookieName, cookie);
			res.json(result);
		} catch (error) {
			if (error instanceof OidcLoginError) return res.status(error.status).json({ error: error.message });
			if (transientDatabaseConflict(error)) return res.status(409).json({ error: "账号绑定或创建发生冲突，请重试" });
			next(error);
		}
	});
	return router;
}
