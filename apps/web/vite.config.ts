import { fileURLToPath } from "node:url";
import path from "node:path";
import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";

/** 仓库根目录：.env 与 pnpm workspace 都在这一层。按配置文件位置解析，不依赖进程 cwd */
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const defaultProxyTarget = "http://localhost:5180";

/** 每次返回新对象：http-proxy 可能改写 options，复用同一对象有隐患 */
const proxyOptions = (target: string) => ({ target, changeOrigin: true });

/** /api、/oauth（知识库 OAuth 网关根路径）、/dav（WebDAV 挂载）开发/预览都要走代理 */
const createProxy = (target: string) => ({
  "/api": proxyOptions(target),
  "/oauth": proxyOptions(target),
  "/dav": proxyOptions(target),
});

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, repoRoot, "");
  const proxyTarget = env.API_PROXY_TARGET || defaultProxyTarget;

  return {
    envDir: repoRoot,
    plugins: [react()],
    server: {
      port: 5174,
      strictPort: true,
      proxy: createProxy(proxyTarget),
    },
    preview: {
      port: 5174,
      proxy: createProxy(proxyTarget),
    },
    build: {
      outDir: "dist",
    },
  };
});
