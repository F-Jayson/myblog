import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { api } from "./api";
import type { AuthConfig, AuthUser } from "./types";

type AuthContextValue = {
	user: AuthUser | null;
	loading: boolean;
	config: AuthConfig;
	refresh: () => Promise<void>;
	setUser: (user: AuthUser | null) => void;
	logout: () => Promise<void>;
};

const defaultConfig: AuthConfig = {
	avatarEndpoint: "https://blog.fjayson.com/api/auth/oidc/avatars",
	uploadEnabled: true,
	registerEnabled: true,
	passwordMinLength: 8,
	passwordResetEnabled: true,
	mailEnabled: false,
};

const AuthContext = createContext<AuthContextValue>({
	user: null,
	loading: true,
	config: defaultConfig,
	refresh: async () => undefined,
	setUser: () => undefined,
	logout: async () => undefined,
});

export function AuthProvider({ children }: { children: ReactNode }) {
	const [user, setUser] = useState<AuthUser | null>(null);
	const [loading, setLoading] = useState(true);
	const [config, setConfig] = useState<AuthConfig>(defaultConfig);
	// 组件卸载后不再 setState，避免开发环境 StrictMode 双挂载时的告警
	const mountedRef = useRef(true);

	useEffect(() => {
		mountedRef.current = true;
		return () => {
			mountedRef.current = false;
		};
	}, []);

	const refresh = useCallback(async () => {
		try {
			const result = await api.session();
			if (mountedRef.current) setUser(result.user);
		} catch {
			if (mountedRef.current) setUser(null);
		} finally {
			if (mountedRef.current) setLoading(false);
		}
	}, []);

	useEffect(() => {
		void refresh();
		// 配置只在启动时拉一次；失败也继续用默认值，不阻塞页面
		api.config()
			.then((result) => {
				if (mountedRef.current) setConfig(result);
			})
			.catch(() => undefined);
	}, [refresh]);

	const logout = useCallback(async () => {
		try {
			await api.logout();
		} catch {
			// 会话可能已过期，仍然把本地状态清掉
		} finally {
			if (mountedRef.current) setUser(null);
		}
	}, []);

	const value = useMemo<AuthContextValue>(() => ({ user, loading, config, refresh, setUser, logout }), [config, loading, logout, refresh, user]);

	return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
	return useContext(AuthContext);
}
