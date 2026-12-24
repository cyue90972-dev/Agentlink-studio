# AgentLink Studio — 实测记录（2026-12-18）

环境：Windows 11 专业版 build 26300；Node.js 24.22.0；Git 2.53；Microsoft Edge（WebView 引擎）；DSH Desktop 0.3.0-rc.3，本机 DSH Agent Bridge 正在运行并已登录 DeepSeek 账号。

## 1. 最终结果一览

| 验证 | 结果 |
|---|---|
| `node scripts/run-tests.mjs` | **9/9 test files passed**（scope、flow、lease、dsh-adapter、dsh-package、hub、studio-service、harnesses、security；其中 studio-service 6 个用例、harnesses 3 个、security 3 个通过） |
| `node scripts/live-agent-e2e.mjs`（直接后端 + 真实 DSH 模型） | **通过**。模型实际编辑 `src/auth/auth.mjs`，改动文件仅该文件；Hub 验收 1/1；自动回传后本地文件含 `ALLOWED_ROLES`。 |
| `node scripts/studio-ui-e2e.mjs`（Playwright 驱动真实界面 + 真实 DSH 模型） | **通过**。UI 走完上传 → 划范围 → 派发 → 实时日志 → submit → integrate → 本地回传 → 邀请成员；`pageErrors: []`。 |
| `node scripts/studio-reliability-ui.mjs`（Playwright + 脚本化假 Agent） | **通过**。越界失败 → 卡片出现「释放并重试」→ 第 2 代成功 → 集成；失败与成功后的工作副本都被清理。 |
| `node scripts/studio-harness-ui.mjs`（Playwright 设置界面） | **通过**。列出 5 个 Harness、显示已检测/未检测与登录提示，保存 Codex 后侧栏切到 Codex CLI。 |
| `node scripts/studio-lifecycle-ui.mjs`（Playwright + 可控假 Agent） | **通过**。活跃 run 点「取消并释放认领」→ 状态 cancelled → Hub 包回到 idle → 工作副本删除 → idle 卡片保留上次日志入口。 |
| `node tests/harnesses.test.mjs` | 3/3：5 Harness 注册/环境变量检测；Codex JSONL 事件 → Studio update 转换；Codex 未登录预检可操作报错。 |
| `node tests/security.test.mjs` | 3/3：验收环境白名单、Hub 注册限流 + 安全头、state.json 损坏从 `.bak` 恢复。 |
| `node scripts/verify-distribution.mjs`（Windows 分发全流程） | **通过**：校验 ZIP→解压→临时目录安装→快捷方式→内置 Node doctor→安装后的应用 API→VBS 启动器→卸载（保留用户数据）。详见 `distribution-verification.json` 与 [distribution.md](distribution.md)。 |
| `node scripts/tauri/verify-tauri.mjs`（Tauri 真实窗口） | **通过**：release exe 与 NSIS 安装后的 exe 都通过真实 WebView2 CDP 验证；Hub/DSH/5 Harness 正常，关闭窗口后 sidecar 终止。见 `tauri-verification.json`、`tauri-installed-verification.json`。 |
| `node scripts/tauri/verify-update.mjs`（0.2.2→0.2.3 自动更新） | **通过**：真实 WebView2 页面调用 `check_update` / `install_update` → 签名校验 → 安装 → ProductVersion 与 registry 变 0.2.3。见 `tauri-update-verification.json`。 |
| `node scripts/tauri/verify-update-ui.mjs`（设置页 updater UI） | **通过**：设置 modal 显示当前版本 0.2.3 → 点「检查更新」→「当前已是最新版本。」。见 `tauri-update-ui-verification.json`。 |
| `node scripts/tauri/verify-preflight.mjs`（不可写数据目录） | **通过**：原生错误框「AgentLink Studio 启动失败」+ 程序目录错误日志 + exit 1。见 `tauri-preflight-verification.json`。 |
| `node scripts/probe-harness-acp.mjs`（分别手动探测） | DSH 完整成功；Gemini 0.74.1、Qwen Code 0.30.6、Kimi Code 2.10.1 的 ACP `initialize` 成功；`newSession` 都因**未登录/缺 API key**失败（见 [harness-adapters.md](harness-adapters.md)）。 |
| `node scripts/start-studio.mjs --no-browser`（最终启动入口） | 通过：Studio 服务 8811 可访问，bootstrap 返回 `hubConnected=true`、`agentAvailable=true`；内嵌 Hub 自动起在 8787。 |
| `node scripts/start-studio.mjs`（最终桌面窗口） | 通过：打开带专用 Edge profile 的应用窗口，窗口标题为 **AgentLink Studio**，本地服务确认 `transport=web-app-window`。 |

UI e2e 生成的最终报告在 `studio-ui-e2e.json`。这是最后一次运行（截图与下列哈希一致）：

- 项目：`TaskFlow 权限校验`，项目 id `p_95e468676e`
- 工作包 id：`package`；write scope：`src/auth/`
- Agent 提交：`968c9935afe318082b0c90f474b8357b2a5ec96a`
- 集成的 commit：`c230957692e4d04086123dd1a1f14fd13cfd348a`（= 当时 Hub `integrationHead`，也 = 上传者本地 `main` 的 HEAD）
- changed files：`["src/auth/auth.mjs"]`
- 服务端 check：`node verify/auth.mjs` → `ok: true`，exitCode 0，64 ms
- 运行时元数据：`DSH Agent Bridge (ACP)` · `harnessId: dsh` · `deepseek-account / deepseek-flash` · reasoning effort `max` · permission `workspace-write` · session `1d5f6f8d-d034-4a04-9126-0542403e7a3e`
- 本地回传：sync `ok: true, updated: true`，上传者原目录 `git status --porcelain` 为空
- 工作副本：集成后自动清理（报告 `workspaceCleaned: true`）
- 邀请：生成 `ainv_` 前缀的一次性邀请码（报告只保留前缀）

另一次不带 UI 的真模型运行 `scripts/live-agent-e2e.mjs` 也通过：提交 `34e0c61f6945fe2499adcede3690eae2686cbab7`，集成 `2e99c76bc09bcf5082a0c8e8b9a9b04d46224243`，同样仅改 `src/auth/auth.mjs`，`node verify/auth.mjs` 通过，本地已回传并一致。

## 2. UI e2e 实际走通的步骤

脚本是 [scripts/studio-ui-e2e.mjs](../scripts/studio-ui-e2e.mjs)。它使用**临时目录 + 自己的临时 Hub**，不碰用户的真实数据目录；它读入 `examples/studio-demo-project` 的一份副本，然后：

1. 打开 Studio 首页，确认 Hub 已连接、本机 DSH Agent 就绪。
2. 点击“新建协同项目”，填名称与描述，选择本地 Git 文件夹，确认预览显示“Git 仓库干净 · 分支 main · 可以上传”。
3. 点击“上传到 Hub 并继续”，进入项目看板。
4. 打开“划分新区域”，在文件树点击 `src/auth`；填标题、任务描述、验收命令 `node verify/auth.mjs`、补充约束；保存后出现一个 `待认领` 工作包。
5. 点击“认领并派发本机 Agent”：Hub 发 lease，Studio clone 独立工作副本，经 DSH Agent Bridge 建 ACP 会话并设置 `workspace-write`；真实 DSH Agent 读取文件、调用编辑工具、运行验证脚本。日志抽屉实时出现工具调用与 Agent 回复。
6. 当卡片出现“集成并回传本地”时，已确认 DSH 返回 `end_turn`、Studio 已把变更 commit 并 push，Hub 的 `submit` 做了范围校验且验收 1/1 通过。
7. 点击“集成并回传本地”，看板进入 `已集成`，并显示“已回传到上传者本地”。
8. 在 UI 里邀请 `Bob`，断言生成邀请码、弹窗显示“已生成 Bob 的邀请码”。
9. 脚本独立核对原始本地目录的 `src/auth/auth.mjs` 已包含 `ALLOWED_ROLES`，`git status --porcelain` 为空，HEAD 等于 Hub 的 `integrationHead`。
10. 脚本从 `getRun` 确认 `workspaceCleaned: true`：集成后旧的任务工作副本已经自动清理。

### 截图（均为 1420×900，来自这次 UI e2e）

| 文件 | 内容 |
|---|---|
| [01-dashboard.png](screenshots/01-dashboard.png) | 首页：工作台、Hub 已连接、DSH Agent 已就绪 |
| [02-upload-project.png](screenshots/02-upload-project.png) | 上传弹窗：选本地 Git 文件夹、干净状态预览 |
| [03-scope-editor.png](screenshots/03-scope-editor.png) | 划分修改区域：文件树、可写范围、验收命令、补充约束 |
| [04-board-idle.png](screenshots/04-board-idle.png) | 看板：工作包待认领 |
| [05-agent-running.png](screenshots/05-agent-running.png) | 本机 DSH Agent 执行中：实时工具日志抽屉 |
| [06-agent-submitted.png](screenshots/06-agent-submitted.png) | Agent 完成、Hub 验收通过、已提交待集成（抽屉里是 Agent 总结） |
| [07-board-submitted.png](screenshots/07-board-submitted.png) | 关闭抽屉后的看板：已提交卡片与“集成并回传本地”按钮 |
| [08-board-integrated.png](screenshots/08-board-integrated.png) | 集成完成：已集成卡片、本地已与 Hub 一致 |
| [09-invite-member.png](screenshots/09-invite-member.png) | 邀请成员：一次邀请码与复制按钮 |
| [10-failure-retry.png](screenshots/10-failure-retry.png) | 可靠性脚本：越界执行失败后的卡片与「释放并重试 / 查看日志 / 释放认领」按钮（假 Agent，不消耗模型额度） |
| [11-harness-settings.png](screenshots/11-harness-settings.png) | Harness 设置界面：5 个选项、已检测/未检测、登录提示、保存切换（不调用模型） |
| [12-cancel-task.png](screenshots/12-cancel-task.png) | 运行中界面：取消任务按钮（生命周期假 Agent 测试） |
| [13-tauri-window.png](screenshots/13-tauri-window.png) | 真实 Tauri 2 + WebView2 窗口中的 Studio 首页（`verify-tauri.mjs` 截图） |
| [14-tauri-update-settings.png](screenshots/14-tauri-update-settings.png) | Tauri 设置页的「应用更新」：当前版本 0.2.3、检查更新、已是最新 |

**推荐先看**：01、03、05、08。

## 3. 自动化测试覆盖（7 个文件）

- `tests/scope.test.mjs` — 路径规范化、大小写、目录前缀、越界/重叠/受保护路径。
- `tests/flow.test.mjs` — 旧版本地 CLI 的两 owner 流程。
- `tests/lease.test.mjs` — 过期、generation fencing、重领。
- `tests/dsh-adapter.test.mjs`、`tests/dsh-package.test.mjs` — DSH 工具参数/返回值与 bundle。
- `tests/hub.test.mjs` — 在进程内起 Hub 和本地 Git：
  - 注册、创建项目并上传、激活后对 truth repo 的 push 被拒绝；
  - 邀请成员加入；scope 重叠被 `INVALID_MANIFEST` 拒绝；
  - 只能 owner 认领；视图不泄露 token；
  - 从 Hub clone；
  - 越界提交 push 到 inbox → submit `OUT_OF_SCOPE`；
  - 验收失败 `CHECKS_FAILED` 留租约；修好后 submit 成功；
  - 非 owner integrate 403；owner 集成后 truth repo 的 integration 内容正确。
- `tests/studio-service.test.mjs` — 使用假 ACP 客户端但真实 HTTP Hub、真实本地 Git：
  - StudioService 上传/建包/认领/独立工作副本/流式事件；
  - 伪造变更 → 提交 → Hub 检查 → 集成 → 上传者本地 ff-sync → 再次 sync 无变化；
  - runtime 元数据与 check 记录；范围 API 的重叠拒绝。
  - 服务重启后读取 `runs/` 中被中断的运行：状态变为 `RUN_INTERRUPTED`，日志与租约 token 仍在，可 `releaseTask` 并清理工作副本；
  - 越界失败保留租约 → 释放清理旧工作副本 → 第 2 代重试成功 → 集成并清理；
  - `removeWorkspace` 拒绝工作区根之外的任意路径。

## 4. 这次实测里明确确认的点

- **真正的本机 DSH**：不是假的 print 输出。`connectLocalAgent()` 从正在运行的 DSH Agent Bridge endpoint 启动 ACP，新建会话，经由模型工具调用实际修改工作副本，并产生真实 agent_message 文本与工具记录。
- **租约/权限**：实际读到 `permission` 配置的当前值为 `auto-approve` 后，`setConfigOption('permission','workspace-write')` 成功；提交元数据记录的是 `workspace-write`。
- **范围是强制点而非提示**：最终 diff 只有 `src/auth/auth.mjs`，等于 write scope `src/auth/` 内；hub 测试另外覆盖了跨范围拒绝。
- **验收是 Hub 跑的**：Hub 在独立临时 worktree 里跑 `node verify/auth.mjs`；测试项目初始是失败的，Agent 完成后通过（1/1）。
- **本地回传真实发生**：最终上传者本地目录的 `src/auth/auth.mjs` 已含 `ALLOWED_ROLES`，`git status` 干净，HEAD 等于集成 commit。
- **应用窗口真实打开**：最终 start-studio 启动后，Win32 进程列表中 msedge 中有且只有一个顶层窗口标题是 AgentLink Studio（14 个子进程属于同一个专用 profile），本地 API 返回 `web-app-window`。

## 5. 没验证 / 已知限制

- **没有做第二台真实机器的联调**：Hub 的网络路径、邀请码接受、clone/fetch 都是本机回环上的 HTTP 验证。最终目标是全网可达（公网 Hub + HTTPS，不依赖局域网）；当前只是架构上允许把 Hub URL 设置为任意可达地址，还没有公网/TLS/防火墙实测。详见 [studio-guide.md](studio-guide.md) 的“全网部署”一节。
- **HTTPS、防恶意 Hub 用户、防脚本注入**：均无。Hub 只有本地生成用户 + Bearer token；验收命令以 Hub 用户权限执行。
- **没有在真实 DSH GUI 里逐一检查新增子会话的展示**；我们确认的是 ACP 协议响应、客户端日志和提交的 sessionId。
- **没有做多 Agent 同时执行/并发冲突的 UI 测试**（Hub 单元测试覆盖串行状态与保护；真实并发侧未压测）。
- **Electron 外壳不采用**：在这台机器的 DSH 进程沙箱下，Electron 42/45 的独立窗口在创建前崩溃（Windows Application Error: `electron.exe`，`0xc0000005`；Mojo `platform_channel` 报 `拒绝访问 (0x5)`）。`--version` 可运行。最终桌面外壳改用 Edge 的应用窗口（`--app`），界面、服务和协议与 Electron 无关。
- **没有做安装包**：当前是桌面开发版（`start-studio.cmd` / `node scripts/start-studio.mjs`），依赖本机 Node 与 Edge，不是可分发 .exe/.msi。Tauri 等壳只是候选。
- 清理说明：用于调试的 Electron 试验文件、临时 PID/日志/缓存和临时 e2e 工作目录已删除。`docs/studio-ui-e2e.json` 与 `docs/screenshots/` 是保留的证据。

## 6. 可用性与可靠性优化（同日晚）

已实现并由测试覆盖：

- **运行状态与日志持久化**：本地服务把 run（含日志与当前租约 token）写入 `<dataDir>/runs/*.json`，日志最多 500 条，写文件采用临时文件 + rename。提交成功后 lease token 立即从 run 中清空；失败或中断时 token 会保留用于释放。
- **重启恢复**：本地服务重启后能读出被中断的 run，把 `starting|running|verifying` 标记为 `failed`（`error.code = RUN_INTERRUPTED`），保留已写出的日志、工作副本和租约 token。界面可查看日志、直接释放认领或点「释放并重试」，不需要等 30 分钟租约过期。
- **工作副本自动清理**：集成成功或释放认领后自动删除 `workspaces/` 下对应工作副本（只允许清理 `workspaces/` 根目录内的路径），日志仍保留。防止长期使用时磁盘只增不减。
- **一键失败重试**：失败卡片新增「释放并重试」：先释放旧租约并清理旧副本，再重新认领为下一代（新的 generation 和工作副本）。
- **运行日志复制**：日志抽屉新增「复制日志」按钮；工作副本已清理时隐藏「打开工作副本」并显示说明。
- **提示位置**：toast 移到主内容区左下角，不再被 Agent 日志抽屉的底部按钮遮挡。
- **验证**：`node tests/studio-service.test.mjs` 3 个用例通过（正常全流程 + 重启恢复 + 越界失败/重试/清理）；`node scripts/studio-reliability-ui.mjs` 通过，并生成第 10 张截图与 `docs/studio-reliability-ui.json`；真实模型 UI e2e 重新通过（上面的最终哈希来自这一轮）。全量 `node scripts/run-tests.mjs` 为 **7/7 test files passed**。

仍待后续处理：多实例同时使用同一数据目录、取消正在执行的 Agent（目前只能等其结束或服务退出）、旧版本遗留的无主 `workspaces/` 清理、`runs/` 历史数量上限、真正的全网 HTTPS 部署。两机连接测试按用户要求暂缓。

## 7. 多 Harness 适配（0.2.1）

- 新增 5 个可选本机 Harness：DSH Agent Bridge、Codex CLI、Gemini CLI、Qwen Code、Kimi Code。设置页可切换，**每台电脑各自选择，Hub 不强制两台/各成员一致**；每次 run、submission runtime 记录 `harnessId / harnessName / agent`。
- 新增/改动：`studio/agent/harnesses.mjs`、`studio/agent/codex-exec-agent.mjs`、泛化的 `AcpAgentClient`、`StudioService`/`StudioStore` 的 harness 选择、设置 UI。
- 自动检测：`AGENTLINK_HARNESS_<ID>_CLI` / `AGENTLINK_<ID>_CLI` → npm 全局安装 → PATH → Codex 本机安装位置。检测只代表找到 CLI，不代表已登录。
- **实测边界**：
  - DSH：真实模型 + 完整 UI 全流程再次通过（上面的新哈希）。
  - Gemini / Qwen / Kimi：用临时安装的 CLI（0.74.1 / 0.30.6 / 2.10.1）实测 ACP `initialize` 成功，`session/new` 因未登录失败；没有做真实模型调用。
  - Codex：本机 Codex CLI 0.167.0-alpha.4.1 存在但 `codex login status` 为 `Not logged in`；未做真实模型调用。`codex exec --json` 适配器用假 CLI 测试通过，真实登录后即可进一步验收。
- 新增测试：`tests/harnesses.test.mjs`（3 个用例）、`studio-service.test.mjs` 的 harness 选择元数据用例；`node scripts/studio-harness-ui.mjs` 通过并生成 [11-harness-settings.png](screenshots/11-harness-settings.png) 与 `docs/studio-harness-ui.json`。
- 该轮全量：`node scripts/run-tests.mjs` → **8/8 test files passed**。

## 8. 安全与运行生命周期（0.2.2，最新一轮）

本轮没有重新调用真实模型；新增能力均通过可控假 Agent 的 service/UI 测试，并保留之前真实 DSH 全流程结果。

- **取消**：运行抽屉与活跃卡片新增「取消任务」；`StudioService.cancelTask` 终止本机 Agent（ACP `session/cancel` + dispose），状态 `cancelled / RUN_CANCELLED`，自动释放 Hub lease、清理工作副本，包回到 `idle`。`verifying` 阶段返回 `NOT_CANCELLABLE`；取消后的 idle 卡片可看「上次运行日志」。
- **超时**：run 记录 `timeoutSeconds`，默认 1800 秒，可在设置里改成 0–10080 分钟（0=不限）；到期自动取消、释放、清理，状态 `timed_out / RUN_TIMEOUT`。计时覆盖 prompt 阶段，不覆盖 Git 提交阶段。
- **安全加固**：
  - Hub `runAcceptance` 改用环境变量白名单，不继承 `GEMINI_API_KEY`/`OPENAI_API_KEY`/Harness token 等；验收仍无 OS 级隔离。
  - `LocalGit` 的 Git token 改由 `GIT_CONFIG_COUNT/GIT_CONFIG_KEY_0/GIT_CONFIG_VALUE_0` 环境变量传入，而不是 argv 的 `-c http.extraHeader=...`。
  - Hub `POST /api/users/register` 按 IP 限流（默认 60/分钟，可配置）；超过返回 429 + Retry-After。
  - API/Git 响应带 nosniff/DENY/no-referrer 安全头；500 不返回内部错误文本。
  - Hub `state.json` 保存前留 `.bak`；主文件损坏时自动回退并恢复为有效 JSON。
- **测试**：`tests/studio-service.test.mjs` 新增 cancellation、timeout 两个用例（该文件共 6 个全过）；`tests/security.test.mjs` 3 个用例新增；`scripts/studio-lifecycle-ui.mjs` 通过并存 `docs/studio-lifecycle-ui.json` + [12-cancel-task.png](screenshots/12-cancel-task.png)。`studio-reliability-ui`、`studio-harness-ui` 重跑仍通过。
- **全量**：`node scripts/run-tests.mjs` → **9/9 test files passed**。
- **流程与开源方案筛选**：见 [security-lifecycle.md](security-lifecycle.md)（信任边界、状态机、用户 SOP、本轮安全措施、仍未解决项；参考了既有竞品笔记中的 spec-kitty / singular-lite / dsh-agent-teams 等，未直接引入外部代码）。

## 9. 产品化与 Windows 分发（0.2.2 后续轮次）

- **GitHub 调研**：Tauri（约 114k★，sidecar 官方支持、NSIS/WiX Windows 安装器）被视为长期最优；Pake 不解决本地 Node 服务/安装器定制；Inno Setup 相关开源仓库很小、本机也没有 ISCC。本机无 Rust/Cargo、无 .NET SDK，所以本轮没有直接应用 Tauri，也没有复制外部项目代码。来源与取舍见 [distribution.md](distribution.md)。
- **本轮交付**：`node scripts/build-distribution.mjs` 生成自包含 Windows x64 分发目录 | ZIP | manifest（内置 Node v24.22.0）。便携入口 `app/Start AgentLink Studio.vbs`（隐藏控制台）；`Install AgentLink Studio.cmd` → PowerShell 5 当前用户安装到 `%LOCALAPPDATA%\Programs\AgentLink Studio`，创建桌面/开始菜单快捷方式和 HKCU 卸载项；`Uninstall-AgentLinkStudio.ps1` 卸载，默认保留 `%APPDATA%\AgentLink Studio` 数据（`-PurgeData` 才删除）。
- **新增工具**：`scripts/studio-doctor.mjs`（Windows/Node/Git/Edge/数据目录/5 个 Harness 检测）、`scripts/build-distribution.mjs`、`scripts/verify-distribution.mjs`、`packaging/windows/*` 模板；`studio/assets/icon.ico` 用于快捷方式图标。
- **分发验证（临时目录，未改真实桌面/HKCU）**：`node scripts/verify-distribution.mjs` 全部通过：
  1. ZIP 大小与 SHA-256 和 manifest 一致，解压成功；
  2. PowerShell 5 安装器执行成功（临时 InstallDir/DesktopDir/StartMenuDir、`-NoRegistry`）；
  3. WScript.Shell 读回快捷方式 Target=`wscript.exe`、Arguments=`…\Start AgentLink Studio.vbs`、Icon=`icon.ico`；
  4. 安装后的内置 `node.exe` 跑 `studio-doctor.mjs`，exit 0（Windows/Git/Edge/DSH Harness 检测）；
  5. 安装后的内置 Node 启动 `start-studio.mjs --no-browser`，`/api/studio/info` 与 bootstrap 成功，Hub 已连接、本机 DSH Agent 就绪；
  6. **wscript.exe → VBS → node.exe** 实际启动成功（设置 `AGENTLINK_STUDIO_NO_BROWSER=1` 做无窗口验证），停止服务后继续；
  7. 卸载器移除安装目录与临时快捷方式、用户数据保留；
  8. 结果写到 `distribution-verification.json`，`passed: true`。
- **未做**：真实桌面/HKCU 不可逆安装测试（脚本按 HKCU 无管理员实现；临时目录路径已验证）；代码签名、SmartScreen 证书、自动更新、WinGet 上架、arm64。（Tauri 原生壳已在紧接的下一轮完成，见 §10。）

## 10. Tauri 2 原生壳 + NSIS 安装器（0.2.2，最新一轮）

- **工具链补齐**：rustup/rustc 1.100.1 stable-msvc（清华镜像）、VS Build Tools 2022 17.14.47 的 VCTools recommended（MSVC 14.44.35207 + Windows SDK 10.0.26100.0）、@tauri-apps/cli 2.13.1、tauri 2.13.1、tauri-plugin-shell 2.6.0、NSIS 3.13 + nsis_tauri_utils 0.6.1。详见 [tauri.md](tauri.md)。
- **壳实现**：`src-tauri/src/main.rs` 用 `app.shell().sidecar("node")` 启动随包 `node.exe` + `runtime/scripts/start-studio.mjs --no-browser --port <随机空闲端口>`，解析 stdout 的 `AgentLink Studio: http://...`，内嵌启动页 `desktop/index.html` 通过 `window.__TAURI__.core.invoke('backend_status')` 轮询后跳转。退出时 `RunEvent::Exit` kill `CommandChild`（Job Object）。WebView2 数据目录显式设为 `<data>/webview`；`AGENTLINK_TAURI_REMOTE_DEBUG_PORT` 是仅自动验证用的 opt-in 调试开关。
- **构建结果**：`src-tauri/target/release/agentlink-studio.exe`（4,611,072 bytes，SHA-256 `766a8267…`）；官方 NSIS 3.13 打包得到 **`dist/AgentLink-Studio-0.2.2-win-x64-tauri-setup.exe`**（40,072,642 bytes，SHA-256 `5c6c5ce1…`），manifest 见 `tauri manifest`。安装模式 currentUser，WebView2 采用 downloadBootstrapper，压缩 zlib。
- **真实窗口验证**（`scripts/tauri/verify-tauri.mjs`）：启动 exe → CDP `/json/list` 等到 Studio URL → Playwright `connectOverCDP` 进入真实 WebView2 → 断言标题、`Edg/159…` UA、页面文本、`window.studio.call('bootstrap')`（`hub.connected=true`、`agent.available=true`、5 个 Harness）→ 截图 → `CloseMainWindow` → exit code 0，`tauri.log` 有 `Node backend stopped`，Node sidecar 无残留。release exe 与 NSIS 安装后 exe 各通过一次：见 `tauri-verification.json`、`tauri-installed-verification.json`。
- **NSIS 实际安装/卸载**：`/S` 安装到 `%LOCALAPPDATA%\AgentLink Studio`（含 `agentlink-studio.exe`、`node.exe`、`runtime/`、`uninstall.exe`）；桌面与开始菜单快捷方式指向 `agentlink-studio.exe`；HKCU 键 `AgentLink Studio` 0.2.2 存在。运行已安装 exe 的 CDP 验证通过后，`uninstall.exe /S` 删除安装目录、两个快捷方式与 HKCU 键。后来一次从 `dist` 内运行安装器被装到 `dist` 并因 Low 完整性 `0xc0000409` 崩溃（详见 [tauri.md](tauri.md) §5 第 7 条）；已清残留并按正确路径重装，重新 CDP 验证通过，当前运行中。
- **踩坑/绕过**：DSH 工作区文件带 Low 完整性标签，导致直接在 workspace 启动 Tauri 时不能写 `%TEMP%`/`%APPDATA%`，需复制到 Medium 目录（`%TEMP%` 或 NSIS 安装目录）验证；NSIS 的 `error creating mmap` 同因，需把 NSIS 工具链复制到 `%TEMP%` 后设 `NSIS_PATH`；GitHub 下载 NSIS 用 `curl --ssl-no-revoke --http1.1`；`tauri build` 的重编 ACL 冲突用独立 target/bundle 步骤绕过。完整说明见 [tauri.md](tauri.md)。
- **本轮新增验证**：`docs/tauri-verification.json`、`docs/tauri-installed-verification.json`、[13-tauri-window.png](screenshots/13-tauri-window.png)；全量 `node scripts/run-tests.mjs` 仍 **9/9**。本轮没有在 Tauri 窗口内重新调用真实模型；真实 DSH 联调记录仍是 §7 的 e2e。
- **未做（该轮）**：代码签名、自动更新（bundle 时有 `__TAURI_BUNDLE_TYPE` 警告，无 updater 暂无影响）、MSI/WiX、WinGet 上架、macOS/Linux/arm64、Tauri 原生文件选择器等。（自动更新/启动预检已在 §12 的 0.2.3 A 轮完成。）

## 12. A 轮：安装与升级可靠性（0.2.3，最新一轮）

- **0.2.3 产物**：`dist/AgentLink-Studio-0.2.3-win-x64-tauri-setup.exe`（41,250,221 bytes，SHA-256 `b538d70f…`）+ `.exe.sig`（Minisign，448 bytes）+ `tauri manifest`；`dist/updates/latest.json` 为本地测试更新源。详见 [tauri-update.md](tauri-update.md)。
- **启动预检**：Rust 在 Builder 之前验证数据目录可写；失败弹原生 MessageBox 并写 exe 同目录 `agentlink-startup-error.log`，exit 1。Builder/window 失败也走原生错误框。`verify-preflight.mjs` 将 data dir 指向已有文件：窗口标题「AgentLink Studio 启动失败」、错误日志含对应路径、关闭后 exit 1。
- **安装目录提示**：`src-tauri/nsis/hooks.nsh` 的 `NSIS_HOOK_PREINSTALL` 在 GUI 模式下对非 `%LOCALAPPDATA%\AgentLink Studio` 目录弹默认 No 的警告；静默 `/S` 不弹。hook 已编译，交互式警告未自动点击测试。
- **Tauri 官方 updater**：`tauri-plugin-updater 2.14.1`、`createUpdaterArtifacts: true`、Minisign 密钥对（公钥在 conf，私钥在 `%USERPROFILE%\.tauri\agentlink-updater.key`）、`requireSignedVersion: true`、`endpoints: http://127.0.0.1:8791/latest.json`、`dangerousInsecureTransportProtocol: true`（仅本机测试）。设置页加「应用更新 / 检查更新 / 安装更新并重启」（非 Tauri 的 Edge 模式显示不可用）。app 命令 permission：`allow-update-commands`（app_version/check_update/install_update）+ `allow-backend-status`（否则本地 loading 页会被 ACL 拒）。新增 `studio-remote` capability（只允许 `http://127.0.0.1:*/*` + core default + update 命令，不给 shell）。
- **真实升级**：基座 0.2.2（带 updater/预检/修复）→ `check_update` 找到 0.2.3 → `install_update` 下载验签 → **先 kill Node sidecar**（修复第一次尝试时 `node.exe` 被锁导致 NSIS “无法打开要写入的文件” 卡住）→ passive NSIS 安装 → 旧进程 exit 0 → 新 exe ProductVersion=0.2.3、HKCU DisplayVersion=0.2.3。首试失败时半更新状态后已用基座安装器恢复再重试。
- **验证报告**：`tauri-update-verification.json`、`tauri-update-ui-verification.json`、`tauri-preflight-verification.json`、更新后的 `tauri-verification.json`（release 0.2.3）、`tauri-installed-verification.json`（已安装 0.2.3）；截图 13、14。`node scripts/run-tests.mjs` → **9/9 test files passed**（版本断言 0.2.3）。
- **仍未做**：Authenticode 代码签名（SmartScreen 仍可能提示；Minisign 只是 updater 负载签名）、公网 HTTPS 更新通道/生产密钥托管、回滚/降级 UI 与分批更新、CI 自动验证、MSI/macOS/Linux。`dangerousInsecureTransportProtocol` 与本地端点只是测试配置，正式发布需改 HTTPS。

## 11. Git Credential Manager 弹窗修复（2026-12-19）

- **现象**：用户看到 Git Credential Manager 弹窗，要求为 `http://127.0.0.1:64184/` 输入用户名/密码。
- **定位**：进程树显示是 `tests/hub.test.mjs` 的未认证 `git ls-remote`（临时 Hub 端口 64184、`agentlink-hub-test-kA0yPt`）触发系统 credential helper；测试的 `spawnCaptureAsync` 在 60s 超时只杀顶层 git，GCM 及其父级 sh/git-remote-http 子进程残留，并且 `status=null` 被 `assert.notEqual(status, 0)` 误当作通过。不是 Studio 正常认证路径缺 token。
- **修复**：
  - 测试 `gitAsync` 强制 `-c credential.helper=`，并设 `GIT_TERMINAL_PROMPT=0` / `GCM_INTERACTIVE=never` / `GIT_ASKPASS=''`；status=null 时直接抛错，不再把超时误判为通过；hub 测试新增 LocalGit 未认证快速失败断言；
  - 产品 `LocalGit.run` 也加入 `credential.helper=`（有 token 时 env config 为 `http.extraHeader` + `credential.helper=` 两项，无 token 时只有空 helper 一项），确保无论 token 是否提供都不会弹出交互式凭据窗口；
  - 结束泄漏的测试进程树（taskkill /T）、删除该临时 Hub 目录。
- **回归**：`node tests/hub.test.mjs` 4.1s 通过（之前等待 60s 超时）；全量 `node scripts/run-tests.mjs` 31.3s **9/9 test files passed**；结束检查无 `git-credential-manager.exe` / `git-remote-http.exe` 残留、无 `agentlink-hub-test-*` 临时目录。

## 13. C/D 轮：核心协作/权限 + 运行可靠性与 Harness（0.2.4，最新一轮）

- **GitHub 调研优先高星**：ACP 官方 4,907★；p-queue 4,309★；apache/casbin-node-casbin 2,934★（apache/casbin 20,557★）；dagrejs/graphlib 1,755★。完整来源/取舍见 [collaboration-reliability.md](collaboration-reliability.md) §1；低星实验项目仅作线索，没有采用其代码或作为方案依据。
- **依赖门禁**：manifest package 新增 `dependsOn`；未知/自依赖/环 422；删除被依赖包 409；未集成时 claim 返回 409 `DEPENDENCIES_NOT_MET`（不建租约）；Studio startTask 在 claim 前拒绝且不建 run/工作副本；卡片显示依赖 chips，未满足时无派发按钮；编辑框可勾选依赖。`harness` 同时加入 manifest。
- **邀请生命周期**：默认 7 天过期（上限 30 天，可传 TTL）；过期不可接受（404）；owner 可 `revokeInvite`（原码立即失效）和 `renewInvite`（新码+新有效期）；UI 显示有效期/撤销/重新生成/新码 banner；非 owner 被拒。旧的无过期字段邀请仍兼容接受。
- **逐包 Harness**：package `harness` 覆盖 profile；优先级 explicit > package > profile；实际 `harnessId/harnessName` 与 `submission.runtime` 按实际执行记录。UI 设置下拉 + 卡片 chip。
- **本机并发上限**：`maxConcurrentRuns` 默认 1，0–8；starting 预留槽防并发竞态；超限 `RUN_CONCURRENCY_LIMIT`，不 claim；取消后槽位释放可再启动；设置页可改并持久化。
- **新测试**：`tests/hub.test.mjs` 加依赖门禁 + 邀请生命周期用例；`tests/studio-service.test.mjs` 加逐包 Harness、依赖拒绝、并发上限 3 个用例。`node scripts/run-tests.mjs` → **9/9 test files passed**。
- **UI 回归**：`node scripts/studio-harness-ui.mjs`、`node scripts/studio-reliability-ui.mjs` 均通过；新增 `node scripts/studio-collab-ui.mjs` → **COLLAB UI CHECK PASSED**（真实 Edge；见 `studio-collab-ui.json` 与截图 [15-collab-dependencies.png](screenshots/15-collab-dependencies.png)、[16-collab-package-editor.png](screenshots/16-collab-package-editor.png)、[17-invite-lifecycle.png](screenshots/17-invite-lifecycle.png)）。
- **0.2.4 发行物**：`AgentLink-Studio-0.2.4-win-x64-tauri-setup.exe`（42,081,615 bytes，SHA-256 `20acb066…`）+ `.sig` + `manifest`。真实 0.2.3 → 0.2.4 updater 通过（见 [tauri-update.md](tauri-update.md) §9）；已安装 0.2.4 和 release exe 的 CDP 验证通过；设置页 0.2.4 更新 UI 通过。
- **仍未做**：角色细分（reviewer/viewer）、细粒度权限矩阵、邀请成员删除、依赖级联/图形、队列而不是拒绝式并发、token 预算、跨重启续跑、公网/两机测试（B）、Authenticode/公网更新。完整边界见 [collaboration-reliability.md](collaboration-reliability.md) §7。

## 14. 上线阻断第 1 批（0.2.5，最新一轮）

- **高星调研**：better-auth 31,141★、lucia 10,442★、panva/jose 7,929★、rate-limiter-flexible 3,610★、express-rate-limit 3,321★、Tauri 官方插件仓 1,867★、Caddy 80,236★、restic 37,971★、Moby 72,406★。本轮采用 Tauri 官方 `single-instance 2.5.5`；其余作为后续认证/限流/反代/备份/隔离依据。见 [launch-readiness.md](launch-readiness.md) §1。
- **协议握手**：新增 `PROTOCOL_VERSION = 1` / `x-agentlink-protocol`；Hub health 返回 `protocolVersion`，除 health 外所有 `/api/*` 要求匹配，缺失/错版 426 `PROTOCOL_VERSION_MISMATCH`；HubClient 自动发送、hubHealth 检查旧 Hub。**升级需 Studio↔Hub 成对**；Git smart HTTP 不受影响。新的 security 测试覆盖缺头/错版/旧 Hub 不兼容。
- **单实例**：新 `src/data-dir-lock.mjs`，`createStudioWebServer` 在构造前写 `studio.lock`（`wx`，pid+token），活跃 owner 抛 `DATA_DIR_IN_USE`；正常关闭释放；Tauri 退出会 TerminateProcess Node sidecar，留死 PID 锁，下次启动回收并验证。Tauri 侧加官方 `tauri-plugin-single-instance` 作为第一个插件，唤起已有窗口。security 测试加单写者+stale lock 回收。
- **验证**：`node scripts/run-tests.mjs` → **9/9 test files passed**；`verify-tauri` 已安装 0.2.5 通过；真实 updater 0.2.4→0.2.5 通过；`scripts/tauri/verify-single-instance.mjs` → **TAURI SINGLE INSTANCE VERIFICATION PASSED**（第二实例 exit 0、始终 1 个进程/1 个窗口、死 PID 锁重启回收）。报告：`tauri-single-instance-verification.json`、`tauri-update-verification.json`、`tauri-installed-verification.json`。
- **0.2.5 发行物**：`AgentLink-Studio-0.2.5-win-x64-tauri-setup.exe`（42,100,694 bytes，SHA-256 `de70c25d…`）；manifest `0.2.5`。CI 工作流 `.github/workflows/ci.yml` 已添加（尚未在 GitHub 实际运行）。
- **仍开放的上线阻断项**：验收命令隔离/公开注册风险、公网 HTTPS + 两机联调、账号/token 生命周期、全局限流/审计/备份演练、verifying 取消与超时、Authenticode/公网更新、回滚；完整清单见 [launch-readiness.md](launch-readiness.md) §4。

## 15. 上线阻断第 2 批：token 生命周期 + 全局限流（0.2.6，最新一轮）

- **Token 生命周期**：新会话 24h access token + 30 天 refresh token；`userFromToken` 检查过期；`POST /api/auth/refresh` 轮换 access+refresh 且旧 refresh 单次作废；`POST /api/auth/logout` 清空凭据。`StudioStore` 保存 expiry/refresh；`StudioService.ensureSession` 401 自动 refresh 保身份，refresh 过期抛 `SESSION_EXPIRED`、不再静默新注册。
- **全局限流**：`apiLimitPerMinute` 默认 600/min/IP（env `AGENTLINK_HUB_API_RATE_LIMIT`），对所有 `/api/*` 除 `/api/health` 生效，超限 429 + Retry-After；与注册限流叠加。测试：限 3 时第 4 次 429、health 仍 200。
- **测试**：`tests/security.test.mjs` 7/7；`tests/studio-service.test.mjs` 10/10；全量 `node scripts/run-tests.mjs` → **9/9 test files passed**。过期 access 401 → refresh 新 token → 旧 access 401 → 旧 refresh 复用 401 → logout 后均 401；Studio 自动 refresh 仍能 `getProject` 且 userId 不变；双过期无新用户。
- **0.2.6 产物**：`AgentLink-Studio-0.2.6-win-x64-tauri-setup.exe`（42,108,048 bytes，SHA-256 `eabda3a3…`）；manifest `0.2.6`。真实 0.2.5→0.2.6 updater 通过；已安装 0.2.6/release CDP、预检、设置页更新 UI、单实例均重新通过。
- **仍开放**：密码/邮箱/SSO/账号恢复与登录 UI（本轮只做 token 生命周期；会话长期失效后需重新邀请/加入）；分布式限流/审计；验收隔离；B 公网 HTTPS+两机；verifying 取消/超时；Authenticode/公网更新/备份恢复。见 [launch-readiness.md](launch-readiness.md) §4–§5。

## 16. 上线阻断第 3 批：账号密码/恢复码 + 审计修复（0.2.7，最新一轮）

- **复盘漏洞修复**：并发 401 自动刷新原来可能在失败者处清掉胜者刚保存的新 session；`ensureSession` 改 single-flight，测试并发两调用均成功、仅一次轮换。`SESSION_EXPIRED` 后清 session 会在下一次 ensureSession 落入自动注册分支；现保留失效标记并连续拒绝，测试两次 `SESSION_EXPIRED` 且 Hub 用户数不变。改名直接用旧 token 遇 401 会本地/Hub 分叉；现先 `ensureSession` 再 `renameMe`。
- **密码账号**：`scrypt`（N=16384,r=8,p=1，随机 salt，64-byte）哈希 + `timingSafeEqual`；`POST /api/auth/password`（已有密码需 currentPassword）、`POST /api/auth/login`、`POST /api/auth/recover`；一次性恢复码 `alrc_` 仅返回明文一次、服务端只存 SHA-256，恢复成功后轮换恢复码+token 对；密码账号名归一唯一；登录/恢复独立每 IP 限流（默认 20/min）。
- **UI**：设置页新增「Hub 账号安全」：设置密码显示一次恢复码；展开「登录已有账号 / 账号恢复」表单；真实 Edge `scripts/studio-account-ui.mjs` → **ACCOUNT UI CHECK PASSED**（设置密码→显示恢复码→登录→重开显示已设密码→恢复码重置并轮换 refresh token；pageErrors=[]），报告 `studio-account-ui.json`。
- **测试**：`tests/security.test.mjs` 8/8（新增密码/登录/恢复码）；`tests/studio-service.test.mjs` 10/10（并发 refresh、连续 SESSION_EXPIRED）；全量 9/9 test files passed；harness/collab UI exit 0。
- **0.2.7 产物**：`AgentLink-Studio-0.2.7-win-x64-tauri-setup.exe`（42,115,850 bytes，SHA-256 `af2e6c7a…`）；真实 0.2.6→0.2.7 updater、已安装/release CDP、预检、单实例、更新 UI 全部重新通过。
- **仍开放**：邮箱/SSO/外部账号、丢失恢复码后的找回、密码修改 UI、关闭公开 guest 注册、分布式限流/审计、验收隔离、B 公网 HTTPS+两机、verifying 取消/超时、Authenticode/公网更新/备份恢复。详见 [launch-readiness.md](launch-readiness.md) §6。

## 17. B 轮网络接入准备：trustProxy + 部署模板（0.2.8，最新一轮）

- **trustProxy**：`createHubServer` 新增 `trustProxy`（默认 env `AGENTLINK_HUB_TRUST_PROXY=1` 才开启）；开启时注册/全局限流/登录恢复限流使用 `X-Forwarded-For` 第一跳，否则用 socket 地址。默认不信任转发头；测试证明未开启时伪造不同 XFF 仍命中同一个桶，开启后才隔离。避免 Caddy 后所有用户共用 127.0.0.1 的 600/min 配额。
- **部署模板**：新增 `deploy/Caddyfile.example`（hub.example.com 自动 HTTPS 反代 127.0.0.1:8787）、`deploy/agentlink-hub.service.example`（低权限 user、127.0.0.1、TRUST_PROXY、限流 env、systemd）、以及完整步骤 [network-deploy.md](network-deploy.md)（VPS/域名/防火墙/Caddy/Studio 设置/内网临时方案/备份/剩余安全阻断）。
- **验证**：`tests/security.test.mjs` 9/9（新增 trustProxy 测试）；全量 `node scripts/run-tests.mjs` → 9/9 test files passed。0.2.8 真实 updater 0.2.7→0.2.8 通过；已安装 0.2.8 verify-tauri 与设置页更新 UI 通过；release/预检/单实例报告沿用 0.2.7（desktop 代码未变）。
- **0.2.8 产物**：`AgentLink-Studio-0.2.8-win-x64-tauri-setup.exe`（42,120,001 bytes，SHA-256 `679401b7…`）；manifest `0.2.8`。
- **未做**：真实 VPS/域名 DNS/Let's Encrypt 证书、两机跨地区 E2E、Caddy 本地 HTTPS 烟雾测试（官方 Windows 包下载极慢，已停止并清理）；**不要把 8787 暴露公网**。公开前仍需验收命令隔离、关闭 guest 自动注册、公网更新/签名/备份审计等，见 [network-deploy.md](network-deploy.md) §8、[launch-readiness.md](launch-readiness.md) §4。

## 18. 上线阻断第 4 批：邀请制注册 + verifying 取消/超时 + 审计/备份（0.2.9，最新一轮）

- **邀请制注册**：空 Hub 第一个用户允许初始化（owner）；之后无 `inviteCode` 调 `/api/users/register` 返回 403 `REGISTRATION_REQUIRES_INVITE`。`hub.registerWithInvite` 原子创建账号并接受邀请、返回 `joinedProjectId`；同一邀请不能注册第二人。Studio `joinProject` 遇 `REGISTRATION_REQUIRES_INVITE` 自动用邀请码注册后加入。`allowOpenRegistration`/`AGENTLINK_HUB_ALLOW_OPEN_REGISTRATION=1` 仅测试/显式开发开放。
- **verifying 取消/总超时**：`publicRun.submitting` 标记；`cancelTask` 允许 starting/running/verifying，但 `submitStartedAt` 之后 `NOT_CANCELLABLE`。`_throwIfAborted` 在 `_setRunStatus(verifying)` 后、finalizeWork 后、pushWorkBranch 后检查。timeoutTimer 从 prompt 返回后不再清除，持续覆盖 verifying 到提交前；提交前设置 submitStartedAt 并清除 Studio timer（Hub 验收超时由 Hub 管）。UI 允许 `verifying && !submitting` 显示取消。
- **审计**：`hub/audit-log.mjs` 写 `dataDir/audit.log` JSONL（finish 事件，记录 ip/method/path/status/userId/code/durationMs，跳过 health）；不含请求体/token/密码。security 测试验证 metadata 与不泄露。
- **备份/恢复**：`scripts/hub-backup.mjs backup|restore` 覆盖 state/.bak/repos/push-repos/audit + backup-manifest hash；`scripts/verify-hub-backup.mjs` → **HUB BACKUP VERIFICATION PASSED**（含真实 bare repo，40 files/56,893 bytes，恢复后 boot health、state 一致）报告 `hub-backup-verification.json`。
- **测试**：security 11/11；studio-service 13/13（新增 verifying cancel、verifying timeout、invite join）；全量 9/9 test files passed；harness/collab/account 三个 Edge UI 回归 exit 0。
- **0.2.9 产物**：`AgentLink-Studio-0.2.9-win-x64-tauri-setup.exe`（42,130,535 bytes，SHA-256 `03562c81…`）；真实 0.2.8→0.2.9 updater、已安装 CDP、更新 UI 重新通过。仍有：验收 OS 隔离、B 公网两机、角色权限/diff、真实 Harness E2E 等，见 [launch-readiness.md](launch-readiness.md) §8。

## 19. 限流细节加固（0.2.10，最新一轮）

- `hub/rate-limit.mjs` 抽出 `consumeRateLimit` / `pruneExpiredBuckets` / `createLoginFailureGuard`。
- **账号失败锁定**：按归一化账号名计数；默认 5 次 / 15 分钟窗口 / 锁 5 分钟。锁定时正确密码也 429 `ACCOUNT_TEMPORARILY_LOCKED` + Retry-After；窗口后恢复，成功登录重置计数。选项 `loginFailureLimit/loginLockSeconds/loginWindowSeconds` 与 env 可配。
- **桶清理**：Map 超过 256 项时清过期的 resetAt，防内存增长；新增纯函数单测（300 stale + 1 expired）。
- **每用户配额**：已认证 API 额外 `user:{id}` 桶，默认 300/min，超限 429 `RATE_LIMITED` + details。未认证仍按 IP。
- **测试**：`tests/security.test.mjs` 14/14；全量 9/9 test files passed；0.2.10 真实 updater 0.2.9→0.2.10、已安装 CDP、设置页更新 UI 通过。
- **0.2.10 产物**：`AgentLink-Studio-0.2.10-win-x64-tauri-setup.exe`（42,134,686 bytes，SHA-256 `0d0b0631…`）。仍未做：分布式限流（进程内 Map）、管理员解锁页/账号锁定审计字段；其他余项见 [launch-readiness.md](launch-readiness.md) §9。

## 20. 五角色权限矩阵 + 成员管理 + 全局 bug 排查（0.2.11，最新一轮）

- **角色矩阵**：`PROJECT_ROLES` = owner/admin/reviewer/member/viewer；`projectRolePermissions` 管 `managePackages/manageMembers/integrate/claim/transferOwnership`；Hub 服务端逐 API 强制，不只是 UI 隐藏。`permissions` 随 project view 下发。owner 转让后变 admin，admin 不能碰 owner/admin、不能邀请/授予 admin。
- **成员管理**：改角色（非贡献角色需无活跃租约并清包 owner）、移除成员/pending 邀请、转让负责人、退出；Hub API + HubClient + StudioService + `call()` + UI 全链打通。UI 成员弹窗新增角色 select、移除/转让/退出；不同角色按 permissions 隐藏邀请/新包/编辑/认领/集成按钮。
- **测试**：`tests/roles.test.mjs` 新增 1 个长用例覆盖权限矩阵/越权/受限/过期租约/pending/移除/退出/转让；全量 **10/10 test files passed**；security 14/14；6 个 Edge UI 全过（新增 `studio-roles-ui.json`，改角色→移除 pending→移除成员→转让→退出）。
- **全局排查 7 个真实缺陷**：admin 可读/续签 admin 邀请码旁路（高，已修+测试）；leave 未接 Studio/UI；pending 不能 UI 移除；过期租约误挡；`owner:null` manifest 校验；StudioService 分发漏项；UI 转让按钮误判 `userId`。详见 [launch-readiness.md](launch-readiness.md) §10。
- **静态/依赖**：67 个 JS `node --check` 全过；`npm audit --omit=dev` 0 vulnerabilities。
- **0.2.11 产物**：`AgentLink-Studio-0.2.11-win-x64-tauri-setup.exe`（42,404,398 bytes，SHA-256 `423042b032869cde3b9e34d957b8c6bd0faac5694ec747020f13576d2d215795`）；真实 updater、已安装 CDP、更新设置 UI、预检、单实例通过。首次 updater 因残留实例冲突超时，清理后重跑通过。

## 21. OVERLINK V5 浅色主题 + 动效（0.2.13，历史中间构建；已被 0.2.14 完整迁移取代）

- **静态主题**：新增 `studio/renderer/theme-v5.css` 并在 `index.html` 于 `styles.css` 后加载；`web-server.mjs` 白名单加入 `/theme-v5.css`。骨白 `#EDF0EA` + 46px 淡网格，46% 白玻璃侧栏（现有 Logo 在深色底板上原样保留），white glass 卡片 20–24px 圆角，signal yellow `#F5E600` 主操作，cyan/deep-teal/orange 状态，Bahnschrift display 标题。运行抽屉/弹窗/Toast 也为浅色半透明（去掉原深色块）。
- **动效**：`styles.css` 底部 V5 motion layer：四条 tokens（120/240/420/640ms，两条 easing）、页面错峰 `motionReveal`、`motionViewSwitch`、hover yellow 括角、`motionGrowX`、`data-motion-count` 数字滚动、`motionCardLand`/`motionChipFlicker` 状态闪动、新日志 `motionLogIn`、`motionToastIn`、14 柱 `motionSignalMeter`、`project-hero` 刻度环/节点；旧 `.skeleton` 改为 `motionSkeletonPulse`（无扫光）。
- **无障碍**：`prefers-reduced-motion: reduce` 下 0.01ms、`markViewMotion`/`animateMotionCounters` 跳过 JS 动画；`markViewMotion` 增加 `motionViewActive`，连续 `loadProject` re-render 保留入场窗口而不是清掉 class。
- **验证**：`scripts/studio-motion-ui.mjs` → MOTION UI CHECK PASSED（`studio-motion-ui.json`，截图 [19-motion-overview.png](screenshots/20-v5-overview.png)、[19-motion-project.png](screenshots/20-v5-workspace.png)）。颜色断言 `body rgb(237,240,234)`、`--brand #f5e600`、主按钮 `rgb(245,230,0)`、卡片 `rgba(255,255,255,0.58)`、侧栏 `rgba(255,255,255,0.46)`；Logo 仍 40px 两矩形 SVG。
- **回归**：10/10 test files；7 个 Edge UI 脚本（harness/collab/account/reliability/lifecycle/roles/motion）全过；0.2.12→0.2.13 updater、已安装 CDP、更新 UI、预检、单实例通过；`verify-update-ui` 第一次卡在 click 重新尝试（element detached），单独重跑通过（测试环境/偶发，不影响应用）。
- **0.2.13 产物**：`AgentLink-Studio-0.2.13-win-x64-tauri-setup.exe`（42,425,696 bytes，SHA-256 `5f2bbddc3631890204a35dd45f8cf54f1913b71c90bcb2430b922c6a520da07f`）。详见 [motion-v5.md](motion-v5.md)。

## 22. OVERLINK V5 正式界面完整迁移 + 两页精简 + 白底应用图标（0.2.14，最终交付）

- **不是换肤**：`studio/renderer/index.html` / `styles.css` 直接以 `design/overlink-concept/v5` 为基线；旧 `theme-v5.css` 已删除。侧栏、顶栏、Hero、指标轨、项目档案卡、V5 四列任务看板、运行抽屉、模态框、Toast、快捷指令全部使用 V5 结构/组件。真实 `bootstrap` / `getProject` / `state.runs` 数据驱动。
- **按用户要求精简**：移除 V5 演示页「动效实验」「视觉规范」；侧栏只剩「协同总览 / 项目工作台」两个导航，对应 view、快捷指令项与 JS 全删除。V5 视觉主题和动效保留在主界面（revealUp、lineRise、hover 括角、viewSwitch、Canvas、日志 logIn、reduced-motion）。
- **图标**：侧栏 brand-mark 改成软件自带的 `studio/assets/icon.png`（白圆角底、蓝绿双环，与快捷方式/任务栏一致，256×256，页面 40×40），直接放浅色侧栏，无底板；V5 `AGENTLINK` 字标保留。旧蓝紫渐变双链环 SVG 标移除。
- **Canvas / 动效**：移植 V5 `drawAether` / `drawAetherFx` / `drawField`，全屏 `#aether-canvas`、`#aether-fx`、hero `#link-canvas` 均由真实 JS 驱动；`body[data-motion=reduce]` 与 `prefers-reduced-motion` 降级。已移除旧 0.2.13 的 `motionView*`、`motionSignalMeter` 等中间层。
- **兼容修复**：CDP / updater / 单实例验证器依赖窗口标题精确 `AgentLink Studio`；新页面的 `<title>` 与 `document.title` 已固定为该值，不能随视图改标题。静态白名单新增 `/product.css`。
- **验证报告**：`scripts/studio-motion-ui.mjs` → 两页 V5 断言通过（`docs/studio-motion-ui.json`）；真实 Edge UI 7/7 通过；全量 10/10 test files 通过；最终 0.2.13→0.2.14 真实 updater 通过；设置页更新 UI、已安装 CDP、启动预检、单实例通过。截图：[20-v5-overview.png](screenshots/20-v5-overview.png)、[20-v5-workspace.png](screenshots/20-v5-workspace.png)、[20-v5-run-drawer.png](screenshots/20-v5-run-drawer.png)。
- **最终产物**：`AgentLink-Studio-0.2.14-win-x64-tauri-setup.exe`，42,686,874 bytes，SHA-256 `27fc9fec545a4e6b38220adba124c3f2b04c4d4f84f62d70105fd7c670d99c33`；manifest `0.2.14`。详见 [motion-v5.md](motion-v5.md)。
