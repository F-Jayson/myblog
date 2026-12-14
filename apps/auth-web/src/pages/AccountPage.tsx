import {
	AlertTriangle,
	AppWindow,
	BadgeCheck,
	CheckCircle2,
	Globe2,
	KeyRound,
	Laptop,
	LogOut,
	MonitorSmartphone,
	Save,
	Shield,
	ShieldCheck,
	Trash2,
	UserRound,
} from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { api } from "../api";
import { useAuth } from "../auth";
import { AvatarPicker } from "../components/AvatarPicker";
import { PasswordInput } from "../components/PasswordInput";
import { formatDateTime, relativeTime, UserAvatar } from "../Shell";
import type { AuthorizedApp, DeviceSession } from "../types";

type TabKey = "profile" | "security" | "devices" | "apps";

const TABS: { key: TabKey; label: string; icon: typeof UserRound }[] = [
	{ key: "profile", label: "个人资料", icon: UserRound },
	{ key: "security", label: "安全设置", icon: Shield },
	{ key: "devices", label: "登录设备", icon: MonitorSmartphone },
	{ key: "apps", label: "已授权应用", icon: AppWindow },
];

function normalizeTab(value: string | null): TabKey {
	if (value === "security" || value === "devices" || value === "apps") return value;
	return "profile";
}

export function AccountPage() {
	const { user, loading, config, setUser, logout } = useAuth();
	const navigate = useNavigate();
	const [search, setSearch] = useSearchParams();
	const tab = normalizeTab(search.get("tab"));

	// 个人资料
	const [nickname, setNickname] = useState("");
	const [avatar, setAvatar] = useState("");
	const [avatarSelection, setAvatarSelection] = useState("");
	const [savingProfile, setSavingProfile] = useState(false);
	const [profileMessage, setProfileMessage] = useState("");
	const [profileError, setProfileError] = useState("");

	// 安全设置
	const [currentPassword, setCurrentPassword] = useState("");
	const [newPassword, setNewPassword] = useState("");
	const [confirmPassword, setConfirmPassword] = useState("");
	const [logoutOthers, setLogoutOthers] = useState(true);
	const [changingPassword, setChangingPassword] = useState(false);
	const [passwordMessage, setPasswordMessage] = useState("");
	const [passwordError, setPasswordError] = useState("");

	// 登录设备 / 已授权应用
	const [sessions, setSessions] = useState<DeviceSession[]>([]);
	const [sessionsLoading, setSessionsLoading] = useState(false);
	const [sessionBusy, setSessionBusy] = useState("");
	const [sessionError, setSessionError] = useState("");
	const [apps, setApps] = useState<AuthorizedApp[]>([]);
	const [appsLoading, setAppsLoading] = useState(false);
	const [appBusy, setAppBusy] = useState("");
	const [appError, setAppError] = useState("");

	// 未登录自动跳转 /login（带上当前页面以便登录后回来）
	useEffect(() => {
		if (loading) return;
		if (!user) navigate("/login", { replace: true });
	}, [loading, navigate, user]);

	useEffect(() => {
		if (!user) return;
		setNickname(user.nickname);
		setAvatar(user.avatar ?? "");
		// 已保存的头像不是本次新选的，清掉过期令牌
		setAvatarSelection("");
	}, [user]);

	const loadSessions = () => {
		setSessionsLoading(true);
		setSessionError("");
		api.sessions()
			.then(setSessions)
			.catch((reason: unknown) => setSessionError(reason instanceof Error ? reason.message : "登录设备加载失败"))
			.finally(() => setSessionsLoading(false));
	};

	const loadApps = () => {
		setAppsLoading(true);
		setAppError("");
		api.authorizedApps()
			.then(setApps)
			.catch((reason: unknown) => setAppError(reason instanceof Error ? reason.message : "已授权应用加载失败"))
			.finally(() => setAppsLoading(false));
	};

	useEffect(() => {
		if (tab === "devices" && sessions.length === 0 && !sessionsLoading) loadSessions();
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [tab]);

	useEffect(() => {
		if (tab === "apps" && apps.length === 0 && !appsLoading) loadApps();
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [tab]);

	if (loading || !user) {
		return (
			<section className="card content-card">
				<div className="auth-loading">
					<KeyRound size={22} className="spin" />
					正在检查登录状态…
				</div>
			</section>
		);
	}

	const switchTab = (next: TabKey) => {
		setSearch(next === "profile" ? {} : { tab: next }, { replace: true });
	};

	const saveProfile = async (event: FormEvent) => {
		event.preventDefault();
		if (savingProfile) return;
		const nextNickname = nickname.trim();
		if (!nextNickname) {
			setProfileError("昵称不能为空");
			return;
		}
		setSavingProfile(true);
		setProfileError("");
		setProfileMessage("");
		try {
			const avatarChanged = avatar !== (user.avatar ?? "") || Boolean(avatarSelection);
			const updated = await api.updateProfile({
				nickname: nextNickname,
				// 仅在头像实际变更时提交头像字段；优先回传博客签发的 selection 令牌
				...(avatarChanged
					? avatarSelection
						? { avatarSelection }
						: { avatar: avatar || null }
					: {}),
			});
			setUser(updated);
			setProfileMessage("个人资料已更新");
		} catch (reason) {
			setProfileError(reason instanceof Error ? reason.message : "资料更新失败");
		} finally {
			setSavingProfile(false);
		}
	};

	const submitPassword = async (event: FormEvent) => {
		event.preventDefault();
		if (changingPassword) return;
		if (!currentPassword) {
			setPasswordError("请输入当前密码");
			return;
		}
		if (newPassword.length < config.passwordMinLength) {
			setPasswordError(`新密码至少需要 ${config.passwordMinLength} 位`);
			return;
		}
		if (newPassword !== confirmPassword) {
			setPasswordError("两次输入的新密码不一致");
			return;
		}
		setChangingPassword(true);
		setPasswordError("");
		setPasswordMessage("");
		try {
			await api.changePassword({ currentPassword, newPassword, logoutOtherDevices: logoutOthers });
			setCurrentPassword("");
			setNewPassword("");
			setConfirmPassword("");
			setPasswordMessage(logoutOthers ? "密码已更新，其他设备已下线" : "密码已更新");
		} catch (reason) {
			setPasswordError(reason instanceof Error ? reason.message : "密码修改失败");
		} finally {
			setChangingPassword(false);
		}
	};

	const revokeSession = async (id: string) => {
		const target = sessions.find((item) => item.id === id);
		setSessionBusy(id);
		setSessionError("");
		try {
			await api.revokeSession(id);
			setSessions((current) => current.filter((item) => item.id !== id));
			// 后端撤销当前会话时会清掉 Cookie，需要真正退出
			if (target?.current) window.location.assign("/login?loggedOut=1");
		} catch (reason) {
			setSessionError(reason instanceof Error ? reason.message : "下线失败");
		} finally {
			setSessionBusy("");
		}
	};

	const revokeOthers = async () => {
		setSessionBusy("others");
		setSessionError("");
		try {
			await api.revokeOtherSessions();
			setSessions((current) => current.filter((item) => item.current));
		} catch (reason) {
			setSessionError(reason instanceof Error ? reason.message : "下线失败");
		} finally {
			setSessionBusy("");
		}
	};

	const revokeApp = async (id: string) => {
		setAppBusy(id);
		setAppError("");
		try {
			await api.revokeAuthorizedApp(id);
			setApps((current) => current.filter((item) => item.id !== id));
		} catch (reason) {
			setAppError(reason instanceof Error ? reason.message : "撤销授权失败");
		} finally {
			setAppBusy("");
		}
	};

	return (
		<section className="card content-card auth-card">
			<div className="page-heading">
				<div>
					<span className="auth-eyebrow">
						<ShieldCheck size={13} />
						Jayson 统一账号
					</span>
					<h2>
						<UserAvatar user={user} size={26} />
						{user.nickname || user.account}
					</h2>
				</div>
				<span>管理资料、安全与授权</span>
			</div>

			<div className="account-tabs" role="tablist">
				{TABS.map((item) => (
					<button
						key={item.key}
						type="button"
						role="tab"
						aria-selected={tab === item.key}
						className={tab === item.key ? "selected" : ""}
						onClick={() => switchTab(item.key)}
					>
						<item.icon size={16} />
						{item.label}
					</button>
				))}
			</div>

			{tab === "profile" ? (
				<div className="account-panel">
					<h3 className="account-panel-title">
						<UserRound size={18} />
						个人资料
					</h3>

					<div className="account-readonly-grid">
						<div className="account-readonly">
							<span>账号</span>
							<strong>{user.account}</strong>
						</div>
						<div className="account-readonly">
							<span>邮箱</span>
							<strong>
								{user.email || "未绑定"}
								{user.emailVerified ? (
									<span className="badge-verified">
										<BadgeCheck size={12} />已验证
									</span>
								) : (
									<span className="badge-warn">未验证</span>
								)}
							</strong>
						</div>
						<div className="account-readonly">
							<span>注册时间</span>
							<strong>{formatDateTime(user.createdAt)}</strong>
						</div>
						<div className="account-readonly">
							<span>最近登录</span>
							<strong>{formatDateTime(user.lastLoginAt)}</strong>
						</div>
					</div>

					{profileError ? (
						<div className="auth-alert is-error" role="alert">
							<AlertTriangle size={16} />
							<span>{profileError}</span>
						</div>
					) : null}
					{profileMessage ? (
						<div className="auth-alert is-success" role="status">
							<CheckCircle2 size={16} />
							<span>{profileMessage}</span>
						</div>
					) : null}

					<form className="auth-form" onSubmit={(event) => void saveProfile(event)} noValidate>
						<label>
							<span>
								<span>昵称</span>
								<small>展示在博客与各服务中</small>
							</span>
							<input value={nickname} onChange={(event) => setNickname(event.target.value)} placeholder="请输入昵称" maxLength={32} disabled={savingProfile} required />
						</label>

						<AvatarPicker
							value={avatar}
							onChange={(url, selection) => {
								setAvatar(url);
								setAvatarSelection(selection ?? "");
							}}
							endpoint={config.avatarEndpoint}
							uploadEnabled={config.uploadEnabled}
							disabled={savingProfile}
							hint="与博客注册页共用同一套预设头像"
						/>

						<button type="submit" className="auth-submit" disabled={savingProfile}>
							<Save size={16} />
							{savingProfile ? "正在保存…" : "保存资料"}
						</button>
					</form>
				</div>
			) : null}

			{tab === "security" ? (
				<div className="account-panel">
					<h3 className="account-panel-title">
						<Shield size={18} />
						修改密码
					</h3>

					{passwordError ? (
						<div className="auth-alert is-error" role="alert">
							<AlertTriangle size={16} />
							<span>{passwordError}</span>
						</div>
					) : null}
					{passwordMessage ? (
						<div className="auth-alert is-success" role="status">
							<CheckCircle2 size={16} />
							<span>{passwordMessage}</span>
						</div>
					) : null}

					<form className="auth-form" onSubmit={(event) => void submitPassword(event)} noValidate>
						<label>
							<span>
								<span>当前密码</span>
								<small>用于确认是本人操作</small>
							</span>
							<PasswordInput value={currentPassword} onChange={setCurrentPassword} placeholder="请输入当前密码" autoComplete="current-password" disabled={changingPassword} required ariaLabel="当前密码" />
						</label>
						<label>
							<span>
								<span>新密码</span>
								<small>至少 {config.passwordMinLength} 位</small>
							</span>
							<PasswordInput
								value={newPassword}
								onChange={setNewPassword}
								placeholder={`请输入新密码（至少 ${config.passwordMinLength} 位）`}
								autoComplete="new-password"
								disabled={changingPassword}
								required
								ariaLabel="新密码"
							/>
						</label>
						<label>
							<span>
								<span>确认新密码</span>
								<small>请再次输入</small>
							</span>
							<PasswordInput value={confirmPassword} onChange={setConfirmPassword} placeholder="请再次输入新密码" autoComplete="new-password" disabled={changingPassword} required ariaLabel="确认新密码" />
						</label>

						<label className="auth-check">
							<input type="checkbox" checked={logoutOthers} onChange={(event) => setLogoutOthers(event.target.checked)} disabled={changingPassword} />
							修改后下线其他设备
						</label>

						<button type="submit" className="auth-submit" disabled={changingPassword}>
							<KeyRound size={16} />
							{changingPassword ? "正在更新…" : "更新密码"}
						</button>
					</form>

					<div className="auth-form-row">
						<span className="auth-lead">想彻底退出所有设备？</span>
						<button
							type="button"
							className="auth-danger-button"
							onClick={() => {
								void logout().then(() => window.location.assign("/login?loggedOut=1"));
							}}
						>
							<LogOut size={15} />
							退出登录
						</button>
					</div>
				</div>
			) : null}

			{tab === "devices" ? (
				<div className="account-panel">
					<div className="auth-form-row">
						<h3 className="account-panel-title">
							<MonitorSmartphone size={18} />
							登录设备
						</h3>
						<div style={{ display: "flex", gap: ".4rem" }}>
							<button type="button" className="auth-secondary" onClick={loadSessions} disabled={sessionsLoading}>
								{sessionsLoading ? "刷新中…" : "刷新"}
							</button>
							<button type="button" className="auth-danger-button" onClick={() => void revokeOthers()} disabled={sessionBusy !== "" || sessions.length <= 1}>
								<LogOut size={15} />
								{sessionBusy === "others" ? "处理中…" : "下线其他所有设备"}
							</button>
						</div>
					</div>

					{sessionError ? (
						<div className="auth-alert is-error" role="alert">
							<AlertTriangle size={16} />
							<span>{sessionError}</span>
						</div>
					) : null}

					{sessionsLoading && sessions.length === 0 ? (
						<div className="auth-loading">
							<Laptop size={20} className="spin" />
							正在加载登录设备…
						</div>
					) : sessions.length === 0 ? (
						<div className="auth-empty">
							<MonitorSmartphone size={26} />
							<span>暂时没有其他活跃会话</span>
						</div>
					) : (
						<div className="session-list">
							{sessions.map((session) => (
								<div className="session-item" key={session.id}>
									<div className="session-item-main">
										<strong>
											<Laptop size={15} />
											{session.deviceLabel || `${session.browser} · ${session.os}`}
											{session.current ? (
												<span className="badge-current">
													<CheckCircle2 size={11} />当前设备
												</span>
											) : null}
										</strong>
										<p>
											{session.browser} · {session.os} · IP {session.ip}
											{session.rememberMe ? " · 已记住登录" : ""}
										</p>
										<small>
											登录于 {formatDateTime(session.createdAt)} · 活跃于 {relativeTime(session.lastActiveAt)}
											{session.expiresAt ? ` · 有效期至 ${formatDateTime(session.expiresAt)}` : ""}
										</small>
									</div>
									<div className="session-item-side">
										<button
											type="button"
											className="auth-danger-button"
											onClick={() => void revokeSession(session.id)}
											disabled={sessionBusy !== ""}
											title={session.current ? "下线当前设备会立即退出登录" : "下线该设备"}
										>
											<LogOut size={15} />
											{sessionBusy === session.id ? "下线中…" : "下线"}
										</button>
									</div>
								</div>
							))}
						</div>
					)}
				</div>
			) : null}

			{tab === "apps" ? (
				<div className="account-panel">
					<div className="auth-form-row">
						<h3 className="account-panel-title">
							<AppWindow size={18} />
							已授权应用
						</h3>
						<button type="button" className="auth-secondary" onClick={loadApps} disabled={appsLoading}>
							{appsLoading ? "刷新中…" : "刷新"}
						</button>
					</div>

					{appError ? (
						<div className="auth-alert is-error" role="alert">
							<AlertTriangle size={16} />
							<span>{appError}</span>
						</div>
					) : null}

					{appsLoading && apps.length === 0 ? (
						<div className="auth-loading">
							<AppWindow size={20} className="spin" />
							正在加载已授权应用…
						</div>
					) : apps.length === 0 ? (
						<div className="auth-empty">
							<AppWindow size={26} />
							<span>还没有应用使用过你的统一账号</span>
						</div>
					) : (
						<div className="app-list">
							{apps.map((app) => (
								<div className="app-item" key={app.id}>
									<span className="app-item-logo">
										{app.logo ? <img src={app.logo} alt="" loading="lazy" decoding="async" /> : <Globe2 size={18} />}
									</span>
									<div className="app-item-main">
										<strong>{app.name}</strong>
										<small>客户端标识：{app.clientId || "未提供"}</small>
										<p>
											首次使用 {formatDateTime(app.firstUsedAt)} · 最近使用 {relativeTime(app.lastUsedAt)}
										</p>
									</div>
									<button type="button" className="auth-danger-button" onClick={() => void revokeApp(app.id)} disabled={appBusy !== ""}>
										<Trash2 size={15} />
										{appBusy === app.id ? "撤销中…" : "撤销授权"}
									</button>
								</div>
							))}
						</div>
					)}
				</div>
			) : null}

			<div className="auth-dialog-footer">
				<span>需要回到博客？</span>
				<a href="https://blog.fjayson.com/">返回博客</a>
			</div>
		</section>
	);
}
