# Jayson's Blog 生产部署

`deploy/manage.sh` 是 Jayson's Blog 的 Debian/Ubuntu 单服务器部署入口。它统一管理安全同步、依赖安装、MySQL、Docker 编译沙箱、构建、systemd、Nginx 和 HTTPS。脚本需以 root 身份或具备 sudo 权限的用户运行：

```bash
chmod +x deploy/manage.sh
sudo ./deploy/manage.sh
```

也可直接执行某个命令，例如 `sudo ./deploy/manage.sh first`。首次部署前准备 Git 仓库地址、域名（HTTPS 时必需）、服务器公网 IP，以及云数据库模式所需连接信息。建议使用干净的 Debian 12 或 Ubuntu 22.04/24.04，保证 80、443 端口未被其他服务占用。

## 命令

| 命令 | 实际行为 |
| --- | --- |
| `first` | 收集配置与管理员密码，安装依赖，克隆代码，准备数据库，安装项目依赖、迁移、可选 seed、构建，并创建/启动 systemd 和 Nginx；可选申请 SSL。 |
| `pull` | 仅安全拉取并快进远程代码，并把 `apps/portal` 同步到 `/var/www/portal`；不安装依赖、不迁移、不构建、不重启。 |
| `update` | 安全拉取，安装系统与 Node/pnpm 依赖，验证数据库，安装项目依赖、构建、迁移、更新服务/Nginx 并重启；改动前先落快照，任一步失败会自动回滚（见“更新失败自动回滚”）。 |
| `configure` | 重新收集并应用部署和数据库配置（包括数据库密码）；安装依赖、准备/验证数据库、迁移、构建、更新服务/Nginx 并重启。 |
| `status` | 查看 API、Nginx、本地健康检查和存在时的 Certbot 定时器状态。 |
| `start` | 启动 API 并等待健康检查成功。 |
| `stop` | 停止 API。 |
| `restart` | 重启 API 并等待健康检查成功。 |
| `logs` | 跟随查看 API 的 systemd 日志。 |
| `migrate` | 单独验证数据库，先做迁移前备份再执行迁移；若 systemd 服务已存在，随后会重启 API。 |
| `ssl` | 申请/续用 Let's Encrypt 证书，启用 HTTPS 和自动续期，并执行续期演练。 |

不带命令时脚本显示交互菜单。常规发布使用 `update`；只想取得远程代码且不影响线上运行时使用 `pull`。

## 首次部署

首次部署会校验安装目录、仓库、分支、域名、端口、数据库标识符和服务用户。应用目录仅允许位于 `/var/www`、`/srv` 或 `/opt` 下。API 监听 `127.0.0.1` 上配置的端口，默认端口为 `5180`，公网流量由 Nginx 转发。

脚本固定使用 Node.js 22 和 pnpm `11.22.0`。它会安装 Git、curl、CA 证书、GnuPG、OpenSSL、编译工具、Nginx、Docker、MySQL 客户端和 `util-linux`；本地数据库模式还会安装默认 MySQL 服务端。因此目标服务器需能访问系统软件源和 NodeSource。

`/tools/puml` 绘图工具还需要 Java 17 或更新版本（`apt install openjdk-17-jre-headless`）和中文字体（`apt install fonts-noto-cjk`，缺字体时中文标签会掉字形），这两项不在脚本自动安装范围内。装完执行 `pnpm --filter @jayson-blog/api puml:install` 下载 `plantuml.jar`。类图、ER 图、组件图默认用 `graphviz`（`apt install graphviz`）排版，没装时会自动改用 PlantUML 自带的 Smetana 布局。

GitHub 下载加速的字节流量**不经过本服务器**。本服务器只运行主站 API，负责解析链接、签发 ticket 和 302 跳转；真正下载文件的加速节点部署在另一台高带宽服务器上（步骤见 `docs/github-accelerator-deploy.md`，协议见 `docs/github-accelerator.md` 第 8 节）。因此本服务器只需在 `<APP_DIR>/.env` 中增加 `GITHUB_ACCEL_BASE_URL` 与 `GITHUB_ACCEL_SECRET` 两个必填变量（另有两个可选项 `GITHUB_ACCEL_TIMEOUT_MS`、`GITHUB_ACCEL_TICKET_TTL_MINUTES`），不需要安装或运行任何节点进程。两个变量缺失时 `/tools/github` 页面仍可访问，会显示"加速节点未配置"，其余功能不受影响。

在线编译器使用 Docker 作为执行边界。首次部署、更新和重新配置会启动 Docker daemon，将编译器服务用户加入 `docker` 组，并预拉取 JavaScript/TypeScript、Python、Java、C/C++、C#、Go、Rust、PHP、Ruby、Kotlin、Swift 和 Bash 镜像。每次任务仍由 API 以 `--network=none`、非 root 用户、只读根文件系统、临时 `/tmp`、CPU/内存/PID 和超时限制启动一次性容器；代码和标准输入不会写入数据库。请确保服务器允许安装 Docker 并有足够磁盘空间保存这些镜像。

### 在线编译器镜像拉取失败

`apps/api/src/compiler.ts` 运行时固定使用 `docker run --pull=never`，镜像必须在部署阶段就以原始名称存在本机。服务器直连 Docker Hub 或 `mcr.microsoft.com` 时可能被重置连接（典型报错 `read: connection reset by peer`），部署脚本按以下顺序处理：

1. 直连拉取（默认 2 次）；
2. 失败后改用 `docker.m.daocloud.io` 镜像站拉取，再 `docker tag` 回原始名称；
3. 仍有镜像缺失时部署直接失败，避免把问题留到用户运行时。

已经部署好的服务器可以单独修复，不必重新构建：

```bash
sudo bash deploy/pull-compiler-images.sh
```

脚本默认读取 `/var/www/jayson-blog`，可用 `APP_DIR` 指定其他目录；`COMPILER_IMAGE_MIRROR_PREFIX` 可换镜像站，`COMPILER_IMAGE_PULL_ATTEMPTS` 可调重试次数。执行完确认镜像齐全：

```bash
docker image ls --format '{{.Repository}}:{{.Tag}}' | grep -E 'python|node|temurin|gcc|dotnet|golang|rust|php|ruby|kotlin|swift|bash'
```


首次部署必须以隐藏输入方式两次输入 `admin` 的初始密码。密码须为 12 至 128 位且不能含换行；脚本会先完成迁移和可选 seed，再通过 CLI 写入该密码并验证。seed 不会创建或修改管理员凭据。

向导默认**不**初始化演示数据。若选择初始化，脚本才执行 `pnpm db:seed`；seed 只写入演示内容，不包含任何管理员默认凭据。

## 配置文件与数据库密码

部署参数保存在：

```text
/etc/jayson-blog/deploy.env
```

脚本创建 `/etc/jayson-blog` 时设为 `700`，并将该文件设为 `600`。它保存应用路径、仓库、分支、域名、端口、运行用户、数据库模式、数据库非敏感连接参数，以及可选的 `BACKUP_DIR`（默认 `/var/backups/jayson-blog`）和 `BACKUP_KEEP`（默认 7，范围 1–100）；数据库密码、令牌和私钥不会写入其中。

应用运行时配置位于：

```text
<APP_DIR>/.env
```

脚本拒绝写入符号链接，原子写入此文件并设为 `600`，所有者是 API 服务用户。它包含数据库连接信息、应用端口与生产环境变量。为可靠表示任意复杂云数据库密码，脚本以 `MYSQL_PASSWORD_BASE64` 保存 Base64 编码的密码，而不是直接写入 `MYSQL_PASSWORD`。Base64 不是加密，文件权限才是保密边界；不要手工修改、提交、共享或记录其内容。

### 本地 MySQL

选择本地数据库后，脚本使用 `127.0.0.1:3306`，启动 MySQL/MariaDB，创建配置的数据库及专用应用账户，并授予该库权限。应用密码可留空由脚本生成；MySQL root 可使用 socket 登录，不能时需输入 root 密码。生产环境不要直接使用 `.env.example` 中的任何示例凭据（包括 `change-this-password`），也不要把 3306 暴露到公网。

### 云 MySQL

选择云数据库后，脚本不会创建实例或数据库，只收集主机、端口、数据库名、用户名和密码，并用目标库执行连接验证。数据库和拥有迁移权限的账户必须由云厂商或运维人员预先创建。安全组/防火墙应仅允许本服务器访问数据库端口；TLS、备份和高可用等设置按云厂商文档配置。

## 代码同步与持久化数据

首次克隆会先在应用父目录创建 `.jayson-blog-clone.*` 临时目录，只有 `git clone` 成功后才移动到应用目录；克隆失败不会改动目标目录，可能留下临时目录供人工检查或删除。

已有仓库使用 fetch、切换目标分支和 `merge --ff-only` 同步。受 Git 跟踪文件有本地修改、分支已分叉或远程版本不匹配时会中止；脚本不使用 `git clean` 或破坏性 reset，也不删除未跟踪持久化数据。

上传文件位于 `<APP_DIR>/uploads`，用户空间位于 `<APP_DIR>/uploads/user-space`，管理员网盘文件位于 `<APP_DIR>/uploads/admin-drive`。脚本会为服务用户创建和授权这些目录；更新、重新配置和同步时不得删除它们或 `.env`。

`update` 会在改动任何文件前记录 Git commit、systemd/Nginx 配置、两处环境文件和构建产物快照；迁移开始前强制生成数据库备份，任何一步失败都会自动回滚。`configure` 仍会运行 `pnpm install --frozen-lockfile`、`pnpm db:migrate` 和 `pnpm build`，但它是重新配置流程，不具备 `update` 的整站自动回滚。迁移可能修改线上数据结构，务必选择合适维护窗口；云数据库还应同时启用厂商快照。

## 更新失败自动回滚

执行 `sudo ./deploy/manage.sh update` 时，脚本会先把更新前状态写到 `/var/backups/jayson-blog/update-state/update-<时间>/`（目录权限 `700`，默认保留最近 5 份）：

- Git commit 与分支、服务当前是否 active；
- systemd 单元、Nginx 站点配置、`/etc/jayson-blog/deploy.env`、`<APP_DIR>/.env`；
- `apps/web/dist`、`apps/api/dist` 以及各 workspace `packages/*/dist`。

迁移开始前还会生成 `pre-migrate-<时间>.sql.gz`（权限 `600`，保留最近 `BACKUP_KEEP` 份）。保留策略只匹配脚本生成的 `pre-migrate-*.sql.gz`，不会删除手工放进同一目录的 dump。

更新过程中任一步失败，脚本会依次尝试：`git reset --hard` 回到旧 commit、恢复配置与构建产物、按需从迁移前备份恢复数据库、`daemon-reload`/Nginx 校验重载、按更新前状态重启服务并做健康检查。回滚后若重新构建失败，会退回快照里的旧 dist。若自动回滚仍有步骤失败，脚本会打印逐条可复制的手工恢复命令，并以非零状态退出。

注意：数据库回滚是整库覆盖，迁移开始后到回滚之间产生的真实写入会丢失；`uploads/` 和持久化文件不会被删除或恢复。`configure` 和 `first` 不提供同样的整站回滚。首次使用前请在一台可丢弃的演练机验证 `mysqldump`/`mysql` 客户端、备份目录磁盘空间和 systemd 单元路径。

## 服务与 Nginx

systemd 服务运行 `<APP_DIR>/apps/api/dist/server.js`，工作目录是 `<APP_DIR>/apps/api`，环境文件是 `<APP_DIR>/.env`。服务以配置的非 root 系统用户运行，并仅允许写入 `<APP_DIR>/uploads` 与 `<APP_DIR>/.compiler-work`；后者是 Docker daemon 可见的临时编译工作目录。为启动 Docker 沙箱，服务还通过 `SupplementaryGroups=docker` 访问 Docker socket。排障时可使用：

```bash
sudo ./deploy/manage.sh status
sudo ./deploy/manage.sh logs
sudo systemctl status jayson-blog
sudo journalctl -u jayson-blog -n 200 --no-pager
```

Nginx 提供 `<APP_DIR>/apps/web/dist` 的静态文件，并把 `/api/` 反代到本机 API。站点配置以临时文件生成，先经独立及完整 `nginx -t` 校验，失败会恢复旧配置。普通上传请求体限制为 64 MB。管理员网盘 `POST /api/admin/drive` 单独放宽到约 2.15 GB，并把上传和下载代理超时放到 2 小时。下载响应关闭代理缓冲，且不设置 `limit_rate`。当前面的 CDN 用 HTTP 回源时，把 `SERVE_HTTP_ORIGIN=true` 写进部署配置，80 端口会转到本机 HTTPS，而不是再跳回公网地址。

当站点域名是 `blog.fjayson.com`，或部署配置里写了 `FILES_DOMAIN` 时，脚本会额外启用文件下载站。公开链接形如 `https://files.fjayson.com/<token>/<文件名>`，由该站点反代到 `/api/files/`。证书通过 webroot 单独申请；申请失败时下载站的源站保持 HTTP，不回滚博客站点。博客已经启用 HTTPS 时，公开链接仍写成 HTTPS。更新时只要存在任一启用中的管理员且密码不是初始占位哈希，就不会要求把用户名改回 `admin`。

## HTTPS、webroot 与自动续期

在 DNS 的 A/AAAA 记录已解析到本机并且公网可访问 80 端口后执行：

```bash
sudo ./deploy/manage.sh ssl
```

脚本安装 `certbot`，不使用 Certbot 的 Nginx 插件。它先让 Nginx 在 `/.well-known/acme-challenge/` 提供 `/var/www/letsencrypt`，再通过 `certbot certonly --webroot` 申请或续用证书。首次无证书申请失败时，站点会保持 HTTP 可用；已有证书续期失败时，现有 HTTPS 配置不会被覆盖。

成功后脚本写入 HTTPS 配置、将 HTTP 跳转至 HTTPS、写入 Nginx 重载 deploy hook、启用 `certbot.timer`，重启 API 并执行 `certbot renew --dry-run`。可检查定时器：

```bash
sudo systemctl status certbot.timer
sudo certbot renew --dry-run
```

证书申请失败通常是 DNS 未生效、80 端口被防火墙/其他 Web 服务拦截，或输入的不是裸域名。域名输入不得含协议、路径或端口。

## 备份与恢复

`update` 和 `migrate` 会在迁移前自动创建 `pre-migrate-*.sql.gz`；`update` 还会保存更新快照。手工发布、大版本升级或数据库配置调整前，仍建议额外备份数据库和上传目录：

```bash
sudo mysqldump --single-transaction --routines --triggers -u <db_user> -p <db_name> > jayson-blog-$(date +%F).sql
sudo tar -C <APP_DIR> -czf jayson-blog-uploads-$(date +%F).tar.gz uploads
```

云数据库应优先启用快照、自动备份和时间点恢复，并保存独立逻辑备份。备份含用户数据，应加密、限制访问并放在独立存储；应定期演练恢复。恢复时先停止 API，恢复数据库和 `uploads/`，核对 `.env` 与权限，再启动服务并通过 `status` 或 `GET /api/health` 验证。

## 限制与安全边界

此脚本只支持 Debian/Ubuntu、apt 与 systemd 的单服务器部署，不替代多节点发布、容器编排、数据库高可用、对象存储、CDN/WAF 或监控告警。Windows 开发机不能实际执行 apt、systemd、Nginx 或 Certbot；首次部署必须在目标 Linux 服务器完成。

脚本不会替用户决定域名、DNS、云数据库权限、安全组、防火墙及备份保留策略。建议限制 SSH 登录，启用系统安全更新，保护 `/etc/jayson-blog/deploy.env` 和 `<APP_DIR>/.env` 的读取权限，定期检查日志、磁盘空间、备份可恢复性和证书续期状态。
