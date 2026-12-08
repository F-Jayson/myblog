import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { api } from "./api";

const callbackErrors = {
	disabled: "管理员暂未开放用户登录。",
	expired: "登录请求已失效，请重新登录。",
	unavailable: "暂时无法连接账号中心，请稍后重试。",
	verification: "账号中心未完成身份验证，请重新登录。",
};

export function UnifiedLoginPage() {
	const [params] = useSearchParams();
	const callbackError = params.get("error");
	const [pending, setPending] = useState<{ returnTo: string; canCreate: boolean }>();
	const [binding, setBinding] = useState(false);
	const [busy, setBusy] = useState(!callbackError);
	const [error, setError] = useState("");
	const started = useRef(false);

	async function complete(input: Parameters<typeof api.authOidcComplete>[0]) {
		setBusy(true);
		setError("");
		try {
			const result = await api.authOidcComplete(input);
			if ("token" in result) {
				window.location.replace(result.returnTo);
				return;
			}
			setPending(result);
		} catch (reason) {
			setError(reason instanceof Error ? reason.message : "登录失败，请重试。");
		} finally {
			setBusy(false);
		}
	}

	useEffect(() => {
		if (callbackError || started.current) return;
		started.current = true;
		void complete({ action: "login" });
	}, [callbackError]);

	function bind(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		const fields = new FormData(event.currentTarget);
		void complete({ action: "bind", account: String(fields.get("account")), password: String(fields.get("password")) });
	}

	const message = callbackError ? Object.hasOwn(callbackErrors, callbackError)
		? callbackErrors[callbackError as keyof typeof callbackErrors] : callbackErrors.verification : error;

	return <section className="card content-card auth-oidc-page" aria-labelledby="oidc-title">
		<div className="page-heading"><h2 id="oidc-title">统一账号登录</h2></div>
		<div className="auth-oidc-content">
			{pending ? <>
				<p className="auth-lead">首次登录博客时，可以绑定原来的账号，继续使用已有评论、网盘和知识库。</p>
				{binding ? <form className="auth-form" onSubmit={bind}>
					<label><span>原博客账号或邮箱</span><input name="account" autoComplete="username" required maxLength={190} /></label>
					<label><span>原博客密码</span><input name="password" type="password" autoComplete="current-password" required maxLength={200} /></label>
					<button className="auth-submit" type="submit" disabled={busy}>验证并绑定</button>
					<button className="auth-oidc-secondary" type="button" disabled={busy} onClick={() => { setBinding(false); setError(""); }}>返回</button>
				</form> : <div className="auth-form">
					<button className="auth-submit" type="button" disabled={busy} onClick={() => { setBinding(true); setError(""); }}>绑定已有博客账号</button>
					{pending.canCreate ? <button className="auth-oidc-secondary" type="button" disabled={busy} onClick={() => void complete({ action: "create" })}>首次使用博客，创建资料</button> : null}
				</div>}
			</> : null}
			{busy ? <p className="auth-lead" role="status">正在登录…</p> : null}
			{message ? <p className="auth-error" role="alert">{message}</p> : null}
			<footer className="auth-dialog-footer"><Link to={pending?.returnTo || "/"}>返回博客</Link></footer>
		</div>
	</section>;
}
