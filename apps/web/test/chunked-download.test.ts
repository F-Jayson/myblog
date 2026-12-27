import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { GithubChunkError, downloadGithubFileInChunks } from "../src/chunkedDownload.ts";

function body(...bytes: number[]): Uint8Array {
	return Uint8Array.from(bytes);
}

describe("GitHub 分片下载", () => {
	test("按顺序请求 Range，短块到达后停止", async () => {
		const responses = [
			new Response(body(1, 2, 3, 4), { status: 206 }),
			new Response(body(5, 6, 7, 8), { status: 206 }),
			new Response(body(9, 10), { status: 206 }),
		];
		const calls: Array<{ range: string; cache: string | undefined }> = [];
		const chunks: number[][] = [];
		const progress: number[] = [];

		const result = await downloadGithubFileInChunks("https://example.test/file", {
			chunkSize: 4,
			fetcher: async (_input, init) => {
				const headers = new Headers(init?.headers);
				calls.push({ range: headers.get("range") ?? "", cache: init?.cache });
				return responses.shift() ?? new Response(null, { status: 500 });
			},
			onChunk: (chunk, info) => {
				chunks.push([...chunk]);
				progress.push(info.downloaded);
			},
		});

		assert.deepEqual(calls, [
			{ range: "bytes=0-3", cache: "no-store" },
			{ range: "bytes=4-7", cache: "no-store" },
			{ range: "bytes=8-11", cache: "no-store" },
		]);
		assert.deepEqual(chunks, [[1, 2, 3, 4], [5, 6, 7, 8], [9, 10]]);
		assert.deepEqual(progress, [4, 8, 10]);
		assert.deepEqual(result, { bytes: 10, chunks: 3 });
	});

	test("429 按 Retry-After 等待后重试同一段", async () => {
		const responses = [
			new Response(null, { status: 429, headers: { "retry-after": "2" } }),
			new Response(body(1, 2, 3, 4), { status: 206 }),
			new Response(body(5), { status: 206 }),
		];
		const ranges: string[] = [];
		const sleeps: number[] = [];

		const result = await downloadGithubFileInChunks("https://example.test/file", {
			chunkSize: 4,
			fetcher: async (_input, init) => {
				ranges.push(new Headers(init?.headers).get("range") ?? "");
				return responses.shift() ?? new Response(null, { status: 500 });
			},
			sleep: async (ms) => {
				sleeps.push(ms);
			},
		});

		assert.deepEqual(ranges, ["bytes=0-3", "bytes=0-3", "bytes=4-7"]);
		assert.deepEqual(sleeps, [2000]);
		assert.deepEqual(result, { bytes: 5, chunks: 2 });
	});

	test("服务器忽略 Range 时抛出可回退的错误", async () => {
		let calls = 0;
		await assert.rejects(
			downloadGithubFileInChunks("https://example.test/file", {
				fetcher: async () => {
					calls += 1;
					return new Response(body(1, 2, 3), { status: 200 });
				},
			}),
			(error: unknown) => error instanceof GithubChunkError && error.code === "RANGE_UNSUPPORTED",
		);
		assert.equal(calls, 1);
	});

	test("整块下载完后收到 416 视为完成", async () => {
		const responses = [
			new Response(body(1, 2, 3, 4), { status: 206 }),
			new Response(null, { status: 416 }),
		];
		const result = await downloadGithubFileInChunks("https://example.test/file", {
			chunkSize: 4,
			fetcher: async () => responses.shift() ?? new Response(null, { status: 500 }),
		});
		assert.deepEqual(result, { bytes: 4, chunks: 1 });
	});

	test("429 重试次数耗尽后报限流错误", async () => {
		let calls = 0;
		await assert.rejects(
			downloadGithubFileInChunks("https://example.test/file", {
				maxRetries: 1,
				fetcher: async () => {
					calls += 1;
					return new Response(null, { status: 429, headers: { "retry-after": "1" } });
				},
				sleep: async () => undefined,
			}),
			(error: unknown) => error instanceof GithubChunkError && error.code === "RATE_LIMITED",
		);
		assert.equal(calls, 2);
	});

	test("从 Content-Range 解析文件总大小", async () => {
		const responses = [
			new Response(body(1, 2, 3, 4), { status: 206, headers: { "content-range": "bytes 0-3/10" } }),
			new Response(body(5, 6, 7, 8), { status: 206, headers: { "content-range": "bytes 4-7/10" } }),
			new Response(body(9, 10), { status: 206, headers: { "content-range": "bytes 8-9/10" } }),
		];
		const progress: Array<{ downloaded: number; totalBytes?: number }> = [];
		await downloadGithubFileInChunks("https://example.test/file", {
			chunkSize: 4,
			fetcher: async () => responses.shift() ?? new Response(null, { status: 500 }),
			onChunk: (_chunk, info) => {
				progress.push({ downloaded: info.downloaded, totalBytes: info.totalBytes });
			},
		});
		assert.deepEqual(progress, [
			{ downloaded: 4, totalBytes: 10 },
			{ downloaded: 8, totalBytes: 10 },
			{ downloaded: 10, totalBytes: 10 },
		]);
	});

	test("拿到总大小后可以并发下载，并按 index 组装", async () => {
		const parts: number[][] = [];
		const progress: Array<{ index: number; downloaded: number }> = [];
		let active = 0;
		let maxActive = 0;
		const fetcher = async (_input: RequestInfo | URL, init?: RequestInit) => {
			const range = new Headers(init?.headers).get("range") ?? "";
			active += 1;
			maxActive = Math.max(maxActive, active);
			await new Promise((resolve) => setTimeout(resolve, range === "bytes=4-7" ? 20 : 5));
			active -= 1;
			const chunks: Record<string, number[]> = {
				"bytes=0-3": [1, 2, 3, 4],
				"bytes=4-7": [5, 6, 7, 8],
				"bytes=8-9": [9, 10],
			};
			const bodyBytes = Uint8Array.from(chunks[range] ?? []);
			const contentRange = range === "bytes=0-3" ? "bytes 0-3/10" : range === "bytes=4-7" ? "bytes 4-7/10" : "bytes 8-9/10";
			return new Response(bodyBytes, { status: 206, headers: { "content-range": contentRange } });
		};

		const result = await downloadGithubFileInChunks("https://example.test/file", {
			chunkSize: 4,
			concurrency: 2,
			fetcher,
			onChunk: (chunk, info) => {
				parts[info.index] = [...chunk];
				progress.push({ index: info.index, downloaded: info.downloaded });
			},
		});

		assert.deepEqual(result, { bytes: 10, chunks: 3 });
		assert.deepEqual(parts.flat(), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
		assert.deepEqual(progress.map((item) => item.index), [0, 2, 1]);
		assert.equal(maxActive, 2);
	});
});
