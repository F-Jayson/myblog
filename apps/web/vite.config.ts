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

/**
 * [P1-7] 手工分包：只切“体积大且生命周期稳定”的三组，不按包逐个拆，
 * 避免制造大量小请求（HTTP/1.1 与慢网络下请求数是实打实的成本）。
 * - vendor-react：入口与所有路由共用，改业务代码不会让它失效
 * - vendor-markdown：marked + dompurify，MarkdownContent 与评论共用
 * - vendor-editor：md-editor-v3 会拉进 Vue 3 运行时 + CodeMirror，只由 MdEditorBridge 等
 *   动态 import 使用，首屏不加载。注意这里的分组一旦成立，Vite 的 __vitePreload 助手会被
 * Rollup 放进这个 chunk；入口为了做动态 import 要静态 import 助手，index.html 就会把整个
 * 编辑器 chunk 一起 modulepreload 到首屏（实测 1979KB + 70KB CSS），分包等于白做。
 * 因此下面显式把 preload 助手钉到入口已有的 vendor-react 里，切断这条静态边。
 */
const PRELOAD_HELPER = /[\\/]?vite[\\/][^\\/]*preload-helper/;

const vendorChunkGroups: ReadonlyArray<readonly [string, RegExp]> = [
  ["vendor-react", /[\\/]node_modules[\\/](react|react-dom|scheduler|react-router|react-router-dom|@remix-run[\\/]router)[\\/]/],
  ["vendor-editor", /[\\/]node_modules[\\/](vue|@vue|md-editor-v3|codemirror|@codemirror|@lezer|markdown-it|@vavt|xss|medium-zoom|@lucide[\\/]vue)[\\/]/],
  ["vendor-markdown", /[\\/]node_modules[\\/](marked|dompurify)[\\/]/],
];

function manualChunks(id: string): string | undefined {
  if (PRELOAD_HELPER.test(id)) return "vendor-react";
  for (const [name, pattern] of vendorChunkGroups) {
    if (pattern.test(id)) return name;
  }
  return undefined;
}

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
      rollupOptions: {
        output: { manualChunks },
      },
    },
  };
});
