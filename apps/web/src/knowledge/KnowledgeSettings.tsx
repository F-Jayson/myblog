import { useEffect, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import {
	AlertTriangle,
	ArrowLeft,
	BookOpen,
	Bot,
	Check,
	FileText,
	HardDrive,
	RefreshCw,
	RotateCcw,
	Save,
	Settings,
	ShieldAlert,
	Trash2,
	UserPlus,
	Users,
	UserX,
} from "lucide-react";
import { kbApi } from "./api";
import "./knowledge.css";
import type {
	KbMemberItem,
	KbMemberRole,
	KbQuotaUsage,
	KbVisibility,
	LibrarySummary,
	TrashedDocumentItem,
} from "./types";

// 配额进度条的告警配色：三档阈值集中在一处，避免 JSX 里叠三元
function quotaBarColor(percent: number): string {
	if (percent > 90) return "#ef4444";
	if (percent > 70) return "#f59e0b";
	return "var(--primary)";
}

export default function KnowledgeSettings() {
	const { libraryId: paramId } = useParams<{ libraryId: string }>();
	const navigate = useNavigate();
	const libraryId = Number(paramId);

	const [library, setLibrary] = useState<LibrarySummary | null>(null);
	const [quota, setQuota] = useState<KbQuotaUsage | null>(null);
	const [trashedItems, setTrashedItems] = useState<TrashedDocumentItem[]>([]);
	const [members, setMembers] = useState<KbMemberItem[]>([]);
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState<string | null>(null);
	// 配额/回收站/协作者等附加信息的局部失败：不影响主视图，但要能被看到
	const [partialError, setPartialError] = useState<string | null>(null);

	// 表单状态
	const [title, setTitle] = useState("");
	const [description, setDescription] = useState("");
	const [visibility, setVisibility] = useState<KbVisibility>("private");
	const [saving, setSaving] = useState(false);
	const [saveSuccess, setSaveSuccess] = useState(false);

	// 协作者添加状态
	const [newUserId, setNewUserId] = useState<string>("");
	const [newRole, setNewRole] = useState<KbMemberRole>("editor");
	const [addingMember, setAddingMember] = useState(false);

	// 危险操作：删除知识库状态
	const [deleteModalOpen, setDeleteModalOpen] = useState(false);
	const [deleteConfirmTitle, setDeleteConfirmTitle] = useState("");
	const [deleting, setDeleting] = useState(false);

	// 单个文档恢复状态
	const [restoringId, setRestoringId] = useState<number | null>(null);

	// [452] 每次加载分配递增序号：快速切换 libraryId 时旧请求的响应必须丢弃
	const requestIdRef = useRef(0);
	// “保存成功”提示的定时器句柄：组件卸载或重复保存时需要清理
	const saveSuccessTimerRef = useRef<number | null>(null);

	useEffect(() => {
		return () => {
			if (saveSuccessTimerRef.current !== null) window.clearTimeout(saveSuccessTimerRef.current);
		};
	}, []);
	const loadData = async () => {
		const requestId = ++requestIdRef.current;
		// [449] 非法路由参数必须结束加载态：否则页面永远停在“正在加载知识库设置...”
		if (!libraryId || Number.isNaN(libraryId)) {
			setLoading(false);
			setError("知识库 ID 无效，请从知识库列表重新进入设置页");
			return;
		}
		setLoading(true);
		setError(null);
		try {
			const [lib, quotaResult, trashResult, membersResult] = await Promise.all([
				kbApi.getLibrary(libraryId),
				kbApi.getQuota().then(
					(value) => ({ ok: true as const, value }),
					(reason: unknown) => ({ ok: false as const, reason }),
				),
				kbApi.listTrash(libraryId).then(
					(value) => ({ ok: true as const, value }),
					(reason: unknown) => ({ ok: false as const, reason }),
				),
				kbApi.listMembers(libraryId).then(
					(value) => ({ ok: true as const, value }),
					(reason: unknown) => ({ ok: false as const, reason }),
				),
			]);
			// [452] 异步返回时用户可能已切到其它库：过期响应直接丢弃，避免数据串库
			if (requestId !== requestIdRef.current) return;
			setLibrary(lib);
			setTitle(lib.title);
			setDescription(lib.description || "");
			setVisibility(lib.visibility);
			setQuota(quotaResult.ok ? quotaResult.value : null);
			setTrashedItems(trashResult.ok ? trashResult.value : []);
			setMembers(membersResult.ok ? membersResult.value : []);
			// 附加信息失败不该让整页报错，但也不能静默：否则会渲染成“没有回收站内容 / 没有协作者”
			const failures: string[] = [];
			if (!quotaResult.ok) failures.push("存储配额");
			if (!trashResult.ok) failures.push("回收站");
			if (!membersResult.ok) failures.push("协作者列表");
			setPartialError(failures.length > 0 ? `${failures.join("、")}加载失败，请刷新页面重试。` : null);
			await loadConnections();
		} catch (err) {
			if (requestId !== requestIdRef.current) return;
			setError(err instanceof Error ? err.message : "加载知识库信息失败");
		} finally {
			// 卸载后再 setLoading 是无害的（React 18+ 不再警告），保留以结束加载态
			if (requestId === requestIdRef.current) setLoading(false);
		}
	};

	// AI 客户端连接管理
	const [connections, setConnections] = useState<Array<{
		id: number;
		clientName: string;
		scopes: string[];
		allowedLibraryIds: number[];
		expiresAt: string;
		lastUsedAt: string | null;
		createdAt: string;
	}>>([]);
	const [revokingConnId, setRevokingConnId] = useState<number | null>(null);

	const loadConnections = async () => {
		const requestId = requestIdRef.current;
		try {
			const list = await kbApi.listAgentConnections();
			if (requestId !== requestIdRef.current) return;
			// [453] 只展示与当前库相关的授权连接：其它库乃至全库范围的授权不应在本页出现
			setConnections(list.filter((conn) => conn.allowedLibraryIds.includes(libraryId)));
		} catch (err) {
			console.error("加载 AI 授权连接失败", err);
		}
	};

	const handleRevokeConnection = async (id: number) => {
		if (!window.confirm("确定要撤销该 AI 客户端的知识库访问权限吗？")) return;
		setRevokingConnId(id);
		try {
			await kbApi.revokeAgentConnection(id);
			await loadConnections();
		} catch (err) {
			alert(err instanceof Error ? err.message : "撤销失败");
		} finally {
			setRevokingConnId(null);
		}
	};

	useEffect(() => {
		void loadData();
		return () => {
			// 使本次请求及后续旧请求失效
			requestIdRef.current += 1;
		};
	}, [libraryId]);

	// 保存基本信息
	const handleSaveInfo = async (e: React.FormEvent) => {
		e.preventDefault();
		if (!title.trim()) return;
		setSaving(true);
		setSaveSuccess(false);
		try {
			await kbApi.updateLibrary(libraryId, {
				title: title.trim(),
				description: description.trim(),
				visibility,
			});
			// [451] 保存成功后同步本地 library：删除确认弹窗与校验都依赖 library.title
			setLibrary((current) => (current ? { ...current, title: title.trim(), description: description.trim(), visibility } : current));
			setSaveSuccess(true);
			// 连点保存时旧的定时器必须清掉，否则它会提前把新提示关掉
			if (saveSuccessTimerRef.current !== null) window.clearTimeout(saveSuccessTimerRef.current);
			saveSuccessTimerRef.current = window.setTimeout(() => {
				saveSuccessTimerRef.current = null;
				setSaveSuccess(false);
			}, 3000);
		} catch (err) {
			alert(err instanceof Error ? err.message : "保存设置失败");
		} finally {
			setSaving(false);
		}
	};

	// 添加或修改成员
	const handleAddMember = async (e: React.FormEvent) => {
		e.preventDefault();
		const uid = Number(newUserId.trim());
		if (!uid || Number.isNaN(uid)) {
			alert("请输入有效的用户数字 ID");
			return;
		}
		setAddingMember(true);
		const requestId = requestIdRef.current;
		try {
			await kbApi.upsertMember(libraryId, uid, newRole);
			setNewUserId("");
			const updatedMembers = await kbApi.listMembers(libraryId);
			// 请求期间用户可能已切到别的库：旧库的成员列表不能写进当前视图
			if (requestId !== requestIdRef.current) return;
			setMembers(updatedMembers);
		} catch (err) {
			if (requestId !== requestIdRef.current) return;
			alert(err instanceof Error ? err.message : "添加协作者失败");
		} finally {
			setAddingMember(false);
		}
	};

	// 移除协作者
	const handleRemoveMember = async (memberUserId: number) => {
		if (!confirm("确定要移除该协作者吗？")) return;
		const requestId = requestIdRef.current;
		try {
			await kbApi.removeMember(libraryId, memberUserId);
			if (requestId !== requestIdRef.current) return;
			setMembers((prev) => prev.filter((m) => m.userId !== memberUserId));
		} catch (err) {
			if (requestId !== requestIdRef.current) return;
			alert(err instanceof Error ? err.message : "移除失败");
		}
	};

	// 恢复回收站文档
	const handleRestoreDoc = async (docId: number) => {
		setRestoringId(docId);
		const requestId = requestIdRef.current;
		try {
			await kbApi.restoreDocument(docId);
			if (requestId !== requestIdRef.current) return;
			setTrashedItems((prev) => prev.filter((item) => item.id !== docId));
		} catch (err) {
			if (requestId !== requestIdRef.current) return;
			alert(err instanceof Error ? err.message : "恢复文档失败");
		} finally {
			setRestoringId(null);
		}
	};

	// 软删除知识库
	const handleDeleteLibrary = async () => {
		if (deleteConfirmTitle.trim() !== library?.title) {
			alert("输入的知识库名称不一致，已取消删除");
			return;
		}
		setDeleting(true);
		try {
			await kbApi.deleteLibrary(libraryId);
			navigate("/knowledge");
		} catch (err) {
			alert(err instanceof Error ? err.message : "删除知识库失败");
			setDeleting(false);
		}
	};

	const formatSize = (bytes: number) => {
		if (bytes < 1024) return `${bytes} B`;
		if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
		return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
	};

	const quotaPercent = quota && quota.maxBytes > 0
		? Math.min(100, Math.round((quota.usedBytes / quota.maxBytes) * 100))
		: 0;

	if (loading) {
		return (
			<div className="kb-container" style={{ textAlign: "center", padding: "5rem 0" }}>
				<RefreshCw className="w-8 h-8 animate-spin" style={{ margin: "0 auto 1rem auto", opacity: 0.6 }} />
				<p style={{ color: "var(--muted-text)" }}>正在加载知识库设置...</p>
			</div>
		);
	}

	if (error || !library) {
		return (
			<div className="kb-container">
				<div className="kb-card" style={{ textAlign: "center", padding: "3rem" }}>
					<AlertTriangle className="w-12 h-12 text-warning" style={{ margin: "0 auto 1rem auto" }} />
					<h2>加载失败</h2>
					<p style={{ color: "var(--muted-text)", margin: "1rem 0" }}>{error || "知识库不存在或已被删除"}</p>
					<Link to="/knowledge" className="kb-btn kb-btn-primary">返回知识库列表</Link>
				</div>
			</div>
		);
	}

	return (
		<div className="kb-container">
			{/* 顶部面包屑与标题 */}
			<div className="kb-page-header">
				<div>
					<Link
						to={`/knowledge/${library.id}`}
						className="kb-btn kb-btn-ghost kb-btn-sm"
						style={{ marginBottom: "0.5rem", display: "inline-flex" }}
					>
						<ArrowLeft className="w-4 h-4" />
						返回工作台
					</Link>
					<h1 className="kb-page-title">
						<Settings className="w-7 h-7 text-primary" />
						知识库设置 - {library.title}
					</h1>
					<p className="kb-page-subtitle">管理知识库基本信息、成员协作者、存储配额与回收站</p>
				</div>
			</div>

			<div style={{ display: "flex", flexDirection: "column", gap: "2rem" }}>
				{/* 附加信息（配额/回收站/协作者）局部失败提示 */}
				{partialError && (
					<div className="kb-card" style={{ borderColor: "#f59e0b", display: "flex", alignItems: "center", justifyContent: "space-between", gap: "1rem", flexWrap: "wrap" }}>
						<span style={{ color: "#f59e0b", fontSize: "0.85rem" }} role="status">{partialError}</span>
						<button type="button" className="kb-btn kb-btn-ghost kb-btn-xs" onClick={() => void loadData()}>
							<RefreshCw className="w-3.5 h-3.5" />
							重新加载
						</button>
					</div>
				)}
				{/* 1. 基本信息设置卡片 */}
				<div className="kb-card">
					<h2 style={{ fontSize: "1.15rem", fontWeight: 700, margin: "0 0 1.25rem 0", display: "flex", alignItems: "center", gap: "0.5rem" }}>
						<BookOpen className="w-5 h-5 text-primary" />
						基本信息
					</h2>

					<form onSubmit={handleSaveInfo}>
						<div className="kb-form-group">
							<label className="kb-label">知识库名称 *</label>
							<input
								type="text"
								className="kb-input"
								value={title}
								onChange={(e) => setTitle(e.target.value)}
								maxLength={120}
								required
							/>
						</div>

						<div className="kb-form-group">
							<label className="kb-label">描述</label>
							<textarea
								className="kb-textarea"
								style={{ minHeight: "5rem" }}
								value={description}
								onChange={(e) => setDescription(e.target.value)}
								maxLength={500}
								placeholder="简要介绍这个知识库的用途与主题..."
							/>
						</div>

						<div className="kb-form-group">
							<label className="kb-label">可见性</label>
							<div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(12rem, 1fr))", gap: "0.75rem", marginTop: "0.25rem" }}>
								<label
									className={`kb-card ${visibility === "private" ? "kb-card-hover" : ""}`}
									style={{
										padding: "0.85rem",
										cursor: "pointer",
										border: visibility === "private" ? "2px solid var(--primary)" : "1px solid var(--line)",
									}}
								>
									<input
										type="radio"
										name="visibility"
										value="private"
										checked={visibility === "private"}
										onChange={() => setVisibility("private")}
										style={{ marginRight: "0.5rem" }}
									/>
									<strong style={{ fontSize: "0.9rem" }}>私有知识库</strong>
									<p style={{ fontSize: "0.75rem", color: "var(--muted-text)", margin: "0.25rem 0 0 0" }}>仅所有者与被邀请成员可读写</p>
								</label>

								<label
									className={`kb-card ${visibility === "unlisted" ? "kb-card-hover" : ""}`}
									style={{
										padding: "0.85rem",
										cursor: "pointer",
										border: visibility === "unlisted" ? "2px solid var(--primary)" : "1px solid var(--line)",
									}}
								>
									<input
										type="radio"
										name="visibility"
										value="unlisted"
										checked={visibility === "unlisted"}
										onChange={() => setVisibility("unlisted")}
										style={{ marginRight: "0.5rem" }}
									/>
									<strong style={{ fontSize: "0.9rem" }}>仅链接分享</strong>
									<p style={{ fontSize: "0.75rem", color: "var(--muted-text)", margin: "0.25rem 0 0 0" }}>获得快照链接的用户可免登录阅读</p>
								</label>

								<label
									className={`kb-card ${visibility === "public" ? "kb-card-hover" : ""}`}
									style={{
										padding: "0.85rem",
										cursor: "pointer",
										border: visibility === "public" ? "2px solid var(--primary)" : "1px solid var(--line)",
									}}
								>
									<input
										type="radio"
										name="visibility"
										value="public"
										checked={visibility === "public"}
										onChange={() => setVisibility("public")}
										style={{ marginRight: "0.5rem" }}
									/>
									<strong style={{ fontSize: "0.9rem" }}>公开知识库</strong>
									<p style={{ fontSize: "0.75rem", color: "var(--muted-text)", margin: "0.25rem 0 0 0" }}>已发布快照允许在博客前台展示</p>
								</label>
							</div>
						</div>

						<div style={{ display: "flex", alignItems: "center", gap: "1rem", marginTop: "1.5rem" }}>
							<button type="submit" className="kb-btn kb-btn-primary" disabled={saving || !title.trim()}>
								<Save className="w-4 h-4" />
								{saving ? "正在保存..." : "保存修改"}
							</button>
							{saveSuccess && (
								<span style={{ color: "var(--primary)", fontSize: "0.85rem", display: "inline-flex", alignItems: "center", gap: "0.3rem" }}>
									<Check className="w-4 h-4" />
									设置已更新
								</span>
							)}
						</div>
					</form>
				</div>

				{/* 2. 协作者成员管理卡片 (P3 新增) */}
				<div className="kb-card">
					<h2 style={{ fontSize: "1.15rem", fontWeight: 700, margin: "0 0 0.5rem 0", display: "flex", alignItems: "center", gap: "0.5rem" }}>
						<Users className="w-5 h-5 text-primary" />
						协作者管理 ({members.length})
					</h2>
					<p style={{ fontSize: "0.85rem", color: "var(--muted-text)", margin: "0 0 1.25rem 0" }}>
						为其他注册用户授予知识库访问与协作角色（管理员 Manager、编辑员 Editor、评论员 Commenter、只读者 Viewer）。
					</p>

					{/* 添加新协作者表单 */}
					<form onSubmit={handleAddMember} style={{ display: "flex", flexWrap: "wrap", gap: "0.75rem", alignItems: "center", marginBottom: "1.5rem", padding: "1rem", borderRadius: "0.75rem", background: "color-mix(in srgb, var(--card-bg-solid) 80%, transparent)", border: "1px solid var(--line)" }}>
						<input
							type="number"
							className="kb-input"
							style={{ maxWidth: "14rem" }}
							placeholder="输入用户数字 ID"
							value={newUserId}
							onChange={(e) => setNewUserId(e.target.value)}
							required
						/>

						<select
							className="kb-select"
							style={{ maxWidth: "10rem" }}
							value={newRole}
							onChange={(e) => setNewRole(e.target.value as KbMemberRole)}
						>
							<option value="editor">编辑员 (Editor)</option>
							<option value="commenter">评论员 (Commenter)</option>
							<option value="viewer">只读者 (Viewer)</option>
							<option value="manager">管理员 (Manager)</option>
						</select>

						<button
							type="submit"
							className="kb-btn kb-btn-primary kb-btn-sm"
							disabled={addingMember || !newUserId.trim()}
						>
							<UserPlus className="w-4 h-4" />
							{addingMember ? "添加中..." : "添加协作者"}
						</button>
					</form>

					{/* 协作者列表 */}
					{members.length === 0 ? (
						<div style={{ textAlign: "center", padding: "1.5rem 0", color: "var(--muted-text)", fontSize: "0.85rem" }}>
							当前知识库尚无其他协作者，仅所有者可访问
						</div>
					) : (
						<div style={{ display: "flex", flexDirection: "column", gap: "0.6rem" }}>
							{members.map((m) => (
								<div
									key={m.userId}
									style={{
										display: "flex",
										alignItems: "center",
										justifyContent: "space-between",
										padding: "0.75rem 1rem",
										borderRadius: "0.65rem",
										border: "1px solid var(--line)",
										background: "color-mix(in srgb, var(--card-bg-solid) 80%, transparent)",
									}}
								>
									<div style={{ display: "flex", alignItems: "center", gap: "0.75rem" }}>
										<div style={{ width: "2rem", height: "2rem", borderRadius: "9999px", background: "var(--btn-bg)", display: "flex", alignItems: "center", justifyContent: "center", fontSize: "0.85rem", fontWeight: 700 }}>
											{m.nickname.slice(0, 1).toUpperCase()}
										</div>
										<div>
											<strong style={{ fontSize: "0.9rem", display: "block" }}>{m.nickname}</strong>
											<span style={{ fontSize: "0.75rem", color: "var(--muted-text)" }}>@{m.username} (ID: {m.userId})</span>
										</div>
									</div>

									<div style={{ display: "flex", alignItems: "center", gap: "0.75rem" }}>
										<span className="kb-status-badge">
											{m.role === "manager" && "管理员"}
											{m.role === "editor" && "编辑员"}
											{m.role === "commenter" && "评论员"}
											{m.role === "viewer" && "只读者"}
										</span>

										<button
											type="button"
											className="kb-btn kb-btn-ghost kb-btn-sm"
											style={{ color: "#ef4444" }}
											onClick={() => handleRemoveMember(m.userId)}
											title="移除协作者"
										>
											<UserX className="w-4 h-4" />
										</button>
									</div>
								</div>
							))}
						</div>
					)}
				</div>

				{/* 3. 存储配额与空间占用卡片 */}
				<div className="kb-card">
					<h2 style={{ fontSize: "1.15rem", fontWeight: 700, margin: "0 0 1.25rem 0", display: "flex", alignItems: "center", gap: "0.5rem" }}>
						<HardDrive className="w-5 h-5 text-primary" />
						存储配额与占用{quota ? ` (${formatSize(quota.maxBytes)} 专属独立空间)` : ""}
					</h2>

					{quota ? (
						<div>
							<div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "0.4rem" }}>
								<span style={{ fontSize: "0.85rem", fontWeight: 600 }}>当前已用空间</span>
								<span style={{ fontSize: "0.85rem", fontFamily: "monospace", color: "var(--muted-text)" }}>
									{formatSize(quota.usedBytes)} / {formatSize(quota.maxBytes)} ({quotaPercent}%)
								</span>
							</div>

							<div className="kb-progress-bar-wrap">
								<div
									className="kb-progress-bar-inner"
									style={{
										width: `${quotaPercent}%`,
										backgroundColor: quotaBarColor(quotaPercent),
									}}
								/>
							</div>

							<div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(10rem, 1fr))", gap: "1rem", marginTop: "1rem" }}>
								<div className="kb-card" style={{ padding: "0.75rem 1rem", background: "color-mix(in srgb, var(--card-bg-solid) 80%, transparent)" }}>
									<span style={{ fontSize: "0.75rem", color: "var(--faint-text)" }}>正文与修订历史</span>
									<span style={{ display: "block", fontSize: "0.95rem", fontWeight: 700, fontFamily: "monospace" }}>
										{formatSize(quota.breakdown.revisions)}
									</span>
								</div>
								<div className="kb-card" style={{ padding: "0.75rem 1rem", background: "color-mix(in srgb, var(--card-bg-solid) 80%, transparent)" }}>
									<span style={{ fontSize: "0.75rem", color: "var(--faint-text)" }}>文档私有附件</span>
									<span style={{ display: "block", fontSize: "0.95rem", fontWeight: 700, fontFamily: "monospace" }}>
										{formatSize(quota.breakdown.attachments)}
									</span>
								</div>
								<div className="kb-card" style={{ padding: "0.75rem 1rem", background: "color-mix(in srgb, var(--card-bg-solid) 80%, transparent)" }}>
									<span style={{ fontSize: "0.75rem", color: "var(--faint-text)" }}>批注与评论</span>
									<span style={{ display: "block", fontSize: "0.95rem", fontWeight: 700, fontFamily: "monospace" }}>
										{formatSize(quota.breakdown.comments)}
									</span>
								</div>
							</div>
						</div>
					) : (
						<p style={{ color: "var(--muted-text)", fontSize: "0.85rem" }}>正在获取配额统计...</p>
					)}
				</div>

				{/* 4. 回收站列表 */}
				<div className="kb-card">
					<div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "1rem" }}>
						<h2 style={{ fontSize: "1.15rem", fontWeight: 700, margin: 0, display: "flex", alignItems: "center", gap: "0.5rem" }}>
							<Trash2 className="w-5 h-5 text-warning" />
							回收站 ({trashedItems.length})
						</h2>
						<span style={{ fontSize: "0.75rem", color: "var(--muted-text)" }}>软删除文档保留 30 天</span>
					</div>

					{trashedItems.length === 0 ? (
						<div style={{ textAlign: "center", padding: "2rem 0", color: "var(--muted-text)", fontSize: "0.875rem" }}>
							回收站空空如也，未发现已删除的文档
						</div>
					) : (
						<div style={{ display: "flex", flexDirection: "column", gap: "0.6rem" }}>
							{trashedItems.map((item) => (
								<div
									key={item.id}
									style={{
										display: "flex",
										alignItems: "center",
										justifyContent: "space-between",
										padding: "0.65rem 1rem",
										borderRadius: "0.65rem",
										border: "1px solid var(--line)",
										background: "color-mix(in srgb, var(--card-bg-solid) 80%, transparent)",
									}}
								>
									<div style={{ display: "flex", alignItems: "center", gap: "0.6rem", minWidth: 0 }}>
										<FileText className="w-4 h-4 text-warning" style={{ flexShrink: 0 }} />
										<span style={{ fontWeight: 600, fontSize: "0.875rem", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
											{item.title || "未命名文档"}
										</span>
										<span style={{ fontSize: "0.75rem", color: "var(--faint-text)", flexShrink: 0 }}>
											删除于 {item.deletedAt.slice(0, 16)}
										</span>
									</div>

									<button
										type="button"
										className="kb-btn kb-btn-ghost kb-btn-sm"
										style={{ color: "var(--primary)" }}
										onClick={() => handleRestoreDoc(item.id)}
										disabled={restoringId === item.id}
									>
										<RotateCcw className="w-3.5 h-3.5" />
										{restoringId === item.id ? "恢复中..." : "一键恢复"}
									</button>
								</div>
							))}
						</div>
					)}
				</div>

				{/* 5. AI 客户端连接 (MCP Connections) */}
				<div className="kb-card">
					<div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "1.25rem" }}>
						<h2 style={{ fontSize: "1.15rem", fontWeight: 700, margin: 0, display: "flex", alignItems: "center", gap: "0.5rem" }}>
							<Bot className="w-5 h-5 text-primary" />
							AI 客户端连接 (MCP 授权)
						</h2>
						<div style={{ display: "flex", alignItems: "center", gap: "0.5rem", flexWrap: "wrap" }}>
							<Link to="/knowledge/mcp-help" className="kb-btn kb-btn-ghost kb-btn-xs" style={{ display: "inline-flex", alignItems: "center", gap: "0.3rem" }}>
								接入帮助
							</Link>
							<Link to="/knowledge/authorize" className="kb-btn kb-btn-primary kb-btn-xs" style={{ display: "inline-flex", alignItems: "center", gap: "0.3rem" }}>
								授权新客户端
							</Link>
						</div>
					</div>

					<p style={{ fontSize: "0.85rem", color: "var(--muted-text)", margin: "0 0 1rem 0" }}>
						您已授权给本地 AI 智能体（如 Claude Desktop、Cursor、Antigravity）的访问凭据。每个凭据拥有独立的 Scope 与库范围。
					</p>

					{connections.length === 0 ? (
						<div style={{ textAlign: "center", padding: "1.5rem 0", color: "var(--muted-text)", fontSize: "0.85rem" }}>
							当前暂无活跃的 AI 客户端连接。可在 AI 客户端运行 <code>kb_connect</code> 并在此网页完成配对。
						</div>
					) : (
						<div style={{ display: "flex", flexDirection: "column", gap: "0.75rem" }}>
							{connections.map((conn) => (
								<div
									key={conn.id}
									style={{
										display: "flex",
										alignItems: "center",
										justifyContent: "space-between",
										padding: "0.75rem 1rem",
										borderRadius: "0.5rem",
										border: "1px solid var(--line)",
										background: "color-mix(in srgb, var(--card-bg-solid) 80%, transparent)",
									}}
								>
									<div>
										<div style={{ display: "flex", alignItems: "center", gap: "0.5rem" }}>
											<strong style={{ fontSize: "0.9rem" }}>{conn.clientName}</strong>
											<span style={{ fontSize: "0.7rem", padding: "0.1rem 0.35rem", borderRadius: "0.25rem", background: "color-mix(in srgb, var(--primary) 15%, transparent)", color: "var(--primary)" }}>
												{conn.scopes.join(", ")}
											</span>
										</div>
										<div style={{ fontSize: "0.75rem", color: "var(--muted-text)", marginTop: "0.25rem" }}>
											到期时间: {conn.expiresAt.slice(0, 16)} · 最后活跃: {conn.lastUsedAt ? conn.lastUsedAt.slice(0, 16) : "尚未调用"}
										</div>
									</div>
									<button
										type="button"
										className="kb-btn kb-btn-ghost kb-btn-xs"
										style={{ color: "var(--error)" }}
										disabled={revokingConnId === conn.id}
										onClick={() => handleRevokeConnection(conn.id)}
									>
										{revokingConnId === conn.id ? "撤销中..." : "撤销授权"}
									</button>
								</div>
							))}
						</div>
					)}
				</div>

				{/* 6. 危险操作区 (软删除整个库) */}
				<div className="kb-card" style={{ borderColor: "color-mix(in srgb, #ef4444 30%, var(--line))", background: "color-mix(in srgb, #ef4444 4%, var(--card-bg))" }}>
					<h2 style={{ fontSize: "1.15rem", fontWeight: 700, margin: "0 0 0.5rem 0", color: "#ef4444", display: "flex", alignItems: "center", gap: "0.5rem" }}>
						<ShieldAlert className="w-5 h-5 text-error" />
						危险操作区
					</h2>
					<p style={{ fontSize: "0.85rem", color: "var(--muted-text)", margin: "0 0 1.25rem 0" }}>
						软删除该知识库会将库内所有文档与附件标记为删除，在 30 天保护期内不可直接访问。
					</p>

					<button
						type="button"
						className="kb-btn kb-btn-danger"
						onClick={() => {
							setDeleteConfirmTitle("");
							setDeleteModalOpen(true);
						}}
					>
						<Trash2 className="w-4 h-4" />
						删除此知识库
					</button>
				</div>
			</div>

			{/* 删除确认弹窗 */}
			{deleteModalOpen && (
				<div
					className="kb-modal-overlay"
					role="presentation"
					onClick={() => {
						if (!deleting) setDeleteModalOpen(false);
					}}
				>
					<div
						className="kb-modal-card"
						role="dialog"
						aria-modal="true"
						aria-labelledby="kb-delete-title"
						onClick={(event) => event.stopPropagation()}
					>
						<div className="kb-modal-header">
							<h3 className="kb-modal-title" id="kb-delete-title" style={{ color: "#ef4444" }}>
								<AlertTriangle className="w-6 h-6" />
								确认删除知识库？
							</h3>
						</div>
						<p style={{ fontSize: "0.875rem", color: "var(--muted-text)", lineHeight: 1.6 }}>
							此操作将软删除知识库 <strong>{library.title}</strong>。为防止误删，请输入当前知识库的完整名称以确认：
						</p>

						<input
							type="text"
							className="kb-input"
							style={{ margin: "1rem 0" }}
							placeholder={library.title}
							value={deleteConfirmTitle}
							onChange={(e) => setDeleteConfirmTitle(e.target.value)}
							autoFocus
						/>

						<div className="kb-modal-actions">
							<button
								type="button"
								className="kb-btn kb-btn-ghost"
								onClick={() => setDeleteModalOpen(false)}
								disabled={deleting}
							>
								取消
							</button>
							<button
								type="button"
								className="kb-btn kb-btn-danger"
								disabled={deleting || deleteConfirmTitle.trim() !== library.title}
								onClick={handleDeleteLibrary}
							>
								{deleting ? "正在删除..." : "确认移入回收站"}
							</button>
						</div>
					</div>
				</div>
			)}
		</div>
	);
}
