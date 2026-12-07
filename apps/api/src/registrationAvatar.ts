import { createHmac } from "node:crypto";

const SELECTION_SECONDS = 3600;

export type RegistrationAvatarSource = "preset" | "upload";

export function registrationAvatarUrl(value: unknown, site: URL) {
	if (typeof value !== "string" || value.length > 512 || /[\\\p{Cc}]/u.test(value)) return null;
	try {
		const url = new URL(value, site);
		if (!value || url.username || url.password || (url.protocol !== "https:" && url.origin !== site.origin)) return null;
		return url.href.length <= 512 ? url.href : null;
	} catch {
		return null;
	}
}

export function signRegistrationAvatar(url: string, source: RegistrationAvatarSource, secret: string) {
	const expires = Math.floor(Date.now() / 1000) + SELECTION_SECONDS;
	const payload = `v1.${expires}.${source}.${Buffer.from(url).toString("base64url")}`;
	const mac = createHmac("sha256", secret).update(`jayson-registration-avatar\0${payload}`).digest("base64url");
	return { url, selection: `${payload}.${mac}` };
}
