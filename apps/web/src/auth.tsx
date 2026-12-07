import { BookOpen, Camera, Check, ImagePlus, KeyRound, LogIn, LogOut, Mail, UserRound, X } from "lucide-react";
import { Link, useLocation } from "react-router-dom";
import { createContext, useContext, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { api } from "./api";
import { CaptchaField } from "./CaptchaField";
import { resolveMediaUrl } from "./media";
import type { CommentSettings, FeatureSettings, PublicUser } from "./types";
import { StorageLocationModal } from "./StorageLocationModal";

type AuthMode = "login" | "register" | "reset";

type AuthContextValue = {
	user: PublicUser | null;
	loading: boolean;
	settings: CommentSettings;
	features: FeatureSettings;
	openAuth: (mode?: AuthMode) => void;
	closeAuth: () => void;
	login: (username: string, password: string) => Promise<PublicUser>;
	register: (input: { username: string; nickname: string; password: string; email?: string; emailCode?: string; avatar?: string; captchaId?: string; captchaCode?: string }) => Promise<PublicUser>;
	resetPassword: (input: { account: string; emailCode: string; password: string }) => Promise<PublicUser>;
	logout: () => Promise<void>;
	refresh: () => Promise<void>;
};

const defaultSettings: CommentSettings = {
	commentsEnabled: true,
	commentRegistrationEnabled: true,
	commentModerationEnabled: false,
	allowAnonymous: false,
	emailRegistrationEnabled: false,
	avatarPresets: [],
};

const defaultFeatures: FeatureSettings = {
	commentsEnabled: true,
	registrationEnabled: true,
	loginEnabled: true,
	imageHostingEnabled: true,
	clipboardEnabled: true,
	userCenterEnabled: true,
	publicResourcesEnabled: true,
	compilerEnabled: true,
	gamesEnabled: true,
	webdavEnabled: true,
	githubAccelEnabled: true,
};

const AuthContext = createContext<AuthContextValue | null>(null);

export function useAuth() {
	const value = useContext(AuthContext);
	if (!value) throw new Error("useAuth must be used inside AuthProvider");
	return value;
}

export function AuthProvider({ children }: { children: ReactNode }) {
	const { pathname } = useLocation();
	const [user, setUser] = useState<PublicUser | null>(null);
	const [loading, setLoading] = useState(true);
	const [settings, setSettings] = useState<CommentSettings>(defaultSettings);
	const [features, setFeatures] = useState<FeatureSettings>(defaultFeatures);
	const [dialogOpen, setDialogOpen] = useState(false);
	const [mode, setMode] = useState<AuthMode>("login");
	const [storageModalDismissed, setStorageModalDismissed] = useState(false);

	const refresh = async () => {
		try {
			const [nextUser, nextSettings, nextFeatures] = await Promise.all([api.authMe(), api.commentSettings(), api.features()]);
			setUser(nextUser);
			setSettings(nextSettings);
			setFeatures(nextFeatures);
		} catch (error) {
			console.error("加载会话信息失败", error);
		} finally {
			setLoading(false);
		}
	};
	useEffect(() => { void refresh(); }, []);

	useEffect(() => {
		if (user) {
			setStorageModalDismissed(false);
		}
	}, [user?.id]);

	const showInitialStorageModal = Boolean(
		user &&
		pathname !== "/auth/oidc" &&
		!loading &&
		user.storageLocationSelected === false &&
		!storageModalDismissed
	);

	const value = useMemo<AuthContextValue>(() => ({
		user,
		loading,
		settings,
		features,
		openAuth: (nextMode = "login") => { setMode(nextMode); setDialogOpen(true); },
		closeAuth: () => setDialogOpen(false),
		login: async (username, password) => { const result = await api.authLogin({ username, password }); setUser(result); setDialogOpen(false); return result; },
		register: async (input) => { const result = await api.authRegister(input); const me = await api.authMe(); setUser(me); setDialogOpen(false); return result; },
		resetPassword: async (input) => { const result = await api.authPasswordReset(input); setUser(result); setDialogOpen(false); return result; },
		// 登出必须把本地状态清干净：api.authLogout 已经在 finally 里清 token，
		// 但请求本身失败时它会抛错，若直接抛出则 setUser(null) 不执行、界面还显示已登录。
		logout: async () => {
			try {
				await api.authLogout();
			} finally {
				setUser(null);
			}
		},
		refresh,
	}), [features, loading, settings, user]);

	return (
		<AuthContext.Provider value={value}>
			{children}
			<AuthDialog open={dialogOpen} mode={mode} onModeChange={setMode} onClose={() => setDialogOpen(false)} />
			<StorageLocationModal
				open={showInitialStorageModal}
				mode="initial"
				currentLocation={user?.storageLocation}
				onClose={() => setStorageModalDismissed(true)}
				onSuccess={() => void refresh()}
			/>
		</AuthContext.Provider>
	);
}

function displayName(user: PublicUser) {
	return user.nickname?.trim() || user.displayName?.trim() || user.username || user.account || "用户";
}

export function UserAvatar({ user, size = 32 }: { user: PublicUser; size?: number }) {
	const source = resolveMediaUrl(user.avatar);
	return source ? <img className="user-avatar" src={source} alt={`${displayName(user)} 的头像`} width={size} height={size} loading="lazy" decoding="async" /> : <span className="user-avatar user-avatar-fallback" style={{ width: size, height: size }}>{displayName(user).slice(0, 1).toUpperCase()}</span>;
}

function AuthDialog({ open, mode, onModeChange, onClose }: { open: boolean; mode: AuthMode; onModeChange: (mode: AuthMode) => void; onClose: () => void }) {
	const { settings, features, login, register, resetPassword } = useAuth();
	const { pathname, search, hash } = useLocation();
	const [username, setUsername] = useState("");
	const [nickname, setNickname] = useState("");
	const [password, setPassword] = useState("");
	const [confirmPassword, setConfirmPassword] = useState("");
	const [email, setEmail] = useState("");
	const [emailCode, setEmailCode] = useState("");
	const [avatarUrl, setAvatarUrl] = useState("");
	const [avatarFile, setAvatarFile] = useState<File | null>(null);
	const [avatarChoice, setAvatarChoice] = useState("");
	const [error, setError] = useState("");
	const [notice, setNotice] = useState("");
	const [captchaId, setCaptchaId] = useState("");
	const [captchaCode, setCaptchaCode] = useState("");
	const [captchaEpoch, setCaptchaEpoch] = useState(0);
	const [busy, setBusy] = useState(false);
	const [codeBusy, setCodeBusy] = useState(false);
	const [codeCooldown, setCodeCooldown] = useState(0);
	const [avatarUploading, setAvatarUploading] = useState(false);
	const fileInput = useRef<HTMLInputElement>(null);
	useEffect(() => {
		if (!open) return;
		setError("");
		setNotice("");
		setPassword("");
		setConfirmPassword("");
		setEmailCode("");
		setCaptchaCode("");
		setAvatarFile(null);
		setAvatarChoice("");
	}, [open, mode]);
	useEffect(() => {
		if (!open) return undefined;
		const listener = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
		window.addEventListener("keydown", listener);
		return () => window.removeEventListener("keydown", listener);
	}, [onClose, open]);
	useEffect(() => {
		if (codeCooldown <= 0) return undefined;
		const timer = window.setInterval(() => setCodeCooldown((value) => Math.max(0, value - 1)), 1000);
		return () => window.clearInterval(timer);
	}, [codeCooldown]);
	if (!open) return null;
	if ((mode === "login" || mode === "reset") && !features.loginEnabled) return <div className="auth-overlay" role="presentation" onMouseDown={(event) => { if (event.currentTarget === event.target) onClose(); }}><section className="auth-dialog" role="dialog" aria-modal="true"><header className="auth-dialog-heading"><div><span className="auth-eyebrow"><UserRound size={14} /> 博客社区</span><h2>登录已关闭</h2></div><button type="button" className="auth-close" title="关闭" aria-label="关闭" onClick={onClose}><X size={19} /></button></header><p className="auth-lead">管理员暂未开放用户登录。</p></section></div>;
	const oidcStart = `/api/auth/oidc/start?${new URLSearchParams({ returnTo: pathname + search + hash })}`;
	const registrationOpen = settings.commentRegistrationEnabled && features.registrationEnabled;
	if (mode === "register" && features.oidcLoginEnabled) {
		return <div className="auth-overlay" role="presentation" onMouseDown={(event) => { if (event.currentTarget === event.target) onClose(); }}>
			<section className="auth-dialog" role="dialog" aria-modal="true" aria-labelledby="auth-dialog-title">
				<header className="auth-dialog-heading">
					<h2 id="auth-dialog-title">注册统一账号</h2>
					<button type="button" className="auth-close" aria-label="关闭" onClick={onClose}><X size={19} /></button>
				</header>
				{registrationOpen && features.loginEnabled ? <>
					<p className="auth-lead">在账号中心注册一次，即可登录博客和其他已接入的项目。</p>
					<a className="auth-submit auth-oidc-entry" href={`${oidcStart}&intent=register`}><UserRound size={17} />前往账号中心</a>
				</> : <p className="auth-lead">管理员暂未开放用户注册。</p>}
				<footer className="auth-dialog-footer"><button type="button" onClick={() => onModeChange("login")}>返回登录</button></footer>
			</section>
		</div>;
	}
	const submit = async (event: FormEvent) => {
		event.preventDefault();
		setError("");
		setNotice("");
		if (username.trim().length < 3) { setError("账号至少需要 3 个字符"); return; }
		if (password.length < 8) { setError("密码至少需要 8 个字符"); return; }
		if (mode === "reset" && !/^\d{6}$/u.test(emailCode.trim())) { setError("请输入 6 位邮箱验证码"); return; }
		if (mode === "reset" && password !== confirmPassword) { setError("两次输入的密码不一致"); return; }
		if (mode === "register" && !features.registrationEnabled) { setError("管理员暂未开放用户注册"); return; }
		if (mode === "register" && nickname.trim().length < 1) { setError("请输入昵称"); return; }
		if (mode === "register" && settings.emailRegistrationEnabled && !/^\S+@\S+\.\S+$/u.test(email.trim())) { setError("请输入有效的邮箱地址"); return; }
		if (mode === "register" && settings.emailRegistrationEnabled && !/^\d{6}$/u.test(emailCode.trim())) { setError("请输入 6 位邮箱验证码"); return; }
		if (mode === "register" && !settings.emailRegistrationEnabled && captchaCode.trim().length !== 6) { setError("请输入 6 位图形验证码"); return; }
		setBusy(true);
		try {
			let avatar = avatarChoice || avatarUrl.trim();
			if (mode === "register" && avatarFile) {
				if (!features.userCenterEnabled || !features.imageHostingEnabled) throw new Error("头像上传功能当前已关闭");
				setAvatarUploading(true);
				avatar = await api.uploadAvatar(avatarFile);
			}
			if (mode === "login") await login(username.trim(), password);
			else if (mode === "reset") await resetPassword({ account: username.trim(), emailCode: emailCode.trim(), password });
			else await register({ username: username.trim(), nickname: nickname.trim(), password, email: email.trim() || undefined, emailCode: emailCode.trim() || undefined, avatar: avatar || undefined, captchaId, captchaCode: captchaCode.trim() });
		} catch (reason) {
			setError(reason instanceof Error ? reason.message : "操作失败，请稍后重试");
			if (mode === "register" && !settings.emailRegistrationEnabled) refreshCaptcha();
		} finally { setAvatarUploading(false); setBusy(false); }
	};
	const chooseFile = (file: File | undefined) => {
		if (!file) return;
		if (!file.type.startsWith("image/")) { setError("头像必须是图片文件"); return; }
		if (file.size > 3 * 1024 * 1024) { setError("头像不能超过 3MB"); return; }
		setError("");
		setAvatarFile(file);
		setAvatarChoice("");
		setAvatarUrl("");
	};
	const refreshCaptcha = () => {
		setCaptchaCode("");
		setCaptchaEpoch((value) => value + 1);
	};
	const sendCode = async () => {
		if (!/^\S+@\S+\.\S+$/u.test(email.trim())) { setError("请先输入有效的邮箱地址"); return; }
		if (captchaCode.trim().length !== 6) { setError("请输入 6 位图形验证码"); return; }
		setCodeBusy(true); setError(""); setNotice("");
		try {
			const result = await api.authEmailCode(email.trim(), { captchaId, captchaCode: captchaCode.trim() });
			if (result.debugCode) setEmailCode(result.debugCode);
			if (result.sent) setCodeCooldown(60);
			else setError(result.error || "验证码发送失败，请检查邮箱服务配置");
		} catch (reason) { setError(reason instanceof Error ? reason.message : "验证码发送失败"); }
		finally { setCodeBusy(false); refreshCaptcha(); }
	};
	const sendResetCode = async () => {
		if (username.trim().length < 3) { setError("请先输入账号或绑定邮箱"); return; }
		if (captchaCode.trim().length !== 6) { setError("请输入 6 位图形验证码"); return; }
		setCodeBusy(true); setError(""); setNotice("");
		try {
			const result = await api.authPasswordResetCode(username.trim(), { captchaId, captchaCode: captchaCode.trim() });
			if (result.debugCode) setEmailCode(result.debugCode);
			if (result.sent) {
				setCodeCooldown(60);
				setNotice(result.message || "如果该账号已绑定邮箱，验证码已发送，请查收。");
			} else setError(result.error || "验证码发送失败，请检查邮箱服务配置");
		} catch (reason) { setError(reason instanceof Error ? reason.message : "验证码发送失败"); }
		finally { setCodeBusy(false); refreshCaptcha(); }
	};
	const title = mode === "login" ? "登录账号" : mode === "reset" ? "找回密码" : "创建账号";
	const passwordLabel = mode === "reset" ? "新密码" : "密码";
	const submitLabel = busy ? "处理中..." : mode === "login" ? "登录" : mode === "reset" ? "重置并登录" : "注册";
	return <div className="auth-overlay" role="presentation" onMouseDown={(event) => { if (event.currentTarget === event.target) onClose(); }}>
		<section className="auth-dialog" role="dialog" aria-modal="true" aria-labelledby="auth-dialog-title">
			<header className="auth-dialog-heading"><div><span className="auth-eyebrow">{mode === "reset" ? <KeyRound size={14} /> : <UserRound size={14} />} 博客社区</span><h2 id="auth-dialog-title">{title}</h2></div><button type="button" className="auth-close" title="关闭" aria-label="关闭" onClick={onClose}><X size={19} /></button></header>
			{mode === "login" ? <p className="auth-lead">登录后参与评论、回复和表情互动。</p> : mode === "reset" ? <p className="auth-lead">向账号绑定的邮箱发送验证码。未绑定邮箱的账号无法自助找回，请联系管理员。</p> : <p className="auth-lead">注册一个账号，留下你的头像和昵称。</p>}
			{mode === "login" && features.oidcLoginEnabled ? <>
				<a className="auth-submit auth-oidc-entry" href={oidcStart}><LogIn size={17} />使用统一账号登录</a>
				<p className="auth-lead">也可以用原博客账号登录</p>
			</> : null}
			<form className="auth-form" onSubmit={submit}>
				<label><span>{mode === "reset" ? "账号或邮箱" : "账号"}</span><input autoFocus value={username} onChange={(event) => setUsername(event.target.value)} autoComplete="username" placeholder={mode === "reset" ? "请输入账号或绑定邮箱" : "请输入账号"} /></label>
				{mode === "register" ? <label><span>昵称</span><input value={nickname} onChange={(event) => setNickname(event.target.value)} autoComplete="nickname" placeholder="评论区展示的昵称" /></label> : null}
				{mode === "reset" ? <CaptchaField code={captchaCode} onCodeChange={setCaptchaCode} onCaptchaIdChange={setCaptchaId} refreshKey={captchaEpoch} /> : null}
				{mode === "reset" ? <label><span>邮箱验证码</span><div className="auth-input-with-action"><input value={emailCode} onChange={(event) => setEmailCode(event.target.value)} inputMode="numeric" autoComplete="one-time-code" placeholder="请输入验证码" /><button type="button" disabled={codeBusy || codeCooldown > 0} onClick={() => void sendResetCode()}>{codeBusy ? "发送中" : codeCooldown ? `${codeCooldown}s` : "发送验证码"}</button></div></label> : null}
				<label><span>{passwordLabel}</span><input type="password" value={password} onChange={(event) => setPassword(event.target.value)} autoComplete={mode === "login" ? "current-password" : "new-password"} placeholder="至少 8 个字符" /></label>
				{mode === "login" ? <div className="auth-assist"><button type="button" onClick={() => onModeChange("reset")}>忘记密码？</button></div> : null}
				{mode === "reset" ? <label><span>确认新密码</span><input type="password" value={confirmPassword} onChange={(event) => setConfirmPassword(event.target.value)} autoComplete="new-password" placeholder="再次输入新密码" /></label> : null}
				{mode === "register" ? <>
					<label><span>邮箱 {settings.emailRegistrationEnabled ? <em>必填</em> : <small>可选</small>}</span><input type="email" value={email} onChange={(event) => setEmail(event.target.value)} autoComplete="email" placeholder="接收验证码和通知" /></label>
					{settings.emailRegistrationEnabled ? <><CaptchaField code={captchaCode} onCodeChange={setCaptchaCode} onCaptchaIdChange={setCaptchaId} refreshKey={captchaEpoch} /><label><span>邮箱验证码</span><div className="auth-input-with-action"><input value={emailCode} onChange={(event) => setEmailCode(event.target.value)} inputMode="numeric" placeholder="请输入验证码" /><button type="button" disabled={codeBusy || codeCooldown > 0} onClick={() => void sendCode()}>{codeBusy ? "发送中" : codeCooldown ? `${codeCooldown}s` : "发送验证码"}</button></div></label></> : <CaptchaField code={captchaCode} onCodeChange={setCaptchaCode} onCaptchaIdChange={setCaptchaId} refreshKey={captchaEpoch} />}
					<div className="auth-avatar-field"><div className="auth-field-label"><span>头像</span><small>可选，不超过 3MB</small></div><div className="auth-avatar-options">
						{settings.avatarPresets.slice(0, 18).map((preset) => <button type="button" key={preset} className={avatarChoice === preset ? "selected" : ""} title="选择预设头像" onClick={() => { setAvatarChoice(preset); setAvatarFile(null); setAvatarUrl(""); }}><img src={resolveMediaUrl(preset)} alt="" /></button>)}
						{features.userCenterEnabled && features.imageHostingEnabled ? <><button type="button" className="auth-avatar-upload" title="上传头像" onClick={() => fileInput.current?.click()}><ImagePlus size={17} /><span>{avatarUploading ? "上传中" : avatarFile ? avatarFile.name : "上传"}</span></button><input ref={fileInput} hidden type="file" accept="image/png,image/jpeg,image/gif,image/webp" onChange={(event) => chooseFile(event.target.files?.[0])} /></> : <small>头像文件上传已关闭</small>}
					</div><div className="auth-input-with-icon"><Camera size={15} /><input value={avatarUrl} onChange={(event) => { setAvatarUrl(event.target.value); setAvatarChoice(""); setAvatarFile(null); }} placeholder="或输入图床链接" /></div></div>
				</> : null}
				{notice ? <p className="auth-success" role="status">{notice}</p> : null}
				{error ? <p className="auth-error" role="alert">{error}</p> : null}
				<button className="auth-submit" type="submit" disabled={busy}>{mode === "login" ? <LogIn size={17} /> : mode === "reset" ? <KeyRound size={17} /> : <Check size={17} />}{submitLabel}</button>
			</form>
			<footer className="auth-dialog-footer">{mode === "login" ? registrationOpen ? <><span>还没有账号？</span><button type="button" onClick={() => onModeChange("register")}>立即注册</button></> : <span>管理员暂未开放用户注册</span> : mode === "reset" ? <><span>想起密码了？</span><button type="button" onClick={() => onModeChange("login")}>返回登录</button></> : features.loginEnabled ? <><span>已有账号？</span><button type="button" onClick={() => onModeChange("login")}>返回登录</button></> : null}</footer>
		</section>
	</div>;
}

export function AccountMenu() {
	const { user, openAuth, logout } = useAuth();
	const [open, setOpen] = useState(false);
	const menuRef = useRef<HTMLDivElement>(null);

	useEffect(() => {
		if (!open) return;
		const handleClickOutside = (e: MouseEvent) => {
			if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
				setOpen(false);
			}
		};
		document.addEventListener("mousedown", handleClickOutside);
		return () => document.removeEventListener("mousedown", handleClickOutside);
	}, [open]);

	if (!user) return <button type="button" className="account-entry" title="登录 / 注册" onClick={() => openAuth("login")}><LogIn size={18} /><span>登录</span></button>;

	return (
		<div className="account-menu-wrap" ref={menuRef}>
			<button
				type="button"
				className={`account-entry account-entry-user ${open ? "is-active" : ""}`}
				title="打开账号菜单"
				onClick={() => setOpen((value) => !value)}
			>
				<UserAvatar user={user} size={28} />
				<span>{displayName(user)}</span>
			</button>
			{open ? (
				<div className="account-menu">
					<div className="account-menu-user">
						<UserAvatar user={user} size={38} />
						<div>
							<strong>{displayName(user)}</strong>
							<small>@{user.username || user.account}</small>
						</div>
					</div>
					<Link to="/user/center" onClick={() => setOpen(false)} className="account-menu-item">
						<UserRound size={16} />
						<span>个人中心</span>
					</Link>
					<Link to="/knowledge" onClick={() => setOpen(false)} className="account-menu-item">
						<BookOpen size={16} />
						<span>个人知识库</span>
					</Link>
					<button type="button" className="account-menu-item" onClick={() => { setOpen(false); void logout(); }}>
						<LogOut size={16} />
						<span>退出登录</span>
					</button>
				</div>
			) : null}
		</div>
	);
}
