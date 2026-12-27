# 更新日志（Changelog）

本文件归档 AgentLink Studio 各阶段的工程里程碑与验证记录。公开发布流程见 [github-release-guide.md](github-release-guide.md)。

---

## 0.2.18（2026-12-27 — 原生持久连接池根治跨区断线、Git 自动重试与一键运维升级）

### 跨区网络稳定性彻底根治
- **替换 Node 24 `undici fetch` 为原生 `node:http/https` 持久 Keep-Alive 连接池**：根治 Windows 代理/TUN 网卡环境下的 `UND_ERR_CONNECT_TIMEOUT`（`10.7s` 卡死后 `fetch failed`），复用连接延迟降至 `150ms ~ 300ms`；新增 `6s` 握手超时快切与空闲断链自动重试（含 `POST` 领取任务）。
- **跨区 Git 克隆 / 推送 / 同步自动重试**：`local-git.mjs` 强制 `HTTP/1.1`、低速断链检测与最多 3 次退避重试（克隆重试前自动清理半成品目录）。
- **防僵尸租约 & 冷启动减往返**：任务在异步克隆阶段彻底失败时自动归还 Hub 租约；`bootstrap()` 去掉冷启动时重复的一次 `GET /api/me`。

### 桌面体验与全平台发版加固
- **Windows 文件夹选择器置顶与 UTF-16 编码**：使用隐藏 `TopMost` 宿主窗口与 `-EncodedCommand`，防止弹窗躲在主窗口后以及中文标题乱码。
- **Codex CLI 原生支持 Turbo 模式**：`safetyMode = 'turbo'` 同步切换 Codex 沙箱为 `danger-full-access`。
- **一键化发版与服务器更新**：新增 `deploy/vps-update.sh`（一行命令完成拉代码 + 重部署 + 自动从 GitHub Release 同步 `/updates/latest.json`）；优化 `scripts/tauri/pack-signed-release.ps1` 自动读版本、共享增量编译缓存并每次刷新 `resources/runtime/`；修复 GitHub Actions Windows CI 8.3 短路径与 `allow_partial_publish` 对取消状态的处理。

---

## 0.2.17（2026-12-27 — 低延迟网络抗掉线、成员建任务、Turbo 默认派发与自选制作目录）

### 网络稳定性与按钮低延迟优化
- **瞬时丢包自动重试与静默重连**：`HubClient` 对幂等请求及 `502/503/504`/超时自动退避重试（`250ms` / `1000ms`）；前端断线后每 8 秒静默重连，网络恢复即自动切回 `ONLINE`。
- **砍掉 50%+ 冗余网络往返**：`StudioService` 增加 `120s` 会话校验缓存与 `401` 透明刷新重试；`bootstrap()` 并发读取账户与项目列表；切项目在线状态心跳后台异步不阻塞。
- **领取任务秒级响应**：`startTask()` 合并预检与认领为单次 Hub RTT，并将 `git clone` 移至后台异步执行，点击「立即领取并自动派发」秒开执行抽屉，不再长时间卡死按钮；集成与重试复用返回快照省去多余查询。

### 任务协作规则与工作区体验
- **普通成员可新建 / 申请任务**：Hub 为 `member` 开放 `createPackage` 权限（`reviewer`/`viewer` 仍禁止，修改他人包或邀请成员仍受限），前端同步开放「申请新任务」与范围图一键划域。
- **默认 Turbo 安全模式自动派发**：默认 `profile.safetyMode = 'turbo'`，自动优先使用免确认工作区权限并保留在「设置」中切回 `workspace-write` 的选项；写范围隔离与租约保护保持不变。
- **自选非 C 盘任务制作目录**：系统文件夹选择器开启「新建文件夹」按钮，支持在领取弹窗、侧边栏 `+ 目录` 与设置中自定义任务副本目录（禁止 UNC 与根目录，清理时仅删任务子目录不碰外层文件）。
- **侧边栏「项目 → 我的任务」树 + 任务详细内容抽屉**：侧边栏直接展示当前制作目录与我的任务折叠树，点击即可在右侧抽屉查看任务描述、补充指导、写入范围、本机目录与实时执行流。

---

## 0.2.16（2026-12-27 — 全平台桌面体验修复与硬件自动配额）

### 跨平台桌面修复（Windows / macOS / Linux）
- **macOS 与 Linux 原生文件夹选择器与目录打开**：为 `studio/web-server.mjs` 实现 macOS (`osascript` / `open`) 与 Linux (`zenity` / `kdialog` / `xdg-open`) 原生调用，并把上传弹窗路径框升级为可手动编辑/粘贴，彻底打通 macOS 与 Linux 项目上传与打开工作副本。
- **macOS / Linux 本机 Agent 自动发现与数据目录统一**：补齐 Homebrew (`/opt/homebrew/lib/node_modules`、`/usr/local/lib/node_modules`) 与 `~/.codex/bin` 扫描；统一三端默认数据目录与错误提示文案。
- **GitHub Actions 全平台发版流水线升级**：支持 Windows x64、macOS Apple Silicon（交叉编译原生 arm64）、macOS Intel 与 Linux `.deb`/`.AppImage`；跳过条件前移至 job 级，默认要求所有目标平台成功才发布。

### 公网 Hub 稳定性、防刷与用户体验
- **服务端硬件自动配额与防刷保护**：`hub/quotas.mjs` 启动时按真实磁盘与内存自动分档（small / standard / large），限制单用户可拥有项目数、全服总项目与总账号数、每 IP 分钟/每日注册频率、每账号每小时建项目频率、单次 Git 推送体积及实时剩余磁盘硬兜底（`507 DISK_SPACE_LOW`）。
- **上传失败自动回滚配额**：新增 `DELETE /api/projects/:id`（仅限 owner 清理未激活 `'uploading'` 项目），初始推送失败时自动回收空项目，不再永久占用配额。
- **跨区网络与错误提示优化**：将跨区 Hub 健康检查超时从 `2.5s` 放宽至 `8s`；前端 `errorLabel()` 完整翻译所有配额/限流/邀请制错误码并区分「连不上」与「已连通但访问受限」；修复 Caddy 与 Hub 安全响应头重复，并支持 `verify-public-hub.mjs --check-open-registration` 无副作用探测。
- **版本号统一**：修复侧边栏与 `hub/server.mjs` 写死旧版本号问题，统一从 `package.json` 动态读取。

---

## 0.2.15（2026-12-25 — 首个公网多平台正式发布）

- 绑定 `overlinkstudio.work` / `hub.overlinkstudio.work` 公网 HTTPS 部署、Minisign 签名自动更新与 GitHub Releases 多平台安装包分发；
- 升级新品牌图标与移动端 60fps 零模糊 SVG 光流官网，新增独立隐私说明页面 `website/privacy.html`。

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
