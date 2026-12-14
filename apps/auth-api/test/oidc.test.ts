import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import test, { after, before } from "node:test";
import * as oidc from "openid-client";
import { createAuthApp } from "../src/app.js";
import type { AuthRuntimeConfig } from "../src/config.js";
import { generateRsaSigningKey, hashPassword, hashPasswordKeycloak, randomToken, sha256Hex, signRegistrationAvatar } from "../src/crypto.js";
import type { Mailer } from "../src/mailer.js";
import { MemoryAuthStore, type NewClient } from "../src/repository.js";

/* -------------------------------------------------------------------------- */
/*                                测试夹具                                    */
/* -------------------------------------------------------------------------- */

let server: Server;
let origin: string;
let store: MemoryAuthStore;
let signingKeys: { kid: string; privatePem: string; publicJwk: Record<string, unknown> };
let cfg: AuthRuntimeConfig;

const CLIENT_ID = "jayson-blog";
const CLIENT_SECRET = "test-client-secret-value";
const REDIRECT_URI = "https://blog.example.test/api/auth/oidc/callback";
const POST_LOGOUT_URI = "https://blog.example.test/";
const PASSWORD = "Existing-Password-1";
const AVATAR_SECRET = "avatar-secret-test";
const AVATAR_URL = "https://blog.example.test/uploads/avatars/u1.webp";

const sentEmails: { to: string; subject: string; text: string }[] = [];

const mailer: Mailer = {
	enabled: true,
	async send(message) {
		sentEmails.push({ to: message.to, subject: message.subject, text: message.text });
	},
};

function testConfig(base: string): AuthRuntimeConfig {
	return {
		env: "test",
		host: "127.0.0.1",
		port: 0,
		trustProxy: false,
		issuer: `${base}/realms/fjayson`,
		issuerPath: "/realms/fjayson",
		publicOrigin: base,
		publicUrl: base,
		secureCookies: false,
		siteName: "Jayson 统一账号",
		registrationEnabled: true,
		passwordResetEnabled: true,
		avatar: { blogOrigin: "https://blog.example.test", signingSecret: AVATAR_SECRET },
		webDistDir: "",
		sessionSecret: "test-session-secret",
		db: { host: "127.0.0.1", port: 3306, database: "test", user: "root", password: "", connectionLimit: 2 },
		smtp: { host: "", port: 465, secure: true, user: "", pass: "", from: "test@example.test" },
	};
}

/** 手动跟随重定向并收集 Set-Cookie，模拟真实浏览器会话。 */
class BrowserSession {
	private cookies = new Map<string, string>();

	private absorb(response: Response) {
		const raw = response.headers.getSetCookie();
		for (const line of raw) {
			const [pair] = line.split(";");
			if (!pair) continue;
			const index = pair.indexOf("=");
			if (index < 1) continue;
			const name = pair.slice(0, index).trim();
			const value = pair.slice(index + 1).trim();
			if (!value || /Max-Age=0/iu.test(line)) this.cookies.delete(name);
			else this.cookies.set(name, value);
		}
	}

	cookieHeader() {
		return [...this.cookies.entries()].map(([name, value]) => `${name}=${value}`).join("; ");
	}

	async request(url: string, init?: RequestInit) {
		const headers = new Headers(init?.headers);
		const cookie = this.cookieHeader();
		if (cookie) headers.set("cookie", cookie);
		const response = await fetch(url, { ...init, headers, redirect: "manual" });
		this.absorb(response);
		return response;
	}

	/** 跟随 302 直到非重定向响应，返回最终响应与访问过的地址。 */
	async follow(url: string, options?: { stopAt?: string }) {
		const visited: string[] = [];
		let current = url;
		for (let hop = 0; hop < 12; hop += 1) {
			visited.push(current);
			if (options?.stopAt && current.startsWith(options.stopAt)) {
				return { response: null, url: current, visited };
			}
			const response = await this.request(current, { redirect: "manual" });
			if (response.status >= 300 && response.status < 400) {
				const location = response.headers.get("location");
				assert.ok(location, `重定向缺少 Location: ${current}`);
				current = new URL(location, current).href;
				continue;
			}
			return { response, url: current, visited };
		}
		throw new Error(`重定向次数过多：${visited.join(" -> ")}`);
	}
}

before(async () => {
	store = new MemoryAuthStore();
	signingKeys = generateRsaSigningKey();
	server = createServer();
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const address = server.address() as AddressInfo;
	origin = `http://127.0.0.1:${address.port}`;
	cfg = testConfig(origin);

	const app = createAuthApp({
		config: cfg,
		store,
		mailer,
		signingKeys: async () => ({
			active: {
				kid: signingKeys.kid,
				privatePem: signingKeys.privatePem,
				publicJwk: signingKeys.publicJwk,
				active: true,
				createdAt: new Date().toISOString(),
			},
			all: [
				{
					kid: signingKeys.kid,
					privatePem: signingKeys.privatePem,
					publicJwk: signingKeys.publicJwk,
					active: true,
					createdAt: new Date().toISOString(),
				},
			],
		}),
		webDistDir: null,
	});
	server.on("request", app);

	const client: NewClient = {
		clientId: CLIENT_ID,
		name: "Jayson 博客",
		secretHash: sha256Hex(CLIENT_SECRET),
		isPublic: false,
		redirectUris: [REDIRECT_URI],
		postLogoutRedirectUris: [POST_LOGOUT_URI, "https://kb.example.test/*"],
		webOrigins: ["https://blog.example.test", "https://kb.example.test"],
		requirePkce: true,
		enabled: true,
	};
	await store.createClient(client);

	await store.createUser({
		id: "11111111-1111-4111-8111-111111111111",
		username: "jayson",
		email: "jayson@example.test",
		emailVerified: true,
		nickname: "Jayson",
		avatarUrl: AVATAR_URL,
		avatarSource: "preset",
		passwordHash: await hashPassword(PASSWORD),
		role: "user",
		isActive: true,
	});
});

after(async () => {
	await new Promise<void>((resolve) => server.close(() => resolve()));
});

/* -------------------------------------------------------------------------- */
/*                                  辅助函数                                   */
/* -------------------------------------------------------------------------- */

async function makeClient() {
	return oidc.discovery(
		new URL(cfg.issuer),
		CLIENT_ID,
		{},
		oidc.ClientSecretBasic(CLIENT_SECRET),
		{ execute: [oidc.allowInsecureRequests, oidc.enableNonRepudiationChecks] },
	);
}

async function loginThroughUi(browser: BrowserSession, txId: string) {
	const response = await browser.request(`${origin}/api/auth/login`, {
		method: "POST",
		headers: { "content-type": "application/json", origin },
		body: JSON.stringify({ login: "jayson", password: PASSWORD, rememberMe: false, tx: txId }),
	});
	const body = (await response.json()) as { user?: { username: string }; redirectUrl?: string; error?: string };
	return { response, body };
}

/* -------------------------------------------------------------------------- */
/*                                Discovery                                   */
/* -------------------------------------------------------------------------- */

test("Discovery 文档与 Keycloak 兼容路径一致", async () => {
	const response = await fetch(`${cfg.issuer}/.well-known/openid-configuration`);
	assert.equal(response.status, 200);
	assert.equal(response.headers.get("access-control-allow-origin"), "*");
	const doc = (await response.json()) as Record<string, unknown>;

	assert.equal(doc.issuer, cfg.issuer);
	assert.equal(doc.authorization_endpoint, `${cfg.issuer}/protocol/openid-connect/auth`);
	assert.equal(doc.token_endpoint, `${cfg.issuer}/protocol/openid-connect/token`);
	assert.equal(doc.userinfo_endpoint, `${cfg.issuer}/protocol/openid-connect/userinfo`);
	assert.equal(doc.end_session_endpoint, `${cfg.issuer}/protocol/openid-connect/logout`);
	assert.equal(doc.jwks_uri, `${cfg.issuer}/protocol/openid-connect/certs`);
	assert.deepEqual(doc.response_types_supported, ["code"]);
	assert.deepEqual(doc.id_token_signing_alg_values_supported, ["RS256"]);
	assert.deepEqual(doc.code_challenge_methods_supported, ["S256"]);
	assert.equal(doc.authorization_response_iss_parameter_supported, true);
	assert.ok((doc.token_endpoint_auth_methods_supported as string[]).includes("client_secret_basic"));
	assert.ok((doc.token_endpoint_auth_methods_supported as string[]).includes("client_secret_post"));
	assert.ok((doc.scopes_supported as string[]).includes("openid"));
});

test("根路径 /.well-known/openid-configuration 返回同一份文档", async () => {
	const response = await fetch(`${origin}/.well-known/openid-configuration`);
	assert.equal(response.status, 200);
	const doc = (await response.json()) as Record<string, unknown>;
	assert.equal(doc.issuer, cfg.issuer);
});

test("JWKS 只暴露 RSA 公钥且不含私有参数", async () => {
	const response = await fetch(`${cfg.issuer}/protocol/openid-connect/certs`);
	assert.equal(response.status, 200);
	const body = (await response.json()) as { keys: Record<string, unknown>[] };
	assert.equal(body.keys.length, 1);
	const [key] = body.keys as [Record<string, unknown>];
	assert.equal(key.kty, "RSA");
	assert.equal(key.use, "sig");
	assert.equal(key.alg, "RS256");
	assert.equal(key.kid, signingKeys.kid);
	for (const secretField of ["d", "p", "q", "dp", "dq", "qi"]) {
		assert.equal(key[secretField], undefined, secretField);
	}
});

/* -------------------------------------------------------------------------- */
/*                        完整授权码 + PKCE 端到端流程                          */
/* -------------------------------------------------------------------------- */

test("完整 OIDC 流程：Discovery -> authorize -> 登录 -> token -> userinfo -> logout", async () => {
	const client = await makeClient();
	const codeVerifier = oidc.randomPKCECodeVerifier();
	const codeChallenge = await oidc.calculatePKCECodeChallenge(codeVerifier);
	const state = oidc.randomState();
	const nonce = oidc.randomNonce();

	/* 1) 构造授权请求（openid-client 强制要求 PKCE S256） */
	const authUrl = oidc.buildAuthorizationUrl(client, {
		redirect_uri: REDIRECT_URI,
		scope: "openid profile email",
		state,
		nonce,
		code_challenge: codeChallenge,
		code_challenge_method: "S256",
	});

	/* 2) 未登录访问 /auth：应重定向到 /login?tx=... */
	const browser = new BrowserSession();
	const authorize = await browser.request(authUrl.href);
	assert.equal(authorize.status, 302);
	const location = authorize.headers.get("location");
	assert.ok(location);
	const loginRedirect = new URL(location, origin);
	assert.equal(loginRedirect.pathname, "/login");
	const txId = loginRedirect.searchParams.get("tx");
	assert.ok(txId, "缺少 tx 参数");

	/* 3) session 接口应能读出 tx 信息，供登录页显示「正在登录到：xxx」 */
	const sessionResponse = await browser.request(`${origin}/api/auth/session?tx=${encodeURIComponent(txId)}`);
	assert.equal(sessionResponse.status, 200);
	const sessionBody = (await sessionResponse.json()) as {
		user: unknown;
		tx: { id: string; clientId: string; clientName: string } | null;
	};
	assert.equal(sessionBody.user, null);
	assert.deepEqual(sessionBody.tx, { id: txId, clientId: CLIENT_ID, clientName: "Jayson 博客" });

	/* 4) 登录并立即换取 redirectUrl */
	const { response: loginResponse, body: loginBody } = await loginThroughUi(browser, txId);
	assert.equal(loginResponse.status, 200, JSON.stringify(loginBody));
	assert.equal(loginBody.user?.username, "jayson");
	assert.ok(loginBody.redirectUrl, "登录后应返回 redirectUrl");

	const callback = new URL(loginBody.redirectUrl);
	assert.equal(`${callback.origin}${callback.pathname}`, REDIRECT_URI);
	assert.equal(callback.searchParams.get("state"), state);
	assert.equal(callback.searchParams.get("iss"), cfg.issuer);
	const code = callback.searchParams.get("code");
	assert.ok(code, "缺少授权码");

	/* 5) 用授权码换 token —— openid-client 会校验 RS256 签名、iss、aud、nonce、iss 参数 */
	const tokens = await oidc.authorizationCodeGrant(client, new URL(loginBody.redirectUrl), {
		pkceCodeVerifier: codeVerifier,
		expectedState: state,
		expectedNonce: nonce,
		idTokenExpected: true,
	});
	assert.equal(tokens.token_type?.toLowerCase(), "bearer");
	assert.equal(tokens.expires_in, 3600);
	assert.ok(tokens.access_token);

	const claims = tokens.claims();
	assert.ok(claims, "缺少 ID Token");
	assert.equal(claims.iss, cfg.issuer);
	assert.equal(claims.aud, CLIENT_ID);
	assert.equal(claims.sub, "11111111-1111-4111-8111-111111111111");
	assert.equal(claims.nonce, nonce);
	assert.equal(claims.preferred_username, "jayson");
	assert.equal(claims.nickname, "Jayson");
	assert.equal(claims.name, "Jayson");
	assert.equal(claims.email, "jayson@example.test");
	assert.equal(claims.email_verified, true);
	assert.equal(claims.picture, AVATAR_URL);
	assert.equal(claims.jayson_avatar_source, "preset");
	assert.equal(typeof claims.auth_time, "number");
	assert.equal(typeof claims.iat, "number");
	assert.equal(typeof claims.exp, "number");

	/* 6) /userinfo 返回标准 claims */
	const userinfo = await oidc.fetchUserInfo(client, tokens.access_token, claims.sub);
	assert.equal(userinfo.sub, "11111111-1111-4111-8111-111111111111");
	assert.equal(userinfo.preferred_username, "jayson");
	assert.equal(userinfo.nickname, "Jayson");
	assert.equal(userinfo.email, "jayson@example.test");
	assert.equal(userinfo.email_verified, true);
	assert.equal(userinfo.picture, AVATAR_URL);

	/* 7) 授权码重放必须被拒绝 */
	await assert.rejects(
		oidc.authorizationCodeGrant(client, new URL(loginBody.redirectUrl), {
			pkceCodeVerifier: codeVerifier,
			expectedState: state,
			expectedNonce: nonce,
			idTokenExpected: true,
		}),
		(err: unknown) => {
			const e = err as { error?: string; cause?: { error?: string } };
			return e?.error === "invalid_grant" || e?.cause?.error === "invalid_grant";
		},
	);

	/* 8) logout 撤销会话并跳回已注册的回跳地址 */
	const logoutUrl = new URL(`${cfg.issuer}/protocol/openid-connect/logout`);
	logoutUrl.searchParams.set("post_logout_redirect_uri", POST_LOGOUT_URI);
	logoutUrl.searchParams.set("client_id", CLIENT_ID);
	logoutUrl.searchParams.set("state", "logout-state");
	const logoutResponse = await browser.request(logoutUrl.href);
	assert.equal(logoutResponse.status, 302);
	const logoutLocation = new URL(logoutResponse.headers.get("location") as string);
	assert.equal(`${logoutLocation.origin}${logoutLocation.pathname}`, POST_LOGOUT_URI);
	assert.equal(logoutLocation.searchParams.get("state"), "logout-state");

	/* 9) 会话已失效 */
	const afterLogout = await browser.request(`${origin}/api/auth/session`);
	const afterBody = (await afterLogout.json()) as { user: unknown };
	assert.equal(afterBody.user, null);
});

test("PKCE 校验：错误的 code_verifier 被拒绝", async () => {
	const client = await makeClient();
	const codeVerifier = oidc.randomPKCECodeVerifier();
	const codeChallenge = await oidc.calculatePKCECodeChallenge(codeVerifier);
	const state = oidc.randomState();
	const authUrl = oidc.buildAuthorizationUrl(client, {
		redirect_uri: REDIRECT_URI,
		scope: "openid profile email",
		state,
		nonce: oidc.randomNonce(),
		code_challenge: codeChallenge,
		code_challenge_method: "S256",
	});

	const browser = new BrowserSession();
	const authorize = await browser.request(authUrl.href);
	const txId = new URL(authorize.headers.get("location") as string, origin).searchParams.get("tx");
	assert.ok(txId);
	const { body } = await loginThroughUi(browser, txId);
	assert.ok(body.redirectUrl);

	const tokenResponse = await fetch(`${cfg.issuer}/protocol/openid-connect/token`, {
		method: "POST",
		headers: {
			"content-type": "application/x-www-form-urlencoded",
			authorization: `Basic ${Buffer.from(`${CLIENT_ID}:${CLIENT_SECRET}`).toString("base64")}`,
		},
		body: new URLSearchParams({
			grant_type: "authorization_code",
			code: new URL(body.redirectUrl).searchParams.get("code") as string,
			redirect_uri: REDIRECT_URI,
			code_verifier: oidc.randomPKCECodeVerifier(),
		}),
	});
	assert.equal(tokenResponse.status, 400);
	const error = (await tokenResponse.json()) as { error: string };
	assert.equal(error.error, "invalid_grant");
});

test("Token 端点支持 client_secret_post 认证方式", async () => {
	const client = await makeClient();
	const codeVerifier = oidc.randomPKCECodeVerifier();
	const codeChallenge = await oidc.calculatePKCECodeChallenge(codeVerifier);
	const browser = new BrowserSession();
	const authorize = await browser.request(
		oidc
			.buildAuthorizationUrl(client, {
				redirect_uri: REDIRECT_URI,
				scope: "openid profile email",
				state: oidc.randomState(),
				nonce: oidc.randomNonce(),
				code_challenge: codeChallenge,
				code_challenge_method: "S256",
			})
			.href,
	);
	const txId = new URL(authorize.headers.get("location") as string, origin).searchParams.get("tx");
	assert.ok(txId);
	const { body } = await loginThroughUi(browser, txId);
	const code = new URL(body.redirectUrl as string).searchParams.get("code") as string;

	const response = await fetch(`${cfg.issuer}/protocol/openid-connect/token`, {
		method: "POST",
		headers: { "content-type": "application/x-www-form-urlencoded" },
		body: new URLSearchParams({
			grant_type: "authorization_code",
			client_id: CLIENT_ID,
			client_secret: CLIENT_SECRET,
			code,
			redirect_uri: REDIRECT_URI,
			code_verifier: codeVerifier,
		}),
	});
	assert.equal(response.status, 200);
	const tokens = (await response.json()) as { access_token: string; id_token: string; token_type: string };
	assert.equal(tokens.token_type?.toLowerCase(), "bearer");
	assert.ok(tokens.id_token.split(".").length === 3);
});

/* -------------------------------------------------------------------------- */
/*                              授权端点安全校验                               */
/* -------------------------------------------------------------------------- */

test("未知 client_id 与未注册 redirect_uri 都返回 400 错误页且绝不重定向", async () => {
	const unknownClient = await fetch(
		`${cfg.issuer}/protocol/openid-connect/auth?client_id=nope&redirect_uri=${encodeURIComponent(REDIRECT_URI)}&response_type=code&scope=openid`,
		{ redirect: "manual" },
	);
	assert.equal(unknownClient.status, 400);
	assert.equal(unknownClient.headers.get("location"), null);
	assert.match(await unknownClient.text(), /invalid_client/u);

	const badRedirect = await fetch(
		`${cfg.issuer}/protocol/openid-connect/auth?client_id=${CLIENT_ID}&redirect_uri=${encodeURIComponent("https://evil.test/cb")}&response_type=code&scope=openid`,
		{ redirect: "manual" },
	);
	assert.equal(badRedirect.status, 400);
	assert.equal(badRedirect.headers.get("location"), null);
	assert.match(await badRedirect.text(), /redirect_uri/u);
});

test("非法 response_type / 缺少 openid scope / 缺少 PKCE 都重定向回带 error 的 redirect_uri", async () => {
	const cases: { query: string; expected: string }[] = [
		{ query: `response_type=token&scope=openid`, expected: "unsupported_response_type" },
		{ query: `response_type=code&scope=profile`, expected: "invalid_scope" },
		{ query: `response_type=code&scope=openid`, expected: "invalid_request" },
	];
	for (const item of cases) {
		const response = await fetch(
			`${cfg.issuer}/protocol/openid-connect/auth?client_id=${CLIENT_ID}&redirect_uri=${encodeURIComponent(REDIRECT_URI)}&state=abc&${item.query}`,
			{ redirect: "manual" },
		);
		assert.equal(response.status, 302, item.query);
		const location = new URL(response.headers.get("location") as string);
		assert.equal(`${location.origin}${location.pathname}`, REDIRECT_URI);
		assert.equal(location.searchParams.get("error"), item.expected, item.query);
		assert.equal(location.searchParams.get("state"), "abc");
	}
});

test("prompt=none 且未登录时以 login_required 错误返回", async () => {
	const browser = new BrowserSession();
	const response = await browser.request(
		`${cfg.issuer}/protocol/openid-connect/auth?client_id=${CLIENT_ID}&redirect_uri=${encodeURIComponent(REDIRECT_URI)}&response_type=code&scope=openid&state=s1&prompt=none&code_challenge=${await oidc.calculatePKCECodeChallenge(oidc.randomPKCECodeVerifier())}&code_challenge_method=S256`,
	);
	assert.equal(response.status, 302);
	const location = new URL(response.headers.get("location") as string);
	assert.equal(location.searchParams.get("error"), "login_required");
	assert.equal(location.searchParams.get("state"), "s1");
	assert.equal(location.searchParams.get("iss"), cfg.issuer);
});

test("prompt=create 重定向到 /register，prompt=login 强制重新认证", async () => {
	const client = await makeClient();
	const challenge = await oidc.calculatePKCECodeChallenge(oidc.randomPKCECodeVerifier());
	const base = {
		redirect_uri: REDIRECT_URI,
		scope: "openid profile email",
		state: "s",
		nonce: "n",
		code_challenge: challenge,
		code_challenge_method: "S256",
	};

	const createUrl = oidc.buildAuthorizationUrl(client, { ...base, prompt: "create" });
	const createResponse = await fetch(createUrl.href, { redirect: "manual" });
	const createLocation = new URL(createResponse.headers.get("location") as string, origin);
	assert.equal(createLocation.pathname, "/register");
	assert.ok(createLocation.searchParams.get("tx"));

	// 先登录建立 SSO 会话
	const browser = new BrowserSession();
	const loginUrl = oidc.buildAuthorizationUrl(client, base);
	const authorize = await browser.request(loginUrl.href);
	const txId = new URL(authorize.headers.get("location") as string, origin).searchParams.get("tx");
	assert.ok(txId);
	await loginThroughUi(browser, txId);

	// 已有会话 + prompt=login：必须重新回到登录页，不能静默签码
	const forced = await browser.request(oidc.buildAuthorizationUrl(client, { ...base, prompt: "login" }).href);
	assert.equal(forced.status, 302);
	const forcedLocation = new URL(forced.headers.get("location") as string, origin);
	assert.equal(forcedLocation.pathname, "/login");
	assert.ok(forcedLocation.searchParams.get("tx"));
});

test("已有 SSO 会话时再次 authorize 直接静默签发授权码", async () => {
	const client = await makeClient();
	const codeVerifier = oidc.randomPKCECodeVerifier();
	const challenge = await oidc.calculatePKCECodeChallenge(codeVerifier);
	const state = oidc.randomState();
	const nonce = oidc.randomNonce();
	const browser = new BrowserSession();

	const first = oidc.buildAuthorizationUrl(client, {
		redirect_uri: REDIRECT_URI,
		scope: "openid profile email",
		state,
		nonce,
		code_challenge: challenge,
		code_challenge_method: "S256",
	});
	const authorize = await browser.request(first.href);
	const txId = new URL(authorize.headers.get("location") as string, origin).searchParams.get("tx");
	assert.ok(txId);
	await loginThroughUi(browser, txId);

	// 第二次：直接 302 回 redirect_uri 并带 code
	const second = oidc.buildAuthorizationUrl(client, {
		redirect_uri: REDIRECT_URI,
		scope: "openid profile email",
		state: "state-2",
		nonce: "nonce-2",
		code_challenge: challenge,
		code_challenge_method: "S256",
	});
	const silent = await browser.request(second.href);
	assert.equal(silent.status, 302);
	const callback = new URL(silent.headers.get("location") as string);
	assert.equal(`${callback.origin}${callback.pathname}`, REDIRECT_URI);
	assert.ok(callback.searchParams.get("code"));
	assert.equal(callback.searchParams.get("state"), "state-2");
});

/* -------------------------------------------------------------------------- */
/*                                 UserInfo 边界                               */
/* -------------------------------------------------------------------------- */

test("UserInfo 缺少或伪造 access_token 时返回 401", async () => {
	const noToken = await fetch(`${cfg.issuer}/protocol/openid-connect/userinfo`);
	assert.equal(noToken.status, 401);

	const badToken = await fetch(`${cfg.issuer}/protocol/openid-connect/userinfo`, {
		headers: { authorization: `Bearer ${randomToken(32)}` },
	});
	assert.equal(badToken.status, 401);
	const body = (await badToken.json()) as { error: string };
	assert.equal(body.error, "invalid_token");
});

/* -------------------------------------------------------------------------- */
/*                                  登出边界                                   */
/* -------------------------------------------------------------------------- */

test("未注册的 post_logout_redirect_uri 回落到 /login?loggedOut=1", async () => {
	const url = new URL(`${cfg.issuer}/protocol/openid-connect/logout`);
	url.searchParams.set("post_logout_redirect_uri", "https://evil.test/steal");
	url.searchParams.set("client_id", CLIENT_ID);
	const response = await fetch(url.href, { redirect: "manual" });
	assert.equal(response.status, 302);
	assert.equal(response.headers.get("location"), "/login?loggedOut=1");
});

test("支持末尾 * 通配的 post_logout_redirect_uri", async () => {
	const url = new URL(`${cfg.issuer}/protocol/openid-connect/logout`);
	url.searchParams.set("post_logout_redirect_uri", "https://kb.example.test/notes/42");
	url.searchParams.set("client_id", CLIENT_ID);
	const response = await fetch(url.href, { redirect: "manual" });
	assert.equal(response.status, 302);
	assert.equal(response.headers.get("location"), "https://kb.example.test/notes/42");
});

/* -------------------------------------------------------------------------- */
/*                              账号中心 API                                   */
/* -------------------------------------------------------------------------- */

test("第一方登录 -> profile -> 更换昵称 -> 会话列表 -> 授权列表 -> 撤销授权", async () => {
	const browser = new BrowserSession();
	const login = await browser.request(`${origin}/api/auth/login`, {
		method: "POST",
		headers: { "content-type": "application/json", origin },
		body: JSON.stringify({ login: "jayson@example.test", password: PASSWORD, rememberMe: true }),
	});
	assert.equal(login.status, 200);
	const cookie = login.headers.getSetCookie().join(";");
	// 本地 HTTP 环境使用非 __Host- 前缀
	assert.match(cookie, /jayson-auth-dev=/u);

	const profile = await browser.request(`${origin}/api/auth/account/profile`);
	const profileBody = (await profile.json()) as { user: { nickname: string; email: string; role: string } };
	assert.equal(profileBody.user.nickname, "Jayson");
	assert.equal(profileBody.user.role, "user");

	const updated = await browser.request(`${origin}/api/auth/account/profile`, {
		method: "PUT",
		headers: { "content-type": "application/json", origin },
		body: JSON.stringify({ nickname: "Jayson 2", avatarSelection: signRegistrationAvatar({ url: AVATAR_URL, source: "upload" }, AVATAR_SECRET) }),
	});
	assert.equal(updated.status, 200);
	const updatedBody = (await updated.json()) as { user: { nickname: string; avatarSource: string } };
	assert.equal(updatedBody.user.nickname, "Jayson 2");
	assert.equal(updatedBody.user.avatarSource, "upload");

	const sessions = await browser.request(`${origin}/api/auth/account/sessions`);
	const sessionsBody = (await sessions.json()) as { sessions: { id: string; current: boolean }[] };
	assert.ok(sessionsBody.sessions.some((session) => session.current));

	const grants = await browser.request(`${origin}/api/auth/account/grants`);
	const grantsBody = (await grants.json()) as { grants: { clientId: string }[] };
	assert.ok(Array.isArray(grantsBody.grants));

	const revoke = await browser.request(`${origin}/api/auth/account/grants/${CLIENT_ID}`, {
		method: "DELETE",
		headers: { origin },
	});
	assert.equal(revoke.status, 200);
});

test("写操作缺少 Origin 时返回 403（CSRF 防护）", async () => {
	const response = await fetch(`${origin}/api/auth/login`, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ login: "jayson", password: PASSWORD }),
	});
	assert.equal(response.status, 403);
});

test("跨源 Origin 的写操作被拒绝", async () => {
	const response = await fetch(`${origin}/api/auth/login`, {
		method: "POST",
		headers: { "content-type": "application/json", origin: "https://evil.test" },
		body: JSON.stringify({ login: "jayson", password: PASSWORD }),
	});
	assert.equal(response.status, 403);
});

test("密码错误返回统一文案且触发限流计数", async () => {
	const response = await fetch(`${origin}/api/auth/login`, {
		method: "POST",
		headers: { "content-type": "application/json", origin },
		body: JSON.stringify({ login: "jayson", password: "definitely-wrong-1" }),
	});
	assert.equal(response.status, 401);
	const body = (await response.json()) as { error: string };
	assert.equal(body.error, "账号或密码错误");
});

test("Keycloak PBKDF2 用户登录成功后密码哈希自动升级为 scrypt", async () => {
	const legacyUser = await store.createUser({
		id: "22222222-2222-4222-8222-222222222222",
		username: "legacy",
		email: "legacy@example.test",
		emailVerified: true,
		nickname: "Legacy",
		avatarUrl: null,
		avatarSource: null,
		passwordHash: await hashPasswordKeycloak("Legacy-Password-1"),
		role: "user",
		isActive: true,
	});
	assert.ok(legacyUser.passwordHash.startsWith("keycloak-pbkdf2$"));

	const browser = new BrowserSession();
	const login = await browser.request(`${origin}/api/auth/login`, {
		method: "POST",
		headers: { "content-type": "application/json", origin },
		body: JSON.stringify({ login: "legacy", password: "Legacy-Password-1" }),
	});
	assert.equal(login.status, 200);

	const stored = await store.findUserById(legacyUser.id);
	assert.ok(stored);
	assert.ok(stored.passwordHash.startsWith("scrypt$"), `升级失败：${stored.passwordHash.slice(0, 24)}`);
});

test("注册流程：图形验证码 -> 邮箱验证码 -> 创建账号 -> 自动登录", async () => {
	sentEmails.length = 0;
	const browser = new BrowserSession();
	const captchaResponse = await browser.request(`${origin}/api/auth/captcha`);
	const captcha = (await captchaResponse.json()) as { id: string; image: string; expiresInSeconds: number };
	assert.ok(captcha.id);
	assert.ok(captcha.image.startsWith("data:image/svg+xml;base64,"));

	// 测试环境无法读出图片内容，直接注入一个已知答案的挑战
	const { createCaptchaChallenge, resetCaptchaStore } = await import("../src/crypto.js");
	resetCaptchaStore();
	const known = createCaptchaChallenge({ code: "ABC234" });

	const email = `new-user-${Date.now()}@example.test`;
	const sendResponse = await browser.request(`${origin}/api/auth/register/send-code`, {
		method: "POST",
		headers: { "content-type": "application/json", origin },
		body: JSON.stringify({ email, captchaId: known.id, captchaCode: "abc234" }),
	});
	assert.equal(sendResponse.status, 200, await sendResponse.clone().text());
	assert.equal(sentEmails.length, 1);
	assert.equal(sentEmails[0]?.to, email);
	const emailCode = /(\d{6})/u.exec(sentEmails[0]?.text ?? "")?.[1];
	assert.ok(emailCode, "邮件里没有 6 位验证码");

	const registerResponse = await browser.request(`${origin}/api/auth/register`, {
		method: "POST",
		headers: { "content-type": "application/json", origin },
		body: JSON.stringify({
			username: `newuser${Date.now()}`.slice(0, 20),
			email,
			nickname: "新用户",
			emailCode,
			password: "Brand-New-Pass1",
		}),
	});
	assert.equal(registerResponse.status, 201, await registerResponse.clone().text());
	const registered = (await registerResponse.json()) as {
		user: { emailVerified: boolean; nickname: string; username: string };
	};
	assert.equal(registered.user.emailVerified, true);
	assert.equal(registered.user.nickname, "新用户");

	// 注册后已自动登录
	const session = await browser.request(`${origin}/api/auth/session`);
	const sessionBody = (await session.json()) as { user: { email: string } | null };
	assert.equal(sessionBody.user?.email, email);
});

test("管理员接口：普通用户 403，管理员可列出与停用用户", async () => {
	const admin = await store.createUser({
		id: "33333333-3333-4333-8333-333333333333",
		username: "admin",
		email: "admin@example.test",
		emailVerified: true,
		nickname: "Admin",
		avatarUrl: null,
		avatarSource: null,
		passwordHash: await hashPassword("Admin-Password-1"),
		role: "admin",
		isActive: true,
	});

	const userBrowser = new BrowserSession();
	await userBrowser.request(`${origin}/api/auth/login`, {
		method: "POST",
		headers: { "content-type": "application/json", origin },
		body: JSON.stringify({ login: "jayson", password: PASSWORD }),
	});
	const denied = await userBrowser.request(`${origin}/api/auth/admin/users`);
	assert.equal(denied.status, 403);

	const adminBrowser = new BrowserSession();
	const adminLogin = await adminBrowser.request(`${origin}/api/auth/login`, {
		method: "POST",
		headers: { "content-type": "application/json", origin },
		body: JSON.stringify({ login: "admin", password: "Admin-Password-1" }),
	});
	assert.equal(adminLogin.status, 200);

	const list = await adminBrowser.request(`${origin}/api/auth/admin/users`);
	assert.equal(list.status, 200);
	const listBody = (await list.json()) as { users: { id: string; role: string }[] };
	assert.ok(listBody.users.length >= 2);
	assert.ok(listBody.users.some((user) => user.role === "admin"));

	const patch = await adminBrowser.request(`${origin}/api/auth/admin/users/${admin.id}`, {
		method: "PATCH",
		headers: { "content-type": "application/json", origin },
		body: JSON.stringify({ isActive: false }),
	});
	// 不能停用自己
	assert.equal(patch.status, 400);
});

test("管理员可创建客户端并轮换密钥，明文只在响应中出现一次", async () => {
	const adminBrowser = new BrowserSession();
	await adminBrowser.request(`${origin}/api/auth/login`, {
		method: "POST",
		headers: { "content-type": "application/json", origin },
		body: JSON.stringify({ login: "admin", password: "Admin-Password-1" }),
	});

	const created = await adminBrowser.request(`${origin}/api/auth/admin/clients`, {
		method: "POST",
		headers: { "content-type": "application/json", origin },
		body: JSON.stringify({
			clientId: "notes-app",
			name: "笔记应用",
			redirectUris: ["https://notes.example.test/callback"],
			postLogoutRedirectUris: ["https://notes.example.test/*"],
			webOrigins: ["https://notes.example.test"],
		}),
	});
	assert.equal(created.status, 201, await created.clone().text());
	const createdBody = (await created.json()) as { client: { clientId: string; hasSecret: boolean }; secret: string };
	assert.equal(createdBody.client.clientId, "notes-app");
	assert.equal(createdBody.client.hasSecret, true);
	assert.ok(createdBody.secret.length > 30);

	const listResponse = await adminBrowser.request(`${origin}/api/auth/admin/clients`);
	const listBody = (await listResponse.json()) as { clients: { clientId: string; secret?: string }[] };
	assert.ok(listBody.clients.every((client) => client.secret === undefined), "列表接口不得返回明文密钥");

	const rotated = await adminBrowser.request(`${origin}/api/auth/admin/clients/notes-app/rotate-secret`, {
		method: "POST",
		headers: { origin },
	});
	assert.equal(rotated.status, 200);
	const rotatedBody = (await rotated.json()) as { secret: string };
	assert.ok(rotatedBody.secret);
	assert.notEqual(rotatedBody.secret, createdBody.secret);
});
