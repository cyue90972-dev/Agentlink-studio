# 上线阻断项攻坚（0.2.5–0.2.9）

日期：2026-12-19。目标：专注公开上线前必须解决的问题；B 轮网络/两机测试仍可暂缓，但所有上线相关代码改动需本地验证。本文件记录高星调研、本轮落地项、验证与仍开放阻断项。0.2.4 的 C/D 轮功能见 [collaboration-reliability.md](collaboration-reliability.md)。

## 1. GitHub 高星调研（2026-12-19，GitHub API）

优先高星、活跃、许可证清晰的项目；未把低星实验仓库当依据。

| 方向 | 项目 | 星 / 许可证 / 活跃 | 本轮取舍 |
|---|---|---|---|
| 认证会话 | [better-auth/better-auth](https://github.com/better-auth/better-auth) | **31,141★**，MIT，今日活跃 | 完整认证框架；当前 Hub 是自研零依赖 HTTP 状态机，整套接入需重构账号/数据库/存档；本轮只做上线前最基础的数据一致性，认证列下一批。 |
| Token/JWT | [panva/jose](https://github.com/panva/jose) | **7,929★**，MIT，活跃 | JOSE/JWT/JWK 官方级实现；本轮是 opaque token，不使用 JWT，未引入。 |
| 认证会话2 | [lucia-auth/lucia](https://github.com/lucia-auth/lucia) | **10,442★**，MIT，活跃 | 参考 session/token rotation 语义；不强行替换现有会话。 |
| 限流 | [express-rate-limit](https://github.com/express-rate-limit/express-rate-limit) | **3,321★**，MIT，活跃 | 目前是 Node http 原生，未引入 Express 中间件；借鉴固定窗口/Retry-After。 |
| 限流2 | [animir/node-rate-limiter-flexible](https://github.com/animir/node-rate-limiter-flexible) | **3,610★**，ISC，活跃 | 参考按 key 的配额语义；全局限流列下一批（当前只有注册限流）。 |
| Tauri 单实例 | [tauri-apps/plugins-workspace](https://github.com/tauri-apps/plugins-workspace) | **1,867★**，Apache-2.0，活跃 | **本轮采用官方 `tauri-plugin-single-instance 2.5.5`**，并把插件注册在 Builder 第一个插件位置。该仓库的 updater 插件也是 A 轮依据。 |
| 协议版本 | node-semver | 高星，MIT（GitHub API 查 `semver/node-semver` 404；以 npm 包为准） | 本轮用整数协议版本握手（protocolVersion=1），不是 semver 比较；无新依赖。 |
| 反向代理 | [caddyserver/caddy](https://github.com/caddyserver/caddy) | **80,236★**，Apache-2.0，活跃 | 推荐上线 HTTPS 反代；尚无域名/公网，本轮不出配置实物，B 轮部署时用官方 Caddyfile。 |
| 备份 | [restic/restic](https://github.com/restic/restic) | **37,971★**，BSD-2-Clause，活跃 | 推荐做 Hub 数据目录的加密备份；本轮未接实物备份演练。 |
| 隔离 | [moby/moby](https://github.com/moby/moby) | **72,406★**，Apache-2.0，活跃 | 验收命令容器化是公开上线 P0；本机无 Docker 验证条件，本轮未做。 |
| Windows 隔离 | [Sandboxie-Plus/Sandboxie](https://github.com/Sandboxie-Plus/Sandboxie) | **20,334★**，GPL-3.0，活跃 | Windows 应用沙箱候选；许可证/集成成本高，不作为本轮主方案。 |

## 2. 本轮已落地（0.2.5）

### 2.1 Studio↔Hub 协议版本握手

- 新 `src/protocol.mjs`：`PROTOCOL_VERSION = 1`，请求头 `x-agentlink-protocol`。
- Hub `GET /api/health` 返回 `protocolVersion: 1`；所有 API 响应（含 health）带 `x-agentlink-protocol: 1`。
- 除 `GET /api/health` 外，**所有 `/api/*` 必须发送精确匹配的 `x-agentlink-protocol`**；缺失/不匹配返回 `426 PROTOCOL_VERSION_MISMATCH`，`details: { required, received }`。Git smart HTTP `/git/*`、`/push/*` 不改协议（git 客户端不提供自定义头，版本由 Studio 先验）。
- `HubClient.request` 自动发送该头；`StudioService.hubHealth` 拿到 health 后比较 `protocolVersion`，缺失/不匹配时返回 `{connected:false, error.code:'PROTOCOL_VERSION_MISMATCH', message}`，避免把不兼容 Hub 当正常连接。
- 兼容行为：旧客户端连接新 Hub 时 health 仍可见（便于诊断），随后第一个受保护 API 得到 426；新客户端连接没有 `protocolVersion` 的旧 Hub 会在 bootstrap 显示未连接/版本不匹配。**升级需 Studio 和 Hub 成对发生。**
- 验证：`tests/security.test.mjs` 检查 health 的 protocolVersion、缺头 426、错版本 426、详情 required；`StudioService.hubHealth` 对无版本旧 Hub 的 `PROTOCOL_VERSION_MISMATCH` 也补充验证。`tests/hub.test.mjs` 的 raw API helper 已带协议头。

### 2.2 单实例与数据目录单写者

- 新 `src/data-dir-lock.mjs`：`studio.lock` 用 `wx` 独占创建，内容 `{pid, token, acquiredAt}`；`release()` 只删除自己的 token；读锁时 `process.kill(pid,0)` 判断 owner 存活（EPERM 视为存活）。
- `createStudioWebServer` 在构造 StudioService 之前 `acquireDataDirLock(dataDir,'studio')`；有活跃 owner 抛 `DATA_DIR_IN_USE`（含 ownerPid），绝不让第二个 Studio 写同一 dataDir；任何启动错误或正常 `close()` 都释放锁。死 PID 的陈旧锁会被下一次启动回收。
- Tauri `main.rs`：`tauri-plugin-single-instance 2.5.5` 注册为第一个插件；第二实例回调 `unminimize()/show()/set_focus()` 唤起已有窗口。Cargo `rust-version` 提升为 1.94（插件最低要求；本机 Rust 1.100.1）。
- 重要行为：Tauri 退出时 `RunEvent::Exit` 会用 `CommandChild.kill()`（Windows TerminateProcess）结束 Node sidecar，因此 Node 来不及 `close()` 释放 `studio.lock`；**锁文件会留在默认数据目录，但 owner PID 已死，下次启动会回收**。本地单实例验证覆盖了这个恢复路径。
- 锁覆盖 `createStudioWebServer` 的入口（Tauri sidecar、`start-studio.mjs`、`web-server.mjs` main、UI 测试），不覆盖直接 `new StudioService` 的测试/库用法（库调用方需自行保证单写）。

## 3. 本轮验证

- `node scripts/run-tests.mjs` → **9/9 test files passed**。
  - `tests/security.test.mjs`：acceptance env；注册限流与安全头；**协议握手（health/426/错版本/旧 Hub）**；**Studio dataDir 单写者 + 陈旧锁回收**；Hub state 损坏回滚。
  - `tests/hub.test.mjs`：原 upload/invite/scoped flow + C/D 依赖/邀请生命周期（API helpers 带协议头）。
  - 其余 harness/studio-service/lease/scope 等全部保持通过（StudioService 所有 HubClient 自动带新头）。
- 真实 Tauri：`verify-update.mjs` **0.2.4 → 0.2.5 通过**（`tauri-update-verification.json`）；已安装 0.2.5 的 `verify-tauri` 通过（`tauri-installed-verification.json`）。
- 单实例实测：`scripts/tauri/verify-single-instance.mjs` → **TAURI SINGLE INSTANCE VERIFICATION PASSED**；报告 `tauri-single-instance-verification.json`。过程：Explorer 启动第一个窗口（写 studio.lock）→ 启动第二个 exe → 第二个进程 exit 0 → 始终 1 个 app 进程 / 1 个 `AgentLink Studio` 窗口 → 关闭后锁保留（Tauri 强杀 sidecar）→ 再次启动识别死 PID 回收锁、仍仅一个窗口。
- 0.2.5 安装器：`AgentLink-Studio-0.2.5-win-x64-tauri-setup.exe`，42,100,694 bytes，SHA-256 `de70c25d412bf2f06d4b1874cc5671316b56a7f1f30bb249c7e4fc3ded39262a`；`.sig` 448 bytes；`manifest`。release exe SHA-256 `4b7a4eca347439667209485674631254d5d7aa298c459b856d78352ec000a9ba`。
- `dist/updates/latest.json` 指向 0.2.5；真实更新验证后本地服务器已停止（正式上线前必须换 HTTPS 生产端点，不得用当前本地测试配置）。
- `.github/workflows/ci.yml`：Windows + Node 24 + `npm ci` + `node scripts/run-tests.mjs`（本地不能执行 GitHub Actions，只添加了标准工作流；首次推送后看 CI 结果）。

## 4. 上线仍开放（尚未完成）

- **P0 验收命令隔离**：仍以 Hub 主机当前用户运行验收 shell（公开注册/不可信项目下为 RCE）；需要容器/低权限 sandbox。Beta 只能邀请可信成员。
- **P0 公网 HTTPS + 两机真实联调**（B 轮）：无域名/证书/反代实测；Caddy 方向已定但未部署。
- **P0 账号/token 生命周期（部分完成，见 §5）**：token 过期/refresh/ logout 已做；仍无密码/邮箱/SSO/账号恢复，token 仍存本机 `studio.json` 明文。
- **P1 全局限流/审计导出/备份恢复演练**：全局 API 限流已完成（§5）；仍无审计导出、定时备份与实际恢复演练。
- **verifying 阶段取消/超时**：仍未覆盖；GitHub fetch/push 与 Hub 验收存在最坏 600s 等待。
- **公网更新通道/Authenticode/回滚**：仍是本地 HTTP 测试源 + 测试 Minisign 密钥；没有代码签名证书。
- **公开注册/多租户隔离**：未关闭公开注册、无租户隔离；Beta 必须 invite-only 且单团队。
- **CI 实际运行**：工作流已添加，但尚未在 GitHub push 运行验证。
- **真实 Harness 完整验证**、角色权限矩阵等 C/D 项仍按 [collaboration-reliability.md](collaboration-reliability.md) §7 的边界保留。

## 5. 0.2.6 第二批：token 生命周期 + 全局限流

- **调研复用 §1 高星候选**：better-auth 31,141★ / lucia 10,442★ / panva/jose 7,929★ 作为 token/refresh/轮换语义参考；rate-limiter-flexible 3,610★ / express-rate-limit 3,321★ 作为每 IP 限流/Retry-After 参考。由于 Hub 是零依赖 Node http 状态机，本轮用 `crypto.randomBytes` 做 opaque token + SHA-256 存储 + 内置 Map 固定窗口实现，**没有新增依赖**，也没有把 better-auth/jose 强塞进现有架构。

### Token 生命周期

- 新用户/新会话：访问 token `alt_…` **24h** 过期；refresh token `alr_…` **30 天**过期；user 记录保存两类 token 的 SHA-256 hash 与过期时间（旧用户的 legacy token 没有 `tokenExpiresAt` 仍兼容接受；不追溯过期）。
- `userFromToken` 检查 `tokenExpiresAt`；过期 token 的受保护 API 返回 401。
- 新 API：`POST /api/auth/refresh {refreshToken}`（无需 bearer，仍需协议头 + 受全局限流）；成功后**轮换 access + refresh**，旧 refresh 立即作废（单次使用）；无效/过期返回 `401 REFRESH_INVALID`。
- `POST /api/auth/logout`（需 bearer）：清空 token/refresh 的 hash 与过期时间，立即吊销该会话。
- `StudioStore.setSession` 保存 `expiresAt/refreshToken/refreshExpiresAt` 并合并保留；`StudioService.ensureSession` 用旧 access 调 `me` 遇 401 时**自动用 refresh 尝试恢复**，成功后替换 session 并继续原操作。refresh 也无法恢复时保留失效 session 标记并抛 `SESSION_EXPIRED`，**不再静默 register 新用户**（0.2.7 审计修正，原先清 session 后下一次调用仍会静默注册）。
- 兼容行为：旧版 Studio 未保存 refresh token，如果 access 已过期会明确 `SESSION_EXPIRED`；0.2.7 起可设置/输入密码与恢复码登录原账号（密码/邮箱/SSO 的剩余边界见 §6）。
- 测试（security 8 项、studio-service 10 项）：access 过期 401 → refresh 200 新 token → 旧 access 401 → 旧 refresh 复用 401 → logout 后 me/refresh 均 401；Studio 401 自动刷新仍可 `getProject` 且 userId 不变；并发 401 只轮换一次；双过期后 `SESSION_EXPIRED` 且下一次调用仍拒绝、Hub 用户数不变（无静默注册）。

### 全局限流

- `createHubServer` 新增 `apiLimitPerMinute`（默认 env `AGENTLINK_HUB_API_RATE_LIMIT` 或 600/min/IP）。在协议头检查后，对所有 `/api/*`（**不含 `/api/health`**）按来源 IP 做固定窗口计数；超过返回 `429 RATE_LIMITED` + `Retry-After`，`details.limitPerMinute`。
- 与原有 register 专用限流（默认 60/min/IP）叠加；health 仍可访问用于监控。测试：限 3 时前 3 次 401 后第 4 次 429，health 仍 200。
- 边界：按 IP 的进程内 Map，无分布式限流/持久化；按用户配额、审计日志/导出、反向代理信任 `X-Forwarded-For` 策略尚未实现。

### 0.2.6 产物与验证

- 安装器：`AgentLink-Studio-0.2.6-win-x64-tauri-setup.exe`，42,108,048 bytes，SHA-256 `eabda3a32e19c59351fc9a9cd0166349b20b4e55775670ab8a1c87072aee7f5b`；`.sig` 448 bytes；`manifest`。release exe SHA-256 `197f8cd84584a9d25c0664baf98a63eca30fe94fae2791009463586d5d7a9b8d`。
- `node scripts/run-tests.mjs` → **9/9 test files passed**。真实 updater **0.2.5 → 0.2.6 通过**；已安装 0.2.6 与 release 的 `verify-tauri`、更新设置 UI、启动预检、单实例回归均通过（报告同一组文件名）。
- 仍需做（0.2.7 已补密码与恢复码登录 UI，但邮箱/SSO 仍未做）：限流分布式化/审计；验收隔离；B 公网 HTTPS + 两机；verifying 取消/超时；Authenticode/生产更新/备份恢复。

## 6. 0.2.7 第三批：账号密码 / 恢复码 + 审计修复

### 审计复盘发现并修复

- **并发 401 refresh 竞态**：两个请求同时用同一 refresh token 刷新，一个成功轮换、另一个 401 后会把刚存的新 session 清掉。修复：`StudioService.sessionRefreshes` 按 Hub 做 single-flight；并发者共享一次 refresh 结果。测试并发 `getProject` 两次都成功、仅一次轮换。
- **`SESSION_EXPIRED` 仍会静默新注册**：0.2.6 在 refresh 失败时 `clearSession`，下一次 `ensureSession` 走“无 session 自动 register”分支，等于换新身份。修复：不再清 session 标记，后续调用持续 `SESSION_EXPIRED`，直到用密码登录/恢复或显式重新加入。测试连续两次拒绝且 Hub 用户数不变。
- **改名遇过期 access 会本地/Hub 分叉**：`updateProfile` 改名原来直接用旧 token 改 Hub 名，401 被吞掉但本地 profile name 已改，后续同名不再重试。修复：改名先 `ensureSession`（可自动 refresh）再 `renameMe`；失败则不落本地新名。
- **审计仍需注意**：token/refresh 仍以明文存本机 `studio.json`（服务端只存 hash）；按 IP 限流是进程内 Map，无分布式/用户配额；`X-Forwarded-For` 未信任配置；`/api/users/register` 仍可自动创建 guest 账号（公开注册未关闭）。这些列入剩余风险。

### 账号密码与恢复码

- Hub 新用户/guest 通过 `POST /api/auth/password`（bearer）设置密码：Node 内置 `scrypt`（N=16384,r=8,p=1，16-byte 随机 salt，64-byte hash）并 `timingSafeEqual` 比对；密码最少 8 位，最多 256。已有密码再改需要 `currentPassword`，错误返回 403 `CURRENT_PASSWORD_INVALID`。密码账号名区分大小写归一后必须唯一，冲突 409 `ACCOUNT_NAME_TAKEN`。
- `POST /api/auth/login {name,password}` → 新 access/refresh token 对（24h/30d）；错误统一 401 `INVALID_CREDENTIALS`。登录与恢复使用独立每 IP 限流（`authAttemptLimitPerMinute`，默认 20/min，可用 `AGENTLINK_HUB_AUTH_RATE_LIMIT` 配置），叠加全局限流。
- 设置密码/恢复成功生成一次性恢复码 `alrc_…`，仅返回明文一次；服务端只存 SHA-256 `recoveryHash`，不落明文。`POST /api/auth/recover {name,recoveryCode,newPassword}` 重置密码 + 轮换恢复码 + 轮换 token；旧恢复码立即失效，错误 401 `RECOVERY_INVALID`。测试检查 passwordHash 为 scrypt 格式且不含明文、存储里不含恢复码明文、旧密码/旧恢复码失效。
- `publicUser` 增 `hasPassword`（供 UI 显示）；`StudioService.bootstrap` 增 `account`（当前 Hub 用户）。Studio 新增 `setHubPassword` / `loginAccount` / `recoverAccount`，并在设置页新增「Hub 账号安全」区块：设置密码并显示一次恢复码、展开「登录已有账号 / 账号恢复」表单、显示当前账号是否已设密码。
- 真实 Edge UI 回归 `scripts/studio-account-ui.mjs` → **ACCOUNT UI CHECK PASSED**：设置密码 → 显示恢复码 → 用密码登录并换新 session → 重开设置显示已设密码 → 用恢复码重置密码并轮换 refresh token；页面无 pageerror。报告 `studio-account-ui.json`。
- 仍未做：邮件/SSO/外部账号、忘记密码且丢失恢复码的找回（只能 owner 重新邀请/联系管理员）、密码修改 UI（有 API 但 UI 只显示已设密码）、登录页面独立入口（现藏在设置 modal）、公共注册关闭。`/api/users/register` 仍自动创建 guest（0.2.7 通过 UI 设置密码把 guest 升级为可登录账号）。
- 测试：`tests/security.test.mjs` 8/8（新增密码/登录/恢复码）；`tests/studio-service.test.mjs` 10/10（并发 refresh、连续 SESSION_EXPIRED 断言）；全量 9/9 test files passed；`studio-harness-ui`、`studio-collab-ui` 设置相关 UI 回归通过。

### 0.2.7 产物与验证

- 安装器：`AgentLink-Studio-0.2.7-win-x64-tauri-setup.exe`，42,115,850 bytes，SHA-256 `af2e6c7a892d0fbd2662f5fec79628445fbc42a184576160ac96ae494bbb80cd`；`.sig` 448 bytes；`manifest`。release exe SHA-256 `95be60d652c3af84eea96e80606e65c99206126011542046997258f5fe39dcc3`。
- 真实 updater **0.2.6 → 0.2.7 通过**（`tauri-update-verification.json`）；已安装 0.2.7/release 的 `verify-tauri`、设置页更新 UI、启动预检、单实例回归均通过。
- `node scripts/studio-account-ui.mjs` → **ACCOUNT UI CHECK PASSED**（`docs/studio-account-ui.json`）；`studio-harness-ui`、`studio-collab-ui` exit 0、输出 PASSED。
- 仍未做：邮箱/SSO/外部账号、忘记密码且丢失恢复码的找回、密码修改 UI（API 已有）、关闭公开 guest 注册、限流分布式化/审计、验收隔离、B 公网 HTTPS+两机、verifying 取消/超时、Authenticode/生产更新/备份恢复。

## 7. 0.2.8：B 轮网络接入准备（trustProxy + 部署模板）

- 为避免 Caddy 后 `req.socket.remoteAddress` 全是 127.0.0.1 导致全局限流误伤：`trustProxy` 默认关闭，仅 `AGENTLINK_HUB_TRUST_PROXY=1` 时取 `X-Forwarded-For` 第一跳；测试覆盖“未信任时伪造头仍共享桶、开启后按转发 IP 分桶”。
- 新增 [network-deploy.md](network-deploy.md)、[deploy/Caddyfile.example](../deploy/Caddyfile.example)、[deploy/agentlink-hub.service.example](../deploy/agentlink-hub.service.example)：公网 VPS + 域名 + Caddy 自动 HTTPS → 127.0.0.1:8787 的步骤、Studio 端配置、内网临时方案、备份与检查。
- 0.2.8 安装器：42,120,001 bytes，SHA-256 `679401b770f371e9e94ab0cee9009ee360f746dcaa4f8aa71f9a2a4a7065cb08`；真实 0.2.7→0.2.8 updater 通过。**真实 VPS/域名/两机/Caddy 未测**；受信任 invite-only Beta 前还缺验收隔离、关闭 guest 注册等阻断项。

## 8. 0.2.9：上线阻断第 4 批（邀请制注册 + verifying 取消/总超时 + 审计/备份）

### 邀请制注册（关闭公开 guest）

- 新 Hub（`state.users` 为空）的首个注册仍允许（初始化 owner）；之后 `POST /api/users/register` 必须带有效 `inviteCode`，否则 403 `REGISTRATION_REQUIRES_INVITE`。
- 带邀请码时走 `hub.registerWithInvite(name, inviteCode)`：验证未过期邀请 → 创建账号 → 原子 `acceptInvite` 并返回 `joinedProjectId`；同一邀请不能注册第二个账号。
- Studio `joinProject` 遇到 `REGISTRATION_REQUIRES_INVITE` 自动用当前邀请码注册并加入（不要求先建 guest）；已有 session 的流程保持。
- 兼容：`createHubServer({allowOpenRegistration:true})` / `AGENTLINK_HUB_ALLOW_OPEN_REGISTRATION=1` 只用于测试/显式开发开放；默认关闭。旧测试的注册限流测试显式开启它。
- 测试：`tests/security.test.mjs` 新增邀请制默认拒绝、邀请注册原子加入、复用邀请被拒；`studio-service` 新增真实两用户 joinProject 回退路径。

### verifying 阶段取消 + 总超时

- `publicRun` 增 `submitting`（`submitStartedAt` 存在即开始向 Hub 提交）。`cancelTask` 现在允许 `starting/running/verifying`；但一旦 `submitStartedAt` 已置位（Hub 验收提交中），返回 `NOT_CANCELLABLE`，防止 Hub 已收到提交但本地误报取消。
- `_executeRun` 在 `_setRunStatus('verifying')` 后、`finalizeWork` 后、`pushWorkBranch` 后检查 `cancelRequested/timeoutTriggered`；取消/超时若发生在验证准备阶段 → `RUN_ABORTED` → 现有 catch 释放 Hub lease、清工作副本。
- timeout 计时器不再在 Agent prompt 返回时清除，而是一直覆盖 verifying 的 finalize/push 到 **刚提交 Hub 前**；提交前设置 `submitStartedAt` 并清掉 Studio 计时器（Hub 验收超时仍由 Hub 的 check timeout/600s HubClient 限制管理，不能取消在途验收）。
- UI `taskCard` 的 `isCancellable` 允许 `verifying && !submitting` 显示取消。
- 测试：`StudioService` 新增“verifying 取消 → 未提交、lease 释放、workspace 清理”和“timeout 覆盖 finalize，状态 timed_out + cleanup”；`tests/studio-service.test.mjs` 13/13。

### 审计日志 + 本地备份/恢复

- 新 `hub/audit-log.mjs` 写 `dataDir/audit.log` JSONL；HTTP 层 `finish` 记录 `at/ip/method/path/status/userId/code/durationMs`，跳过 `/api/health`。**不记录请求体、密码、token**；测试验证 token/name 不进入日志，状态码和 userId 正确。
- 新 `scripts/hub-backup.mjs`：`backup --data <dir> --out <root>` 复制整个 Hub data dir（`state.json`、`state.json.bak`、`repos/`、`push-repos/`、`audit.log`）并写 `backup-manifest.json`（stateSha256/files/bytes）；`restore --from <backup> --data <target> [--force]` 校验 manifest hash 后恢复（非空 target 需 --force，运行中 Hub 先停）。
- 演练 `scripts/verify-hub-backup.mjs` → **HUB BACKUP VERIFICATION PASSED**，含真实 bare Git 仓（40 files/56,893 bytes）与 users/project state，恢复后 Hub health 通过、state JSON 完全一致。报告 `hub-backup-verification.json`。
- 备份不是自动/异机/加密：生产仍推荐 restic 等做定时、异机、保留策略；此脚本覆盖“本地可重复备份/恢复演练”。

### 0.2.9 验证与产物

- `tests/security.test.mjs` 11/11；`tests/studio-service.test.mjs` 13/13；全量 `node scripts/run-tests.mjs` → **9/9 test files passed**；三个 Edge UI 回归 exit 0（harness/collab/account）。
- 0.2.9 安装器：42,130,535 bytes，SHA-256 `03562c816604c4849791f99fc27f1e22d744b320603b5c043861c6e0fdb09be3`；`manifest`。真实 updater **0.2.8 → 0.2.9 通过**；已安装 0.2.9 的 `verify-tauri` 与设置页更新 UI 通过。
- 仍未做：Email/SSO、丢恢复码找回、密码修改 UI、角色权限矩阵、diff 审阅/审批、回滚/reopen、依赖图/自动级联、真实 Harness E2E、session 续跑、并发队列、成本预算、验收 OS 隔离、B 公网两机/Caddy 实测、Authenticode/公网更新。**邀请制已关闭公开 guest，但验收命令仍以 Hub 用户 shell 执行，公开前仍不可直接开放。**

## 9. 0.2.10：限流细节加固（账号失败锁定 + 桶清理 + 用户配额）

- 新 `hub/rate-limit.mjs`：`consumeRateLimit`（固定窗口）、`pruneExpiredBuckets`、`createLoginFailureGuard`。
- **账号失败锁定**：登录失败按 `name.trim().toLowerCase()` 计数；默认 5 次失败 / 15 分钟窗口 → 锁 5 分钟。锁定后即便密码正确也返回 `429 ACCOUNT_TEMPORARILY_LOCKED` + `Retry-After`；成功登录清零失败计数。可用 `loginFailureLimit`/`AGENTLINK_HUB_LOGIN_FAILURE_LIMIT`、`loginLockSeconds`/`AGENTLINK_HUB_LOGIN_LOCK_SECONDS`、`loginWindowSeconds`/`AGENTLINK_HUB_LOGIN_WINDOW_SECONDS` 调整。**权衡**：已知账号可被恶意连续错密临时锁定（DoS 代价），窗口有限且叠加每 IP 登录限流；后续可做按 IP+账号或管理员解锁。
- **过期限流桶清理**：bucket 数 >256 时清理 `resetAt <= now` 的项，防按 key 攻击/多客户端导致内存增长；不影响未过期桶。
- **per-user 配额**：已认证请求在全局每 IP 600/min 之外，再加 `user:{userId}` 配额（默认 300/min，`userLimitPerMinute`/`AGENTLINK_HUB_USER_RATE_LIMIT`），超限 `429 RATE_LIMITED` + `Retry-After` + `details.limitPerMinute`。登录/注册/刷新等未认证接口仍按 IP。
- **仍未做**：分布式/共享限流（仍为进程内 Map；重启清空；多 Hub 副本不共享）、按角色的配额、管理员查看/解锁页、账号锁定审计事件专属字段（audit.log 记录请求但无 accountName）。
- 测试：`tests/security.test.mjs` 14/14（账号 2 次错→锁 1 秒→恢复→成功重置；300 个过期桶清理；已认证用户 2/min 第 3 次 429）；全量 `node scripts/run-tests.mjs` 9/9 test files passed。
- 0.2.10 产物：42,134,686 bytes，SHA-256 `0d0b063129cd1311622f99c31cb6b98d994945955b7e29b28ba69c32e260fa70`；manifest `0.2.10`。真实 updater 0.2.9→0.2.10、已安装 CDP、设置页更新 UI 通过。

## 10. 0.2.11：角色权限矩阵 + 成员管理 + 全局 bug 排查

### 五角色矩阵（服务端强制，不只是 UI 隐藏）

| 权限 | owner 负责人 | admin 管理员 | reviewer 审阅者 | member 成员 | viewer 只读 |
|---|---:|---:|---:|---:|---:|
| 查看项目/树 | ✅ | ✅ | ✅ | ✅ | ✅ |
| `managePackages` 建/改/删/激活工作包 | ✅ | ✅ | — | — | — |
| `manageMembers` 邀请、改角色、移除成员/邀请 | ✅ | ✅（不能碰 owner/admin） | — | — | — |
| `integrate` 集成已提交工作包 | ✅ | ✅ | ✅ | — | — |
| `claim` 认领并提交工作包 | ✅ | ✅ | — | ✅ | — |
| `transferOwnership` 转让负责人 | ✅ | — | — | — | — |

- `hub/hub.mjs` 导出 `PROJECT_ROLES` + `projectRolePermissions`；`getProjectView` 增 `permissions`、`isOwner`，`canManage` 现在 owner/admin 都为 true；角色按项目成员保存，旧状态中的 owner/member 自动映射。
- 新 Hub API：`PATCH /api/projects/:id/members/:memberId {role}`、`DELETE .../members/:memberId`、`POST .../transfer-owner {memberId}`、`POST .../leave`；`inviteMember` 可带 role（admin 不能邀请 admin）；owner 转让后降为 admin，目标必须已加入。
- `changeMemberRole` 对非贡献角色（reviewer/viewer）会先检查活跃租约，并把名下工作包 owner 清空、重建 manifest；`removeMember`/`leaveProject` 同样清包负责人并 bump revision，被移除/退出者失去项目访问。`removeMember` 支持 pending 邀请；owner 必须先转让才能退出/被移除。
- Studio 调用：`StudioService.changeMemberRole/removeMember/transferOwnership/leaveProject` + `HubClient` + `call()` 分发；退出会清理本地 project record。UI 成员弹窗新增角色 select、移除/转让/退出按钮、pending 移除；权限不足者隐藏邀请/新包/认领/编辑/集成按钮（以服务端为准）。
- 测试：新增 `tests/roles.test.mjs` 覆盖矩阵、越权 403、admin 管理员限制、活跃/过期租约、包 owner 清零、pending 删除、移除/退出、owner 转让、旧 owner 降级等；`scripts/studio-roles-ui.mjs` 真实 Edge 走通改角色→改管理员→移除 pending→移除成员→转让→退出（`studio-roles-ui.json`，截图 `18-role-members.png`）。

### 全局 bug 排查（本轮发现并修复 7 个真实缺陷）

1. **高**：管理员能读/续签/撤销 owner 发出的待接受 admin 邀请码（`getProjectView` 一律下发 inviteCode；renew/revoke 只查 manageMembers）→ 可绕过“仅 owner 可授 admin”。修复：inviteCode 与 renew/revoke 都按目标邀请角色用 `canManageMember` 校验；owner 仍可操作、admin 对 admin 邀请 403。新增回归断言。
2. **中**：`leaveProject` 只到 Hub/Client，StudioService/UI 没有入口 → 非 owner 只能绕过 Studio 调 Hub。已补齐 service/`call`/模态按钮，退出后清理本地 record。
3. **低**：pending 邀请行只有撤销/重签，UI 不能直接移除。已加 `data-remove-member` 并走同一 handler。
4. **低**：`activeLeaseForMember` 未过滤过期租约，直接 PATCH/DELETE/leave 可能误报 `MEMBER_HAS_ACTIVE_LEASE`。`changeMemberRole/removeMember/leaveProject` 前先 `reconcileExpired`；新增“过期后不先 GET 直接降级”测试。
5. **既有**：`validateManifest` 对 `owner:null`（任何成员可认领）判无效，UI 不指定负责人创建工作包会 422。已允许显式 null，仍拒绝未知成员。
6. **既有测试发现**：`StudioService.call()` 漏注册新方法导致未知操作。已补分发，由真实 UI 回归覆盖。
7. **既有测试发现**：UI 转让按钮使用 `member.userId`（视图未暴露，恒 undefined）→ 按钮不显示。改用 `member.joined`。

- 复核：67 个 hub/studio/src/scripts/tests JS 语法全过；`npm audit --omit=dev` → 0 vulnerabilities；全量 `node scripts/run-tests.mjs` → **10/10 test files passed**（security 14/14，studio-service 13/13，roles 1 个长用例）。
- 6 个真实 Edge UI 脚本全部 exit 0：harness / collab / account / reliability / lifecycle / roles。
- 0.2.11 安装器：42,404,398 bytes，SHA-256 `423042b032869cde3b9e34d957b8c6bd0faac5694ec747020f13576d2d215795`；`manifest`。真实 updater 0.2.10→0.2.11、已安装 CDP、更新设置 UI、预检、单实例均通过。首次 updater 因残留 Tauri 实例/单实例/调试端口冲突超时，清理进程后重跑通过（非代码回归）。
- 仍开放：diff 审阅/审批 UI、评论、回滚/reopen/冲突、依赖图/自动级联、逐包模型/权限预设、真实 Harness E2E、session 续跑、并发队列、成本预算、验收 OS 沙箱、B 公网两机/Caddy、Authenticode/公网更新。分布式限流仍为进程内。
