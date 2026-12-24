# 接入网络：公网 HTTPS（B 轮部署方案）

日期：2026-12-25。状态：**已补齐双站点 Caddyfile 模板、加固 systemd unit、空 Hub 安全初始化脚本（`scripts/hub-init-owner.mjs`）、Ubuntu/Debian 一键部署脚本（`deploy/vps-install.sh`）与公网探活脚本（`scripts/verify-public-hub.mjs`）；待作者绑定真实 VPS/域名后按 [跨地区两机实测清单](cross-region-test-checklist.md) 完成公网联调**。

## 0. 先说结论

- 推荐架构：**成员 Studio（任意网络，只主动出站） → Caddy HTTPS :443 → Hub `127.0.0.1:8787`**。不需要 P2P、端口映射或同一局域网。
- **不要直接把 8787 暴露公网**，也不要绕过 Caddy 使用明文 HTTP。
- 当前版本 0.2.9 起 Hub 已默认**邀请制**：空 Hub 首个 owner 可初始化，之后 `/api/users/register` 需要有效邀请码并会原子加入项目（可用 `AGENTLINK_HUB_ALLOW_OPEN_REGISTRATION=1` 仅给开发/测试显式开放）。
- 但**验收命令仍以 Hub 主机用户 shell 执行**（不可信项目 = 远程代码执行风险）。因此现阶段只适合 **可信成员、邀请制、单团队试点**；公开上线仍需补验收 OS 隔离等阻断项。

## 1. 推荐拓扑

```text
Owner Studio / Member Studio（家庭/公司网络）
        │ HTTPS（API + Git smart HTTP，全部主动出站）
        ▼
  Caddy :443（自动证书、反向代理）
        ▼ 127.0.0.1:8787
  AgentLink Hub（Node 24，state.json + 裸 Git 仓）
        └── 数据目录 /var/lib/agentlink-hub（备份它）
```

Studio 的 Hub 地址填 `https://hub.example.com`。`HubClient` 用该地址拼 API，`LocalGit` 用同一地址拼 `/git/...`、`/push/...`，所以 Git smart HTTP 也走相同 HTTPS 入口。

## 2. 前置条件

1. 一台有公网 IPv4/IPv6 的 Linux VPS（推荐 Ubuntu 24.04 或相近发行版）。
2. 一个域名，例如 `hub.example.com`，A/AAAA 记录指向 VPS 公网 IP。
3. 云防火墙/安全组只放行 **TCP 80、443**（SSH 仅限自己的来源），**不要放行 8787**。
4. VPS 安装 Node.js **24**、Git、Caddy 2。`node --version` 应为 v24.x。
5. 把当前仓库放到服务器 `/opt/agentlink`（或修改 unit 的 WorkingDirectory）。Hub 不需要 `npm install` 的运行时依赖；Playwright 等仅测试使用。
6. 创建一个专用低权限系统用户（不要用 root 跑 Hub）：

```bash
sudo useradd --system --create-home --home-dir /var/lib/agentlink-hub --shell /usr/sbin/nologin agentlink
sudo mkdir -p /var/lib/agentlink-hub
sudo chown -R agentlink:agentlink /var/lib/agentlink-hub
```

## 2.5 一键部署（推荐）

在干净的 Ubuntu 24.04 / Debian VPS 上安装好 Node 24、Git 和 Caddy 2 后，直接运行一键脚本完成用户创建、空 Hub 首个 owner 初始化（防止公网抢注）、官网同步、Caddy 配置验证、systemd 服务安装及每日 04:00 一致性备份定时任务：

```bash
sudo bash deploy/vps-install.sh \
  --site-domain agentlink.example.com \
  --hub-domain hub.agentlink.example.com \
  --owner-name Admin
```

部署完成后在外部电脑运行公网探活（确认 HTTPS、协议版本头、426 拦截、邀请制 403 拦截与 8787 端口未暴露）：

```bash
node scripts/verify-public-hub.mjs \
  --site https://agentlink.example.com \
  --hub https://hub.agentlink.example.com \
  --check-invite-only --check-port-closed
```

完整异地两机联调步骤见 [cross-region-test-checklist.md](cross-region-test-checklist.md)。如需手动分步部署，继续看 §3–§4。

## 3. 部署 Hub（仅监听回环）

参考 [agentlink-hub.service.example](../deploy/agentlink-hub.service.example)，把它安装为 systemd 服务：

```bash
sudo cp deploy/agentlink-hub.service.example /etc/systemd/system/agentlink-hub.service
sudo systemctl daemon-reload
sudo systemctl enable --now agentlink-hub
sudo systemctl status agentlink-hub --no-pager
curl -s http://127.0.0.1:8787/api/health
```

启动命令等价于：

```bash
/usr/bin/node hub/server.mjs --host 127.0.0.1 --port 8787 --data /var/lib/agentlink-hub --quiet
```

关键环境变量：

- `AGENTLINK_HUB_TRUST_PROXY=1`：让 Hub 信任 Caddy 传来的 `X-Forwarded-For` 第一跳用于**每 IP 限流**（0.2.8 已在 server 中实现并测试；不开启时所有人都会共用 127.0.0.1 的桶，直接用 `127.0.0.1:8787` 暴露时也不能开启——客户端可伪造头）。
- `AGENTLINK_HUB_ALLOW_OPEN_REGISTRATION=1`：开启自由注册并启用硬件自动配额与防刷保护（生产模板默认开启；如需切回仅邀请制，设 `0` 或在 `vps-install.sh` 传 `--invite-only`）。
- **硬件自动配额（`hub/quotas.mjs`）**：启动时自动读取服务器磁盘与内存分档（`small` < 30GB / `standard` 2C2G 40GB / `large` ≥ 60GB & 4GB RAM），无需手填即可自动设置：
  - `AGENTLINK_HUB_MAX_PROJECTS_PER_USER`（单用户可拥有项目数，自动 2 / 3 / 5；不影响通过邀请码加入别人项目）
  - `AGENTLINK_HUB_MAX_TOTAL_PROJECTS`（全服总项目上限，自动 20 / 40 / 80）
  - `AGENTLINK_HUB_MAX_TOTAL_USERS`（全服总账号上限，自动 200 / 300 / 500）
  - `AGENTLINK_HUB_MAX_GIT_BODY_MB`（单次 Git 推送体积上限，自动 30 / 50 / 80 MB）
  - `AGENTLINK_HUB_MIN_FREE_DISK_MB`（实时剩余磁盘硬兜底，自动 2048 / 3072 / 5120 MB，低于阈值返回 `507 DISK_SPACE_LOW`）
  - `AGENTLINK_HUB_REGISTER_RATE_LIMIT` / `AGENTLINK_HUB_REGISTER_DAILY_LIMIT`（每 IP 每分钟 / 每日注册限流，自动 6/15、10/25、15/40）
  - `AGENTLINK_HUB_PROJECT_CREATE_HOURLY_LIMIT`（每账号每小时建项目防刷上限，自动 3 / 5 / 8）
- `AGENTLINK_HUB_API_RATE_LIMIT=600`：全局每 IP 每分钟 API 请求上限（默认 600）。
- `AGENTLINK_HUB_AUTH_RATE_LIMIT=20`：登录/恢复尝试每 IP 每分钟上限（默认 20）。

## 4. 部署 Caddy（自动 HTTPS）

参考 [Caddyfile.example](../deploy/Caddyfile.example)：

```caddyfile
hub.example.com {
	encode zstd gzip
	reverse_proxy 127.0.0.1:8787
}
```

把 `hub.example.com` 换成你的真实域名。Caddy 在 80/443 可访问且 DNS 生效后会自动申请和续期 Let's Encrypt 证书。安装 Caddy 后：

```bash
sudo caddy validate --config /etc/caddy/Caddyfile
sudo systemctl reload caddy
sudo journalctl -u caddy -n 50 --no-pager
```

验证：

```bash
curl -fsS https://hub.example.com/api/health
# 期望: {"ok":true,"service":"agentlink-hub","version":"0.2.9","protocolVersion":1,...}
curl -fsSI https://hub.example.com/api/health
# 响应头包含 x-agentlink-protocol: 1、...
```

再用外部机器 `curl -fsS https://hub.example.com/api/health` 验证公网可达。**不要**用端口 8787 访问公网。

## 5. Studio 端怎么连

1. 在每台成员的 Studio 打开设置，把 **Hub 联络点地址** 改成 `https://hub.example.com`，保存。
2. 首次使用：设置页面「Hub 账号安全」可设置密码并保存显示出来的**一次性恢复码**（只显示一次）。
3. Owner 创建/上传项目，生成邀请（成员名 + 邀请码）。
4. 成员在自己的电脑：设置里填相同 Hub 地址 → 「加入项目」填 Hub URL 和邀请码 → 若尚无会话，Studio 会用邀请码注册并原子加入项目（0.2.9 起不再需要/不允许先创建 guest 再接受邀请）→ 在 Hub 账号安全设置密码和恢复码。
5. 之后每台电脑各自的 Studio 本地服务仍只监听 `127.0.0.1`；到 Hub 的请求和 Git push/pull 都是主动出站 HTTPS，不需要公网 IP、端口映射或同一局域网。
6. 两台机器分别创建/认领/验收/集成一个工作包，验证完整流程（这是 B 轮必须实际完成、当前尚未完成的最终验收）。

## 6. 内网 / 私网临时验证（没有域名时）

只适合可信环境：

```bash
node hub/server.mjs --host 0.0.0.0 --port 8787 --data <data-dir>
```

防火墙只允许私网/特定 IP 访问 8787；其他机器 Studio 设置填 `http://<局域网IP>:8787`。这是明文 HTTP、无 TLS，不是最终公网形态；使用完立刻关掉端口。更安全的是在 Tailscale/ZeroTier 等私网叠加里跑，仍然保持 Hub 只监听私网接口，不要让 8787 对公网开放。

### 只有 Windows 安装包（没有仓库/域名）时

安装目录已包含 `node.exe` 和可独立启动的 runtime Hub；2026-12-21 实测 0.2.8 的安装目录可 `--host 0.0.0.0` 并在 LAN IP 返回健康检查 200（0.2.9 结构相同）。

1. 在作为 Host 的 Windows 电脑上**先关闭 AgentLink Studio 窗口**（避免它内嵌的 127.0.0.1 Hub 占用 8787、与外部 Hub 写同一数据）。打开 PowerShell：

```powershell
$app  = Join-Path $env:LOCALAPPDATA 'AgentLink Studio'
$data = Join-Path $env:APPDATA 'AgentLink Studio\hub-data'
& "$app\node.exe" "$app\runtime\hub\server.mjs" --host 0.0.0.0 --port 8787 --data $data
```

   这个 PowerShell 窗口**不要关**（它就是 Hub）。输出 `LAN: http://...:8787`。之后再从开始菜单启动 Studio，它会复用已在 8787 运行的 Hub，使用同一份数据。
2. 只对可信的同一局域网开放防火墙（**管理员 PowerShell**；`-RemoteAddress LocalSubnet` 仅允许本地子网，不要在公共 Wi-Fi 上做）：

```powershell
New-NetFirewallRule -DisplayName "AgentLink Hub (LAN 8787)" -Direction Inbound -Protocol TCP -LocalPort 8787 -RemoteAddress LocalSubnet -Action Allow
```

   不需要时立即移除：`Remove-NetFirewallRule -DisplayName "AgentLink Hub (LAN 8787)"`。当前网络若是 Public 且是共享 Wi-Fi，请先不要开端口；改用可信家庭/办公网或 Tailscale。
3. 用 `ipconfig` 看 Host 的 IPv4（例如 `<LAN_IP>`，可能随 DHCP 变化；可作为临时 URL `http://<LAN_IP>:8787`）。另一台同网机器安装同一安装包 → 设置 → Hub 地址填 `http://<LAN_IP>:8787` → 保存 → 加入项目邀请。
4. 如果两台电脑不在同一局域网：在两台 Windows 上安装 Tailscale（同一账号），用 Tailscale 的 `100.x` 地址或 `tailscale serve` 私网 HTTPS；没有域名也可以跨网络，仍是只给授权设备访问。Cloudflare Quick Tunnel 等随机公网 URL 只适合临时测试，且会把 Hub 暴露到公网（验收命令隔离未完成前不建议）。

## 7. 备份 / 恢复

Hub 的全部状态在 `state.json`（+ `.bak`）和 `git/` 数据目录。上线前至少验证一次：

1. 停 Hub（或做文件系统快照）；
2. 备份整个 `/var/lib/agentlink-hub`；
3. 在临时目录恢复后：`node hub/server.mjs --host 127.0.0.1 --port <temp> --data <restored-dir>`；
4. `GET /api/health` 200、登录/读项目正常。

生产推荐 [restic](https://github.com/restic/restic)（38k★）等做加密、保留策略与异机备份。仓库内置 `scripts/hub-backup.mjs backup|restore`（state + repos + audit.log），可用 `node scripts/verify-hub-backup.mjs` 演练；`deploy/vps-install.sh` 也会自动安装每日 04:00 的 `agentlink-hub-backup.timer`（短暂停服生成一致性备份并清理 14 天前旧快照）。

## 8. 部署前仍未解决（不要忽略）

- **验收命令隔离**：验收 shell 以 Hub 系统用户身份运行；只邀请可信成员，公开前必须容器/低权限隔离。
- **公开注册**：0.2.9 起已默认邀请制；开发时不要误设 `AGENTLINK_HUB_ALLOW_OPEN_REGISTRATION=1`。
- **两机真实联调**：模板和本机 HTTPS 配置就绪不等于公网实测；B 轮还需在真实 VPS+域名上验证证书、Git push、SSE 不需要（Studio 本地 SSE）。
- **公网更新**：updater 仍是本地测试端口/测试密钥；公网发布前要换 HTTPS 更新源与正式密钥，否则隐藏「检查更新」。
- **Authenticode 代码签名、公网更新**等仍开放；0.2.9 已补审计日志、备份脚本、verifying 提交前取消/总超时，详见 [launch-readiness.md](launch-readiness.md) §8。
