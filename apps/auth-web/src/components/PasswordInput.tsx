import { Eye, EyeOff } from "lucide-react";
import { useState } from "react";

type PasswordInputProps = {
	value: string;
	onChange: (value: string) => void;
	placeholder?: string;
	autoComplete?: string;
	maxLength?: number;
	disabled?: boolean;
	required?: boolean;
	ariaLabel?: string;
	id?: string;
	/** 初始是否以明文展示，默认隐藏 */
	initialVisible?: boolean;
};

/**
 * 统一无拼缝密码显隐输入框：外框负责边框/背景/焦点环，内部 input 去掉所有自带装饰，
 * 保证与博客认证弹窗里的输入框视觉完全一致。
 */
export function PasswordInput({
	value,
	onChange,
	placeholder = "请输入密码",
	autoComplete = "current-password",
	maxLength = 128,
	disabled = false,
	required = false,
	ariaLabel,
	id,
	initialVisible = false,
}: PasswordInputProps) {
	const [visible, setVisible] = useState(initialVisible);
	const label = visible ? "隐藏密码" : "显示密码";
	return (
		<div className="password-field">
			<input
				id={id}
				type={visible ? "text" : "password"}
				value={value}
				onChange={(event) => onChange(event.target.value)}
				placeholder={placeholder}
				autoComplete={autoComplete}
				maxLength={maxLength}
				disabled={disabled}
				required={required}
				aria-label={ariaLabel ?? placeholder}
				spellCheck={false}
				autoCapitalize="off"
				autoCorrect="off"
			/>
			<button
				type="button"
				className="password-toggle"
				title={label}
				aria-label={label}
				aria-pressed={visible}
				tabIndex={disabled ? -1 : 0}
				onClick={() => setVisible((current) => !current)}
			>
				{visible ? <EyeOff size={17} /> : <Eye size={17} />}
			</button>
		</div>
	);
}
