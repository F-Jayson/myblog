#!/usr/bin/env bash
# 独立预拉取 / 修复在线编译器镜像，适用于已经部署好的服务器：
#   sudo bash deploy/pull-compiler-images.sh
# 可用环境变量：
#   APP_DIR=/var/www/jayson-blog
#   COMPILER_IMAGE_MIRROR_PREFIX=docker.m.daocloud.io
set -Eeuo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# 共用库缺失时 source 会在 set -e 下直接退出，且不给出可读原因。
if [[ ! -f "${SCRIPT_DIR}/compiler-images.sh" ]]; then
  echo "缺少 ${SCRIPT_DIR}/compiler-images.sh，无法准备编译器镜像。" >&2
  exit 1
fi
# shellcheck source=deploy/compiler-images.sh
source "${SCRIPT_DIR}/compiler-images.sh"

APP_DIR="${APP_DIR:-/var/www/jayson-blog}"
# 相对路径、尾随斜杠和符号链接都会让下面的 -d 判断指向意料之外的目录，
# 后续读 compiler.ts 与 docker 操作会跑到别处。这里先收敛成规范绝对路径。
if [[ "${APP_DIR}" != /* || "${APP_DIR}" == */ || "${APP_DIR}" == *..* ]]; then
  die "APP_DIR 必须是规范的绝对路径（不能是相对路径、不以 / 结尾、不含 ..）：${APP_DIR}"
fi
if [[ -L "${APP_DIR}" ]]; then
  die "APP_DIR 是符号链接，拒绝使用：${APP_DIR}"
fi
[[ -d "${APP_DIR}" ]] || die "部署目录不存在：${APP_DIR}"

# 权限不足时 docker info 也会失败，若直接下沉到 ensure_compiler_images 就会被
# 报告成「Docker daemon 未就绪」，把人引向错误的排查方向。
command -v docker >/dev/null 2>&1 || die "缺少 Docker，无法准备在线编译器镜像。"
if ! docker info >/dev/null 2>&1; then
  if [[ ${EUID} -ne 0 ]]; then
    die "无法访问 Docker daemon（当前非 root）。请用 sudo 运行本脚本，或把当前用户加入 docker 组。"
  fi
  die "Docker daemon 未就绪，无法准备在线编译器镜像。"
fi

ensure_compiler_images "${APP_DIR}"
