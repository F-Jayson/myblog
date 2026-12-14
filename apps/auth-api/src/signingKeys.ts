import { config } from "./config.js";
import { generateRsaSigningKey, type RsaPublicJwk } from "./crypto.js";
import type { AuthStore, SigningKeyRecord } from "./repository.js";

export type SigningKeySnapshot = { active: SigningKeyRecord; all: SigningKeyRecord[] };

/**
 * 签名密钥管理：进程内缓存当前密钥，避免每次签 token 都查库。
 * 库里没有密钥时原子地生成一把并落库（幂等，多实例并发最坏只会多一把非活动密钥）。
 */
export function createSigningKeyManager(store: AuthStore, options?: { rotationMs?: number }) {
	const rotationMs = options?.rotationMs ?? 0;
	let cache: { snapshot: SigningKeySnapshot; at: number } | null = null;

	async function load(): Promise<SigningKeySnapshot> {
		const existing = await store.listActiveSigningKeys();
		if (existing.length) {
			// listActiveSigningKeys 已按 created_at DESC 排序，第一个即当前签名密钥。
			const [active, ...rest] = existing as [SigningKeyRecord, ...SigningKeyRecord[]];
			return { active, all: [active, ...rest] };
		}
		const generated = generateRsaSigningKey();
		const record: SigningKeyRecord = {
			kid: generated.kid,
			privatePem: generated.privatePem,
			publicJwk: generated.publicJwk as unknown as Record<string, unknown>,
			active: true,
			createdAt: new Date().toISOString(),
		};
		try {
			await store.insertSigningKey(record);
		} catch (error) {
			// 并发场景下另一实例可能刚写入：重新读取一次即可。
			const retry = await store.listActiveSigningKeys();
			if (retry.length) {
				const [active, ...rest] = retry as [SigningKeyRecord, ...SigningKeyRecord[]];
				return { active, all: [active, ...rest] };
			}
			throw error;
		}
		return { active: record, all: [record] };
	}

	return async function signingKeys(): Promise<SigningKeySnapshot> {
		const now = Date.now();
		if (cache && (rotationMs <= 0 || now - cache.at < rotationMs)) return cache.snapshot;
		const snapshot = await load();
		cache = { snapshot, at: now };
		return snapshot;
	};
}

export function publicJwks(snapshot: SigningKeySnapshot): { keys: RsaPublicJwk[] } {
	return { keys: snapshot.all.map((key) => key.publicJwk as unknown as RsaPublicJwk) };
}

export const defaultRotationMs = 5 * 60 * 1000;

export function createDefaultSigningKeyManager(store: AuthStore) {
	return createSigningKeyManager(store, { rotationMs: defaultRotationMs });
}

export const defaultIssuer = config.issuer;
