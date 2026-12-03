const DB_NAME = "jayson-blog";
const STORE = "wallpapers";
const DB_VERSION = 1;
const MAX_ITEMS = 8;
const MAX_BYTES = 8 * 1024 * 1024;

type WallpaperRecord = {
	id?: number;
	blob: Blob;
	filename: string;
	createdAt: number;
	fingerprint: string;
};

export type CachedWallpaper = {
	blob: Blob;
	filename: string;
};

let databasePromise: Promise<IDBDatabase> | null = null;
let primed: CachedWallpaper | null | undefined;
let priming: Promise<CachedWallpaper | null> | null = null;

function openDatabase() {
	if (typeof indexedDB === "undefined") return Promise.reject(new Error("indexedDB unavailable"));
	if (!databasePromise) {
		databasePromise = new Promise((resolve, reject) => {
			const request = indexedDB.open(DB_NAME, DB_VERSION);
			request.onupgradeneeded = () => {
				const db = request.result;
				if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: "id", autoIncrement: true });
			};
			request.onblocked = () => {
				// [245] 其他标签页还持有旧版本连接：重置缓存，等下次重试
				databasePromise = null;
				reject(new Error("indexedDB open blocked"));
			};
			request.onsuccess = () => {
				const db = request.result;
				// [245] 连接被别的标签页升级/浏览器强制关闭后，缓存实例会变成已关闭状态，
				// 后续读写全部抛 InvalidStateError，这里重置以便下次重新打开。
				db.onversionchange = () => {
					databasePromise = null;
					try { db.close(); } catch { /* 忽略关闭异常 */ }
				};
				db.onclose = () => {
					databasePromise = null;
				};
				resolve(db);
			};
			request.onerror = () => {
				databasePromise = null;
				reject(request.error ?? new Error("indexedDB open failed"));
			};
		});
	}
	return databasePromise;
}

async function fingerprintBlob(blob: Blob) {
	const slice = new Uint8Array(await blob.slice(0, 65536).arrayBuffer());
	let hash = blob.size >>> 0;
	for (let index = 0; index < slice.length; index += 97) hash = (Math.imul(hash, 33) + slice[index]) >>> 0;
	return `${blob.type}:${blob.size}:${hash.toString(16)}`;
}

async function readRandomWallpaper(): Promise<CachedWallpaper | null> {
	const db = await openDatabase();
	// [246] 原来用 getAll() 把最多 8 条（总计数十 MB）的 Blob 全部反序列化，
	// 只为随机挑一条。这里先只取 key，再按随机顺序逐条 get，命中即停。
	const keys = await new Promise<IDBValidKey[]>((resolve, reject) => {
		const request = db.transaction(STORE, "readonly").objectStore(STORE).getAllKeys();
		request.onsuccess = () => resolve(Array.from((request.result as IDBValidKey[]) || []));
		request.onerror = () => reject(request.error ?? new Error("wallpaper cache key read failed"));
	});
	for (let index = keys.length - 1; index > 0; index -= 1) {
		const swap = Math.floor(Math.random() * (index + 1));
		[keys[index], keys[swap]] = [keys[swap] as IDBValidKey, keys[index] as IDBValidKey];
	}
	for (const key of keys) {
		const row = await new Promise<WallpaperRecord | undefined>((resolve, reject) => {
			const request = db.transaction(STORE, "readonly").objectStore(STORE).get(key);
			request.onsuccess = () => resolve(request.result as WallpaperRecord | undefined);
			request.onerror = () => reject(request.error ?? new Error("wallpaper cache read failed"));
		});
		if (row?.blob instanceof Blob && row.blob.size > 32) {
			return { blob: row.blob, filename: row.filename || "wallpaper.jpg" };
		}
	}
	return null;
}

export function peekPrimedWallpaper() {
	return primed ?? null;
}

export function primeWallpaperCache() {
	if (primed) return Promise.resolve(primed);
	if (priming) return priming;
	priming = readRandomWallpaper().then((item) => {
		if (item) primed = item;
		return item;
	}).catch(() => {
		return null;
	}).finally(() => {
		// 无论成功失败都释放 in-flight 标记：失败后下次还能重试，不会永久缓存 null。
		priming = null;
	});
	return priming;
}

export async function rememberWallpaper(blob: Blob, filename: string) {
	if (blob.size < 32 || blob.size > MAX_BYTES) return;
	try {
		const fingerprint = await fingerprintBlob(blob);
		const db = await openDatabase();
		const record = { blob, filename: filename || "wallpaper.jpg", createdAt: Date.now(), fingerprint } satisfies WallpaperRecord;
		const stored = await new Promise<boolean>((resolve, reject) => {
			const tx = db.transaction(STORE, "readwrite");
			const store = tx.objectStore(STORE);
			const existing = store.getAll();
			let written = false;
			existing.onsuccess = () => {
				const rows = ((existing.result as WallpaperRecord[]) || []).filter((row) => row.id != null);
				if (rows.some((row) => row.fingerprint === fingerprint)) return;
				store.add(record);
				written = true;
				const overflow = rows.length + 1 - MAX_ITEMS;
				if (overflow > 0) {
					const oldest = [...rows].sort((left, right) => left.createdAt - right.createdAt).slice(0, overflow);
					for (const row of oldest) store.delete(row.id as number);
				}
			};
			tx.oncomplete = () => resolve(written);
			tx.onerror = () => reject(tx.error ?? new Error("wallpaper cache write failed"));
			tx.onabort = () => reject(tx.error ?? new Error("wallpaper cache write aborted"));
		});
		// [247] 写入成功后同步 primed，否则同会话内再次 peek/prime 仍会拿到旧壁纸，
		// 表现为每次刷新先闪一下过期图片再被替换。
		if (stored) primed = { blob, filename: record.filename };
	} catch (error) {
		// [248] 缓存失败不影响当次壁纸渲染，但保留诊断信息，便于排查配额/隐私模式问题
		if (import.meta.env.DEV) console.warn("[wallpaperCache] 写入缓存失败，本次继续使用网络壁纸", error);
	}
}

if (typeof window !== "undefined") void primeWallpaperCache();
