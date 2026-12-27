const SCOPE_PREFIX = "/tools/__github_download__";
const CHUNK_SIZE = 9_961_472;
const CONCURRENCY = 3;
const MAX_RETRIES = 2;

self.addEventListener("install", () => {
	void self.skipWaiting();
});

self.addEventListener("activate", (event) => {
	event.waitUntil(self.clients.claim());
});

function jsonResponse(body, status = 200) {
	return new Response(JSON.stringify(body), {
		status,
		headers: {
			"content-type": "application/json; charset=utf-8",
			"cache-control": "no-store",
		},
	});
}

function sleep(ms) {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

function retryDelay(response, attempt) {
	const header = response.headers.get("retry-after");
	if (header) {
		const seconds = Number(header);
		if (Number.isFinite(seconds) && seconds > 0) return Math.min(10_000, Math.ceil(seconds * 1000));
		const at = Date.parse(header);
		if (Number.isFinite(at)) return Math.max(1000, Math.min(10_000, at - Date.now()));
	}
	return Math.max(1000, 1000 * (attempt + 1));
}

async function fetchRange(ticketUrl, start, end, signal) {
	for (let attempt = 0; ; attempt += 1) {
		const response = await fetch(ticketUrl, {
			headers: { range: `bytes=${start}-${end}` },
			cache: "no-store",
			redirect: "follow",
			signal,
		});
		if (response.status !== 429 || attempt >= MAX_RETRIES) return response;
		await response.body?.cancel().catch(() => undefined);
		await sleep(retryDelay(response, attempt));
	}
}

function contentRangeTotal(response) {
	const value = response.headers.get("content-range");
	const match = value?.match(/\/(\d+)\s*$/u);
	const total = match ? Number(match[1]) : Number.NaN;
	return Number.isFinite(total) && total > 0 ? total : undefined;
}

async function readRange(response) {
	if (response.status === 416) return null;
	if (response.status === 429) {
		await response.body?.cancel().catch(() => undefined);
		throw new Error("下载请求过于频繁，请稍后重试。");
	}
	if (response.status === 200) {
		await response.body?.cancel().catch(() => undefined);
		const error = new Error("服务器不支持 Range 下载。");
		error.code = "RANGE_UNSUPPORTED";
		throw error;
	}
	if (response.status !== 206) {
		await response.body?.cancel().catch(() => undefined);
		throw new Error(`分片下载失败（HTTP ${response.status}）`);
	}
	const chunk = new Uint8Array(await response.arrayBuffer());
	if (chunk.byteLength === 0) throw new Error("服务器返回了空分片。");
	return { chunk, totalBytes: contentRangeTotal(response) };
}

function safeName(name) {
	const value = (name || "download.bin").replace(/[\r\n"\\]/g, "_").slice(0, 180);
	return value || "download.bin";
}

function downloadHeaders(name, totalBytes, contentType) {
	const fileName = safeName(name);
	const ascii = fileName.replace(/[^\x20-\x7e]/g, "_") || "download.bin";
	const headers = {
		"content-type": contentType || "application/octet-stream",
		"content-disposition": `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(fileName)}`,
		"cache-control": "no-store",
		"x-content-type-options": "nosniff",
	};
	if (totalBytes !== undefined && Number.isFinite(totalBytes) && totalBytes > 0) {
		headers["content-length"] = String(totalBytes);
	}
	return headers;
}

function knownLengthStream(first, ticketUrl, totalBytes, name, contentType) {
	const totalChunks = Math.ceil(totalBytes / CHUNK_SIZE);
	if (totalChunks <= 1) {
		return new Response(first.chunk, { headers: downloadHeaders(name, totalBytes, contentType) });
	}
	const abort = new AbortController();
	const stream = new ReadableStream({
		start(controller) {
			const pending = new Map();
			let nextIndex = 1;
			let nextFlush = 1;
			const flush = () => {
				while (pending.has(nextFlush)) {
					controller.enqueue(pending.get(nextFlush));
					pending.delete(nextFlush);
					nextFlush += 1;
				}
			};
			controller.enqueue(first.chunk);
			const worker = async () => {
				for (;;) {
					const index = nextIndex;
					nextIndex += 1;
					if (index >= totalChunks) return;
					const start = index * CHUNK_SIZE;
					const end = Math.min(start + CHUNK_SIZE, totalBytes) - 1;
					const response = await fetchRange(ticketUrl, start, end, abort.signal);
					const result = await readRange(response);
					if (result === null) throw new Error("服务器提前结束了分片下载。");
					const expected = end - start + 1;
					if (result.chunk.byteLength !== expected) throw new Error("服务器返回的分片长度不完整。");
					pending.set(index, result.chunk);
					flush();
				}
			};
			void Promise.all(Array.from({ length: Math.min(CONCURRENCY, totalChunks - 1) }, () => worker()))
				.then(() => {
					flush();
					if (nextFlush !== totalChunks) throw new Error("分片没有全部到达。");
					controller.close();
				})
				.catch((error) => {
					abort.abort();
					controller.error(error);
				});
		},
		cancel() {
			abort.abort();
		},
	});
	return new Response(stream, { headers: downloadHeaders(name, totalBytes, contentType) });
}

function unknownLengthStream(first, ticketUrl, name, contentType) {
	const abort = new AbortController();
	const stream = new ReadableStream({
		start(controller) {
			controller.enqueue(first.chunk);
			void (async () => {
				let start = first.chunk.byteLength;
				if (first.chunk.byteLength >= CHUNK_SIZE) {
					for (;;) {
						const response = await fetchRange(ticketUrl, start, start + CHUNK_SIZE - 1, abort.signal);
						const result = await readRange(response);
						if (result === null) break;
						controller.enqueue(result.chunk);
						if (result.chunk.byteLength < CHUNK_SIZE) break;
						start += result.chunk.byteLength;
					}
				}
				controller.close();
			})().catch((error) => {
				abort.abort();
				controller.error(error);
			});
		},
		cancel() {
			abort.abort();
		},
	});
	return new Response(stream, { headers: downloadHeaders(name, undefined, contentType) });
}

async function downloadResponse(ticketUrl, name) {
	const firstResponse = await fetchRange(ticketUrl, 0, CHUNK_SIZE - 1, undefined);
	const contentType = firstResponse.headers.get("content-type") || "application/octet-stream";
	if (firstResponse.status === 200) {
		const total = Number(firstResponse.headers.get("content-length")) || undefined;
		return new Response(firstResponse.body, { headers: downloadHeaders(name, total, contentType) });
	}
	if (firstResponse.status === 416) {
		return new Response("下载链接已失效或文件为空。", { status: 416 });
	}
	const first = await readRange(firstResponse);
	if (first === null) return new Response("下载链接已失效或文件为空。", { status: 416 });
	const totalBytes = first.totalBytes;
	if (totalBytes === undefined) return unknownLengthStream(first, ticketUrl, name, contentType);
	if (first.chunk.byteLength !== Math.min(CHUNK_SIZE, totalBytes)) {
		throw new Error("首个分片长度不完整。");
	}
	return knownLengthStream(first, ticketUrl, totalBytes, name, contentType);
}

function errorResponse(error) {
	const message = error instanceof Error ? error.message : "下载失败。";
	return new Response(message, {
		status: 502,
		headers: {
			"content-type": "text/plain; charset=utf-8",
			"cache-control": "no-store",
		},
	});
}

self.addEventListener("fetch", (event) => {
	const url = new URL(event.request.url);
	if (url.origin !== self.location.origin) return;
	if (url.pathname === `${SCOPE_PREFIX}/health`) {
		event.respondWith(jsonResponse({ ok: true }));
		return;
	}
	if (url.pathname !== `${SCOPE_PREFIX}/download`) return;
	event.respondWith((async () => {
		try {
			const ticket = url.searchParams.get("ticket") || "";
			const ticketUrl = new URL(ticket, self.location.origin);
			if (ticketUrl.origin !== self.location.origin || !ticketUrl.pathname.startsWith("/api/tools/github/dl/")) {
				return new Response("下载链接无效。", { status: 400 });
			}
			return await downloadResponse(ticketUrl, url.searchParams.get("name") || "download.bin");
		} catch (error) {
			return errorResponse(error);
		}
	})());
});
