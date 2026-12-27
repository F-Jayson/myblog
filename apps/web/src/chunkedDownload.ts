/**
 * 用多个 Range 请求绕开 CDN 的“单请求下载限速”。
 *
 * EdgeOne 对单个 HTTP 请求的限速会在前 10 MB 后生效；把每个请求压在 9.5 MiB
 * 以内，后续请求会重新获得完整额度。这里顺序请求而不是并发：游客档每个 IP
 * 只允许一个下载并发，并发只会拿到 429。
 */

export const GITHUB_CHUNK_SIZE = 9_961_472;

export type GithubChunkErrorCode =
	| "RANGE_UNSUPPORTED"
	| "RATE_LIMITED"
	| "HTTP_ERROR"
	| "CHUNK_TOO_LARGE"
	| "EMPTY_CHUNK";

export class GithubChunkError extends Error {
	readonly code: GithubChunkErrorCode;
	readonly status: number;

	constructor(message: string, code: GithubChunkErrorCode, status = 0) {
		super(message);
		this.name = "GithubChunkError";
		this.code = code;
		this.status = status;
	}
}

export interface GithubChunkProgress {
	readonly downloaded: number;
	readonly chunks: number;
	readonly totalBytes?: number;
}

export interface GithubChunkedDownloadOptions {
	readonly fetcher?: typeof fetch;
	readonly chunkSize?: number;
	readonly maxRetries?: number;
	readonly sleep?: (ms: number) => Promise<void>;
	readonly signal?: AbortSignal;
	readonly onChunk?: (chunk: Uint8Array, progress: GithubChunkProgress) => void | Promise<void>;
}

export interface GithubChunkedDownloadResult {
	readonly bytes: number;
	readonly chunks: number;
}

function retryDelayMs(response: Response, attempt: number): number {
	const header = response.headers.get("retry-after");
	if (header) {
		const seconds = Number(header);
		if (Number.isFinite(seconds) && seconds > 0) return Math.ceil(seconds * 1000);
		const at = Date.parse(header);
		if (Number.isFinite(at)) return Math.max(1000, at - Date.now());
	}
	return Math.max(1000, 1000 * (attempt + 1));
}

async function requestChunk(
	url: string,
	start: number,
	end: number,
	options: GithubChunkedDownloadOptions,
	fetcher: typeof fetch,
	maxRetries: number,
): Promise<Response> {
	const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
	for (let attempt = 0; ; attempt += 1) {
		const response = await fetcher(url, {
			headers: { Range: `bytes=${start}-${end}` },
			cache: "no-store",
			redirect: "follow",
			signal: options.signal,
		});
		if (response.status !== 429 || attempt >= maxRetries) return response;
		await response.body?.cancel().catch(() => undefined);
		await sleep(retryDelayMs(response, attempt));
	}
}

/**
 * 顺序拉取整个文件。服务器返回 200 说明它忽略了 Range，调用方应回退到普通下载；
 * 返回 416 说明上一块刚好读到文件末尾，属于正常结束。
 */
export async function downloadGithubFileInChunks(
	url: string,
	options: GithubChunkedDownloadOptions = {},
): Promise<GithubChunkedDownloadResult> {
	const fetcher = options.fetcher ?? fetch;
	const chunkSize = Math.max(1, Math.floor(options.chunkSize ?? GITHUB_CHUNK_SIZE));
	const maxRetries = Math.max(0, Math.floor(options.maxRetries ?? 2));
	let start = 0;
	let bytes = 0;
	let chunks = 0;
	let totalBytes: number | undefined;

	for (;;) {
		if (options.signal?.aborted) {
			throw new DOMException("下载已取消", "AbortError");
		}
		const response = await requestChunk(url, start, start + chunkSize - 1, options, fetcher, maxRetries);
		if (response.status === 416) {
			if (chunks === 0) {
				throw new GithubChunkError("服务器拒绝了分片请求（HTTP 416）", "HTTP_ERROR", 416);
			}
			return { bytes, chunks };
		}
		if (response.status === 429) {
			await response.body?.cancel().catch(() => undefined);
			throw new GithubChunkError("下载请求过于频繁，请稍后重试。", "RATE_LIMITED", 429);
		}
		if (response.status === 200) {
			await response.body?.cancel().catch(() => undefined);
			throw new GithubChunkError("服务器不支持 Range 下载，请改用普通下载。", "RANGE_UNSUPPORTED", 200);
		}
		if (response.status !== 206) {
			await response.body?.cancel().catch(() => undefined);
			throw new GithubChunkError(`分片下载失败（HTTP ${response.status}）`, "HTTP_ERROR", response.status);
		}

		const length = Number(response.headers.get("content-length"));
		if (Number.isFinite(length) && length > chunkSize) {
			await response.body?.cancel().catch(() => undefined);
			throw new GithubChunkError("服务器返回的分片超过请求大小，请改用普通下载。", "CHUNK_TOO_LARGE", 206);
		}
		const contentRange = response.headers.get("content-range");
		const totalMatch = contentRange?.match(/\/(\d+)\s*$/u);
		if (totalMatch) {
			const parsedTotal = Number(totalMatch[1]);
			if (Number.isFinite(parsedTotal) && parsedTotal > 0) totalBytes = parsedTotal;
		}
		const chunk = new Uint8Array(await response.arrayBuffer());
		if (chunk.byteLength === 0) {
			throw new GithubChunkError("服务器返回了空分片，下载已中止。", "EMPTY_CHUNK", 206);
		}
		if (chunk.byteLength > chunkSize) {
			throw new GithubChunkError("服务器返回的分片超过请求大小，请改用普通下载。", "CHUNK_TOO_LARGE", 206);
		}
		bytes += chunk.byteLength;
		chunks += 1;
		await options.onChunk?.(chunk, { downloaded: bytes, chunks, totalBytes });
		if (chunk.byteLength < chunkSize) return { bytes, chunks };
		start += chunk.byteLength;
	}
}
