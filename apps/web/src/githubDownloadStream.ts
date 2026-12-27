// 页面在 /tools/github，Service Worker 必须控制这个页面才能接管下载导航。
// 因此注册在 /tools/ 下，下载地址也用同一作用域内的前缀。
const SW_SCOPE = "/tools/";
const STREAM_SCOPE = "/tools/__github_download__/";
const SW_URL = "/github-download-sw.js";

/** 只对 Chromium 桌面/Android 启用；Safari、Firefox 继续走 Blob 合并。 */
export function supportsGithubDownloadStream(): boolean {
	if (typeof navigator === "undefined" || typeof document === "undefined") return false;
	if (!("serviceWorker" in navigator) || !("ReadableStream" in window)) return false;
	const ua = navigator.userAgent;
	if (/Firefox|FxiOS|Safari|OPR\/|SamsungBrowser|CriOS/i.test(ua)) return false;
	return /Edg\//i.test(ua) || /Chrome\//i.test(ua);
}

function waitForController(timeoutMs = 1500): Promise<void> {
	if (navigator.serviceWorker.controller) return Promise.resolve();
	return new Promise((resolve) => {
		let settled = false;
		const finish = () => {
			if (settled) return;
			settled = true;
			window.clearTimeout(timer);
			navigator.serviceWorker.removeEventListener("controllerchange", finish);
			resolve();
		};
		const timer = window.setTimeout(finish, timeoutMs);
		navigator.serviceWorker.addEventListener("controllerchange", finish);
	});
}

/**
 * 把已签名的 ticket 交给同源 Service Worker。成功返回 true 后，浏览器原生
 * 下载条会接管；false 表示调用方应继续使用现有 Blob 分片下载。
 */
export async function startGithubDownloadStream(ticketPath: string, fileName: string): Promise<boolean> {
	if (!supportsGithubDownloadStream()) return false;
	try {
		await navigator.serviceWorker.register(SW_URL, { scope: SW_SCOPE });
		await navigator.serviceWorker.ready;
		await waitForController();
		const health = await fetch(`${STREAM_SCOPE}health?ts=${Date.now()}`, { cache: "no-store" });
		if (!health.ok) return false;
		const body: unknown = await health.json();
		if (
			typeof body !== "object" ||
			body === null ||
			(body as { ok?: unknown }).ok !== true
		) {
			return false;
		}
		const url = new URL(`${STREAM_SCOPE}download`, window.location.origin);
		url.searchParams.set("ticket", ticketPath);
		url.searchParams.set("name", fileName);
		const anchor = document.createElement("a");
		anchor.href = url.toString();
		anchor.download = fileName;
		anchor.rel = "noopener";
		anchor.style.display = "none";
		document.body.append(anchor);
		anchor.click();
		anchor.remove();
		return true;
	} catch {
		return false;
	}
}
