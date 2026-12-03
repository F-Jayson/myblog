import { createHash } from "node:crypto";
import { readdir, readFile, stat } from "node:fs/promises";
import { basename, extname, isAbsolute, relative, resolve, sep } from "node:path";

const SKIPPED = new Set(["node_modules", "dist", ".git", ".cursor", "uploads", ".blog-run", ".compiler-work"]);
const MAX_BYTES = 1_500_000;
const MAX_FILES = 100;

export type MarkdownDocument = { externalKey: string; title: string; content: string; path: string };

// front matter 必须在文件开头、且结束行是单独的 ---：
// 用 indexOf("\n---") 会把正文里的 "\n---foo"、"--- 分隔线后面的内容" 也当成结束标记
const FRONT_MATTER = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/u;

function stripFrontMatter(content: string) {
	if (!content.startsWith("---")) return { content, title: "" };
	const matched = FRONT_MATTER.exec(content);
	if (!matched) return { content, title: "" };
	const match = matched[1].match(/^title:\s*["']?(.+?)["']?\s*$/mu);
	return { content: content.slice(matched[0].length), title: match?.[1]?.trim() ?? "" };
}

// 逐行找一级标题，跳过 ``` / ~~~ 围栏代码块内部：
// 代码块里的 "# 注释" 不是文章标题，旧实现用 /^\s*#/mu（\s 能跨行）会把缩进代码块也吃进来
function headingFromMarkdown(body: string) {
	let fence: string | null = null;
	for (const line of body.split(/\r?\n/u)) {
		const fenceMatch = /^ {0,3}(`{3,}|~{3,})(.*)$/u.exec(line);
		if (fenceMatch) {
			const marker = fenceMatch[1];
			if (fence === null) {
				// 开围栏：反引号围栏的信息串里不能再出现反引号
				if (marker[0] === "`" && fenceMatch[2].includes("`")) continue;
				fence = marker[0] === "`" ? "`" : "~";
			} else if (marker[0] === fence) {
				fence = null;
			}
			continue;
		}
		if (fence !== null) continue;
		const heading = /^ {0,3}#[ \t]+(.+)$/u.exec(line);
		if (heading) return heading[1].replace(/[ \t]+#+[ \t]*$/u, "").trim();
	}
	return "";
}

function titleFromMarkdown(content: string, fallback: string) {
	const { content: body, title } = stripFrontMatter(content.replace(/^\uFEFF/u, ""));
	const heading = headingFromMarkdown(body);
	return { title: (title || heading || fallback).slice(0, 255), content: body };
}

export function externalKeyFor(filePath: string) {
	const absolute = resolve(filePath);
	const fromCwd = relative(process.cwd(), absolute);
	// startsWith("..") 会把 cwd 下的 "..foo/x.md" 也判成越界，必须带上分隔符比较
	const outside = fromCwd === ".." || fromCwd.startsWith(`..${sep}`) || isAbsolute(fromCwd);
	// cwd 之外的路径直接当 key 会带上 /home/用户名 之类本机目录，泄露到服务端并随文章公开；
	// 换成稳定摘要，同一文件在任何工作目录下仍然映射到同一个 key（12 字节足够避免碰撞）
	const key = outside ? `external/${createHash("sha256").update(absolute).digest("hex").slice(0, 24)}` : fromCwd;
	return key.split(sep).join("/");
}

export async function readMarkdown(filePath: string): Promise<MarkdownDocument> {
	const absolute = resolve(filePath);
	const fileStat = await stat(absolute);
	if (!fileStat.isFile()) throw new Error(`${filePath} 不是文件`);
	if (fileStat.size > MAX_BYTES) throw new Error(`${filePath} 超过 ${(MAX_BYTES / 1_000_000).toFixed(1)}MB，请拆分后再同步`);
	const raw = await readFile(absolute, "utf8");
	if (raw.includes("\u0000")) throw new Error(`${filePath} 不是文本文件`);
	const fallback = basename(absolute, extname(absolute));
	const parsed = titleFromMarkdown(raw, fallback);
	return { ...parsed, externalKey: externalKeyFor(absolute), path: absolute };
}

function skipped(relativePath: string) {
	return relativePath.split(/[\\/]/u).some((part) => SKIPPED.has(part));
}

async function walkMarkdown(directory: string, root: string, recursive: boolean, files: Set<string>) {
	// 任一子目录不可读不能让整次同步失败：跳过并提示，其余文件照常收集
	const entries = await readdir(directory, { withFileTypes: true }).catch((error: unknown) => {
		console.error(`[blog-mcp] 跳过无法读取的目录 ${directory}：${error instanceof Error ? error.message : String(error)}`);
		return [];
	});
	for (const entry of entries) {
		const full = resolve(directory, entry.name);
		if (entry.isDirectory()) {
			if (recursive && !SKIPPED.has(entry.name)) await walkMarkdown(full, root, true, files);
			continue;
		}
		const extension = extname(entry.name).toLowerCase();
		if (extension !== ".md" && extension !== ".markdown") continue;
		if (skipped(relative(root, full))) continue;
		files.add(full);
		// 边收集边判上限：目录里堆着上万篇时不必走完整棵树才发现超过 100
		if (files.size > MAX_FILES) throw new Error(`一次最多同步 ${MAX_FILES} 个文件，请缩小目录或改用 paths`);
	}
}

export async function collectMarkdown(input: { paths?: string[]; directory?: string; recursive?: boolean }) {
	const files = new Set<string>();
	for (const filePath of input.paths ?? []) {
		const absolute = resolve(filePath);
		// 与目录分支保持一致：显式路径也必须给出 Markdown 文件，否则同步时才会在读取阶段莫名报错
		const extension = extname(absolute).toLowerCase();
		if (extension !== ".md" && extension !== ".markdown") throw new Error(`${filePath} 不是 Markdown 文件`);
		files.add(absolute);
	}
	if (input.directory) {
		const directory = resolve(input.directory);
		// 目录不存在/不是目录时 readdir 的错误会被 walkMarkdown 吞掉，只剩一句"没有找到 Markdown 文件"，
		// 用户根本看不出是路径写错了，所以这里先明确校验
		const directoryStat = await stat(directory).catch(() => null);
		if (!directoryStat) throw new Error(`目录不存在：${input.directory}`);
		if (!directoryStat.isDirectory()) throw new Error(`${input.directory} 不是目录`);
		await walkMarkdown(directory, directory, input.recursive !== false, files);
	}
	const selected = [...files].sort((left, right) => left.localeCompare(right, "zh-CN"));
	if (!selected.length) throw new Error("没有找到要同步的 Markdown 文件");
	if (selected.length > MAX_FILES) throw new Error(`一次最多同步 ${MAX_FILES} 个文件，请缩小目录或改用 paths`);
	return selected;
}
