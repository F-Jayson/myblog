import { open, rename, unlink } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";

export class ImageRejectedError extends Error {
	readonly statusCode = 400;

	constructor() {
		super("只接受 JPEG、PNG、GIF、WebP 或 AVIF 图片");
		this.name = "ImageRejectedError";
	}
}

/** 只认文件头，不认客户端声明的 Content-Type 或原始扩展名。 */
export function sniffImageMime(buffer: Buffer): string {
	if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return "image/jpeg";
	if (buffer.length >= 8 && buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) return "image/png";
	if (buffer.length >= 6 && buffer.toString("ascii", 0, 6) === "GIF87a") return "image/gif";
	if (buffer.length >= 6 && buffer.toString("ascii", 0, 6) === "GIF89a") return "image/gif";
	if (buffer.length >= 12 && buffer.toString("ascii", 0, 4) === "RIFF" && buffer.toString("ascii", 8, 12) === "WEBP") return "image/webp";
	if (buffer.length >= 12 && buffer.toString("ascii", 4, 8) === "ftyp") {
		// libheif 等编码器会把 mif1/msf1 写成 major_brand，把 avif/avis 放在 compatible brands 里，
		// 只认 major_brand 会误删合法 AVIF，因此 major_brand 与 compatible brands 都要看。
		const isAvifBrand = (offset: number) => {
			const brand = buffer.toString("ascii", offset, offset + 4);
			return brand === "avif" || brand === "avis";
		};
		const boxSize = buffer.readUInt32BE(0);
		// boxSize 为 0 或小于头长度时按「整个已读缓冲」处理：测试与真实文件都可能给出
		// 只含 ftyp 头的极短缓冲，这时的可读范围就是缓冲本身。
		const boxEnd = boxSize >= 12 ? Math.min(boxSize, buffer.length) : buffer.length;
		if (isAvifBrand(8)) return "image/avif";
		for (let offset = 16; offset + 4 <= boxEnd; offset += 4) {
			if (isAvifBrand(offset)) return "image/avif";
		}
	}
	return "";
}

export function imageExtensionForMime(mime: string): string {
	switch (mime) {
		case "image/jpeg": return ".jpg";
		case "image/png": return ".png";
		case "image/gif": return ".gif";
		case "image/webp": return ".webp";
		case "image/avif": return ".avif";
		default: return "";
	}
}

/**
 * 读出文件头。不是图片就删掉；是图片就把扩展名改成和文件头一致，避免按 .html / .svg 被浏览器执行。
 */
export async function promoteStoredImage(filePath: string, filename: string): Promise<{ path: string; filename: string; mimeType: string }> {
	const handle = await open(filePath, "r");
	let mime = "";
	try {
		const header = Buffer.alloc(32);
		// FileHandle.read 不保证一次读满，短读会让合法图片被判定为非图片后删除，必须循环读
		let filled = 0;
		while (filled < header.length) {
			const { bytesRead } = await handle.read(header, filled, header.length - filled, filled);
			if (bytesRead <= 0) break;
			filled += bytesRead;
		}
		mime = sniffImageMime(header.subarray(0, filled));
	} finally {
		await handle.close();
	}
	if (!mime) {
		await unlink(filePath).catch(() => undefined);
		throw new ImageRejectedError();
	}
	const extension = imageExtensionForMime(mime);
	// filename 可能来自上传原始文件名，必须先取 basename，避免 ../ 把重命名目标带出目录。
	const safeFilename = basename(filename).replace(/[\u0000-\u001f<>:"/\\|?*]/gu, "_");
	const stem = safeFilename.replace(/\.[^.]+$/u, "") || "image";
	const nextName = `${stem}${extension}`;
	if (nextName === filename) return { path: filePath, filename, mimeType: mime };
	const nextPath = resolve(dirname(filePath), nextName);
	await rename(filePath, nextPath);
	return { path: nextPath, filename: nextName, mimeType: mime };
}
