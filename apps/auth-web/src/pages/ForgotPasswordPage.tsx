import { AlertTriangle, ArrowRight, CheckCircle2, KeyRound, MailCheck, ShieldCheck } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { api } from "../api";
import { useAuth } from "../auth";
import { CaptchaField } from "../components/CaptchaField";
import { PasswordInput } from "../components/PasswordInput";

const RESET_CODE_COOLDOWN = 60;

export function ForgotPasswordPage() {
	const [search] = useSearchParams();
	const { config } = useAuth();
	const [email, setEmail] = useState(() => search.get("email") ?? "");
	const [captchaCode, setCaptchaCode] = useState("");
	const [captchaId, setCaptchaId] = useState("");
	const [captchaRefreshKey, setCaptchaRefreshKey] = useState(0);
	const [code, setCode] = useState("");
	const [password, setPassword] = useState("");
	const [confirmPassword, setConfirmPassword] = useState("");
	const [codeSent, setCodeSent] = useState(false);
	const [cooldown, setCooldown] = useState(0);
	const [sending, setSending] = useState(false);
	const [submitting, setSubmitting] = useState(false);
	const [error, setError] = useState("");
	const [notice, setNotice] = useState("");
	const [done, setDone] = useState(false);

	useEffect(() => {
		if (cooldown <= 0) return undefined;
		const timer = window.setInterval(() => setCooldown((value) => Math.max(0, value - 1)), 1000);
		return () => window.clearInterval(timer);
	}, [cooldown]);

	const sendResetCode = async () => {
		if (sending || cooldown > 0) return;
		const emailValue = email.trim();
		if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(emailValue)) {
			setError("请填写正确的电子邮件");
			return;
		}
		if (!captchaId || captchaCode.trim().length !== 6) {
			setError("请先填写图片中的 6 位图形验证码");
			return;
		}
		setSending(true);
		setError("");
		setNotice("");
		try {
			const result = await api.sendPasswordResetCode({ email: emailValue, captchaId, captchaCode: captchaCode.trim() });
			setCodeSent(true);
			setCooldown(RESET_CODE_COOLDOWN);
			setNotice(
				result?.debugCode
					? `重置码已发送（调试码：${result.debugCode}）`
					: result?.message || "6 位重置码已发送，请查收邮件（10 分钟内有效）。",
			);
			setCaptchaCode("");
			setCaptchaRefreshKey((value) => value + 1);
		} catch (reason) {
			setError(reason instanceof Error ? reason.message : "重置码发送失败，请稍后重试");
		} finally {
			setSending(false);
		}
	};

	const handleSubmit = async (event: FormEvent) => {
		event.preventDefault();
		if (submitting) return;
		if (!codeSent) {
			setError("请先获取 6 位邮箱重置码");
			return;
		}
		if (code.trim().length !== 6) {
			setError("请输入 6 位重置码");
			return;
		}
		if (password.length < config.passwordMinLength) {
			setError(`新密码至少需要 ${config.passwordMinLength} 位`);
			return;
		}
		if (!/[A-Za-z]/u.test(password) || !/\d/u.test(password)) {
			setError("新密码必须同时包含字母和数字");
			return;
		}
		if (password !== confirmPassword) {
			setError("两次输入的新密码不一致");
			return;
		}
		setSubmitting(true);
		setError("");
		try {
			await api.completePasswordReset({ email: email.trim(), code: code.trim(), password });
			setDone(true);
			setNotice("密码已重置，请使用新密码重新登录。");
		} catch (reason) {
			setError(reason instanceof Error ? reason.message : "密码重置失败，请稍后重试");
		} finally {
			setSubmitting(false);
		}
	};

	return (
		<section className="card content-card auth-card">
			<div className="page-heading">
				<div>
					<span className="auth-eyebrow">
						<KeyRound size={13} />
						Jayson 统一账号
					</span>
					<h2>
						<KeyRound size={20} />
						找回密码
					</h2>
				</div>
				<span>通过邮箱验证码重置密码</span>
			</div>

			{error ? (
				<div className="auth-alert is-error" role="alert">
					<AlertTriangle size={16} />
					<span>{error}</span>
				</div>
			) : null}
			{notice ? (
				<div className="auth-alert is-success" role="status">
					<CheckCircle2 size={16} />
					<span>{notice}</span>
				</div>
			) : null}

			{done ? (
				<div className="auth-dialog-footer">
					<span>已完成重置？</span>
					<Link to="/login">返回登录</Link>
				</div>
			) : (
				<form className="auth-form" onSubmit={(event) => void handleSubmit(event)} noValidate>
					<label>
						<span>
							<span>电子邮件</span>
							<small>使用注册时填写的邮箱</small>
						</span>
						<input
							type="email"
							value={email}
							onChange={(event) => setEmail(event.target.value)}
							placeholder="name@example.com"
							autoComplete="email"
							autoCapitalize="off"
							spellCheck={false}
							disabled={submitting || codeSent}
							required
						/>
					</label>

					<CaptchaField
						code={captchaCode}
						onCodeChange={setCaptchaCode}
						onCaptchaIdChange={setCaptchaId}
						refreshKey={captchaRefreshKey}
						disabled={submitting || codeSent}
					/>

					<button type="button" className="auth-secondary" onClick={() => void sendResetCode()} disabled={sending || cooldown > 0 || codeSent || submitting}>
						<MailCheck size={16} />
						{sending ? "发送中…" : cooldown > 0 ? `${cooldown}s 后可重新发送` : codeSent ? "重置码已发送" : "发送 6 位重置码"}
					</button>

					<label>
						<span>
							<span>邮箱重置码</span>
							<small>6 位数字，10 分钟内有效</small>
						</span>
						<input
							value={code}
							onChange={(event) => setCode(event.target.value.replace(/\D/gu, "").slice(0, 6))}
							placeholder="请输入 6 位重置码"
							inputMode="numeric"
							autoComplete="one-time-code"
							maxLength={6}
							disabled={submitting || !codeSent}
							aria-label="邮箱重置码"
						/>
					</label>

					<label>
						<span>
							<span>新密码</span>
							<small>至少 {config.passwordMinLength} 位</small>
						</span>
						<PasswordInput
							value={password}
							onChange={setPassword}
							placeholder={`请输入新密码（至少 ${config.passwordMinLength} 位）`}
							autoComplete="new-password"
							disabled={submitting || !codeSent}
							required
							ariaLabel="新密码"
						/>
					</label>

					<label>
						<span>
							<span>确认新密码</span>
							<small>请再次输入</small>
						</span>
						<PasswordInput value={confirmPassword} onChange={setConfirmPassword} placeholder="请再次输入新密码" autoComplete="new-password" disabled={submitting || !codeSent} required ariaLabel="确认新密码" />
					</label>

					<button type="submit" className="auth-submit" disabled={submitting || !codeSent}>
						{submitting ? "正在重置…" : "重置密码"}
						<ArrowRight size={16} />
					</button>
				</form>
			)}

			<div className="auth-dialog-footer">
				<span>想起来了？</span>
				<Link to="/login">返回登录</Link>
			</div>

			<ul className="auth-hint-list">
				<li>
					<ShieldCheck size={14} />
					重置成功后其他设备上的登录状态不会自动失效，可在账号中心手动下线。
				</li>
			</ul>
		</section>
	);
}
