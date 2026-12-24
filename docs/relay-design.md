# AgentLink 跨地区协同方案（建议稿 v0.1）

日期：2026-12-18。本文最初是产品/架构建议稿；同日晚些时候已落地了 **Studio + 单 Hub + 自带裸仓（形态 B 的简化实现）**，见 [studio-guide.md](studio-guide.md) 与 [studio-verification.md](studio-verification.md)。文中提到的生产级账号、TLS、多设备/高可用等仍是后续设计，以 Studio 指南的「边界」为准。

## 一句话

**联络点（Hub）只做协调权威：成员权限、修改范围、租约、提交和集成队列；代码放在 Git 远端，Agent 在各自成员的电脑上运行。默认不把整个项目搬上联络点。**

用户提的两个思路可以这样合并：

- 联络点来**制定和强制执行修改范围**：对，而且这是核心。
- 把项目**传到联络点多人在线修改**：不建议作为第一版。如果团队没有现成的私有 Git 仓库，可以让联络点**附带一个私有 Git 托管**（或使用 GitHub/GitLab/自建 Gitea），但仍然让每个人在自己电脑上的独立 worktree 中执行和提交，而不是多人共用同一个目录实时改。

## 1. 三种形态，建议先做 A

| 形态 | 代码在哪 | Agent 在哪跑 | 联络点负责 | 评价 |
|---|---|---|---|---|
| **A. 轻协调（推荐）** | 现有 Git 远端（GitHub、GitLab、Gitee、自建 Gitea 等） | 每个成员自己的电脑 | 成员、范围、租约、提交校验、集成队列、审计 | 最轻；隐私和成本最好；能复用成熟 Git 生态 |
| B. A + 联络点托管 Git | 联络点附带的私有 bare repo / Gitea | 同上，本地跑 | A 的全部 + 私有代码仓 | 适合没有合适 Git 仓库的团队，作为可选部署形态 |
| C. 联络点托管云工作区 | 联络点或云主机 | 云上跑 Agent / 云端 IDE | A 全部 + 计算与运行环境 | 最适合统一环境、无本地算力或强合规场景；成本、数据信任和工程复杂度最高，后置 |

**推荐路线：A →（需要时）B 的可选托管仓 → 需要严格复现时再补 C 的云验证环境。** 不要把第一阶段做成云端 IDE，也不要一开始就自研全套 Git 平台。

## 2. 三方职责

```text
  Alice 电脑                              联络点 Hub                              Bob 电脑
┌────────────────┐   HTTPS / WSS    ┌──────────────────────┐   HTTPS / WSS   ┌────────────────┐
│ DSH + Agent     │ ───────────────▶ │ 成员 / 设备 / 权限    │ ◀────────────── │ DSH + Agent     │
│ AgentLink CLI   │ ◀─────────────── │ 范围清单 revision     │ ─────────────▶ │ AgentLink CLI   │
│ 本地 worktree   │                  │ 租约 + fencing        │                 │ 本地 worktree   │
└───────┬────────┘                  │ 提交 / 集成队列        │                 └───────┬────────┘
        │                           │ 审计事件 / 任务板      │                         │
        │ git fetch / push          └──────────┬───────────┘                         │
        └───────────────────────────────────────┼─────────────────────────────────────┘
                                                ▼
                                    Git 远端（代码的真相源）
```

- **Git 远端**：代码和提交的真相源。成员从远端拿 base，提交分支也推到远端；最终集成分支是 `agentlink/integration`，主分支通过 PR / fast-forward 落地。
- **Hub（联络点）**：控制和规则的真相源。它不运行 Agent，不保存模型 key；默认只存元数据和提交证据。它需要只读权限（或短期临时 checkout）来从 Git 远端核对提交了哪些文件。
- **本地 Agent**：实际写代码。每台电脑有自己的 worktree、工具和模型调用；只有被 Hub 认可的改动才能进入集成队列。

## 3. Hub 具体管什么

必须由 Hub 权威记录的东西：

1. **项目 / 成员 / 设备 / 角色**：Owner、Member、Integrator（集成负责人）；一台设备一个可撤销凭证。
2. **范围清单 revision**：`agentlink.json` 的每个版本有 revision 编号和哈希，绑定 owner、write scopes、read scopes、验收命令、base 分支等。
3. **租约（lease）**：谁在什么时候拥有哪个 package、generation、到期时间、签发到哪台设备。**服务端时间是唯一权威时间**。
4. **提交与证据**：分支、commit SHA、由服务端从 Git 重新计算的改动文件列表、验收结果（本地先跑，CI 复跑更可信）、运行环境/模型指纹。
5. **集成队列与审计事件**：哪个提交先合、集成前后 head、谁批准、冲突/拒绝原因。

默认不放 Hub：

- 源码副本（有 Git 远端就够；做校验时临时读）；
- 模型 API key、成员的本地凭据、Agent 对话全文；
- 多个 Agent 共用同一工作目录的实时编辑；
- 任意一个客户端“我说我改完了”的自我声明——必须从 Git 对象重新核对改动。

可以在 Hub 上放一个**只读任务板网页**，但这只是查看器；真正的规则是机器可检查的状态机。

## 4. 跨地区完整流程

1. **创建项目**：Owner 在 Hub 建项目，填入 Git 远端地址、主分支、集成分支。Hub 读取指定 commit 的 `agentlink.json`，成为 **revision 1**（也可以由本地 CLI 上传 manifest + commit SHA）。
2. **邀请成员**：生成一次性邀请链接（带过期时间）。成员接受后创建该成员的设备凭证；建议存在系统 keychain，不放源码里。邀请链接不是长期万能 token。
3. **认领**：本地先 `git fetch` 到 Hub 要求的 integration base；调用 Hub `claim package X`。Hub 在一个数据库事务里检查：owner 匹配、范围内无活租约、revision 仍有效；然后 generation+1，签发租约。返回 `lease_id / generation / expires_at / base_commit`。成员本地创建自己的 branch + worktree。
4. **开发**：Agent 只改该本地 worktree，只动 write scope。修改新路径前先 `guard`；本地计算用于快速反馈，Hub 在提交时仍会再检查。在线时自动心跳续租；租约到期，Hub 可以把它重新分配。**离线超过 TTL 就失去写入权，这比两个人同时改更安全。**
5. **提交**：Agent 在本地提交并跑 acceptance；把分支 push 到 Git 远端，然后带 lease token 调 Hub `submit`（传 commit SHA、分支、证据）。Hub 从 Git 读取该 commit，**不信任客户端传来的改动列表**：自己算 `base..commit` 改了哪些路径并验证范围。本地验收通过不等于最终通过，最好由 CI 在固定环境复跑。
6. **集成**：验证过的提交进入集成队列，一次只合一个到 `agentlink/integration`。合并机器人 / CI 再检查结果树，确保新增改动仍然属于该 package 的范围；有冲突或范围违规就退回 owner，不半合并。因为 write scopes 两两不相交，文本冲突应很少，但需要用验收发现语义冲突。
7. **落地**：所有本轮想要的 package 都集成完后，负责人通过 PR 或 `git merge --ff-only agentlink/integration` 进入 main（建议保护 main，要求检查通过）。然后新 revision/新工作包再开始下一轮。

Hub 校验和集成需要访问 Git 远端。最初可以由负责人本地执行集成并推送；要让协作更稳，应该使用受保护的 `agentlink/integration` 分支 + Hub 的串行合并机器人/CI，而不是任何成员都能直接推 main。

## 5. 跨地区下怎么保证“范围”真的生效

- **清单是不可变版本**：每次改范围生成 revision N+1；不允许改一个正在被租用的 package 的 write scope。新 revision 必须与所有活跃租约不重叠，否则只能等租约结束或由负责人显式撤销（并记录审计）。所以“分工”不是群聊里的一句话，而是机器可执行、可追溯到某条 commit 的契约。
- **路径所有权仍然只有两种**：精确文件，或以 `/` 结尾的目录子树；解析规则跨平台统一忽略大小写。范围两两不相交由 Hub 校验。
- **共享热点文件要有明确 owner**：锁文件、`package.json`、公共 schema、迁移脚本不要大家随手改。把它们划给一个专用 package，或让一个“集成 owner”统一处理。公共接口先写契约再写实现。
- **任务前置关系**：后续可在 manifest 里加 `dependsOn` / 接口契约。被依赖的 package 没集成前，后面的只能读契约或等待。资源（端口、数据库表、迁移）以后可以作为第二类 lease；第一版只做路径。
- **验收**：每个 package 有自己的 acceptance；合并前跑仓库级 CI（包含契约/集成测试）。Hub 若执行 contributor 的 acceptance 命令，必须在隔离容器中、去掉写权限、设资源与输出限制，不能直接在 Hub 主机上跑。

## 6. 租约、网络和状态细节

- **权威在 Hub**：租约用数据库事务 + 活跃租约唯一约束；token 只在创建时返回一次，服务端存哈希。同一 package 同一时间只有一个活跃租约。
- **fencing**：generation 每次 claim 递增，所有 renew/submit/release 要带 `lease_id + generation`；旧的、过期的一律拒绝。branch 名、提交 trailer 也记录 generation，方便审计。
- **弱网/断网**：在线自动续租；离线时本地可以继续写，但不能 renew/submit；网络恢复需要看 Hub 当前状态。不要做跨区多人同时改同一文件，也不要搞无权威的 CRDT；顺序由 Hub 的合并队列决定。
- **幂等和重试**：`claim/renew/submit` 都带幂等键；客户端超时后先查状态再重试，避免重复认领导致两人都以为成功。
- **审计**：每个事件记录 actor、device、time（服务器）、package、generation、commit、前后状态；出问题能回答“谁在什么时候把哪条范围改成了什么”。
- **数据边界**：TLS + 短期/可撤销设备 token；源码、prompt、模型 key 尽量留在成员机器。Hub 拥有 Git 读权限和校验权本身也是一种信任；如果成员不接受，可让 CI 在 Git 平台侧校验后把签名结果发给 Hub。

## 7. 模型一致性：正确但别混在第一版

当前 `teamProfile` 只写进简报，不强制。网络版可做两层：

1. **声明 + 证据**：每次 claim/submit 附实际 provider、模型精确快照 ID、reasoning 强度、温度、prompt 模板版本、工具/插件版本、环境锁（容器 digest / 依赖锁）。Hub 要求同一个 team profile，发现漂移就标记并阻止自动集成。这是“轻”做法，但不能证明客户端没有说谎。
2. **共享模型网关（可选）**：Hub 或独立网关统一持有模型凭据并强制路由到同一模型快照、记录用量。能更硬地保证一致，但 prompts 和代码会经过网关，增加成本与数据信任问题。只应在团队确实需要时开启。

同一个模型并不保证同样输出；环境、上下文、接口契约同样要统一。所以模型配置要和验收 CI、项目契约一起做。

## 8. 分阶段做

| 阶段 | 范围 | 验证目标 |
|---|---|---|
| **P0 已完成** | 本地 `agentlink.json`、路径所有权、lease/fencing、worktree、submit gate、integrate、DSH 工具+技能 | 单机两个人的两个 Agent 能安全走通 |
| **P1 跨地区试点（下一步）** | Hub 服务（Node + SQLite 起步，可换 Postgres）；邀请/设备凭证；revision + 远程 lease；CLI 的 `connect/claim/renew/submit`；Git 远端推分支；只读 Web 任务板 | 两个人在两台电脑、不同网络用同一个私有仓库完成一轮 |
| **P2 可信门禁** | Hub 从 Git 重算 diff；CI 沙箱复跑验收；集成队列（可先负责人本地执行）；范围审计；分支保护；冲突退回 | 不依赖客户端自报，不越界、不漏验收 |
| **P3 一致性与扩展** | 团队模型 profile 证据/校验；可选共享模型网关；Codex/Gemini/Kimi 适配器；资源锁、依赖图；计费/配额 | 多模型/多运行时仍守同一规则 |

### P1 的最小接口雏形（不是最终实现）

- `POST /projects`、`POST /projects/:id/invites`、`POST /invites/:token/accept`
- `GET /projects/:id/board`（可 SSE/WebSocket 推送）
- `POST /projects/:id/manifests`（Owner 发布新 revision）
- `POST /packages/:key/claim`、`POST /leases/:id/renew`、`POST /leases/:id/release`
- `POST /submissions`（lease + commit SHA + evidence）；`POST /submissions/:id/integrate`
- 数据表：`users / devices / projects / project_members / manifests / packages / leases / submissions / integration_jobs / events`

## 9. 第一版明确不做

- 不在联络点做多人实时编辑同一个文件或同目录（CRDT/云的共同编辑留到以后）。
- 不让联络点默认保存完整源码、模型 API key 或 Agent 私人对话；不把云 Agent 执行作为默认。
- 不自动把提交直接合入 main；不在没有隔离环境与权限控制时执行验收命令。
- 不在第一版就做完整计费、企业 SSO、自研 Git 托管、跨区域复制/多主数据库。
- 不把“同一个模型”当作工程正确性的替代品。

## 10. 需要你先定的三件事

1. 第一批是几个人、几个项目试？只有 2–3 人时，单台 VPS + SQLite + 私有 Git 仓库就足够，不需要微服务。
2. 代码现在放哪里、双方访问是否流畅？优先选一个所有人都能访问且可授权的 Git 远端；如果没有，再让 Hub 附带私有 Git（形态 B）。
3. 你能接受“Hub 需要读取 Git 提交来校验改动”吗？如果不能，就要把校验放到 Git 平台 CI，Hub 只接收 CI 结果（实现更绕但数据边界更小）。

我建议默认采用 **A：轻中央协调 + 本地执行 + Git 集成**，把 B 作为可选托管，把 C 只作为后补的 CI/统一环境能力。这样联络点从“要记得问人的那个点”变成“每条规则和每个提交都能被机器验证的那个点”。
