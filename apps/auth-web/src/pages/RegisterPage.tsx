import { AlertTriangle, ArrowRight, CheckCircle2, MailCheck, ShieldCheck, UserPlus } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { api } from "../api";
import { useAuth } from "../auth";
import { AvatarPicker } from "../components/AvatarPicker";
import { CaptchaField } from "../components/CaptchaField";
import { PasswordInput } from "../components/PasswordInput";

const EMAIL_CODE_COOLDOWN = 60;

export function RegisterPage() {
	const [search] = useSearchParams();
	const navigate = useNavigate();
	const { config, refresh } = useAuth();
	const tx = search.get("tx");

	const [account, setAccount] = useState("");
	const [email, setEmail] = useState("");
	const [nickname, setNickname] = useState("");
	const [avatar, setAvatar] = useState("");
	const [avatarSelection, setAvatarSelection] = useState("");
	const [password, setPassword] = useState("");
	const [confirmPassword, setConfirmPassword] = useState("");
	const [captchaCode, setCaptchaCode] = useState("");
	const [captchaId, setCaptchaId] = useState("");
	const [emailCode, setEmailCode] = useState("");
	const [captchaRefreshKey, setCaptchaRefreshKey] = useState(0);
	const [cooldown, setCooldown] = useState(0);
	const [sending, setSending] = useState(false);
	const [submitting, setSubmitting] = useState(false);
	const [error, setError] = useState("");
	const [notice, setNotice] = useState("");

	useEffect(() => {
		if (cooldown <= 0) return undefined;
		const timer = window.setInterval(() => setCooldown((value) => Math.max(0, value - 1)), 1000);
		return () => window.clearInterval(timer);
	}, [cooldown]);

	const pickAvatar = (url: string, selection?: string) => {
		setAvatar(url);
		setAvatarSelection(selection ?? "");
	};

	const sendEmailCode = async () => {
		if (sending || cooldown > 0) return;
		const emailValue = email.trim();
		if (!emailValue) {
			setError("请先填写电子邮件");
			return;
		}
		if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(emailValue)) {
			setError("电子邮件格式不正确");
			return;
		}
		// 图形验证码只在这里校验一次；后端 POST /register 校验的是邮箱验证码
		if (!captchaId || captchaCode.trim().length !== 6) {
			setError("请先填写图片中的 6 位图形验证码");
			return;
		}
		setSending(true);
		setError("");
		setNotice("");
		try {
			const result = await api.sendRegisterCode({ email: emailValue, captchaId, captchaCode: captchaCode.trim() });
			setCooldown(EMAIL_CODE_COOLDOWN);
			setNotice(
				result?.debugCode
					? `验证码已发送（调试码：${result.debugCode}）`
					: "6 位邮箱验证码已发送，请查收邮件（10 分钟内有效）。",
			);
			setCaptchaCode("");
			setCaptchaRefreshKey((value) => value + 1);
		} catch (reason) {
			setError(reason instanceof Error ? reason.message : "验证码发送失败，请稍后重试");
		} finally {
			setSending(false);
		}
	};

	const handleSubmit = async (event: FormEvent) => {
		event.preventDefault();
		if (submitting) return;
		if (!account.trim() || !email.trim() || !nickname.trim()) {
			setError("账号、电子邮件和昵称都是必填项");
			return;
		}
		if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/u.test(account.trim())) {
			setError("账号只能包含字母、数字、下划线、点和连字符，且以字母或数字开头");
			return;
		}
		if (password.length < config.passwordMinLength) {
			setError(`密码至少需要 ${config.passwordMinLength} 位`);
			return;
		}
		if (!/[A-Za-z]/u.test(password) || !/\d/u.test(password)) {
			setError("密码必须同时包含字母和数字");
			return;
		}
		if (password !== confirmPassword) {
			setError("两次输入的密码不一致");
			return;
		}
		// 这里只校验邮箱验证码：图形验证码在「发送验证码」时已消费并清空
		if (emailCode.trim().length !== 6) {
			setError("请填写 6 位邮箱验证码");
			return;
		}
		setSubmitting(true);
		setError("");
		try {
			const result = await api.register({
				account: account.trim(),
				email: email.trim(),
				nickname: nickname.trim(),
				avatar: avatar || null,
				avatarSelection: avatarSelection || undefined,
				password,
				emailCode: emailCode.trim(),
				tx: tx ?? undefined,
			});
			await refresh();
			if (result.redirectUrl) {
				window.location.assign(result.redirectUrl);
				return;
			}
			navigate("/account", { replace: true });
		} catch (reason) {
			setError(reason instanceof Error ? reason.message : "注册失败，请稍后重试");
		} finally {
			setSubmitting(false);
		}
	};

	const loginLink = tx ? `/login?tx=${encodeURIComponent(tx)}` : "/login";

	if (!config.registerEnabled) {
		return (
			<section className="card content-card auth-card">
				<div className="page-heading">
					<h2>
						<UserPlus size={20} />
						注册
					</h2>
				</div>
				<div className="auth-alert is-error">
					<AlertTriangle size={16} />
					<span>当前站点暂时关闭了自助注册，请联系管理员开通账号。</span>
				</div>
				<div className="auth-dialog-footer">
					<span>已有账号？</span>
					<Link to={loginLink}>直接登录</Link>
				</div>
			</section>
		);
	}

	return (
		<section className="card content-card auth-card">
			<div className="page-heading">
				<div>
					<span className="auth-eyebrow">
						<ShieldCheck size={13} />
						Jayson 统一账号
					</span>
					<h2>
						<UserPlus size={20} />
						创建账号
					</h2>
				</div>
				<span>一个账号，通行全部自有服务</span>
			</div>

			<p className="auth-lead">只需要账号、邮箱和昵称即可完成注册，我们会用邮箱验证码确认邮箱归属。</p>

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

			<form className="auth-form" onSubmit={(event) => void handleSubmit(event)} noValidate>
				<label>
					<span>
						<span>账号</span>
						<small>用于登录的唯一用户名</small>
					</span>
					<input
						value={account}
						onChange={(event) => setAccount(event.target.value)}
						placeholder="请输入账号"
						autoComplete="username"
						autoCapitalize="off"
						autoCorrect="off"
						spellCheck={false}
						maxLength={64}
						disabled={submitting}
						required
					/>
				</label>

				<label>
					<span>
						<span>电子邮件</span>
						<small>用于接收验证码与找回密码</small>
					</span>
					<input
						type="email"
						value={email}
						onChange={(event) => setEmail(event.target.value)}
						placeholder="name@example.com"
						autoComplete="email"
						autoCapitalize="off"
						spellCheck={false}
						maxLength={190}
						disabled={submitting}
						required
					/>
				</label>

				<label>
					<span>
						<span>昵称</span>
						<small>展示在博客与各服务中</small>
					</span>
					<input
						value={nickname}
						onChange={(event) => setNickname(event.target.value)}
						placeholder="请输入昵称"
						autoComplete="nickname"
						maxLength={40}
						disabled={submitting}
						required
					/>
				</label>

				<AvatarPicker
					value={avatar}
					onChange={pickAvatar}
					endpoint={config.avatarEndpoint}
					uploadEnabled={config.uploadEnabled}
					disabled={submitting}
				/>

				<label>
					<span>
						<span>密码</span>
						<small>至少 {config.passwordMinLength} 位，需包含字母和数字</small>
					</span>
					<PasswordInput
						value={password}
						onChange={setPassword}
						placeholder={`请输入密码（至少 ${config.passwordMinLength} 位）`}
						autoComplete="new-password"
						maxLength={200}
						disabled={submitting}
						required
						ariaLabel="密码"
					/>
				</label>

				<label>
					<span>
						<span>确认密码</span>
						<small>请再次输入</small>
					</span>
					<PasswordInput
						value={confirmPassword}
						onChange={setConfirmPassword}
						placeholder="请再次输入密码"
						autoComplete="new-password"
						maxLength={200}
						disabled={submitting}
						required
						ariaLabel="确认密码"
					/>
				</label>

				<CaptchaField code={captchaCode} onCodeChange={setCaptchaCode} onCaptchaIdChange={setCaptchaId} refreshKey={captchaRefreshKey} disabled={submitting} />

				<label>
					<span>
						<span>邮箱验证码</span>
						<small>6 位数字，10 分钟内有效</small>
					</span>
					<div className="code-row">
						<input
							value={emailCode}
							onChange={(event) => setEmailCode(event.target.value.replace(/\D/gu, "").slice(0, 6))}
							placeholder="请输入 6 位邮箱验证码"
							inputMode="numeric"
							autoComplete="one-time-code"
							maxLength={6}
							disabled={submitting}
							aria-label="邮箱验证码"
						/>
						<button type="button" className="code-send" onClick={() => void sendEmailCode()} disabled={sending || cooldown > 0 || submitting}>
							{sending ? "发送中…" : cooldown > 0 ? `${cooldown}s 后重发` : "发送验证码"}
						</button>
					</div>
				</label>

				<button type="submit" className="auth-submit" disabled={submitting}>
					{submitting ? "正在创建账号…" : "注册"}
					<ArrowRight size={16} />
				</button>
			</form>

			<div className="auth-dialog-footer">
				<span>已经有账号了？</span>
				<Link to={loginLink}>返回登录</Link>
			</div>

			<ul className="auth-hint-list">
				<li>
					<MailCheck size={14} />
					邮箱验证码仅用于确认邮箱归属，不会用于营销推送。
				</li>
				<li>
					<ShieldCheck size={14} />
					注册完成后会直接登录并进入账号中心。
				</li>
			</ul>
		</section>
	);
}
