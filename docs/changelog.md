# 更新日志（Changelog）

本文件归档 AgentLink Studio 各阶段的工程里程碑与验证记录。公开发布流程见 [github-release-guide.md](github-release-guide.md)。

---

## 0.2.15（即将发布 — 首个公网自动更新安装包目标）

- 绑定真实 VPS 域名、正式 Minisign 签名密钥与 `https://<domain>/updates/latest.json` 公网自动更新通道；
- 由 `scripts/configure-release.mjs --version 0.2.15 --apply-tauri-updater` 注入生产配置后重新编译签名，并通过 GitHub Releases 分发。

---

## 0.2.14（基线完成 — 2026-12-24）

### 公开发布与运维套件
- **独立官方产品网站（`website/`）**：零 CDN、完全自包含的静态官网（Architectural Optical Stage 视觉体系），含双层像素锁轨 SVG 光路、3D 等轴测可拖拽钛金属模块盘、多引擎光路切换板、6 视图脱敏界面画廊与深浅双主题。
- **仓库卫生与隐私隔离**：新增 `.gitignore`、`scripts/check-release-hygiene.mjs` 与文档脱敏清理；将本地测试更新源从 `src-tauri/tauri.conf.json` 拆离到 `src-tauri/tauri.local-update.conf.json`。
- **VPS 一键部署与探活套件**：升级双站点 `deploy/Caddyfile.example`（官网 + `/updates/` + 210 MB Hub 反代）与加固 `deploy/agentlink-hub.service.example`，新增空 Hub 安全初始化脚本 `scripts/hub-init-owner.mjs`、Ubuntu/Debian 一键部署脚本 `deploy/vps-install.sh`（含每日 04:00 一致性停服备份与 14 天清理）、参数化配置脚本 `scripts/configure-release.mjs` 与公网探活脚本 `scripts/verify-public-hub.mjs`。
- **文档体系升级**：重写开源 `README.md`，新增 [github-release-guide.md](github-release-guide.md)、[cross-region-test-checklist.md](cross-region-test-checklist.md) 与 [roadmap-public-lobby.md](roadmap-public-lobby.md)。

### OVERLINK 正式界面完整迁移
- 正式 Studio 工作台采用骨白纸感浅色与夜间石墨深色双主题、Canvas 链路场、四列任务看板、Scope Map 文件范围冲突地图、实时日志抽屉与白底蓝绿双环应用图标；生产导航聚焦「协同总览 / 项目工作台」。详见 [motion-v5.md](motion-v5.md)。

---

## 0.2.11 — 角色权限矩阵与成员管理
- 引入五级项目角色：`owner / admin / reviewer / member / viewer`，服务端严格校验包管理、成员管理、集成、认领与负责人转让权限；
- 支持界面改角色、移除成员（含待接受邀请）、转让负责人、退出项目；
- 修复 5 项跨模块边界问题（admin 邀请码越权、过期租约误挡、`owner:null` manifest 校验、StudioService 分发漏项、转让按钮状态误判）。详见 [launch-readiness.md](launch-readiness.md)。

## 0.2.10 — 限流与暴力破解加固
- 新增 `hub/rate-limit.mjs`：按归一化账号连续失败登录锁定（默认 5 次 / 15 分钟窗口 / 锁 5 分钟，登录成功即重置）；
- 过期限流桶自动清理，防止长期运行内存泄漏；新增已认证账号 per-user 每分钟配额（默认 300/min）。

## 0.2.9 — 邀请制注册、验收阶段可取消与审计/备份
- **默认邀请制注册**：空 Hub 首个 owner 初始化后，无有效邀请码访问 `/api/users/register` 直接返回 `403`；持邀请码注册自动原子创建账号并加入项目；
- **verifying 阶段可取消与总超时**：提交前验收阶段支持随时取消，总体运行超时覆盖至 Hub 提交开始；
- **结构化审计与本地备份**：Hub 追加 `audit.log`（只记元数据，不落请求体与 token）；新增 `scripts/hub-backup.mjs` 支持备份/恢复与 SHA-256 校验。

## 0.2.8 — 公网反代适配（B 轮准备）
- Hub 新增显式 `AGENTLINK_HUB_TRUST_PROXY=1` 选项，仅在信任的反向代理后读取 `X-Forwarded-For` 第一跳用于限流；新增 Caddy/systemd 部署模板与 [network-deploy.md](network-deploy.md)。

## 0.2.7 — 账号密码、恢复码与认证竞态修复
- 支持基于 Node `scrypt` 与 `timingSafeEqual` 的账号密码设置/登录、一次性恢复码（只存 hash，重置后轮换）；
- 修复并发 401 refresh 单飞与 `SESSION_EXPIRED` 后静默换身份问题。

## 0.2.6 — Token 生命周期与全局 API 限流
- Access token 24 小时过期 + 30 天单次使用 refresh token 轮换与 `logout` 吊销；
- Studio 遇到 401 自动 refresh 并保持同一身份；全局 API 按 IP 限流（默认 600/min，`429` + `Retry-After`，`/api/health` 免限）。

## 0.2.5 — 协议版本握手与单实例锁
- 新增 `x-agentlink-protocol: 1` 协议握手（缺失或不匹配返回 `426`）；
- 新增数据目录单实例文件锁（活跃 PID 拒绝双开，死 PID 锁自动回收）与 Tauri `single-instance` 插件；新增 `.github/workflows/ci.yml`。

## 0.2.4 — 核心协作、依赖门禁与逐包 Harness（C/D 轮）
- 工作包支持 `dependsOn` 依赖门禁（上游未集成禁止认领，阻止循环/未知依赖与删除被依赖包）；
- 邀请码默认 7 天过期，支持 owner 撤销与重签；支持逐工作包指定执行 Harness 与本机并发上限控制。详见 [collaboration-reliability.md](collaboration-reliability.md)。

## 0.2.3 — Tauri 官方自动更新与启动预检（A 轮）
- 集成 `tauri-plugin-updater` + Minisign 验签 + 设置页「检查更新 / 安装更新并重启」；
- 新增启动数据目录可写性原生预检弹窗与 NSIS 非默认目录提醒；修复更新启动前旧 Node sidecar 锁住 `node.exe` 的问题。详见 [tauri-update.md](tauri-update.md)。

## 0.2.2 — 安全加固、运行生命周期与 Tauri 2 原生壳
- 运行中支持「取消任务」与默认 30 分钟超时自动清理；
- 验收命令改用环境变量白名单、Git token 退出命令行参数、`state.json` 损坏自动回退 `.bak`；
- 首次落地 Tauri 2 + WebView2 + Node 24 sidecar NSIS 安装器。详见 [security-lifecycle.md](security-lifecycle.md) 与 [tauri.md](tauri.md)。

## 0.2.1 — 多 Harness 适配架构
- 在设置页支持切换 5 种本机执行引擎：DSH Agent Bridge、Codex CLI、Gemini CLI、Qwen Code、Kimi Code。详见 [harness-adapters.md](harness-adapters.md)。

## 0.2.0 — AgentLink Studio 工作台与 Hub 初始落地
- 在原有单机 CLI + DSH 插件基础上新增桌面工作台、Hub HTTP API、内置 Git Smart HTTP（只读真相仓 + 成员独立推分支命名空间）、图形化文件树写范围编辑器与集成后 `git merge --ff-only` 自动回传本地。详见 [studio-guide.md](studio-guide.md) 与 [studio-verification.md](studio-verification.md)。
