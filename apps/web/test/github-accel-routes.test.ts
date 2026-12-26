import test from "node:test";
import assert from "node:assert/strict";

import {
	chooseFastestGithubRoute,
	formatGithubLatency,
	isGithubAccelHealth,
	probeGithubRoute,
	probeGithubRoutes,
	type GithubAccelRoute,
	type GithubRouteProbe,
} from "../src/githubAccel.ts";

const routes: GithubAccelRoute[] = [
	{ id: "fast-git.fjayson.com", baseUrl: "https://fast-git.fjayson.com" },
	{ id: "cdn-fast-git.fjayson.com", baseUrl: "https://cdn-fast-git.fjayson.com/" },
];

const HEALTHY = { ok: true, version: "1.0.0", publicAllowed: true, guestBytesPerSecond: 10_485_760, memberBytesPerSecond: 104_857_600 };

function fakeFetch(handler: (url: string) => Response | Promise<Response>) {
	const calls: { url: string; init?: RequestInit }[] = [];
	const fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
		const url = String(input);
		calls.push({ url, init });
		return handler(url);
	}) as typeof fetch;
	return { calls, fetcher };
}

test("健康判定只认加速节点：课表服务的 ok:true 不算可用", () => {
	assert.equal(isGithubAccelHealth(HEALTHY), true);
	assert.equal(isGithubAccelHealth({ ok: true, service: "fjnu-schedule-server", timestamp: 1_798_293_533_053 }), false);
	assert.equal(isGithubAccelHealth({ ok: true, version: "", publicAllowed: true }), false);
	assert.equal(isGithubAccelHealth({ ok: true, version: "1.0.0" }), false);
	assert.equal(isGithubAccelHealth(null), false);
});

test("单条线路测速：命中健康体才记延迟，且不带 Cookie", async () => {
	const node = fakeFetch(() => new Response(JSON.stringify(HEALTHY), { status: 200 }));
	let clock = 100;
	const result = await probeGithubRoute(routes[1]!, { fetcher: node.fetcher, now: () => (clock += 17) });
	assert.deepEqual(result, { id: "cdn-fast-git.fjayson.com", ok: true, latencyMs: 17 });
	assert.equal(node.calls.length, 1);
	// 末尾斜杠不能拼成 //api/health；查询串用时间戳绕开 CDN 缓存。
	assert.match(node.calls[0]!.url, /^https:\/\/cdn-fast-git\.fjayson\.com\/api\/health\?_=\d+$/u);
	assert.equal(node.calls[0]!.init?.credentials, "omit");
	assert.equal(node.calls[0]!.init?.mode, "cors");
	assert.equal(node.calls[0]!.init?.cache, "no-store");
});

test("单条线路测速：HTTP 错误、非 JSON、误路由与网络失败都记为不可用", async () => {
	const cases: { init: () => Response | Promise<Response>; error: string }[] = [
		{ init: () => new Response("nope", { status: 502 }), error: "HTTP 502" },
		{ init: () => new Response("<html>", { status: 200 }), error: "响应不是合法 JSON" },
		{ init: () => new Response(JSON.stringify({ ok: true, service: "fjnu-schedule-server" }), { status: 200 }), error: "不是 GitHub 加速节点" },
		{ init: () => Promise.reject(new TypeError("fetch failed")), error: "网络不可用" },
	];
	for (const { init, error } of cases) {
		const node = fakeFetch(init);
		const result = await probeGithubRoute(routes[0]!, { fetcher: node.fetcher });
		assert.equal(result.ok, false, error);
		assert.equal(result.error, error);
		assert.equal(result.latencyMs, undefined);
	}
});

test("并行测速保持配置顺序，缓慢线路不会打乱结果", async () => {
	const node = fakeFetch(async (url) => {
		// 第一条线路人为慢一点，结果顺序仍应与传入顺序一致。
		if (url.includes("fast-git.fjayson.com")) await new Promise((resolve) => setTimeout(resolve, 15));
		return new Response(JSON.stringify(HEALTHY), { status: 200 });
	});
	const results = await probeGithubRoutes(routes, { fetcher: node.fetcher });
	assert.deepEqual(results.map((item) => item.id), ["fast-git.fjayson.com", "cdn-fast-git.fjayson.com"]);
	assert.equal(results.every((item) => item.ok), true);
	assert.equal(node.calls.length, 2);
});

test("自动择优只取成功线路里延迟最小的，平局按配置顺序", () => {
	const probes = (items: Partial<GithubRouteProbe>[]): GithubRouteProbe[] =>
		items.map((item, index) => ({ id: routes[index]?.id ?? "route-" + index, ok: true, ...item }));
	assert.equal(chooseFastestGithubRoute(probes([{ latencyMs: 120 }, { latencyMs: 40 }])), "cdn-fast-git.fjayson.com");
	// 平局保留配置里靠前的一条，避免每次测速都无谓切换。
	assert.equal(chooseFastestGithubRoute(probes([{ latencyMs: 40 }, { latencyMs: 40 }])), "fast-git.fjayson.com");
	// 失败线路即使延迟字段更小也不能被选中。
	assert.equal(chooseFastestGithubRoute(probes([{ ok: false, latencyMs: 1 }, { latencyMs: 90 }])), "cdn-fast-git.fjayson.com");
	// 全部失败返回空串，由页面回退到默认线路。
	assert.equal(chooseFastestGithubRoute(probes([{ ok: false, error: "请求超时" }, { ok: false, error: "网络不可用" }])), "");
	assert.equal(chooseFastestGithubRoute([]), "");
});

test("延迟文案统一成 N ms，非法值显示破折号", () => {
	assert.equal(formatGithubLatency(37.6), "38 ms");
	assert.equal(formatGithubLatency(0), "0 ms");
	assert.equal(formatGithubLatency(Number.NaN), "—");
	assert.equal(formatGithubLatency(-1), "—");
});
