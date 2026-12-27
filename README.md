<div align="center">
  <img src="studio/assets/icon.png" alt="AgentLink Studio" width="68" height="68" />
  <h1>AgentLink Studio</h1>
  <p><strong>Distributed Agents. One Shared Hub.</strong><br />各改各的目录，合进同一个 Git 仓库 — 跨地区多 Agent 协同桌面工作台。</p>

  <p>
<!-- agentlink:release-badge:start -->
![Version](https://img.shields.io/badge/version-v0.2.16-141615) ![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-2f5c52) ![Node](https://img.shields.io/badge/node-24.x-339933) ![License](https://img.shields.io/badge/license-MIT-f5e600)
<!-- agentlink:release-badge:end -->
  </p>

  <p>
<!-- agentlink:quick-links:start -->
[官方网站](https://overlinkstudio.work) · [下载桌面安装包（Win / macOS / Linux）](https://github.com/cyue90972-dev/Agentlink-studio/releases/latest) · [快速上手](#快速上手) · [VPS 自托管](docs/network-deploy.md) · [路线图](docs/roadmap-public-lobby.md) · [GitHub](https://github.com/cyue90972-dev/Agentlink-studio)
<!-- agentlink:quick-links:end -->
  </p>
</div>

---

> [!WARNING]
> **当前适用范围与安全边界**：AgentLink Studio 现阶段面向**熟人与可信小团队**。VPS 部署默认开启**硬件自动配额 + 防刷保护**的开放注册（私有项目仍严格按成员与邀请码隔离，也支持 `--invite-only` 一键切回严格邀请制）；但工作包验收命令目前仍在 Hub 宿主机以服务用户执行 shell，**尚未做容器/OS 级沙箱隔离**。请务必通过 Caddy HTTPS 部署，**切勿直接把 `8787` 端口暴露在公网**。

![AgentLink Studio 协同总览](website/assets/v6-overview-light.png)

## 为什么做 AgentLink Studio？

当多位异地协作者各自用本机 AI Agent（DSH / Codex / Gemini / Qwen / Kimi）共同修改同一个项目时，传统工作流往往在「互踩文件、人工合补丁、网络难互通」三件事上卡住：

| 常见痛点 | AgentLink Studio 的解法 |
|---|---|
| 多个 Agent 同时改同一目录，合并冲突爆炸 | **Write Scope 硬边界**：在文件树上直接点选目录或文件划定写入归属，不支持模糊 glob，保存与提交两阶段硬校验 `git diff` |
| 队友抢同一个任务、或者上游没合下游就开改 | **服务端租约 + 代际 Fencing + 依赖门禁**：同一路径同时仅归一个工作包，`dependsOn` 强制串联先后顺序 |
| 不同地区不在同一个局域网，折腾内网穿透 | **纯出站 HTTPS 架构**：一台 Linux VPS 挂 Caddy 2 自动 HTTPS，所有成员本机 Studio 主动出站连同一个 Hub（API + Git Smart HTTP） |
| 担心合入代码覆盖掉自己本地未提交的改动 | **只读真相仓 + `ff-only` 安全回传**：集成到 `agentlink/integration` 后仅当本地干净且分支一致时自动 `git merge --ff-only`，绝不覆盖脏工作区 |

## 核心 4 步工作流

1. **上传 Git 仓库**：选择本地干净的 Git 项目，推送到自托管 Hub 的只读真相仓。
2. **文件树划定写范围**：在图形化文件树与 Scope Map 上勾选目录（如 `src/auth/`）或精确文件，配置前置依赖、验收命令与任务说明。
3. **异地认领并派发本机 Agent**：不同地区的协作者用邀请码加入项目，认领空闲工作包，各自在本机独立工作副本里运行习惯的 AI Agent；界面实时流式展示工具调用与终端日志，支持随时取消并自动清理副本。
4. **Hub 硬门禁验收与无损回传**：提交时 Hub 对照真实 `git diff` 拦截越界文件，并在隔离临时 worktree 中执行验收命令；通过后由负责人一键集成，自动快进同步回上传者原目录。

| 四列任务看板与本地回传 | 仓库写入范围冲突地图（Scope Map） |
|---|---|
| ![四列任务看板](website/assets/v6-workspace-light.png) | ![Scope Map 范围地图](website/assets/v6-scopemap-light.png) |
| **本机 Agent 实时执行流抽屉** | **分栏范围编辑器与依赖门禁** |
| ![执行流抽屉](website/assets/v6-run-drawer.png) | ![范围编辑器](website/assets/v6-scope-editor.png) |

---

## 快速上手

### 方式一：下载桌面安装包（Windows / macOS / Linux，推荐终端用户）

前往 [GitHub Releases](https://github.com/cyue90972-dev/Agentlink-studio/releases/latest) 下载对应系统的原生安装包（内置 Node 24 Sidecar 与 Tauri 2 原生窗口，无需手动装 Node）：

| 平台 | 文件 | 说明 |
|---|---|---|
| **Windows x64** | `AgentLink-Studio-0.2.16-win-x64-tauri-setup.exe` | NSIS 当前用户安装（无需管理员权限；支持公网 HTTPS 签名自动更新） |
| **macOS Apple Silicon (M1–M4)** | `AgentLink-Studio-0.2.16-macos-arm64.dmg` | 拖入 `/Applications`；未做 Apple 商业公证，首次若提示无法验证可运行 `xattr -cr "/Applications/AgentLink Studio.app"` |
| **macOS Intel** | `AgentLink-Studio-0.2.16-macos-x64.dmg` | 适用于 Intel 芯片 Mac，安装方式同上 |
| **Linux x64 (Ubuntu / Debian)** | `AgentLink-Studio-0.2.16-linux-x64.deb` | `sudo apt install ./AgentLink-Studio-0.2.16-linux-x64.deb` |
| **Linux x64 (通用)** | `AgentLink-Studio-0.2.16-linux-x64.AppImage` | `chmod +x` 后直接双击或终端运行 |

- 依赖：Git，以及至少一个本机可用 Agent Harness（DSH / Codex / Gemini / Qwen / Kimi）。

### 方式二：源码本地 5 分钟试跑（开发者）

环境要求：Windows 10/11、Node.js 24+、Git、Microsoft Edge。应用运行时零第三方 npm 依赖（`npm install` 仅安装用于自动化验收的 `playwright-core` 与 Tauri CLI）。

```powershell
# 1. 安装开发/测试依赖
npm install

# 2. 生成一个干净的演示 Git 仓库（examples/studio-demo-project）
npm run studio:demo-repo

# 3. 启动 AgentLink Studio（自动启动本地服务与内嵌 Hub，并打开应用窗口）
npm run studio
```

启动后在界面中上传 `examples/studio-demo-project` → 点击「划分新区域」勾选 `src/auth/` → 填验收命令 `node verify/auth.mjs` → 派发本机 Agent → 验收通过后点击「集成并回传本地」，即可看到原仓库已安全快进更新。详见 [docs/studio-guide.md](docs/studio-guide.md)。

---

## 多 Harness 支持矩阵

不要求全队统一模型或工具，成员在各自电脑上使用顺手的本机引擎；Hub 会在每次提交中记录真实执行的 Harness、模型与会话元数据。

| Harness | 接入协议 | 当前状态 | 说明 |
|---|---|---|---|
| **DSH Agent Bridge** | ACP over stdio | 默认 · 全链路实测 | 完整跑通本机读取、编辑、越界拦截、提交与回传 |
| **Codex CLI** | `codex exec --json` | 适配器与事件流测试通过 | 需本机已安装并登录 Codex CLI |
| **Gemini CLI** | ACP over stdio | ACP 握手通过 | 需本机已登录 Gemini CLI |
| **Qwen Code** | ACP over stdio | ACP 握手通过 | 需本机已登录 Qwen Code |
| **Kimi Code** | ACP over stdio | ACP 握手通过 | 需本机已登录 Kimi Code |

接入细节、环境变量覆盖与排障见 [docs/harness-adapters.md](docs/harness-adapters.md)。

---

## 跨地区协同与 VPS 自托管

```text
  跨地区成员 Studio (Windows 桌面端，仅主动出站 HTTPS)
                         │
                         ▼  HTTPS :443（API + Git Smart HTTP）
            Linux VPS · Caddy 2 (自动 TLS 证书)
            ├─ https://<domain>/          -> 独立官网 (website/)
            ├─ https://<domain>/updates/  -> Tauri 自动更新清单 (latest.json)
            └─ https://hub.<domain>/      -> reverse_proxy 127.0.0.1:8787 (210MB / 600s)
                         │
                         ▼  仅监听回环 127.0.0.1:8787
        AgentLink Hub (Node 24 + systemd + 每日 04:00 一致性备份)
```

准备一台 Linux VPS（推荐 Ubuntu 24.04，装好 Node 24、Git、Caddy 2，云防火墙仅放行 TCP `80 / 443`，**不开放 `8787`**），把仓库放到服务器后执行一键部署与公网探活：

<!-- agentlink:vps-cmd:start -->
```bash
sudo bash deploy/vps-install.sh --site-domain overlinkstudio.work --hub-domain hub.overlinkstudio.work --owner-name Admin
node scripts/verify-public-hub.mjs --site https://overlinkstudio.work --hub https://hub.overlinkstudio.work --check-open-registration --check-port-closed
```
<!-- agentlink:vps-cmd:end -->

- `deploy/vps-install.sh` 会在暴露 Caddy **之前**通过 `scripts/hub-init-owner.mjs` 初始化首个 owner 账号与密码（消除空 Hub 抢注窗口），按服务器硬件自动启用配额防刷（传 `--invite-only` 可切回仅邀请制），并自动安装每日 04:00 一致性备份定时任务（按硬盘自动保留 5～7 天）。
- 完整部署步骤见 [docs/network-deploy.md](docs/network-deploy.md)；部署完成后的两机异地联调步骤见 [docs/cross-region-test-checklist.md](docs/cross-region-test-checklist.md)。

---

## 路线图（Roadmap）

1. **阶段 1（进行中）· 熟人/小团队跨地区公网实测**：完成 VPS + Caddy HTTPS 部署、硬件自动配额防刷，并通过 GitHub Releases 分发 `v0.2.16` Windows / macOS / Linux 全平台安装包。
2. **阶段 2（下一步）· 验收沙箱与企业运维加固**：将 Hub 验收命令迁入无网 Docker/OS 容器沙箱（或支持关闭服务端 shell 验收），补齐仓库容量配额与商业代码签名。
3. **阶段 3（中期愿景）· 公开共创大厅（玩家管理员制）**：面向陌生人开放的公共项目协作大厅——由受信任的玩家担任管理员划定写范围、发布任务并监督审核集成，降低捣乱风险，让一群陌生开发者协同拼完一个完整项目。详细构想已沉淀至 **[docs/roadmap-public-lobby.md](docs/roadmap-public-lobby.md)**。

---

## 仓库目录与文档索引

<details>
<summary>展开查看核心目录结构与全部专题文档</summary>

| 路径 | 说明 |
|---|---|
| `hub/` | Hub HTTP API、内置 Git Smart HTTP、状态机、限流器与审计日志 |
| `studio/` | 本地 Studio 服务、工作副本管理、多 Harness 适配器与桌面端界面 |
| `src-tauri/`、`desktop/` | Tauri 2 原生窗口壳（Rust Sidecar 生命周期、预检、单实例、自动更新） |
| `website/` | 零 CDN 独立官方产品网站（可直接拷贝部署到 `/var/www/agentlink-site`） |
| `deploy/` | 双站点 `Caddyfile.example`、加固 `agentlink-hub.service.example` 与 `vps-install.sh` |
| `scripts/` | 运维、发布体检、域名注入、空 Hub 初始化、公网探活与 E2E 验证脚本 |
| `tests/` | Node.js 24 原生单元测试套件（运行 `npm test` 顺序执行全部测试文件） |
| `src/`、`bin/`、`dsh/` | 保留的单机 CLI 与 DSH 插件内核 |

**专题文档**：
- 使用指南与协议说明：[docs/studio-guide.md](docs/studio-guide.md)
- VPS 公网部署指南：[docs/network-deploy.md](docs/network-deploy.md)
- 跨地区两机实测清单：[docs/cross-region-test-checklist.md](docs/cross-region-test-checklist.md)
- GitHub 开源与发版指南：[docs/github-release-guide.md](docs/github-release-guide.md)
- 公开共创大厅路线图：[docs/roadmap-public-lobby.md](docs/roadmap-public-lobby.md)
- 多 Harness 接入说明：[docs/harness-adapters.md](docs/harness-adapters.md)
- 安全模型与生命周期：[docs/security-lifecycle.md](docs/security-lifecycle.md)
- 上线准备度记录：[docs/launch-readiness.md](docs/launch-readiness.md)
- Tauri 打包与自动更新：[docs/tauri.md](docs/tauri.md) · [docs/tauri-update.md](docs/tauri-update.md)
- 完整历史更新日志：[docs/changelog.md](docs/changelog.md)

</details>

## 运行测试与发布体检

```powershell
# 运行全套单元测试
npm test

# 发布前检查（确认无大文件、无密钥/个人路径、Tauri 更新源安全）
node scripts/check-release-hygiene.mjs

# 校验独立官网（Edge 无头浏览器多视口与 3D 交互验收）
node scripts/verify-website-ui.mjs
```

## License

本项目采用 [MIT License](LICENSE) 开源。
