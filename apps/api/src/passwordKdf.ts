import { scrypt, type BinaryLike } from "node:crypto";
import { promisify } from "node:util";

const scryptAsync = promisify(scrypt) as (
	password: BinaryLike,
	salt: BinaryLike,
	keylen: number,
) => Promise<Buffer>;

export async function derivePassword(password: string, salt: string, keylen: number) {
	const derived = await scryptAsync(password, salt, keylen);
	return Buffer.isBuffer(derived) ? derived : Buffer.from(derived);
}
