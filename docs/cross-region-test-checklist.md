# 跨地区 / 不同网络两机联调验收清单

本清单用于验证 AgentLink Studio 在**真实公网环境、不同地区/不同网络的两台 Windows 电脑**之间，能够稳定完成「上传 → 划范围 → 邀请加入 → 异地本机 Agent 修改 → Hub 验收 → 集成回传本地 → 公网自动更新」全链路闭环。

---

## 阶段 A · VPS 公网底座与安全预检

- [ ] **DNS 解析生效**：`agentlink.<domain>` 与 `hub.<domain>` 的 A/AAAA 记录均指向 VPS 公网 IP。
- [ ] **云安全组/防火墙最小开放**：仅放行 TCP `80`、`443`（以及你本人 IP 的 SSH），**确认未放行 `8787`**。
- [ ] **运行一键部署**：在 VPS 执行：
  ```bash
  sudo bash deploy/vps-install.sh \
    --site-domain agentlink.<domain> \
    --hub-domain hub.<domain> \
    --owner-name Admin
  ```
- [ ] **妥善记录 Owner 凭据**：保存终端打印的初始 Owner 密码与**一次性恢复码（`alrc_...`）**。
- [ ] **每日备份定时任务已就绪**：在 VPS 运行 `systemctl list-timers agentlink-hub-backup.timer` 确认每日 `04:00` 排期正常。
- [ ] **外部网络探活全绿**：在任意家用/办公网络电脑执行：
  ```powershell
  node scripts/verify-public-hub.mjs \
    --site https://agentlink.<domain> \
    --hub https://hub.<domain> \
    --check-invite-only --check-port-closed
  ```
  - [ ] `site-home`：HTTPS 200 且官网完整加载（无控制台错误、无外链超时）。
  - [ ] `hub-health`：HTTPS 200，`protocolVersion: 1` 且响应头带安全头。
  - [ ] `hub-protocol-426`：缺少协议头返回 `426`。
  - [ ] `hub-invite-only-403`：无邀请码注册被 `403` 拦截。
  - [ ] `hub-port-8787-closed`：直连公网 `8787` 端口被拒绝或超时。

---

## 阶段 B · 机器 A（项目负责人 · 网络 1）上传与分工

- [ ] 在机器 A 安装 `AgentLink-Studio-0.2.15-win-x64-tauri-setup.exe`（安装到默认 `%LOCALAPPDATA%\AgentLink Studio`）。
- [ ] 打开 Studio →「设置」→ 将 **Hub 联络点地址** 改为 `https://hub.<domain>` 并保存。
- [ ] 在「Hub 账号安全」用阶段 A 初始化好的 `Admin` 账号与密码登录成功。
- [ ] 准备一个干净的本地测试 Git 仓库（可运行 `npm run studio:demo-repo` 或任选小型测试仓库），确认 `git status` 干净。
- [ ] 点击「上传本地 Git 项目」，确认经由 `https://hub.<domain>/git/...` 推送成功并进入项目工作台。
- [ ] 在文件树/范围编辑器中划分 **2 个互不重叠的工作包**：
  - 工作包 1：例如 `src/auth/`，配置明确验收命令（如 `node verify/auth.mjs`）。
  - 工作包 2：例如 `src/billing/`（可选配置 `dependsOn` 指向工作包 1，同时验证跨网依赖门禁）。
- [ ] 在「成员管理」生成 1 个给队友的一次性邀请码（`ainv_...`，角色选 `member`），连同 `https://hub.<domain>` 发给异地队友。

---

## 阶段 C · 机器 B（异地协作者 · 网络 2，如手机热点或不同城市宽带）联机实测

- [ ] 确认机器 B 与机器 A **不在同一局域网**（不同宽带运营商或 5G 热点），且机器 B 未配置任何 VPN/内网穿透。
- [ ] 机器 B 从 GitHub Releases 下载并安装同一版本 `0.2.15` 安装包。
- [ ] 打开 Studio →「设置」→ 填入相同的 Hub 地址 `https://hub.<domain>` 并保存。
- [ ] 点击「加入项目」→ 输入机器 A 发来的邀请码 `ainv_...` → 确认原子注册并进入项目工作台。
- [ ] 前往「设置 → Hub 账号安全」为机器 B 账号设置密码并保存一次性恢复码。
- [ ] 在工作台确认能看到机器 A 创建的工作包与 Scope Map 范围标注。
- [ ] 认领工作包 1 → 点击「派发本机 Agent」：
  - [ ] 确认本机成功通过 HTTPS `git clone` 独立工作副本（不依赖任何本地路径共享）。
  - [ ] 在执行流抽屉能实时看到本机 Harness 的读写日志。
  - [ ] Agent 完成后自动通过 HTTPS `git push` 推送到成员命名空间，并触发 Hub 服务端校验。
  - [ ] 确认工作包状态变为「待验收 / 已提交（submitted）」，且提交详情正确显示机器 B 实际使用的 Harness 与模型。

---

## 阶段 D · 机器 A 验收、集成与无损回传本地

- [ ] 机器 A 刷新/实时看到工作包 1 已提交，检查提交摘要与验收命令输出。
- [ ] 机器 A 点击「集成并回传本地」：
  - [ ] Hub 将工作分支合入 `agentlink/integration`。
  - [ ] 机器 A 原本地项目目录自动执行 `git merge --ff-only`，新改动真实落盘到对应目录文件。
  - [ ] 在机器 A 原目录运行 `git status` 确认为干净工作区，`git log -n 2` 可见集成提交记录。
- [ ] （可选）验证越界拦截：在机器 B 故意让 Agent 修改范围外文件并提交，确认 Hub 直接拒绝并保持写范围边界不被污染。
- [ ] （可选）验证中途取消：在机器 B 认领工作包 2 运行中途点击「取消任务」，确认本机进程终止、Hub 租约释放、临时工作副本自动清理。

---

## 阶段 E · 公网 HTTPS 自动更新通道验证

- [ ] 确保 VPS `/var/www/agentlink-updates/latest.json` 已发布（指向 `0.2.15` 或更高测试版 `0.2.16`）。
- [ ] 在机器 A 或机器 B 打开「设置 → 应用更新」点击「检查更新」：
  - 同版本时应正常返回「当前已是最新版本」（无证书或网络报错）。
  - 发布新版本 `0.2.16` 并更新 `latest.json` 后，点击「安装更新并重启」，确认下载、Minisign 验签、停旧 sidecar、自动升级重启完整通过。

---

## 常见排障速查

| 现象 | 排查命令 / 原因 |
|---|---|
| `https://hub.<domain>/api/health` 证书报错或超时 | 检查云安全组 TCP `80/443`、DNS A 记录生效状态，以及 VPS 上 `sudo journalctl -u caddy -n 50 --no-pager` |
| 大仓库上传或推送报 `413` / 超时 | 检查 `/etc/caddy/Caddyfile` 是否保留 `max_size 210MB` 与 `read_timeout 600s` |
| 队友注册报 `403 REGISTRATION_REQUIRES_INVITE` | 正常现象——必须通过「加入项目」填写有效邀请码注册，不能直接点裸注册 |
| 所有队友共享同一限流桶误触发 `429` | 检查 `/etc/systemd/system/agentlink-hub.service` 是否已设置 `Environment=AGENTLINK_HUB_TRUST_PROXY=1` |
| 集成成功但未回传机器 A 原目录 | 检查机器 A 原目录是否有未提交改动（`git status`）或当前不在默认分支；Studio 为防数据丢失会主动跳过覆盖 |
| 查看 Hub 运行日志与审计记录 | `sudo journalctl -u agentlink-hub -n 80 --no-pager` 与 `/var/lib/agentlink-hub/audit.log` |
