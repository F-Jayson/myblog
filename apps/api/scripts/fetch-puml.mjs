#!/usr/bin/env node
// 下载 PlantUML 的 jar，供 /tools/puml 页面在服务端渲染图片。
// 用法：pnpm --filter @jayson-blog/api puml:install [--force]
import { spawn } from "node:child_process";
import { createWriteStream } from "node:fs";
import { mkdir, open, readFile, rename, rm, stat } from "node:fs/promises";
import { createHash } from "node:crypto";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";

const VERSION = "1.2025.10";
const REPOSITORY_ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const TARGET = resolve(REPOSITORY_ROOT, process.env.PUML_JAR?.trim() || "data/plantuml/plantuml.jar");
const SOURCES = [
	`https://maven.aliyun.com/repository/public/net/sourceforge/plantuml/plantuml/${VERSION}/plantuml-${VERSION}.jar`,
	`https://repo1.maven.org/maven2/net/sourceforge/plantuml/plantuml/${VERSION}/plantuml-${VERSION}.jar`,
];
// 1.2025.10 的 jar 约 25MB；低于这个数量级基本说明下到的是错误页。
const MIN_BYTES = 20 * 1024 * 1024;
const force = process.argv.includes("--force");

// 返回 { size } 或 null，调用方直接复用这次 stat 的结果，避免二次 stat 之间
// 文件被删导致 ENOENT 冒泡成未捕获的 rejection。
async function inspectJar(path) {
	try {
		const info = await stat(path);
		if (info.size < MIN_BYTES) return null;
		const handle = await open(path, "r");
		try {
			const buffer = Buffer.alloc(2);
			await handle.read(buffer, 0, 2, 0);
			// jar 就是 zip：以 "PK" 开头
			return buffer[0] === 0x50 && buffer[1] === 0x4b ? { size: info.size } : null;
		} finally {
			await handle.close();
		}
	} catch {
		return null;
	}
}

// Maven 仓库会为每个构件发布 .sha256 / .sha1 摘要 sidecar。镜像被投毒或链路被劫持时，
// 体积下限 + "PK" 魔数都拦不住，必须比对官方摘要。拿不到 sidecar 时只告警不阻断，
// 避免因镜像未同步摘要而让 puml:install 完全不可用。
async function verifyDigest(url, file) {
	for (const [algorithm, suffix] of [["sha256", ".sha256"], ["sha1", ".sha1"]]) {
		let expected = "";
		try {
			const response = await fetch(`${url}${suffix}`, { redirect: "follow", signal: AbortSignal.timeout(30_000) });
			if (!response.ok) continue;
			expected = (await response.text()).trim().split(/\s+/)[0].toLowerCase();
		} catch {
			continue;
		}
		if (!/^[0-9a-f]+$/.test(expected)) continue;
		const actual = createHash(algorithm).update(await readFile(file)).digest("hex");
		if (actual !== expected) throw new Error(`${algorithm} 校验失败（期望 ${expected}，实际 ${actual}）`);
		return algorithm;
	}
	console.warn("  ⚠ 镜像未提供可用的摘要 sidecar，已跳过内容完整性校验");
	return null;
}

async function download(url, destination) {
	// 镜像站建立连接后若长时间不发数据，没有超时会让整个脚本无限挂住
	const response = await fetch(url, { redirect: "follow", signal: AbortSignal.timeout(120_000) });
	if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`);
	const total = Number(response.headers.get("content-length") ?? 0);
	await mkdir(dirname(destination), { recursive: true });
	let received = 0;
	let lastPrint = 0;
	const source = Readable.fromWeb(response.body);
	// 用 Transform 在 pipeline 内部统计进度：提前给 source 挂 data 监听会把它切到 flowing 模式
	const counter = new Transform({
		transform(chunk, _encoding, callback) {
			received += chunk.length;
			const now = Date.now();
			if (now - lastPrint >= 400) {
				lastPrint = now;
				const percent = total ? ` ${((received / total) * 100).toFixed(1)}%` : "";
				process.stdout.write(`\r  ${(received / 1024 / 1024).toFixed(1)}MB${percent}`);
			}
			callback(null, chunk);
		},
	});
	try {
		await pipeline(source, counter, createWriteStream(destination));
	} finally {
		// pipeline 抛错时也要收尾换行，避免失败告警与 \r 进度行挤在同一行
		if (process.stdout.isTTY) process.stdout.write("\n");
	}
	return received;
}

// 下载完成后编译只监听 127.0.0.1 的渲染类。编译失败必须非 0 退出。
// API 进程启动时不编译：没有 JDK 时仍按原来的远程渲染回退。
function compileLocalPuml() {
	return new Promise((resolvePromise, reject) => {
		const child = spawn(
			"javac",
			[
				"--release", "17",
				"--add-modules", "jdk.httpserver",
				"-cp", TARGET,
				"-d", "apps/api/plantuml-local",
				"apps/api/plantuml-local/LocalPuml.java",
			],
			{ cwd: REPOSITORY_ROOT, stdio: "inherit", windowsHide: true },
		);
		let settled = false;
		child.once("error", (error) => {
			if (settled) return;
			settled = true;
			reject(error.code === "ENOENT" ? new Error("未找到 javac，无法编译 LocalPuml") : error);
		});
		child.once("exit", (code) => {
			if (settled) return;
			settled = true;
			if (code === 0) resolvePromise();
			else reject(new Error(`javac 退出码 ${code ?? "null"}`));
		});
	});
}

async function compileOrFail() {
	try {
		console.log("↓ 正在编译 LocalPuml");
		await compileLocalPuml();
		console.log("✓ 已编译 LocalPuml");
	} catch (error) {
		console.error(`✗ 编译 LocalPuml 失败：${error instanceof Error ? error.message : String(error)}`);
		process.exitCode = 1;
	}
}

async function main() {
	const existing = force ? null : await inspectJar(TARGET);
	if (existing) {
		console.log(`✓ 已存在可用的 PlantUML jar：${TARGET}（${(existing.size / 1024 / 1024).toFixed(1)}MB）`);
		await compileOrFail();
		return;
	}

	const temporary = `${TARGET}.download`;
	let lastError = null;
	for (const url of SOURCES) {
		console.log(`↓ 正在下载 PlantUML ${VERSION}\n  ${url}`);
		try {
			await rm(temporary, { force: true });
			const bytes = await download(url, temporary);
			if (bytes < MIN_BYTES || !(await inspectJar(temporary))) throw new Error(`文件不完整（${bytes} 字节）`);
			await verifyDigest(url, temporary);
			await rename(temporary, TARGET);
			console.log(`✓ 已安装到 ${TARGET}（${(bytes / 1024 / 1024).toFixed(1)}MB）`);
			await compileOrFail();
			return;
		} catch (error) {
			lastError = error;
			await rm(temporary, { force: true });
			console.warn(`  下载失败：${error instanceof Error ? error.message : String(error)}`);
		}
	}

	console.error("\n✗ 所有下载源都失败了。可以手动下载 jar 后放到：" + TARGET);
	console.error(`  下载地址：https://maven.aliyun.com/repository/public/net/sourceforge/plantuml/plantuml/${VERSION}/plantuml-${VERSION}.jar`);
	if (lastError) console.error(`  最后一次错误：${lastError instanceof Error ? lastError.message : String(lastError)}`);
	process.exitCode = 1;
}

await main();
