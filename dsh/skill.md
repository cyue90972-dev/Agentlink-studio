# AgentLink 协作流程

当仓库根目录有 `agentlink.json`，或用户明确要求用 AgentLink 协调多个 Agent 时，使用 `agentlink` 工具。所有操作都在用户本机完成，不联网。

## 先看任务板

调用 `agentlink`，`action: "status"`。确认 package id、owner、当前状态，不要凭猜测认领。

## 认领与边界

1. 只认领用户明确分配给你的 package。调用 `action: "claim"`，传 `package` 和 `member`（`agentlink.json` 里的成员 id）。owner 不匹配会被拒绝。
2. claim 成功后，返回内容就是你的工作简报，必须遵守其中的 write scope、acceptance 和 protocol。记住 `token`、`worktree`、`branch` 和租约到期时间。
3. 后续所有文件读写、命令执行都要在返回的 `worktree` 内完成：优先把工具的工作目录切到 worktree；做不到时使用 worktree 内的绝对路径。**不要修改主 checkout**，不要修改其他 package 的文件，不要修改 `agentlink.json` 或 `.agentlink/`。
4. 每次准备写入一个新路径前，调用 `action: "guard"`，带 `package`、`token` 和 `paths`（仓库相对路径，例如 `src/auth/auth.mjs`，不是 worktree 绝对路径）。若返回 `OUT_OF_SCOPE` / `ok: false`，不要改那个文件；向用户或负责人报告需要单独的工作包。
5. `token` 是租约凭证，不要写进文件或提交信息。租约快过期时调用 `action: "renew"`（可传 `ttlSeconds`）。过期或换代后旧 token 会被拒绝；不要绕过，向用户报告。

## 提交

完成实现后调用 `action: "submit"`，带 `package`、`token` 和可选的 `message`。AgentLink 会：

- 拒绝 write scope 之外的任何改动（即使工作区外只是“顺手”改的）；
- 在工作区内自动运行该 package 的 acceptance 检查；
- 全部通过后替你把 worktree 的改动提交成一个 commit，并结束这个租约。

如果返回 `OUT_OF_SCOPE` 或 `CHECKS_FAILED`，在**同一个 worktree** 里修正（撤销越界改动或修复失败），然后重新 submit；不要用 `git commit --no-verify`、重置状态文件等方式绕过。已 submit 的 token 不能再用。

## 集成

只有用户或负责人明确要求时才调用 `action: "integrate"`，传 `package`。它把已提交的 commit 合入 `agentlink/integration` 分支。把 integration 分支最终合入主分支由用户用 Git 决定；不要擅自改主分支，也不要跳过验收。

## 没有工具时

如果 `agentlink` 工具不可用，但仓库里存在 `agentlink.json`，如实告诉用户需要启用 DSH 的 AgentLink 插件；不要假装已经认领、检查或提交过。
