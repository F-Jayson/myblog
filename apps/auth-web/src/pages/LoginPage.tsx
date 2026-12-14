import { AlertTriangle, ArrowRight, CheckCircle2, KeyRound, LogIn, ShieldCheck } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { api } from "../api";
import { useAuth } from "../auth";
import { PasswordInput } from "../components/PasswordInput";
import type { LoginTransaction } from "../types";

export function LoginPage() {
	const [search] = useSearchParams();
	const navigate = useNavigate();
	const { user, loading, refresh } = useAuth();
	const tx = search.get("tx");
	const loggedOut = search.get("loggedOut") === "1";

	const [transaction, setTransaction] = useState<LoginTransaction | null>(null);
	const [account, setAccount] = useState("");
	const [password, setPassword] = useState("");
	const [remember, setRemember] = useState(true);
	const [submitting, setSubmitting] = useState(false);
	const [error, setError] = useState("");
	const [notice, setNotice] = useState(loggedOut ? "你已安全退出登录。" : "");

	// 带 ?tx= 时请求会话，拿到「正在登录到：{clientName}」
	useEffect(() => {
		if (!tx) return undefined;
		let active = true;
		api.session(tx)
			.then((result) => {
				if (active) setTransaction(result.transaction);
			})
			.catch(() => undefined);
		return () => {
			active = false;
		};
	}, [tx]);

	// 已登录用户直接进入账号中心（或跳回客户端）
	useEffect(() => {
		if (loading || !user || submitting) return;
		if (transaction?.redirectUrl) {
			window.location.assign(transaction.redirectUrl);
			return;
		}
		navigate("/account", { replace: true });
	}, [loading, navigate, submitting, transaction?.redirectUrl, user]);

	const handleSubmit = async (event: FormEvent) => {
		event.preventDefault();
		if (submitting) return;
		const accountValue = account.trim();
		if (!accountValue || !password) {
			setError("请填写账号（或邮箱）与密码");
			return;
		}
		setSubmitting(true);
		setError("");
		try {
			const result = await api.login({ account: accountValue, password, remember, tx: tx ?? undefined });
			await refresh();
			const target = result.redirectUrl || transaction?.redirectUrl;
			if (target) {
				window.location.assign(target);
				return;
			}
			navigate("/account", { replace: true });
		} catch (reason) {
			const payload = reason && typeof reason === "object" && "payload" in reason ? (reason as { payload?: { retryAfterSeconds?: unknown } }).payload : undefined;
			const retryAfter = Number(payload?.retryAfterSeconds ?? 0);
			setError(reason instanceof Error ? reason.message : "登录失败，请稍后重试");
			if (Number.isFinite(retryAfter) && retryAfter > 0) setNotice("");
		} finally {
			setSubmitting(false);
		}
	};

	const registerLink = tx ? `/register?tx=${encodeURIComponent(tx)}` : "/register";
	const forgotLink = account.trim() ? `/forgot-password?email=${encodeURIComponent(account.trim())}` : "/forgot-password";

	return (
		<section className="card content-card auth-card">
			<div className="page-heading">
				<div>
					<span className="auth-eyebrow">
						<KeyRound size={13} />
						Jayson 统一账号
					</span>
					<h2>
						<LogIn size={20} />
						登录
					</h2>
				</div>
				<span>一次登录，通行全部自有服务</span>
			</div>

			{transaction?.clientName ? (
				<div className="auth-target-badge">
					<ShieldCheck size={20} />
					<div>
						正在登录到：<strong>{transaction.clientName}</strong>
						<small>登录成功后会自动跳回该应用，无需重复输入密码。</small>
					</div>
				</div>
			) : null}

			{notice ? (
				<div className="auth-alert is-success" role="status">
					<CheckCircle2 size={16} />
					<span>{notice}</span>
				</div>
			) : null}

			{error ? (
				<div className="auth-alert is-error" role="alert">
					<AlertTriangle size={16} />
					<span>{error}</span>
				</div>
			) : null}

			<form className="auth-form" onSubmit={(event) => void handleSubmit(event)} noValidate>
				<label>
					<span>
						<span>账号或邮箱</span>
						<small>支持用户名或已验证邮箱</small>
					</span>
					<input
						value={account}
						onChange={(event) => setAccount(event.target.value)}
						placeholder="请输入账号或邮箱"
						autoComplete="username"
						autoCapitalize="off"
						autoCorrect="off"
						spellCheck={false}
						disabled={submitting}
						required
					/>
				</label>

				<label>
					<span>
						<span>密码</span>
						<button type="button" className="auth-inline-link" onClick={() => navigate(forgotLink)}>
							忘记密码？
						</button>
					</span>
					<PasswordInput value={password} onChange={setPassword} placeholder="请输入密码" autoComplete="current-password" disabled={submitting} required ariaLabel="密码" />
				</label>

				<div className="auth-form-row">
					<label className="auth-check">
						<input type="checkbox" checked={remember} onChange={(event) => setRemember(event.target.checked)} disabled={submitting} />
						记住登录状态
					</label>
					<Link to={forgotLink} className="auth-inline-link">
						用邮箱重置密码
					</Link>
				</div>

				<button type="submit" className="auth-submit" disabled={submitting}>
					{submitting ? "正在登录…" : "登录"}
					<ArrowRight size={16} />
				</button>
			</form>

			<div className="auth-dialog-footer">
				<span>还没有账号？</span>
				<Link to={registerLink}>立即注册</Link>
			</div>
		</section>
	);
}
