# 安全与运行生命周期：当前措施、流程与剩余风险

版本 0.2.2（安全/生命周期轮次） · 2026-12-18

这一轮按“先不测两机连接，先把本机安全和运行生命周期做扎实”的原则，补了取消/timeout、自动释放与清理、验收环境隔离、凭据传递、注册限流、状态备份等。**本文件不是安全认证结论**；它说明已实现什么、仍不能承诺什么。

## 1. 安全边界（信任模型）

- **Hub 进程是信任的协调者**：它持有成员、租约、验收和集成的权威状态。
- **项目 owner 的 `acceptance` 命令是受信任的**：验收命令会在 Hub 主机上以 Hub 用户权限执行 shell（见 §2.5），不是不可信代码沙箱。
- **项目成员是半可信的**：成员能 push 自己的分支、提交；所有提交仍要过 Hub 的祖先检查、write scope 校验、验收与 owner 集成。
- **本机 Agent 可能越界**：`workspace-write` 等是 DSH/Codex 的权限设置，不是 OS 级强制。最终硬门禁是：Studio 本地差异检查 + Hub submit 的 Git diff 校验；越界改动会被拒绝提交，但不会自动撤回本地文件。
- **网络目前是 HTTP（仅可信内网/回环）**：公网必须另加 HTTPS 反代、TLS、限流与加固；目标为全网可达，但公网部署与两机实测还没做。
- **本机数据目录是敏感目录**：`studio.json` 含 Hub 登录 token，`runs/*.json` 进行中会含租约 token（成功/释放后清空）。

## 2. 已实施的安全措施

| 层面 | 措施 |
|---|---|
| API 认证 | 除 `GET /api/health` 与 `POST /api/users/register` 外，Hub API 要求 Bearer token；无效/缺失 token 返回 401。 |
| token 存储 | Hub 只存 token 的 SHA-256 哈希（`tokenHash`）；项目/工作包视图和事件都不回显 token 或哈希。 |
| Git 认证 | `/git` 真源仓在项目激活后通过 HTTP push 只读；只有项目成员可访问 `/git` 与 `/push`；工作分支进 `/push` 收件箱，不直接改变真源。 |
| Git token 传递 | Studio 的 Git 调用不再把 `http.extraHeader=Authorization: Bearer …` 放进 argv，而是通过 `GIT_CONFIG_COUNT/GIT_CONFIG_KEY_0/GIT_CONFIG_VALUE_0` 环境变量传给 Git 子进程；减少进程列表/命令日志泄露。另外用 `credential.helper=` 清空系统/用户 credential helper 列表，并保留 `GIT_TERMINAL_PROMPT=0`/`GCM_INTERACTIVE=never`：缺少/错误 token 时直接失败，不会弹 Git Credential Manager 要账号。 |
| 请求大小 | JSON API 2 MB 上限；Git smart HTTP 200 MB 上限；空/非法 JSON 返回明确错误。 |
| 注册滥用 | `POST /api/users/register` 按来源 IP 做每分钟限流（默认 60 次/分钟，可用 `AGENTLINK_HUB_REGISTER_RATE_LIMIT` 或 `createHubServer({registerLimitPerMinute})` 调整）；超限返回 429 + `Retry-After`。 |
| 响应基线 | API/Git 响应带 `X-Content-Type-Options: nosniff`、`X-Frame-Options: DENY`、`Referrer-Policy: no-referrer`；未捕获的 500 不再向客户端泄露内部错误文本，详细错误写 Hub 日志。 |
| 状态耐久性 | Hub `state.json` 用临时文件 + rename 原子写；每次覆盖前保留 `state.json.bak`；启动时若主文件损坏则自动回退到备份并写回有效 JSON。 |
| 验收命令环境 | Hub 运行 `acceptance` 时不再继承全部 `process.env`：使用显式白名单（PATH/SystemRoot/TEMP/…），剔除 API key、DSH/Harness token 等；额外设置 `AGENTLINK_CHECK=hub`、`GIT_TERMINAL_PROMPT=0`。 |
| 验收执行约束 | 验收在临时 detached worktree 中跑，时限默认 300 秒（项目可配），结束后总是移除 worktree；失败输出截尾保存。**不是 OS 沙箱**。 |
| 令牌/租约 | lease token 只在 claim 响应出现一次；Hub 只存哈希；过期、错误 token、旧 generation 全部拒绝；成功后 Studio 清空本地 run 里的 lease token。 |

## 3. 运行状态机与生命周期

### 3.1 run 状态

```text
starting → running → verifying → success（Hub 已提交，等 owner 集成）
    │          │          │
    │          ├─ cancelTask（仅 starting/running） ─→ cancelled
    │          ├─ 超时（默认 1800 秒） ─────────────→ timed_out
    │          └─ 异常/验收拒绝等 ─────────────────→ failed
    └─ 本地服务重启且 run 未结束 → 加载时标为 failed / RUN_INTERRUPTED

释放认领：failed → released（旧的失败/取消 run 仍保留日志）
```

- `cancelled` / `timed_out`：Studio 停止本机 Agent，**自动向 Hub 释放认领**，清理工作副本；控制面工作包回到 `idle`，下一次认领 generation 会 +1。
- `failed`：保留 lease 和工作副本供查看；界面提供「释放并重试 / 查看日志 / 释放认领」。
- `RUN_INTERRUPTED`（本地服务重启）：保留日志、工作副本与持久化 lease token，可直接释放或重试，不需要等 30 分钟租约过期。**不能续接原 ACP 会话**。
- `success`：Hub 已接受提交、lease 关闭，Studio 清空 run.lease.token，之后由 owner 集成并触发 origin fast-forward。
- `verifying` 阶段不再提供取消（正在 Git finalize/push/submit，通常很快结束）；`cancelTask` 对非 `starting/running` 状态返回 `NOT_CANCELLABLE`。

### 3.2 取消（用户主动）

1. 界面：运行抽屉 / 任务卡片点「取消任务」→ 调用 `StudioService.cancelTask({projectId, packageId})`。
2. service 设 `run.cancelRequested = true`，写日志「已请求取消任务」；向 ACP 客户端发 `session/cancel`（若实现）并 `dispose()` 终止本机 Agent。
3. `_executeRun` 的 catch 识别 `cancelRequested` → 状态 `cancelled`，`error.code = RUN_CANCELLED`。
4. `_releaseAfterAbort` 调 Hub `releaseLease`（用之前持有的 lease token）→ 清空 token → 删除工作副本。
5. 结束事件让 UI 刷新为 idle 卡片；抽屉/卡片可继续看到取消日志；当前 session 的 idle 卡片保留「上次运行日志」入口。

### 3.3 超时（自动）

- 超时默认 **1800 秒（30 分钟）**；设置 →「单次 Agent 运行超时（分钟）」可改，0 = 不限制；范围 0–10080 分钟。
- 环境变量 `AGENTLINK_RUN_TIMEOUT_SECONDS` 可作为新建/旧配置的默认覆盖；直接调用 API 时也可以传 `runTimeoutSeconds` 给 `updateProfile`。
- 超时秒数在 startTask 时写入 run 并被持久化（`run.timeoutSeconds`）；之后改设置只影响新 run。
- 计时从提交 prompt 前开始，到 prompt 正常返回为止；到期后调用 `client.cancel`+`dispose`，随后与取消同一路径释放租约、清理工作副本并标 `timed_out` / `RUN_TIMEOUT`。
- 本地服务重启后读到的未结束 run 一律标 `RUN_INTERRUPTED`，不会重新计时或自动续接。

### 3.4 自动清理 / 重试

- 清理：集成成功、释放认领、取消、超时后清理 `workspaces/` 下对应目录；清理失败只记日志，不使 run 失败。
- 重试：失败/取消后卡片「释放并重试」= 释放旧 lease → 清理旧副本 → 重新认领 generation+1 → 新工作副本派发。`cancelled/timed_out` 正常会已自动回到 idle，可直接再点派发。
- 上一次日志：run 持久化于 `runs/`；重启后仅加载 claimed 包的 run 到界面，已完成的历史日志仍留在磁盘。

## 4. 用户操作流程（SOP）

1. **正常**：Settings 选 Harness 与超时（默认 30 分钟）→ 认领派发 → 看日志 → 成功提交 → owner 集成 → 本地回传。
2. **取消**：运行抽屉或活跃卡片点「取消任务」→ 等提示「已取消任务并释放认领」→ 卡片回到待认领；要再试直接再派发。
3. **超时**：无需操作；界面会显示「任务已超时」并回到待认领。想跑长任务，先在 Settings 调大/关闭超时。
4. **失败**：看日志 → 「释放并重试」或「释放认领」；失败工作副本会保留到释放为止。
5. **本地服务重启后**：重新打开项目，中断的 run 显示失败/`RUN_INTERRUPTED` → 释放/重试。
6. **安全事件**：本机退出 Studio 前不可让不可信的人访问 dataDir；不要将 `studio.json` / `runs/` 发给别人；公网部署前必须加 HTTPS。

## 5. 测试与证据（本轮新增）

- `tests/studio-service.test.mjs` 新增 2 个用例：
  - `cancelTask` 终止可控 Agent → 状态 `cancelled` / `RUN_CANCELLED`；Hub 项目回到 idle；workspace 被删除；再次 cancel 被 `NOT_CANCELLABLE` 拒绝。
  - run 超过 timeout 1 秒 → `timed_out` / `RUN_TIMEOUT`；自动释放 lease 并清理。
- `tests/security.test.mjs` 新增 3 个用例：
  - `acceptanceEnvironment()` 白名单：PATH/SystemRoot 保留，API key/DSH token 被剔除；
  - Hub 注册限流第 3 次返回 429 + Retry-After；安全响应头存在；未认证 API 401；
  - `state.json` 被破坏后从 `.bak` 回退并写回有效 JSON。
- `scripts/studio-lifecycle-ui.mjs`（Playwright + 可控假 Agent）：点「取消并释放认领」后 drawer 显示已取消、Hub 状态 idle、workspace 已删、idle 卡片保留上次日志入口。报告：`docs/studio-lifecycle-ui.json`；截图：`docs/screenshots/12-cancel-task.png`。
- 全量 `node scripts/run-tests.mjs` → 9/9 test files passed。
- 现有 `studio-reliability-ui`、`studio-harness-ui` 测试继续通过。

## 6. 开源方案筛选结论（本轮先不直接套仓库）

已有调研在 [competitive-notes.md](competitive-notes.md)：

- `spec-kitty`（MIT）：work package / 验收 / review-merge 状态留在仓库；适合借鉴流程，接入其 Python 编排会引入另一套任务/状态模型，与本项目 Hub+lease 重复。
- `singular-lite`（GPL-3.0）：持久 lease、state packet、gate/auditor；机制最接近，但 GPL 不能直接抄代码，且比当前范围重。
- `Vibe Kanban`（Apache-2.0，已宣布 sunsetting）、`cc-haha`、`Paradev`、`emdash` 等主要是单机多 agent 工作台，不提供跨机协作权威。
- `dsh-agent-teams`（MIT）：只在一个 DSH 进程内协调，和本项目跨进程/跨机 lease 互补，不替代 Hub。

**本轮结论**：没有引入外部仓库代码。原因是本轮需求集中在状态机、限额、备份和少量本地改动，用一个开源编排器反而引入不成熟/许可证/集成风险。可借鉴的是流程（状态机、备份、验收留证）。**真正的 OS 级验收沙箱**不是本轮靠一个库就能解决：需要容器/VM 或 Windows 隔离账户/Job Object，当前未实现，列入下一阶段评估（Docker / Windows Sandbox / gVisor / sandbox-runtime 等）。

## 7. 仍存在的风险（明确未解决）

- 公网：无 HTTPS/TLS、无公网反向代理部署；两机真实联调未做。
- 身份：姓名注册、无密码登录；无 token 吊销 UI/自动过期；注册限流只是按 IP 的内存桶（重启清零、反代后 IP 识别需另行处理）。
- 数据：token 明文在本机 `studio.json` / `runs/*.json`；没有本机加密或 Windows ACL 锁定。
- 沙箱：验收命令仍是 Hub 用户权限的 shell；环境变量白名单能防直接泄露，但读不到环境变量的进程仍可读用户文件、联网，**不是沙箱**。
- 运行：没有会话续接；`verifying` 不能取消；无全局并发上限/队列；超时只在 prompt 阶段计时，Git finalize/push/submit 阶段不设超时。
- 状态：Hub 单 JSON、单进程；备份只留上一份（`.bak`），不是多点/离线备份；无崩溃一致性 fsync 承诺。
- 其他：仍无安装包、公网安全托管、逐工作包 Harness 选择、行级 diff、token 管理 UI。
