import { AlertTriangle, AppWindow, CheckCircle2, Copy, KeyRound, Plus, RefreshCw, ShieldAlert, ShieldCheck, Users } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "../api";
import { useAuth } from "../auth";
import { formatDateTime, relativeTime } from "../Shell";
import type { AdminUser, OidcClient } from "../types";

type AdminTab = "users" | "clients";

export function AdminPage() {
	const { user, loading } = useAuth();
	const navigate = useNavigate();
	const [tab, setTab] = useState<AdminTab>("users");

	const [users, setUsers] = useState<AdminUser[]>([]);
	const [usersLoading, setUsersLoading] = useState(false);
	const [usersError, setUsersError] = useState("");
	const [userBusy, setUserBusy] = useState("");

	const [clients, setClients] = useState<OidcClient[]>([]);
	const [clientsLoading, setClientsLoading] = useState(false);
	const [clientsError, setClientsError] = useState("");
	const [clientBusy, setClientBusy] = useState("");
	const [newSecret, setNewSecret] = useState<{ clientId: string; secret: string } | null>(null);

	const [createForm, setCreateForm] = useState({ clientId: "", name: "", redirectUris: "", publicClient: false });
	const [creating, setCreating] = useState(false);
	const [createError, setCreateError] = useState("");
	const [editing, setEditing] = useState<{ id: string; redirectUris: string } | null>(null);

	useEffect(() => {
		if (loading) return;
		if (!user) {
			navigate("/login", { replace: true });
			return;
		}
		if (user.role !== "admin") navigate("/account", { replace: true });
	}, [loading, navigate, user]);

	const loadUsers = () => {
		setUsersLoading(true);
		setUsersError("");
		api.adminUsers()
			.then(setUsers)
			.catch((reason: unknown) => setUsersError(reason instanceof Error ? reason.message : "用户列表加载失败"))
			.finally(() => setUsersLoading(false));
	};

	const loadClients = () => {
		setClientsLoading(true);
		setClientsError("");
		api.adminClients()
			.then(setClients)
			.catch((reason: unknown) => setClientsError(reason instanceof Error ? reason.message : "客户端列表加载失败"))
			.finally(() => setClientsLoading(false));
	};

	useEffect(() => {
		if (loading || !user || user.role !== "admin") return;
		if (tab === "users" && users.length === 0 && !usersLoading) loadUsers();
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [loading, tab, user]);

	useEffect(() => {
		if (loading || !user || user.role !== "admin") return;
		if (tab === "clients" && clients.length === 0 && !clientsLoading) loadClients();
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [loading, tab, user]);

	if (loading) {
		return (
			<section className="card content-card">
				<div className="auth-loading">
					<KeyRound size={22} className="spin" />
					正在检查权限…
				</div>
			</section>
		);
	}

	if (!user || user.role !== "admin") {
		return (
			<section className="card content-card auth-card">
				<div className="auth-alert is-error">
					<ShieldAlert size={16} />
					<span>只有管理员可以访问此页面。</span>
				</div>
			</section>
		);
	}

	const toggleUser = async (target: AdminUser) => {
		setUserBusy(target.id);
		setUsersError("");
		try {
			await api.setUserEnabled(target.id, !target.enabled);
			setUsers((current) => current.map((item) => (item.id === target.id ? { ...item, enabled: !item.enabled } : item)));
		} catch (reason) {
			setUsersError(reason instanceof Error ? reason.message : "操作失败");
		} finally {
			setUserBusy("");
		}
	};

	const createClient = async (event: FormEvent) => {
		event.preventDefault();
		if (creating) return;
		if (!createForm.clientId.trim() || !createForm.name.trim()) {
			setCreateError("客户端标识与名称都是必填项");
			return;
		}
		setCreating(true);
		setCreateError("");
		setNewSecret(null);
		try {
			const redirectUris = createForm.redirectUris
				.split(/\n/gu)
				.map((item) => item.trim())
				.filter(Boolean);
			if (!redirectUris.length) {
				setCreateError("至少填写一个回调地址");
				return;
			}
			const result = await api.createClient({
				clientId: createForm.clientId.trim(),
				name: createForm.name.trim(),
				redirectUris,
				publicClient: createForm.publicClient,
			});
			// 机密客户端的明文密钥只在创建时返回一次，立刻展示出来
			if (result.clientSecret) setNewSecret({ clientId: result.client.clientId, secret: result.clientSecret });
			setCreateForm({ clientId: "", name: "", redirectUris: "", publicClient: false });
			loadClients();
		} catch (reason) {
			setCreateError(reason instanceof Error ? reason.message : "新增客户端失败");
		} finally {
			setCreating(false);
		}
	};

	const saveRedirectUris = async () => {
		if (!editing) return;
		setClientBusy(editing.id);
		setClientsError("");
		try {
			const redirectUris = editing.redirectUris
				.split(/\n/gu)
				.map((item) => item.trim())
				.filter(Boolean);
			await api.updateClient(editing.id, { redirectUris });
			setClients((current) => current.map((item) => (item.id === editing.id ? { ...item, redirectUris } : item)));
			setEditing(null);
		} catch (reason) {
			setClientsError(reason instanceof Error ? reason.message : "回调地址更新失败");
		} finally {
			setClientBusy("");
		}
	};

	const resetSecret = async (client: OidcClient) => {
		setClientBusy(client.id);
		setClientsError("");
		setNewSecret(null);
		try {
			const result = await api.resetClientSecret(client.id);
			setNewSecret({ clientId: client.clientId, secret: result.clientSecret });
		} catch (reason) {
			setClientsError(reason instanceof Error ? reason.message : "重置客户端密钥失败");
		} finally {
			setClientBusy("");
		}
	};

	return (
		<section className="card content-card auth-card">
			<div className="page-heading">
				<div>
					<span className="auth-eyebrow">
						<ShieldCheck size={13} />
						管理后台
					</span>
					<h2>
						<ShieldCheck size={20} />
						统一账号管理
					</h2>
				</div>
				<span>仅管理员可见</span>
			</div>

			<div className="account-tabs" style={{ gridTemplateColumns: "repeat(2, minmax(0, 1fr))" }} role="tablist">
				<button type="button" role="tab" aria-selected={tab === "users"} className={tab === "users" ? "selected" : ""} onClick={() => setTab("users")}>
					<Users size={16} />
					用户管理
				</button>
				<button type="button" role="tab" aria-selected={tab === "clients"} className={tab === "clients" ? "selected" : ""} onClick={() => setTab("clients")}>
					<AppWindow size={16} />
					OIDC 客户端
				</button>
			</div>

			{tab === "users" ? (
				<div className="account-panel">
					<div className="auth-form-row">
						<h3 className="account-panel-title">
							<Users size={18} />
							用户列表
						</h3>
						<button type="button" className="auth-secondary" onClick={loadUsers} disabled={usersLoading}>
							{usersLoading ? "刷新中…" : "刷新"}
						</button>
					</div>

					{usersError ? (
						<div className="auth-alert is-error" role="alert">
							<AlertTriangle size={16} />
							<span>{usersError}</span>
						</div>
					) : null}

					{usersLoading && users.length === 0 ? (
						<div className="auth-loading">
							<Users size={20} className="spin" />
							正在加载用户…
						</div>
					) : users.length === 0 ? (
						<div className="auth-empty">
							<Users size={26} />
							<span>暂时没有用户</span>
						</div>
					) : (
						<div className="admin-table-wrap">
							<table className="admin-table">
								<thead>
									<tr>
										<th>账号</th>
										<th>昵称</th>
										<th>邮箱</th>
										<th>角色</th>
										<th>状态</th>
										<th>注册时间</th>
										<th>最近登录</th>
										<th>操作</th>
									</tr>
								</thead>
								<tbody>
									{users.map((item) => (
										<tr key={item.id}>
											<td>
												<strong>{item.account}</strong>
											</td>
											<td>{item.nickname}</td>
											<td>
												{item.email || "—"}
												{item.emailVerified ? <span className="badge-verified" style={{ marginLeft: ".35rem" }}>已验证</span> : null}
											</td>
											<td>{item.role === "admin" ? "管理员" : "普通用户"}</td>
											<td>
												{item.enabled ? (
													<span className="badge-current">
														<CheckCircle2 size={11} />
														已启用
													</span>
												) : (
													<span className="badge-warn">已禁用</span>
												)}
											</td>
											<td>{formatDateTime(item.createdAt)}</td>
											<td>{relativeTime(item.lastLoginAt)}</td>
											<td>
												<button type="button" className={item.enabled ? "auth-danger-button" : "auth-secondary"} onClick={() => void toggleUser(item)} disabled={userBusy !== "" || item.id === user.id}>
													{userBusy === item.id ? "处理中…" : item.enabled ? "禁用" : "启用"}
												</button>
											</td>
										</tr>
									))}
								</tbody>
							</table>
						</div>
					)}
				</div>
			) : null}

			{tab === "clients" ? (
				<div className="account-panel">
					<div className="auth-form-row">
						<h3 className="account-panel-title">
							<AppWindow size={18} />
							OIDC 客户端
						</h3>
						<button type="button" className="auth-secondary" onClick={loadClients} disabled={clientsLoading}>
							{clientsLoading ? "刷新中…" : "刷新"}
						</button>
					</div>

					{clientsError ? (
						<div className="auth-alert is-error" role="alert">
							<AlertTriangle size={16} />
							<span>{clientsError}</span>
						</div>
					) : null}

					{newSecret ? (
						<div className="admin-secret-box">
							<div className="auth-form-row">
								<strong>客户端 {newSecret.clientId} 的新密钥</strong>
								<button
									type="button"
									className="auth-secondary"
									onClick={() => {
										void navigator.clipboard?.writeText(newSecret.secret).catch(() => undefined);
									}}
								>
									<Copy size={14} />
									复制
								</button>
							</div>
							<code>{newSecret.secret}</code>
							<small>该密钥只展示一次，关闭后无法再次查看，请立即保存。</small>
						</div>
					) : null}

					{clientsLoading && clients.length === 0 ? (
						<div className="auth-loading">
							<AppWindow size={20} className="spin" />
							正在加载客户端…
						</div>
					) : clients.length === 0 ? (
						<div className="auth-empty">
							<AppWindow size={26} />
							<span>还没有注册任何 OIDC 客户端</span>
						</div>
					) : (
						<div className="admin-table-wrap">
							<table className="admin-table">
								<thead>
									<tr>
										<th>客户端标识</th>
										<th>名称</th>
										<th>类型</th>
										<th>回调地址</th>
										<th>操作</th>
									</tr>
								</thead>
								<tbody>
									{clients.map((client) => (
										<tr key={client.id}>
											<td>
												<strong>{client.clientId}</strong>
											</td>
											<td>{client.name}</td>
											<td>{client.publicClient ? "公共客户端" : "机密客户端"}</td>
											<td>
												{editing?.id === client.id ? (
													<textarea
														value={editing.redirectUris}
														onChange={(event) => setEditing({ id: client.id, redirectUris: event.target.value })}
														rows={3}
														style={{ minWidth: "16rem", padding: ".4rem .5rem", borderRadius: ".45rem", border: "1px solid var(--line)", background: "var(--btn-bg)", color: "var(--deep-text)", font: "inherit" }}
													/>
												) : client.redirectUris.length ? (
													<div style={{ display: "grid", gap: ".15rem" }}>
														{client.redirectUris.map((uri) => (
															<code key={uri} style={{ fontSize: ".72rem" }}>{uri}</code>
														))}
													</div>
												) : (
													<span style={{ color: "var(--faint-text)" }}>未配置</span>
												)}
											</td>
											<td>
												<div style={{ display: "flex", gap: ".35rem", flexWrap: "wrap" }}>
													{editing?.id === client.id ? (
														<>
															<button type="button" className="auth-secondary" onClick={() => void saveRedirectUris()} disabled={clientBusy !== ""}>
																保存
															</button>
															<button type="button" className="auth-secondary" onClick={() => setEditing(null)} disabled={clientBusy !== ""}>
																取消
															</button>
														</>
													) : (
														<button type="button" className="auth-secondary" onClick={() => setEditing({ id: client.id, redirectUris: client.redirectUris.join("\n") })}>
															编辑回调
														</button>
													)}
													<button type="button" className="auth-danger-button" onClick={() => void resetSecret(client)} disabled={clientBusy !== "" || client.publicClient}>
														<RefreshCw size={14} />
														{clientBusy === client.id ? "重置中…" : "重置密钥"}
													</button>
												</div>
											</td>
										</tr>
									))}
								</tbody>
							</table>
						</div>
					)}

					<form className="auth-form admin-client-form" onSubmit={(event) => void createClient(event)} noValidate>
						<h3 className="account-panel-title">
							<Plus size={18} />
							新增客户端
						</h3>
						{createError ? (
							<div className="auth-alert is-error" role="alert">
								<AlertTriangle size={16} />
								<span>{createError}</span>
							</div>
						) : null}
						<label>
							<span>
								<span>客户端标识</span>
								<small>例如 jayson-blog</small>
							</span>
							<input value={createForm.clientId} onChange={(event) => setCreateForm({ ...createForm, clientId: event.target.value })} placeholder="client-id" disabled={creating} required />
						</label>
						<label>
							<span>
								<span>名称</span>
								<small>展示在授权页</small>
							</span>
							<input value={createForm.name} onChange={(event) => setCreateForm({ ...createForm, name: event.target.value })} placeholder="Jayson Blog" disabled={creating} required />
						</label>
						<label>
							<span>
								<span>回调地址</span>
								<small>每行一个</small>
							</span>
							<textarea
								value={createForm.redirectUris}
								onChange={(event) => setCreateForm({ ...createForm, redirectUris: event.target.value })}
								rows={3}
								placeholder={"https://blog.fjayson.com/api/auth/oidc/callback"}
								disabled={creating}
								style={{ width: "100%", padding: ".55rem .7rem", borderRadius: ".55rem", border: "1px solid var(--line)", background: "var(--btn-bg)", color: "var(--deep-text)", font: "inherit", fontSize: ".82rem" }}
							/>
						</label>
						<label className="auth-check">
							<input type="checkbox" checked={createForm.publicClient} onChange={(event) => setCreateForm({ ...createForm, publicClient: event.target.checked })} disabled={creating} />
							公共客户端（不使用客户端密钥，强制 PKCE）
						</label>
						<button type="submit" className="auth-submit" disabled={creating}>
							<Plus size={16} />
							{creating ? "正在创建…" : "创建客户端"}
						</button>
					</form>
				</div>
			) : null}
		</section>
	);
}
