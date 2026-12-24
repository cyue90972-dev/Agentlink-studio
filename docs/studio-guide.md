# AgentLink Studio 使用指南

**版本**：0.2.14 · 2026-12-22  
**定位**：一个 Windows 桌面工作台。它把「上传本地项目 → 在文件树上画修改区域 → 把工作包派给本机 Harness（DSH / Codex / Gemini / Qwen / Kimi）→ Hub 验收与集成 → 结果回到上传者的原始目录」这条流程做成可点击的界面。

> 当前是单机可验证的 MVP。Hub 可以联网给其他机器访问，但还没有 HTTPS、账号恢复、多人压测等生产能力；详见「边界与安全」。

---

## 1. 启动

**给普通 Windows 用户（推荐）**：运行 `dist/AgentLink-Studio-0.2.14-win-x64-tauri-setup.exe`，按当前用户安装到 `%LOCALAPPDATA%\AgentLink Studio`（无管理员），会创建桌面/开始菜单快捷方式和卸载项。程序窗口是 Tauri + WebView2，内置 Node.js 24 sidecar 运行 Studio，关闭窗口会一并停止 sidecar。设置 →「应用更新」可检查并安装已签名更新。0.2.5 起单实例运行（重复启动只唤起已有窗口）、Studio/Hub 协议版本握手；0.2.6 起 token 会过期并自动刷新、全局 API 限流；0.2.7 起可在设置→Hub 账号安全里设置密码/登录/用恢复码重置密码；0.2.8 起可用 Caddy HTTPS 反代部署；0.2.9 起新账号注册改为邀请制并支持 verifying 阶段提交前取消；0.2.14 起正式界面完整迁移 V5 的页面结构与动效，只保留「协同总览 / 项目工作台」两页；侧栏使用软件自带的白色圆角应用图标，无深色底板。

**旧便携 ZIP（备用）**：解压 `dist/AgentLink-Studio-0.2.2-win-x64.zip`，双击 `Install AgentLink Studio.cmd` 安装到 `%LOCALAPPDATA%\Programs\AgentLink Studio`，或直接双击 `app\Start AgentLink Studio.vbs` 便携运行。详见 [distribution.md](distribution.md)。

**开发方式**：

环境：Windows 10/11、Node.js 20+（本机 24.22.0）、Git、Microsoft Edge（Windows 11 自带，用来承载应用窗口）。

```powershell
# 在仓库根目录
npm install          # 只有 UI 自动化测试需要 playwright-core；运行 app 本身只用 Node 内置模块
node scripts/start-studio.mjs
```

或者直接双击根目录的 **`start-studio.cmd`**，效果相同。也可以用 `npm run studio`。

启动脚本会：

1. 在 `127.0.0.1:8790` 启动 Studio 本地服务（端口占用时自动尝试后续端口）。
2. 如果 Hub 不可达且地址是本机，把 Hub 内嵌启动在同一进程的 `127.0.0.1:8787`（数据在数据目录 `hub-data/` 下）。
3. 用 Edge 的 **app window 模式**打开 Studio：没有地址栏或标签页，显示成一个独立桌面窗口。
4. 关闭窗口后，脚本会尝试关闭这一次启动的本地服务；再次双击即可重新打开。

> **为什么不是 Electron？** 我们在当前 Windows 11 环境里试过 Electron 42/45：命令行 `--version` 可运行，但任何独立 Electron 进程在创建窗口前就被环境拦下（Windows 事件日志为 `0xc0000005`，Mojo 平台通道 `拒绝访问 (0x5)`），所以改用「本地 Node 服务 + 系统 Edge 应用窗口」。界面和本地 API 与框架无关，后续要发行安装包时，可以换成 Tauri（Rust + WebView2）等壳，复用同一套 UI 与后端；Tauri 安装包还需要另外打包 Rust 工具链，当前这一版没做。
>
> `start-studio.cmd` 会给 Edge 加 `--no-sandbox` 以适配当前测试环境的限制。普通的个人桌面环境不强制需要它；如果发布给其他人，推荐在 Tauri/WebView2 或标准 Edge 配置中重新评估启动参数。

**数据放在哪里？** 默认 `%APPDATA%\AgentLink Studio`（可用环境变量 `AGENTLINK_STUDIO_DATA_DIR` 或 `--data <目录>` 覆盖）。里面包括：

- `studio.json`：本机身份名、Hub 地址、登录 token、已上传项目的本地源记录；
- `runs/`：每次运行的持久化状态与日志（最多 500 条）。运行中/失败时里面会暂存该次要约的 lease token，供服务重启后释放认领或重试使用；
- `hub-data/`：本机内嵌 Hub 的项目仓库与状态；
- `workspaces/`：本机 Agent 的独立工作副本（每个工作包一个；集成成功或释放认领后自动清理）；
- `edge-profile/`：应用窗口的专用浏览器 profile。

**不要把 `studio.json` 或 `runs/` 发给别人，里面的 token 相当于登录/租约凭证。**

---

## 2. 一条完整的界面流程

演示仓库：运行 `npm run studio:demo-repo` 会重新生成 `examples/studio-demo-project`（干净的 Git 仓库，角色校验验收脚本初始失败）。打开 Studio 后：

### 2.1 上传项目

1. 首页点 **「新建协同项目」**。
2. 填项目名、描述，点 **「选择文件夹」** 选择本地项目目录（调用 Windows 原生文件夹选择框；自动化测试可用环境变量 `AGENTLINK_STUDIO_PICK_FOLDER` 覆盖）。
3. Studio 会检查 Git 状态：
   - 不是 Git 仓库：可点「初始化 Git 并创建首次提交」，会执行 `git init -b main`、`git add -A`、初始 commit；
   - 有未提交改动：可点「提交全部本地改动后继续」；
   - 已经干净且有 HEAD：显示「可以上传」。
4. 点 **「上传到 Hub 并继续」**：Hub 创建项目、裸仓库（truth repo）与收件箱（push inbox），Studio 把当前分支和 `agentlink/integration` 推到 Hub，随后项目就绪并进入项目看板。

上传到 Hub 的是**已经提交的 Git 历史**，未提交的本地内容不会被带上。上传后，原始本地目录会被记录为 `localOrigin`，用于最后回传。

### 2.2 在文件树上划修改区域（工作包）

1. 在项目页点 **「划分新区域」**。弹窗左边是 Git 仓库里的完整文件树，顶部可按名字筛选。
2. 点击目录（如 `src/auth`）表示**整棵子树可写**，点击文件表示**仅该文件可写**。已选范围显示在右侧；被上级目录覆盖的子项会显示为已选且不能单独重复选。不写 glob，也不手写通配符。
3. 填标题、任务描述、负责人（成员/「任何成员」）、验收命令（每行一条 shell 命令）、补充约束。
4. 保存时 Hub 再次校验：**工作包的 write scope 两两不能重叠**，也不能写 `.git/`、`agentlink.json` 等受保护路径。重叠会返回 `INVALID_MANIFEST` 并在弹窗里报错。
5. 只有 `idle` 状态的工作包可以编辑/删除；点卡片右上角的小铅笔可重新打开范围弹窗。

### 2.3 认领并派给本机 DSH Agent

> 0.2.1 起，本机可以选 **DSH Agent Bridge / Codex CLI / Gemini CLI / Qwen Code / Kimi Code** 中任一已安装的 harness 来执行（设置 → 本机执行 Harness）；0.2.4 起也可在单个工作包上指定 Harness 覆盖本机默认。推荐两台电脑用同一个，但不强制一致。各 harness 的安装、登录、检测变量与当前验证状态见 [harness-adapters.md](harness-adapters.md)。下面步骤以默认的 DSH 为例。

- 在 `待认领` 卡片点 **「认领并派发本机 Agent」**。若负责人指定了别人，只有该成员可以看到认领按钮。
- Studio 向 Hub 申请 lease（带到期时间与 generation），然后从 Hub 的 Git 真相仓 clone 出一个**独立工作副本** `workspaces/<project>/<package>-g<gen>-<时间>`，创建 `agentlink/<package>-g<gen>` 分支。
- 本机服务通过 **DSH Agent Bridge（ACP，NDJSON JSON-RPC over stdio）** 新建一个 DSH 会话，cwd 就是这个工作副本：
  - 读取会话候选配置中的模型与 reasoning effort；
  - 尝试把权限设为 `workspace-write`（本机实测生效，界面与提交元数据中会显示完成后的权限）；
  - 发中文任务提示：只允许改工作包的 write 路径、不改 `.git`/范围外文件、不调用 agentlink CLI、不自行 commit/push/merge，尽力运行验收命令，最后给出总结。
  - DSH 的 `tool_call`、`agent_message_chunk` 等更新会实时显示在右侧抽屉里；`thought` 不显示进 UI（隐私与体积）。
- 执行期间每 60 秒用 lease token 续租（默认 1800 秒）。结束后：
  1. Studio `git add -A`，把工作副本中的实际变更做成一个 commit；
  2. 本地先做一次越界文件检查；
  3. 把工作分支推送到 Hub 的 `/push/<project>.git` 收件箱；
  4. 调 Hub 的 submit。

### 2.4 Hub 的硬门禁与集成

Hub 对 submit 做的事（界面卡片上能看到结果）：

- 核对提交是 lease base 的后代；
- 用 Git 的 diff 文件列表逐项对照该工作包的 write scope，**任何越界文件都会整单拒绝（`OUT_OF_SCOPE`）**，租约保留，Agent 可修正后重试；
- 在 Hub 上的一个临时 detached worktree 里按顺序执行验收命令，任一非零退出或超时就 `CHECKS_FAILED`；
- 通过后进入 `submitted`，记录提交哈希、改动文件列表、检查结果，以及运行时元数据（Agent 名称、模型 provider/model/label、reasoning effort、权限、DSH session id）。

负责人（项目创建者）在 `已提交 · 待集成` 卡片点 **「集成并回传本地」**：

- Hub 以 `--no-ff` 把该提交合入 `agentlink/integration`（失败则 abort，工作包保持 submitted）；
- 如果本机是上传者并且原始目录的记录还在：Studio 先检查原始目录：存在、干净、当前所在分支与上传时一致，才执行 `git fetch` + `git merge --ff-only`；**永不 `reset --hard`**；
- 本地有未提交改动、切了分支，或者集成分支已与本地分叉：不会覆盖，返回 `LOCAL_DIVERGED`/`LOCAL_DIRTY` 一类的可读提示，剩余手动处理；
- 成功后原目录的 `main`（或上传时的分支）就包含集成结果，UI 的本地卡片显示「本地已与 Hub 集成结果一致」，「同步回本地」按钮可再次手动触发。

### 2.5 中断、失败与重试（可靠性行为）

- 每次运行的状态与日志会在本地 `runs/<projectId>_<packageId>.json` 里持续保存（日志写盘有 120ms 合并，最多 500 条）。Hub 提交成功后 lease token 会立即从这个文件清空；失败或中断时会保留，用于释放认领。
- **本地 Studio 服务重启**（或崩溃）后，之前处于 `starting / running / verifying` 的 run 会被读取并标记为 `failed` + `error.code: RUN_INTERRUPTED`，原来的日志与工作副本仍保留，界面显示失败卡片。你不需要等租约到期：可以查看日志、点 **「释放并重试」**（自动释放旧租约 → 清理旧工作副本 → 重新认领为 generation+1 并派发），或只点「释放认领」。
- **越界失败**：Agent 改了 write scope 之外的文件时，Studio 本地检查会拒绝提交，Hub 租约保留、工作副本保留供查看。失败卡片同样提供「释放并重试」。
- **清理时机**：工作包成功集成后，Studio 自动删除对应工作副本；释放认领时也会清理旧工作副本。日志保留在 `runs/` 供审计。清理只接受 `workspaces/` 根目录之内的路径。
- **日志复制**：日志抽屉底部有「复制日志」；工作副本被清理后，「打开工作副本」按钮会隐藏并显示说明。
- **取消（0.2.2 安全/生命周期轮）**：运行抽屉/运行中的卡片有「取消任务」。Studio 会终止本机 Agent、自动释放 Hub 认领并清理工作副本，run 状态为 `cancelled`（`RUN_CANCELLED`）；卡片回到待认领，仍可从 idle 卡片打开「上次运行日志」。只有 `starting/running` 可取消，`verifying`（提交中）不能取消。
- **超时**：设置 →「单次 Agent 运行超时（分钟）」默认 30 分钟，可设 0（不限制）；超时后自动停止 Agent、释放认领、清理副本，状态为 `timed_out`（`RUN_TIMEOUT`）。超时把秒数保存在 run 上，只影响新 run；计时从 prompt 开始到正常返回，提交阶段不计时。
- **限制**：取消/超时后不能续接原 ACP 会话，只能重新派发；0.2.4 起有本机 `maxConcurrentRuns` 并发上限（默认 1；0 = 不限制），但它是**超限拒绝**不是排队队列；同一 dataDir 不要被两个 Studio 实例同时使用。更完整的安全措施见 [security-lifecycle.md](security-lifecycle.md)。

### 2.6 邀请其他成员加入

- 项目页右上角 **「邀请成员」** → 输入名字 → 生成一次性邀请码 `ainv_...`。旁边有「复制邀请信息」按钮，会复制 Hub 地址 + 邀请码 + 打开方式说明。
- 队友在他自己的电脑打开同一个 Studio（或用同一个 Web UI）→ 首页 **「加入项目」** → 填 Hub 地址和邀请码。
- 对方加入后拥有成员角色，可在自己的电脑上认领非指定或分配给他的 idle 工作包，用他自己的本机 Harness（DSH/Codex/Gemini/Qwen/Kimi 任一已配置项）执行。上传者/负责人可以集成，普通成员不能集成。
- 注意：当前 `inviteMember` 的新邀请码为未接受状态时成员记录已存在，owner 选择框中也可能显示「未加入」。一个项目只有一个 owner（创建者），还没有角色管理界面。

---

## 3. Hub 联网：从内网到全网

**最终目标是全网可达，不局限于局域网。** 架构是「公网 Hub + 各成员本机 Studio」：每个成员的 Studio 只主动向外连接 Hub 的 HTTPS API 和 Git smart HTTP，各自的本机 Agent 仍然在本地执行。不需要 P2P、内网穿透，也不要求两台机器在同一网络；家用宽带 NAT 后的电脑只要能出站访问 HTTPS 即可。

**当前状态**：本机回环测试通过；默认内嵌 Hub 只监听 `127.0.0.1`。还没有公网部署脚本、HTTPS 域名实测和两机真实联调（按用户要求暂缓）。**不要把 8787 直接暴露到公网**。

### 3.1 内网临时测试（可选）

```powershell
# 在内网的一台机器上单独启动 Hub（数据目录选一个持久位置）
node hub/server.mjs --host 0.0.0.0 --port 8787 --data D:\agentlink-hub-data
```

启动后终端会打印局域网地址。其他机器：打开 Studio → 左下角齿轮 **设置** → 把 Hub 地址改成 `http://<那台机器的IP>:8787` → 在「加入项目」填 Hub 地址与 owner 给的邀请码。每个成员用自己的本机 DSH Agent，各自数据目录互不共享。这只适合受信任的内网，不是最终的全网形态。

### 3.2 全网部署目标（尚未实现，按此方向补）

1. **公网 Hub 主机**（云服务器/有公网 IP 的机器）：`node hub/server.mjs --host 127.0.0.1 --port 8787 --data <持久数据目录>`。
2. **HTTPS 反向代理与域名**：例如用 Caddy 做自动 HTTPS，把 `hub.example.com` 反代到 `127.0.0.1:8787`；只开放 443，不对公网开放 8787。Studio 的 Hub 地址填 `https://hub.example.com`；Hub 返回的 Git 路径是相对路径，Studio 用该地址拼接，因此 Git smart HTTP 也走同一个 HTTPS 域名。
3. **客户端**：所有成员在 Studio 设置里填这个 `https://` 地址，加入项目后开始工作；客户端无需公网 IP、端口映射或同一局域网。两种实时链路不受影响：浏览器 ↔ 本地服务走同源 HTTP/SSE；本地服务 ↔ 远端 Hub 走 Node fetch/HTTPS 与 Git smart HTTP。
4. **上线前必须补的安全工作**：更完整的限流/防暴力破解、账号与 token 吊销/恢复、Hub 备份、验收命令隔离（当前以 Hub 用户权限跑 shell，见边界）、审计导出；TLS 由反代负责。当前 Hub 仍是单进程 JSON 状态 + 裸 Git 仓，不适合直接承载不受信任的公网流量。本机侧已做的注册限流、验收环境白名单、token 传递与状态备份见 [security-lifecycle.md](security-lifecycle.md)。

临时也可以在可信的私网叠加工具里验证；但那只是过渡，最终的全网方案仍是「公网 HTTPS Hub」。

---

## 4. 架构与代码地图

```text
┌───────────────────────────── Windows 桌面窗口（Edge app mode）─────────────────────────────┐
│  studio/renderer/  (纯 HTML/CSS/ESM，中文界面)                                              │
│     ├─ window.studio.call(method,payload) 等桥接字段（web-bridge.js，经 HTTP/SSE）          │
└──────────────────────────────────┬──────────────────────────────────────────────────────────┘
                                   │ http://127.0.0.1:8790   /api/studio/* + SSE
┌──────────────────────────────────▼──────────────────────────────────────────────────────────┐
│ studio/web-server.mjs + studio/lib/studio-service.mjs（本机 Node 服务）                      │
│   ├─ StudioStore：本机身份、token、上传源记录                                                │
│   ├─ local-git：上传推送、工作副本、验收前提交、push、本地 ff-sync                           │
│   └─ harnesses：DSH/Gemini/Qwen/Kimi 走 AcpAgentClient；Codex 走 CodexExecAgent         │
└──────────────┬───────────────────────────────────────────────────────────────┬──────────────┘
               │ REST API + Basic/Bearer + Git smart HTTP                     │ ACP stdio
┌──────────────▼──────────────────────────────────────────────┐     ┌────────▼───────────────┐
│ hub/server.mjs（HTTP API + Git HTTP + 内嵌本地服务时自动启动）│     │ 用户本机的 DSH Desktop  │
│   hub/hub.mjs 状态机（用户/成员/项目/工作包/租约/提交/集成） │     │ + 当前登录模型 / Agent │
│   hub/git-service.mjs：truth bare repo + push inbox + worktree │     └────────────────────────┘
│   Hub 数据目录：state.json、repos/、push-repos/、tmp/         │
└─────────────────────────────────────────────────────────────┘
```

| 路径 | 作用 |
|---|---|
| `studio/web-server.mjs` | Studio 本地服务：静态 UI、`/api/studio/*`、SSE、原生文件夹选择、内嵌 Hub。 |
| `studio/lib/studio-service.mjs` | 面向 UI 的操作层：bootstrap、上传/加入、范围编辑、派发、run 日志、集成/回传。 |
| `studio/lib/local-git.mjs` | 本地 Git：预览/初始化/提交、clone 工作副本、提交变更、push 收件箱、ff 回传。 |
| `studio/lib/hub-client.mjs` | Hub HTTP 客户端（无第三方依赖，Node fetch）。 |
| `studio/lib/studio-store.mjs` | `studio.json` 本地持久化。 |
| `studio/agent/acp-client.mjs` | 通用 ACP 客户端（DSH Agent Bridge，以及 Gemini/Qwen/Kimi 的 ACP）。 |
| `studio/agent/harnesses.mjs` | 5 种 harness 注册、检测、启动与登录提示（见 [harness-adapters.md](harness-adapters.md)）。 |
| `studio/agent/codex-exec-agent.mjs` | Codex `codex exec --json` → Studio 日志事件适配器。 |
| `studio/renderer/` | 纯 HTML/CSS/ESM 界面，无 CDN、无框架。 |
| `hub/` | Hub HTTP 服务、状态机、Git 后端（truth + push inbox）。 |
| `scripts/start-studio.mjs` | 启动 Studio 本地服务 + Edge 应用窗口。 |
| `scripts/make-studio-demo-repo.mjs` | 重建演示项目 `examples/studio-demo-project`。 |
| `scripts/studio-ui-e2e.mjs` | Playwright + Edge 的真实 UI 全流程测试，并生成 `docs/screenshots/`。 |
| `scripts/live-agent-e2e.mjs` | 不经界面、直接走 StudioService + 真实 DSH Agent 的后端端到端检查。 |
| `scripts/studio-harness-ui.mjs` | Playwright 验证 5 个 harness 设置选项与本机选择保存。 |
| `scripts/studio-reliability-ui.mjs` | Playwright + 脚本化假 Agent：越界失败 → 释放并重试 → 第 2 代成功 → 清理工作副本。 |

### Hub 的关键数据模型（UI 里可见/可验证的约束）

- 项目：`id`、名称、base branch、revision、members（owner/member）、工作包集合、事件流（最多保留最近 300 条）。
- 工作包：`id`、title、description、owner、write/read scopes、acceptance、guidance、state `idle|claimed|submitted|integrated`。
- 租约：generation、成员、到期时间、分支名、base commit；**token 只在 claim 的一次响应里返回**，Hub 只保存 token 哈希；视图、事件、日志里都不包含 token。
- 提交：commit、base、branch、generation、改动文件、验收 check、运行时元数据、提交时间、集成 commit。
- Git：**truth repo**（UI 的 `gitPath`）在激活后对 HTTP push 只读；**push repo**（`pushPath`）用 alternates 共享 truth 的对象库，客户端把工作分支推到 `/push/<project>.git`；Hub 校验后把对象导入 truth repo 的 `refs/agentlink/incoming/...`，再由集成逻辑把提交合入 integration。
- 服务端时钟是 lease 到期的权威；过期租约在被访问/认领时回收为 idle，并记录事件。

### 可见的流程/校验 API

| 操作 | StudioService / HubClient 方法 |
|---|---|
| 初始化 | `bootstrap`、`setHubUrl`、`updateProfile` |
| 上传 | `previewFolder`、`initLocalRepo`、`commitLocalChanges`、`createProject`、`activateProject` |
| 查看/成员 | `getProject`、`getTree`、`inviteMember`、`acceptInvite` |
| 范围 | `createPackage`、`updatePackage`、`deletePackage` |
| 执行 | `startTask`、`getRun`、`renewLease`、`releaseTask` |
| 提交/集成 | （内部 submit）`submitPackage`、`integratePackage`、`syncOrigin` |

Hub REST API 走 `Authorization: Bearer <token>`；Git HTTP 走 Basic（用户名任意，密码为 token）或 Bearer。详见 `hub/server.mjs` 的路由表与 `tests/hub.test.mjs`。

---

## 5. 边界与安全（请勿误解为已解决）

- **不是 OS 级沙箱**：DSH 的 `workspace-write` 是 DSH 会话权限设置；Gemini/Qwen/Kimi 目前用各自 ACP 默认模式并自动允许 ACP 权限请求；Codex 用 `--sandbox workspace-write`。真正的范围强制点在 Studio 本地 diff 检查 + Hub 的 submit 校验。Agent 理论上仍可能停止前改动范围外文件，这些改动会被拒绝提交，但不会由我们自动还原。
- **验收命令是 Hub 主机上的 shell**：`acceptance` 会以 Hub 进程的当前用户执行，没有容器/JOB 级隔离。只让可信的负责人编辑验收命令；不要在可联网的公开 Hub 上运行不受信任的清单。验收命令有超时限制。
- **Hub 持久化是单文件 JSON + 裸 Git 仓**：适合单机/小团队试点，没有数据库迁移、备份、并发多副本、崩溃恢复协议。多个 Hub 进程不能共用同一 dataDir。
- **网络/凭证**：目前只有明文 HTTP；token 存在本机 `studio.json` 与进行中的 `runs/*.json`；没有密码登录/邮箱验证/SSO、token 吊销 UI、限流、审计导出。最终虽然以全网 HTTPS Hub 为目标，但公网部署与 TLS 尚未实测，上线前必须按第 3.2 节补安全措施。
- **回传本地是「安全失败」**：只做同分支、干净工作区的 fast-forward；分叉/脏工作区会拒绝覆盖。没有自动 rebase、冲突解决 UI。
- **模型/ Harness 一致性未强制**：提交记录会带上实际的 Harness、模型、effort、permission、session 元数据并在 UI 卡片上显示；Hub 不要求所有成员用同一个模型或 Harness。可选的 harness 为 DSH / Codex / Gemini / Qwen / Kimi，详见 [harness-adapters.md](harness-adapters.md)。0.2.1 里只有 DSH 完成真实模型实测，其他四个的登录状态与验证程度见该文档。
- **单机 Harness 依赖**：选 DSH 时需要本机 DSH Desktop 及其 Agent Bridge（默认 `%USERPROFILE%\.agents-anywhere\dsh-agent-bridge`）；选 CLI harness 时需要该 CLI 已安装并登录。界面只显示“已检测到 CLI”，登录/额度在首次派发时验证；未登录会失败并保留可释放租约。
- **运行恢复的边界**：服务重启后只能把中断的 run 标为失败并允许释放/重试，不能续接原 ACP 会话；`runs/` 与 `workspaces/` 的自动清理覆盖新流程，旧版本遗留的无主目录需要手工处理；同一 dataDir 不支持两个 Studio 实例同时写。正在执行的 Agent 没有取消按钮。
- **每个工作包只走一轮**：集成后要改更多内容需新建工作包。0.2.4 起支持 `dependsOn` 前置依赖（依赖全部集成后才能认领），但还没有依赖图 UI、预算/成本控制、diff 行级审查 UI、实时多人同时编辑同一个 workspace。UI 比较适合 1420×900 或更宽的窗口；很窄时会横向滚动。
- **桌面壳**：0.2.4 已有 Tauri 2 + WebView2 + Node sidecar 的 NSIS 安装器、启动预检、Tauri 官方 updater（Minisign；本地测试源）和自动更新；仍没有 Authenticode 代码签名、公网更新通道与 MSI。Edge app mode 仍可用于开发。

---

## 6. 故障排查

| 现象 | 处理 |
|---|---|
| 首页显示「Hub 未连接」 | 本机版点「启动本机 Hub」/「重试」；远程地址检查设置里的 Hub URL、对方 `hub/server.mjs --host 0.0.0.0` 与防火墙是否放行 8787。 |
| 本机 Agent 未就绪 | 打开设置看当前 Harness。DSH：打开 DSH Desktop 并确认登录、Agent Bridge 正在运行；可运行 `node scripts/probe-agent-bridge.mjs`。CLI harness：安装到 PATH/npm 全局或设置 `AGENTLINK_HARNESS_<ID>_CLI`，并到终端完成登录；详见 [harness-adapters.md](harness-adapters.md)。 |
| 上传报 Git 不干净/未提交 | 使用上传弹窗里的「提交全部本地改动后继续」，或先手工提交。未跟踪文件也算 dirty。 |
| 无法回传本地 | 看 UI 的提示：本地目录不存在、分支被切换、工作区脏、分支分叉都会返回安全失败；手工 `git status` / `git fetch` 处理后再点「同步回本地」。 |
| 端口占用 | `start-studio` 自动向后尝试端口；也可 `node scripts/start-studio.mjs --port 8810`。Hub 默认 8787 被占用且不是健康 Hub 时，内嵌 Hub 启动会失败，界面提示未连接，可换端口/数据。 |
| 自动化测试启动不了 | UI e2e 需要 Edge 绝对路径（脚本里是默认 x86 安装位置）与本机 DSH Bridge；需在能创建子进程/读取 DSH 会话的完整进程权限下运行。 |
| 服务重启后工作包还显示「进行中」/任务卡住 | 刷新项目（或重新打开）。新版本会把中断的 run 显示为失败并保留日志；点「释放并重试」即可，不需要等租约到期。如果是旧版本产生的租约（没有 `runs/` 记录），只能等租约到期。 |
| 工作副本占空间 | 集成成功或释放认领后会自动清理；失败的工作副本会保留供查看，此时在卡片上释放认领或重试即可清理。手动清理请关闭 Studio 后仅删除 `workspaces/` 下对应目录。 |

---

## 7. 证据和复现

- UI 全流程报告：`docs/studio-ui-e2e.json`
- 可靠性 UI 报告：`docs/studio-reliability-ui.json`（越界失败、重试、工作副本清理）
- Harness 设置 UI 报告：`docs/studio-harness-ui.json`（5 个选项、保存切换到 Codex）；截图 [11-harness-settings.png](screenshots/11-harness-settings.png)
- 多 Harness 说明：[harness-adapters.md](harness-adapters.md)
- 安全与生命周期手册：[security-lifecycle.md](security-lifecycle.md)
- 验证记录与边界：[docs/studio-verification.md](studio-verification.md)
- 截图：[docs/screenshots/](screenshots/)
- 旧版单机 CLI/DSH 插件说明仍在仓库根 [README](../README.md) 的「单机 CLI 与 DSH 插件」与 [docs/live-verification.md](live-verification.md)。

```powershell
node scripts/run-tests.mjs          # 9 个测试文件：scope / flow / lease / dsh-adapter / dsh-package / hub / studio-service / harnesses / security
node scripts/studio-ui-e2e.mjs      # 真实 UI + 真实 DSH 模型（需要 DSH Desktop 正在运行）
node scripts/live-agent-e2e.mjs     # 仅后端链路（真实 DSH 模型）
node scripts/studio-reliability-ui.mjs  # 假 Agent 的失败重试/清理 UI 测试
node scripts/studio-harness-ui.mjs  # 5 个 harness 设置选项与保存测试
node scripts/studio-lifecycle-ui.mjs  # 取消运行 → 自动释放认领 → 清理 → 上次日志
node scripts/make-studio-demo-repo.mjs  # 重置演示项目
```

自动化 e2e 运行在临时数据目录，不会写入 `%APPDATA%\AgentLink Studio`；结束后会清理。UI e2e 把截图和 JSON 报告写到 `docs/`，便于复查。
