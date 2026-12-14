import {
	createHash,
	createHmac,
	createPrivateKey,
	createPublicKey,
	generateKeyPairSync,
	pbkdf2 as pbkdf2Callback,
	randomBytes,
	randomInt,
	scrypt as scryptCallback,
	sign as signCallback,
	timingSafeEqual,
	verify as verifyCallback,
	type KeyObject,
} from "node:crypto";
import { promisify } from "node:util";
import { argon2dAsync, argon2iAsync, argon2idAsync } from "@noble/hashes/argon2.js";

const scryptAsync = promisify(scryptCallback) as (
	password: string | Buffer,
	salt: string | Buffer,
	keylen: number,
	options: { N: number; r: number; p: number; maxmem: number },
) => Promise<Buffer>;

const pbkdf2Async = promisify(pbkdf2Callback) as (
	password: string | Buffer,
	salt: Buffer,
	iterations: number,
	keylen: number,
	digest: string,
) => Promise<Buffer>;

/* -------------------------------------------------------------------------- */
/*                                 通用工具                                    */
/* -------------------------------------------------------------------------- */

export function sha256Hex(value: string | Buffer) {
	return createHash("sha256").update(value).digest("hex");
}

export function sha256Base64Url(value: string | Buffer) {
	return createHash("sha256").update(value).digest("base64url");
}

/** 密码学强度随机令牌（默认 32 字节 → 43 字符 base64url）。 */
export function randomToken(bytes = 32) {
	return randomBytes(bytes).toString("base64url");
}

/**
 * 常量时间比较。先各自做 SHA-256 摘要再比较，既抹平长度差异（避免
 * `timingSafeEqual` 因长度不同抛 RangeError），也不泄漏原文长度。
 */
export function constantTimeEqual(left: string | Buffer, right: string | Buffer) {
	const a = createHash("sha256").update(left).digest();
	const b = createHash("sha256").update(right).digest();
	return timingSafeEqual(a, b);
}

function base64UrlEncode(value: string | Buffer) {
	return Buffer.from(value).toString("base64url");
}

/* -------------------------------------------------------------------------- */
/*                              密码哈希 / 校验                                */
/* -------------------------------------------------------------------------- */

export const SCRYPT_PARAMS = { N: 16384, r: 8, p: 1, keylen: 64, saltBytes: 16 } as const;

export type PasswordVerifyResult = { ok: true; needsRehash: boolean } | { ok: false };

const SCRYPT_PREFIX = "scrypt";
const KEYCLOAK_PREFIX = "keycloak-pbkdf2";

function maxMemFor(N: number, r: number) {
	// 128 * N * r 是 scrypt 的理论内存下界，留一倍余量给实现开销。
	return Math.max(64 * 1024 * 1024, 256 * N * r);
}

/** 新密码一律使用 scrypt：`scrypt$N$r$p$<salt_b64>$<hash_b64>`。 */
export async function hashPassword(password: string): Promise<string> {
	if (typeof password !== "string" || password.length === 0) throw new Error("密码不能为空");
	const { N, r, p, keylen, saltBytes } = SCRYPT_PARAMS;
	const salt = randomBytes(saltBytes);
	const derived = await scryptAsync(password.normalize("NFKC"), salt, keylen, { N, r, p, maxmem: maxMemFor(N, r) });
	return [
		SCRYPT_PREFIX,
		String(N),
		String(r),
		String(p),
		salt.toString("base64"),
		derived.toString("base64"),
	].join("$");
}

type ParsedHash =
	| { kind: "scrypt"; N: number; r: number; p: number; salt: Buffer; hash: Buffer }
	| { kind: "keycloak-pbkdf2"; digest: "sha256" | "sha512"; iterations: number; salt: Buffer; hash: Buffer }
	| { kind: "argon2"; variant: "id" | "i" | "d"; version: number; m: number; t: number; p: number; salt: Buffer; hash: Buffer };

function decodeBase64Loose(value: string) {
	const normalized = value.replace(/-/gu, "+").replace(/_/gu, "/").replace(/=+$/u, "");
	const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
	const decoded = Buffer.from(padded, "base64");
	if (!decoded.length) throw new Error("empty base64 payload");
	return decoded;
}

function parseStoredHash(stored: string): ParsedHash | null {
	if (typeof stored !== "string" || stored.length === 0 || stored.length > 512) return null;
	const parts = stored.split("$");

	if (parts[0] === SCRYPT_PREFIX) {
		// scrypt$16384$8$1$<salt_b64>$<hash_b64>
		if (parts.length !== 6) return null;
		const [, rawN, rawR, rawP, rawSalt, rawHash] = parts as [string, string, string, string, string, string];
		const N = Number(rawN);
		const r = Number(rawR);
		const p = Number(rawP);
		if (!Number.isInteger(N) || !Number.isInteger(r) || !Number.isInteger(p)) return null;
		if (N < 2 || N > 1 << 20 || (N & (N - 1)) !== 0 || r < 1 || r > 32 || p < 1 || p > 16) return null;
		try {
			return { kind: "scrypt", N, r, p, salt: decodeBase64Loose(rawSalt), hash: decodeBase64Loose(rawHash) };
		} catch {
			return null;
		}
	}

	if (parts[0] === KEYCLOAK_PREFIX) {
		// keycloak-pbkdf2$<sha256|sha512>$<iterations>$<salt_b64>$<hash_b64>
		if (parts.length !== 5) return null;
		const [, rawDigest, rawIterations, rawSalt, rawHash] = parts as [string, string, string, string, string];
		const digest = rawDigest.toLowerCase();
		if (digest !== "sha256" && digest !== "sha512") return null;
		const iterations = Number(rawIterations);
		if (!Number.isInteger(iterations) || iterations < 1 || iterations > 10_000_000) return null;
		try {
			return {
				kind: "keycloak-pbkdf2",
				digest,
				iterations,
				salt: decodeBase64Loose(rawSalt),
				hash: decodeBase64Loose(rawHash),
			};
		} catch {
			return null;
		}
	}

	// Keycloak 原生 PHC 形式：$pbkdf2-sha256$<iterations>$<salt_b64>$<hash_b64>
	if (parts[0] === "" && (parts[1] === "pbkdf2-sha256" || parts[1] === "pbkdf2-sha512")) {
		if (parts.length !== 5) return null;
		const [, rawDigest, rawIterations, rawSalt, rawHash] = parts as [string, string, string, string, string];
		const digest = rawDigest === "pbkdf2-sha512" ? "sha512" : "sha256";
		const iterations = Number(rawIterations);
		if (!Number.isInteger(iterations) || iterations < 1 || iterations > 10_000_000) return null;
		try {
			return {
				kind: "keycloak-pbkdf2",
				digest,
				iterations,
				salt: decodeBase64Loose(rawSalt),
				hash: decodeBase64Loose(rawHash),
			};
		} catch {
			return null;
		}
	}

	// 标准 PHC Argon2 形式（Keycloak 26 默认 Argon2id v1.3）：
	// $argon2id$v=19$m=7168,t=5,p=1$<salt_b64>$<hash_b64>
	if (parts[0] === "" && (parts[1] === "argon2id" || parts[1] === "argon2i" || parts[1] === "argon2d")) {
		const variant = parts[1].slice("argon2".length) as "id" | "i" | "d";
		let version = 0x13;
		let paramStr = "";
		let rawSalt = "";
		let rawHash = "";
		if (parts.length === 6 && parts[2]?.startsWith("v=")) {
			version = Number(parts[2].slice(2));
			paramStr = parts[3] ?? "";
			rawSalt = parts[4] ?? "";
			rawHash = parts[5] ?? "";
		} else if (parts.length === 5) {
			paramStr = parts[2] ?? "";
			rawSalt = parts[3] ?? "";
			rawHash = parts[4] ?? "";
		} else {
			return null;
		}
		if (version !== 0x10 && version !== 0x13) return null;
		const params = new Map<string, number>();
		for (const pair of paramStr.split(",")) {
			const [k, v] = pair.split("=");
			if (!k || !v) return null;
			const num = Number(v);
			if (!Number.isInteger(num) || num <= 0) return null;
			params.set(k, num);
		}
		const m = params.get("m") ?? 0;
		const t = params.get("t") ?? 0;
		const p = params.get("p") ?? 0;
		if (m < 8 || m > 262_144 || t < 1 || t > 100 || p < 1 || p > 16) return null;
		try {
			return {
				kind: "argon2",
				variant,
				version,
				m,
				t,
				p,
				salt: decodeBase64Loose(rawSalt),
				hash: decodeBase64Loose(rawHash),
			};
		} catch {
			return null;
		}
	}

	return null;
}

/**
 * 校验密码。兼容 Keycloak 的 PBKDF2 旧格式，命中时返回 `needsRehash: true`，
 * 调用方应在登录成功后透明升级为 scrypt。
 */
export async function verifyPassword(password: string, stored: string): Promise<PasswordVerifyResult> {
	if (typeof password !== "string" || password.length === 0) return { ok: false };
	const parsed = parseStoredHash(stored);
	if (!parsed) return { ok: false };

	try {
		if (parsed.kind === "scrypt") {
			// 新哈希按 NFKC 归一化后再派生，避免同一密码的不同 Unicode 表示被当成不同密码。
			const derived = await scryptAsync(password.normalize("NFKC"), parsed.salt, parsed.hash.length, {
				N: parsed.N,
				r: parsed.r,
				p: parsed.p,
				maxmem: maxMemFor(parsed.N, parsed.r),
			});
			if (derived.length !== parsed.hash.length) return { ok: false };
			return timingSafeEqual(derived, parsed.hash) ? { ok: true, needsRehash: false } : { ok: false };
		}
		if (parsed.kind === "argon2") {
			const fn = parsed.variant === "id" ? argon2idAsync : parsed.variant === "i" ? argon2iAsync : argon2dAsync;
			const derived = await fn(Buffer.from(password, "utf8"), parsed.salt, {
				t: parsed.t,
				m: parsed.m,
				p: parsed.p,
				version: parsed.version,
				dkLen: parsed.hash.length,
			});
			if (derived.length !== parsed.hash.length) return { ok: false };
			// Argon2 校验通过后同样透明升级为原生 scrypt，后续完全零外部依赖。
			return timingSafeEqual(Buffer.from(derived), parsed.hash) ? { ok: true, needsRehash: true } : { ok: false };
		}
		// Keycloak 的 PBKDF2 直接对原始 UTF-8 字节做派生，没有 NFKC 归一化步骤；
		// 这里必须用原串，否则含全角/组合字符的旧密码会校验失败。
		const derived = await pbkdf2Async(password, parsed.salt, parsed.iterations, parsed.hash.length, parsed.digest);
		if (derived.length !== parsed.hash.length) return { ok: false };
		// 旧格式一律要求升级，PBKDF2 会在下一次成功登录后消失。
		return timingSafeEqual(derived, parsed.hash) ? { ok: true, needsRehash: true } : { ok: false };
	} catch {
		return { ok: false };
	}
}

/** 生成 Keycloak 兼容的 PBKDF2 哈希（仅供导入工具与测试使用）。 */
export async function hashPasswordKeycloak(
	password: string,
	options?: { digest?: "sha256" | "sha512"; iterations?: number; salt?: Buffer },
): Promise<string> {
	const digest = options?.digest ?? "sha256";
	const iterations = options?.iterations ?? 27_500;
	const salt = options?.salt ?? randomBytes(16);
	const keylen = digest === "sha512" ? 64 : 32;
	const derived = await pbkdf2Async(password.normalize("NFKC"), salt, iterations, keylen, digest);
	return [KEYCLOAK_PREFIX, digest, String(iterations), salt.toString("base64"), derived.toString("base64")].join("$");
}

/* -------------------------------------------------------------------------- */
/*                            RS256 JWT 与 JWKS 密钥                           */
/* -------------------------------------------------------------------------- */

export type SigningKeyMaterial = {
	kid: string;
	privatePem: string;
	publicJwk: RsaPublicJwk;
};

export type RsaPublicJwk = {
	kty: "RSA";
	use: "sig";
	alg: "RS256";
	kid: string;
	n: string;
	e: string;
};

export type JwtPayload = Record<string, unknown>;

function base64UrlToBuffer(value: string) {
	const normalized = value.replace(/-/gu, "+").replace(/_/gu, "/");
	const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
	return Buffer.from(padded, "base64");
}

/**
 * 生成 2048 位 RSA 签名密钥对，并导出 RFC 7517 公钥 JWK。
 * `kid` 默认取公钥 DER 的 SHA-256 前 16 个十六进制字符，稳定且可复现。
 */
export function generateRsaSigningKey(kid?: string): SigningKeyMaterial {
	const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
	const privatePem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
	const jwk = publicKey.export({ format: "jwk" }) as { n?: string; e?: string; kty?: string };
	if (!jwk.n || !jwk.e) throw new Error("无法导出 RSA 公钥 JWK");
	const publicJwk: RsaPublicJwk = {
		kty: "RSA",
		use: "sig",
		alg: "RS256",
		kid: kid ?? sha256Hex(base64UrlToBuffer(jwk.n)).slice(0, 16),
		n: jwk.n,
		e: jwk.e,
	};
	return { kid: publicJwk.kid, privatePem, publicJwk };
}

/** 由 PEM 私钥推导 JWK（导入/迁移已有密钥时使用）。 */
export function publicJwkFromPem(privatePem: string, kid?: string): RsaPublicJwk {
	const jwk = createPublicKey(createPrivateKey(privatePem)).export({ format: "jwk" }) as {
		n?: string;
		e?: string;
	};
	if (!jwk.n || !jwk.e) throw new Error("无法从 PEM 推导 RSA 公钥 JWK");
	return {
		kty: "RSA",
		use: "sig",
		alg: "RS256",
		kid: kid ?? sha256Hex(base64UrlToBuffer(jwk.n)).slice(0, 16),
		n: jwk.n,
		e: jwk.e,
	};
}

/** 生成标准 RS256 JWT：`header.payload.signature`。 */
export function signRs256Jwt(payload: JwtPayload, privatePem: string, kid: string): string {
	const header = { alg: "RS256", typ: "JWT", kid };
	const encodedHeader = base64UrlEncode(JSON.stringify(header));
	const encodedPayload = base64UrlEncode(JSON.stringify(payload));
	const signingInput = `${encodedHeader}.${encodedPayload}`;
	const signature = signCallback("RSA-SHA256", Buffer.from(signingInput, "ascii"), privatePem);
	return `${signingInput}.${signature.toString("base64url")}`;
}

export type JwtVerifyResult =
	| { ok: true; header: { alg?: string; typ?: string; kid?: string }; payload: JwtPayload }
	| { ok: false; error: string };

/** 校验 RS256 JWT（测试与自检使用），`publicJwk` 用来重建公钥。 */
export function verifyRs256Jwt(token: string, publicJwk: RsaPublicJwk, options?: { now?: number }): JwtVerifyResult {
	const parts = token.split(".");
	if (parts.length !== 3) return { ok: false, error: "malformed token" };
	const [encodedHeader, encodedPayload, encodedSignature] = parts as [string, string, string];
	let header: { alg?: string; typ?: string; kid?: string };
	let payload: JwtPayload;
	try {
		header = JSON.parse(base64UrlToBuffer(encodedHeader).toString("utf8")) as typeof header;
		payload = JSON.parse(base64UrlToBuffer(encodedPayload).toString("utf8")) as JwtPayload;
	} catch {
		return { ok: false, error: "malformed json" };
	}
	if (header.alg !== "RS256") return { ok: false, error: "unexpected alg" };
	if (header.kid && header.kid !== publicJwk.kid) return { ok: false, error: "unexpected kid" };
	const key: KeyObject = createPublicKey({ key: { kty: "RSA", n: publicJwk.n, e: publicJwk.e }, format: "jwk" });
	if (!verifyCallback("RSA-SHA256", Buffer.from(`${encodedHeader}.${encodedPayload}`, "ascii"), key, base64UrlToBuffer(encodedSignature))) {
		return { ok: false, error: "invalid signature" };
	}
	const now = options?.now ?? Math.floor(Date.now() / 1000);
	if (typeof payload.exp === "number" && payload.exp <= now) return { ok: false, error: "expired" };
	return { ok: true, header, payload };
}

/* -------------------------------------------------------------------------- */
/*                                  PKCE S256                                 */
/* -------------------------------------------------------------------------- */

const PKCE_VERIFIER_PATTERN = /^[A-Za-z0-9\-._~]{43,128}$/u;
const PKCE_CHALLENGE_PATTERN = /^[A-Za-z0-9_-]{43}$/u;

/** 校验 `base64url(sha256(verifier)) === challenge`，要求 verifier 43-128 字符。 */
export function verifyPkceS256(verifier: unknown, challenge: unknown): boolean {
	if (typeof verifier !== "string" || typeof challenge !== "string") return false;
	if (!PKCE_VERIFIER_PATTERN.test(verifier)) return false;
	if (!PKCE_CHALLENGE_PATTERN.test(challenge)) return false;
	const computed = sha256Base64Url(verifier);
	return constantTimeEqual(computed, challenge);
}

export function pkceS256Challenge(verifier: string) {
	return sha256Base64Url(verifier);
}

/* -------------------------------------------------------------------------- */
/*                     注册头像 HMAC（与 apps/api 契约 100% 一致）               */
/* -------------------------------------------------------------------------- */

export const REGISTRATION_AVATAR_SOURCE = ["preset", "upload"] as const;
export type RegistrationAvatarSource = (typeof REGISTRATION_AVATAR_SOURCE)[number];

const AVATAR_SELECTION_PREFIX = "v1";
const AVATAR_SELECTION_MAX_LENGTH = 800;
const AVATAR_HMAC_CONTEXT = "jayson-registration-avatar\0";

function registrationAvatarHmac(payload: string, secret: string) {
	return createHmac("sha256", secret).update(`${AVATAR_HMAC_CONTEXT}${payload}`).digest("base64url");
}

/** 与 apps/api/src/registrationAvatar.ts 完全一致的签名实现（便于测试与自检）。 */
export function signRegistrationAvatar(selection: { url: string; source: RegistrationAvatarSource; expires?: number }, secret: string) {
	const expires = selection.expires ?? Math.floor(Date.now() / 1000) + 3600;
	const payload = `${AVATAR_SELECTION_PREFIX}.${expires}.${selection.source}.${Buffer.from(selection.url).toString("base64url")}`;
	return `${payload}.${registrationAvatarHmac(payload, secret)}`;
}

export type RegistrationAvatarVerification = { url: string; source: RegistrationAvatarSource };

/**
 * 校验 `v1.<expires>.<source>.<url_b64url>.<hmac_b64url>`。
 * 必须与 `apps/api/src/registrationAvatar.ts` / Keycloak 的 RegistrationAvatar.java 保持一致。
 */
export function verifyRegistrationAvatarToken(
	selection: unknown,
	secret: string,
	options?: { now?: number },
): RegistrationAvatarVerification | null {
	if (typeof selection !== "string" || !secret) return null;
	if (!selection || selection.length > AVATAR_SELECTION_MAX_LENGTH || /[\\\p{Cc}]/u.test(selection)) return null;
	const parts = selection.split(".");
	if (parts.length !== 5) return null;
	const [version, rawExpires, rawSource, rawUrl, mac] = parts as [string, string, string, string, string];
	if (version !== AVATAR_SELECTION_PREFIX) return null;
	if (rawSource !== "preset" && rawSource !== "upload") return null;
	if (!/^\d{1,12}$/u.test(rawExpires)) return null;
	const now = options?.now ?? Math.floor(Date.now() / 1000);
	if (Number(rawExpires) <= now) return null;

	const payload = parts.slice(0, 4).join(".");
	const expected = registrationAvatarHmac(payload, secret);
	if (!constantTimeEqual(expected, mac)) return null;

	let url: string;
	try {
		url = Buffer.from(rawUrl.replace(/-/gu, "+").replace(/_/gu, "/"), "base64").toString("utf8");
	} catch {
		return null;
	}
	if (!url || url.length > 512) return null;
	let parsed: URL;
	try {
		parsed = new URL(url);
	} catch {
		return null;
	}
	if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
	if (!parsed.hostname || parsed.username || parsed.password) return null;
	return { url: parsed.href, source: rawSource };
}

/* -------------------------------------------------------------------------- */
/*                                图形验证码                                   */
/* -------------------------------------------------------------------------- */

export const CAPTCHA_LENGTH = 6;
export const CAPTCHA_TTL_MS = 3 * 60 * 1000;

// 明确排除易混淆字符 0/O/1/I/L，降低人工识别成本。
const CAPTCHA_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

type CaptchaChallenge = { codeHash: string; expiresAt: number };

const captchaStore = new Map<string, CaptchaChallenge>();

function sweepCaptcha(now: number) {
	if (captchaStore.size < 512) return;
	for (const [id, challenge] of captchaStore) {
		if (challenge.expiresAt <= now) captchaStore.delete(id);
	}
}

function randomCaptchaCode() {
	const chars: string[] = [];
	for (let index = 0; index < CAPTCHA_LENGTH; index += 1) {
		chars.push(CAPTCHA_ALPHABET[randomInt(CAPTCHA_ALPHABET.length)] ?? "A");
	}
	return chars.join("");
}

function escapeXml(value: string) {
	return value.replace(/[<>&"']/gu, (char) => `&#${char.charCodeAt(0)};`);
}

/** 渲染清晰可读但带随机旋转、轻微扭曲与干扰线的 SVG。 */
export function renderCaptchaSvg(code: string) {
	const width = 200;
	const height = 70;
	const palette = ["#1d4e89", "#0f6b4c", "#8a3d2f", "#3d348b", "#245c4a", "#6b3a6a"];
	const pick = <T,>(list: readonly T[]): T => list[randomInt(list.length)] as T;

	const noise: string[] = [];
	// 干扰线：允许穿过字符，但用低透明度保证字符本体清晰。
	for (let index = 0; index < 5; index += 1) {
		noise.push(
			`<path d="M${randomInt(width)} ${randomInt(height)} C ${randomInt(width)} ${randomInt(height)}, ` +
			`${randomInt(width)} ${randomInt(height)}, ${randomInt(width)} ${randomInt(height)}" ` +
			`fill="none" stroke="${pick(palette)}" stroke-width="${1 + randomInt(2)}" opacity="0.35"/>`,
		);
	}
	// 干扰点
	for (let index = 0; index < 24; index += 1) {
		noise.push(
			`<circle cx="${randomInt(width)}" cy="${randomInt(height)}" r="${1 + randomInt(2)}" fill="#7b8794" opacity="0.4"/>`,
		);
	}

	const chars = code.split("").map((char, index) => {
		const x = 18 + index * 28 + randomInt(5);
		const y = 46 + randomInt(9) - 4;
		const rotate = randomInt(31) - 15;
		const size = 26 + randomInt(8);
		const skew = randomInt(13) - 6;
		return (
			`<text x="${x}" y="${y}" fill="${pick(palette)}" font-size="${size}" ` +
			`font-family="Georgia, 'DejaVu Serif', 'Times New Roman', serif" font-weight="700" ` +
			`transform="rotate(${rotate} ${x} ${y}) skewX(${skew})">${escapeXml(char)}</text>`
		);
	});

	return (
		`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" ` +
		`viewBox="0 0 ${width} ${height}" role="img" aria-label="图形验证码">` +
		`<rect width="100%" height="100%" rx="8" fill="#eef3f0"/>` +
		noise.join("") +
		// 轻微扭曲：位移滤镜尺度很小，只削平横竖笔画，不影响人眼识别。
		`<g filter="url(#captcha-warp)">${chars.join("")}</g>` +
		`<defs><filter id="captcha-warp"><feTurbulence type="turbulence" baseFrequency="0.03" numOctaves="2" ` +
		`seed="${randomInt(99)}" result="noise"/>` +
		`<feDisplacementMap in="SourceGraphic" in2="noise" scale="2.4" xChannelSelector="R" yChannelSelector="G"/>` +
		`</filter></defs></svg>`
	);
}

function captchaImageDataUrl(code: string) {
	return `data:image/svg+xml;base64,${Buffer.from(renderCaptchaSvg(code), "utf8").toString("base64")}`;
}

export type CaptchaChallengeIssue = { id: string; image: string; expiresInSeconds: number };

export function createCaptchaChallenge(options?: { now?: () => number; code?: string }): CaptchaChallengeIssue {
	const now = (options?.now ?? Date.now)();
	sweepCaptcha(now);
	const code = options?.code ?? randomCaptchaCode();
	const id = randomToken(18);
	captchaStore.set(id, { codeHash: sha256Hex(code.toUpperCase()), expiresAt: now + CAPTCHA_TTL_MS });
	return { id, image: captchaImageDataUrl(code), expiresInSeconds: Math.floor(CAPTCHA_TTL_MS / 1000) };
}

/**
 * 校验图形验证码。一次性消费：无论成功还是失败都立即销毁，
 * 失败即销毁可彻底阻断同一挑战的重放与批量猜解。
 */
export function verifyCaptchaChallenge(
	id: unknown,
	answer: unknown,
	options?: { now?: () => number },
): { ok: true } | { ok: false; error: string } {
	if (typeof id !== "string" || !id) return { ok: false, error: "请先获取图形验证码" };
	if (typeof answer !== "string" || !answer.trim()) return { ok: false, error: "请填写图形验证码" };
	const now = (options?.now ?? Date.now)();
	const challenge = captchaStore.get(id);
	if (!challenge) return { ok: false, error: "图形验证码已失效，请点击图片刷新" };
	captchaStore.delete(id);
	if (challenge.expiresAt <= now) return { ok: false, error: "图形验证码已过期，请点击图片刷新" };
	const normalized = answer.trim().replace(/\s+/gu, "").toUpperCase();
	if (!constantTimeEqual(sha256Hex(normalized), challenge.codeHash)) {
		return { ok: false, error: "图形验证码错误，请点击图片刷新后重试" };
	}
	return { ok: true };
}

/** 测试/运维用：清空内存中的验证码。 */
export function resetCaptchaStore() {
	captchaStore.clear();
}
