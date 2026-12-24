# GitHub 开源与 `0.2.15` 正式安装包发布指南

本文档面向仓库维护者，说明如何把 AgentLink Studio 干净地推送到 GitHub，并在 VPS 与域名就绪后构建、签名并发布首个带公网 HTTPS 自动更新通道的 Windows 安装包（**`0.2.15`**）。

> **为什么不发旧版 `0.2.14` 安装包？**  
> 历史上本地构建的 `0.2.14` 安装包内置了 `http://127.0.0.1:8791/latest.json` 测试更新源。按发布策略，先推送干净源码与官网，待 VPS 域名和正式 Minisign 密钥就绪后，以 **`0.2.15`** 作为首个公开发布安装包。

---

## 一、首次初始化并推送干净源码到 GitHub

1. **先跑发布前仓库卫生体检（无需提前 `git init`）**：

```powershell
node scripts/check-release-hygiene.mjs
npm test
```

确认输出 `RELEASE HYGIENE PASSED` 且全部测试文件通过。`.gitignore` 会自动隔离：
- `node_modules/`、`dist/`（历史大体积安装包）、`src-tauri/target*/`、`src-tauri/binaries/`、`src-tauri/resources/`、`src-tauri/gen/`
- `design/`（历史原型压缩包）、`docs/superpowers/`、`.cargo/config.toml`
- `docs/*-verification*.json`、`docs/studio-*-ui.json`、`docs/studio-ui-e2e.json`
- `backups/`、`.studio-ui-e2e/`、`deploy/Caddyfile.generated`、`*.key`、`*.pem`、`.env`

2. **初始化 Git 并核对待提交清单**：

```powershell
git init -b main
git status --short
```

再次人工确认 `git status` 中没有任何 `.exe`、`target`、`studio.json`、`state.json` 或私钥文件，再提交并推送到 GitHub：

```powershell
git add .
git commit -m "chore: initial open-source release of AgentLink Studio"
git remote add origin https://github.com/<your-org>/<your-repo>.git
git push -u origin main
```

---

## 二、准备生产 Minisign 更新密钥（仅执行一次，务必离线备份）

> ⚠️ **极重要**：生产私钥一旦丢失，已安装 `0.2.15` 的用户将无法收到后续自动更新。请妥善离线备份私钥与口令，**绝对不要把 `.key` 文件放进 Git 仓库**。

```powershell
npx tauri signer generate -w "$env:USERPROFILE\.tauri\agentlink-prod-updater.key"
```

命令会输出：
- **私钥路径**：`%USERPROFILE%\.tauri\agentlink-prod-updater.key`（仅保存在构建机或 GitHub Actions Secret）
- **公钥字符串（Base64）**：`dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6...`（下一步写入 `tauri.conf.json`）

---

## 三、注入正式域名、GitHub 仓库与生产更新公钥

把下面的域名、仓库名和公钥换成你的真实值：

```powershell
node scripts/configure-release.mjs `
  --site-domain agentlink.yourdomain.com `
  --hub-domain hub.yourdomain.com `
  --github-repo your-org/agentlink-studio `
  --version 0.2.15 `
  --updater-pubkey "<你的正式 Minisign 公钥 Base64>" `
  --installer-url-mode github `
  --apply-tauri-updater
```

该脚本会幂等更新：
1. `website/site-config.js`（版本号、官网/Hub 域名、GitHub Releases 下载链接）
2. `README.md`（顶栏徽章、快捷链接与 VPS 部署示例命令）
3. `deploy/Caddyfile.generated`（可直接参考上传 VPS，已被 `.gitignore` 忽略）
4. `src-tauri/tauri.conf.json`（更新版本号为 `0.2.15`、写入正式公钥与 `https://agentlink.yourdomain.com/updates/latest.json`，并确保无 `dangerousInsecureTransportProtocol`）

同步更新 `package.json` 的 `"version": "0.2.15"`（以及 `src-tauri/Cargo.toml` 版本号），然后运行生产模式体检：

```powershell
node scripts/check-release-hygiene.mjs --production
npm test
```

生产模式下会严格拦截残留的 `example.com` 或 `your-org` 占位符。

---

## 四、构建并签名 `0.2.15` Windows NSIS 安装包

> **说明**：如果本机在国内网络构建 Rust 依赖较慢，可临时在本地用户目录 `%USERPROFILE%\.cargo\config.toml` 配置镜像，**不要**提交仓库内的 `.cargo/config.toml`。

```powershell
$env:TAURI_SIGNING_PRIVATE_KEY = "$env:USERPROFILE\.tauri\agentlink-prod-updater.key"
$env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = "<你的私钥口令>"

npm run tauri:build
```

构建完成后，在 `src-tauri/target/release/bundle/nsis/` 下会产出：
- `AgentLink Studio_0.2.15_x64-setup.exe`（可重命名为 `AgentLink-Studio-0.2.15-win-x64-tauri-setup.exe`）
- 对应的 `.sig` 签名文件

计算安装包 SHA-256 校验值供 Release 说明展示：

```powershell
Get-FileHash ".\AgentLink-Studio-0.2.15-win-x64-tauri-setup.exe" -Algorithm SHA256
```

---

## 五、发布 GitHub Release 并上线 VPS `/updates/latest.json`

1. 在 GitHub 仓库创建 Tag `v0.2.15` 与 Release：
   - 上传 `AgentLink-Studio-0.2.15-win-x64-tauri-setup.exe` 与 `.sig` 文件；
   - 在 Release Notes 附上 SHA-256 哈希、变更摘要与安全边界提示（邀请制小团队 Beta，无商业 Authenticode 签名）。
2. 生成生产 `latest.json`（让大文件走 GitHub Releases，VPS 只托管 ~1 KB 清单）：

```powershell
node scripts/tauri/make-update-manifest.mjs `
  --version 0.2.15 `
  --installer ".\AgentLink-Studio-0.2.15-win-x64-tauri-setup.exe" `
  --signature ".\AgentLink-Studio-0.2.15-win-x64-tauri-setup.exe.sig" `
  --url "https://github.com/your-org/agentlink-studio/releases/download/v0.2.15/AgentLink-Studio-0.2.15-win-x64-tauri-setup.exe" `
  --notes "AgentLink Studio 0.2.15: 首个公网 HTTPS 跨地区协同发布版本。" `
  --out ".\dist\updates\latest.json"
```

3. 把 `latest.json` 上传到 VPS 的 `/var/www/agentlink-updates/latest.json`（Caddy 已自动配置 `Cache-Control: no-cache`）：

```bash
scp dist/updates/latest.json root@<VPS_IP>:/var/www/agentlink-updates/latest.json
```

4. 从外部电脑运行公网探活脚本，确认官网、`/updates/latest.json`、Hub 健康与邀请制门禁全部绿色：

```powershell
node scripts/verify-public-hub.mjs `
  --site https://agentlink.yourdomain.com `
  --hub https://hub.yourdomain.com `
  --check-invite-only --check-port-closed
```

---

## 附：本地离线测试自动更新

如需在本地开发机回归 Tauri updater（不触碰公网 `tauri.conf.json`），构建测试基座时显式叠加本地配置即可：

```powershell
npx tauri build --bundles nsis --config src-tauri/tauri.local-update.conf.json
```
