# 相近开源项目速览

检索日期：2026-12-18。来源是 GitHub 仓库搜索、仓库 API 数据和 README 页面；星标数随 GitHub API 返回，供量级参考而非精确排名。这是为了给 AgentLink 定位和借鉴的快速笔记，不是完整市场调研，也不代表这些项目的所有功能都经过我们验证。

## 一眼看结论

- **多 Agent 并行 + Git worktree + diff 审查已经是很多项目的标配**。“把多个 coding agent 放到 worktree 里跑”本身不足以作为差异点。
- **Spec Kitty** 验证了“工作包 + 验收标准 + review/accept/merge 门禁都在仓库里”的路线；**singular-lite** 已把 lease、owned files、gate、audit、集成锁做得更重。我们的租约/gate 设计与它们同向，但更小、更偏“两个人在两台电脑上各自的本地 Agent”。
- **Vibe Kanban / cc-haha / emdash / Paradev / claude-squad / Crystal** 大多解决单机多 agent 的桌面控制台或并行运行体验；**Vibe Kanban 已宣布 sunsetting**。
- **dsh-agent-teams** 是 DSH 内最直接可借鉴的团队协作插件；它的 README 明确写着“状态在单个 DSH 进程内，多个进程同时编辑同一 team 不会协调”。这恰好是 AgentLink 想补的**跨进程/跨机器包级所有权与集成**。它不能直接替代本项目的租约强制。
- 从目前检索看，**没有找到一个完全相同的组合**：不同电脑/不同人 + 各人本地 Agent + 可执行的路径级分工 + 租约 fencing + 集成门禁 + 团队模型一致性。注意这是“没找到”，不是“市场上没有”。

## 最值得研究

| 项目 | 体量/许可（检索日） | 机制重点 | 对 AgentLink 的用法 |
|---|---|---|---|
| [BloopAI/vibe-kanban](https://github.com/BloopAI/vibe-kanban) | 约 29.0k star，Apache-2.0，Rust/TS | kanban issue → workspace（branch/terminal/dev server）→ 10+ coding agents → diff 行内评论 → PR/merge。README 顶部已宣布 **Vibe Kanban is sunsetting**。 | 产品流程与交互参考：任务板、workspace、diff 审查、PR。不要把它当长期依赖底座。 |
| [NanmiCoder/cc-haha](https://github.com/NanmiCoder/cc-haha) | 约 15.9k star，许可证 NOASSERTION | 本地优先的跨平台 Claude Code / AI Agent 桌面工作台：多 Agent 团队、worktree、diff、技能市场、多模型、远程访问。 | 同类桌面产品形态和远程体验参考；许可证不是标准 SPDX，复制代码前需确认。 |
| [ParadevAI/Paradev](https://github.com/ParadevAI/Paradev) | 约 17.5k star，MIT | 开源的 Codex App / Conductor 替代：在自己的订阅上并行编排多个 coding agents、worktree。 | “启动器 + 编排器”体验与跨 agent 入口的参考。 |
| [generalaction/emdash](https://github.com/generalaction/emdash) | 约 6.4k star，Apache-2.0 | 在隔离 Git worktree 里并行运行 coding agents，本地或 SSH；桌面客户端。 | worktree 管理、SSH/本地执行、桌面 UX 参考；同方向竞争者。 |
| [smtg-ai/claude-squad](https://github.com/smtg-ai/claude-squad) | 约 9.0k star，AGPL-3.0 | 用终端/TUI 管理多个 terminal coding agents（Claude Code、Codex、OpenCode、Amp……）。 | 终端体验参考；AGPL 意味着直接复用代码要慎重评估。 |
| [stravu/crystal](https://github.com/stravu/crystal) | 约 3.1k star，MIT | 多个 Codex/Claude Code 会话并行 git worktree，测试、比较并管理；仓库说明 Crystal 现在叫 Nimbalyst。 | “并行方案对比”和桌面工作流参考。 |
| [open-kitty/spec-kitty](https://github.com/open-kitty/spec-kitty) | 约 1.8k star，MIT，Python | spec → plan → tasks → next → review → accept → merge。**specs、plans、work packages、验收标准、review/merge 状态都留在 Git 仓库**；用独立 worktree 跑多个 coding agents；已适配 Claude Code、Codex、Cursor、Gemini、Copilot、Windsurf、OpenCode 等。 | 最值得借鉴的“仓库即协调真相源”和 work package 生命周期、验收/审查门禁、多 agent 适配方式。 |
| [xiperinc/singular-lite](https://github.com/xiperinc/singular-lite) | 约 40 star，GPL-3.0，Bash+Python | 单仓库自动化工厂：L0 调度 / L1 驱动 / L2 worker；**持久 lease**、记录 owned files/changes/evidence 的 state packet、gate → auditor → decider、worktree 隔离、过期 lease 恢复、带锁串行集成。 | 机制上最接近我们的 lease / gate 核心。值得读设计；GPL-3.0，不能直接抄代码。它的实现比 MVP 重得多，也主要面向无人值守的自动编排。 |
| [NanmiCoder/dsh-agent-teams](https://github.com/NanmiCoder/dsh-agent-teams) | 约 3.4k star，MIT，DSH 插件 | DSH 里的 captain 拆分任务 DAG、指派 sub-agents、依赖调度、直接 mailbox、混合模型、团队面板和审批。README Limits 明确：状态只在**单个 DSH 进程内**，并发进程之间不协调。 | 最相关的 DSH 生态项目。可把它当“同进程内组队 UI”，AgentLink 做“跨进程包级租约 + 集成”。可考虑以后联动或在其生态里做补充，而不是重复造团队面板。 |
| [wainmann/agent-manager](https://github.com/wainmann/agent-manager) | 约 740 star，Apache-2.0，Go | 终端复用器/TUI：多个 coding agents 并排；agents 可以 hand work 给彼此，带实时状态、worktree、diff review。 | “交接/转交”和轻量 TUI 状态呈现的参考。 |

## 相关方向（可以补充调研）

- **其他多 agent 桌面工作台**：GitHub 上还有大量 fork/同类项目（例如检索中出现的 emdash、morph-code、supacode、agentbox 等），核心卖点高度重叠：并行终端、worktree、diff、模型/CLI 选择。说明这一层很卷，单纯做“多 agent 启动器”很难差异化。
- **团队协作协议**：如果后面要让 GPT、Gemini、Kimi 等不同运行时互操作，可以评估开放 agent 协议（例如 A2A、Agent Client Protocol 等）和 MCP。但这里仅作为方向提醒，尚未针对版本/兼容性做核查。
- **长任务/计划持久化**：如 planning-with-files 等“把计划写进仓库”的 skill。Spec Kitty、singular-lite 已经把这类思想产品化，更值得直接研究。

## 给 AgentLink 的三条定位提醒

1. **差异化不要停在“连接两个 Agent”或“worktree 并行”**。这两件事在 2026 年已有很多实现。真正的卖点应该是：跨机器的租约权威、可执行的路径/资源所有权、过期 fencing、可审计的跨人集成交付，以及统一模型配置的验证。
2. **门禁和可追踪性是硬需求，但 UI 也要好**。Spec Kitty/singular 证明评审/接受/合并状态要能被机器与人都看见；Vibe Kanban 等证明任务板、diff 审查、重试/审批体验很重要。MVP 的 CLI 只是内核，不是最终形态。
3. **尽量融入 DSH 的团队/子 Agent 能力**。在 DSH 中，dsh-agent-teams 与本机安装的社区生态已经覆盖一部分“团队分工”的交互。AgentLink 可以专注它没覆盖的跨进程/cross-machine 层面的租约与集成，再决定是否提供自己的完整启动器 UI，避免从零重复造所有团队面板。
