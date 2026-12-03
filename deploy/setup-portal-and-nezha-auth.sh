#!/bin/bash
set -euo pipefail

if [[ ${EUID} -ne 0 ]]; then
  echo "this script must run as root" >&2
  exit 1
fi

PORTAL_SRC="${PORTAL_SRC:-/tmp/fjayson-portal}"
NGINX_SRC="${NGINX_SRC:-/tmp/fjayson-nginx}"
PORTAL_ROOT=/var/www/portal
HTPASSWD_DIR=/etc/nginx/htpasswd
AUTH_FILE="$HTPASSWD_DIR/nezha"
AUTH_NOTE=/root/nezha-basic-auth.txt
DATA_DIR=/opt/nezha/dashboard/data
CERTBOT_EMAIL="${CERTBOT_EMAIL:-}"
NEZHA_USER="${NEZHA_USER:-}"

# 任一前置依赖缺失都必须在改动系统之前失败。否则会在删掉 80 端口回退配置、
# 改完数据目录权限之后才中途退出，留下 nginx 无法 reload 的半完成状态。
for required_command in openssl curl certbot nginx systemctl flock; do
  if ! command -v "$required_command" >/dev/null 2>&1; then
    echo "missing required command: $required_command" >&2
    exit 1
  fi
done
for required_template in nezha.conf portal.conf; do
  if [[ ! -f "$NGINX_SRC/$required_template" ]]; then
    echo "missing nginx template: $NGINX_SRC/$required_template" >&2
    exit 1
  fi
done

# 凭据生成（读取分支 → 写 htpasswd → 写 note）必须互斥：并发执行两次会让
# htpasswd 里是 A 的哈希、note 里是 B 的口令，之后谁也对不上。
exec 9>"/run/lock/fjayson-nezha-auth.lock"
if ! flock -n 9; then
  echo "another setup-portal-and-nezha-auth.sh is already running" >&2
  exit 1
fi

mkdir -p "$PORTAL_ROOT" /var/www/letsencrypt "$HTPASSWD_DIR"
chmod 755 "$PORTAL_ROOT" /var/www/letsencrypt
# nginx worker 进程以非 root 身份读取 htpasswd，目录和文件都必须对它可见
chmod 755 "$HTPASSWD_DIR"

if [[ ! -f "$PORTAL_SRC/index.html" || ! -f "$PORTAL_SRC/styles.css" ]]; then
  echo "missing portal files in $PORTAL_SRC" >&2
  exit 1
fi
install -m 644 "$PORTAL_SRC/index.html" "$PORTAL_ROOT/index.html"
install -m 644 "$PORTAL_SRC/styles.css" "$PORTAL_ROOT/styles.css"

AUTH_STATE=/run/fjayson-nezha-auth-state
python3 - "$AUTH_STATE" <<'PY'
import os
import pathlib
import secrets
import stat
import subprocess
import sys

auth_file = pathlib.Path("/etc/nginx/htpasswd/nezha")
note_file = pathlib.Path("/root/nezha-basic-auth.txt")
username = "jayson"

def apr1_hash(password: str) -> str:
    """nginx 的 basic auth 只认 apr1/SHA/bcrypt 这几种格式；Python 3.13 起 crypt 模块已移除。"""
    try:
        result = subprocess.run(
            ["openssl", "passwd", "-apr1", "-stdin"],
            input=password,
            capture_output=True,
            text=True,
            check=True,
        )
    except FileNotFoundError:
        sys.exit("openssl is required to generate the htpasswd entry")
    except subprocess.CalledProcessError as error:
        sys.exit(f"openssl passwd failed: {error.stderr.strip()}")
    hashed = result.stdout.strip()
    if not hashed.startswith("$apr1$"):
        sys.exit("openssl did not return an apr1 hash")
    return hashed

def write_private(path: pathlib.Path, text: str) -> None:
    """先以 0600 创建再写入，避免 umask 让明文口令短暂可读。"""
    descriptor = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(descriptor, "w", encoding="utf-8") as handle:
        handle.write(text)

auth_exists = auth_file.is_file() and auth_file.stat().st_size > 0
note_exists = note_file.is_file()
# 结束时的提示必须和实际状态一致，所以把判定结果交给外层 shell
state_file = pathlib.Path(sys.argv[1])

def read_note_password() -> str:
    if not note_exists:
        return ""
    for line in note_file.read_text(encoding="utf-8").splitlines():
        if line.startswith("password:"):
            return line.split(":", 1)[1].strip()
    return ""

def apr1_verify(password: str, auth_line: str) -> bool:
    """apr1 哈希自带 salt，用它重算一遍就能判断 note 里的口令是否仍然有效。"""
    hashed = auth_line.strip().split(":", 1)[-1]
    parts = hashed.split("$")
    if len(parts) != 4 or parts[1] != "apr1":
        return False
    result = subprocess.run(
        ["openssl", "passwd", "-apr1", "-salt", parts[2], "-stdin"],
        input=password,
        capture_output=True,
        text=True,
        check=True,
    )
    return secrets.compare_digest(result.stdout.strip(), hashed)

if auth_exists and note_exists:
    # 只说 reuse 是不够的：note 可能记录的是上一轮口令，运维照着它会登录失败
    password = read_note_password()
    if password and apr1_verify(password, auth_file.read_text(encoding="utf-8")):
        print("reuse existing nezha basic auth")
        state = "note_ok"
    else:
        print(
            "warning: the password in the note does not match the existing htpasswd entry;"
            " the note is stale, use the htpasswd file or reset the password",
            file=sys.stderr,
        )
        state = "note_stale"
elif auth_exists:
    # 只丢了记录文件时绝不能覆盖已有口令，否则后台会突然登录失败
    print("nezha basic auth exists but the note is missing; keeping the existing password")
    # 口令只有 apr1 哈希，无法反推出明文，不能假装记录文件还在
    print(
        "warning: the existing password cannot be recovered;"
        " delete the htpasswd entry and re-run this script to reset it",
        file=sys.stderr,
    )
    state = "note_missing"
elif note_exists:
    # 有记录但凭证被删：按记录里的口令重新生成，保证两者一致
    password = ""
    for line in note_file.read_text(encoding="utf-8").splitlines():
        if line.startswith("password:"):
            password = line.split(":", 1)[1].strip()
    if not password:
        password = secrets.token_urlsafe(18)
    write_private(auth_file, f"{username}:{apr1_hash(password)}\n")
    # [132] note 存在但缺少 password 行时会生成新口令，必须同步写回 note，
    # 否则运维拿到的记录文件里没有可用密码。
    write_private(
        note_file,
        "Nezha nginx basic auth\n"
        f"username: {username}\n"
        f"password: {password}\n"
        "realm: Nezha Admin\n"
        "protects: /dashboard and /api/v1/login\n",
    )
    note_file.chmod(stat.S_IRUSR | stat.S_IWUSR)
    print("recreated nezha basic auth from the existing note")
    state = "recreated"
else:
    password = secrets.token_urlsafe(18)
    write_private(auth_file, f"{username}:{apr1_hash(password)}\n")
    write_private(
        note_file,
        "Nezha nginx basic auth\n"
        f"username: {username}\n"
        f"password: {password}\n"
        "realm: Nezha Admin\n"
        "protects: /dashboard and /api/v1/login\n",
    )
    print("created nezha basic auth")
    state = "created"

# 口令哈希本身不是机密，但必须让 nginx worker 读得到
auth_file.chmod(stat.S_IRUSR | stat.S_IWUSR | stat.S_IRGRP | stat.S_IROTH)
state_file.write_text(state + "\n", encoding="utf-8")
PY

if [[ -d "$DATA_DIR" ]]; then
  if [[ -z "$NEZHA_USER" ]] && id -u nezha >/dev/null 2>&1; then
    NEZHA_USER=nezha
  fi
  skip_data_dir_perms=0
  if [[ -n "$NEZHA_USER" ]] && ! id -u "$NEZHA_USER" >/dev/null 2>&1; then
    # 用户名拼错时 chown 会在 set -e 下直接中断，数据目录权限被改到一半就退出
    echo "warning: NEZHA_USER=$NEZHA_USER does not exist, skipping ownership changes on $DATA_DIR" >&2
    NEZHA_USER=""
    skip_data_dir_perms=1
  fi
  if ((skip_data_dir_perms == 0)); then
    if [[ -n "$NEZHA_USER" ]]; then
      # 只改权限不改属主会把非 root 运行的 Nezha 锁在数据目录外面
      chown -R "$NEZHA_USER":"$NEZHA_USER" "$DATA_DIR"
      chmod 700 "$DATA_DIR"
      find "$DATA_DIR" -maxdepth 1 -type f -exec chmod 600 {} +
    else
      # 找不到 nezha 用户时无法确定运行身份：只有目录当前属于 root 才收紧权限，
      # 否则 chmod 700 会把以其他用户运行的 Nezha 锁在数据目录外面
      data_dir_owner=$(stat -c '%U' "$DATA_DIR")
      if [[ "$data_dir_owner" == root ]]; then
        echo "warning: no nezha user found, tightening permissions on root-owned $DATA_DIR" >&2
        chmod 700 "$DATA_DIR"
        find "$DATA_DIR" -maxdepth 1 -type f -exec chmod 600 {} +
      else
        echo "warning: no nezha user found and $DATA_DIR is owned by $data_dir_owner, leaving its permissions untouched" >&2
      fi
    fi
  fi
fi

install -m 644 "$NGINX_SRC/nezha.conf" /etc/nginx/sites-available/nezha
ln -sfn /etc/nginx/sites-available/nezha /etc/nginx/sites-enabled/nezha

cat > /etc/nginx/sites-available/portal-http <<'EOF'
server {
    listen 80;
    listen [::]:80;
    server_name fjayson.com www.fjayson.com;

    location ^~ /.well-known/acme-challenge/ {
        root /var/www/letsencrypt;
        default_type text/plain;
        try_files $uri =404;
    }

    location / {
        root /var/www/portal;
        index index.html;
        try_files $uri $uri/ /index.html;
    }
}
EOF
ln -sfn /etc/nginx/sites-available/portal-http /etc/nginx/sites-enabled/portal-http
rm -f /etc/nginx/sites-enabled/portal

nginx -t
systemctl reload nginx

# certbot 的非交互模式必须明确给出邮箱或显式声明不注册账号，否则会卡在提示上
if [[ -n "$CERTBOT_EMAIL" ]]; then
  certbot certonly --webroot -w /var/www/letsencrypt \
    -d fjayson.com -d www.fjayson.com \
    --non-interactive --agree-tos --email "$CERTBOT_EMAIL" --keep-until-expiring \
    --cert-name fjayson.com
else
  certbot certonly --webroot -w /var/www/letsencrypt \
    -d fjayson.com -d www.fjayson.com \
    --non-interactive --agree-tos --register-unsafely-without-email --keep-until-expiring \
    --cert-name fjayson.com
fi

install -m 644 "$NGINX_SRC/portal.conf" /etc/nginx/sites-available/portal
# 80 端口的回退配置要等 443 站点通过校验后才能撤掉。原来的顺序是先删
# portal-http 再 nginx -t，一旦校验失败，磁盘上就没有任何监听 80 的配置，
# reload 之后整站（含证书续期路径）都不可用。
portal_http_link=/etc/nginx/sites-enabled/portal-http
portal_http_was_enabled=0
if [[ -L "$portal_http_link" ]]; then
  portal_http_was_enabled=1
  portal_http_backup=$(readlink "$portal_http_link")
fi
ln -sfn /etc/nginx/sites-available/portal /etc/nginx/sites-enabled/portal
rm -f "$portal_http_link"

if ! nginx -t; then
  if ((portal_http_was_enabled)); then
    ln -sfn "$portal_http_backup" "$portal_http_link"
    echo "nginx -t failed with portal.conf, restored $portal_http_link" >&2
  fi
  exit 1
fi
systemctl reload nginx

echo "=== auth note ==="
# 不要把口令打到 stdout：部署日志会被长期保留
auth_state=$(cat "$AUTH_STATE" 2>/dev/null || echo unknown)
case "$auth_state" in
  note_ok | recreated | created)
    echo "credentials stored in $AUTH_NOTE (owner root, mode 600)"
    ;;
  note_stale)
    echo "WARNING: $AUTH_NOTE 里的口令与 $AUTH_FILE 中的哈希不一致，该记录文件已过期" >&2
    echo "WARNING: 请使用 htpasswd 中现存口令，或删除 $AUTH_FILE 后重跑本脚本重置" >&2
    ;;
  *)
    echo "WARNING: $AUTH_NOTE 不存在，现有口令无法取回（只保存了 apr1 哈希）" >&2
    echo "WARNING: 请删除 $AUTH_FILE 后重跑本脚本以重新生成凭据" >&2
    ;;
esac
echo "=== db perms ==="
# 文件可能不存在：直接 stat 全部路径会在 set -e 下中断脚本
existing_paths=()
for candidate in "$DATA_DIR" "$DATA_DIR/sqlite.db" "$DATA_DIR/config.yaml" "$AUTH_FILE"; do
  if [[ -e "$candidate" ]]; then
    existing_paths+=("$candidate")
  fi
done
if ((${#existing_paths[@]})); then
  stat -c '%a %U:%G %n' "${existing_paths[@]}"
fi

echo "=== local checks ==="
check_failed=0
check_status() {
  local label="$1" expected="$2" actual="$3"
  if [[ ! "$actual" =~ ^($expected)$ ]]; then
    echo "$label unexpected status $actual" >&2
    check_failed=1
  fi
}

status=$(curl -sS -o /dev/null -w "%{http_code}" -H "Host: fjayson.com" http://127.0.0.1/ || true)
echo "portal80:$status"
check_status portal80 '200|301|302|308' "$status"

# 用 127.0.0.1 做 URL 时 --resolve 并不生效，且 TLS 握手里没有 SNI，
# nginx 只会落到默认 server，断言随时可能是别的站点在应答。改成真实域名 + --resolve。
status=$(curl -sS -o /dev/null -w "%{http_code}" --resolve fjayson.com:443:127.0.0.1 https://fjayson.com/ --insecure || true)
echo "portal443:$status"
check_status portal443 '200|301|302|308' "$status"

status=$(curl -sS -o /dev/null -w "%{http_code}" --resolve status.fjayson.com:443:127.0.0.1 https://status.fjayson.com/ --insecure || true)
echo "status:$status"
check_status status '200|301|302|308' "$status"

status=$(curl -sS -o /dev/null -w "%{http_code}" --resolve status.fjayson.com:443:127.0.0.1 https://status.fjayson.com/dashboard --insecure || true)
echo "dash:$status"
check_status dash '401' "$status"

status=$(curl -sS -o /dev/null -w "%{http_code}" --resolve blog.fjayson.com:443:127.0.0.1 https://blog.fjayson.com/ --insecure || true)
echo "blog:$status"
check_status blog '200|301|302|308' "$status"

status=$(curl -sS -o /dev/null -w "%{http_code}" --resolve pm.fjayson.com:443:127.0.0.1 https://pm.fjayson.com/ --insecure || true)
echo "pm:$status"
check_status pm '200|301|302|308' "$status"

if ((check_failed)); then
  echo "one or more local checks failed" >&2
  exit 1
fi
echo "all local checks passed"
