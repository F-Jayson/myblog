#!/usr/bin/env bash
set -Eeuo pipefail

# Jayson's Blog production deployment manager for Debian/Ubuntu.
# Repository updates never run git clean or a destructive reset, so application
# secrets, uploads and other untracked persistent data remain intact.

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
# 编译器镜像的拉取与镜像站回退逻辑，见 deploy/compiler-images.sh。
# shellcheck source=deploy/compiler-images.sh
source "${SCRIPT_DIR}/compiler-images.sh"
CONFIG_DIR="/etc/jayson-blog"
CONFIG_FILE="${CONFIG_DIR}/deploy.env"
LOCK_DIR="/var/lock/jayson-blog"
LOCK_FILE="${LOCK_DIR}/deploy.lock"
SYSTEMD_UNIT="jayson-blog.service"
PNPM_VERSION="11.22.0"
BOOTSTRAP_ADMIN_HASH_PREFIX='scrypt$firefly-default$'

log() { printf '[%s] %s\n' "$(date '+%F %T')" "$*"; }
info() { log "INFO: $*"; }
warn() { log "WARN: $*" >&2; }
error() { log "ERROR: $*" >&2; }
die() { error "$*"; exit 1; }

APP_DIR=""
REPO_URL=""
BRANCH="main"
DOMAIN=""
FILES_DOMAIN=""
SERVE_HTTP_ORIGIN="false"
API_PORT="5180"
APP_USER="jayson"
NODE_MAJOR="22"
NGINX_SITE="jayson-blog"
DB_MODE="local"
MYSQL_HOST="127.0.0.1"
MYSQL_PORT="3306"
MYSQL_DATABASE="jayson_blog"
MYSQL_USER="jayson"
SSL_EMAIL=""
PUBLIC_SCHEME="http"
DB_PASSWORD=""
MYSQL_ROOT_PASSWORD=""
RUN_SEED="false"
ENABLE_SSL="false"
ADMIN_PASSWORD=""
MENU_COMMAND=""
LOCK_ACQUIRED="false"
# 备份目录与保留份数可通过 /etc/jayson-blog/deploy.env 覆盖。
BACKUP_DIR=""
BACKUP_KEEP=7
BACKUP_DIR_DEFAULT="/var/backups/jayson-blog"
# 更新快照目录：回滚只读取其中的文件，不依赖内存状态。
UPDATE_STATE_DIR=""
DB_BACKUP_FILE=""

DEFAULT_REPO_URL="$(git -C "${REPO_ROOT}" config --get remote.origin.url 2>/dev/null || true)"
DEFAULT_REPO_URL="${DEFAULT_REPO_URL:-https://github.com/example/jayson-blog.git}"
DEFAULT_BRANCH="$(git -C "${REPO_ROOT}" rev-parse --abbrev-ref HEAD 2>/dev/null || echo main)"

SECRET_TEMP_FILES=()
cleanup_secret_files() {
  local file
  for file in "${SECRET_TEMP_FILES[@]:-}"; do
    if [[ -n "${file}" ]]; then
      rm -f -- "${file}"
    fi
  done
  return 0
}
trap cleanup_secret_files EXIT
trap 'error "操作失败（第 ${LINENO} 行）。"' ERR

ensure_root() {
  if [[ "$(id -u)" -eq 0 ]]; then
    return
  fi
  command -v sudo >/dev/null 2>&1 || die "请使用 root 或安装 sudo 后运行。"
  # [137] 不用 sudo -E：保留 BASH_ENV/PATH/NODE_OPTIONS 等调用方环境等于把
  # root 代码执行入口交给普通用户。配置一律来自 /etc/jayson-blog/deploy.env。
  exec sudo bash "$0" "$@"
}

acquire_lock() {
  [[ "${LOCK_ACQUIRED}" == true ]] && return
  if ! command -v flock >/dev/null 2>&1; then
    info "缺少 flock，正在自动安装 util-linux。"
    require_supported_os
    export DEBIAN_FRONTEND=noninteractive
    apt-get update
    apt-get install -y --no-install-recommends util-linux
    command -v flock >/dev/null 2>&1 || die "util-linux 安装后仍找不到 flock。"
  fi
  if ! mkdir -m 700 -- "${LOCK_DIR}" 2>/dev/null; then
    [[ -d "${LOCK_DIR}" && ! -L "${LOCK_DIR}" ]] || die "部署锁目录不安全：${LOCK_DIR}"
    [[ "$(stat -c '%u' -- "${LOCK_DIR}")" == 0 ]] || die "部署锁目录不属于 root：${LOCK_DIR}"
    chmod 700 -- "${LOCK_DIR}"
  fi
  exec 9>"${LOCK_FILE}"
  flock -n 9 || die "已有另一个部署操作正在运行。"
  LOCK_ACQUIRED=true
}

read_env_value() {
  local file="$1" key="$2" line value
  [[ -f "${file}" ]] || return 0
  while IFS= read -r line || [[ -n "${line}" ]]; do
    [[ "${line}" == "${key}="* ]] || continue
    value="${line#*=}"
    if [[ "${value}" == \"* && "${value}" == *\" ]]; then
      value="${value:1:${#value}-2}"
    fi
    printf '%s' "${value}"
    return 0
  done < "${file}"
}

load_config() {
  [[ -f "${CONFIG_FILE}" ]] || return 0
  local key value
  while IFS='=' read -r key value || [[ -n "${key}" ]]; do
    [[ "${key}" =~ ^[A-Z0-9_]+$ ]] || continue
    case "${key}" in
      APP_DIR|REPO_URL|BRANCH|DOMAIN|FILES_DOMAIN|SERVE_HTTP_ORIGIN|API_PORT|APP_USER|NODE_MAJOR|NGINX_SITE|DB_MODE|MYSQL_HOST|MYSQL_PORT|MYSQL_DATABASE|MYSQL_USER|SSL_EMAIL|PUBLIC_SCHEME|BACKUP_DIR|BACKUP_KEEP)
        printf -v "${key}" '%s' "${value}" ;;
    esac
  done < "${CONFIG_FILE}"
}

valid_port() { [[ "$1" =~ ^[0-9]+$ ]] && ((10#$1 >= 1 && 10#$1 <= 65535)); }
valid_id() { [[ "$1" =~ ^[A-Za-z_][A-Za-z0-9_-]*$ ]]; }
valid_db_id() { [[ "$1" =~ ^[A-Za-z0-9_]+$ ]]; }
valid_mysql_user() { [[ "$1" =~ ^[A-Za-z0-9_][A-Za-z0-9_.@-]{0,127}$ ]]; }
valid_node() { [[ "$1" == 22 ]]; }
valid_branch() {
  [[ "$1" != -* && "$1" =~ ^[A-Za-z0-9._/-]+$ ]] || return 1
  ! command -v git >/dev/null 2>&1 || git check-ref-format --branch "$1" >/dev/null 2>&1
}
valid_domain() { [[ "$1" =~ ^([A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,63}$ ]]; }
valid_email() {
  [[ "$1" =~ ^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$ ]] || return 1
  [[ "$1" != *';'* && "$1" != *'#'* && "$1" != *'{'* && "$1" != *'}'* ]]
}
valid_host() { [[ "$1" =~ ^[A-Za-z0-9][A-Za-z0-9._:-]*$ ]] && [[ "$1" != *[[:space:]]* ]]; }
valid_repo() {
  [[ -n "$1" && "$1" != -* && "$1" != *$'\n'* && "$1" != *';'* && "$1" != *'#'* && "$1" != *'{'* && "$1" != *'}'* && "$1" != *[[:space:]]* ]]
}
valid_app_dir() {
  local path="$1" resolved
  [[ "${path}" =~ ^/[A-Za-z0-9._/-]+$ && "${path}" != */ && "${path}" != *..* ]] || return 1
  resolved="$(readlink -m -- "${path}")"
  case "${resolved}" in /var/www/*|/srv/*|/opt/*) ;; *) return 1 ;; esac
  case "${resolved}" in /var/www|/srv|/opt|/etc|/usr|/var|/) return 1 ;; esac
}
valid_secret() {
  [[ "$1" != *[[:cntrl:]]* && ${#1} -ge 8 && ${#1} -le 256 ]]
}
valid_local_secret() {
  valid_secret "$1" && [[ "$1" =~ ^[A-Za-z0-9_!%+=,@:./-]+$ ]]
}
valid_admin_password() {
  [[ "$1" != *$'\n'* && "$1" != *$'\r'* && ${#1} -ge 12 && ${#1} -le 128 ]]
}
valid_database_secret() {
  if [[ "${DB_MODE}" == local ]]; then
    valid_local_secret "$1"
  else
    # 云库密码会拼进 prepare_database 的 SQL，必须排除引号与反斜杠，防止 SQL 注入
    valid_secret "$1" && [[ "$1" != *"'"* && "$1" != *'"'* && "$1" != *'\'* ]]
  fi
}

prompt() {
  local name="$1" label="$2" default="${3-}" value
  if [[ -n "${default}" ]]; then
    read -r -p "${label} [${default}]: " value
    value="${value:-${default}}"
  else
    read -r -p "${label}: " value
  fi
  printf -v "${name}" '%s' "${value}"
}

prompt_secret() {
  local name="$1" label="$2" default="${3-}" value
  if [[ -n "${default}" ]]; then
    read -r -s -p "${label} [留空沿用当前值]: " value
  else
    read -r -s -p "${label}: " value
  fi
  printf '\n' >&2
  printf -v "${name}" '%s' "${value:-${default}}"
}

yes_no() {
  local name="$1" label="$2" default="${3:-n}" value hint='y/N'
  [[ "${default}" == y || "${default}" == true ]] && hint='Y/n'
  read -r -p "${label} [${hint}]: " value
  value="${value:-${default}}"
  case "${value,,}" in
    y|yes|true|是) printf -v "${name}" '%s' true ;;
    *) printf -v "${name}" '%s' false ;;
  esac
}

prompt_validated() {
  local name="$1" label="$2" default="$3" validator="$4" value
  while true; do
    prompt value "${label}" "${default}"
    if "${validator}" "${value}"; then
      printf -v "${name}" '%s' "${value}"
      return
    fi
    warn "输入无效，请重试。"
  done
}

random_secret() {
  if command -v openssl >/dev/null 2>&1; then
    openssl rand -hex 24
  else
    od -An -N24 -tx1 /dev/urandom | tr -d ' \n'
  fi
}

write_config() {
  normalize_files_domain
  mkdir -p "${CONFIG_DIR}"
  chmod 700 "${CONFIG_DIR}"
  local tmp
  tmp="$(mktemp "${CONFIG_DIR}/deploy.env.XXXXXX")"
  SECRET_TEMP_FILES+=("${tmp}")
  chmod 600 "${tmp}"
  {
    printf '# Jayson blog deployment settings; passwords are intentionally excluded\n'
    printf 'APP_DIR=%s\n' "${APP_DIR}"
    printf 'REPO_URL=%s\n' "${REPO_URL}"
    printf 'BRANCH=%s\n' "${BRANCH}"
    printf 'DOMAIN=%s\n' "${DOMAIN}"
    printf 'FILES_DOMAIN=%s\n' "${FILES_DOMAIN}"
    printf 'SERVE_HTTP_ORIGIN=%s\n' "${SERVE_HTTP_ORIGIN}"
    printf 'API_PORT=%s\n' "${API_PORT}"
    printf 'APP_USER=%s\n' "${APP_USER}"
    printf 'NODE_MAJOR=%s\n' "${NODE_MAJOR}"
    printf 'NGINX_SITE=%s\n' "${NGINX_SITE}"
    printf 'DB_MODE=%s\n' "${DB_MODE}"
    printf 'MYSQL_HOST=%s\n' "${MYSQL_HOST}"
    printf 'MYSQL_PORT=%s\n' "${MYSQL_PORT}"
    printf 'MYSQL_DATABASE=%s\n' "${MYSQL_DATABASE}"
    printf 'MYSQL_USER=%s\n' "${MYSQL_USER}"
    printf 'SSL_EMAIL=%s\n' "${SSL_EMAIL}"
    printf 'PUBLIC_SCHEME=%s\n' "${PUBLIC_SCHEME}"
    printf 'BACKUP_DIR=%s\n' "${BACKUP_DIR}"
    printf 'BACKUP_KEEP=%s\n' "${BACKUP_KEEP}"
  } > "${tmp}"
  mv -f "${tmp}" "${CONFIG_FILE}"
  chmod 600 "${CONFIG_FILE}"
}

validate_loaded_config() {
  [[ -f "${CONFIG_FILE}" ]] || die "尚未找到 ${CONFIG_FILE}，请先执行首次部署或配置向导。"
  valid_app_dir "${APP_DIR}" || die "配置中的 APP_DIR 无效。"
  valid_repo "${REPO_URL}" || die "配置中的 REPO_URL 无效。"
  valid_branch "${BRANCH}" || die "配置中的 Git 分支无效。"
  valid_domain "${DOMAIN}" || die "配置中的域名无效。"
  [[ "${SERVE_HTTP_ORIGIN}" == true || "${SERVE_HTTP_ORIGIN}" == false ]] || die "配置中的 SERVE_HTTP_ORIGIN 只能是 true 或 false。"
  valid_port "${API_PORT}" || die "配置中的 API 端口无效。"
  valid_id "${APP_USER}" || die "配置中的服务用户无效。"
  valid_node "${NODE_MAJOR}" || die "配置中的 Node.js 版本无效。"
  valid_id "${NGINX_SITE}" || die "配置中的 Nginx 站点名无效。"
  [[ "${DB_MODE}" == local || "${DB_MODE}" == cloud ]] || die "配置中的数据库模式无效。"
  valid_host "${MYSQL_HOST}" || die "配置中的数据库主机无效。"
  valid_port "${MYSQL_PORT}" || die "配置中的数据库端口无效。"
  valid_db_id "${MYSQL_DATABASE}" || die "配置中的数据库名无效。"
  valid_mysql_user "${MYSQL_USER}" || die "配置中的数据库用户无效。"
  [[ "${PUBLIC_SCHEME}" == http || "${PUBLIC_SCHEME}" == https ]] || die "配置中的协议无效。"
}

load_existing_password() {
  [[ -z "${DB_PASSWORD}" ]] || return 0
  local encoded="" decoded=""
  encoded="$(read_env_value "${APP_DIR}/.env" MYSQL_PASSWORD_BASE64)"
  if [[ -n "${encoded}" ]]; then
    command -v base64 >/dev/null 2>&1 || die "无法读取数据库密码：系统缺少 base64。"
    if ! decoded="$(printf '%s' "${encoded}" | base64 --decode 2>/dev/null)"; then
      die "应用 .env 中的 MYSQL_PASSWORD_BASE64 无效。"
    fi
    [[ "$(printf '%s' "${decoded}" | base64 | tr -d '\n')" == "${encoded}" ]] || die "应用 .env 中的 MYSQL_PASSWORD_BASE64 无效。"
    DB_PASSWORD="${decoded}"
    return
  fi
  DB_PASSWORD="$(read_env_value "${APP_DIR}/.env" MYSQL_PASSWORD)"
}

collect_database_settings() {
  local use_cloud
  yes_no use_cloud "是否使用云数据库（选择否将安装本地 MySQL）" "$([[ "${DB_MODE}" == cloud ]] && echo y || echo n)"
  if [[ "${use_cloud}" == true ]]; then
    DB_MODE=cloud
    prompt_validated MYSQL_HOST "云数据库主机" "${MYSQL_HOST:-db.example.com}" valid_host
    prompt_validated MYSQL_PORT "云数据库端口" "${MYSQL_PORT:-3306}" valid_port
    prompt_validated MYSQL_DATABASE "云数据库名" "${MYSQL_DATABASE:-jayson_blog}" valid_db_id
    prompt_validated MYSQL_USER "云数据库用户" "${MYSQL_USER:-jayson}" valid_mysql_user
    load_existing_password
    prompt_secret DB_PASSWORD "云数据库密码" "${DB_PASSWORD:-}"
    # [140] 云库密码会拼进 SQL：在输入时就按写入 .env 的同一规则校验，
    # 避免装完依赖、验完数据库后才失败。
    valid_database_secret "${DB_PASSWORD}" || die "云数据库密码须为 8-256 位，且不能包含控制字符、单引号、双引号或反斜杠。"
  else
    DB_MODE=local
    MYSQL_HOST=127.0.0.1
    MYSQL_PORT=3306
    info "本地数据库使用仅在回环地址开放的 3306 端口。"
    prompt_validated MYSQL_DATABASE "应用数据库名" "${MYSQL_DATABASE:-jayson_blog}" valid_db_id
    prompt_validated MYSQL_USER "应用数据库用户" "${MYSQL_USER:-jayson}" valid_mysql_user
    load_existing_password
    prompt_secret DB_PASSWORD "应用数据库密码（留空自动生成）" "${DB_PASSWORD:-}"
    [[ -n "${DB_PASSWORD}" ]] || DB_PASSWORD="$(random_secret)"
    valid_local_secret "${DB_PASSWORD}" || die "本地数据库密码须为 8-256 位，并仅使用字母、数字和 _!%+=,@:./-。"
    prompt_secret MYSQL_ROOT_PASSWORD "MySQL root 密码（socket 登录可留空）" ""
    [[ -z "${MYSQL_ROOT_PASSWORD}" ]] || valid_secret "${MYSQL_ROOT_PASSWORD}" || die "MySQL root 密码须为 8-256 位，且不能包含控制字符。"
  fi
}

collect_settings() {
  load_config
  prompt_validated APP_DIR "部署目录" "${APP_DIR:-/var/www/jayson-blog}" valid_app_dir
  prompt_validated REPO_URL "Git 仓库地址" "${REPO_URL:-${DEFAULT_REPO_URL}}" valid_repo
  prompt_validated BRANCH "Git 分支" "${BRANCH:-${DEFAULT_BRANCH}}" valid_branch
  prompt_validated DOMAIN "站点域名（不含协议和路径）" "${DOMAIN:-blog.example.com}" valid_domain
  prompt_validated API_PORT "API 监听端口" "${API_PORT:-5180}" valid_port
  prompt_validated APP_USER "服务运行用户" "${APP_USER:-jayson}" valid_id
  NODE_MAJOR=22
  prompt_validated NGINX_SITE "Nginx 站点名" "${NGINX_SITE:-jayson-blog}" valid_id
  prompt SSL_EMAIL "Let's Encrypt 通知邮箱（可留空，之后用 ssl 命令配置）" "${SSL_EMAIL:-}"
  [[ -z "${SSL_EMAIL}" ]] || valid_email "${SSL_EMAIL}" || die "邮箱格式无效。"
  collect_database_settings
}

show_summary() {
  printf '\n部署摘要\n'
  printf '  目录: %s\n  仓库: %s\n  分支: %s\n' "${APP_DIR}" "${REPO_URL}" "${BRANCH}"
  printf '  域名: %s\n  API 端口: %s\n  服务用户: %s\n' "${DOMAIN}" "${API_PORT}" "${APP_USER}"
  printf '  Node.js: %s\n  数据库模式: %s\n' "${NODE_MAJOR}" "${DB_MODE}"
  printf '  数据库: %s:%s/%s（密码已设置，不显示）\n' "${MYSQL_HOST}" "${MYSQL_PORT}" "${MYSQL_DATABASE}"
  [[ -n "${SSL_EMAIL}" ]] && printf '  SSL 邮箱: %s\n' "${SSL_EMAIL}"
  printf '\n'
}

confirm_action() {
  local confirmed
  yes_no confirmed "确认执行以上操作" y
  [[ "${confirmed}" == true ]]
}

require_supported_os() {
  [[ -r /etc/os-release ]] || die "仅支持 Debian/Ubuntu systemd 服务器。"
  # shellcheck disable=SC1091
  if ! source /etc/os-release; then
    die "无法解析 /etc/os-release，文件可能已损坏。"
  fi
  case "${ID:-}:${ID_LIKE:-}" in
    debian:*|ubuntu:*|*:debian*) ;;
    *) die "当前系统不受支持，仅支持 Debian/Ubuntu。" ;;
  esac
  command -v systemctl >/dev/null 2>&1 || die "当前系统未使用 systemd。"
  command -v apt-get >/dev/null 2>&1 || die "当前系统缺少 apt-get。"
}

install_base_dependencies() {
  require_supported_os
  local packages=(ca-certificates curl git gnupg nginx openssl build-essential default-mysql-client util-linux)
  if ! command -v docker >/dev/null 2>&1; then
    packages+=(docker.io)
  fi
  if [[ "${DB_MODE}" == local ]]; then
    packages+=(default-mysql-server)
  fi
  info "安装系统依赖。"
  export DEBIAN_FRONTEND=noninteractive
  apt-get update
  apt-get install -y --no-install-recommends "${packages[@]}"
}

install_node_pnpm() {
  local current_major=""
  if command -v node >/dev/null 2>&1; then
    current_major="$(node --version | sed -E 's/^v([0-9]+).*/\1/')"
  fi
  if [[ "${current_major}" != "${NODE_MAJOR}" ]]; then
    local setup_script
    setup_script="$(mktemp /tmp/jayson-nodesource.XXXXXX)"
    SECRET_TEMP_FILES+=("${setup_script}")
    info "安装 Node.js ${NODE_MAJOR}.x。"
    curl --proto '=https' --tlsv1.2 -fsSL "https://deb.nodesource.com/setup_${NODE_MAJOR}.x" -o "${setup_script}"
    bash "${setup_script}"
    apt-get install -y --no-install-recommends nodejs
  fi
  [[ "$(node --version)" == v"${NODE_MAJOR}".* ]] || die "Node.js ${NODE_MAJOR}.x 安装验证失败。"

  export COREPACK_ENABLE_DOWNLOAD_PROMPT=0
  export COREPACK_DEFAULT_TO_LATEST=0
  export COREPACK_ENABLE_AUTO_PIN=0
  if command -v corepack >/dev/null 2>&1; then
    corepack enable
    if ! corepack install -g "pnpm@${PNPM_VERSION}" >/dev/null 2>&1; then
      corepack prepare "pnpm@${PNPM_VERSION}" --activate
    fi
  else
    npm install --global "pnpm@${PNPM_VERSION}"
  fi
  hash -r
  command -v pnpm >/dev/null 2>&1 || die "pnpm 安装失败。"
  local current_pnpm
  current_pnpm="$(pnpm --version)"
  if [[ "${current_pnpm}" != "${PNPM_VERSION}" ]]; then
    npm install --global "pnpm@${PNPM_VERSION}"
    hash -r
    current_pnpm="$(pnpm --version)"
  fi
  [[ "${current_pnpm}" == "${PNPM_VERSION}" ]] || die "需要 pnpm ${PNPM_VERSION}，当前为 ${current_pnpm}。"
}

ensure_service_user() {
  if ! id "${APP_USER}" >/dev/null 2>&1; then
    info "创建服务用户 ${APP_USER}。"
    useradd --system --create-home --home-dir "/var/lib/jayson-blog" --shell /usr/sbin/nologin "${APP_USER}"
  fi
  [[ "$(id -u "${APP_USER}")" -ne 0 ]] || die "服务用户不能拥有 root 权限。"
}

ensure_compiler_runtime() {
  command -v docker >/dev/null 2>&1 || die "缺少 Docker，无法部署在线编译器。"
  systemctl enable --now docker
  docker info >/dev/null 2>&1 || die "Docker daemon 未就绪，无法部署在线编译器。"
  getent group docker >/dev/null 2>&1 || groupadd --system docker
  usermod -aG docker "${APP_USER}"
  info "准备在线编译器 Docker 沙箱镜像。"
  # 镜像清单直接从同步后的 compiler.ts 读取；直连失败时自动走镜像站并 retag。
  ensure_compiler_images "${APP_DIR}"
}

ensure_repository() {
  local parent
  parent="$(dirname "${APP_DIR}")"
  mkdir -p "${parent}"

  if [[ ! -e "${APP_DIR}" ]]; then
    clone_repository_atomically "${parent}"
    return
  fi

  [[ -d "${APP_DIR}" ]] || die "部署路径存在但不是目录：${APP_DIR}"
  if [[ ! -d "${APP_DIR}/.git" ]]; then
    if [[ -n "$(find "${APP_DIR}" -mindepth 1 -maxdepth 1 -print -quit)" ]]; then
      die "部署目录非空且不是 Git 仓库，不会覆盖：${APP_DIR}"
    fi
    rmdir -- "${APP_DIR}"
    clone_repository_atomically "${parent}"
    return
  fi
  safe_git_sync
}

clone_repository_atomically() {
  local parent="$1" staging_root staging_repo
  staging_root="$(mktemp -d "${parent}/.jayson-blog-clone.XXXXXX")"
  staging_repo="${staging_root}/repository"
  info "先克隆到临时目录，成功后再切换到 ${APP_DIR}。"
  if ! git clone --branch "${BRANCH}" --single-branch -- "${REPO_URL}" "${staging_repo}"; then
    warn "克隆失败；未修改部署目录。可检查后删除临时目录：${staging_root}"
    return 1
  fi
  [[ ! -L "${APP_DIR}" ]] || die "部署路径是符号链接，拒绝使用：${APP_DIR}"
  [[ ! -e "${APP_DIR}" ]] || die "克隆期间部署目录被其他进程创建，拒绝覆盖：${APP_DIR}"
  # 检查与 mv 之间仍可能有人抢先建出目录，此时 mv 会把 staging_repo 挪进该目录，
  # 变成 ${APP_DIR}/repository。mv -T 始终把目标当普通路径，目标已存在就直接失败。
  if ! mv -T -- "${staging_repo}" "${APP_DIR}"; then
    warn "部署目录在克隆期间被占用，已放弃切换；未修改部署目录。可检查后删除临时目录：${staging_root}"
    return 1
  fi
  rmdir -- "${staging_root}"
}

assert_clean_tracked_files() {
  if ! git -C "${APP_DIR}" diff --quiet --ignore-submodules -- || ! git -C "${APP_DIR}" diff --cached --quiet --ignore-submodules --; then
    git -C "${APP_DIR}" status --short >&2 || true
    die "检测到受 Git 跟踪文件的本地修改；为避免覆盖，已中止同步。"
  fi
}

safe_git_sync() {
  [[ -d "${APP_DIR}/.git" ]] || die "部署目录不是 Git 仓库：${APP_DIR}"
  assert_clean_tracked_files

  if git -C "${APP_DIR}" remote get-url origin >/dev/null 2>&1; then
    local current_remote
    current_remote="$(git -C "${APP_DIR}" remote get-url origin)"
    if [[ "${current_remote}" != "${REPO_URL}" ]]; then
      info "按部署配置更新 origin 地址。"
      git -C "${APP_DIR}" remote set-url origin "${REPO_URL}"
    fi
  else
    git -C "${APP_DIR}" remote add origin "${REPO_URL}"
  fi

  info "获取 origin/${BRANCH}。"
  git -C "${APP_DIR}" fetch --prune origin "${BRANCH}"
  git -C "${APP_DIR}" show-ref --verify --quiet "refs/remotes/origin/${BRANCH}" || die "远程分支不存在：origin/${BRANCH}"

  if git -C "${APP_DIR}" show-ref --verify --quiet "refs/heads/${BRANCH}"; then
    git -C "${APP_DIR}" switch "${BRANCH}"
  else
    git -C "${APP_DIR}" switch --track -c "${BRANCH}" "origin/${BRANCH}"
  fi
  assert_clean_tracked_files
  git -C "${APP_DIR}" merge-base --is-ancestor HEAD "origin/${BRANCH}" || die "本地分支包含远程没有的提交或已分叉，拒绝自动覆盖。"
  git -C "${APP_DIR}" merge --ff-only "origin/${BRANCH}"
  [[ "$(git -C "${APP_DIR}" rev-parse HEAD)" == "$(git -C "${APP_DIR}" rev-parse "origin/${BRANCH}")" ]] || die "Git 同步后版本不一致。"
}

make_mysql_defaults_file() {
  local output_var="$1" user="$2" password="$3" host="$4" port="$5" file
  file="$(mktemp /tmp/jayson-mysql.XXXXXX)"
  SECRET_TEMP_FILES+=("${file}")
  chmod 600 "${file}"
  {
    printf '[client]\n'
    printf 'user=%s\n' "$(mysql_option_value "${user}")"
    printf 'password=%s\n' "$(mysql_option_value "${password}")"
    printf 'host=%s\n' "$(mysql_option_value "${host}")"
    printf 'port=%s\n' "$(mysql_option_value "${port}")"
    printf 'protocol=tcp\n'
  } > "${file}"
  printf -v "${output_var}" '%s' "${file}"
}

mysql_option_value() {
  local value="$1"
  value="${value//\\/\\\\}"
  value="${value//\"/\\\"}"
  printf '"%s"' "${value}"
}

mysql_root_sql() {
  local sql="$1" defaults_file=""
  if mysql --protocol=socket -uroot -e 'SELECT 1' >/dev/null 2>&1; then
    printf '%s\n' "${sql}" | mysql --protocol=socket -uroot
    return
  fi
  [[ -n "${MYSQL_ROOT_PASSWORD}" ]] || die "无法通过 MySQL root socket 登录，请在向导中输入 root 密码。"
  make_mysql_defaults_file defaults_file root "${MYSQL_ROOT_PASSWORD}" 127.0.0.1 "${MYSQL_PORT}"
  printf '%s\n' "${sql}" | mysql "--defaults-extra-file=${defaults_file}"
}

prepare_database() {
  if [[ "${DB_MODE}" == local ]]; then
    systemctl enable --now mysql 2>/dev/null || systemctl enable --now mariadb
    local sql
    sql="CREATE DATABASE IF NOT EXISTS \`${MYSQL_DATABASE}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE USER IF NOT EXISTS '${MYSQL_USER}'@'localhost' IDENTIFIED BY '${DB_PASSWORD}';
ALTER USER '${MYSQL_USER}'@'localhost' IDENTIFIED BY '${DB_PASSWORD}';
CREATE USER IF NOT EXISTS '${MYSQL_USER}'@'127.0.0.1' IDENTIFIED BY '${DB_PASSWORD}';
ALTER USER '${MYSQL_USER}'@'127.0.0.1' IDENTIFIED BY '${DB_PASSWORD}';
GRANT ALL PRIVILEGES ON \`${MYSQL_DATABASE}\`.* TO '${MYSQL_USER}'@'localhost';
GRANT ALL PRIVILEGES ON \`${MYSQL_DATABASE}\`.* TO '${MYSQL_USER}'@'127.0.0.1';
FLUSH PRIVILEGES;"
    mysql_root_sql "${sql}"
  fi

  verify_database_connection
}

verify_database_connection() {
  local defaults_file=""
  make_mysql_defaults_file defaults_file "${MYSQL_USER}" "${DB_PASSWORD}" "${MYSQL_HOST}" "${MYSQL_PORT}"
  mysql "--defaults-extra-file=${defaults_file}" --database="${MYSQL_DATABASE}" -e 'SELECT 1' >/dev/null || die "无法连接目标数据库，请检查地址、权限与安全组。"
  info "数据库连接验证通过。"
}

write_application_env() {
  normalize_files_domain
  [[ -d "${APP_DIR}" ]] || die "应用目录不存在。"
  [[ ! -L "${APP_DIR}/.env" ]] || die "拒绝写入符号链接 .env。"
  load_existing_password
  valid_database_secret "${DB_PASSWORD}" || die "应用 .env 中没有可用的数据库密码，请运行 configure。"

  local tmp line key managed password_base64
  tmp="$(mktemp "${APP_DIR}/.env.XXXXXX")"
  SECRET_TEMP_FILES+=("${tmp}")
  chmod 600 "${tmp}"
  managed=' API_HOST API_PORT CLIENT_ORIGIN VITE_API_ORIGIN FILES_PUBLIC_ORIGIN MYSQL_HOST MYSQL_PORT MYSQL_DATABASE MYSQL_USER MYSQL_PASSWORD MYSQL_PASSWORD_BASE64 MYSQL_CONNECTION_LIMIT NODE_ENV COMPILER_WORKDIR COMPILER_DOCKER_BIN COMPILER_DOCKER_NETWORK '
  if [[ -f "${APP_DIR}/.env" ]]; then
    while IFS= read -r line || [[ -n "${line}" ]]; do
      key="${line%%=*}"
      if [[ "${line}" == *=* && "${managed}" == *" ${key} "* ]]; then
        continue
      fi
      printf '%s\n' "${line}" >> "${tmp}"
    done < "${APP_DIR}/.env"
  fi
  password_base64="$(printf '%s' "${DB_PASSWORD}" | base64 | tr -d '\n')"
  {
    printf 'API_HOST=127.0.0.1\n'
    printf 'API_PORT=%s\n' "${API_PORT}"
    printf 'CLIENT_ORIGIN=%s://%s\n' "${PUBLIC_SCHEME}" "${DOMAIN}"
    printf 'VITE_API_ORIGIN=\n'
    if [[ -n "${FILES_DOMAIN}" ]]; then
      printf 'FILES_PUBLIC_ORIGIN=%s\n' "$(files_public_origin)"
    fi
    printf 'MYSQL_HOST=%s\n' "${MYSQL_HOST}"
    printf 'MYSQL_PORT=%s\n' "${MYSQL_PORT}"
    printf 'MYSQL_DATABASE=%s\n' "${MYSQL_DATABASE}"
    printf 'MYSQL_USER=%s\n' "${MYSQL_USER}"
    printf 'MYSQL_PASSWORD_BASE64=%s\n' "${password_base64}"
    printf 'MYSQL_CONNECTION_LIMIT=10\n'
    printf 'COMPILER_WORKDIR=%s/.compiler-work\n' "${APP_DIR}"
    printf 'COMPILER_DOCKER_BIN=docker\n'
    printf 'COMPILER_DOCKER_NETWORK=none\n'
    printf 'NODE_ENV=production\n'
  } >> "${tmp}"
  chown "${APP_USER}:${APP_USER}" "${tmp}"
  chmod 600 "${tmp}"
  mv -f "${tmp}" "${APP_DIR}/.env"
}

prepare_persistent_directories() {
  local path
  # [642] 仓库里若出现指向任意路径的 uploads / .compiler-work 符号链接，
  # 后面的 mkdir/chown/chmod 会以 root 跟随链接修改目标。先拒绝符号链接。
  for path in "${APP_DIR}/uploads" "${APP_DIR}/.compiler-work"; do
    [[ ! -L "${path}" ]] || die "${path} 是符号链接，拒绝以 root 修改其目标。"
    [[ ! -e "${path}" || -d "${path}" ]] || die "${path} 已存在且不是目录。"
  done
  mkdir -p "${APP_DIR}/uploads/user-space"
  mkdir -p "${APP_DIR}/uploads/admin-drive"
  mkdir -p "${APP_DIR}/.compiler-work"
  for path in "${APP_DIR}/uploads" "${APP_DIR}/uploads/user-space" "${APP_DIR}/uploads/admin-drive" "${APP_DIR}/.compiler-work"; do
    [[ ! -L "${path}" && -d "${path}" ]] || die "${path} 不是普通目录，拒绝修改权限。"
  done
  chown -R "${APP_USER}:${APP_USER}" "${APP_DIR}/uploads"
  chmod 750 "${APP_DIR}/uploads" "${APP_DIR}/uploads/user-space" "${APP_DIR}/uploads/admin-drive"
  chown "${APP_USER}:${APP_USER}" "${APP_DIR}/.compiler-work"
  chmod 750 "${APP_DIR}/.compiler-work"
}

# fjayson.com is not the built blog. Nginx serves /var/www/portal, which is a
# separate copy of apps/portal and is not updated by git pull alone.
publish_portal() {
  local src="${APP_DIR}/apps/portal"
  local dest="/var/www/portal"
  [[ -f "${src}/index.html" && -f "${src}/styles.css" ]] || die "缺少 ${src} 下的导航页文件。"
  if [[ ! -d "${dest}" && ! -e /etc/nginx/sites-enabled/portal && ! -e /etc/nginx/sites-enabled/portal-http ]]; then
    info "未发现导航页站点，跳过同步。"
    return 0
  fi
  mkdir -p "${dest}"
  install -m 644 "${src}/index.html" "${dest}/index.html"
  install -m 644 "${src}/styles.css" "${dest}/styles.css"
  info "已把站点导航同步到 ${dest}。"
}

install_and_build_application() {
  [[ -f "${APP_DIR}/pnpm-lock.yaml" ]] || die "缺少 pnpm-lock.yaml，部署目录可能不是 Jayson's Blog。"
  info "按锁文件安装项目依赖。"
  # 显式判断退出码：本函数可能被放在 if/|| 上下文里调用，那里 errexit 不生效，
  # 只有 die（exit）才能让调用方可靠地看到失败并触发回滚。
  (cd "${APP_DIR}" && NODE_ENV=development pnpm install --frozen-lockfile) || die "安装项目依赖失败。"
  info "构建 API 与前端。"
  (cd "${APP_DIR}" && VITE_API_ORIGIN='' pnpm build) || die "构建 API 与前端失败。"
  [[ -f "${APP_DIR}/apps/api/dist/server.js" ]] || die "API 构建产物不存在。"
  [[ -f "${APP_DIR}/apps/web/dist/index.html" ]] || die "前端构建产物不存在。"
}

# ---------------------------------------------------------------------------
# 数据库备份：迁移前强制做一致性备份，失败即中止，不执行任何迁移。
# ---------------------------------------------------------------------------

# 备份根目录：优先使用配置里的 BACKUP_DIR，默认 /var/backups/jayson-blog。
# 只写全局变量、不通过 $(...) 取值，否则 die 只会退出子 shell。
resolve_backup_dir() {
  local dir="${BACKUP_DIR:-${BACKUP_DIR_DEFAULT}}" created=false mode
  [[ "${dir}" =~ ^/[A-Za-z0-9._@+/-]+$ && "${dir}" != *..* ]] || die "备份目录必须是绝对路径且不含 ..：${dir}"
  if [[ -e "${dir}" ]]; then
    [[ -d "${dir}" && ! -L "${dir}" ]] || die "备份目录不是普通目录：${dir}"
  else
    mkdir -p -- "${dir}" || die "无法创建备份目录：${dir}"
    created=true
  fi
  if [[ "${created}" == true ]]; then
    chmod 700 -- "${dir}"
  else
    mode="$(stat -c '%a' -- "${dir}" 2>/dev/null || echo unknown)"
    [[ "${mode}" == 700 ]] || warn "备份目录权限为 ${mode}，建议改为 700：${dir}"
  fi
  [[ "${BACKUP_KEEP}" =~ ^[0-9]+$ ]] || die "BACKUP_KEEP 必须是正整数。"
  ((10#${BACKUP_KEEP} >= 1 && 10#${BACKUP_KEEP} <= 100)) || die "BACKUP_KEEP 必须在 1-100 之间。"
  BACKUP_DIR="${dir}"
}

# 只保留最近 keep 份 *.sql.gz；文件名由脚本生成，不含空格与换行。
prune_database_backups() {
  local dir="$1" keep="$2" prefix="$3" stale
  while IFS= read -r stale; do
    [[ -n "${stale}" ]] || continue
    rm -f -- "${stale}"
    info "已清理过期数据库备份：${stale}"
  done < <(find "${dir}" -maxdepth 1 -type f -name "${prefix}*.sql.gz" -printf '%T@ %p\n' 2>/dev/null | sort -rn | tail -n "+$((keep + 1))" | cut -d' ' -f2-)
}

# 密码只经 --defaults-extra-file 传递，不出现在命令行（ps）和日志里。
backup_database() {
  local label="$1" dir file tmp defaults_file=""
  local options=(--single-transaction --quick --routines --triggers --default-character-set=utf8mb4)
  command -v mysqldump >/dev/null 2>&1 || die "缺少 mysqldump（default-mysql-client），无法在迁移前备份；已中止。"
  command -v gzip >/dev/null 2>&1 || die "缺少 gzip，无法压缩数据库备份；已中止。"
  valid_db_id "${MYSQL_DATABASE}" || die "数据库名无效，拒绝备份。"
  resolve_backup_dir
  dir="${BACKUP_DIR}"
  # 直接用字符串匹配，避免 set -o pipefail 下 `mysqldump --help | grep -q` 的 SIGPIPE 误判。
  if [[ "$(mysqldump --help 2>/dev/null || true)" == *--no-tablespaces* ]]; then
    options+=(--no-tablespaces)
  fi
  make_mysql_defaults_file defaults_file "${MYSQL_USER}" "${DB_PASSWORD}" "${MYSQL_HOST}" "${MYSQL_PORT}"
  file="${dir}/${label}-$(date '+%Y%m%d-%H%M%S').sql.gz"
  tmp="$(mktemp "${dir}/.jayson-dump.XXXXXX")" || die "无法在 ${dir} 创建临时备份文件。"
  info "备份数据库 ${MYSQL_DATABASE} 到 ${file}。"
  if ! mysqldump "--defaults-extra-file=${defaults_file}" "${options[@]}" --databases "${MYSQL_DATABASE}" | gzip -c > "${tmp}"; then
    rm -f -- "${tmp}"
    die "数据库备份失败（mysqldump 返回非零）；已中止，未执行任何迁移。"
  fi
  if [[ ! -s "${tmp}" ]] || ! gzip -t "${tmp}" >/dev/null 2>&1; then
    rm -f -- "${tmp}"
    die "数据库备份文件不完整；已中止，未执行任何迁移。"
  fi
  chmod 600 -- "${tmp}"
  mv -f -- "${tmp}" "${file}" || die "无法保存数据库备份：${file}"
  chmod 600 -- "${file}"
  DB_BACKUP_FILE="${file}"
  info "数据库备份完成：$(stat -c '%s' -- "${file}") 字节，保留最近 ${BACKUP_KEEP} 份。"
  # 只清理本脚本生成的备份，避免把管理员手工放进同目录的 dump 一并删掉。
  prune_database_backups "${dir}" "${BACKUP_KEEP}" "${label}-"
}

# 从备份恢复数据库。只返回状态，由调用方决定是回滚还是手工处理。
restore_database_backup() {
  local file="$1" defaults_file=""
  [[ -f "${file}" && ! -L "${file}" ]] || return 1
  command -v gzip >/dev/null 2>&1 || return 1
  make_mysql_defaults_file defaults_file "${MYSQL_USER}" "${DB_PASSWORD}" "${MYSQL_HOST}" "${MYSQL_PORT}"
  info "从备份恢复数据库：${file}"
  gzip -dc -- "${file}" | mysql "--defaults-extra-file=${defaults_file}"
}

apply_database_migrations() {
  # 先备份再迁移：备份失败直接 die，迁移不会开始。
  backup_database "pre-migrate"
  if [[ -n "${UPDATE_STATE_DIR}" ]]; then
    mkdir -p -- "${UPDATE_STATE_DIR}"
    printf '%s\n' "${DB_BACKUP_FILE}" > "${UPDATE_STATE_DIR}/db-backup-path"
    # 迁移可能只做了一半，因此先落标记：有标记就代表数据库需要回滚。
    : > "${UPDATE_STATE_DIR}/migrations-started"
  fi
  info "执行数据库迁移。"
  (cd "${APP_DIR}" && pnpm db:migrate)
  if [[ "${RUN_SEED}" == true ]]; then
    info "正在写入演示数据；seed 不会创建或修改管理员凭据。"
    (cd "${APP_DIR}" && pnpm db:seed)
  fi
}

write_systemd_unit() {
  local node_path tmp target
  node_path="$(command -v node)"
  [[ "${node_path}" == /* && "${node_path}" != *[[:space:]]* ]] || die "无法确定安全的 Node.js 可执行路径。"
  target="/etc/systemd/system/${SYSTEMD_UNIT}"
  tmp="$(mktemp /etc/systemd/system/.jayson-blog.XXXXXX)"
  SECRET_TEMP_FILES+=("${tmp}")
  {
    printf '[Unit]\n'
    printf 'Description=Jayson Blog API\n'
    printf 'Wants=network-online.target\n'
    printf 'After=network-online.target\n\n'
    printf '[Service]\n'
    printf 'Type=simple\n'
    printf 'User=%s\n' "${APP_USER}"
    printf 'Group=%s\n' "${APP_USER}"
    printf 'WorkingDirectory=%s/apps/api\n' "${APP_DIR}"
    printf 'EnvironmentFile=%s/.env\n' "${APP_DIR}"
    printf 'SupplementaryGroups=docker\n'
    printf 'ExecStart=%s %s/apps/api/dist/server.js\n' "${node_path}" "${APP_DIR}"
    printf 'Restart=on-failure\n'
    printf 'RestartSec=5s\n'
    printf 'TimeoutStopSec=30s\n'
    printf 'UMask=0027\n'
    printf 'NoNewPrivileges=true\n'
    printf 'PrivateTmp=true\n'
    printf 'ProtectHome=true\n'
    printf 'ProtectSystem=full\n'
    printf 'ReadWritePaths=%s/uploads %s/.compiler-work\n\n' "${APP_DIR}" "${APP_DIR}"
    printf '[Install]\n'
    printf 'WantedBy=multi-user.target\n'
  } > "${tmp}"
  chmod 644 "${tmp}"
  mv -f "${tmp}" "${target}"
  systemctl daemon-reload
  systemctl enable "${SYSTEMD_UNIT}" >/dev/null
}

certificate_pair_exists() {
  [[ -s "/etc/letsencrypt/live/${DOMAIN}/fullchain.pem" && -s "/etc/letsencrypt/live/${DOMAIN}/privkey.pem" ]]
}

render_nginx_site() {
  local scheme="$1"
  if [[ "${scheme}" == https ]]; then
    if [[ "${SERVE_HTTP_ORIGIN}" == true ]]; then
      cat <<EOF
server {
    listen 80;
    listen [::]:80;
    server_name ${DOMAIN};

    location ^~ /.well-known/acme-challenge/ {
        root /var/www/letsencrypt;
        default_type text/plain;
        try_files \$uri =404;
    }

    location / {
        client_max_body_size 2200m;
        proxy_pass https://127.0.0.1;
        proxy_ssl_server_name on;
        proxy_ssl_name ${DOMAIN};
        proxy_ssl_verify off;
        proxy_http_version 1.1;
        proxy_set_header Host ${DOMAIN};
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto https;
        proxy_set_header Connection "";
        proxy_request_buffering off;
        proxy_read_timeout 7200s;
        proxy_send_timeout 7200s;
    }
}
EOF
    else
      cat <<EOF
server {
    listen 80;
    listen [::]:80;
    server_name ${DOMAIN};

    location ^~ /.well-known/acme-challenge/ {
        root /var/www/letsencrypt;
        default_type text/plain;
        try_files \$uri =404;
    }

    location / {
        return 301 https://\$host\$request_uri;
    }
}
EOF
    fi
    cat <<EOF

server {
    listen 443 ssl http2;
    listen [::]:443 ssl http2;
    server_name ${DOMAIN};

    ssl_certificate /etc/letsencrypt/live/${DOMAIN}/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/${DOMAIN}/privkey.pem;
    ssl_protocols TLSv1.2 TLSv1.3;
    ssl_session_cache shared:SSL:10m;
    ssl_session_timeout 1d;
    # The CDN's HTTP/3 path stalls response bodies. Tell browsers to drop any cached QUIC endpoint.
    add_header Alt-Svc clear always;

    root ${APP_DIR}/apps/web/dist;
    index index.html;
    client_max_body_size 64m;

    location = /api/admin/drive {
        client_max_body_size 2200m;
        client_body_timeout 3600s;
        proxy_pass http://127.0.0.1:${API_PORT};
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto https;
        proxy_set_header Connection "";
        proxy_connect_timeout 30s;
        proxy_send_timeout 7200s;
        proxy_read_timeout 7200s;
        proxy_request_buffering off;
    }

    location /api/admin/drive/ {
        client_max_body_size 32m;
        client_body_timeout 3600s;
        proxy_pass http://127.0.0.1:${API_PORT};
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto https;
        proxy_set_header Connection "";
        proxy_buffering off;
        proxy_request_buffering off;
        proxy_connect_timeout 30s;
        proxy_send_timeout 7200s;
        proxy_read_timeout 7200s;
    }

    location /api/files/ {
        limit_rate 0;
        client_max_body_size 1m;
        proxy_pass http://127.0.0.1:${API_PORT};
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto https;
        proxy_set_header Connection "";
        proxy_buffering off;
        proxy_request_buffering off;
        proxy_max_temp_file_size 0;
        gzip off;
        proxy_connect_timeout 30s;
        proxy_send_timeout 7200s;
        proxy_read_timeout 7200s;
    }

    location = /dav {
        client_max_body_size 2200m;
        client_body_timeout 3600s;
        proxy_pass http://127.0.0.1:${API_PORT};
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto https;
        proxy_set_header Connection "";
        proxy_buffering off;
        proxy_request_buffering off;
        proxy_connect_timeout 30s;
        proxy_send_timeout 7200s;
        proxy_read_timeout 7200s;
    }

    location /dav/ {
        client_max_body_size 2200m;
        client_body_timeout 3600s;
        proxy_pass http://127.0.0.1:${API_PORT};
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto https;
        proxy_set_header Connection "";
        proxy_buffering off;
        proxy_request_buffering off;
        proxy_connect_timeout 30s;
        proxy_send_timeout 7200s;
        proxy_read_timeout 7200s;
    }

    location /api/ {
        proxy_pass http://127.0.0.1:${API_PORT};
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto https;
        proxy_set_header Upgrade \$http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_connect_timeout 30s;
        proxy_send_timeout 300s;
        proxy_read_timeout 300s;
        proxy_request_buffering off;
    }

    location ~ /\\. {
        deny all;
    }

    location / {
        try_files \$uri \$uri/ /index.html;
    }
}
EOF
    return
  fi

  cat <<EOF
server {
    listen 80;
    listen [::]:80;
    server_name ${DOMAIN};

    root ${APP_DIR}/apps/web/dist;
    index index.html;
    client_max_body_size 64m;

    location ^~ /.well-known/acme-challenge/ {
        root /var/www/letsencrypt;
        default_type text/plain;
        try_files \$uri =404;
    }

    location = /api/admin/drive {
        client_max_body_size 2200m;
        client_body_timeout 3600s;
        proxy_pass http://127.0.0.1:${API_PORT};
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;
        proxy_set_header Connection "";
        proxy_connect_timeout 30s;
        proxy_send_timeout 7200s;
        proxy_read_timeout 7200s;
        proxy_request_buffering off;
    }

    location /api/admin/drive/ {
        client_max_body_size 32m;
        client_body_timeout 3600s;
        proxy_pass http://127.0.0.1:${API_PORT};
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;
        proxy_set_header Connection "";
        proxy_buffering off;
        proxy_request_buffering off;
        proxy_connect_timeout 30s;
        proxy_send_timeout 7200s;
        proxy_read_timeout 7200s;
    }

    location /api/files/ {
        limit_rate 0;
        client_max_body_size 1m;
        proxy_pass http://127.0.0.1:${API_PORT};
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;
        proxy_set_header Connection "";
        proxy_buffering off;
        proxy_request_buffering off;
        proxy_max_temp_file_size 0;
        gzip off;
        proxy_connect_timeout 30s;
        proxy_send_timeout 7200s;
        proxy_read_timeout 7200s;
    }

    location = /dav {
        client_max_body_size 2200m;
        client_body_timeout 3600s;
        proxy_pass http://127.0.0.1:${API_PORT};
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;
        proxy_set_header Connection "";
        proxy_buffering off;
        proxy_request_buffering off;
        proxy_connect_timeout 30s;
        proxy_send_timeout 7200s;
        proxy_read_timeout 7200s;
    }

    location /dav/ {
        client_max_body_size 2200m;
        client_body_timeout 3600s;
        proxy_pass http://127.0.0.1:${API_PORT};
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;
        proxy_set_header Connection "";
        proxy_buffering off;
        proxy_request_buffering off;
        proxy_connect_timeout 30s;
        proxy_send_timeout 7200s;
        proxy_read_timeout 7200s;
    }

    location /api/ {
        proxy_pass http://127.0.0.1:${API_PORT};
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;
        proxy_set_header Upgrade \$http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_connect_timeout 30s;
        proxy_send_timeout 300s;
        proxy_read_timeout 300s;
        proxy_request_buffering off;
    }

    location ~ /\\. {
        deny all;
    }

    location / {
        try_files \$uri \$uri/ /index.html;
    }
}
EOF
}

validate_staged_nginx_site() {
  local site_file="$1" validation_file
  validation_file="$(mktemp /tmp/jayson-nginx-test.XXXXXX)"
  SECRET_TEMP_FILES+=("${validation_file}")
  {
    printf 'events {}\n'
    printf 'http {\n'
    printf '  include /etc/nginx/mime.types;\n'
    printf '  include %s;\n' "${site_file}"
    printf '}\n'
  } > "${validation_file}"
  nginx -t -q -c "${validation_file}"
}

restore_nginx_config() {
  local target="$1" enabled="$2" backup="$3" had_target="$4" old_link="$5" had_link="$6" was_active="$7" was_enabled="$8"
  local restored=true

  if [[ "${had_target}" == true ]]; then
    cp -a -- "${backup}" "${target}" || restored=false
  else
    rm -f -- "${target}" || restored=false
  fi
  if [[ "${had_link}" == true ]]; then
    ln -sfn -- "${old_link}" "${enabled}" || restored=false
  else
    rm -f -- "${enabled}" || restored=false
  fi

  if nginx -t >/dev/null 2>&1; then
    if [[ "${was_active}" == true ]]; then
      systemctl reload nginx >/dev/null 2>&1 || systemctl restart nginx >/dev/null 2>&1 || restored=false
    else
      systemctl stop nginx >/dev/null 2>&1 || restored=false
    fi
  else
    restored=false
  fi
  if [[ "${was_enabled}" != true ]]; then
    systemctl disable nginx >/dev/null 2>&1 || restored=false
  fi

  if [[ "${restored}" == true ]]; then
    [[ -z "${backup}" ]] || rm -f -- "${backup}"
    warn "Nginx 更新失败，已恢复此前配置和服务状态。"
  else
    warn "Nginx 自动恢复未完全成功；旧配置备份保留在 ${backup:-（无旧站点文件）}。"
  fi
}

normalize_files_domain() {
  if [[ -z "${FILES_DOMAIN}" && "${DOMAIN}" == "blog.fjayson.com" ]]; then
    FILES_DOMAIN="files.fjayson.com"
  fi
  if [[ -n "${FILES_DOMAIN}" ]]; then
    valid_domain "${FILES_DOMAIN}" || die "配置中的文件下载域名无效。"
    [[ "${FILES_DOMAIN}" != "${DOMAIN}" ]] || die "文件下载域名不能与站点域名相同。"
  fi
}

files_certificate_pair_exists() {
  [[ -n "${FILES_DOMAIN}" && -s "/etc/letsencrypt/live/${FILES_DOMAIN}/fullchain.pem" && -s "/etc/letsencrypt/live/${FILES_DOMAIN}/privkey.pem" ]]
}

files_public_origin() {
  local scheme="http"
  normalize_files_domain
  # [1111] 文件站的实际协议由 write_files_nginx_config 决定：只有证书对存在时
  # 才监听 443。博客本身是 HTTPS 并不代表 files 域名也有证书，否则会发布打不开的链接。
  if files_certificate_pair_exists; then
    scheme="https"
  fi
  printf '%s://%s' "${scheme}" "${FILES_DOMAIN}"
}

render_files_nginx_site() {
  local scheme="$1"
  if [[ "${scheme}" == https ]]; then
    cat <<EOF
server {
    listen 80;
    listen [::]:80;
    server_name ${FILES_DOMAIN};

    location ^~ /.well-known/acme-challenge/ {
        root /var/www/letsencrypt;
        default_type text/plain;
        try_files \$uri =404;
    }

    location / {
        return 301 https://\$host\$request_uri;
    }
}

server {
    listen 443 ssl http2;
    listen [::]:443 ssl http2;
    server_name ${FILES_DOMAIN};

    ssl_certificate /etc/letsencrypt/live/${FILES_DOMAIN}/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/${FILES_DOMAIN}/privkey.pem;
    ssl_protocols TLSv1.2 TLSv1.3;
    ssl_session_cache shared:FILESSL:10m;
    ssl_session_timeout 1d;

    limit_rate 0;
    client_max_body_size 1m;

    location / {
        rewrite ^/(.*)\$ /api/files/\$1 break;
        proxy_pass http://127.0.0.1:${API_PORT};
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto https;
        proxy_set_header Connection "";
        proxy_buffering off;
        proxy_request_buffering off;
        proxy_max_temp_file_size 0;
        gzip off;
        proxy_connect_timeout 30s;
        proxy_send_timeout 7200s;
        proxy_read_timeout 7200s;
    }
}
EOF
    return
  fi

  cat <<EOF
server {
    listen 80;
    listen [::]:80;
    server_name ${FILES_DOMAIN};

    limit_rate 0;
    client_max_body_size 1m;

    location ^~ /.well-known/acme-challenge/ {
        root /var/www/letsencrypt;
        default_type text/plain;
        try_files \$uri =404;
    }

    location / {
        rewrite ^/(.*)\$ /api/files/\$1 break;
        proxy_pass http://127.0.0.1:${API_PORT};
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto http;
        proxy_set_header Connection "";
        proxy_buffering off;
        proxy_request_buffering off;
        proxy_max_temp_file_size 0;
        gzip off;
        proxy_connect_timeout 30s;
        proxy_send_timeout 7200s;
        proxy_read_timeout 7200s;
    }
}
EOF
}

write_files_nginx_config() {
  normalize_files_domain
  [[ -n "${FILES_DOMAIN}" ]] || return 0
  local scheme="http" target enabled staged backup="" had_target=false
  target="/etc/nginx/sites-available/jayson-files"
  enabled="/etc/nginx/sites-enabled/jayson-files"
  files_certificate_pair_exists && scheme="https"
  mkdir -p /etc/nginx/sites-available /etc/nginx/sites-enabled /var/www/letsencrypt
  [[ ! -L "${target}" && ( ! -e "${target}" || -f "${target}" ) ]] || die "${target} 不是普通文件，拒绝覆盖。"
  [[ ! -e "${enabled}" || -L "${enabled}" ]] || die "${enabled} 已存在且不是符号链接，拒绝覆盖。"
  staged="$(mktemp /etc/nginx/sites-available/.jayson-files.XXXXXX)"
  SECRET_TEMP_FILES+=("${staged}")
  render_files_nginx_site "${scheme}" > "${staged}"
  chmod 644 "${staged}"
  if [[ -f "${target}" ]]; then
    backup="$(mktemp /etc/nginx/sites-available/.jayson-files-backup.XXXXXX)"
    cp -a "${target}" "${backup}"
    had_target=true
  fi
  if ! mv -f "${staged}" "${target}"; then
    [[ -z "${backup}" ]] || rm -f -- "${backup}"
    die "无法安装文件下载站点配置。"
  fi
  if ! ln -sfn "${target}" "${enabled}"; then
    # 目标文件已经就位但启用失败时，磁盘上留着新配置却没有符号链接，
    # 必须回滚到调用前的状态，否则下次部署会看到"半完成"的站点配置。
    if [[ "${had_target}" == true ]]; then
      cp -a -- "${backup}" "${target}" || true
    else
      rm -f -- "${target}"
    fi
    [[ -z "${backup}" ]] || rm -f -- "${backup}"
    die "无法启用文件下载站点。"
  fi
  if ! nginx -t; then
    if [[ "${had_target}" == true ]]; then
      cp -a -- "${backup}" "${target}" || true
    else
      rm -f -- "${target}" "${enabled}"
    fi
    nginx -t >/dev/null 2>&1 || true
    die "文件下载站点 Nginx 配置校验失败。"
  fi
  systemctl reload nginx || die "文件下载站点 Nginx 重载失败。"
  [[ -z "${backup}" ]] || rm -f -- "${backup}"
  info "文件下载站点已配置：${scheme}://${FILES_DOMAIN}"
}

ensure_files_certificate() {
  normalize_files_domain
  [[ -n "${FILES_DOMAIN}" ]] || return 0
  if files_certificate_pair_exists; then
    write_files_nginx_config
    return 0
  fi
  if [[ -z "${SSL_EMAIL}" ]] || ! valid_email "${SSL_EMAIL}"; then
    warn "未配置 SSL 邮箱，${FILES_DOMAIN} 暂时使用 HTTP。"
    return 0
  fi
  install_certbot
  mkdir -p /var/www/letsencrypt
  info "为 ${FILES_DOMAIN} 申请 Let's Encrypt 证书。"
  if certbot certonly --non-interactive --agree-tos --email "${SSL_EMAIL}" --webroot --webroot-path /var/www/letsencrypt --cert-name "${FILES_DOMAIN}" -d "${FILES_DOMAIN}" --keep-until-expiring; then
    write_files_nginx_config
    load_existing_password
    write_application_env
    systemctl restart "${SYSTEMD_UNIT}"
    wait_for_health
  else
    warn "${FILES_DOMAIN} 证书申请失败。请把该域名的 A 记录指向本机后重新运行 update。在此之前下载链接使用 HTTP。"
  fi
}

write_nginx_config() {
  local scheme="${PUBLIC_SCHEME}" target enabled staged backup="" old_link=""
  local had_target=false had_link=false was_active=false was_enabled=false
  target="/etc/nginx/sites-available/${NGINX_SITE}"
  enabled="/etc/nginx/sites-enabled/${NGINX_SITE}"
  mkdir -p /etc/nginx/sites-available /etc/nginx/sites-enabled /var/www/letsencrypt

  if [[ "${scheme}" == https ]]; then
    certificate_pair_exists || die "HTTPS 已启用，但域名证书不完整。"
  fi
  [[ ! -L "${target}" && ( ! -e "${target}" || -f "${target}" ) ]] || die "${target} 不是普通文件，拒绝覆盖。"
  [[ ! -e "${enabled}" || -L "${enabled}" ]] || die "${enabled} 已存在且不是符号链接，拒绝覆盖。"

  staged="$(mktemp /etc/nginx/sites-available/.jayson-blog.XXXXXX)"
  SECRET_TEMP_FILES+=("${staged}")
  render_nginx_site "${scheme}" > "${staged}"
  chmod 644 "${staged}"
  validate_staged_nginx_site "${staged}" || die "Nginx 候选配置校验失败。"

  if [[ -f "${target}" ]]; then
    backup="$(mktemp /etc/nginx/sites-available/.jayson-blog-backup.XXXXXX)"
    cp -a "${target}" "${backup}"
    had_target=true
  fi
  if [[ -L "${enabled}" ]]; then
    old_link="$(readlink "${enabled}")"
    had_link=true
  fi
  systemctl is-active --quiet nginx && was_active=true
  systemctl is-enabled --quiet nginx && was_enabled=true

  if ! mv -f "${staged}" "${target}"; then
    [[ -z "${backup}" ]] || rm -f -- "${backup}"
    die "无法安装 Nginx 候选配置；原配置未改变。"
  fi
  if ! ln -sfn "${target}" "${enabled}"; then
    restore_nginx_config "${target}" "${enabled}" "${backup}" "${had_target}" "${old_link}" "${had_link}" "${was_active}" "${was_enabled}"
    die "无法启用 Nginx 站点。"
  fi
  if ! nginx -t; then
    restore_nginx_config "${target}" "${enabled}" "${backup}" "${had_target}" "${old_link}" "${had_link}" "${was_active}" "${was_enabled}"
    die "Nginx 完整配置校验失败。"
  fi
  if ! systemctl enable --now nginx || ! systemctl reload nginx; then
    restore_nginx_config "${target}" "${enabled}" "${backup}" "${had_target}" "${old_link}" "${had_link}" "${was_active}" "${was_enabled}"
    die "Nginx 启动或重载失败。"
  fi
  [[ -z "${backup}" ]] || rm -f -- "${backup}"
  write_files_nginx_config
}

restart_application() {
  systemctl restart "${SYSTEMD_UNIT}"
  wait_for_health
}

wait_for_health() {
  local attempt
  info "等待 API 与数据库健康检查。"
  for attempt in $(seq 1 60); do
    if curl -fsS --max-time 5 "http://127.0.0.1:${API_PORT}/api/health" >/dev/null 2>&1; then
      info "API 健康检查通过。"
      return 0
    fi
    sleep 2
  done
  systemctl status "${SYSTEMD_UNIT}" --no-pager || true
  journalctl -u "${SYSTEMD_UNIT}" -n 80 --no-pager || true
  die "API 健康检查超时。"
}

verify_public_proxy() {
  local health_url resolve_target
  if [[ "${PUBLIC_SCHEME}" == https ]]; then
    health_url="https://${DOMAIN}/api/health"
    resolve_target="${DOMAIN}:443:127.0.0.1"
  else
    health_url="http://${DOMAIN}/api/health"
    resolve_target="${DOMAIN}:80:127.0.0.1"
  fi
  if curl -fsS --max-time 10 --resolve "${resolve_target}" "${health_url}" >/dev/null; then
    info "Nginx 代理健康检查通过。"
  else
    warn "API 本机健康，但 Nginx 代理检查失败；请检查 Nginx 日志和域名配置。"
  fi
}

install_certbot() {
  require_supported_os
  export DEBIAN_FRONTEND=noninteractive
  apt-get update
  apt-get install -y --no-install-recommends certbot
}

write_certbot_reload_hook() {
  local hook_dir='/etc/letsencrypt/renewal-hooks/deploy' hook
  hook="${hook_dir}/jayson-blog-reload-nginx"
  mkdir -p "${hook_dir}"
  {
    printf '#!/usr/bin/env bash\n'
    printf 'set -e\n'
    printf 'nginx -t\n'
    printf 'systemctl reload nginx\n'
  } > "${hook}"
  chmod 750 "${hook}"
}

issue_or_renew_ssl() {
  valid_domain "${DOMAIN}" || die "域名格式无效。"
  valid_email "${SSL_EMAIL}" || die "申请 SSL 需要有效邮箱。"
  install_certbot
  mkdir -p /var/www/letsencrypt

  local had_certificate=false
  certificate_pair_exists && had_certificate=true
  if [[ "${had_certificate}" != true ]]; then
    PUBLIC_SCHEME=http
    write_nginx_config
  fi
  info "为 ${DOMAIN} 申请或续用 Let's Encrypt 证书。"
  if ! certbot certonly --non-interactive --agree-tos --email "${SSL_EMAIL}" --webroot --webroot-path /var/www/letsencrypt --cert-name "${DOMAIN}" -d "${DOMAIN}" --keep-until-expiring; then
    if [[ "${had_certificate}" != true ]]; then
      PUBLIC_SCHEME=http
      write_config
      load_existing_password
      write_application_env
      die "证书申请失败；站点已保持 HTTP 可用，请检查 DNS 和 80 端口后重试。"
    fi
    die "证书申请或续期失败；现有 HTTPS 证书和站点配置未改变，请检查 Certbot 日志后重试。"
  fi
  certificate_pair_exists || die "Certbot 未生成完整证书。"

  PUBLIC_SCHEME=https
  write_nginx_config
  load_existing_password
  write_application_env
  write_config
  write_certbot_reload_hook
  systemctl enable --now certbot.timer
  systemctl restart "${SYSTEMD_UNIT}"
  wait_for_health
  verify_public_proxy
  if ! certbot renew --dry-run; then
    die "HTTPS 已启用，但自动续期演练失败；请检查 Certbot 日志后再次运行 ssl。"
  fi
  info "HTTPS 已启用，Certbot 自动续期计时器已启动。"
}

normalize_public_scheme() {
  if [[ "${PUBLIC_SCHEME}" == https ]] && ! certificate_pair_exists; then
    warn "当前域名没有可用证书，先使用 HTTP；部署完成后可运行 ssl 命令。"
    PUBLIC_SCHEME=http
  fi
}

load_runtime_config() {
  load_config
  validate_loaded_config
  load_existing_password
  valid_database_secret "${DB_PASSWORD}" || die "应用 .env 中没有有效的数据库密码，请先运行 configure。"
}

prompt_admin_password() {
  local first second
  while true; do
    prompt_secret first "初始管理员 admin 密码（12-128 位）" ""
    if ! valid_admin_password "${first}"; then
      warn "管理员密码必须为 12-128 位且不能包含换行。"
      continue
    fi
    prompt_secret second "再次输入管理员密码" ""
    if [[ "${first}" != "${second}" ]]; then
      warn "两次输入不一致，请重试。"
      continue
    fi
    ADMIN_PASSWORD="${first}"
    first=""
    second=""
    return
  done
}

set_initial_admin_password() {
  valid_admin_password "${ADMIN_PASSWORD}" || die "未提供有效的初始管理员密码。"
  info "设置初始管理员密码。"
  (cd "${APP_DIR}" && printf '%s' "${ADMIN_PASSWORD}" | pnpm --filter @jayson-blog/api exec tsx src/cli.ts set-admin-password)
  ADMIN_PASSWORD=""
  if database_needs_admin_password; then
    die "管理员密码写入后校验失败。"
  fi
}

database_needs_admin_password() {
  local defaults_file="" table_count password_hash
  make_mysql_defaults_file defaults_file "${MYSQL_USER}" "${DB_PASSWORD}" "${MYSQL_HOST}" "${MYSQL_PORT}"
  table_count="$(mysql "--defaults-extra-file=${defaults_file}" --batch --skip-column-names -e "SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA = '${MYSQL_DATABASE}' AND TABLE_NAME = 'admin_users';")"
  [[ "${table_count}" == 1 ]] || return 0
  password_hash="$(mysql "--defaults-extra-file=${defaults_file}" --database="${MYSQL_DATABASE}" --batch --skip-column-names -e "SELECT password_hash FROM admin_users WHERE username = 'admin' AND is_active <> 0 LIMIT 1;")"
  if [[ -z "${password_hash}" ]]; then
    password_hash="$(mysql "--defaults-extra-file=${defaults_file}" --database="${MYSQL_DATABASE}" --batch --skip-column-names -e "SELECT password_hash FROM admin_users WHERE is_active <> 0 ORDER BY id ASC LIMIT 1;")"
  fi
  [[ -n "${password_hash}" ]] || return 0
  [[ "${password_hash}" != "${BOOTSTRAP_ADMIN_HASH_PREFIX}"* ]] || return 0
  [[ "${password_hash}" =~ ^scrypt\$[0-9a-fA-F]{32}\$[0-9a-fA-F]{128}$ ]] || return 0
  return 1
}

show_operation_flags() {
  printf '  初始化演示数据: %s\n' "${RUN_SEED}"
  printf '  部署后申请 SSL: %s\n' "${ENABLE_SSL}"
  printf '  管理员密码: 已安全输入，不显示\n\n'
}

run_first_deploy() {
  collect_settings
  prompt_admin_password
  yes_no RUN_SEED "是否初始化演示文章和站点数据" n
  yes_no ENABLE_SSL "部署完成后是否立即申请 SSL 证书" "$([[ -n "${SSL_EMAIL}" ]] && echo y || echo n)"
  if [[ "${ENABLE_SSL}" == true && -z "${SSL_EMAIL}" ]]; then
    prompt_validated SSL_EMAIL "Let's Encrypt 通知邮箱" "admin@${DOMAIN}" valid_email
  fi
  normalize_public_scheme
  show_summary
  show_operation_flags
  if ! confirm_action; then
    warn "已取消首次部署。"
    return
  fi

  install_base_dependencies
  install_node_pnpm
  ensure_service_user
  ensure_repository
  publish_portal
  ensure_compiler_runtime
  write_config
  prepare_database
  write_application_env
  prepare_persistent_directories
  install_and_build_application
  apply_database_migrations
  set_initial_admin_password
  write_systemd_unit
  write_nginx_config
  restart_application
  verify_public_proxy
  if [[ "${ENABLE_SSL}" == true ]]; then
    issue_or_renew_ssl
  fi
  ensure_files_certificate
  info "首次部署完成：${PUBLIC_SCHEME}://${DOMAIN}"
}

run_pull_only() {
  load_config
  validate_loaded_config
  safe_git_sync
  publish_portal
  info "代码已安全快进到 origin/${BRANCH}；未安装依赖、迁移、构建或重启。"
}

# ---------------------------------------------------------------------------
# 更新快照与自动回滚（P1-2）：更新前记录 Git 版本、关键配置与构建产物，
# 任何步骤失败都自动恢复到更新前状态；恢复失败则打印手工恢复命令。
# ---------------------------------------------------------------------------

snapshot_copy_file() {
  local src="$1" dest="$2"
  if [[ -e "${src}" || -L "${src}" ]]; then
    if [[ ! -f "${src}" || -L "${src}" ]]; then
      warn "快照跳过非普通文件：${src}"
      return 0
    fi
    cp -a -- "${src}" "${dest}" || return 1
  fi
  return 0
}

snapshot_copy_dir() {
  local src="$1" dest="$2"
  [[ -d "${src}" && ! -L "${src}" ]] || return 0
  cp -a -- "${src}" "${dest}"
}

# 回滚时只重建 apps/web 与 apps/api 的 dist 还不够：API 依赖 workspace
# packages 的 dist，若构建中途失败，旧的 node_modules 链接可能指向半新半旧的包。
snapshot_package_dists() {
  local dest="$1" src name
  mkdir -p -- "${dest}" || return 1
  for src in "${APP_DIR}"/packages/*/dist; do
    [[ -d "${src}" && ! -L "${src}" ]] || continue
    name="$(basename "$(dirname "${src}")")"
    snapshot_copy_dir "${src}" "${dest}/${name}" || return 1
  done
}

prune_update_snapshots() {
  local root="$1" keep="$2" stale
  while IFS= read -r stale; do
    [[ -n "${stale}" ]] || continue
    [[ "${stale}" == "${UPDATE_STATE_DIR}" ]] && continue
    rm -rf -- "${stale}"
  done < <(find "${root}" -mindepth 1 -maxdepth 1 -type d -name 'update-*' -printf '%T@ %p\n' 2>/dev/null | sort -rn | tail -n "+$((keep + 1))" | cut -d' ' -f2-)
}

# 记录更新前状态；回滚只读取这些文件，不再依赖内存变量。
begin_update_snapshot() {
  local root state old_commit old_branch failures=0
  resolve_backup_dir
  root="${BACKUP_DIR}/update-state"
  mkdir -p -- "${root}" || die "无法创建更新快照目录：${root}"
  [[ -d "${root}" && ! -L "${root}" ]] || die "更新快照目录不是普通目录：${root}"
  chmod 700 -- "${root}"
  state="${root}/update-$(date '+%Y%m%d-%H%M%S')"
  mkdir -p -- "${state}" || die "无法创建更新快照：${state}"
  chmod 700 -- "${state}"

  old_commit="$(git -C "${APP_DIR}" rev-parse HEAD)"
  old_branch="$(git -C "${APP_DIR}" rev-parse --abbrev-ref HEAD)"
  [[ -n "${old_commit}" ]] || die "无法记录更新前的 Git commit。"
  printf '%s\n' "${old_commit}" > "${state}/git-commit"
  printf '%s\n' "${old_branch}" > "${state}/git-branch"
  systemctl is-active "${SYSTEMD_UNIT}" > "${state}/service-state" 2>/dev/null || true

  snapshot_copy_file "/etc/systemd/system/${SYSTEMD_UNIT}" "${state}/systemd-unit" || failures=$((failures + 1))
  snapshot_copy_file "/etc/nginx/sites-available/${NGINX_SITE}" "${state}/nginx-site" || failures=$((failures + 1))
  snapshot_copy_file "${CONFIG_FILE}" "${state}/deploy-env" || failures=$((failures + 1))
  snapshot_copy_file "${APP_DIR}/.env" "${state}/app-env" || failures=$((failures + 1))
  snapshot_copy_dir "${APP_DIR}/apps/web/dist" "${state}/web-dist" || failures=$((failures + 1))
  snapshot_copy_dir "${APP_DIR}/apps/api/dist" "${state}/api-dist" || failures=$((failures + 1))
  snapshot_package_dists "${state}/packages" || failures=$((failures + 1))
  ((failures == 0)) || die "更新前状态快照失败；已中止更新，未做任何改动。"

  UPDATE_STATE_DIR="${state}"
  export UPDATE_STATE_DIR
  info "已记录更新前状态：commit ${old_commit}，快照 ${state}。"
  prune_update_snapshots "${root}" 5
}

restore_file_from_snapshot() {
  local src="$1" dest="$2" owner="$3" mode="$4"
  [[ -f "${src}" ]] || return 0
  cp -a -- "${src}" "${dest}" || return 1
  chmod "${mode}" -- "${dest}" || return 1
  chown "${owner}" -- "${dest}"
}

restore_dir_from_snapshot() {
  local src="$1" dest="$2"
  [[ -d "${src}" ]] || return 0
  rm -rf -- "${dest}" || return 1
  cp -a -- "${src}" "${dest}"
}

restore_package_dists() {
  local src="$1" dir name
  [[ -d "${src}" ]] || return 0
  for dir in "${src}"/*; do
    [[ -d "${dir}" && ! -L "${dir}" ]] || continue
    name="$(basename "${dir}")"
    restore_dir_from_snapshot "${dir}" "${APP_DIR}/packages/${name}/dist" || return 1
  done
}

# 本函数只在 if/&& 上下文里调用，errexit 关闭，单个步骤失败也要继续尝试。
rollback_update() {
  local old_commit="" old_branch="" service_state="" db_backup="" failures=0
  if [[ -z "${UPDATE_STATE_DIR}" || ! -d "${UPDATE_STATE_DIR}" ]]; then
    error "没有可用的更新快照目录，无法自动回滚。"
    return 1
  fi
  if [[ -f "${UPDATE_STATE_DIR}/git-commit" ]]; then
    old_commit="$(head -n 1 "${UPDATE_STATE_DIR}/git-commit")"
  fi
  if [[ -z "${old_commit}" ]]; then
    error "更新快照中没有 Git commit，无法自动回滚。"
    return 1
  fi
  if [[ -f "${UPDATE_STATE_DIR}/git-branch" ]]; then
    old_branch="$(head -n 1 "${UPDATE_STATE_DIR}/git-branch")"
  fi
  if [[ -f "${UPDATE_STATE_DIR}/service-state" ]]; then
    service_state="$(head -n 1 "${UPDATE_STATE_DIR}/service-state")"
  fi

  warn "开始回滚到更新前状态：commit ${old_commit}（分支 ${old_branch:-未记录}）。"

  if ! git -C "${APP_DIR}" reset --hard "${old_commit}"; then
    error "回滚失败：git reset --hard ${old_commit}"
    failures=$((failures + 1))
  fi
  if ! restore_file_from_snapshot "${UPDATE_STATE_DIR}/deploy-env" "${CONFIG_FILE}" root 600; then
    error "回滚失败：恢复 ${CONFIG_FILE}"
    failures=$((failures + 1))
  fi
  if ! restore_file_from_snapshot "${UPDATE_STATE_DIR}/app-env" "${APP_DIR}/.env" "${APP_USER}:${APP_USER}" 600; then
    error "回滚失败：恢复 ${APP_DIR}/.env"
    failures=$((failures + 1))
  fi
  if ! restore_file_from_snapshot "${UPDATE_STATE_DIR}/systemd-unit" "/etc/systemd/system/${SYSTEMD_UNIT}" root 644; then
    error "回滚失败：恢复 systemd 单元"
    failures=$((failures + 1))
  fi
  if ! restore_file_from_snapshot "${UPDATE_STATE_DIR}/nginx-site" "/etc/nginx/sites-available/${NGINX_SITE}" root 644; then
    error "回滚失败：恢复 Nginx 站点配置"
    failures=$((failures + 1))
  fi

  # 只有真正动过迁移，才需要用更新前的备份把数据库恢复原状。
  if [[ -f "${UPDATE_STATE_DIR}/migrations-started" ]]; then
    if [[ -f "${UPDATE_STATE_DIR}/db-backup-path" ]]; then
      db_backup="$(head -n 1 "${UPDATE_STATE_DIR}/db-backup-path")"
    fi
    if [[ -z "${db_backup}" || ! -f "${db_backup}" ]]; then
      error "回滚失败：找不到迁移前的数据库备份，数据库可能已被部分迁移。"
      failures=$((failures + 1))
    elif ! restore_database_backup "${db_backup}"; then
      error "回滚失败：从 ${db_backup} 恢复数据库"
      failures=$((failures + 1))
    else
      info "数据库已恢复到迁移前状态：${db_backup}"
    fi
  fi

  # install_and_build_application 内部用 die（exit）报告失败，因此在 if 上下文里
  # （errexit 失效）也能被可靠捕获，失败时退回更新前的构建产物。
  if ! ( set -Eeuo pipefail; install_and_build_application ); then
    warn "回滚后重新构建失败，改用更新前的构建产物。"
    if ! restore_dir_from_snapshot "${UPDATE_STATE_DIR}/web-dist" "${APP_DIR}/apps/web/dist"; then
      error "回滚失败：恢复前端构建产物"
      failures=$((failures + 1))
    fi
    if ! restore_dir_from_snapshot "${UPDATE_STATE_DIR}/api-dist" "${APP_DIR}/apps/api/dist"; then
      error "回滚失败：恢复 API 构建产物"
      failures=$((failures + 1))
    fi
    if ! restore_package_dists "${UPDATE_STATE_DIR}/packages"; then
      error "回滚失败：恢复 workspace 包构建产物"
      failures=$((failures + 1))
    fi
  fi

  if ! systemctl daemon-reload; then
    error "回滚失败：systemctl daemon-reload"
    failures=$((failures + 1))
  fi
  if systemctl is-active --quiet nginx; then
    if ! nginx -t || ! systemctl reload nginx; then
      error "回滚失败：Nginx 校验或重载"
      failures=$((failures + 1))
    fi
  fi

  if [[ "${service_state}" == active ]]; then
    if ! systemctl restart "${SYSTEMD_UNIT}"; then
      error "回滚失败：重启 ${SYSTEMD_UNIT}"
      failures=$((failures + 1))
    elif ! ( set -Eeuo pipefail; wait_for_health ); then
      error "回滚后健康检查未通过。"
      failures=$((failures + 1))
    fi
  else
    warn "更新前服务状态为“${service_state:-未知}”，回滚不启动服务。"
    systemctl stop "${SYSTEMD_UNIT}" >/dev/null 2>&1 || true
  fi

  if ((failures > 0)); then
    error "自动回滚有 ${failures} 个步骤失败。"
    return 1
  fi
  if [[ "$(git -C "${APP_DIR}" rev-parse HEAD)" != "${old_commit}" ]]; then
    error "回滚后 HEAD 不是更新前的 commit。"
    return 1
  fi
  info "自动回滚完成，当前 commit ${old_commit}。"
  return 0
}

print_manual_recovery() {
  local old_commit="" db_backup=""
  if [[ -f "${UPDATE_STATE_DIR}/git-commit" ]]; then
    old_commit="$(head -n 1 "${UPDATE_STATE_DIR}/git-commit")"
  fi
  if [[ -f "${UPDATE_STATE_DIR}/db-backup-path" ]]; then
    db_backup="$(head -n 1 "${UPDATE_STATE_DIR}/db-backup-path")"
  fi
  cat <<EOF

自动回滚未完全成功。请按下面的命令手工恢复，并逐条核对输出：

  # 1) 回到更新前的代码版本
  sudo git -C ${APP_DIR} reset --hard ${old_commit:-<更新前的 commit>}

  # 2) 恢复部署配置、应用环境文件与 systemd/Nginx 配置
  sudo cp -a ${UPDATE_STATE_DIR}/deploy-env ${CONFIG_FILE}
  sudo cp -a ${UPDATE_STATE_DIR}/app-env ${APP_DIR}/.env
  sudo chown ${APP_USER}:${APP_USER} ${APP_DIR}/.env && sudo chmod 600 ${APP_DIR}/.env
  sudo cp -a ${UPDATE_STATE_DIR}/systemd-unit /etc/systemd/system/${SYSTEMD_UNIT}
  sudo cp -a ${UPDATE_STATE_DIR}/nginx-site /etc/nginx/sites-available/${NGINX_SITE}

  # 3) 恢复数据库（-p 会提示输入密码，不要把密码写进命令行）
  gunzip -c ${db_backup:-<迁移前的备份文件>} | sudo mysql -h ${MYSQL_HOST} -P ${MYSQL_PORT} -u ${MYSQL_USER} -p ${MYSQL_DATABASE}

  # 4) 用旧代码重建并重启
  sudo -u ${APP_USER} bash -lc "cd ${APP_DIR} && pnpm install --frozen-lockfile && pnpm build"
  sudo systemctl daemon-reload && sudo nginx -t && sudo systemctl reload nginx
  sudo systemctl restart ${SYSTEMD_UNIT}

  # 5) 验证
  curl -fsS http://127.0.0.1:${API_PORT}/api/health

  备份目录: ${BACKUP_DIR:-${BACKUP_DIR_DEFAULT}}
  本次快照: ${UPDATE_STATE_DIR:-未创建}

EOF
}

update_apply_steps() {
  # 在子 shell 中执行：这里的 die/失败只结束子 shell，由 run_update 统一回滚。
  install_base_dependencies
  install_node_pnpm
  ensure_service_user
  # Sync the application first so compiler image changes shipped with the
  # update are included before the runtime preparation step below.
  safe_git_sync
  publish_portal
  ensure_compiler_runtime
  if [[ "${DB_MODE}" == local ]]; then
    systemctl enable --now mysql 2>/dev/null || systemctl enable --now mariadb
  fi
  verify_database_connection
  normalize_public_scheme
  write_config
  write_application_env
  prepare_persistent_directories
  install_and_build_application
  RUN_SEED=false
  apply_database_migrations
  if database_needs_admin_password; then
    die "数据库迁移后未检测到有效 admin 管理员；请运行 configure 设置唯一密码。"
  fi
  write_systemd_unit
  write_nginx_config
  restart_application
  verify_public_proxy
  ensure_files_certificate
}

run_update() {
  load_runtime_config

  # 先落快照，再改任何东西：构建、迁移、重启、健康检查任一步失败都可回滚。
  begin_update_snapshot

  local rc=0
  set +e
  ( set -Eeuo pipefail; update_apply_steps )
  rc=$?
  set -e
  if ((rc == 0)); then
    info "拉取并更新完成。"
    return 0
  fi

  error "更新失败（退出码 ${rc}），开始自动回滚。"
  if rollback_update; then
    error "更新未完成；已自动回滚到更新前状态（快照 ${UPDATE_STATE_DIR}）。"
  else
    print_manual_recovery
  fi
  exit 1
}

run_configure() {
  collect_settings
  normalize_public_scheme
  show_summary
  if ! confirm_action; then
    warn "已取消配置。"
    return
  fi

  install_base_dependencies
  install_node_pnpm
  ensure_service_user
  [[ -d "${APP_DIR}/.git" ]] || die "部署目录尚无应用代码，请先运行 first。"
  publish_portal
  ensure_compiler_runtime
  prepare_database
  write_config
  write_application_env
  prepare_persistent_directories
  install_and_build_application
  apply_database_migrations
  if database_needs_admin_password; then
    warn "目标数据库尚无 admin 管理员，需要设置初始密码。"
    prompt_admin_password
  fi
  if [[ -n "${ADMIN_PASSWORD}" ]]; then
    set_initial_admin_password
  fi
  write_systemd_unit
  write_nginx_config
  restart_application
  verify_public_proxy
  ensure_files_certificate
  info "配置已保存并应用。"
}

run_status() {
  load_config
  validate_loaded_config
  printf '\nJayson Blog API 服务\n'
  systemctl status "${SYSTEMD_UNIT}" --no-pager || true
  printf '\nNginx 服务\n'
  systemctl status nginx --no-pager || true
  printf '\n健康检查\n'
  if curl -fsS --max-time 5 "http://127.0.0.1:${API_PORT}/api/health"; then
    printf '\nAPI 正常\n'
  else
    printf 'API 不可用\n' >&2
  fi
  if systemctl cat certbot.timer >/dev/null 2>&1; then
    printf '\n证书续期计时器\n'
    systemctl status certbot.timer --no-pager || true
  fi
}

run_start() {
  load_config
  validate_loaded_config
  systemctl start "${SYSTEMD_UNIT}"
  wait_for_health
}

run_stop() {
  load_config
  validate_loaded_config
  systemctl stop "${SYSTEMD_UNIT}"
  info "Jayson Blog API 已停止。"
}

run_restart() {
  load_config
  validate_loaded_config
  restart_application
}

run_logs() {
  load_config
  validate_loaded_config
  journalctl -u "${SYSTEMD_UNIT}" -n 100 -f
}

run_migrate() {
  load_runtime_config
  command -v pnpm >/dev/null 2>&1 || die "缺少 pnpm，请先运行 update 或 first。"
  [[ -f "${APP_DIR}/package.json" ]] || die "应用目录不完整。"
  verify_database_connection
  RUN_SEED=false
  # 走同一入口：先做迁移前备份，再执行迁移。
  apply_database_migrations
  if systemctl cat "${SYSTEMD_UNIT}" >/dev/null 2>&1; then
    restart_application
  fi
  info "数据库迁移完成。"
}

run_ssl() {
  load_runtime_config
  prompt_validated SSL_EMAIL "Let's Encrypt 通知邮箱" "${SSL_EMAIL:-admin@${DOMAIN}}" valid_email
  issue_or_renew_ssl
  ensure_files_certificate
}

show_usage() {
  cat <<'EOF'
Jayson's Blog 部署管理器

用法: sudo ./deploy/manage.sh <command>

命令:
  first       首次部署（配置、依赖、数据库、构建、服务、Nginx、可选 SSL）
  pull        仅安全拉取代码并同步导航页，不构建、不迁移、不重启
  update      安全拉取并安装依赖、迁移、构建和重启
  configure   修改并应用全部部署配置
  status      查看 API、Nginx、健康检查和证书续期状态
  start       启动 API
  stop        停止 API
  restart     重启 API 并执行健康检查
  logs        跟随 API 日志
  migrate     单独执行数据库迁移
  ssl         申请/更新 SSL 并验证自动续期
  help        显示帮助
EOF
}

interactive_menu() {
  local choice
  cat <<'EOF'

==========================================
       Jayson's Blog 部署管理器
==========================================
  1. 首次部署
  2. 仅拉取代码
  3. 拉取并更新
  4. 修改部署配置
  5. 查看状态
  6. 启动服务
  7. 停止服务
  8. 重启服务
  9. 查看日志
 10. 数据库迁移
 11. 申请/更新 SSL
  0. 退出
EOF
  read -r -p '请选择操作: ' choice
  case "${choice}" in
    1) MENU_COMMAND=first ;;
    2) MENU_COMMAND=pull ;;
    3) MENU_COMMAND=update ;;
    4) MENU_COMMAND=configure ;;
    5) MENU_COMMAND=status ;;
    6) MENU_COMMAND=start ;;
    7) MENU_COMMAND=stop ;;
    8) MENU_COMMAND=restart ;;
    9) MENU_COMMAND=logs ;;
    10) MENU_COMMAND=migrate ;;
    11) MENU_COMMAND=ssl ;;
    0) MENU_COMMAND=exit ;;
    *) die "无效选择：${choice}" ;;
  esac
}

main() {
  local command="${1:-}"
  case "${command}" in
    help|-h|--help) show_usage; return ;;
    '') ensure_root "$@"; interactive_menu; command="${MENU_COMMAND}" ;;
    *) ensure_root "$@" ;;
  esac

  case "${command}" in
    exit) return ;;
    status|logs) ;;
    first|pull|update|configure|start|stop|restart|migrate|ssl) acquire_lock ;;
    *) show_usage; die "未知命令：${command}" ;;
  esac

  case "${command}" in
    first) run_first_deploy ;;
    pull) run_pull_only ;;
    update) run_update ;;
    configure) run_configure ;;
    status) run_status ;;
    start) run_start ;;
    stop) run_stop ;;
    restart) run_restart ;;
    logs) run_logs ;;
    migrate) run_migrate ;;
    ssl) run_ssl ;;
  esac
}

if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then
  main "$@"
fi
