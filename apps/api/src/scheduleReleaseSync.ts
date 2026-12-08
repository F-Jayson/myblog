import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { createWriteStream } from "node:fs";
import { unlink } from "node:fs/promises";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { adminDriveFilePath, driveDownloadUrl, normalizeDriveFileName } from "./adminDrive.js";
import { config } from "./config.js";
import { createAdminDriveFile, listAdminUsers } from "./repository.js";

export type ScheduleReleaseAssetRecord = {
	abi: string;
	driveFileId?: number | null;
	fileName: string;
	downloadUrl: string;
	byteSize: number;
};

export type ScheduleReleaseRecord = {
	id: string;
	versionName: string;
	versionCode: number;
	releaseNotes: string;
	driveFileId: number | null;
	downloadUrl: string;
	fileName: string;
	byteSize: number;
	publishedAt: string;
	assets?: ScheduleReleaseAssetRecord[];
	isActive?: boolean;
	forceUpdate?: boolean;
};

export type GithubReleaseSyncStatus = {
	repo: string;
	webhookConfigured: boolean;
	autoSyncMinutes: number;
	syncing: boolean;
	lastSyncAt: string | null;
	lastSyncOutcome: "idle" | "synced" | "up_to_date" | "error";
	lastSyncMessage: string;
	lastSyncedVersion: string | null;
};

export type SyncFromGithubResult = {
	synced: boolean;
	skipped: boolean;
	message: string;
	release: ScheduleReleaseRecord;
	releases: ScheduleReleaseRecord[];
	githubSync: GithubReleaseSyncStatus;
};

type GithubApiAsset = {
	name?: string;
	size?: number;
	browser_download_url?: string;
};

type GithubApiRelease = {
	tag_name?: string;
	name?: string;
	body?: string;
	published_at?: string;
	draft?: boolean;
	prerelease?: boolean;
	assets?: GithubApiAsset[];
};

const MAX_APK_BYTES = 250 * 1024 * 1024;
const MAX_CHECKSUM_BYTES = 64 * 1024;
const MAX_REDIRECTS = 6;
const DOWNLOAD_TIMEOUT_MS = 120_000;
const API_TIMEOUT_MS = 20_000;

const TRUSTED_GITHUB_HOSTS = new Set([
	"github.com",
	"api.github.com",
	"objects.githubusercontent.com",
	"release-assets.githubusercontent.com",
]);

export function parseAbiFromApkName(fileName: string): string {
	const lower = fileName.toLowerCase();
	if (lower.includes("arm64-v8a") || lower.includes("arm64") || lower.includes("aarch64")) {
		return "arm64-v8a";
	}
	if (lower.includes("armeabi-v7a") || lower.includes("armv7")) {
		return "armeabi-v7a";
	}
	if (lower.includes("x86_64") || lower.includes("amd64")) {
		return "x86_64";
	}
	if (lower.includes("x86")) {
		return "x86";
	}
	return "universal";
}

export function parseSha256Sums(content: string): Map<string, string> {
	const map = new Map<string, string>();
	for (const rawLine of content.split(/\r?\n/u)) {
		const line = rawLine.trim();
		if (!line) continue;
		const match = /^([a-fA-F0-9]{64})\s+\*?(.+)$/u.exec(line);
		if (!match) continue;
		const digest = match[1]!.toLowerCase();
		const name = normalizeDriveFileName(match[2]!.trim());
		if (name) {
			map.set(name.toLowerCase(), digest);
		}
	}
	return map;
}

export function deriveVersionCode(
	versionName: string,
	existingMaxCode: number,
	explicitCode?: number | null,
): number {
	if (typeof explicitCode === "number" && Number.isInteger(explicitCode) && explicitCode > 0) {
		return explicitCode;
	}
	const clean = versionName.trim().replace(/^[vV]/u, "");
	const match = /^(\d+)\.(\d+)\.(\d+)/u.exec(clean);
	if (match) {
		const major = Number(match[1]);
		const minor = Number(match[2]);
		const patch = Number(match[3]);
		const semverCode = major * 10000 + minor * 100 + patch;
		if (Number.isSafeInteger(semverCode) && semverCode > existingMaxCode) {
			return semverCode;
		}
	}
	return Math.max(1, existingMaxCode + 1);
}

export function isTrustedGitHubAssetUrl(rawUrl: string): boolean {
	try {
		const parsed = new URL(rawUrl);
		if (parsed.protocol !== "https:") return false;
		const host = parsed.hostname.toLowerCase();
		if (TRUSTED_GITHUB_HOSTS.has(host)) return true;
		return host.endsWith(".githubusercontent.com");
	} catch {
		return false;
	}
}

export function verifySyncToken(provided: string | undefined | null, expected: string): boolean {
	const a = (provided ?? "").trim();
	const b = expected.trim();
	if (!a || !b) return false;
	const hashA = createHash("sha256").update(a, "utf8").digest();
	const hashB = createHash("sha256").update(b, "utf8").digest();
	return timingSafeEqual(hashA, hashB);
}

function normalizeRepoSlug(raw: string): { owner: string; repo: string } {
	const parts = raw.trim().replace(/^\/+|\/+$/gu, "").split("/");
	if (parts.length !== 2 || !/^[A-Za-z0-9._-]+$/u.test(parts[0]!) || !/^[A-Za-z0-9._-]+$/u.test(parts[1]!)) {
		throw new Error(`无效的 GitHub 仓库配置：${raw}`);
	}
	return { owner: parts[0]!, repo: parts[1]! };
}

function githubHeaders(accept: string): Record<string, string> {
	const headers: Record<string, string> = {
		Accept: accept,
		"User-Agent": "Jayson-Blog-Schedule-Release-Sync/1.0",
	};
	if (config.scheduleReleaseSync.githubToken) {
		headers.Authorization = `Bearer ${config.scheduleReleaseSync.githubToken}`;
	}
	return headers;
}

async function fetchWithTrustedRedirects(
	initialUrl: string,
	headers: Record<string, string>,
	timeoutMs: number,
): Promise<Response> {
	let currentUrl = initialUrl;
	for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
		if (!isTrustedGitHubAssetUrl(currentUrl)) {
			throw new Error(`拒绝访问非受信任的下载地址：${currentUrl}`);
		}
		const controller = new AbortController();
		const timer = setTimeout(() => controller.abort(), timeoutMs);
		try {
			// Redirects to *.githubusercontent.com must not carry GitHub API auth headers
			const reqHeaders = new URL(currentUrl).hostname.toLowerCase() === "api.github.com"
				? headers
				: { "User-Agent": headers["User-Agent"] ?? "Jayson-Blog-Schedule-Release-Sync/1.0" };
			const response = await fetch(currentUrl, {
				method: "GET",
				headers: reqHeaders,
				redirect: "manual",
				signal: controller.signal,
			});
			if (response.status >= 300 && response.status < 400) {
				const location = response.headers.get("location");
				if (!location) {
					throw new Error(`下载重定向缺少 Location 头 (HTTP ${response.status})`);
				}
				currentUrl = new URL(location, currentUrl).href;
				await response.body?.cancel().catch(() => undefined);
				continue;
			}
			return response;
		} finally {
			clearTimeout(timer);
		}
	}
	throw new Error("下载重定向次数过多");
}

async function downloadApkToAdminDriveDisk(
	assetUrl: string,
	adminDriveRoot: string,
): Promise<{ storageName: string; fullPath: string; byteSize: number; sha256: string }> {
	const response = await fetchWithTrustedRedirects(
		assetUrl,
		githubHeaders("application/octet-stream"),
		DOWNLOAD_TIMEOUT_MS,
	);
	if (!response.ok || !response.body) {
		throw new Error(`下载 APK 失败 (HTTP ${response.status})`);
	}

	const declaredLen = Number(response.headers.get("content-length") || "0");
	if (Number.isFinite(declaredLen) && declaredLen > MAX_APK_BYTES) {
		await response.body.cancel().catch(() => undefined);
		throw new Error(`APK 体积超出上限 (${declaredLen} bytes)`);
	}

	const storageName = randomBytes(32).toString("hex");
	const fullPath = adminDriveFilePath(adminDriveRoot, storageName);
	if (!fullPath) {
		throw new Error("无法生成合法的网盘存储路径");
	}

	const hasher = createHash("sha256");
	let byteSize = 0;

	const webStream = response.body;
	const nodeReadable = Readable.fromWeb(webStream as unknown as import("node:stream/web").ReadableStream);

	const writeStream = createWriteStream(fullPath, { flags: "wx" });
	try {
		await pipeline(
			nodeReadable,
			async function* (source) {
				for await (const chunk of source) {
					const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
					byteSize += buf.length;
					if (byteSize > MAX_APK_BYTES) {
						throw new Error("APK 下载流超出体积上限");
					}
					hasher.update(buf);
					yield buf;
				}
			},
			writeStream,
		);
	} catch (error) {
		await unlink(fullPath).catch(() => undefined);
		throw error;
	}

	if (byteSize < 1024) {
		await unlink(fullPath).catch(() => undefined);
		throw new Error("下载的 APK 文件内容异常过小");
	}

	return {
		storageName,
		fullPath,
		byteSize,
		sha256: hasher.digest("hex"),
	};
}

let syncInFlight: Promise<SyncFromGithubResult> | null = null;
const syncState: {
	lastSyncAt: string | null;
	lastSyncOutcome: "idle" | "synced" | "up_to_date" | "error";
	lastSyncMessage: string;
	lastSyncedVersion: string | null;
} = {
	lastSyncAt: null,
	lastSyncOutcome: "idle",
	lastSyncMessage: "",
	lastSyncedVersion: null,
};

export function getScheduleGithubSyncStatus(): GithubReleaseSyncStatus {
	return {
		repo: config.scheduleReleaseSync.githubRepo,
		webhookConfigured: Boolean(config.scheduleReleaseSync.syncToken),
		autoSyncMinutes: config.scheduleReleaseSync.autoSyncMinutes,
		syncing: Boolean(syncInFlight),
		lastSyncAt: syncState.lastSyncAt,
		lastSyncOutcome: syncState.lastSyncOutcome,
		lastSyncMessage: syncState.lastSyncMessage,
		lastSyncedVersion: syncState.lastSyncedVersion,
	};
}

export async function syncScheduleReleaseFromGithub(deps: {
	adminDriveRoot: string;
	publicOrigin: string;
	ownerAdmin?: { id: number | null; username: string } | null;
	getReleasesList: () => Promise<ScheduleReleaseRecord[]>;
	saveReleases: (list: ScheduleReleaseRecord[], active: ScheduleReleaseRecord) => Promise<void>;
	tag?: string;
	force?: boolean;
	forceUpdate?: boolean;
	versionCode?: number | null;
}): Promise<SyncFromGithubResult> {
	if (syncInFlight) {
		return syncInFlight;
	}

	const run = async (): Promise<SyncFromGithubResult> => {
		const { owner, repo } = normalizeRepoSlug(config.scheduleReleaseSync.githubRepo);
		const requestedTag = deps.tag?.trim() || "";
		const apiUrl = requestedTag
			? `https://api.github.com/repos/${owner}/${repo}/releases/tags/${encodeURIComponent(requestedTag)}`
			: `https://api.github.com/repos/${owner}/${repo}/releases/latest`;

		const apiRes = await fetchWithTrustedRedirects(
			apiUrl,
			githubHeaders("application/vnd.github+json"),
			API_TIMEOUT_MS,
		);
		if (apiRes.status === 404) {
			throw new Error(
				requestedTag
					? `GitHub 仓库 ${owner}/${repo} 中未找到标签 ${requestedTag} 对应的 Release`
					: `GitHub 仓库 ${owner}/${repo} 尚未发布正式 Release`,
			);
		}
		if (!apiRes.ok) {
			const detail = await apiRes.text().catch(() => "");
			throw new Error(`查询 GitHub Releases 失败 (HTTP ${apiRes.status}): ${detail.slice(0, 160)}`);
		}

		const ghRelease = (await apiRes.json()) as GithubApiRelease;
		const rawTag = String(ghRelease.tag_name ?? "").trim();
		const versionName = rawTag.replace(/^[vV]/u, "").trim();
		if (!versionName) {
			throw new Error("GitHub Release 缺少有效的 tag_name");
		}

		const existingList = await deps.getReleasesList();
		const existingMatch = existingList.find(
			(item) => item.versionName.trim().replace(/^[vV]/u, "") === versionName,
		);
		if (existingMatch && !deps.force) {
			syncState.lastSyncAt = new Date().toISOString();
			syncState.lastSyncOutcome = "up_to_date";
			syncState.lastSyncMessage = `已是最新版本 v${versionName}，无需重复拉取`;
			syncState.lastSyncedVersion = versionName;
			return {
				synced: false,
				skipped: true,
				message: syncState.lastSyncMessage,
				release: existingMatch,
				releases: existingList,
				githubSync: getScheduleGithubSyncStatus(),
			};
		}

		const rawAssets = Array.isArray(ghRelease.assets) ? ghRelease.assets : [];
		const apkAssets = rawAssets.filter(
			(asset): asset is Required<Pick<GithubApiAsset, "name" | "browser_download_url">> & GithubApiAsset =>
				typeof asset?.name === "string" &&
				asset.name.toLowerCase().endsWith(".apk") &&
				typeof asset?.browser_download_url === "string" &&
				isTrustedGitHubAssetUrl(asset.browser_download_url),
		);
		if (apkAssets.length === 0) {
			throw new Error(`GitHub Release ${rawTag} 中未包含 .apk 安装包附件`);
		}

		// 可选校验文件 SHA256SUMS.txt
		let expectedChecksums = new Map<string, string>();
		const checksumAsset = rawAssets.find(
			(asset) =>
				typeof asset?.name === "string" &&
				asset.name.toLowerCase() === "sha256sums.txt" &&
				typeof asset?.browser_download_url === "string" &&
				isTrustedGitHubAssetUrl(asset.browser_download_url),
		);
		if (checksumAsset?.browser_download_url) {
			try {
				const sumRes = await fetchWithTrustedRedirects(
					checksumAsset.browser_download_url,
					githubHeaders("text/plain"),
					API_TIMEOUT_MS,
				);
				if (sumRes.ok) {
					const sumText = (await sumRes.text()).slice(0, MAX_CHECKSUM_BYTES);
					expectedChecksums = parseSha256Sums(sumText);
				}
			} catch {
				// 校验文件下载异常不阻断，但若成功拉取则严格比对
			}
		}

		// 确定网盘归属管理员（后台手动触发用当前管理员；Webhook/定时巡检取首位启用管理员）
		let ownerAdminId: number | null = deps.ownerAdmin?.id ?? null;
		let ownerUsername = deps.ownerAdmin?.username?.trim() || "";
		if (ownerAdminId === null || !ownerUsername) {
			const admins = await listAdminUsers().catch(() => []);
			const primaryAdmin = admins.find((item) => item.isActive && item.role === "superadmin")
				?? admins.find((item) => item.isActive)
				?? admins[0];
			if (primaryAdmin) {
				ownerAdminId = primaryAdmin.id;
				ownerUsername = primaryAdmin.username.slice(0, 60);
			} else {
				ownerAdminId = null;
				ownerUsername = config.adminName.slice(0, 60) || "admin";
			}
		}

		const writtenDiskPaths: string[] = [];
		const storedAssets: ScheduleReleaseAssetRecord[] = [];
		try {
			for (const asset of apkAssets) {
				const safeName = normalizeDriveFileName(asset.name);
				const downloaded = await downloadApkToAdminDriveDisk(asset.browser_download_url, deps.adminDriveRoot);
				writtenDiskPaths.push(downloaded.fullPath);

				const expectedHash = expectedChecksums.get(safeName.toLowerCase());
				if (expectedHash && expectedHash !== downloaded.sha256) {
					throw new Error(`APK 完整性校验失败（${safeName} SHA-256 不匹配）`);
				}

				const publicToken = randomBytes(32).toString("base64url");
				const saved = await createAdminDriveFile({
					ownerAdminId,
					ownerUsername,
					originalName: safeName,
					storageName: downloaded.storageName,
					mimeType: "application/vnd.android.package-archive",
					byteSize: downloaded.byteSize,
					publicToken,
				});

				storedAssets.push({
					abi: parseAbiFromApkName(safeName),
					driveFileId: saved.id,
					fileName: saved.originalName,
					downloadUrl: driveDownloadUrl(deps.publicOrigin, saved.publicToken, saved.originalName),
					byteSize: saved.byteSize,
				});
			}
		} catch (error) {
			await Promise.all(writtenDiskPaths.map((p) => unlink(p).catch(() => undefined)));
			throw error;
		}

		const primaryAsset =
			storedAssets.find((a) => a.abi === "arm64-v8a")
			?? storedAssets.find((a) => a.abi === "universal")
			?? storedAssets[0]!;

		const existingMaxCode = existingList.reduce(
			(max, item) => Math.max(max, Number(item.versionCode) || 0),
			0,
		);
		const versionCode = deriveVersionCode(versionName, existingMaxCode, deps.versionCode);
		const notes = String(ghRelease.body ?? "").trim() || `从 GitHub Release ${rawTag} 自动同步发布。`;
		const inferredForce =
			typeof deps.forceUpdate === "boolean"
				? deps.forceUpdate
				: /\[force-update\]|【强制更新】/iu.test(notes);

		const newRelease: ScheduleReleaseRecord = {
			id: `rel_${Date.now()}_${randomBytes(3).toString("hex")}`,
			versionName,
			versionCode,
			releaseNotes: notes.slice(0, 10000),
			driveFileId: primaryAsset.driveFileId ?? null,
			downloadUrl: primaryAsset.downloadUrl,
			fileName: primaryAsset.fileName,
			byteSize: primaryAsset.byteSize,
			publishedAt: ghRelease.published_at || new Date().toISOString(),
			assets: storedAssets,
			isActive: true,
			forceUpdate: inferredForce,
		};

		const updatedList = [
			newRelease,
			...existingList.map((item) => ({ ...item, isActive: false })),
		];
		await deps.saveReleases(updatedList, newRelease);

		syncState.lastSyncAt = new Date().toISOString();
		syncState.lastSyncOutcome = "synced";
		syncState.lastSyncMessage = `已从 GitHub 自动拉取并发布 v${versionName}（共 ${storedAssets.length} 个架构包）`;
		syncState.lastSyncedVersion = versionName;

		return {
			synced: true,
			skipped: false,
			message: syncState.lastSyncMessage,
			release: newRelease,
			releases: updatedList,
			githubSync: getScheduleGithubSyncStatus(),
		};
	};

	const promise = run().catch((error: unknown) => {
		syncState.lastSyncAt = new Date().toISOString();
		syncState.lastSyncOutcome = "error";
		syncState.lastSyncMessage = error instanceof Error ? error.message : String(error);
		throw error;
	});
	syncInFlight = promise;
	try {
		return await promise;
	} finally {
		if (syncInFlight === promise) {
			syncInFlight = null;
		}
	}
}
