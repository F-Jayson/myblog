import {
	Archive,
	ArrowUp,
	BookOpen,
	CalendarDays,
	ChevronDown,
	Clock3,
	ExternalLink,
	Flower2,
	Folder,
	Github,
	Globe2,
	Heart,
	Home,
	Image as ImageIcon,
	Info,
	KeyRound,
	Library,
	LogIn,
	LogOut,
	Mail,
	Menu,
	MessageCircle,
	MoreHorizontal,
	Moon,
	Palette,
	PanelLeftClose,
	PanelLeftOpen,
	PanelRightClose,
	PanelRightOpen,
	Quote,
	RotateCcw,
	Rss,
	Shield,
	ShieldCheck,
	Sun,
	Tag,
	UserRound,
	Wrench,
	X,
} from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { Link, Outlet, useLocation } from "react-router-dom";
import { useAuth } from "./auth";
import { readStoredBoolean, readStoredNumber, readStoredValue, writeStoredValue } from "./storage";

/* ============================ 常量与工具 ============================ */

const BLOG_HOME = "https://blog.fjayson.com/";
const DEFAULT_LOGO_LIGHT = "/images/logo/site-light.png?v=logo-2";
const DEFAULT_LOGO_DARK = "/images/logo/site-dark.png?v=logo-2";
const SITE_TITLE = "Jayson's Blog";
const SITE_SUBTITLE = "愿每一颗心，都能免于哀伤。";

const MIN_CAROUSEL_INTERVAL_SEC = 15;
const MAX_CAROUSEL_INTERVAL_SEC = 120;
const DEFAULT_CAROUSEL_INTERVAL_SEC = 15;
const WALLPAPER_CROSSFADE_MS = 1100;

type WallpaperMode = "banner" | "full" | "none";

/** 本地内置壁纸：桌面 d1-d6 + 移动端 m1-m6，全部随包发布，0 外部依赖也能秒开。 */
type WallpaperFrame = { desktop: string; mobile: string };
const localWallpapers: WallpaperFrame[] = Array.from({ length: 6 }, (_, index) => ({
	desktop: `/images/DesktopWallpaper/d${index + 1}.avif`,
	mobile: `/images/MobileWallpaper/m${index + 1}.avif`,
}));

function clampNumber(value: number, min: number, max: number, fallback: number) {
	if (!Number.isFinite(value)) return fallback;
	return Math.min(max, Math.max(min, Math.round(value)));
}

function clampHue(value: number) {
	return clampNumber(value, 0, 360, 240);
}

function clampCarouselInterval(value: number) {
	if (!Number.isFinite(value)) return DEFAULT_CAROUSEL_INTERVAL_SEC;
	return Math.min(MAX_CAROUSEL_INTERVAL_SEC, Math.max(MIN_CAROUSEL_INTERVAL_SEC, Math.round(value)));
}

function normalizeWallpaperMode(value: string | null): WallpaperMode {
	if (value === "full" || value === "none" || value === "banner") return value;
	// 兼容博客里更细的 overlay / 纯色模式，认证站点统一收敛成三种
	if (value === "overlay") return "full";
	return "banner";
}

function prefersReducedMotion() {
	return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** 昵称优先，其次账号，最后兜底「用户」。 */
export function displayNameOf(nickname: string | undefined | null, account: string | undefined | null) {
	const name = (nickname ?? "").trim();
	if (name) return name;
	const fallback = (account ?? "").trim();
	return fallback || "用户";
}

export function relativeTime(value: string | null | undefined) {
	if (!value) return "暂无记录";
	const parsed = Date.parse(value.includes("T") ? value : value.replace(" ", "T"));
	if (!Number.isFinite(parsed)) return value;
	const delta = Date.now() - parsed;
	if (delta < 60_000) return "刚刚";
	const minutes = Math.floor(delta / 60_000);
	if (minutes < 60) return `${minutes} 分钟前`;
	const hours = Math.floor(minutes / 60);
	if (hours < 24) return `${hours} 小时前`;
	const days = Math.floor(hours / 24);
	if (days < 30) return `${days} 天前`;
	return new Date(parsed).toLocaleDateString("zh-CN");
}

export function formatDateTime(value: string | null | undefined) {
	if (!value) return "暂无记录";
	const parsed = Date.parse(value.includes("T") ? value : value.replace(" ", "T"));
	if (!Number.isFinite(parsed)) return value;
	return new Intl.DateTimeFormat("zh-CN", { dateStyle: "medium", timeStyle: "short" }).format(parsed);
}

/* ============================ 显示设置 ============================ */

export type DisplaySettingsProps = {
	hue: number;
	setHue: (value: number) => void;
	wallpaper: WallpaperMode;
	setWallpaper: (value: WallpaperMode) => void;
	cardBorder: boolean;
	setCardBorder: (value: boolean) => void;
	cardFollowTheme: boolean;
	setCardFollowTheme: (value: boolean) => void;
	bannerTitle: boolean;
	setBannerTitle: (value: boolean) => void;
	carousel: boolean;
	setCarousel: (value: boolean) => void;
	carouselInterval: number;
	setCarouselInterval: (value: number) => void;
	wavesEnabled: boolean;
	setWavesEnabled: (value: boolean) => void;
	gradientEnabled: boolean;
	setGradientEnabled: (value: boolean) => void;
	sakuraEnabled: boolean;
	setSakuraEnabled: (value: boolean) => void;
	onPointerEnter?: (event: { pointerType: string }) => void;
	onPointerLeave?: (event: { pointerType: string }) => void;
};

function SettingToggle({ icon: Icon, label, checked, onChange }: { icon: typeof Info; label: string; checked: boolean; onChange: (value: boolean) => void }) {
	return (
		<button type="button" className={`settings-toggle ${checked ? "is-on" : ""}`} onClick={() => onChange(!checked)} aria-pressed={checked}>
			<Icon size={19} />
			<span>{label}</span>
			<i className="toggle-switch">
				<b />
			</i>
		</button>
	);
}

function SettingsSection({ title, onReset, children }: { title: string; onReset?: () => void; children: ReactNode }) {
	return (
		<section className="settings-section">
			<div className="settings-section-title">
				<strong>{title}</strong>
				{onReset ? (
					<button type="button" title={`重置${title}`} aria-label={`重置${title}`} onClick={onReset}>
						<RotateCcw size={14} />
					</button>
				) : null}
			</div>
			{children}
		</section>
	);
}

/** 与博客 apps/web/src/App.tsx 的 DisplaySettingsPanel 完全一致的 3-Tab 面板。 */
export function DisplaySettingsPanel(props: DisplaySettingsProps) {
	const [tab, setTab] = useState<"appearance" | "wallpaper" | "effects">("appearance");
	return (
		<div className="floating-panel settings-panel settings-panel-rich" onPointerEnter={props.onPointerEnter} onPointerLeave={props.onPointerLeave}>
			<div className="settings-tabs">
				<button type="button" className={tab === "appearance" ? "selected" : ""} onClick={() => setTab("appearance")}>
					<Palette size={17} />
					外观
				</button>
				<button type="button" className={tab === "wallpaper" ? "selected" : ""} onClick={() => setTab("wallpaper")}>
					<ImageIcon size={17} />
					壁纸
				</button>
				<button type="button" className={tab === "effects" ? "selected" : ""} onClick={() => setTab("effects")}>
					<Flower2 size={17} />
					特效
				</button>
			</div>

			{tab === "appearance" ? (
				<>
					<SettingsSection title="主题色相" onReset={() => props.setHue(240)}>
						<div className="hue-heading">
							<span>{props.hue}</span>
						</div>
						<input
							className="hue-slider"
							aria-label="主题色相"
							type="range"
							min="0"
							max="360"
							step="5"
							value={props.hue}
							onChange={(event) => props.setHue(Number(event.target.value))}
						/>
					</SettingsSection>
					<SettingsSection
						title="卡片样式"
						onReset={() => {
							props.setCardBorder(false);
							props.setCardFollowTheme(false);
						}}
					>
						<SettingToggle icon={Library} label="卡片边框和阴影" checked={props.cardBorder} onChange={props.setCardBorder} />
						<SettingToggle icon={Palette} label="卡片跟随主题色" checked={props.cardFollowTheme} onChange={props.setCardFollowTheme} />
					</SettingsSection>
				</>
			) : null}

			{tab === "wallpaper" ? (
				<>
					<SettingsSection title="壁纸模式" onReset={() => props.setWallpaper("banner")}>
						<div className="settings-choice-grid wallpaper-choice-grid">
							<button type="button" className={props.wallpaper === "banner" ? "selected" : ""} onClick={() => props.setWallpaper("banner")}>
								<ImageIcon size={19} />
								横幅
							</button>
							<button type="button" className={props.wallpaper === "full" ? "selected" : ""} onClick={() => props.setWallpaper("full")}>
								<ImageIcon size={19} />
								全屏
							</button>
							<button type="button" className={props.wallpaper === "none" ? "selected" : ""} onClick={() => props.setWallpaper("none")}>
								<ImageIcon size={19} />
								关闭
							</button>
						</div>
					</SettingsSection>
					<SettingsSection
						title="壁纸设置"
						onReset={() => {
							props.setBannerTitle(true);
							props.setCarousel(false);
							props.setCarouselInterval(DEFAULT_CAROUSEL_INTERVAL_SEC);
							props.setWavesEnabled(true);
							props.setGradientEnabled(true);
						}}
					>
						<SettingToggle icon={Palette} label="首页壁纸标题" checked={props.bannerTitle} onChange={props.setBannerTitle} />
						<SettingToggle icon={Library} label="壁纸轮播" checked={props.carousel} onChange={props.setCarousel} />
						{props.carousel ? (
							<div className="settings-range">
								<label>
									切换间隔 <output>{props.carouselInterval}s</output>
								</label>
								<input
									type="range"
									min={MIN_CAROUSEL_INTERVAL_SEC}
									max={MAX_CAROUSEL_INTERVAL_SEC}
									step="5"
									value={props.carouselInterval}
									onChange={(event) => props.setCarouselInterval(Number(event.target.value))}
								/>
							</div>
						) : null}
						<SettingToggle icon={Quote} label="水波纹动画" checked={props.wavesEnabled} onChange={props.setWavesEnabled} />
						<SettingToggle icon={ImageIcon} label="渐隐背景" checked={props.gradientEnabled} onChange={props.setGradientEnabled} />
					</SettingsSection>
				</>
			) : null}

			{tab === "effects" ? (
				<SettingsSection title="特效设置" onReset={() => props.setSakuraEnabled(false)}>
					<SettingToggle icon={Flower2} label="樱花特效" checked={props.sakuraEnabled} onChange={props.setSakuraEnabled} />
				</SettingsSection>
			) : null}
		</div>
	);
}

/* ============================ 樱花特效 ============================ */

/** 真实 DOM 樱花飘落，遵守 prefers-reduced-motion。 */
function SakuraEffect() {
	const [enabled, setEnabled] = useState(() => !prefersReducedMotion());
	useEffect(() => {
		const media = window.matchMedia("(prefers-reduced-motion: reduce)");
		const listener = () => setEnabled(!media.matches);
		media.addEventListener("change", listener);
		return () => media.removeEventListener("change", listener);
	}, []);
	if (!enabled) return null;
	return (
		<div className="sakura-layer" aria-hidden="true">
			{Array.from({ length: 20 }, (_, index) => {
				const size = 0.55 + (index % 5) * 0.16;
				return (
					<span
						key={index}
						style={{
							left: `${(index * 17 + 3) % 100}%`,
							width: `${size}rem`,
							height: `${size}rem`,
							opacity: 0.34 + (index % 5) * 0.1,
							animationDuration: `${8 + (index % 6) * 1.2}s`,
							animationDelay: `${(index % 7) * -1.1}s`,
						}}
					/>
				);
			})}
		</div>
	);
}

/* ============================ 账号入口 ============================ */

export function UserAvatar({ user, size = 28 }: { user: { nickname: string; account: string; avatar: string | null }; size?: number }) {
	const name = displayNameOf(user.nickname, user.account);
	if (user.avatar) {
		return <img className="user-avatar" src={user.avatar} alt={`${name} 的头像`} width={size} height={size} loading="lazy" decoding="async" />;
	}
	return (
		<span className="user-avatar user-avatar-fallback" style={{ width: size, height: size }} aria-hidden="true">
			{name.slice(0, 1).toUpperCase()}
		</span>
	);
}

function AccountMenu() {
	const { user, loading, logout } = useAuth();
	const [open, setOpen] = useState(false);
	const wrapRef = useRef<HTMLDivElement>(null);
	const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const displayName = displayNameOf(user?.nickname, user?.account);

	useEffect(() => {
		if (!open) return undefined;
		const onPointerDown = (event: MouseEvent) => {
			if (wrapRef.current && !wrapRef.current.contains(event.target as Node)) setOpen(false);
		};
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.key === "Escape") setOpen(false);
		};
		document.addEventListener("mousedown", onPointerDown);
		document.addEventListener("keydown", onKeyDown);
		return () => {
			document.removeEventListener("mousedown", onPointerDown);
			document.removeEventListener("keydown", onKeyDown);
		};
	}, [open]);

	useEffect(
		() => () => {
			if (closeTimerRef.current) clearTimeout(closeTimerRef.current);
		},
		[],
	);

	if (loading) {
		return (
			<span className="account-entry" aria-hidden="true">
				<UserRound size={18} />
			</span>
		);
	}

	if (!user) {
		return (
			<Link to="/login" className="account-entry" title="登录 / 注册">
				<LogIn size={18} />
				<span>登录</span>
			</Link>
		);
	}

	// 悬停桥接：移出时延迟 160ms 关闭，鼠标穿过间隙不会闪退
	const handlePointerEnter = (event: ReactPointerEvent) => {
		if (event.pointerType !== "mouse") return;
		if (closeTimerRef.current) {
			clearTimeout(closeTimerRef.current);
			closeTimerRef.current = null;
		}
		setOpen(true);
	};
	const handlePointerLeave = (event: ReactPointerEvent) => {
		if (event.pointerType !== "mouse") return;
		if (closeTimerRef.current) clearTimeout(closeTimerRef.current);
		closeTimerRef.current = setTimeout(() => setOpen(false), 160);
	};

	return (
		<div className="account-menu-wrap" ref={wrapRef} onPointerEnter={handlePointerEnter} onPointerLeave={handlePointerLeave}>
			<button
				type="button"
				className={`account-entry account-entry-user ${open ? "is-active" : ""}`}
				title="账号菜单"
				aria-expanded={open}
				aria-haspopup="menu"
				onClick={() => setOpen((value) => !value)}
			>
				<UserAvatar user={user} size={28} />
				<span>{displayName}</span>
			</button>
			{open ? (
				<div className="account-menu" role="menu">
					<div className="account-menu-user">
						<UserAvatar user={user} size={38} />
						<div>
							<strong>{displayName}</strong>
							<small>{user.email || user.account}</small>
						</div>
					</div>
					<Link to="/account" className="account-menu-item" role="menuitem" onClick={() => setOpen(false)}>
						<UserRound size={16} />
						<span>账号中心</span>
					</Link>
					<Link to="/account?tab=security" className="account-menu-item" role="menuitem" onClick={() => setOpen(false)}>
						<Shield size={16} />
						<span>安全设置</span>
					</Link>
					{user.role === "admin" ? (
						<Link to="/admin" className="account-menu-item" role="menuitem" onClick={() => setOpen(false)}>
							<ShieldCheck size={16} />
							<span>管理后台</span>
						</Link>
					) : null}
					<button
						type="button"
						className="account-menu-item"
						role="menuitem"
						onClick={() => {
							setOpen(false);
							void logout().then(() => window.location.assign("/login?loggedOut=1"));
						}}
					>
						<LogOut size={16} />
						<span>退出登录</span>
					</button>
				</div>
			) : null}
		</div>
	);
}

/* ============================ 顶部导航 ============================ */

type HeaderProps = {
	dark: boolean;
	setDark: (value: boolean) => void;
	settings: DisplaySettingsProps;
};

const moreLinks = [
	{ to: "about", icon: Heart, label: "关于" },
	{ to: "transfer", icon: ExternalLink, label: "传送" },
	{ to: "issues", icon: Wrench, label: "问题总结" },
	{ to: "feedback", icon: MessageCircle, label: "问题反馈" },
	{ to: "tools", icon: Wrench, label: "小工具" },
	{ to: "knowledge", icon: BookOpen, label: "知识库" },
	{ to: "changelog", icon: Clock3, label: "更新日志" },
] as const;

function Header({ dark, setDark, settings }: HeaderProps) {
	const [mobileOpen, setMobileOpen] = useState(false);
	const [settingsOpen, setSettingsOpen] = useState(false);
	const [moreOpen, setMoreOpen] = useState(false);
	const settingsTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const moreTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const moreRef = useRef<HTMLDivElement>(null);

	useEffect(
		() => () => {
			if (settingsTimerRef.current) clearTimeout(settingsTimerRef.current);
			if (moreTimerRef.current) clearTimeout(moreTimerRef.current);
		},
		[],
	);

	// 点击导航以外的地方收起「更多」
	useEffect(() => {
		if (!moreOpen) return undefined;
		const onPointerDown = (event: MouseEvent) => {
			if (moreRef.current && !moreRef.current.contains(event.target as Node)) setMoreOpen(false);
		};
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.key === "Escape") setMoreOpen(false);
		};
		document.addEventListener("mousedown", onPointerDown);
		document.addEventListener("keydown", onKeyDown);
		return () => {
			document.removeEventListener("mousedown", onPointerDown);
			document.removeEventListener("keydown", onKeyDown);
		};
	}, [moreOpen]);

	// 触摸会在按下时触发 pointerenter、松开时触发 pointerleave，
	// 若按鼠标悬停来开关，松手就会把刚打开的面板关掉
	const handleSettingsEnter = (event: { pointerType: string }) => {
		if (event.pointerType !== "mouse") return;
		if (settingsTimerRef.current) {
			clearTimeout(settingsTimerRef.current);
			settingsTimerRef.current = null;
		}
		setSettingsOpen(true);
	};
	const handleSettingsLeave = (event: { pointerType: string }) => {
		if (event.pointerType !== "mouse") return;
		if (settingsTimerRef.current) clearTimeout(settingsTimerRef.current);
		settingsTimerRef.current = setTimeout(() => setSettingsOpen(false), 160);
	};

	// 「更多」下拉同样使用 160ms 移出延迟 + 无缝桥接伪元素
	const handleMoreEnter = (event: ReactPointerEvent) => {
		if (event.pointerType !== "mouse") return;
		if (moreTimerRef.current) {
			clearTimeout(moreTimerRef.current);
			moreTimerRef.current = null;
		}
		setMoreOpen(true);
	};
	const handleMoreLeave = (event: ReactPointerEvent) => {
		if (event.pointerType !== "mouse") return;
		if (moreTimerRef.current) clearTimeout(moreTimerRef.current);
		moreTimerRef.current = setTimeout(() => setMoreOpen(false), 160);
	};

	return (
		<header className="top-row">
			<nav className="navbar" aria-label="主导航">
				<a className="brand" href={BLOG_HOME} aria-label={`${SITE_TITLE} 首页`}>
					<img src={dark ? DEFAULT_LOGO_DARK : DEFAULT_LOGO_LIGHT} alt="" width="32" height="32" decoding="async" />
					<span>{SITE_TITLE}</span>
				</a>

				<div className="desktop-navigation">
					<a href={BLOG_HOME}>
						<Home size={17} />
						主页
					</a>
					<a href={`${BLOG_HOME}tags`}>
						<Tag size={17} />
						标签
					</a>
					<a href={`${BLOG_HOME}archive`}>
						<Archive size={17} />
						归档
					</a>
					<a href={`${BLOG_HOME}categories`}>
						<Folder size={17} />
						分类
					</a>
					<div className={`nav-dropdown${moreOpen ? " is-open" : ""}`} ref={moreRef} onPointerEnter={handleMoreEnter} onPointerLeave={handleMoreLeave}>
						<button type="button" aria-expanded={moreOpen} onClick={() => setMoreOpen((value) => !value)}>
							<MoreHorizontal size={17} />
							更多 <ChevronDown size={15} />
						</button>
						<div className="dropdown-menu" onClick={() => setMoreOpen(false)}>
							{moreLinks.map((item) => (
								<a key={item.to} href={`${BLOG_HOME}${item.to}`}>
									<item.icon size={16} />
									{item.label}
								</a>
							))}
						</div>
					</div>
				</div>

				<div className="nav-actions">
					<AccountMenu />
					<button
						type="button"
						className={`icon-button ${settingsOpen ? "is-active" : ""}`}
						title="显示设置"
						aria-label="显示设置"
						onClick={() => setSettingsOpen((value) => !value)}
						onPointerEnter={handleSettingsEnter}
						onPointerLeave={handleSettingsLeave}
					>
						<Palette size={19} />
					</button>
					<button
						type="button"
						className="icon-button"
						title={dark ? "切换为浅色模式" : "切换为深色模式"}
						aria-label={dark ? "切换为浅色模式" : "切换为深色模式"}
						onClick={() => setDark(!dark)}
					>
						{dark ? <Moon size={19} /> : <Sun size={19} />}
					</button>
					<button type="button" className="icon-button mobile-menu-button" title="打开菜单" aria-label="打开菜单" onClick={() => setMobileOpen(true)}>
						<Menu size={21} />
					</button>
				</div>

				{settingsOpen ? <DisplaySettingsPanel {...settings} onPointerEnter={handleSettingsEnter} onPointerLeave={handleSettingsLeave} /> : null}
			</nav>

			{mobileOpen ? (
				<div className="mobile-overlay" role="presentation" onClick={() => setMobileOpen(false)}>
					<div className="mobile-drawer" role="dialog" aria-modal="true" aria-label="导航菜单" onClick={(event) => event.stopPropagation()}>
						<div className="drawer-heading">
							<span>{SITE_TITLE}</span>
							<button type="button" className="icon-button" title="关闭菜单" aria-label="关闭菜单" onClick={() => setMobileOpen(false)}>
								<X size={20} />
							</button>
						</div>
						<div className="drawer-links">
							<Link to="/login" onClick={() => setMobileOpen(false)}>
								<LogIn size={18} />
								登录
							</Link>
							<Link to="/register" onClick={() => setMobileOpen(false)}>
								<UserRound size={18} />
								注册
							</Link>
							<Link to="/account" onClick={() => setMobileOpen(false)}>
								<Shield size={18} />
								账号中心
							</Link>
							<Link to="/forgot-password" onClick={() => setMobileOpen(false)}>
								<KeyRound size={18} />
								忘记密码
							</Link>
							<span className="drawer-section-label">
								<MoreHorizontal size={17} />
								更多
							</span>
							{moreLinks.map((item) => (
								<a key={item.to} href={`${BLOG_HOME}${item.to}`} onClick={() => setMobileOpen(false)}>
									<item.icon size={18} />
									{item.label}
								</a>
							))}
							<span className="drawer-section-label">
								<Globe2 size={17} />
								站点
							</span>
							<a href={BLOG_HOME} onClick={() => setMobileOpen(false)}>
								<Globe2 size={18} />
								返回博客
							</a>
						</div>
						<div className="drawer-account">
							<AccountMenu />
						</div>
					</div>
				</div>
			) : null}
		</header>
	);
}

/* ============================ 头图 ============================ */

type HeroProps = {
	wallpaper: WallpaperMode;
	showTitle: boolean;
	carousel: boolean;
	carouselInterval: number;
	wavesEnabled: boolean;
	gradientEnabled: boolean;
	title?: string;
	subtitle?: string;
};

function Hero({ wallpaper, showTitle, carousel, carouselInterval, wavesEnabled, gradientEnabled, title = SITE_TITLE, subtitle = SITE_SUBTITLE }: HeroProps) {
	const [current, setCurrent] = useState<WallpaperFrame>(() => localWallpapers[0] ?? { desktop: "", mobile: "" });
	const [outgoing, setOutgoing] = useState<WallpaperFrame | null>(null);
	const [crossfading, setCrossfading] = useState(false);
	const indexRef = useRef(0);
	const fadeTimerRef = useRef<number | undefined>(undefined);
	const location = useLocation();

	const showCrossfade = useCallback((next: WallpaperFrame) => {
		setCurrent((previous) => {
			if (previous.desktop && previous.desktop !== next.desktop) {
				setOutgoing(previous);
				setCrossfading(true);
				if (fadeTimerRef.current) window.clearTimeout(fadeTimerRef.current);
				fadeTimerRef.current = window.setTimeout(() => {
					setOutgoing(null);
					setCrossfading(false);
				}, WALLPAPER_CROSSFADE_MS);
			}
			return next;
		});
	}, []);

	const rotateLocal = useCallback(() => {
		indexRef.current = (indexRef.current + 1) % localWallpapers.length;
		showCrossfade(localWallpapers[indexRef.current] ?? localWallpapers[0]);
	}, [showCrossfade]);

	// 本地内置 d1-d6 / m1-m6 壁纸轮播，零跨源请求与零 CORS 报错
	useEffect(() => {
		if (!carousel || wallpaper === "none") return undefined;
		const interval = clampCarouselInterval(carouselInterval) * 1000;
		const timer = window.setInterval(rotateLocal, interval);
		return () => {
			window.clearInterval(timer);
		};
	}, [carousel, carouselInterval, rotateLocal, wallpaper]);

	// 卸载时回收定时器
	useEffect(
		() => () => {
			if (fadeTimerRef.current) window.clearTimeout(fadeTimerRef.current);
		},
		[],
	);

	if (wallpaper === "none") return <div className="hero-spacer" />;

	const pathname = location.pathname;
	const isHome = pathname === "/" || pathname === "/login" || pathname === "/register" || pathname === "/forgot-password";
	const pageTitle = pathname.startsWith("/account") || pathname.startsWith("/realms/")
		? "账号中心"
		: pathname.startsWith("/admin")
			? "管理后台"
			: "";
	const cssUrl = (url: string) => `url("${url.replace(/["\\]/gu, "\\$&")}")`;
	const imageStyle = (frame: WallpaperFrame) =>
		({
			"--hero-desktop-image": cssUrl(frame.desktop),
			"--hero-mobile-image": cssUrl(frame.mobile || frame.desktop),
		}) as CSSProperties;

	return (
		<section className={`hero ${wallpaper === "full" ? "hero-full" : ""} ${gradientEnabled ? "" : "hero-gradient-off"} hero-home`}>
			<div className="hero-media">
				{outgoing ? <div className="hero-image hero-image-outgoing" style={imageStyle(outgoing)} /> : null}
				<div className={`hero-image hero-image-current ${crossfading ? "is-crossfading" : ""}`} style={imageStyle(current)} />
			</div>
			<div className="hero-scrim" />
			{showTitle && isHome ? (
				<div className="hero-content">
					<h1>{title}</h1>
					<p className="hero-subtitle">{subtitle}</p>
				</div>
			) : null}
			{showTitle && !isHome && pageTitle ? (
				<div className="hero-content hero-page-content">
					<h1>{pageTitle}</h1>
				</div>
			) : null}
			{wallpaper === "full" && isHome ? (
				<a className="hero-scroll" href="#content" aria-label="向下查看内容">
					<ChevronDown size={34} strokeWidth={1.8} />
				</a>
			) : null}
			{wavesEnabled ? (
				<div className="hero-waves" aria-hidden="true">
					<svg viewBox="0 24 150 28" preserveAspectRatio="none" shapeRendering="geometricPrecision">
						<defs>
							<path id="site-wave" d="M-160 44c30 0 58-18 88-18s58 18 88 18 58-18 88-18 58 18 88 18v48h-352z" />
						</defs>
						<g className="wave-parallax">
							<use className="wave-layer wave-layer-one" href="#site-wave" x="48" y="0" />
							<use className="wave-layer wave-layer-two" href="#site-wave" x="48" y="3" />
							<use className="wave-layer wave-layer-three" href="#site-wave" x="48" y="5" />
							<use className="wave-layer wave-layer-four" href="#site-wave" x="48" y="7" />
						</g>
					</svg>
				</div>
			) : null}
		</section>
	);
}

/* ============================ 左侧栏 ============================ */

function LeftSidebar() {
	return (
		<aside id="left-sidebar" className="sidebar left-sidebar">
			<section className="card profile-card profile-card-large">
				<a className="profile-avatar-link" href={`${BLOG_HOME}author`} title="查看 Jayson 的主页">
					<img className="avatar" src="/images/avatar.avif" alt="Jayson 的头像" width="256" height="256" loading="eager" decoding="async" />
				</a>
				<div className="profile-name-row">
					<h2>Jayson</h2>
					<span className="profile-status" title="正在记录生活" aria-label="正在记录生活" />
				</div>
				<p>在数字世界里记录生活与思考，也把自建服务做成同一种模样。</p>
				<div className="profile-rule" aria-hidden="true" />
				<div className="profile-links">
					<a href={`${BLOG_HOME}about`} title="关于">
						<MessageCircle size={18} />
					</a>
					<a href="https://github.com/F-Jayson" title="GitHub" target="_blank" rel="noreferrer">
						<Github size={18} />
					</a>
					<a href="mailto:jayson@fjayson.com" title="Email">
						<Mail size={18} />
					</a>
					<a href={`${BLOG_HOME}rss.xml`} title="RSS">
						<Rss size={18} />
					</a>
					<a href={BLOG_HOME} title="博客主页">
						<ExternalLink size={18} />
					</a>
				</div>
			</section>

			<div className="sidebar-sticky-section">
				<section className="card widget tools-widget">
					<div className="widget-title">
						<Wrench size={17} strokeWidth={2.25} />
						<span>小工具</span>
					</div>
					<div className="tools-widget-links">
						<a href={`${BLOG_HOME}tools`}>
							<Wrench size={15} />
							开发小工具
						</a>
						<a href={`${BLOG_HOME}tools/highlight`}>
							<BookOpen size={15} />
							代码高亮
						</a>
						<a href={`${BLOG_HOME}tools/github`}>
							<Github size={15} />
							GitHub 加速下载
						</a>
						<a href={`${BLOG_HOME}tools/games`}>
							<Archive size={15} />
							小游戏
						</a>
						<a href={`${BLOG_HOME}tools/compiler`}>
							<Library size={15} />
							在线编译器
						</a>
						<a href={`${BLOG_HOME}tools/image-host`}>
							<ImageIcon size={15} />
							图床
						</a>
						<a href={`${BLOG_HOME}tools/clipboard`}>
							<Quote size={15} />
							在线剪贴板
						</a>
						<a href={`${BLOG_HOME}user/center`}>
							<UserRound size={15} />
							用户中心
						</a>
						<a href={`${BLOG_HOME}user/drive`}>
							<Globe2 size={15} />
							WebDAV 云盘
						</a>
					</div>
				</section>

				<section className="card widget">
					<div className="widget-title">
						<KeyRound size={17} strokeWidth={2.25} />
						<span>统一账号</span>
					</div>
					<div className="tools-widget-links">
						<Link to="/login">
							<LogIn size={15} />
							登录
						</Link>
						<Link to="/register">
							<UserRound size={15} />
							注册
						</Link>
						<Link to="/account">
							<Shield size={15} />
							账号中心
						</Link>
						<Link to="/forgot-password">
							<KeyRound size={15} />
							找回密码
						</Link>
					</div>
				</section>
			</div>
		</aside>
	);
}

/* ============================ 右侧栏 ============================ */

function CalendarWidget() {
	const now = new Date();
	const year = now.getFullYear();
	const month = now.getMonth();
	const today = now.getDate();
	const firstWeekday = new Date(year, month, 1).getDay();
	const daysInMonth = new Date(year, month + 1, 0).getDate();
	const cells = Array.from({ length: firstWeekday + daysInMonth }, (_, index) => (index < firstWeekday ? null : index - firstWeekday + 1));
	return (
		<section className="card widget calendar-card">
			<div className="widget-title">
				<CalendarDays size={17} strokeWidth={2.25} />
				<span>日历</span>
			</div>
			<div className="calendar-month">
				<b>
					{year} 年 {month + 1} 月
				</b>
				<div className="calendar-grid">
					{"日一二三四五六".split("").map((day) => (
						<span key={day}>{day}</span>
					))}
					{cells.map((day, index) =>
						day ? (
							<i key={index} className={day === today ? "today" : ""}>
								{day}
							</i>
						) : (
							<i key={index} />
						),
					)}
				</div>
			</div>
		</section>
	);
}

function RightSidebar() {
	return (
		<aside id="right-sidebar" className="sidebar right-sidebar">
			<section className="card widget">
				<div className="widget-title">
					<Shield size={17} strokeWidth={2.25} />
					<span>统一账号说明</span>
				</div>
				<div className="site-info-rows">
					<div className="site-info-row">
						<Shield size={16} />
						<span>登录方式</span>
						<strong>账号 / 邮箱</strong>
					</div>
					<div className="site-info-row">
						<KeyRound size={16} />
						<span>授权协议</span>
						<strong>OIDC</strong>
					</div>
					<div className="site-info-row">
						<ShieldCheck size={16} />
						<span>安全增强</span>
						<strong>PKCE S256</strong>
					</div>
				</div>
				<div className="site-info-detail">
					<Info size={16} />
					<span>一次登录，通行全部自有服务</span>
				</div>
			</section>

			<section className="card widget site-info">
				<div className="widget-title">
					<Info size={17} strokeWidth={2.25} />
					<span>站点信息</span>
				</div>
				<div className="site-info-rows">
					<div className="site-info-row">
						<Globe2 size={16} />
						<span>统一认证</span>
						<strong>auth.fjayson.com</strong>
					</div>
					<div className="site-info-row">
						<Globe2 size={16} />
						<span>博客</span>
						<strong>blog.fjayson.com</strong>
					</div>
					<div className="site-info-row">
						<Globe2 size={16} />
						<span>主站</span>
						<strong>fjayson.com</strong>
					</div>
					<div className="site-info-row">
						<ShieldCheck size={16} />
						<span>协议</span>
						<strong>OIDC + PKCE (S256)</strong>
					</div>
				</div>
			</section>

			<div className="sidebar-sticky-section">
				<CalendarWidget />
			</div>
		</aside>
	);
}

/* ============================ 右下角操作 ============================ */

const LEFT_SIDEBAR_KEY = "site-sidebar-left";
const RIGHT_SIDEBAR_KEY = "site-sidebar-right";

function storedSidebarOpen(key: string) {
	const value = readStoredValue(key);
	if (value === "open") return true;
	if (value === "closed") return false;
	return null;
}

function defaultSidebarOpen(side: "left" | "right") {
	if (side === "left") return true;
	return window.innerWidth >= 1280;
}

function useSidebarOpen(side: "left" | "right") {
	const key = side === "left" ? LEFT_SIDEBAR_KEY : RIGHT_SIDEBAR_KEY;
	const chosenRef = useRef(false);
	const [open, setOpen] = useState(() => storedSidebarOpen(key) ?? defaultSidebarOpen(side));

	useEffect(() => {
		const onResize = () => {
			if (chosenRef.current || storedSidebarOpen(key) !== null) return;
			setOpen(defaultSidebarOpen(side));
		};
		window.addEventListener("resize", onResize);
		return () => window.removeEventListener("resize", onResize);
	}, [key, side]);

	const toggle = () => {
		chosenRef.current = true;
		writeStoredValue(key, open ? "closed" : "open");
		setOpen((value) => !value);
	};
	return { open, toggle };
}

function CornerActions({ leftOpen, rightOpen, onToggleLeft, onToggleRight }: { leftOpen: boolean; rightOpen: boolean; onToggleLeft: () => void; onToggleRight: () => void }) {
	const [visible, setVisible] = useState(false);
	useEffect(() => {
		const listener = () => setVisible(window.scrollY > 400);
		listener();
		window.addEventListener("scroll", listener, { passive: true });
		return () => window.removeEventListener("scroll", listener);
	}, []);
	const leftLabel = leftOpen ? "收起左侧栏" : "展开左侧栏";
	const rightLabel = rightOpen ? "收起右侧栏" : "展开右侧栏";
	const LeftIcon = leftOpen ? PanelLeftClose : PanelLeftOpen;
	const RightIcon = rightOpen ? PanelRightClose : PanelRightOpen;
	return (
		<div className="corner-actions">
			{visible ? (
				<button
					className="scroll-top"
					type="button"
					title="回到顶部"
					aria-label="回到顶部"
					onClick={() => window.scrollTo({ top: 0, behavior: prefersReducedMotion() ? "auto" : "smooth" })}
				>
					<ArrowUp size={20} />
				</button>
			) : null}
			<button className="sidebar-toggle" type="button" title={leftLabel} aria-label={leftLabel} aria-expanded={leftOpen} aria-controls="left-sidebar" onClick={onToggleLeft}>
				<LeftIcon size={20} />
			</button>
			<button className="sidebar-toggle" type="button" title={rightLabel} aria-label={rightLabel} aria-expanded={rightOpen} aria-controls="right-sidebar" onClick={onToggleRight}>
				<RightIcon size={20} />
			</button>
		</div>
	);
}

/* ============================ 外壳 ============================ */

export function Shell() {
	const [dark, setDark] = useState(() => {
		const stored = readStoredValue("site-theme");
		if (stored === null) return window.matchMedia("(prefers-color-scheme: dark)").matches;
		return stored === "dark";
	});
	const [wallpaper, setWallpaper] = useState<WallpaperMode>(() => normalizeWallpaperMode(readStoredValue("site-wallpaper")));
	const [hue, setHue] = useState(() => clampHue(readStoredNumber("site-hue", 240)));
	const [cardBorder, setCardBorder] = useState(() => readStoredBoolean("site-card-border", false));
	const [cardFollowTheme, setCardFollowTheme] = useState(() => readStoredBoolean("site-card-theme", false));
	const [bannerTitle, setBannerTitle] = useState(() => readStoredBoolean("site-banner-title", true));
	const [carousel, setCarousel] = useState(() => readStoredBoolean("site-carousel", false));
	const [carouselInterval, setCarouselInterval] = useState(() => clampCarouselInterval(readStoredNumber("site-carousel-interval", DEFAULT_CAROUSEL_INTERVAL_SEC)));
	const [wavesEnabled, setWavesEnabled] = useState(() => readStoredBoolean("site-waves", true));
	const [gradientEnabled, setGradientEnabled] = useState(() => readStoredBoolean("site-gradient", true));
	const [sakuraEnabled, setSakuraEnabled] = useState(() => readStoredBoolean("site-sakura", false));

	const leftSidebar = useSidebarOpen("left");
	const rightSidebar = useSidebarOpen("right");

	// 深浅色：同步 <html> 类名、存储与浏览器主题色
	useEffect(() => {
		document.documentElement.classList.toggle("dark", dark);
		writeStoredValue("site-theme", dark ? "dark" : "light");
		document.head.querySelector('meta[name="theme-color"]')?.setAttribute("content", dark ? "#080f0c" : "#e9f1ed");
	}, [dark]);

	useEffect(() => {
		document.documentElement.style.setProperty("--hue", String(hue));
		writeStoredValue("site-hue", String(hue));
	}, [hue]);

	useEffect(() => {
		document.documentElement.dataset.wallpaper = wallpaper;
		writeStoredValue("site-wallpaper", wallpaper);
	}, [wallpaper]);

	useEffect(() => {
		writeStoredValue("site-card-border", String(cardBorder));
		writeStoredValue("site-card-theme", String(cardFollowTheme));
	}, [cardBorder, cardFollowTheme]);

	useEffect(() => {
		writeStoredValue("site-banner-title", String(bannerTitle));
		writeStoredValue("site-carousel", String(carousel));
		writeStoredValue("site-carousel-interval", String(carouselInterval));
		writeStoredValue("site-waves", String(wavesEnabled));
		writeStoredValue("site-gradient", String(gradientEnabled));
		writeStoredValue("site-sakura", String(sakuraEnabled));
	}, [bannerTitle, carousel, carouselInterval, gradientEnabled, sakuraEnabled, wavesEnabled]);

	// 页面切换后滚动到内容区（头图在文档流内，需要手动定位）
	const location = useLocation();
	useLayoutEffect(() => {
		if ("scrollRestoration" in history) history.scrollRestoration = "manual";
	}, []);
	const firstRenderRef = useRef(true);
	useEffect(() => {
		if (firstRenderRef.current) {
			firstRenderRef.current = false;
			return;
		}
		const content = document.getElementById("content");
		if (!content) return;
		content.scrollIntoView({ behavior: prefersReducedMotion() ? "auto" : "smooth", block: "start" });
	}, [location.pathname]);

	const settings: DisplaySettingsProps = {
		hue,
		setHue,
		wallpaper,
		setWallpaper,
		cardBorder,
		setCardBorder,
		cardFollowTheme,
		setCardFollowTheme,
		bannerTitle,
		setBannerTitle,
		carousel,
		setCarousel,
		carouselInterval,
		setCarouselInterval: (value: number) => setCarouselInterval(clampCarouselInterval(value)),
		wavesEnabled,
		setWavesEnabled,
		gradientEnabled,
		setGradientEnabled,
		sakuraEnabled,
		setSakuraEnabled,
	};

	const shellClasses = [
		"site-shell",
		`wallpaper-${wallpaper}`,
		cardBorder ? "card-enhanced" : "",
		cardFollowTheme ? "card-follow-theme" : "",
		gradientEnabled ? "gradient-enabled" : "gradient-disabled",
	]
		.filter(Boolean)
		.join(" ");

	const gridClass = ["site-grid", leftSidebar.open ? "" : "collapse-left", rightSidebar.open ? "" : "collapse-right"].filter(Boolean).join(" ");

	return (
		<div className={shellClasses}>
			<Header dark={dark} setDark={setDark} settings={settings} />
			<Hero
				wallpaper={wallpaper}
				showTitle={bannerTitle}
				carousel={carousel}
				carouselInterval={carouselInterval}
				wavesEnabled={wavesEnabled}
				gradientEnabled={gradientEnabled}
			/>
			{sakuraEnabled ? <SakuraEffect /> : null}
			<main id="content" className={gridClass}>
				<LeftSidebar />
				<div className="main-column">
					<Outlet />
				</div>
				<RightSidebar />
			</main>
			<footer className="site-footer">
				<span>© 2026 Jayson's Blog</span>
				<a href={`${BLOG_HOME}rss.xml`}>RSS</a>
				<a href={`${BLOG_HOME}sitemap.xml`}>Sitemap</a>
				<a href={`${BLOG_HOME}booknav`}>站点导航</a>
				<Link to="/login">统一身份认证中心</Link>
			</footer>
			<CornerActions leftOpen={leftSidebar.open} rightOpen={rightSidebar.open} onToggleLeft={leftSidebar.toggle} onToggleRight={rightSidebar.toggle} />
		</div>
	);
}
