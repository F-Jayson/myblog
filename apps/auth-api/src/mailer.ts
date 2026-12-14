import nodemailer, { type Transporter } from "nodemailer";
import { config } from "./config.js";

export type EmailMessage = {
	to: string;
	subject: string;
	text: string;
	html: string;
};

export type Mailer = {
	send(message: EmailMessage): Promise<void>;
	enabled: boolean;
};

/** SMTP 未配置时的空实现：调用方按 `enabled` 决定是否提示用户。 */
const disabledMailer: Mailer = {
	enabled: false,
	async send() {
		throw new Error("邮件服务未配置");
	},
};

function createTransport(): Transporter | null {
	if (!config.smtp.host) return null;
	return nodemailer.createTransport({
		host: config.smtp.host,
		port: config.smtp.port,
		secure: config.smtp.secure,
		auth: config.smtp.user ? { user: config.smtp.user, pass: config.smtp.pass } : undefined,
		// 自建 SMTP 常见自签证书场景由运维决定，不在这里放宽校验。
		tls: { minVersion: "TLSv1.2" },
		connectionTimeout: 10_000,
		greetingTimeout: 10_000,
		socketTimeout: 20_000,
	});
}

export function createMailer(): Mailer {
	const transport = createTransport();
	if (!transport) return disabledMailer;
	return {
		enabled: true,
		async send(message) {
			await transport.sendMail({
				from: config.smtp.from,
				to: message.to,
				subject: message.subject,
				text: message.text,
				html: message.html,
			});
		},
	};
}

function escapeHtml(value: string) {
	return value.replace(/[&<>"']/gu, (char) => {
		switch (char) {
			case "&":
				return "&amp;";
			case "<":
				return "&lt;";
			case ">":
				return "&gt;";
			case '"':
				return "&quot;";
			default:
				return "&#39;";
		}
	});
}

function wrapHtml(title: string, intro: string, code: string, footer: string) {
	return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(title)}</title></head>
<body style="margin:0;padding:24px;background:#f4f7f5;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI','PingFang SC','Hiragino Sans GB','Microsoft YaHei',sans-serif;color:#1f2a30;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;margin:0 auto;background:#ffffff;border-radius:14px;overflow:hidden;box-shadow:0 1px 3px rgba(16,32,24,.08);">
    <tr><td style="padding:28px 28px 8px;">
      <p style="margin:0 0 6px;font-size:13px;letter-spacing:.14em;text-transform:uppercase;color:#5b6b73;">${escapeHtml(config.siteName)}</p>
      <h1 style="margin:0 0 14px;font-size:20px;line-height:1.4;color:#14231b;">${escapeHtml(title)}</h1>
      <p style="margin:0 0 20px;font-size:14px;line-height:1.7;color:#3f4d55;">${escapeHtml(intro)}</p>
    </td></tr>
    <tr><td style="padding:0 28px;">
      <div style="padding:16px 0;border-radius:10px;background:#eef4f0;text-align:center;font-size:30px;letter-spacing:.32em;font-weight:700;color:#1d4e89;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;">${escapeHtml(code)}</div>
    </td></tr>
    <tr><td style="padding:20px 28px 28px;">
      <p style="margin:0;font-size:13px;line-height:1.7;color:#6b7c85;">${escapeHtml(footer)}</p>
    </td></tr>
  </table>
</body></html>`;
}

export function verificationEmail(input: { code: string; minutes: number; siteName?: string }) {
	const siteName = input.siteName ?? config.siteName;
	return {
		subject: `【${siteName}】邮箱验证码：${input.code}`,
		text: `你正在注册 ${siteName} 统一账号。\n\n验证码：${input.code}\n\n验证码 ${input.minutes} 分钟内有效。如果不是你本人操作，请忽略这封邮件。`,
		html: wrapHtml(
			"确认你的邮箱",
			`你正在注册 ${siteName} 统一账号。请输入下面的验证码完成邮箱验证：`,
			input.code,
			`验证码 ${input.minutes} 分钟内有效，且只能使用一次。如果不是你本人操作，请忽略这封邮件，你的邮箱不会被注册。`,
		),
	};
}

export function passwordResetEmail(input: { code: string; minutes: number; siteName?: string }) {
	const siteName = input.siteName ?? config.siteName;
	return {
		subject: `【${siteName}】密码重置验证码：${input.code}`,
		text: `你正在重置 ${siteName} 统一账号的密码。\n\n验证码：${input.code}\n\n验证码 ${input.minutes} 分钟内有效。如果不是你本人操作，请立即修改密码并检查账号安全。`,
		html: wrapHtml(
			"重置你的密码",
			`你正在重置 ${siteName} 统一账号的密码。请输入下面的验证码继续：`,
			input.code,
			`验证码 ${input.minutes} 分钟内有效，且只能使用一次。如果不是你本人操作，请忽略这封邮件，你的密码不会发生变化。`,
		),
	};
}
