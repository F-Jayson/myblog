import { createHash, randomInt, timingSafeEqual } from "node:crypto";

export type EmailCodeScope = "register" | "reset";

/** 找回密码和注册共用同一张验证码表，用用途前缀把两种验证码隔开。 */
export function commentEmailCodeDigest(code: string, scope: EmailCodeScope = "register") {
	const material = scope === "reset" ? `reset:${code.trim()}` : code.trim();
	return createHash("sha256").update(material).digest("hex");
}

export function createEmailCode(nextInt: (min: number, max: number) => number = (min, max) => randomInt(min, max)) {
	return String(nextInt(100000, 1000000));
}

export function emailCodeMatches(code: string, storedHash: string, scope: EmailCodeScope = "register") {
	// timingSafeEqual 比较的是字节长度，必须先转成 Buffer 再比长度，否则多字节字符会抛 RangeError
	const expected = Buffer.from(commentEmailCodeDigest(code, scope), "utf8");
	const actual = Buffer.from(String(storedHash), "utf8");
	if (expected.length !== actual.length) return false;
	return timingSafeEqual(expected, actual);
}
