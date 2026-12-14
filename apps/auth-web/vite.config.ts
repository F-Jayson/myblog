import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

/**
 * 认证前端统一走 apps/auth-api（默认 127.0.0.1:5980）。
 * 这里不读 process.env，避免 tsconfig 未引入 @types/node 时 type-check 报错；
 * 需要改地址时直接改这个常量或使用 vite 的 mode 文件。
 */
const AUTH_API_TARGET = "http://127.0.0.1:5980";

/** 每次返回新对象：http-proxy 可能改写 options，复用同一对象会有隐性污染。 */
const proxyOptions = (target: string) => ({ target, changeOrigin: true });

const createProxy = (target: string) => ({
  "/api": proxyOptions(target),
  "/realms": proxyOptions(target),
});

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5176,
    strictPort: true,
    proxy: createProxy(AUTH_API_TARGET),
  },
  preview: {
    port: 5176,
    proxy: createProxy(AUTH_API_TARGET),
  },
  build: {
    outDir: "dist",
  },
});
