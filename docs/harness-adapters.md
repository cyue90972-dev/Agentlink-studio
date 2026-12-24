# 多 Harness 适配（DSH / Codex / Gemini / Qwen / Kimi）

版本 0.2.2 · 2026-12-18（多 Harness 于 0.2.1 引入）

Studio 现在可以在**每台电脑的「设置 → 本机执行 Harness」**里选择实际执行工作包的本地工具。默认仍是 DSH；推荐两台电脑用同一个，但**不强制一致**——Hub 只记录每次提交实际使用的 harness，不拒绝混合使用。

## 1. 支持矩阵

| id | 显示名 | 协议 / 接入 | 本机程序 | 当前验证程度 |
|---|---|---|---|---|
| `dsh` | DSH Agent Bridge | ACP（DSH Agent Bridge） | DSH Desktop + Agent Bridge 插件 | **完整实测**：真实模型跑通任务、验收、集成、回传 |
| `codex` | Codex CLI | `codex exec --json` JSONL（Codex 没有原生 ACP server） | `codex.exe` / `codex` | 适配器用假 CLI 的事件流测试通过；**本机真实 Codex CLI 未登录**，未完成真实模型调用 |
| `gemini` | Gemini CLI | 原生 ACP：`gemini --acp` | `@google/gemini-cli`（实测 0.74.1） | ACP `initialize` 成功；`session/new` 返回「Gemini API key is missing or not configured」——**未登录，未完成模型调用** |
| `qwen` | Qwen Code | 原生 ACP：`qwen --acp` | `@qwen-code/qwen-code`（实测 0.30.6） | ACP `initialize` 成功；`session/new` 返回「Authentication required」——**未登录** |
| `kimi` | Kimi Code | ACP 子命令：`kimi acp` | `@moonshot-ai/kimi-code`（实测 2.10.1） | ACP `initialize` 成功；`session/new` 返回「Authentication required」——**未登录** |

> “初始化握手成功”只说明 CLI 安装正确、ACP 协议与 Studio 客户端能互通，不代表模型调用成功。模型是否可用取决于各自账号、API key、额度和 CLI 默认配置。

## 2. 两台机器各要装什么

Studio、Hub 服务、成员身份仍按之前的说明安装。多 Harness 只增加“本机至少有一个可用的 harness”的要求：

- **A/B 两台都需要** Studio 同一版本（建议一致；代码没有版本握手，见 README 边界）、Node、Git、Edge、DSH Desktop。
- 要使用某个 harness 的机器，需要在该机器单独安装并登录它：
  - DSH：DSH Desktop 登录，且 Agent Bridge 插件在线；
  - Codex：Codex CLI，运行过 `codex login`；
  - Gemini：`npm install -g @google/gemini-cli`，并在终端运行 `gemini` 完成 Google 登录或配置 `GEMINI_API_KEY`；
  - Qwen：`npm install -g @qwen-code/qwen-code`（Node 版本需满足其 `engines` 要求），运行 `qwen` 并按其中说明配置登录/API key；
  - Kimi：`npm install -g @moonshot-ai/kimi-code`（README 要求 Node 22.19+，或使用官方单文件安装脚本）；首次运行 `kimi` 后执行 `/login`。
- **不需要**给 B 机安装 Hub 或 `agentlink` DSH 技能；它们和 Harness 选择无关。
- 可以两台用不同 harness，例如 A 用 DSH、B 用 Gemini。**Hub 不会检查或要求一致**。不过推荐一致的团队使用方式，便于排查和比较。

## 3. Studio 行为

- 设置保存在本机 `studio.json` 的 `profile.harness`（默认 `dsh`）。
- 设置页列出全部 5 个 harness，显示检测到的状态和登录提示；可用 `GET /api/health` 无关的本地 `bootstrap.harnesses` 查看。
- 每次 `startTask` 会把 `harnessId / harnessName` 写进 run，并冻结在 run 上：**运行中改变设置不会改变该 run 的 harness**；下一次认领才用新设置。
- Hub 的 `submission.runtime` 增加：`agent`（如 `Gemini CLI (ACP)`）、`harnessId`、`harnessName`；原有 `model`、`reasoningEffort`、`permission`、`sessionId` 仍保留。看板卡片会显示「agent · model」。
- 画板顶部会显示当前本机 harness。侧栏显示当前 harness 的检测/就绪状态。
- `startTask` 服务层也接受可选 `harness` 参数（目前 UI 用本机设置；没有每个工作包单独下拉选择）。
- **非 DSH 的模型选择**：Studio 不改变模型。DSH 从 ACP 的 `model` 选项读取当前模型；ACP 系 CLI 若有同名字段也会读取；Codex 用 CLI 默认模型（显示为“Codex CLI 默认模型”）。想固定模型，请在各 CLI / DSH 的默认设置里改。

### 登录提示与失败行为

- 未登录的 Gemini/Qwen/Kimi 在 `session/new` 阶段返错，Studio 会结束该 run 为 `failed`，日志里附加该 harness 的登录提示，工作包仍保留 lease；可点「释放并重试」。
- Codex 会在 `newSession` 前执行 `codex login status`；检测到 `Not logged in` 时立即失败并提示 `codex login`，**不会**让任务卡在执行中。
- 设置页显示的“已检测到”只表示找到 CLI 可执行入口；登录/额度状态在首次派发时验证（sidebar 文案故意不用“已就绪”描述 CLI harness）。

## 4. 可执行文件检测与手动指定

自动检测顺序：

1. 环境变量：`AGENTLINK_HARNESS_<ID>_CLI`（也兼容 `AGENTLINK_<ID>_CLI`）。
2. npm 全局目录：`%APPDATA%\npm\node_modules\...`（标准 `npm install -g` 安装得到）。
3. `PATH`。
4. Codex 额外扫描 `%LOCALAPPDATA%\OpenAI\Codex\bin\*\codex.exe`（本机 Codex Desktop 安装位置）。

环境变量值应为 **CLI 的实际 JS 入口或 `.exe`**。例如本机 npx 缓存调试时：

```powershell
$env:AGENTLINK_HARNESS_GEMINI_CLI = '<...>\node_modules\@google\gemini-cli\bundle\gemini.js'
$env:AGENTLINK_HARNESS_QWEN_CLI   = '<...>\node_modules\@qwen-code\qwen-code\cli-entry.js'
$env:AGENTLINK_HARNESS_KIMI_CLI   = '<...>\node_modules\@moonshot-ai\kimi-code\dist\main.mjs'
$env:AGENTLINK_HARNESS_CODEX_CLI  = 'C:\Users\<you>\AppData\Local\OpenAI\Codex\bin\<hash>\codex.exe'
node scripts/start-studio.mjs
```

Windows 用户通常可以直接 `npm install -g` 后由自动检测找到；`.cmd` 包装脚本不是入口（需要用其指向的 `.js`，或设为 `PATH` 里可直接执行的相关入口）。本机测试时下载到 `.npm-cache*` 的 CLI 只是探测缓存，正式使用建议全局安装。

## 5. 各 Harness 的权限与日志

| harness | 权限方式 | Studio 展示 |
|---|---|---|
| DSH | 将 DSH session `permission` 设为 `workspace-write` | 工具调用、Agent 消息、模型/effort/permission/session |
| Gemini / Qwen / Kimi | 使用 CLI 的 ACP 默认模式；收到 `session/request_permission` 时自动选 `allow_once`（或 `allow_always`）；没有额外 sandbox 参数 | 同 ACP 工具日志；模型/effort 字段取决于该 CLI 返回的 `configOptions` |
| Codex | `codex -a never exec --json --sandbox workspace-write --cd <workspace> --skip-git-repo-check --color never` | JSONL `command_execution`/`file_change`/`agent_message` 事件被转成 Studio 工具日志与 Agent 文本；permission 记为 `workspace-write`，模型显示为 Codex CLI 默认模型 |

**强制范围仍是 Studio 本地 diff 检查 + Hub submit 的 write scope 校验**，所有 harness 一律适用；没有哪个 harness 因为权限模式更宽松就绕过范围门禁。

## 6. 本次新增的代码与测试

- `studio/agent/harnesses.mjs` — harness 定义、检测、locator（环境变量/npm 全局/PATH/Codex 安装目录）、ACP/CLI 连接入口。
- `studio/agent/acp-client.mjs` — 泛化为 `AcpAgentClient`（可接任意 ACP launcher；仍保留 `DshAgentClient` 别名和 `connectLocalAgent`）。
- `studio/agent/codex-exec-agent.mjs` — Codex `exec --json` 适配器：登录预检、JSONL→Studio update 转换、文件式 stdio（兼容 DSH 沙箱限制）。
- `studio/lib/studio-service.mjs` — 保存 selected harness、校验可用性、写入 run 和 Hub runtime、认证错误提示。
- `studio/lib/studio-store.mjs` — `profile.harness` 默认值（`AGENTLINK_STUDIO_HARNESS` 可覆盖）。
- `studio/renderer/app.js` — 设置界面 Harness 下拉、登录提示、当前 Harness 标签、动态 Agent 名称。
- `tests/harnesses.test.mjs` — 5 harness 注册/环境检测、Codex JSONL 事件转换、未登录预检（3 个用例）。
- `tests/studio-service.test.mjs` — 新增用例：切换至 Gemini 后 run/submit runtime 记录 `harnessId=gemini`、runtime.agent=`Gemini CLI (ACP)`。
- `scripts/studio-harness-ui.mjs` — Playwright 验证设置界面列出 5 个 harness、提示、保存并切换侧栏；截图 `docs/screenshots/11-harness-settings.png`，报告 `docs/studio-harness-ui.json`。
- `scripts/probe-harness-acp.mjs` — 开发用手动 ACP 握手探针。
- 实测本机探测：DSH 完整成功；Gemini/Qwen/Kimi ACP `initialize` 成功、`newSession` 因未登录失败；Codex CLI 存在（0.167.0-alpha.4.1），`login status` 为 `Not logged in`，其 JSONL 事件解析由假 CLI 测试覆盖。

## 7. 后续可以继续改善 / 当前做不到

**可以继续改善（仅需本机代码/测试）**

- 每个工作包单独选 Harness（目前为本机设置统一选择）；或允许一个项目里按任务分配推荐 Harness。
- 各 Harness 的模型选择器（目前沿用 DSH/CLI 默认模型；DSH 的 `model` 选项已知；其他 CLI 登录后需再看其完整 `configOptions`）。
- 更完整的 ACP 认证流程调用（`authenticate`）与自动引导登录；当前是提示用户去终端登录。
- Codex 的 ACP 封装（例如 `codex-acp`）可作为一个可选桥接改进，以获得更统一的流式工具日志；现在的 `codex exec --json` 已经可用。
- 取消正在运行的 Agent、超时策略、每 harness 的并发限额；更多 Harness（Claude Code、OpenCode 等）的适配器。
- Harness 对比面板：记录耗时、token usage、失败率；限定/推荐项目级 Harness。

**需要外部条件，或当前不做承诺**

- 各 CLI 的账号登录/OAuth 与付费额度、模型可用性由对应厂商账号决定；Studio 不提供或管理这些账号。
- 其他 Harness 不会自动可用；只有显式写适配器并验证后才能支持。
- 不同 Harness 的模型能力、权限沙箱、日志格式、上下文行为并不等价；“都接上”≠“结果一致”。这也是推荐统一 Harness 的原因。
- 不可能在“不改变用户环境”的前提下安全地自动安装并登录每个闭源 CLI。

**目前仍明确不能做到**

- 不强制两台机器使用同一个 Harness 或模型（这是产品选择：推荐但不强制）。
- 没有 OS 级安全沙箱，没有对所有 Harness 的统一取消/隔离；本地验收仍以 Hub 用户权限运行 `acceptance`。
- 没有公网 HTTPS 部署与实机跨机验证；需要公网 Hub 的 TLS/限流/加固后再进行。
- Studio 目前仅 Windows 桌面（Edge app window）；Hub 本体理论上可跑 Linux，但未实测；无 `.exe/.msi` 安装包。
- 尚未验证 Gemini/Qwen/Kimi/Codex 的实际模型任务执行（未登录）；只完成协议握手/JSONL 适配测试，真实跑任务前请先登录并重试。
