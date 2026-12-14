import { KeyRound } from "lucide-react";
import { Link, Navigate, Route, Routes } from "react-router-dom";
import { AuthProvider } from "./auth";
import { Shell } from "./Shell";
import { AccountPage } from "./pages/AccountPage";
import { AdminPage } from "./pages/AdminPage";
import { ForgotPasswordPage } from "./pages/ForgotPasswordPage";
import { LoginPage } from "./pages/LoginPage";
import { RegisterPage } from "./pages/RegisterPage";

function NotFoundPage() {
	return (
		<section className="card content-card auth-card">
			<div className="auth-empty">
				<KeyRound size={26} />
				<strong>页面不存在</strong>
				<span>这个地址没有对应的页面。</span>
				<Link to="/login" className="auth-secondary" style={{ marginTop: ".4rem" }}>
					前往登录
				</Link>
			</div>
		</section>
	);
}

export default function App() {
	return (
		<AuthProvider>
			<Routes>
				<Route element={<Shell />}>
					<Route index element={<Navigate to="/login" replace />} />
					<Route path="/login" element={<LoginPage />} />
					<Route path="/register" element={<RegisterPage />} />
					<Route path="/forgot-password" element={<ForgotPasswordPage />} />
					<Route path="/account" element={<AccountPage />} />
					<Route path="/admin" element={<AdminPage />} />
					{/* 旧 Keycloak 书签兼容：/realms/fjayson/account/... 一律落到 /account */}
					<Route path="/realms/:realm/account/*" element={<Navigate to="/account" replace />} />
					<Route path="/realms/:realm" element={<Navigate to="/account" replace />} />
					<Route path="*" element={<NotFoundPage />} />
				</Route>
			</Routes>
		</AuthProvider>
	);
}
