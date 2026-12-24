# C/D 轮：核心协作与权限 + 运行可靠性与 Harness（0.2.4）

日期：2026-12-19。B 轮（公网/两机网络测试）按用户要求继续暂缓。本轮先做 GitHub 调研，再落 C/D 中可以在单机、本地 Hub、假 Agent / 真实 UI 下完整验证的部分。

## 1. GitHub 调研（优先高星）

| 项目 | GitHub 数据（2026-12-19 查询） | 结论 |
|---|---|---|
| [agentclientprotocol/agent-client-protocol](https://github.com/agentclientprotocol/agent-client-protocol) | **4,907★**，Apache-2.0，近期活跃 | ACP 官方协议/模式；当前 Studio 的手写 ACP 客户端按它的 initialize / session / cancel / permission 语义工作。本轮没有改协议实现，保持现有 ACP 适配与 5 Harness 检测。 |
| [sindresorhus/p-queue](https://github.com/sindresorhus/p-queue) | **4,309★**，MIT，ESM、零依赖 | Promise 并发队列的成熟参考。本轮需要的是“超限立即拒绝且不产生认领”，不是自动排队；借鉴 pending/concurrency 的槽位思想，本机用一个小计数器 + starting 预留槽实现，不新增依赖。 |
| [apache/casbin-node-casbin](https://github.com/apache/casbin-node-casbin)（父项目 [apache/casbin](https://github.com/apache/casbin)） | **2,934★** / **20,557★**，Apache-2.0，活跃 | 完整 RBAC/ABAC 方案。当前项目角色只有 owner/member，引入策略引擎不如把少数权限不变量放在 Hub 状态机里直接强制；本轮只加邀请生命周期，不引入 Casbin。 |
| [dagrejs/graphlib](https://github.com/dagrejs/graphlib) | **1,755★**，MIT，维护中 | DAG/环检测参考。本轮 manifest 依赖图很小，且 manifest 必须保持零依赖（CLI 也会读）；在 `src/manifest.mjs` 用标准 DFS 三色环检测。 |

搜索到的低星 multi-agent 编排实验仓库（如仅个位数 stars）只作线索，**没有作为方案依据，也没有复制代码**。本轮没有新增 npm 依赖。

## 2. C：工作包依赖门禁（dependsOn）

### 数据模型

- manifest package 可选字段 `dependsOn: string[]`（默认 `[]`）、`harness: "gemini" | null`（默认 `null`）。
- Hub 视图每个 package 返回 `dependsOn`、`harness`、`unmetDependencies`（当前还不是 `integrated` 的依赖 id 列表）。
- 旧 manifest 不写这些字段仍有效（normalize 为 `[]` / `null`）；`src/manifest.mjs` 的 `PACKAGE_KEYS` 同时放开 `dependsOn`、`harness`。
- CLI 的 package 输出和 `buildBrief()` 会带上 `dependsOn` / `harness`（0.2.4 起）。

### 服务器权威校验（不是只做 UI）

- `validateManifest`（`src/manifest.mjs`）拒绝：未知依赖、自依赖、依赖环。错误为 `INVALID_MANIFEST`（HTTP 422）并在 message 中说明具体包/id。
- `hub.deletePackage`：仍被其他包依赖时返回 `409 PACKAGE_DEPENDENCY_REFERENCED`，不能通过删包绕过。
- `hub.claimPackage`：仍有未集成依赖时返回 `409 DEPENDENCIES_NOT_MET`，`details.dependencies` 为阻塞 id；**不会创建租约**，状态保持 idle。
- 依赖的定义：只有依赖包状态 **`integrated`** 才算满足；`submitted` 不算，避免后续包基于尚未进入集成分支的代码开工。依赖仍必须通过普通的认领→提交→验收→集成流程。
- Studio `startTask` 在调用 Hub claim 之前也检查 `unmetDependencies`，返回 `DEPENDENCIES_NOT_MET` 并友好提示，不创建工作副本、不建 run（Hub 仍是最终强制点，绕开 Studio 直接调 API 同样会被拒绝）。
- 语义边界：没有自动触发后续包、没有级联提交、没有依赖图可视化；没有修改已集成依赖的能力。

### Studio UI

- 工作包卡片显示依赖 chips：`✓ #id` 表示已集成，`等待 #id` 未集成；同时显示 `harness` chip。
- 未满足依赖时：卡片显示「等待依赖工作包集成后才能认领」；**不渲染「认领并派发本机 Agent」按钮**。
- 包编辑/新建表单新增「前置依赖工作包（可多选）」复选框（显示每个候选包状态），以及「此工作包使用的 Harness」下拉框（空值 = 跟随本机 Studio 设置；选项来自 5 个 Harness）。
- Hub/Studio 返回错误经现有 toast 显示（例如删除被依赖包会被拒绝）。

## 3. C：邀请生命周期（过期 / 撤销 / 重签）

- 新建邀请默认 **7 天**有效；API 可由 `ttlSeconds` 指定（测试用短 TTL），上限 30 天。`inviteMember` 写入 `inviteExpiresAt`。
- 接受邀请时检查 `inviteExpiresAt`；过期邀请返回 `404 INVALID_INVITE`（与已用/无效同样处理）。
- `GET project` 的成员成员视图包含 `inviteExpiresAt`、`inviteExpired`，待加入成员在撤销后有 `inviteRevokedAt`；仅 owner 能看到 invite code。
- 新 API：
  - `POST /api/projects/:id/members/:memberId/invite/revoke` — owner 立即撤销；`inviteCode=null`、`inviteRevokedAt=...`，原码立刻失效。
  - `POST /api/projects/:id/members/:memberId/invite/renew` — owner 生成新邀请码与新过期时间（可选 `ttlSeconds`），返回 `invite`。
  - 两者都要求 owner；已经加入的成员不能再撤销/重签。
- HubClient / StudioService 增加 `revokeInvite`、`renewInvite`，Server 对应路由已注册。
- 邀请 UI：有效邀请显示有效期与「撤销」；过期/撤销后显示状态与「重新生成邀请」；重新生成后弹出新邀请码 banner，可复制。
- 兼容性：本轮之前写入的旧待接受邀请没有 `inviteExpiresAt`，`acceptInvite` 继续接受（避免破坏现有数据）；owner 可对其执行撤销/重签。旧邀请不会自动获得过期时间。

## 4. D：逐工作包 Harness

- package `harness`（null/空 = 跟随本机 `studio.profile.harness`）。`startTask` 的选择优先级：**显式调用参数 > package.harness > 本机 profile.harness**。
- Harness 可用性检查在 claim 之前：未知/不可用（或对无 `agentFactory` 的真实环境检测失败）在认领前抛错，不会先拿一个租约再失败。
- 运行记录 `run.harnessId/harnessName` 与提交的 `submission.runtime` 仍按**实际执行的 Harness**记录（包设置不能伪造 runtime）；一轮失败后 retry 继续使用该包的 harness。
- 设置页依然设置本机默认 Harness；逐包选择只覆盖该包。
- 测试：profile 设置 `codex`、包设置 `gemini` 时，实际 run/提交 runtime 为 Gemini CLI（不是 profile 的 codex）。

## 5. D：本机并发上限

- 新增本地 profile 设置 `maxConcurrentRuns`：默认 **1**，可设 0–8（0 表示不限制；UI 输入框提示）。JSON 存于本机 Studio data；不写入 Hub。
- `startTask` 在任何 claim / 建工作副本之前检查：活动 run（starting/running/verifying）数 + 正在 starting 的**预留槽位** >= 上限时，抛 `RUN_CONCURRENCY_LIMIT`，不认领、不创建 run/工作副本。
- 预留槽位防止两个并发 startTask 同时看到“0 个活动 run”都通过检查；run 创建后（status starting）释放预留槽位，但 run 已计入 active。
- 运行结束（success/failed），或取消/超时释放租约，活动 run 离开活动状态后槽位恢复；这也可测试。
- 不是排队：超限直接拒绝并提示，用户等当前任务结束再发；没有跨进程队列、持久队列或 priorty。取消/超时/服务重启已有行为保持：重启把未完成的 run 标为 `RUN_INTERRUPTED`，不自动续跑。
- 重新启动/服务重启不会改变 profile 设置的 0–8 限制；非法值经 `updateProfile` 返回 `INVALID_CONCURRENCY`。

## 6. 验证

- `node scripts/run-tests.mjs` → **9/9 test files passed**（总用例数增加；新增测试覆盖见下）。
- `tests/hub.test.mjs` 新增 1 个测试：依赖未满足 claim 被 409 拒绝且不产生租约；未知依赖、自依赖、环被 422 拒绝；被依赖包删除 409；把依赖状态变为 integrated 后 claim 成功；邀请过期、owner 重签、非 owner 被拒、撤销后旧码 404、重签后接受成功。
- `tests/studio-service.test.mjs` 新增 3 个测试：逐包 Harness 覆盖 profile 且 runtime 记录一致；依赖未满足时 startTask 拒绝、无 run/工作副本、包保持 idle；并发上限 1 时第二个 startTask 返回 `RUN_CONCURRENCY_LIMIT` 且不 claim，取消后同一包可再启动。
- `node scripts/studio-harness-ui.mjs` 通过（设置弹窗仍列出 5 Harness、保存生效）。
- `node scripts/studio-reliability-ui.mjs` 通过（工作包卡片/重试 UI 回归）。
- **新增** `node scripts/studio-collab-ui.mjs` → **COLLAB UI CHECK PASSED**（真实 Edge，无模型调用）：见 `studio-collab-ui.json` 与截图：
  - [15-collab-dependencies.png](screenshots/15-collab-dependencies.png)：依赖阻塞卡片与 Harness chip；阻塞卡片无派发按钮。
  - [16-collab-package-editor.png](screenshots/16-collab-package-editor.png)：依赖复选框、逐包 Harness 选择；通过 UI 保存为 codex 后 Hub 读回。
  - [17-invite-lifecycle.png](screenshots/17-invite-lifecycle.png)：撤销邀请后显示已撤销/重新生成；点击重新生成后获得新邀请码。
  - 设置页 `maxConcurrentRuns` 默认 1，通过 UI 改为 2 并持久化。
- 结果数据：`studio-collab-ui.json`。

### 0.2.4 Tauri 构建/升级/安装验证

- 产物：`AgentLink-Studio-0.2.4-win-x64-tauri-setup.exe`（42,081,615 bytes，SHA-256 `20acb066d4aa2ef91fe15d36111374fd2ea29feabda6b9dc76af1d175671ec34`）+ `.sig`；`manifest`。`dist/updates/latest.json` 已指向 0.2.4（本地测试端点）。
- 真实 updater 回归 `verify-update.mjs`：**0.2.3 → 0.2.4 通过**（beforeVersion 0.2.3；check_update 0.2.4；旧进程 exit 0；ProductVersion / registry = 0.2.4）。报告 `tauri-update-verification.json`。
- 设置页更新 UI 在 0.2.4 通过（当前版本 0.2.4 → 已是最新，`tauri-update-ui-verification.json`）；已安装 0.2.4 与 release exe 的 `verify-tauri` 都通过（`tauri-installed-verification.json`、`tauri-verification.json`）。
- Tauri/updater 的旧限制不变：本地 HTTP 测试端点 + 测试 Minisign 密钥；无 Authenticode 签名、无公网 HTTPS 通道、无回滚 UI。

## 7. 仍未做 / 明确边界

- **角色权限矩阵**仍未做：仅 owner/member 两种角色；没有 reviewer、viewer、管理员或“审批/合并权限”细分。撤销/重签仅 owner 可用，其他成员可认领/提交，权限仍由 Hub 的 requireOwner / requireMember 控制。
- 邀请不能删除成员行、不能修改邀请的成员姓名；撤销的成员会留在成员列表（待加入、已撤销），同名可再邀请生成新 member，可能造成重复行。没有邮件/链接邀请发送，只复制邀请码。
- 依赖没有自动级联或“等待依赖→自动开始”；`dependsOn` 只在 idle 时可通过编辑；未做依赖图的图形化。
- 并发只是本机计数拒绝，不是 p-queue 那种排队/优先级/取消排队；不跨进程、不跨重启，不限制 Hub 上别的电脑的并发。
- 没有 token 预算/用量统计；未做 DSH 会话续跑（中断只能释放重试）；没有更多真实 Harness 的登录后模型实测（沿用 5 Harness 检测与 ACP 握手测试）。
- Authenticode 代码签名、公网 HTTPS 更新通道、两机网络测试继续延期。
