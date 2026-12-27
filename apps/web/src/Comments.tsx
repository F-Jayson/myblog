import { ChevronDown, ChevronUp, ImagePlus, LoaderCircle, MessageCircle, Send, Smile, UserRound, X } from "lucide-react";
import { Component, Suspense, lazy, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import MarkdownContent from "./MarkdownContent";
import { api } from "./api";
import { useAuth, UserAvatar } from "./auth";
import { resolveMediaUrl } from "./media";
import type { CommentRecord, EmojiSticker, PublicUser } from "./types";

// [P1-7] md-editor-v3 是 Vue 组件，静态引入会把整套 Vue3 运行时、CodeMirror 和编辑器样式
// 拖进首屏入口包；改成按需 chunk 后，只有在评论区接近视口时才拉取。
const MdEditorBridge = lazy(() => import("./admin/MdEditorBridge"));

type CommentEditorProps = {
	value: string;
	preview: boolean;
	onChange: (value: string) => void;
	onUploadImage?: (file: File) => Promise<string>;
	onUploadError: (error: unknown) => void;
};

/** chunk 拉取失败（离线 / CDN 抖动）时的降级编辑器：仍能写纯文本评论，评论区不会整体失效 */
function PlainCommentEditor({ value, onChange }: { value: string; onChange: (value: string) => void }) {
	return <textarea className="comment-editor-fallback" value={value} onChange={(event) => onChange(event.target.value)} rows={7} placeholder="写评论…（支持 Markdown 语法）" aria-label="评论内容" />;
}

/** lazy() 的 import 失败会抛错，Suspense 只接 Promise，错误边界负责降级 */
class CommentEditorBoundary extends Component<{ fallback: ReactNode; children: ReactNode }, { failed: boolean }> {
	state = { failed: false };
	static getDerivedStateFromError() { return { failed: true }; }
	render() { return this.state.failed ? this.props.fallback : this.props.children; }
}

/** 编辑器接近视口才置位：只读文章的游客不必下载编辑器代码；旧浏览器无 IntersectionObserver 时直接可用 */
function useNearViewport(rootMargin = "400px") {
	const [near, setNear] = useState(false);
	const ref = useRef<HTMLDivElement>(null);
	useEffect(() => {
		if (near) return undefined;
		const node = ref.current;
		if (!node || typeof IntersectionObserver === "undefined") {
			setNear(true);
			return undefined;
		}
		const observer = new IntersectionObserver((entries) => {
			if (!entries.some((entry) => entry.isIntersecting)) return;
			setNear(true);
			observer.disconnect();
		}, { rootMargin });
		observer.observe(node);
		return () => observer.disconnect();
	}, [near, rootMargin]);
	return { ref, near };
}

function CommentEditor({ value, preview, onChange, onUploadImage, onUploadError }: CommentEditorProps) {
	const { ref, near } = useNearViewport();
	const plain = <PlainCommentEditor value={value} onChange={onChange} />;
	return <div className="comment-editor-slot" ref={ref}>{near ? <CommentEditorBoundary fallback={plain}><Suspense fallback={<div className="comment-editor-loading" aria-busy="true"><LoaderCircle className="spin" size={15} /><span>编辑器加载中…</span></div>}><MdEditorBridge value={value} preview={preview} onChange={onChange} onUploadImage={onUploadImage} onUploadError={onUploadError} /></Suspense></CommentEditorBoundary> : plain}</div>;
}

const MAX_IMAGE_SIZE = 5 * 1024 * 1024; // [344] 单张图片上限
const MAX_IMAGE_COUNT = 3; // [344] 每条评论的图片数上限

type CommentsProps = { postId: number };

function commentAuthor(comment: CommentRecord): PublicUser {
	const author: PublicUser = comment.author ?? { id: comment.id };
	return { id: author.id ?? comment.id, username: author.username, nickname: author.nickname ?? comment.authorName, displayName: author.displayName ?? comment.authorName, avatar: author.avatar ?? comment.avatar, isAdmin: author.isAdmin ?? comment.isAdmin, badge: author.badge ?? comment.badge };
}

function flattenComments(items: CommentRecord[]): CommentRecord[] {
	return items.flatMap((item) => [item, ...flattenComments(item.children ?? item.replies ?? [])]);
}

export default function Comments({ postId }: CommentsProps) {
	const { user, settings, features, openAuth } = useAuth();
	const [comments, setComments] = useState<CommentRecord[]>([]);
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState("");
	const [refreshKey, setRefreshKey] = useState(0);
	const [replyTo, setReplyTo] = useState<CommentRecord | null>(null);
	const [body, setBody] = useState("");
	const [anonymousName, setAnonymousName] = useState("");
	const [anonymousAvatar, setAnonymousAvatar] = useState("");
	const [preview, setPreview] = useState(false);
	const [submitting, setSubmitting] = useState(false);
	const [uploadedImages, setUploadedImages] = useState<string[]>([]);
	const [stickers, setStickers] = useState<EmojiSticker[]>([]);
	const [stickersOpen, setStickersOpen] = useState(false);
	const editorUploads = useRef(0);
	const imageInput = useRef<HTMLInputElement>(null);
	const stickerInput = useRef<HTMLInputElement>(null);
	useEffect(() => {
		let active = true;
		// [341] 切换文章先清掉上一篇遗留的错误与旧数据，失败时也不要同时展示旧评论
		setError("");
		setComments([]);
		setLoading(true);
		api.comments(postId).then((result) => { if (active) { setComments(result); setError(""); setLoading(false); } }).catch(() => { if (active) { setError("评论加载失败"); setLoading(false); } });
		return () => { active = false; };
	}, [postId, refreshKey]);
	useEffect(() => {
		if (!user || !features.commentsEnabled || !features.userCenterEnabled) { setStickers([]); return; }
		let active = true;
		// [342] 表情列表加载失败只降级为空列表：不能变成 unhandled rejection
		void Promise.all([api.emojis(), api.userStickers()])
			.then(([shared, own]) => { if (active) setStickers([...shared, ...own]); })
			.catch(() => { if (active) setStickers([]); });
		return () => { active = false; };
	}, [features.commentsEnabled, features.userCenterEnabled, user?.id]);
	const totalCount = useMemo(() => flattenComments(comments).length, [comments]);
	const canComment = settings.commentsEnabled && features.commentsEnabled;
	const requiresLogin = !settings.allowAnonymous && !user;
	const uploadImage = async (file: File) => {
		if (!features.imageHostingEnabled) throw new Error("图片上传功能当前已关闭");
		if (!file.type.startsWith("image/")) throw new Error("评论图片必须是图片文件");
		if (file.size > MAX_IMAGE_SIZE) throw new Error("每张评论图片不能超过 5MB");
		if (editorUploads.current + uploadedImages.length >= MAX_IMAGE_COUNT) throw new Error("每条评论最多上传 3 张图片");
		editorUploads.current += 1;
		try {
			const url = await api.uploadCommentImage(file);
			setUploadedImages((items) => [...items, url].slice(0, MAX_IMAGE_COUNT));
			// [343] 返回空串而不是 URL：md-editor 会把 callback 的 URL 自动写成正文里的 ![](url)，
			// 与 images 字段的双写会让同一张图展示两次且删除不同步；正文里的图片统一由 images 渲染
			return "";
		} finally { editorUploads.current = Math.max(0, editorUploads.current - 1); }
	};
	const addImage = async (file: File | undefined) => {
		if (!file) return;
		try { await uploadImage(file); } catch (reason) { setError(reason instanceof Error ? reason.message : "图片上传失败"); }
	};
	const submit = async () => {
		const content = body.trim();
		if (!content) { setError("请输入评论内容"); return; }
		if (requiresLogin) { openAuth("login"); return; }
		if (!user && settings.allowAnonymous && !anonymousName.trim()) { setError("请输入昵称"); return; }
		setSubmitting(true); setError("");
		try {
			await api.createComment({ postId, body: content, parentId: replyTo?.id ?? null, authorName: user ? undefined : anonymousName.trim(), avatar: user ? undefined : anonymousAvatar || undefined, images: uploadedImages });
			setBody(""); setUploadedImages([]); setReplyTo(null); setPreview(false); setStickersOpen(false); setRefreshKey((value) => value + 1);
		} catch (reason) { setError(reason instanceof Error ? reason.message : "评论提交失败，请稍后重试"); }
		finally { setSubmitting(false); }
	};
	const insertSticker = (sticker: EmojiSticker) => { setBody((value) => `${value}${value && !value.endsWith(" ") ? " " : ""}![${sticker.name || "表情"}](${sticker.url}) `); setStickersOpen(false); };
	const uploadSticker = async (file: File | undefined) => {
		if (!file || !user || !features.imageHostingEnabled || !features.userCenterEnabled) return;
		if (!file.type.startsWith("image/")) { setError("表情必须是图片文件"); return; }
		if (file.size > MAX_IMAGE_SIZE) { setError("单个表情不能超过 5MB"); return; }
		try {
			setError("");
			const sticker = await api.uploadSticker(file, file.name.replace(/\.[^.]+$/u, "").slice(0, 120));
			setStickers((items) => [sticker, ...items]);
		} catch (reason) { setError(reason instanceof Error ? reason.message : "表情上传失败"); }
	};
	if (!canComment) return <section className="comments"><CommentHeading count={totalCount} /><div className="comments-disabled"><MessageCircle size={22} /><strong>评论功能暂未开启</strong><span>管理员暂时关闭了评论。</span></div></section>;
	return <section className="comments"><CommentHeading count={totalCount} />
		<div className="comments-compose">
			{replyTo ? <div className="comment-replying"><span>回复 {commentAuthor(replyTo).nickname || commentAuthor(replyTo).displayName || replyTo.authorName}</span><button type="button" title="取消回复" onClick={() => setReplyTo(null)}><X size={14} /></button></div> : null}
			{requiresLogin ? <div className="comments-login-prompt"><UserRound size={22} /><div><strong>登录后参与评论</strong><span>登录账号即可回复文章和使用表情包。</span></div><button type="button" onClick={() => openAuth("login")}>登录 / 注册</button></div> : <>
				{!user && settings.allowAnonymous ? <div className="anonymous-fields"><input value={anonymousName} onChange={(event) => setAnonymousName(event.target.value)} placeholder="昵称" aria-label="昵称" /><select value={anonymousAvatar} onChange={(event) => setAnonymousAvatar(event.target.value)} aria-label="选择头像"><option value="">随机预设头像</option>{settings.avatarPresets.map((avatar) => <option key={avatar} value={avatar}>预设头像</option>)}</select></div> : null}
				<div className="comment-editor-shell"><CommentEditor value={body} preview={preview} onChange={setBody} onUploadImage={features.imageHostingEnabled ? uploadImage : undefined} onUploadError={(reason) => setError(reason instanceof Error ? reason.message : "图片上传失败")} /><div className="comment-editor-tools"><button type="button" className={preview ? "selected" : ""} onClick={() => setPreview((value) => !value)}>{preview ? <ChevronUp size={15} /> : <ChevronDown size={15} />}预览</button>{features.imageHostingEnabled ? <button type="button" onClick={() => imageInput.current?.click()}><ImagePlus size={15} />图片 {uploadedImages.length}/3</button> : null}{features.userCenterEnabled ? <button type="button" className={stickersOpen ? "selected" : ""} onClick={() => setStickersOpen((value) => !value)}><Smile size={15} />表情</button> : null}<input ref={imageInput} hidden type="file" accept="image/png,image/jpeg,image/gif,image/webp" onChange={(event) => { void addImage(event.target.files?.[0]); event.currentTarget.value = ""; }} /><input ref={stickerInput} hidden type="file" accept="image/png,image/jpeg,image/gif,image/webp" onChange={(event) => { void uploadSticker(event.target.files?.[0]); event.currentTarget.value = ""; }} /></div>{stickersOpen && features.userCenterEnabled ? <div className="comment-sticker-popover"><div className="comment-sticker-popover-head"><span>共享与我的表情</span>{user ? <button type="button" onClick={() => stickerInput.current?.click()}><ImagePlus size={14} />上传</button> : null}</div>{stickers.length ? stickers.map((sticker) => <button type="button" key={`${sticker.id}-${sticker.url}`} title={sticker.name || "表情"} onClick={() => insertSticker(sticker)}><img src={resolveMediaUrl(sticker.url)} alt={sticker.name || "表情"} /></button>) : <span>暂无可用表情</span>}</div> : null}{preview ? <div className="comment-preview"><MarkdownContent content={body || "还没有内容"} /></div> : null}</div>
				<div className="comment-submit-row"><span>{settings.commentModerationEnabled ? "评论提交后需等待管理员审核" : "请友善交流，尊重彼此。"}</span><button type="button" className="comment-submit" disabled={submitting} onClick={() => void submit()}>{submitting ? <LoaderCircle className="spin" size={16} /> : <Send size={16} />}{submitting ? "提交中" : "发表评论"}</button></div>
			</>}
			{error ? <p className="comment-error" role="alert">{error}</p> : null}
		</div>
		<div className="comment-list">{loading ? <div className="comment-loading">正在加载评论...</div> : comments.length ? comments.map((comment) => <CommentItem key={comment.id} comment={comment} depth={0} onReply={setReplyTo} />) : <div className="comment-empty"><MessageCircle size={20} /><span>还没有评论，来留下第一条想法吧。</span></div>}</div>
	</section>;
}

function CommentHeading({ count }: { count: number }) { return <div className="comments-heading"><div><MessageCircle size={18} /><strong>评论</strong><span>{count}</span></div><small>Markdown · 楼中楼</small></div>; }

function CommentItem({ comment, depth, onReply }: { comment: CommentRecord; depth: number; onReply: (comment: CommentRecord) => void }) {
	const author = commentAuthor(comment);
	const children = comment.children ?? comment.replies ?? [];
	const label = author.nickname || author.displayName || comment.authorName || "匿名用户";
	return <article className={`comment-item ${depth ? "is-reply" : ""}`} style={{ "--comment-depth": Math.min(depth, 3) } as CSSProperties}><div className="comment-avatar"><UserAvatar user={author} size={depth ? 34 : 40} /></div><div className="comment-main"><header><strong>{label}</strong>{comment.isAdmin || author.isAdmin ? <b className="comment-admin-badge">管理员</b> : null}{comment.badge ? <b className="comment-user-badge">{comment.badge}</b> : null}<time>{new Date(comment.createdAt).toLocaleString("zh-CN", { dateStyle: "medium", timeStyle: "short" })}</time></header><div className="comment-meta">{comment.ipLocation ? <span>{comment.ipLocation}</span> : null}{comment.device ? <span>{comment.device}</span> : null}{comment.browser ? <span>{comment.browser}</span> : null}</div><div className="comment-body"><MarkdownContent content={comment.body} />{comment.images?.length ? <div className="comment-images">{comment.images.slice(0, MAX_IMAGE_COUNT).map((image) => <img key={image} src={resolveMediaUrl(image)} alt="评论图片" loading="lazy" decoding="async" />)}</div> : null}</div><footer><button type="button" onClick={() => onReply(comment)}><MessageCircle size={14} />回复</button></footer>{children.length ? <div className="comment-replies">{children.map((child) => (
						/* [345] 超过 4 层后深度不再递增（平铺渲染）：脏数据自引用时最多渲染有限层，不会栈溢出 */
						<CommentItem key={child.id} comment={child} depth={depth >= 4 ? depth : depth + 1} onReply={onReply} />
					))}</div> : null}</div></article>;
}
