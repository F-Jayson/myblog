# 安全与功能分批修复 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 按可独立合并的批次，修掉知识库授权放得过宽、管理员角色不生效、验证码与登录的弱点，以及 WebDAV、PlantUML、GitHub 加速节点上已经核对过的问题。

**Architecture:** 每一批只改一个边界，并先写会失败的测试。知识库用一个纯函数统一「空的库列表表示没有任何库」。管理员账号变更只允许 `superadmin` 与既有的 legacy 令牌。邮箱验证码按用途分列。OAuth 同意页改成和服务端实际签发的权限一致，不新开放敏感 scope。WebDAV 不再把可执行内容 inline 出去，认证缓存以数据库里的口令哈希为准。登录校验改成异步 scrypt。PlantUML 不再使用会监听所有网卡的 picoweb。加速节点默认关闭公开下载，并且默认不信任转发头。

**Tech Stack:** Node.js 22、TypeScript、Express 5、Zod、MySQL 8、`node:test`、JDK 17（仅 PlantUML 批次）。

## Global Constraints

- 已发布的 `database/migrations/*.sql` 不修改。表结构变更写进 `database/schema.sql` 的幂等语句，并另加一份新的迁移文件。
- 不改变 `scrypt$salt$hash` 的存储格式，也不强制已有用户重新设置密码。
- 设备授权接口已经要求 `allowedLibraryIds.min(1)`。已签发且库列表非空的令牌必须继续可用。
- 库列表为空的旧 OAuth 令牌会从「远程 MCP 视为全部库」收紧为「不能访问任何库」。这是有意的。使用者重新授权即可。
- `ADMIN_API_TOKEN` 对应的 `legacy` 角色仍可管理管理员账号，避免只配置了旧令牌的部署被锁在账号页外面。普通 `admin` 不可以。
- 不引入 Redis，也不把限流改成跨进程存储。
- 不通过 OAuth 新签发 `kb:publish`、`kb:share`、`kb:delete`、`kb:export`。
- 界面文案使用简体中文。
- 当前工作区在 `main` 上已有大量无关改动。每一批提交只 `git add` 本批列出的文件，禁止 `git add .`、`git add -A` 和 `git add -i`。
- Windows PowerShell 不支持 `&&`。命令按下面写出的分开运行。
- 测试命令都在仓库根目录 `F:\@ts\myblog` 执行。

## 不在本计划内

- 编译器使用 Docker 套接字带来的宿主机权限。容器参数本身已经限制网络、capabilities 和用户。
- 把登录限流、访问密码冷却从进程内存搬到共享存储。
- 删除 legacy 管理员令牌。

## 文件边界

- `apps/api/src/knowledge/grantScope.ts`：库列表是否允许访问某一个库。纯函数，供 MCP 与路由共用。
- `apps/api/src/knowledge/remoteOAuthRoutes.ts`：同意接口必须收到至少一个库，并校验授权者真能访问这些库。
- `apps/api/src/knowledge/agentStore.ts`：设备审批落库前使用同一条库校验，拒绝空列表。
- `apps/api/src/knowledge/remoteMcpServer.ts`：空列表不再显示或放行「全部库」。
- `apps/api/src/server.ts`：管理员角色、注册口令长度、注册验证码、注册限流。
- `apps/api/src/repository.ts`：验证码按 scope 读写；口令校验改为异步 scrypt。
- `database/schema.sql` 与 `database/migrations/20261201_email_code_scope.sql`：验证码主键改为 `(email, scope)`。
- `apps/web/src/knowledge/KnowledgeOAuthAuthorizePage.tsx`：去掉发不出去的敏感权限，协作者库可以提交。
- `apps/web/src/auth.tsx`：未开启邮箱注册时，注册也要图形验证码。
- `apps/api/src/webdav.ts`：可执行类型改为附件下载；缓存命中后仍核对口令哈希和停用状态。
- `apps/api/src/pumlLocal.ts` 与 `apps/api/plantuml-local/LocalPuml.java`：只在 `127.0.0.1` 上渲染。
- `packages/github-accel/src/config.ts`、`ticket.ts`、`server.ts`：默认不公开、空密钥不放行、转发头需要显式信任。

---

### Task 1: 空的知识库授权列表不再等于全部库

**Files:**
- Create: `apps/api/src/knowledge/grantScope.ts`
- Create: `apps/api/test/grant-scope.test.ts`
- Modify: `apps/api/src/knowledge/remoteMcpServer.ts`（`assertLibrary` 约 99–102 行，以及 137、150、194 行附近对空列表的三处判断）
- Modify: `apps/api/src/knowledge/remoteOAuthRoutes.ts`（consent schema 约 258–318 行）
- Modify: `apps/api/src/knowledge/agentStore.ts`（`approveKbDeviceRequest` 里 `allowedLibraryIds.length > 0` 约 304 行）
- Modify: `apps/api/src/knowledge/index.ts`（导出新函数）
- Test: `apps/api/test/grant-scope.test.ts`

**Interfaces:**
- Consumes: 现有 `KbAgentGrant.allowedLibraryIds: number[]`
- Produces:
  - `grantAllowsLibrary(allowedLibraryIds: readonly number[] | null | undefined, libraryId: number): boolean`
  - `libraryIdsAreGrantable(requestedIds: readonly number[], visibleIds: readonly number[]): number[]`，返回不在可见集合里的 id；空的 `requestedIds` 原样返回空数组，由调用方先拒绝空数组

- [ ] **Step 1: Write the failing test**

```ts
import assert from "node:assert/strict";
import test from "node:test";
import { grantAllowsLibrary, libraryIdsAreGrantable } from "../src/knowledge/grantScope.js";

test("an empty grant allows no library", () => {
	assert.equal(grantAllowsLibrary([], 1), false);
	assert.equal(grantAllowsLibrary(undefined, 1), false);
	assert.equal(grantAllowsLibrary(null, 1), false);
	assert.equal(grantAllowsLibrary([2], 1), false);
	assert.equal(grantAllowsLibrary([1, 2], 1), true);
});

test("grantable check reports ids the user cannot see", () => {
	assert.deepEqual(libraryIdsAreGrantable([1, 9], [1]), [9]);
	assert.deepEqual(libraryIdsAreGrantable([1], [1, 2]), []);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @jayson-blog/api exec node --test --import tsx test/grant-scope.test.ts`

Expected: FAIL，`grantScope.js` 不存在。

- [ ] **Step 3: Write minimal implementation**

`apps/api/src/knowledge/grantScope.ts`:

```ts
export function grantAllowsLibrary(
	allowedLibraryIds: readonly number[] | null | undefined,
	libraryId: number,
): boolean {
	return Array.isArray(allowedLibraryIds) && allowedLibraryIds.includes(libraryId);
}

export function libraryIdsAreGrantable(requestedIds: readonly number[], visibleIds: readonly number[]): number[] {
	const visible = new Set(visibleIds);
	return requestedIds.filter((id) => !visible.has(id));
}
```

在 `apps/api/src/knowledge/index.ts` 增加：

```ts
export { grantAllowsLibrary, libraryIdsAreGrantable } from "./grantScope.js";
```

`remoteMcpServer.ts` 的 `assertLibrary` 改为：

```ts
import { grantAllowsLibrary } from "./grantScope.js";

function assertLibrary(grant: KbAgentGrant, libraryId: number) {
	if (!grantAllowsLibrary(grant.allowedLibraryIds, libraryId)) {
		throw new KbAccessDeniedError(`知识库 ID ${libraryId} 不在该客户端授权访问列表中`);
	}
}
```

同文件里三处 `grant.allowedLibraryIds.length > 0 ? 过滤 : 全部` 改成始终过滤：

```ts
const libraryLabel = grant.allowedLibraryIds.length > 0 ? grant.allowedLibraryIds.join(", ") : "无";
const filtered = list.filter((library) => grantAllowsLibrary(grant.allowedLibraryIds, library.id));
const scopedResults = results.filter((item) => grantAllowsLibrary(grant.allowedLibraryIds, item.libraryId));
```

`kb_search` 在未传 `libraryId` 时也必须走 `scopedResults`，不能把未过滤的 `results` 返回去。

`remoteOAuthRoutes.ts` 的 consent schema 删除 `.default([])`，改为：

```ts
allowed_library_ids: z.array(z.number().int().positive()).min(1).max(KB_DEFAULTS.MAX_LIBRARIES_PER_USER),
```

紧接着的 `if (body.allowed_library_ids.length > 0)` 去掉外层 if，空列表由 Zod 拒绝。查询改为「本人拥有或已成为成员」：

```ts
const [libRows] = await pool.query<RowDataPacket[]>(
	`SELECT k.id
	 FROM knowledge_bases k
	 LEFT JOIN kb_members m ON m.library_id = k.id AND m.user_id = ?
	 WHERE k.deleted_at IS NULL
	   AND k.id IN (${body.allowed_library_ids.map(() => "?").join(",")})
	   AND (k.owner_user_id = ? OR m.user_id IS NOT NULL)`,
	[user.id, ...body.allowed_library_ids, user.id],
);
const invalid = libraryIdsAreGrantable(body.allowed_library_ids, libRows.map((row) => Number(row.id)));
if (invalid.length > 0) {
	res.status(403).json({ error: "invalid_target", error_description: "授权范围包含不存在的知识库或你不能访问的知识库" });
	return;
}
```

`agentStore.ts` 的 `approveKbDeviceRequest`：在事务里，若 `allowedLibraryIds.length === 0`，抛出 `new KbAgentError("invalid_target", "至少选择一个知识库", 400)`。非空时使用与上面相同的 SQL 和 `libraryIdsAreGrantable`，不再只查 `owner_user_id`。设备路由现有的 `.min(1)` 保持不动。

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm --filter @jayson-blog/api exec node --test --import tsx test/grant-scope.test.ts`

Expected: PASS，2 个测试通过。

再跑：`pnpm --filter @jayson-blog/api exec node --test --import tsx test/knowledge-p6-remote-mcp.test.ts`

Expected: 已有用例仍然通过。若某个用例断言空列表等于全部库，把该断言改成空列表不能读到库，不要把实现改回去。

- [ ] **Step 5: Commit**

```powershell
git add apps/api/src/knowledge/grantScope.ts apps/api/src/knowledge/index.ts apps/api/src/knowledge/remoteMcpServer.ts apps/api/src/knowledge/remoteOAuthRoutes.ts apps/api/src/knowledge/agentStore.ts apps/api/test/grant-scope.test.ts apps/api/test/knowledge-p6-remote-mcp.test.ts
git commit -m "fix: 知识库授权的空库列表不再放行全部库"
```

`knowledge-p6` 若没有改动，不要把它加进提交。

---

### Task 2: 普通管理员不能提升或重置其他管理员

**Files:**
- Create: `apps/api/src/adminRoles.ts`
- Create: `apps/api/test/admin-roles.test.ts`
- Modify: `apps/api/src/server.ts`（`requireAdmin` 约 481 行之后；账号路由约 3054–3075 行）
- Modify: `apps/api/src/repository.ts`（`updateAdminUser`、`deleteAdminUser`、`resetAdminPassword`）
- Modify: `apps/web/src/admin/AdminApp.tsx`（管理员账号页约 5028 行附近的按钮）

**Interfaces:**
- Consumes: `AdminPrincipal.role` 为 `"admin" | "superadmin" | "legacy"`
- Produces:
  - `canManageAdminAccounts(role: string | undefined): boolean`
  - `requireSuperAdmin`，签名与现有 `requireAdmin` 相同，先调用 `requireAdmin`，角色不允许时返回 403，正文 `{ error: "需要超级管理员权限" }`

- [ ] **Step 1: Write the failing test**

```ts
import assert from "node:assert/strict";
import test from "node:test";
import { canManageAdminAccounts } from "../src/adminRoles.js";

test("only superadmin and the legacy token manage admin accounts", () => {
	assert.equal(canManageAdminAccounts("superadmin"), true);
	assert.equal(canManageAdminAccounts("legacy"), true);
	assert.equal(canManageAdminAccounts("admin"), false);
	assert.equal(canManageAdminAccounts(undefined), false);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @jayson-blog/api exec node --test --import tsx test/admin-roles.test.ts`

Expected: FAIL，模块不存在。

- [ ] **Step 3: Write minimal implementation**

`apps/api/src/adminRoles.ts`:

```ts
export function canManageAdminAccounts(role: string | undefined): boolean {
	return role === "superadmin" || role === "legacy";
}
```

`server.ts` 在 `requireAdmin` 后面增加 `requireSuperAdmin`。下面四条路由的 `requireAdmin` 换成 `requireSuperAdmin`：

- `POST /api/admin/accounts`
- `PUT /api/admin/accounts/:id`
- `POST /api/admin/accounts/:id/reset-password`
- `DELETE /api/admin/accounts/:id`

`GET /api/admin/accounts` 仍用 `requireAdmin`，普通管理员可以查看名单，不能改。

`repository.ts` 增加并在更新、重置密码、删除之前调用：

```ts
export async function assertRetainsActiveSuperadmin(targetId: number, next: { role?: "admin" | "superadmin"; isActive?: boolean; deleted?: boolean }) {
	const [[row]] = await pool.query<RowDataPacket[]>(
		"SELECT role, is_active AS isActive FROM admin_users WHERE id = ? LIMIT 1",
		[targetId],
	);
	if (!row || row.role !== "superadmin" || Number(row.isActive) === 0) return;
	const removesSuperadmin = next.deleted === true || next.isActive === false || (next.role !== undefined && next.role !== "superadmin");
	if (!removesSuperadmin) return;
	const [[countRow]] = await pool.query<RowDataPacket[]>(
		"SELECT COUNT(*) AS total FROM admin_users WHERE role = 'superadmin' AND is_active <> 0 AND id <> ?",
		[targetId],
	);
	if (Number(countRow?.total ?? 0) < 1) {
		throw Object.assign(new Error("至少保留一个启用的超级管理员"), { statusCode: 409 });
	}
}
```

`server.ts` 的错误中间件识别 `statusCode === 409` 时返回该错误消息，不要落到 500。只处理这个明确标记，不要把所有带 `statusCode` 的错误都原样吐出。

`AdminApp.tsx` 从 `GET /api/admin/me` 已有的 `user.role` 读取角色。`role` 不是 `superadmin` 且不是 `legacy` 时，不渲染「新增管理员」、编辑、重置密码和删除。页面说明改为「只有超级管理员可以创建、修改或删除其他管理员账号。」

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm --filter @jayson-blog/api exec node --test --import tsx test/admin-roles.test.ts`

Expected: PASS。

Run: `pnpm --filter @jayson-blog/api exec tsc -p tsconfig.json --noEmit`

Expected: 退出码 0。

- [ ] **Step 5: Commit**

```powershell
git add apps/api/src/adminRoles.ts apps/api/test/admin-roles.test.ts apps/api/src/server.ts apps/api/src/repository.ts apps/web/src/admin/AdminApp.tsx
git commit -m "fix: 普通管理员不能修改其他管理员账号"
```

---

### Task 3: 注册验证码与重置验证码分开保存，并用密码学随机数

**Files:**
- Modify: `database/schema.sql`（`comment_email_codes` 约 241–248 行，并在该表定义后追加幂等变更）
- Create: `database/migrations/20261201_email_code_scope.sql`
- Modify: `apps/api/src/repository.ts`（`requestCommentEmailCode` 约 832 行，`verifyCommentEmailCode` 约 857 行）
- Modify: `apps/api/test/email-code.test.ts`

**Interfaces:**
- Consumes: `EmailCodeScope = "register" | "reset"`，已由 `emailCode.ts` 导出
- Produces: 同一邮箱可以同时存在一行 `register` 和一行 `reset`。验证只读取对应 scope 的 `code_hash`。

- [ ] **Step 1: Write the failing test**

在 `apps/api/test/email-code.test.ts` 末尾追加。现有「重置码不能通过注册校验」测试保持不动。

```ts
test("email code digits come from the injected generator", () => {
	const seen: number[] = [];
	const code = createEmailCode((min, max) => {
		seen.push(min, max);
		return 100000;
	});
	assert.equal(code, "100000");
	assert.deepEqual(seen, [100000, 1000000]);
});
```

`createEmailCode` 从 `../src/emailCode.js` 导入。

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @jayson-blog/api exec node --test --import tsx test/email-code.test.ts`

Expected: FAIL，`createEmailCode` 未导出。

- [ ] **Step 3: Write minimal implementation**

`apps/api/src/emailCode.ts` 增加：

```ts
import { randomInt } from "node:crypto";

export function createEmailCode(nextInt: (min: number, max: number) => number = (min, max) => randomInt(min, max)) {
	return String(nextInt(100000, 1000000));
}
```

`repository.ts` 的 `requestCommentEmailCode` 用 `createEmailCode()` 替换 `Math.floor(100000 + Math.random() * 900000)`。插入语句改为：

```ts
await pool.execute(
	`INSERT INTO comment_email_codes (email, scope, code_hash, attempts, sent_at, expires_at)
	 VALUES (?, ?, ?, 0, NOW(), DATE_ADD(NOW(), INTERVAL ${COMMENT_EMAIL_CODE_TTL_MINUTES} MINUTE))
	 ON DUPLICATE KEY UPDATE code_hash = VALUES(code_hash), attempts = 0, sent_at = NOW(), expires_at = VALUES(expires_at)`,
	[normalized, scope, hash],
);
```

`verifyCommentEmailCode` 的查询改为 `WHERE email = ? AND scope = ?`，失败计数和成功删除也带上 `scope`。

`database/schema.sql` 把建表改为：

```sql
CREATE TABLE IF NOT EXISTS comment_email_codes (
  email VARCHAR(190) NOT NULL,
  scope VARCHAR(16) NOT NULL DEFAULT 'register',
  code_hash CHAR(64) NOT NULL,
  attempts TINYINT UNSIGNED NOT NULL DEFAULT 0,
  sent_at DATETIME NOT NULL,
  expires_at DATETIME NOT NULL,
  PRIMARY KEY (email, scope),
  INDEX idx_comment_email_codes_expiry (expires_at)
) ENGINE=InnoDB;
```

紧跟一段只对旧表生效的幂等变更：列 `scope` 不存在时先 `ADD COLUMN scope VARCHAR(16) NOT NULL DEFAULT 'register' AFTER email`。主键列里还没有 `scope` 时执行 `ALTER TABLE comment_email_codes DROP PRIMARY KEY, ADD PRIMARY KEY (email, scope)`。判断方式与文件里已有的 `information_schema.COLUMNS` / `KEY_COLUMN_USAGE` 准备语句相同。

`database/migrations/20261201_email_code_scope.sql` 写入同样的两段 `ALTER`，不包含 `CREATE TABLE`。`pnpm db:migrate` 只执行 `schema.sql`；新迁移文件留给手动执行旧迁移目录的部署。

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm --filter @jayson-blog/api exec node --test --import tsx test/email-code.test.ts`

Expected: PASS。

- [ ] **Step 5: Commit**

```powershell
git add apps/api/src/emailCode.ts apps/api/src/repository.ts apps/api/test/email-code.test.ts database/schema.sql database/migrations/20261201_email_code_scope.sql
git commit -m "fix: 注册与重置验证码按用途分开保存"
```

---

### Task 4: OAuth 同意页只展示真正会签发的权限

**Files:**
- Modify: `apps/web/src/knowledge/KnowledgeOAuthAuthorizePage.tsx`（`SCOPES_CONFIG` 约 21–30 行，库选择约 232–268 行）
- Modify: `apps/api/src/knowledge/remoteOAuthRoutes.ts`（敏感 scope 过滤约 287–305 行，保持不签发）

**Interfaces:**
- Consumes: Task 1 已允许成员库通过同意接口。`SENSITIVE_KB_SCOPES` 仍是 `kb:publish`、`kb:share`、`kb:delete`、`kb:export`。
- Produces: 同意页不再把这四项画成可勾选。服务端行为不变：即使请求体带上它们，也不会写进授权码。

- [ ] **Step 1: Write the failing test**

新建 `apps/api/test/oauth-scope-filter.test.ts`。先把过滤函数从路由文件导出，测试再导入。

```ts
import assert from "node:assert/strict";
import test from "node:test";
import { filterOauthGrantableScopes } from "../src/knowledge/remoteOAuthRoutes.js";

test("oauth consent drops sensitive scopes instead of granting them", () => {
	const result = filterOauthGrantableScopes(["kb:read", "kb:write", "kb:publish", "kb:export", "nope"]);
	assert.deepEqual(result.granted, ["kb:read", "kb:write"]);
	assert.deepEqual(result.unknown, ["nope"]);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @jayson-blog/api exec node --test --import tsx test/oauth-scope-filter.test.ts`

Expected: FAIL，函数未导出。

- [ ] **Step 3: Write minimal implementation**

把 `remoteOAuthRoutes.ts` 里 consent 的 scope 分类提取为：

```ts
export function filterOauthGrantableScopes(requested: readonly string[]) {
	const unknown = requested.filter((scope) => !(ALL_KB_SCOPES as readonly string[]).includes(scope));
	const granted = requested.filter(
		(scope): scope is KbScope =>
			(ALL_KB_SCOPES as readonly string[]).includes(scope) &&
			!(SENSITIVE_KB_SCOPES as readonly string[]).includes(scope),
	);
	return { unknown, granted };
}
```

consent 处理改为调用它。`unknown.length > 0` 仍返回 400 `invalid_scope`。`granted.length === 0` 仍返回 400。

`KnowledgeOAuthAuthorizePage.tsx` 的 `SCOPES_CONFIG` 只保留 `kb:read`、`kb:write`、`kb:comment`、`kb:attachments`。删除四个敏感项。在权限列表下方增加一段不可勾选说明：「发布、分享、删除和导出不会通过这次远程授权发放，需要在知识库页面里单独操作。」

库列表继续使用 `kbApi.listLibraries()` 的结果，包含参与的库。Task 1 之后服务端会接受这些库，页面不用再按 `ownerUserId` 过滤。空选择时的现有提示保留。

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm --filter @jayson-blog/api exec node --test --import tsx test/oauth-scope-filter.test.ts`

Expected: PASS。

Run: `pnpm --filter @jayson-blog/web exec tsc -p tsconfig.json --noEmit`

Expected: 退出码 0。

- [ ] **Step 5: Commit**

```powershell
git add apps/api/src/knowledge/remoteOAuthRoutes.ts apps/api/test/oauth-scope-filter.test.ts apps/web/src/knowledge/KnowledgeOAuthAuthorizePage.tsx
git commit -m "fix: OAuth 同意页不再展示无法签发的权限"
```

---

### Task 5: 注册口令至少 8 位，未开邮箱验证时必须通过图形验证码

**Files:**
- Modify: `apps/api/src/server.ts`（`commentRegistrationInput` 约 697 行；`registerCommentAccount` 约 736 行；后台创建前台用户的 password 约 2806 行）
- Modify: `apps/web/src/auth.tsx`（注册分支约 189–267 行；`register` 的参数类型约 20 行）
- Modify: `apps/web/src/api.ts`（`authRegister` 的请求体）

**Interfaces:**
- Consumes: 已有 `acceptEmailCaptcha(req, res)`，以及注册表单里的 `CaptchaField`
- Produces: 注册、后台代建前台用户的密码最小长度都是 8。`emailRegistrationEnabled === false` 时，`POST /api/auth/register` 没有通过图形验证码就返回 400，不创建用户。邮箱注册开启时仍只校验邮箱验证码，不重复消耗图形验证码。

- [ ] **Step 1: Write the failing test**

新建 `apps/api/test/registration-policy.test.ts`，只测纯规则，不启动数据库：

```ts
import assert from "node:assert/strict";
import test from "node:test";
import { registrationNeedsCaptcha, USER_PASSWORD_MIN_LENGTH } from "../src/registrationPolicy.js";

test("registration password minimum matches password reset", () => {
	assert.equal(USER_PASSWORD_MIN_LENGTH, 8);
});

test("captcha is required only when email verification is off", () => {
	assert.equal(registrationNeedsCaptcha(false), true);
	assert.equal(registrationNeedsCaptcha(true), false);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @jayson-blog/api exec node --test --import tsx test/registration-policy.test.ts`

Expected: FAIL，模块不存在。

- [ ] **Step 3: Write minimal implementation**

`apps/api/src/registrationPolicy.ts`:

```ts
export const USER_PASSWORD_MIN_LENGTH = 8;

export function registrationNeedsCaptcha(emailRegistrationEnabled: boolean): boolean {
	return !emailRegistrationEnabled;
}
```

`commentRegistrationInput` 与后台创建前台用户的 `password` 改为 `z.string().min(USER_PASSWORD_MIN_LENGTH).max(200)`。

`registerCommentAccount` 在创建用户之前：

```ts
if (registrationNeedsCaptcha(settings.emailRegistrationEnabled) && !acceptEmailCaptcha(req, res)) return;
const attempt = beginScopedAttempt(req, res, "register", requestClientIp(req) || "unknown");
if (!attempt) return;
loginGate.fail("register", attempt.ip, attempt.account);
```

限流键使用 IP，因为此时还没有账号。失败和成功都计数，避免同一地址无限创建。`beginScopedAttempt` 的第二个参数是账号标签，这里传入 IP 字符串即可，函数已有的地址级上限仍生效。

`auth.tsx`：`mode === "register"` 且 `settings.emailRegistrationEnabled` 为 false 时渲染 `CaptchaField`。提交前要求 6 位图形验证码。`register()` 增加 `captchaId` 与 `captchaCode`，`api.authRegister` 把这两个字段放进 JSON。邮箱注册开启时的现有验证码流程不改。

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm --filter @jayson-blog/api exec node --test --import tsx test/registration-policy.test.ts`

Expected: PASS。

Run: `pnpm --filter @jayson-blog/web exec tsc -p tsconfig.json --noEmit`

Expected: 退出码 0。

- [ ] **Step 5: Commit**

```powershell
git add apps/api/src/registrationPolicy.ts apps/api/test/registration-policy.test.ts apps/api/src/server.ts apps/web/src/auth.tsx apps/web/src/api.ts
git commit -m "fix: 注册密码与重置密码使用同一最小长度"
```

---

### Task 6: WebDAV 不执行上传的 HTML，改密或停用后立即失效

**Files:**
- Modify: `apps/api/src/webdav.ts`（认证缓存约 50–157 行；`handleGet` 约 303–351 行）
- Create: `apps/api/test/webdav-response.test.ts`

**Interfaces:**
- Consumes: `contentDispositionAttachment`、`DrivePrincipal`
- Produces:
  - `webDavContentHeaders(mimeType: string, filename: string): { contentType: string; disposition: string }`
  - 缓存记录增加 `passwordHash: string`。命中后查询当前哈希和 `is_active`；不一致或已停用则删除缓存并走完整校验。

- [ ] **Step 1: Write the failing test**

```ts
import assert from "node:assert/strict";
import test from "node:test";
import { webDavContentHeaders, webDavCacheStillValid } from "../src/webdav.js";

test("html and svg are downloaded as attachments", () => {
	const html = webDavContentHeaders("text/html; charset=utf-8", "note.html");
	assert.equal(html.contentType, "application/octet-stream");
	assert.match(html.disposition, /^attachment;/);
	const png = webDavContentHeaders("image/png", "a.png");
	assert.equal(png.contentType, "image/png");
	assert.match(png.disposition, /^inline;/);
});

test("cached webdav login dies when the password hash changes or the user is disabled", () => {
	assert.equal(webDavCacheStillValid("hash-a", "hash-a", true), true);
	assert.equal(webDavCacheStillValid("hash-a", "hash-b", true), false);
	assert.equal(webDavCacheStillValid("hash-a", "hash-a", false), false);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @jayson-blog/api exec node --test --import tsx test/webdav-response.test.ts`

Expected: FAIL，两个函数未导出。

- [ ] **Step 3: Write minimal implementation**

```ts
const INLINE_WEBDAV_TYPES = new Set(["image/jpeg", "image/png", "image/gif", "image/webp", "image/avif"]);

export function webDavContentHeaders(mimeType: string, filename: string) {
	const mime = mimeType.split(";")[0]?.trim().toLowerCase() ?? "";
	const inline = INLINE_WEBDAV_TYPES.has(mime);
	return {
		contentType: inline ? mimeType : "application/octet-stream",
		disposition: inline
			? contentDispositionAttachment(filename).replace(/^attachment/u, "inline")
			: contentDispositionAttachment(filename),
	};
}

export function webDavCacheStillValid(cachedHash: string, currentHash: string, isActive: boolean) {
	return isActive && cachedHash.length > 0 && cachedHash === currentHash;
}
```

`handleGet` 用 `webDavContentHeaders(handle.node.mimeType || "application/octet-stream", handle.node.name)` 设置 `Content-Type` 和 `Content-Disposition`。无论类型，都设置：

```ts
res.setHeader("X-Content-Type-Options", "nosniff");
res.setHeader("Content-Security-Policy", "default-src 'none'; sandbox");
```

认证缓存的值改为 `{ principal, passwordHash, expiresAt }`。`passwordHash` 来自本次成功校验读到的 `password_hash`。命中缓存时按管理员或前台用户再查一次 `password_hash` 与 `is_active`，调用 `webDavCacheStillValid`。返回 false 就 `authCache.delete(key)` 并继续走 `verifyAdminCredentials` / `verifyCommentUserCredentials`。不要把明文密码写入缓存。失败缓存保持现在的 30 秒。

查询放在 `repository.ts` 的新函数 `getAdminPasswordState(username)` 与 `getCommentPasswordState(accountOrEmail)`，只返回 `{ passwordHash: string; isActive: boolean } | null`。不要返回其余用户字段。

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm --filter @jayson-blog/api exec node --test --import tsx test/webdav-response.test.ts`

Expected: PASS。

Run: `pnpm --filter @jayson-blog/api run test:webdav`

Expected: 路径测试通过。

- [ ] **Step 5: Commit**

```powershell
git add apps/api/src/webdav.ts apps/api/src/repository.ts apps/api/test/webdav-response.test.ts
git commit -m "fix: WebDAV 不再内联打开 HTML，并在改密后作废认证缓存"
```

---

### Task 7: 登录口令校验改为异步 scrypt，缺失账号也做同样的计算

**Files:**
- Modify: `apps/api/src/repository.ts`（`hashCommentPassword` / `verifyCommentPassword` 约 241–254 行，以及管理员对应函数约 207–222 行）
- Modify: `apps/api/src/repository.ts` 中所有调用这两个校验函数的地方，加上 `await`
- Create: `apps/api/test/password-hash.test.ts`

**Interfaces:**
- Consumes: 现有哈希字符串 `scrypt$<salt hex>$<derived hex>`
- Produces:
  - `hashCommentPassword(password: string, salt?: string): Promise<string>`
  - `verifyCommentPassword(password: string, encoded: string | null): Promise<boolean>`
  - 管理员两函数同样改为返回 `Promise`
  - 账号不存在时仍对固定盐做一次 scrypt，然后返回失败

- [ ] **Step 1: Write the failing test**

```ts
import assert from "node:assert/strict";
import test from "node:test";
import { hashCommentPassword, verifyCommentPassword } from "../src/repository.js";

test("comment password hash verifies and a missing hash still returns false", async () => {
	const encoded = await hashCommentPassword("correct-horse");
	assert.match(encoded, /^scrypt\$[0-9a-f]+\$[0-9a-f]+$/);
	assert.equal(await verifyCommentPassword("correct-horse", encoded), true);
	assert.equal(await verifyCommentPassword("wrong-horse", encoded), false);
	assert.equal(await verifyCommentPassword("correct-horse", null), false);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @jayson-blog/api exec node --test --import tsx test/password-hash.test.ts`

Expected: FAIL。现有函数是同步的；断言 `await verifyCommentPassword(..., null)` 在改成「null 也计算」之前，若实现直接返回 false 且不计算，这条测试仍会通过。因此在测试里同时断言耗时不是区分点。失败条件只要求：改签名之前 `hashCommentPassword` 的返回值不是 Promise 时，`await` 仍得到字符串，测试可能直接通过。为了让它先失败，测试文件第一行改为导入尚不存在的 `hashCommentPasswordAsync`。实现完成后再把导出名改回 `hashCommentPassword`。

把测试导入写成 `hashCommentPasswordAsync`，实现阶段再把生产函数保持原名并在测试里改回导入 `hashCommentPassword`。Step 2 的预期失败是 `hashCommentPasswordAsync` 未导出。

- [ ] **Step 3: Write minimal implementation**

```ts
import { scrypt } from "node:crypto";
import { promisify } from "node:util";

const scryptAsync = promisify(scrypt);
const DUMMY_SALT = "11".repeat(16);

async function derivePassword(password: string, salt: string, keylen: number) {
	const derived = await scryptAsync(password, salt, keylen);
	return Buffer.isBuffer(derived) ? derived : Buffer.from(derived);
}

export async function verifyCommentPassword(password: string, encoded: string | null) {
	const parts = encoded?.split("$") ?? [];
	const wellFormed = parts.length === 3 && parts[0] === "scrypt" && parts[1] && parts[2] && parts[2].length % 2 === 0;
	const salt = wellFormed ? parts[1]! : DUMMY_SALT;
	const keylen = wellFormed ? parts[2]!.length / 2 : 64;
	const actual = await derivePassword(password, salt, keylen);
	if (!wellFormed) return false;
	const expected = Buffer.from(parts[2]!, "hex");
	return actual.length === expected.length && timingSafeEqual(actual, expected);
}
```

`hashCommentPassword` 同样 `await derivePassword`。管理员函数复用 `derivePassword`。`authenticateCommentUser`、`verifyCommentUserCredentials`、`verifyCommentUserPassword`、`authenticateAdmin` 在用户行不存在时调用 `verifyCommentPassword(password, null)` 或管理员版本，再返回 `null`。所有原来的同步调用改为 `await`。`accessPassword.ts` 里的 `scryptSync` 也改成同一个 `derivePassword`，避免公开解锁接口继续卡住事件循环。可以把 `derivePassword` 放到 `apps/api/src/passwordKdf.ts`，两边导入。

- [ ] **Step 4: Run test to verify it passes**

把测试导入改回 `hashCommentPassword` 与 `verifyCommentPassword`。

Run: `pnpm --filter @jayson-blog/api exec node --test --import tsx test/password-hash.test.ts`

Expected: PASS。

Run: `pnpm --filter @jayson-blog/api exec tsc -p tsconfig.json --noEmit`

Expected: 退出码 0。若有遗漏的未 await 调用，TypeScript 会报 `Promise<boolean>` 不能当布尔值用。

- [ ] **Step 5: Commit**

```powershell
git add apps/api/src/passwordKdf.ts apps/api/src/repository.ts apps/api/src/accessPassword.ts apps/api/test/password-hash.test.ts
git commit -m "fix: 口令校验改为异步 scrypt，避免卡住事件循环"
```

---

### Task 8: PlantUML 只监听 127.0.0.1

**Files:**
- Create: `apps/api/plantuml-local/LocalPuml.java`
- Create: `apps/api/src/pumlLocal.ts`
- Modify: `apps/api/src/puml.ts`（`spawnOn` 约 315–372 行，不再传 `-picoweb`）
- Modify: `apps/api/package.json` 的 `puml:install` 脚本，在 jar 下载后编译这个类
- Test: `apps/api/test/puml-bind.test.ts`

**Interfaces:**
- Consumes: 已分配的本机空闲端口 `allocatePort()`，它已经在 `127.0.0.1` 上探测端口
- Produces: `localPumlJavaArgs(jarPath: string, port: number): string[]`。渲染进程启动后只接受来自环回地址的 HTTP。

PlantUML 自带 picoweb 会忽略绑定地址并监听 `0.0.0.0`。本批不再使用 `-picoweb`。

- [ ] **Step 1: Write the failing test**

```ts
import assert from "node:assert/strict";
import test from "node:test";
import { localPumlJavaArgs } from "../src/pumlLocal.js";

test("local plantuml server is bound to loopback and not picoweb", () => {
	const args = localPumlJavaArgs("data/plantuml/plantuml.jar", 43123);
	assert.equal(args.includes("-picoweb:43123"), false);
	assert.ok(args.includes("127.0.0.1"));
	assert.ok(args.includes("43123"));
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @jayson-blog/api exec node --test --import tsx test/puml-bind.test.ts`

Expected: FAIL，模块不存在。

- [ ] **Step 3: Write minimal implementation**

`LocalPuml.java` 使用 `com.sun.net.httpserver.HttpServer`，`new InetSocketAddress("127.0.0.1", port)`。`POST /svg` 读取完整请求体为 PlantUML 源码，调用 `net.sourceforge.plantuml.SourceStringReader` 输出 SVG，响应 `image/svg+xml`。请求体上限 64 KiB，超出返回 413。只注册这一个路径。

`localPumlJavaArgs`：

```ts
export function localPumlJavaArgs(jarPath: string, port: number) {
	return [
		"-Djava.awt.headless=true",
		"--add-modules", "jdk.httpserver",
		"-cp", `${jarPath}${path.delimiter}${fileURLToPath(new URL("../plantuml-local/", import.meta.url))}`,
		"LocalPuml",
		"127.0.0.1",
		String(port),
	];
}
```

`spawnOn` 把原来的 `["-jar", jarPath, `-picoweb:${port}`, ...]` 换成 `localPumlJavaArgs(jarPath, port)`。健康检查仍请求 `http://127.0.0.1:${port}/svg`，但改为 POST 一段 `@startuml\nAlice -> Bob\n@enduml`，收到包含 `<svg` 的响应即视为就绪。`assertSafeSource` 仍在把源码交给本机服务之前执行。

`package.json` 的 `puml:install` 在下载 jar 之后执行：

```text
javac --release 17 --add-modules jdk.httpserver -cp data/plantuml/plantuml.jar -d apps/api/plantuml-local apps/api/plantuml-local/LocalPuml.java
```

编译失败时脚本以非 0 退出。没有 JDK 的环境保持现在的远程渲染回退，不在 API 启动时强制编译。

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm --filter @jayson-blog/api exec node --test --import tsx test/puml-bind.test.ts`

Expected: PASS。

Run: `pnpm --filter @jayson-blog/api run test:puml`

Expected: 现有编码与危险指令测试通过。

- [ ] **Step 5: Commit**

```powershell
git add apps/api/plantuml-local/LocalPuml.java apps/api/src/pumlLocal.ts apps/api/src/puml.ts apps/api/package.json apps/api/test/puml-bind.test.ts
git commit -m "fix: PlantUML 渲染服务只监听本机回环地址"
```

如果 `puml:install` 脚本在 `apps/api/scripts/fetch-puml.mjs` 而不是 `package.json` 里编排编译，把那个脚本一并加入提交。

---

### Task 9: GitHub 加速节点默认关闭公开访问，并默认不信任转发头

**Files:**
- Modify: `packages/github-accel/src/config.ts`（`allowPublic` 默认值约 75 行，`securityWarnings` 约 96–107 行）
- Modify: `packages/github-accel/src/ticket.ts`（空 secret 分支约 76–94 行）
- Modify: `packages/github-accel/src/server.ts`（`clientIp` 约 117–130 行）
- Modify: `packages/github-accel/test/config.test.ts`（约 24 行，当前断言默认 `allowPublic === true`）
- Modify: `packages/github-accel/test/ticket.test.ts`（空 secret 相关用例）
- Modify: `packages/github-accel/README.md` 与 `docs/github-accelerator.md` 里写「默认公开」或「空 secret 可调试」的句子

**Interfaces:**
- Consumes: `readConfig(env)` 与 `verifyTicket(ticket, kind, secret, now)`
- Produces:
  - `readConfig({}).allowPublic === false`
  - `readConfig({}).trustProxy === false`
  - `secret === ""` 时 `verifyTicket` 返回 `TICKET_INVALID`，除非 `allowInsecureDebug === true`
  - `clientIp` 只有 `trustProxy === true` 时才读取 `X-Forwarded-For` 的最后一段

- [ ] **Step 1: Write the failing test**

把 `packages/github-accel/test/config.test.ts` 第 24 行改为：

```ts
assert.equal(readConfig({}).allowPublic, false);
assert.equal(readConfig({}).trustProxy, false);
assert.equal(readConfig({ ACCEL_ALLOW_PUBLIC: "true" }).allowPublic, true);
assert.equal(readConfig({ ACCEL_TRUST_PROXY: "true" }).trustProxy, true);
```

在 `packages/github-accel/test/ticket.test.ts` 增加：

```ts
it("空 secret 默认拒绝 ticket", () => {
	const result = verifyTicket(ticket, "file", "", now, false);
	assert.equal(result.ok, false);
	if (!result.ok) assert.equal(result.code, "TICKET_INVALID");
});
```

`ticket` 与 `now` 使用该文件里已有的合法 guest ticket 夹具。若函数还没有第五个参数，这一步会编译失败，这就是预期的失败。

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @jayson-blog/github-accel test`

Expected: FAIL。默认 `allowPublic` 仍是 true，或 `verifyTicket` 参数不匹配。

- [ ] **Step 3: Write minimal implementation**

`AccelConfig` 增加 `trustProxy: boolean` 与 `allowInsecureDebug: boolean`。

```ts
allowPublic: readBoolean(env, "ACCEL_ALLOW_PUBLIC", false),
trustProxy: readBoolean(env, "ACCEL_TRUST_PROXY", false),
allowInsecureDebug: readBoolean(env, "ACCEL_ALLOW_INSECURE_DEBUG", false),
```

`verifyTicket` 增加最后参数 `allowInsecureDebug = false`。`secret === ""` 时：

```ts
if (secret === "") {
	if (!allowInsecureDebug) return fail("TICKET_INVALID", "未配置 ACCEL_SECRET，拒绝未签名 ticket");
	// 现有的 member 档拒绝逻辑保留
}
```

`server.ts` 调用 `verifyTicket` 时传入 `ctx.cfg.allowInsecureDebug`。`clientIp` 改为：

```ts
function clientIp(req: IncomingMessage, trustProxy: boolean): string {
	if (trustProxy) {
		const forwarded = headerValue(req, "x-forwarded-for");
		const last = forwarded?.split(",").map((part) => part.trim()).filter(Boolean).at(-1);
		if (last) return last;
	}
	return req.socket.remoteAddress ?? "unknown";
}
```

所有 `clientIp(req)` 改为 `clientIp(req, ctx.cfg.trustProxy)`。

`securityWarnings`：secret 为空且 `allowInsecureDebug` 为 false 时，警告文案改为「ACCEL_SECRET 为空：ticket 会被拒绝。仅内网调试可同时设置 ACCEL_ALLOW_INSECURE_DEBUG=true。」secret 为空且 debug 打开时，保留现在的危险警告。

文档把默认公开改为默认关闭，并写明两个新环境变量。不要把空 secret 描述成可以签名放行。

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm --filter @jayson-blog/github-accel test`

Expected: PASS。若旧用例依赖「空 secret 接受 guest ticket」，把那些用例改成传入 `allowInsecureDebug: true`，并保留一条默认拒绝的用例。

Run: `pnpm --filter @jayson-blog/api exec node --test --import tsx test/github-accel.test.ts`

Expected: 主站 ticket 测试通过。主站在 secret 为空时本来就会抛配置错误，不要放宽主站。

- [ ] **Step 5: Commit**

```powershell
git add packages/github-accel/src/config.ts packages/github-accel/src/ticket.ts packages/github-accel/src/server.ts packages/github-accel/test/config.test.ts packages/github-accel/test/ticket.test.ts packages/github-accel/test/server.test.ts packages/github-accel/README.md docs/github-accelerator.md
git commit -m "fix: GitHub 加速节点默认关闭公开下载和转发头信任"
```

测试或文档没有改动的文件不要加入。

---

## 批次顺序

1. Task 1 知识库空列表。先收紧授权读路径。
2. Task 2 管理员角色。与知识库无共用状态。
3. Task 3 验证码。需要执行一次 `pnpm db:migrate` 后，重置密码和注册发码才与新表结构一致。
4. Task 4 同意页。依赖 Task 1 已经接受成员库。
5. Task 5 注册策略。独立。
6. Task 6 WebDAV。独立。
7. Task 7 异步 scrypt。改动面最大，放在接口行为稳定之后。
8. Task 8 PlantUML。需要本机 JDK 才能做启动验证；单元测试不依赖 JDK。
9. Task 9 加速节点。独立包，可与 Task 8 并行，但不要同一提交。

每一批完成后运行该批写出的测试，再进入下一批。不要把多批合进一个提交。

## Self-review

- 审查里的空库列表、管理员角色、验证码共用一行、`Math.random`、同意页敏感权限、协作者库、注册密码长度、注册缺少图形验证码、WebDAV HTML inline、WebDAV 缓存、同步 scrypt、账号不存在的提前返回、PlantUML `0.0.0.0`、加速节点默认公开和空 secret、无条件信任转发头，都有对应 Task。
- 没有把「跨进程限流」和「取消 Docker 套接字」写进实施步骤。二者留在「不在本计划内」。
- `grantAllowsLibrary`、`canManageAdminAccounts`、`createEmailCode`、`filterOauthGrantableScopes`、`registrationNeedsCaptcha`、`webDavContentHeaders`、`verifyCommentPassword`、`localPumlJavaArgs`、`verifyTicket` 的第五个参数在后文没有改名。
- legacy 令牌保留账号管理能力，避免和「普通 admin 不能提权」混成一次锁死生产环境的变更。
