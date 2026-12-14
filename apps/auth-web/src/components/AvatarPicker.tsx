import { ImagePlus, RefreshCw, Upload, UserRound, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { api } from "../api";
import type { AvatarOption } from "../types";

type AvatarPickerProps = {
	/** 当前选中的头像地址，空串表示未选择 */
	value: string;
	/**
	 * 选择回调：第二个参数是博客签发的 HMAC selection 令牌，
	 * 注册 / 改资料时必须原样回传给 auth-api。
	 */
	onChange: (url: string, selection?: string) => void;
	/** 预设头像清单地址，来自 GET /api/auth/config 的 avatar.presetsEndpoint */
	endpoint: string;
	/** 是否允许上传自定义头像（config.uploadEnabled） */
	uploadEnabled: boolean;
	disabled?: boolean;
	/** 预览圆下方的一句话说明 */
	hint?: string;
};

const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;

export function AvatarPicker({ value, onChange, endpoint, uploadEnabled, disabled = false, hint }: AvatarPickerProps) {
	const [options, setOptions] = useState<AvatarOption[]>([]);
	const [loading, setLoading] = useState(true);
	const [failed, setFailed] = useState(false);
	const [uploading, setUploading] = useState(false);
	const [error, setError] = useState("");
	/** 上传成功后临时展示在网格首位，直到用户切换 */
	const [uploaded, setUploaded] = useState<{ url: string; selection?: string } | null>(null);

	useEffect(() => {
		let active = true;
		setLoading(true);
		setFailed(false);
		api.avatars(endpoint)
			.then((list) => {
				if (active) setOptions(list);
			})
			.catch(() => {
				if (active) {
					setOptions([]);
					setFailed(true);
				}
			})
			.finally(() => {
				if (active) setLoading(false);
			});
		return () => {
			active = false;
		};
	}, [endpoint]);

	// 上传的头像不在预设清单里，需要单独展示
	const customAvatar = useMemo(() => {
		if (!value) return "";
		if (uploaded && uploaded.url === value) return value;
		return options.some((option) => option.url === value) ? "" : value;
	}, [options, uploaded, value]);

	const pickRandom = () => {
		if (!options.length || disabled) return;
		const pool = options.filter((option) => option.url !== value);
		const list = pool.length ? pool : options;
		const next = list[Math.floor(Math.random() * list.length)];
		if (next) onChange(next.url, next.selection);
	};

	const handleUpload = async (file: File | null) => {
		if (!file || disabled) return;
		if (!file.type.startsWith("image/")) {
			setError("请选择图片文件");
			return;
		}
		if (file.size > MAX_UPLOAD_BYTES) {
			setError("头像图片请控制在 5MB 以内");
			return;
		}
		setUploading(true);
		setError("");
		try {
			// 必须走博客的上传接口：auth-api 只接受 HTTPS 地址 + 已签名的 selection 令牌
			const result = await api.uploadAvatar(endpoint, file);
			setUploaded({ url: result.url, selection: result.selection });
			onChange(result.url, result.selection);
		} catch (reason) {
			setError(reason instanceof Error ? reason.message : "头像上传失败");
		} finally {
			setUploading(false);
		}
	};

	const busy = disabled || uploading;

	return (
		<div className="auth-avatar-field avatar-picker">
			<span className="auth-field-label">
				<span>头像</span>
				<small>可选，稍后也能在账号中心更换</small>
			</span>

			<div className="avatar-picker-preview">
				<span className="avatar-preview-circle">
					{value ? <img src={value} alt="已选头像" width={68} height={68} decoding="async" /> : <UserRound size={30} strokeWidth={1.8} />}
				</span>
				<div className="avatar-preview-meta">
					<strong>{value ? (customAvatar ? "已选择自定义头像" : "已选择预设头像") : "尚未选择头像"}</strong>
					<small>{hint ?? "未选择时会使用昵称首字母作为占位头像"}</small>
				</div>
			</div>

			<div className="avatar-picker-actions">
				<button type="button" className="auth-secondary" onClick={pickRandom} disabled={busy || !options.length}>
					<RefreshCw size={15} />
					随机头像
				</button>
				{uploadEnabled ? (
					<label className="auth-secondary" style={{ cursor: busy ? "not-allowed" : "pointer", opacity: busy ? 0.6 : 1 }}>
						<Upload size={15} />
						{uploading ? "上传中…" : "上传头像"}
						<input
							type="file"
							accept="image/*"
							hidden
							disabled={busy}
							onChange={(event) => {
								void handleUpload(event.target.files?.[0] ?? null);
								event.currentTarget.value = "";
							}}
						/>
					</label>
				) : null}
				{value ? (
					<button type="button" className="auth-secondary" onClick={() => onChange("")} disabled={busy}>
						<X size={15} />
						清除
					</button>
				) : null}
			</div>

			{error ? <small className="captcha-hint" style={{ color: "var(--auth-danger)" }}>{error}</small> : null}

			<div className="avatar-grid" role="listbox" aria-label="预设头像">
				{customAvatar ? (
					<button
						type="button"
						className="selected"
						role="option"
						aria-selected="true"
						title="当前自定义头像"
						onClick={() => onChange(customAvatar, uploaded?.url === customAvatar ? uploaded.selection : undefined)}
						disabled={busy}
					>
						<img src={customAvatar} alt="" loading="lazy" decoding="async" />
					</button>
				) : null}
				{loading ? <span className="avatar-grid-empty">正在加载预设头像…</span> : null}
				{!loading && !options.length ? (
					<span className="avatar-grid-empty">
						<ImagePlus size={16} /> {failed ? "预设头像暂时不可用，可尝试上传自定义头像" : "暂无预设头像"}
					</span>
				) : null}
				{options.map((option) => (
					<button
						key={option.id}
						type="button"
						role="option"
						aria-selected={option.url === value}
						className={option.url === value ? "selected" : ""}
						title={option.label ?? "选择该头像"}
						onClick={() => onChange(option.url, option.selection)}
						disabled={busy}
					>
						<img src={option.url} alt={option.label ?? ""} loading="lazy" decoding="async" />
					</button>
				))}
			</div>
		</div>
	);
}
