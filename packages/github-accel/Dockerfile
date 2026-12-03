# 多阶段构建：构建阶段装 devDependencies 只是为了 tsc，运行阶段只带 dist，镜像里没有依赖树。
FROM node:22-alpine AS build
WORKDIR /app
# 先只拷 package.json，依赖层可被缓存；改代码不会触发重装。
COPY package.json ./
# 构建阶段只需要 tsc 与 @types/node，两个都钉成精确版本（与 pnpm-lock.yaml 的解析结果一致）。
# 不装 package.json 里的 ^ 范围依赖：--no-cache 重建时上游发版会让产物跟着变。
# 升级 TypeScript 时同步改这里与 pnpm-lock.yaml，否则本地能编、镜像编不过。
RUN npm install --no-audit --no-fund --loglevel=error --no-save typescript@5.8.3 @types/node@22.20.1
COPY tsconfig.json ./
COPY src ./src
RUN ./node_modules/.bin/tsc -p tsconfig.json

FROM node:22-alpine AS runtime
ENV NODE_ENV=production \
	ACCEL_HOST=0.0.0.0 \
	ACCEL_PORT=8787 \
	ACCEL_CACHE_DIR=/data/cache
WORKDIR /app
# su-exec 是 entrypoint 降权用的（alpine 没有 gosu），只加这一个包
RUN apk add --no-cache su-exec
# 缓存目录必须属于运行用户：否则 node 用户写不了 .part，命中率永远是 0。
RUN mkdir -p /data/cache && chown -R node:node /data
COPY --from=build /app/dist ./dist
COPY package.json ./
COPY --chmod=0755 docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh
# 非 root 运行：这个服务会把公网流量转成对 GitHub 的请求，逃逸面越小越好。
# 但 chown 只在构建时生效：accel-cache 卷若早先被 root 建过，node 用户仍然写不了 .part，
# 缓存会静默失效。entrypoint 以 root 校正一次属主再降权到 node。
USER root
ENTRYPOINT ["/usr/local/bin/docker-entrypoint.sh"]
EXPOSE 8787
VOLUME ["/data/cache"]
# 健康检查直接打本机 /api/health：主站也是靠这个接口判断节点是否可达。
# 用 JSON 数组形式省掉一层 /bin/sh，并给 fetch 加超时：否则服务假死时只能等
# Docker 的 --timeout 杀掉进程，拿不到任何区分信息。
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
	CMD ["node", "-e", "fetch('http://127.0.0.1:' + (process.env.ACCEL_PORT || '8787') + '/api/health', { signal: AbortSignal.timeout(4000) }).then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"]
CMD ["node", "dist/server.js"]
