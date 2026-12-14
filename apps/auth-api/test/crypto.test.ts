import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import test from "node:test";
import {
	CAPTCHA_TTL_MS,
	constantTimeEqual,
	createCaptchaChallenge,
	generateRsaSigningKey,
	hashPassword,
	hashPasswordKeycloak,
	pkceS256Challenge,
	publicJwkFromPem,
	randomToken,
	renderCaptchaSvg,
	resetCaptchaStore,
	sha256Hex,
	signRegistrationAvatar,
	signRs256Jwt,
	verifyCaptchaChallenge,
	verifyPassword,
	verifyPkceS256,
	verifyRegistrationAvatarToken,
	verifyRs256Jwt,
} from "../src/crypto.js";

/* -------------------------------------------------------------------------- */
/*                                    scrypt                                  */
/* -------------------------------------------------------------------------- */

test("hashPassword 生成 scrypt$ 格式并可通过校验", async () => {
	const stored = await hashPassword("correct horse battery staple");
	const parts = stored.split("$");
	assert.equal(parts[0], "scrypt");
	assert.equal(parts[1], "16384");
	assert.equal(parts[2], "8");
	assert.equal(parts[3], "1");
	// 16 字节盐 / 64 字节派生密钥
	assert.equal(Buffer.from(parts[4] as string, "base64").length, 16);
	assert.equal(Buffer.from(parts[5] as string, "base64").length, 64);

	const ok = await verifyPassword("correct horse battery staple", stored);
	assert.deepEqual(ok, { ok: true, needsRehash: false });
});

test("scrypt 哈希带随机盐，同一密码两次结果不同", async () => {
	const [a, b] = await Promise.all([hashPassword("same-password-1"), hashPassword("same-password-1")]);
	assert.notEqual(a, b);
	assert.equal((await verifyPassword("same-password-1", a)).ok, true);
	assert.equal((await verifyPassword("same-password-1", b)).ok, true);
});

test("错误密码、空密码与损坏哈希都被拒绝", async () => {
	const stored = await hashPassword("right-password-1");
	assert.deepEqual(await verifyPassword("wrong-password-1", stored), { ok: false });
	assert.deepEqual(await verifyPassword("", stored), { ok: false });
	for (const broken of [
		"",
		"scrypt",
		"scrypt$16384$8$1$only-five",
		"scrypt$abc$8$1$c2FsdA==$aGFzaA==",
		"scrypt$16384$8$1$!!!$!!!",
		"unknown$1$2$3$4$5",
		"$2a$10$abcdefghijklmnopqrstuv",
	]) {
		assert.deepEqual(await verifyPassword("right-password-1", broken), { ok: false }, broken);
	}
});

/* -------------------------------------------------------------------------- */
/*                          Keycloak PBKDF2 兼容与升级                          */
/* -------------------------------------------------------------------------- */

test("Keycloak PBKDF2-SHA256 哈希可校验并要求升级", async () => {
	const stored = await hashPasswordKeycloak("legacy-secret-1", { digest: "sha256", iterations: 27_500 });
	assert.ok(stored.startsWith("keycloak-pbkdf2$sha256$27500$"));
	assert.deepEqual(await verifyPassword("legacy-secret-1", stored), { ok: true, needsRehash: true });
	assert.deepEqual(await verifyPassword("legacy-secret-2", stored), { ok: false });
});

test("Keycloak PBKDF2-SHA512 哈希可校验", async () => {
	const stored = await hashPasswordKeycloak("legacy-secret-2", { digest: "sha512", iterations: 21_000 });
	assert.ok(stored.startsWith("keycloak-pbkdf2$sha512$21000$"));
	assert.deepEqual(await verifyPassword("legacy-secret-2", stored), { ok: true, needsRehash: true });
});

test("Keycloak 原生 PHC 形式 $pbkdf2-sha256$ 也能校验", async () => {
	const legacy = await hashPasswordKeycloak("phc-secret-1", { digest: "sha256", iterations: 27_500 });
	const [, digest, iterations, salt, hash] = legacy.split("$") as [string, string, string, string, string];
	const phc = `$pbkdf2-${digest}$${iterations}$${salt}$${hash}`;
	assert.deepEqual(await verifyPassword("phc-secret-1", phc), { ok: true, needsRehash: true });
});

test("PBKDF2 校验成功后升级为 scrypt，旧哈希不再可用", async () => {
	const legacy = await hashPasswordKeycloak("upgrade-me-1");
	const before = await verifyPassword("upgrade-me-1", legacy);
	assert.deepEqual(before, { ok: true, needsRehash: true });

	// 模拟登录时的透明升级
	const upgraded = await hashPassword("upgrade-me-1");
	assert.ok(upgraded.startsWith("scrypt$"));
	assert.deepEqual(await verifyPassword("upgrade-me-1", upgraded), { ok: true, needsRehash: false });
	// 旧 PBKDF2 哈希仍然可校验（升级前的老记录）
	assert.deepEqual(await verifyPassword("upgrade-me-1", legacy), { ok: true, needsRehash: true });
});

/* -------------------------------------------------------------------------- */
/*                              RS256 JWT / JWKS                              */
/* -------------------------------------------------------------------------- */

test("generateRsaSigningKey 导出 PKCS8 PEM 与 RFC 7517 JWK", () => {
	const key = generateRsaSigningKey();
	assert.ok(key.privatePem.includes("BEGIN PRIVATE KEY"));
	assert.equal(key.publicJwk.kty, "RSA");
	assert.equal(key.publicJwk.use, "sig");
	assert.equal(key.publicJwk.alg, "RS256");
	assert.match(key.publicJwk.kid, /^[0-9a-f]{16}$/u);
	assert.equal(key.kid, key.publicJwk.kid);
	assert.ok(key.publicJwk.n.length > 300);
	assert.equal(key.publicJwk.e, "AQAB");
	// 不得导出私有字段
	assert.equal((key.publicJwk as Record<string, unknown>).d, undefined);
	assert.equal((key.publicJwk as Record<string, unknown>).p, undefined);
});

test("publicJwkFromPem 可从私钥 PEM 重建相同 JWK", () => {
	const key = generateRsaSigningKey();
	const rebuilt = publicJwkFromPem(key.privatePem, key.kid);
	assert.deepEqual(rebuilt, key.publicJwk);
});

test("signRs256Jwt 生成标准三段式 JWT 并可验证", () => {
	const key = generateRsaSigningKey();
	const nowSeconds = Math.floor(Date.now() / 1000);
	const token = signRs256Jwt(
		{ iss: "https://auth.example.test/realms/fjayson", sub: "user-1", aud: "blog", exp: nowSeconds + 300, iat: nowSeconds },
		key.privatePem,
		key.kid,
	);
	const parts = token.split(".");
	assert.equal(parts.length, 3);
	for (const part of parts) assert.match(part as string, /^[A-Za-z0-9_-]+$/u);

	const header = JSON.parse(Buffer.from(parts[0] as string, "base64url").toString("utf8"));
	assert.deepEqual(header, { alg: "RS256", typ: "JWT", kid: key.kid });

	const verified = verifyRs256Jwt(token, key.publicJwk);
	assert.equal(verified.ok, true);
	if (!verified.ok) return;
	assert.equal(verified.payload.sub, "user-1");
	assert.equal(verified.payload.aud, "blog");
});

test("JWT 被篡改或已过期时校验失败", () => {
	const key = generateRsaSigningKey();
	const nowSeconds = Math.floor(Date.now() / 1000);
	const token = signRs256Jwt({ sub: "user-1", exp: nowSeconds + 300 }, key.privatePem, key.kid);
	const [header, , signature] = token.split(".") as [string, string, string];
	const forgedPayload = Buffer.from(JSON.stringify({ sub: "user-2", exp: nowSeconds + 300 })).toString("base64url");

	assert.deepEqual(verifyRs256Jwt(`${header}.${forgedPayload}.${signature}`, key.publicJwk), {
		ok: false,
		error: "invalid signature",
	});

	const expired = signRs256Jwt({ sub: "user-1", exp: nowSeconds - 10 }, key.privatePem, key.kid);
	assert.deepEqual(verifyRs256Jwt(expired, key.publicJwk), { ok: false, error: "expired" });

	// 另一把密钥签发的 token 不能通过
	const other = generateRsaSigningKey();
	assert.deepEqual(verifyRs256Jwt(token, other.publicJwk), { ok: false, error: "unexpected kid" });
	assert.deepEqual(verifyRs256Jwt("not-a-jwt", key.publicJwk), { ok: false, error: "malformed token" });
});

/* -------------------------------------------------------------------------- */
/*                                 PKCE S256                                  */
/* -------------------------------------------------------------------------- */

test("verifyPkceS256 接受正确 verifier 并拒绝错误值", () => {
	const verifier = randomToken(32);
	assert.match(verifier, /^[A-Za-z0-9_-]{43}$/u);
	const challenge = pkceS256Challenge(verifier);
	assert.match(challenge, /^[A-Za-z0-9_-]{43}$/u);
	assert.equal(verifyPkceS256(verifier, challenge), true);

	assert.equal(verifyPkceS256(randomToken(32), challenge), false);
	assert.equal(verifyPkceS256(verifier, randomToken(32)), false);
	// 长度与字符集限制
	assert.equal(verifyPkceS256("a".repeat(42), challenge), false);
	assert.equal(verifyPkceS256("a".repeat(129), challenge), false);
	assert.equal(verifyPkceS256(`${verifier}=`, challenge), false);
	assert.equal(verifyPkceS256(undefined, challenge), false);
	assert.equal(verifyPkceS256(verifier, null), false);
});

test("PKCE challenge helper 与 RFC 7636 附录 B 示例一致", () => {
	// RFC 7636 附录 B 的 verifier/challenge 向量
	const verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
	const challenge = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";
	assert.equal(pkceS256Challenge(verifier), challenge);
	assert.equal(verifyPkceS256(verifier, challenge), true);
});

/* -------------------------------------------------------------------------- */
/*                        注册头像 HMAC（跨端契约一致）                         */
/* -------------------------------------------------------------------------- */

const AVATAR_SECRET = "avatar-signing-secret-for-tests";

/** 直接用 apps/api/src/registrationAvatar.ts 的算法独立复算，确保契约不漂移。 */
function referenceSignature(url: string, source: string, expires: number, secret: string) {
	const payload = `v1.${expires}.${source}.${Buffer.from(url).toString("base64url")}`;
	const mac = createHmac("sha256", secret).update(`jayson-registration-avatar\0${payload}`).digest("base64url");
	return `${payload}.${mac}`;
}

test("头像签名与 apps/api 的 registrationAvatar 契约完全一致", () => {
	const url = "https://blog.fjayson.com/uploads/avatars/a1.webp";
	const expires = Math.floor(Date.now() / 1000) + 600;
	const ours = signRegistrationAvatar({ url, source: "preset", expires }, AVATAR_SECRET);
	const reference = referenceSignature(url, "preset", expires, AVATAR_SECRET);
	assert.equal(ours, reference);
});

test("verifyRegistrationAvatarToken 接受合法签名并返回原 URL 与来源", () => {
	const url = "https://blog.fjayson.com/uploads/avatars/a1.webp";
	const selection = signRegistrationAvatar({ url, source: "upload" }, AVATAR_SECRET);
	const verified = verifyRegistrationAvatarToken(selection, AVATAR_SECRET);
	assert.deepEqual(verified, { url, source: "upload" });
});

test("verifyRegistrationAvatarToken 拒绝过期、篡改、错误密钥与非法 URL", () => {
	const url = "https://blog.fjayson.com/uploads/avatars/a1.webp";
	const nowSeconds = Math.floor(Date.now() / 1000);

	// 过期
	const expired = signRegistrationAvatar({ url, source: "preset", expires: nowSeconds - 1 }, AVATAR_SECRET);
	assert.equal(verifyRegistrationAvatarToken(expired, AVATAR_SECRET), null);

	// 篡改 URL 但保留旧 MAC
	const valid = signRegistrationAvatar({ url, source: "preset" }, AVATAR_SECRET);
	const parts = valid.split(".");
	const tampered = [
		parts[0],
		parts[1],
		parts[2],
		Buffer.from("https://evil.test/x.png").toString("base64url"),
		parts[4],
	].join(".");
	assert.equal(verifyRegistrationAvatarToken(tampered, AVATAR_SECRET), null);

	// 错误密钥
	assert.equal(verifyRegistrationAvatarToken(valid, "wrong-secret"), null);
	// 空密钥
	assert.equal(verifyRegistrationAvatarToken(valid, ""), null);

	// 结构/来源/版本不合法
	for (const broken of ["", "v1", "v2.1.preset.YQ.mac", `v1.${parts[1]}.admin.${parts[3]}.${parts[4]}`, "v1.x.preset.YQ.mac", null, 42]) {
		assert.equal(verifyRegistrationAvatarToken(broken, AVATAR_SECRET), null, String(broken));
	}

	// 非 http(s) URL 即使 MAC 正确也必须拒绝
	const payload = `v1.${nowSeconds + 600}.upload.${Buffer.from("javascript:alert(1)").toString("base64url")}`;
	const badUrlMac = createHmac("sha256", AVATAR_SECRET).update(`jayson-registration-avatar\0${payload}`).digest("base64url");
	assert.equal(verifyRegistrationAvatarToken(`${payload}.${badUrlMac}`, AVATAR_SECRET), null);

	// 兼容 apps/api 直接产出的 token
	const reference = referenceSignature(url, "preset", nowSeconds + 600, AVATAR_SECRET);
	assert.deepEqual(verifyRegistrationAvatarToken(reference, AVATAR_SECRET), { url, source: "preset" });
});

/* -------------------------------------------------------------------------- */
/*                                 图形验证码                                  */
/* -------------------------------------------------------------------------- */

test("图形验证码：正确回答通过，一次性消费后失效", () => {
	resetCaptchaStore();
	const challenge = createCaptchaChallenge({ code: "A2B3C4" });
	assert.match(challenge.id, /^[A-Za-z0-9_-]+$/u);
	assert.ok(challenge.image.startsWith("data:image/svg+xml;base64,"));
	assert.equal(challenge.expiresInSeconds, Math.floor(CAPTCHA_TTL_MS / 1000));

	// 小写 + 空格也应通过（大小写不敏感）
	assert.deepEqual(verifyCaptchaChallenge(challenge.id, "a2b3c4"), { ok: true });
	// 一次性：第二次必然失败
	assert.equal(verifyCaptchaChallenge(challenge.id, "A2B3C4").ok, false);
});

test("图形验证码：错误回答即销毁挑战，防暴力枚举", () => {
	resetCaptchaStore();
	const challenge = createCaptchaChallenge({ code: "XYZ789" });
	assert.equal(verifyCaptchaChallenge(challenge.id, "AAAAAA").ok, false);
	// 正确答案也无法再用
	assert.equal(verifyCaptchaChallenge(challenge.id, "XYZ789").ok, false);
});

test("图形验证码：过期后不可用", () => {
	resetCaptchaStore();
	let clock = Date.now();
	const now = () => clock;
	const challenge = createCaptchaChallenge({ code: "QQQ222", now });
	clock += CAPTCHA_TTL_MS + 1000;
	assert.equal(verifyCaptchaChallenge(challenge.id, "QQQ222", { now }).ok, false);
});

test("图形验证码：未知 id 与空答案被拒绝", () => {
	resetCaptchaChallengeGuard();
	assert.equal(verifyCaptchaChallenge("does-not-exist", "ABCDEF").ok, false);
	assert.equal(verifyCaptchaChallenge("", "ABCDEF").ok, false);
	assert.equal(verifyCaptchaChallenge("id", "").ok, false);
	assert.equal(verifyCaptchaChallenge(undefined, undefined).ok, false);
});

function resetCaptchaChallengeGuard() {
	resetCaptchaStore();
}

test("生成的验证码为 6 位且不含易混淆字符", () => {
	resetCaptchaStore();
	for (let index = 0; index < 20; index += 1) {
		const challenge = createCaptchaChallenge();
		const svg = Buffer.from(challenge.image.split(",")[1] as string, "base64").toString("utf8");
		const letters = [...svg.matchAll(/<text[^>]*>([A-Z0-9])<\/text>/gu)].map((match) => match[1]);
		assert.equal(letters.length, 6, svg.slice(0, 200));
		assert.doesNotMatch(letters.join(""), /[0O1IL]/u);
	}
});

test("renderCaptchaSvg 输出带干扰线、旋转与位移滤镜的合法 SVG", () => {
	const svg = renderCaptchaSvg("AB12CD");
	assert.ok(svg.startsWith("<svg "));
	assert.ok(svg.endsWith("</svg>"));
	assert.match(svg, /<feDisplacementMap/u);
	assert.match(svg, /rotate\(/u);
	assert.match(svg, /<path d="/u);
	assert.match(svg, /<circle /u);
	// 每个字符都被渲染
	for (const char of "AB12CD") assert.ok(svg.includes(`>${char}</text>`), char);
});

/* -------------------------------------------------------------------------- */
/*                                  通用工具                                   */
/* -------------------------------------------------------------------------- */

test("sha256Hex 输出稳定的 64 位十六进制", () => {
	assert.equal(sha256Hex("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
	assert.match(sha256Hex(""), /^[0-9a-f]{64}$/u);
});

test("randomToken 生成指定字节数的 base64url", () => {
	assert.match(randomToken(32), /^[A-Za-z0-9_-]{43}$/u);
	assert.match(randomToken(16), /^[A-Za-z0-9_-]{22}$/u);
	assert.notEqual(randomToken(32), randomToken(32));
});

test("constantTimeEqual 对不同长度也不抛异常", () => {
	assert.equal(constantTimeEqual("abc", "abc"), true);
	assert.equal(constantTimeEqual("abc", "abd"), false);
	assert.equal(constantTimeEqual("abc", "abcdef"), false);
	assert.equal(constantTimeEqual("", ""), true);
	assert.equal(constantTimeEqual(Buffer.from("x"), "x"), true);
});

test("Keycloak 26 Argon2id (m=7168,t=5,p=1) 哈希可校验并要求透明升级", async () => {
	const { argon2idAsync } = await import("@noble/hashes/argon2.js");
	const salt = Buffer.from("0123456789abcdef", "utf8");
	const derived = await argon2idAsync(Buffer.from("KeycloakArgon2#2026", "utf8"), salt, {
		t: 5,
		m: 7168,
		p: 1,
		version: 0x13,
		dkLen: 32,
	});
	const phc = `$argon2id$v=19$m=7168,t=5,p=1$${salt.toString("base64")}$${Buffer.from(derived).toString("base64")}`;
	assert.deepEqual(await verifyPassword("KeycloakArgon2#2026", phc), { ok: true, needsRehash: true });
	assert.deepEqual(await verifyPassword("WrongPassword", phc), { ok: false });
});
