# 重启 DSH 后的适配层实测

日期：2026-12-18（Asia/Shanghai）  
运行时：DeepSeek Harness `0.3.0-rc.3`  
触发：用户重启 DSH 后回到本会话

## 结论

重启后 DSH 已加载 AgentLink 适配层：

- 技能目录新增 `agentlink`，`skill` 能加载到技能正文（含“先 status、只改 worktree、先 guard、不绕过 submit”等规则）。
- 工具目录新增原生 `agentlink` 工具，参数 schema 为 action 驱动的对象。
- 在一个真实 DSH 会话里，**通过这个原生工具**走通了 `status → claim → guard → submit → integrate`，不是直接调用 CLI。

## 实测记录

### 1. 已安装演示项目的只读状态

调用原生工具：

```json
{ "action": "status", "project": "examples/demo-taskflow" }
```

返回 `auth-api`、`billing-api` 都是 `integrated`，generation 1，集成分支相对 main `0 ahead / 0 behind`。说明工具已能把参数映射到 CLI、找到 `.agentlink/state.json` 并回传结果。

### 2. 临时 smoke 项目的完整流程

从演示仓库的初始 commit 重新初始化为 `examples/restart-smoke`（独立 Git 仓库，两个 package 都是 idle），然后全部通过原生工具执行：

| 步骤 | 工具参数摘要 | 实际结果 |
|---|---|---|
| 读板 | `status` | auth-api / billing-api 均 idle g0 |
| 认领 | `claim package=auth-api member=alice` | 拿到 generation 1 工作简报、独立 worktree、30 分钟租约和 token |
| 允许 | `guard paths=["src/auth/auth.mjs"]` | `Path check passed for "auth-api". allowed: src/auth/auth.mjs` |
| 越界 | `guard paths=["src/billing/billing.mjs"]` | `Error [OUT_OF_SCOPE] ... owned by "billing-api"` |
| 编辑 | 只在返回的 worktree 里改 `src/auth/auth.mjs` 与 `tests/auth.test.mjs` | 加上了基于共享 `ALLOWED_ROLES` 的角色校验和测试 |
| 提交 | `submit message="Validate registration roles using the shared contract"` | 验收 `1/1 checks passed`；提交 `8db9f13f2b45`，两个文件 |
| 集成 | `integrate package=auth-api` | 合入 `agentlink/integration`，新 head `1579ed485acc` |
| 复查 | `status` | auth-api = integrated g1，billing-api = idle g0；integration `2 ahead / 0 behind main` |

同时确认：

- 提交前 main 上的 `src/auth/auth.mjs` 仍不含 `ALLOWED_ROLES`；只有显式 `git merge --ff-only agentlink/integration` 才会落地。工具没有擅自动 main。
- smoke 项目只用于验证，验证后已清理（路径已确认在 `examples/` 下）；原始演示项目 `examples/demo-taskflow` 保留。
- 本次会话未在真实工具里重复调用 `renew` / `release`；它们已由重启前的 CLI 自动化测试覆盖。

## 仍未验证/未实现

- 未在 Plugins 页面做图标、中文描述与详情页的截图级视觉检查。
- 功能仍是单机本地协调。跨机器 relay、账号/邀请、实时事件同步、同模型强制校验、GPT/Gemini/Kimi 适配器都还没有实现。
