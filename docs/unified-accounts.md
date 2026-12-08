# 统一账号接入

博客可作为 OpenID Connect 客户端接入 Keycloak。账号中心负责统一注册、密码和邮箱验证。博客使用身份提供方 `iss` 和用户标识 `sub` 查找本地用户，评论、网盘、知识库和权限继续关联原有的 `comment_users.id`。

## 配置 Keycloak

1. 部署 Keycloak，创建供各项目共用的 Realm，例如 `jayson`。生产环境使用 HTTPS 和持久化数据库。参考 [Keycloak 服务端配置](https://www.keycloak.org/server/configuration)。
2. 创建 `jayson-blog` 客户端。开启 `Client authentication` 和 `Standard flow`，使用客户端密钥认证。把 PKCE 方法设为 `S256`，填写精确的回调地址 `https://blog.fjayson.com/api/auth/oidc/callback`。需要在本地联调时，使用单独的开发客户端和回调 `http://localhost:5174/api/auth/oidc/callback`。
3. 给客户端分配 `profile` 和 `email` 客户端范围，确保昵称、邮箱及邮箱验证状态可以出现在 ID Token 中。需要开放注册和密码找回时，在 Realm 登录设置中打开对应功能并配置 SMTP。博客如果启用了邮箱注册验证，只有 Keycloak 标记为已验证的邮箱才能创建博客资料。参考 [Keycloak 管理指南](https://www.keycloak.org/docs/latest/server_admin/)。
4. 为其他项目在同一个 Realm 创建各自的客户端和回调地址。没有本地账号时，项目可以在首次登录时建立用户记录。已有本地账号时，先核验原凭据再绑定。浏览器会在账号中心复用已有会话。

## 博客主题和注册验证

用 JDK 21 和 Maven 运行 `mvn -f deploy/keycloak/pom.xml package`，将生成的 `deploy/keycloak/target/jayson-keycloak.jar` 放入 Keycloak 的 `providers/`。使用优化镜像时，在重启前运行 `kc.sh build`；普通启动时，Keycloak 会在下一次启动加载扩展。扩展的 Keycloak 版本由 `pom.xml` 指定。

构建需要完整仓库，博客与 Keycloak 共用 `packages/site-shell/blog-shell.css`。账号页的作者、公告、分类、标签和统计来自博客的公开 `/api/site`。部署主题时同步发布博客前端和 API，API 根据 `BLOG_OIDC_ISSUER` 允许认证域名读取这份公开数据。

在账号中心所在的服务器上，提供 `KEYCLOAK_ADMIN_URL`、`KEYCLOAK_REALM`、`KEYCLOAK_ADMIN_USER` 和 `KEYCLOAK_ADMIN_PASSWORD`，运行 `node deploy/keycloak/apply-realm.mjs`。可以用 `KEYCLOAK_REALM_BACKUP` 指定文件路径，保存原来的主题、注册流程绑定和用户资料设置。脚本为当前 Realm 启用博客风格的登录和账号管理主题以及注册邮件验证，并在 `profile` 范围加入 `nickname`。Keycloak 的 SMTP 设置用于发送注册验证码。

注册填写账号、邮箱、昵称和密码。先输入图片中由英文字母和数字组成的六位图形验证码，再请求六位数字邮箱验证码。邮件验证码有效期为 10 分钟，校验成功后会将该邮箱标为已验证。图形验证码的字形来自 [Noto Sans SC](https://fonts.google.com/specimen/Noto+Sans+SC)，渲染时会加入扭曲和干扰线。

运行 Realm 配置脚本时可用 `JAYSON_AVATAR_BLOG_ORIGIN` 启用注册头像，值为博客前台来源，例如 `https://blog.fjayson.com`。`JAYSON_AVATAR_CLIENT_ID` 默认使用 `jayson-blog`，应与博客的 `BLOG_OIDC_CLIENT_ID` 匹配。注册页会读取博客配置的预设头像，并在博客允许上传图片时提供自定义头像上传。首次创建博客资料时使用注册选择的头像。已有博客账号绑定后继续使用该账号的头像。

## 配置博客

对博客数据库运行 `pnpm db:migrate`，然后在 API 使用的 `.env` 中设置以下值并重启 API。示例域名需替换成实际部署地址。客户端密钥由 Keycloak 客户端的 Credentials 页面提供。

```dotenv
BLOG_OIDC_ISSUER=https://auth.fjayson.com/realms/jayson
BLOG_OIDC_CLIENT_ID=jayson-blog
BLOG_OIDC_CLIENT_SECRET=<client secret>
BLOG_OIDC_PUBLIC_ORIGIN=https://blog.fjayson.com
```

`BLOG_OIDC_PUBLIC_ORIGIN` 可省略，此时读取 `CLIENT_ORIGIN`。整个 `/api/auth/oidc/` 路径必须能通过博客前台域名反代到 API，以便回调和后续请求共用浏览器 Cookie。仓库现有 Nginx 部署和 Vite 开发配置已经代理 `/api/`。反向代理如记录完整请求地址，应对回调路径省略查询参数，避免将短期授权码写入访问日志。移除三个身份提供方配置并重启 API，即可恢复原注册入口。

## 首次登录与已有账号

- 已有博客账号的用户先登录账号中心，再选择「绑定已有博客账号」，输入原博客账号或邮箱及密码。绑定后可以从账号中心直接登录原博客账号。博客只在验证旧密码后建立关联。
- 新用户在账号中心注册后，选择「首次使用博客，创建资料」。博客自动建立用户资料，沿用站点的登录、注册和邮箱验证开关。若已验证邮箱与现有博客记录冲突，页面会要求验证并绑定老账号。
- 原博客账号的本地登录和密码找回仍可用。旧账号的 WebDAV 客户端继续使用原凭据。通过统一账号新建的博客资料没有博客密码，可使用网页云盘。桌面 WebDAV 挂载需要单独的博客凭据。注册后如需修改统一账号密码，在账号中心操作。
- 博客退出操作结束本站会话。账号中心自己的会话可在 Keycloak 账号页面管理。博客后台管理员继续使用后台账号入口。
