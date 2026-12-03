#!/bin/sh
# 以 root 启动：先把缓存目录交给 node，再降权执行业务进程。
# 为什么需要它：Dockerfile 里的 chown 只影响镜像层，对已存在的具名卷无效；
# 老版本镜像或手工 docker run -v 创建过的卷可能属主还是 root，此时 node 用户
# 写不了 .part 文件，缓存命中率会永远是 0 且只在运行时静默降级。
set -eu

CACHE_DIR="${ACCEL_CACHE_DIR:-/data/cache}"
mkdir -p "$CACHE_DIR"
chown -R node:node "$(dirname "$CACHE_DIR")" 2>/dev/null || true
chown -R node:node "$CACHE_DIR" 2>/dev/null || true

# 已经以非 root 启动时（例如 --user 覆盖），没有权限就不做校正，直接运行
if [ "$(id -u)" = "0" ]; then
	exec su-exec node "$@"
fi
exec "$@"
