# A 轮：安装与升级可靠性（0.2.3）

日期：2026-12-19。目标：解决 A 清单里目前可解决的部分，尤其是上次“安装到 dist 后打不开”暴露的启动/安装健壮性，以及官方 updater 自动更新。

> 之后 C/D 轮的 0.2.4 已再次通过 0.2.3→0.2.4 更新回归；见本文 §9。

## 1. 结论

已完成并验证：

- **启动预检 + 可见错误**：数据目录不可写时弹原生 Windows 错误对话框并写 `agentlink-startup-error.log`，不再静默 `0xc0000409`。
- **安装目录防误装提示**：Tauri NSIS `installerHooks` 在 GUI 安装时，如果用户把目录改离默认的 `%LOCALAPPDATA%\AgentLink Studio`，会用默认“否”的警告框确认；`/S` 静默安装不受影响。
- **Tauri 官方 updater**：`tauri-plugin-updater 2.14.1` + `createUpdaterArtifacts` + Minisign 签名 + `requireSignedVersion`。设置页新增「检查更新 / 安装更新并重启」。
- **真实更新链路通过**：已安装 0.2.2 → 本地更新服务器 `latest.json` → 0.2.3 安装器（签名验签）→ 安装并升级到 0.2.3，注册表与 exe ProductVersion 均为 0.2.3。
- **修复 updater 文件锁**：下载完成后、启动 NSIS 安装器前先 kill Node sidecar；否则 `download_and_install` 的 `std::process::exit(0)` 不走 `RunEvent::Exit`，旧的 `node.exe` 会占住文件导致 NSIS 报“无法打开要写入的文件”。
- **回归**：9/9 test files passed。

仍未完成（见 §6）：Authenticode 代码签名、公网 HTTPS 更新通道/生产密钥管理、回滚 UI、CI 自动化。

## 2. 0.2.3 发行物

| 文件 | 说明 |
|---|---|
| `dist/AgentLink-Studio-0.2.3-win-x64-tauri-setup.exe` | 0.2.3 Tauri NSIS 安装器，41,250,221 bytes，SHA-256 `b538d70fa80536e693d00e2e10b0e0a80ebc33703a8ca2a6cb7f0712e37b0601` |
| `dist/AgentLink-Studio-0.2.3-win-x64-tauri-setup.exe.sig` | Minisign 更新签名（448 bytes，可信注释含 `version:0.2.3`） |
| `dist/AgentLink-Studio-0.2.3-win-x64-tauri-manifest.json` | 版本、字节数、SHA-256、updater 配置与验证报告索引 |
| `src-tauri/target-a2/release/agentlink-studio.exe` | 0.2.3 release exe，6,387,712 bytes，SHA-256 `75da49bd849e4370471ff97cc1a0885b223ea669093adb2cd8e04b8f32e564a1` |
| `dist/updates/latest.json` | 本地更新测试清单，指向 `http://127.0.0.1:8791/AgentLink-Studio-0.2.3-win-x64-tauri-setup.exe` |
| [docs/screenshots/14-tauri-update-settings.png](screenshots/14-tauri-update-settings.png) | 设置页应用更新 UI（当前版本 0.2.3 / 检查更新） |

旧的 0.2.2 文件仍留在 `dist/` 作为上一版记录；不建议再分发 0.2.2 Tauri 安装器（它没有 updater、preflight 与 ACL permission 修复）。

## 3. 启动预检（Rust）

`src-tauri/src/main.rs` 在创建 Tauri Builder 之前调用 `preflight_data_dir()`：

1. `data_dir()` 默认 `%APPDATA%\AgentLink Studio`（`AGENTLINK_STUDIO_DATA_DIR` 可覆盖）。
2. `create_dir_all` + 写入临时探针文件 `.agentlink-write-test-<pid>`，再删除。
3. 失败时：`show_error_dialog` 用 `MessageBoxW`（`windows-sys`）显示「AgentLink Studio 启动失败」+ 数据目录/错误/处理方法；把同样内容写到 exe 同目录的 `agentlink-startup-error.log`；`exit(1)`。

同时，`tauri::Builder::build()` 失败和窗口创建失败不再直接 `expect`/`return Err` panic，而是弹同一个原生错误框后退出。这样用户不会再遇到“双击没反应”。

验证：`tauri-preflight-verification.json`（将 `AGENTLINK_STUDIO_DATA_DIR` 指向一个已有文件，触发 `create_dir_all` 失败）：

- 窗口标题 `AgentLink Studio 启动失败`；
- 错误日志写出并包含「无法写入本机数据目录」与 blocker 路径；
- 关闭对话框后进程 exit code 1。

## 4. 安装器路径提示（NSIS hooks）

- `src-tauri/nsis/hooks.nsh`：`NSIS_HOOK_PREINSTALL` 在 GUI 模式（非 `${Silent}`）比较 `$INSTDIR` 与 `$LOCALAPPDATA\AgentLink Studio`。
- 不同则弹 `MB_YESNO|MB_ICONEXCLAMATION|MB_DEFBUTTON2` 警告（默认 No）：提示若选的是沙箱/仓库里的 `dist` 等目录，应用可能启动不了；用户确认 Yes 才继续，选 No 则 `Abort`。
- 静默安装（`/S`，自动更新/CI 使用）不弹窗。Tauri config: `bundle.windows.nsis.installerHooks = "nsis/hooks.nsh"`已编译进安装器；**交互式警告框未做自动点击测试**（只验证了安装器正常构建及 `/S` 安装）。

## 5. Tauri 官方 updater

依据：<https://v2.tauri.app/plugin/updater/>、GitHub [tauri-apps/plugins-workspace/plugins/updater](https://github.com/tauri-apps/plugins-workspace/tree/v2/plugins/updater)、crate `tauri-plugin-updater 2.14.1`。

### 配置与密钥

- Cargo: `tauri-plugin-updater = "2"`；main.rs 用 `tauri_plugin_updater::Builder::new().build()` 初始化，`use tauri_plugin_updater::UpdaterExt`。
- `tauri.conf.json`（公开主分支配置，已拆离本地测试源）：
  - `bundle.createUpdaterArtifacts: true`
  - `plugins.updater.pubkey` = Minisign 公钥（发布 `0.2.15` 前通过 `scripts/configure-release.mjs --apply-tauri-updater` 替换为正式生产公钥）
  - `endpoints`: `https://agentlink.example.com/updates/latest.json`（安全 HTTPS 模板，不再包含 `127.0.0.1` 或 `dangerousInsecureTransportProtocol: true`）
  - 本地离线测试更新时，改用叠加配置 `src-tauri/tauri.local-update.conf.json`（包含 `http://127.0.0.1:8791/latest.json` 与 `dangerousInsecureTransportProtocol: true`），例如：`npx tauri build --bundles nsis --config src-tauri/tauri.local-update.conf.json`
  - `requireSignedVersion: true`
  - `windows.installMode: "passive"`（NSIS 更新进度条，自动 `/P /UPDATE /R`）
- 签名私钥由 `tauri signer generate` 生成，保存在 `%USERPROFILE%\.tauri\agentlink-updater.key`（**不随仓库/安装包发布**），口令由构建环境提供。这是本轮本地测试密钥；生产需要重新生成并保管在 CI secret 中。**丢失私钥/口令后现有用户无法再收到更新**。
- `TAURI_SIGNING_PRIVATE_KEY`（私钥文件路径）+ `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` 环境下构建；NSIS 输出旁生成 `.exe.sig`。

### App 命令与权限（重要 gotcha）

新增 Tauri 命令：

```text
app_version()   -> 当前 app 版本
check_update()  -> 查询 updater；返回 { current_version, version, notes, date } 或 null
install_update()-> 重新 check，下载 → 验签 → kill Node sidecar → 启动 NSIS updater → 进程退出并自动重启
```

- `src-tauri/permissions/update_commands.toml` 定义 `allow-update-commands`（3 个 updater 命令）与 `allow-backend-status`（`backend_status`）。
- `src-tauri/capabilities/default.json` 增加 `allow-backend-status`；**一旦 app 定义了自己的 permission，本地启动页调用 `backend_status` 也必须被显式 allow**，否则会停在 loading 页（本轮踩过）。
- 新增 `src-tauri/capabilities/remote-studio.json`，`remote.urls: ["http://127.0.0.1:*/*"]`，只授予 `core:default` + `allow-update-commands`；不把 shell 权限带给 localhost 页面。`window.__TAURI__.core.invoke('check_update')` 在 Studio 页面可用（CDP 实测）。
- 设置页（`studio/renderer/app.js`）「应用更新」：启动时 `app_version` 显示当前版本；「检查更新」按钮调用 `check_update`；有更新时显示「安装更新并重启」调用 `install_update`。非 Tauri（Edge 开发模式）提示只支持 Tauri 安装版。

### 修复：更新前必须停 Node sidecar

第一次真实更新失败：NSIS 卡在

> 无法打开要写入的文件: `<USER_HOME>\AppData\Local\AgentLink Studio\node.exe`

原因：`tauri-plugin-updater` 在 Windows 上 `ShellExecuteW` 启动更新安装器后调用 `std::process::exit(0)`；这绕过我们的 `RunEvent::Exit`，旧 Node sidecar 继续运行、锁住 `node.exe`。

修复：`install_update` 的 `on_download_finish` 闭包里、`install_inner` 启动 NSIS 前，取 `app.state::<BackendState>().child.take()` 并 `child.kill()`，日志记 `updater: Node backend stopped before installer launch`。修复后重新从 0.2.2 基座更新到 0.2.3 成功。

## 6. 验证结果

### 升级闭环（真实）

`tauri-update-verification.json`，运行 `scripts/tauri/verify-update.mjs`（本地更新服务器 `scripts/tauri/update-server.mjs` 在 127.0.0.1:8791）：

- 启动已安装 0.2.2（带 updater 的基座），连接真实 WebView2 CDP 页面；
- `window.__TAURI__.core.invoke('app_version')` = `0.2.2`（localhost 页面 remote capability 有效）；
- `check_update` → `{ current_version: "0.2.2", version: "0.2.3", ... }`；
- 调用 `install_update` → 旧进程退出 code 0 → NSIS passive 安装 → 安装后的 exe ProductVersion = `0.2.3`、registry DisplayVersion = `0.2.3`；
- 结果 `passed: true`。

### 设置页 UI

`tauri-update-ui-verification.json`，`scripts/tauri/verify-update-ui.mjs`：

- 真实 Tauri 页面点齿轮 → 设置 modal 出现 → 显示「当前版本：0.2.3」；
- 点「检查更新」→ 本地服务器检查 → 显示「当前已是最新版本。」；
- 截图 [14-tauri-update-settings.png](screenshots/14-tauri-update-settings.png)。

### 安装后启动 / 启动预检 / 版本回归

- `tauri-verification.json`：0.2.3 release exe（从 Temp Medium 副本）通过 CDP，Hub/DSH 可用，`CloseMainWindow` → sidecar 停止；截图 [13-tauri-window.png](screenshots/13-tauri-window.png) 更新为 0.2.3。
- `tauri-installed-verification.json`：实际安装的 0.2.3 exe 通过 CDP 完整验证。
- `tauri-preflight-verification.json`：不可写数据目录 → 原生错误框 + startup 错误日志 + exit code 1。
- `node scripts/run-tests.mjs` → **9/9 test files passed**（版本断言已改 0.2.3）。

### 当前本机状态

- 0.2.3 已安装到 `%LOCALAPPDATA%\AgentLink Studio`，registry 是 0.2.3。
- 本轮成功更新测试结束后，更新器用 `/R` 起重启过一个 0.2.2 环境的 0.2.3 进程；已关闭并清理。正式使用请从桌面/开始菜单快捷方式启动。
- 最终发布前还需决定是否保留 `dist/updates` 的本地测试更新源；它只是测试用的 HTTP 端点，不是公网生产更新通道。

## 7. 复现/脚本

```powershell
# 基座 0.2.2（带 updater/预检/权限修复）与目标 0.2.3 各构建一次：
$env:TAURI_SIGNING_PRIVATE_KEY = "$env:USERPROFILE\.tauri\agentlink-updater.key"
$env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = "<本地测试口令>"
$env:NSIS_PATH = "$env:TEMP\agentlink-nsis-3.13"   # 先 copy 好 Medium 的 NSIS 3.13 工具链
npx tauri build --bundles nsis
# 产物：src-tauri\target-a*\release\bundle\nsis\AgentLink Studio_<ver>_x64-setup.exe(+.sig)

node scripts\tauri\update-server.mjs --dir dist\updates --port 8791
node scripts\tauri\make-update-manifest.mjs --version 0.2.3 `
  --installer dist\updates\AgentLink-Studio-0.2.3-win-x64-tauri-setup.exe `
  --signature "src-tauri\target-a2\release\bundle\nsis\AgentLink Studio_0.2.3_x64-setup.exe.sig" `
  --url http://127.0.0.1:8791/AgentLink-Studio-0.2.3-win-x64-tauri-setup.exe `
  --out dist\updates\latest.json --notes "AgentLink Studio 0.2.3 ..."
node scripts\tauri\verify-update.mjs --new-exe src-tauri\target-a2\release\agentlink-studio.exe --expect-version 0.2.3
node scripts\tauri\verify-update-ui.mjs --expect-version 0.2.3
node scripts\tauri\verify-preflight.mjs
```

> 重建时注意当前 DSH 沙箱：工作区文件带 Low 完整性标签，`tauri build` 重编时旧 `release\node.exe` 的 ACL 删除会失败（os error 5），需要先清掉旧 `node.exe`/`runtime` 或用新 target 目录；NSIS `makensis` 也要用 Medium 的工具链副本 + `NSIS_PATH`。细节见 [tauri.md](tauri.md) §5。

## 8. 仍未完成（A 清单里剩下的）

- **Authenticode 代码签名**：仍无可信证书，Windows SmartScreen 仍可能提示。本轮签名是 Tauri updater 的 Minisign 签名（验证更新负载来源），不等于操作系统发布者签名。需要购买/申请代码签名证书并接入 `bundle.windows.signCommand` / CI。
- **生产更新通道**：目前 endpoint 是 `http://127.0.0.1:8791` 且 `dangerousInsecureTransportProtocol: true`；公网需 HTTPS、真实域名、密钥轮换/备份、latest.json 发布与 CDN/对象存储。私钥本轮存在本机，不是生产级托管。
- **回滚/降级与分批更新**：未配置版本策略、分批发布、rollback UI、更新失败自动恢复（本轮更新失败时靠手动重装恢复了半更新状态）。
- **NSIS hook 交互式警告**未自动点击验证；静默安装已通过，hook 已编译。
- 没有 macOS/Linux 更新，也未做 Windows MSI 的 updater（只 NSIS）。
- 未把 updater 验证接入 CI；也未对真实公网做升级测试。

## 9. 0.2.4 回归（C/D 轮之后）

- C/D 改动（依赖门禁、邀请生命周期、逐包 Harness、并发上限）完成后重建了 **0.2.4**：`dist/AgentLink-Studio-0.2.4-win-x64-tauri-setup.exe`，42,081,615 bytes，SHA-256 `20acb066d4aa2ef91fe15d36111374fd2ea29feabda6b9dc76af1d175671ec34`；`.exe.sig` 448 bytes。Manifest：`AgentLink-Studio-0.2.4-win-x64-tauri-manifest.json`。
- 用同一把本地测试 Minisign 密钥签名；`dist/updates/latest.json` 现指向 0.2.4 安装器（本地测试端点）。
- 再次跑真实 `verify-update.mjs`：**0.2.3 → 0.2.4 通过**（beforeVersion 0.2.3、check_update 0.2.4、旧进程 exit 0、ProductVersion/registry 0.2.4）。当前报告 `tauri-update-verification.json`；A 轮的 0.2.2→0.2.3 报告留档为 `tauri-update-verification-0.2.3.json`。
- 设置页「检查更新」UI 在 0.2.4 重现通过（当前 0.2.4 → 已是最新），截图 [14-tauri-update-settings.png](screenshots/14-tauri-update-settings.png)；`verify-tauri` 对 release 与已安装 0.2.4 均通过，截图 [13-tauri-window.png](screenshots/13-tauri-window.png)；报告 `tauri-verification.json`、`tauri-installed-verification.json`。
- 仍未解决 A 轮的 Authenticode 证书签名、公网 HTTPS 更新端点、生产密钥托管、回滚/分批发布与 CI。

## 10. 0.2.5：上线阻断第 1 批（协议握手 + 单实例）

- 产物：`dist/AgentLink-Studio-0.2.5-win-x64-tauri-setup.exe`，42,100,694 bytes，SHA-256 `de70c25d412bf2f06d4b1874cc5671316b56a7f1f30bb249c7e4fc3ded39262a`；`.exe.sig` 448 bytes；`manifest`。已加入 `tauri-plugin-single-instance 2.5.5`（第一个插件，第二实例唤起已有窗口）。
- 真实 updater：**0.2.4 → 0.2.5 通过**（`tauri-update-verification.json`）；0.2.4 的上一份报告留档 `tauri-update-verification-0.2.4.json`。
- 协议握手：`x-agentlink-protocol` = 1；Hub 的 API 缺失/错版本返回 426，health 带 protocolVersion；`StudioService.hubHealth` 对旧 Hub 报 `PROTOCOL_VERSION_MISMATCH`。
- 单实例：实测报告 `tauri-single-instance-verification.json`（`verify-single-instance.mjs`）。注意 Tauri 退出会强杀 Node sidecar，`studio.lock` 会留下；下次启动识别死 PID 回收，验证已覆盖。
- 验证：`verify-tauri` 安装版 0.2.5 通过；`node scripts/run-tests.mjs` → 9/9；详细上线清单见 [launch-readiness.md](launch-readiness.md)。

## 11. 0.2.6：token 生命周期 + 全局限流

- 产物：`dist/AgentLink-Studio-0.2.6-win-x64-tauri-setup.exe`，42,108,048 bytes，SHA-256 `eabda3a32e19c59351fc9a9cd0166349b20b4e55775670ab8a1c87072aee7f5b`；manifest `0.2.6`。
- 真实 updater：**0.2.5 → 0.2.6 通过**（`tauri-update-verification.json`；上一份留档 `tauri-update-verification-0.2.5.json`）。
- 0.2.6 已安装/release 的 `verify-tauri`、设置页更新 UI、预检、单实例回归均重新通过；实现细节（24h access / 30d refresh 轮换、logout、401 自动 refresh + SESSION_EXPIRED、600/min 全局 API 限流）见 [launch-readiness.md](launch-readiness.md) §5。

## 12. 0.2.7：账号密码 / 恢复码 + 审计修复

- 产物：`dist/AgentLink-Studio-0.2.7-win-x64-tauri-setup.exe`，42,115,850 bytes，SHA-256 `af2e6c7a892d0fbd2662f5fec79628445fbc42a184576160ac96ae494bbb80cd`；manifest `0.2.7`。
- 真实 updater **0.2.6 → 0.2.7 通过**；已安装/release CDP、更新设置 UI、预检、单实例均重新通过；`studio-account-ui`、`studio-harness-ui`、`studio-collab-ui` 三个真实 Edge UI 回归 exit 0。
- 变更：scrypt 密码账号 + 登录 + 一次性恢复码（hash 存储、重置轮换）+ 设置页账号安全 UI；审计修复并发 401 refresh 竞态、SESSION_EXPIRED 后静默注册、改名 401 本地/Hub 分叉。详见 [launch-readiness.md](launch-readiness.md) §6。

## 13. 0.2.8：网络接入准备（trustProxy + 部署模板）

- 产物：`dist/AgentLink-Studio-0.2.8-win-x64-tauri-setup.exe`，42,120,001 bytes，SHA-256 `679401b770f371e9e94ab0cee9009ee360f746dcaa4f8aa71f9a2a4a7065cb08`；manifest `0.2.8`。
- 真实 updater **0.2.7 → 0.2.8 通过**；0.2.8 已安装 `verify-tauri` 与设置页更新 UI 通过（其他 release/预检/单实例报告仍是 0.2.7，desktop 代码无变化）。
- Hub 新 `trustProxy` 参数/env `AGENTLINK_HUB_TRUST_PROXY=1`：仅显式开启才用 `X-Forwarded-For` 第一跳作为限流 key，避免 Caddy 后所有用户共享 127.0.0.1 配额；默认不信任，测试覆盖伪造头不能绕过。部署模板见 `deploy/` 与 [network-deploy.md](network-deploy.md)。**尚未真实公网/域名/Caddy 实测。**

## 14. 0.2.9：上线阻断第 4 批（邀请制注册 + verifying 取消/超时 + 审计/备份）

- 产物：`dist/AgentLink-Studio-0.2.9-win-x64-tauri-setup.exe`，42,130,535 bytes，SHA-256 `03562c816604c4849791f99fc27f1e22d744b320603b5c043861c6e0fdb09be3`；manifest `0.2.9`。
- 真实 updater **0.2.8 → 0.2.9 通过**；已安装 0.2.9 `verify-tauri`、设置页更新 UI 通过；harness/collab/account 三个 Edge UI 回归 exit 0。
- 变更：邀请制注册（首个 owner 初始化，之后有效邀请码原子注册并加入）、verifying 提交前可取消、总超时覆盖至提交前、Hub audit.log、Hub 备份/恢复脚本与演练。详见 [launch-readiness.md](launch-readiness.md) §8。

## 15. 0.2.10：限流细节加固

- 产物：`dist/AgentLink-Studio-0.2.10-win-x64-tauri-setup.exe`，42,134,686 bytes，SHA-256 `0d0b063129cd1311622f99c31cb6b98d994945955b7e29b28ba69c32e260fa70`；manifest `0.2.10`。
- 真实 updater **0.2.9 → 0.2.10 通过**；已安装 0.2.10 `verify-tauri` 与设置页更新 UI 通过；全量测试 9/9。
- 变更：登录失败按账号锁定（默认 5 次/15 分钟窗口/5 分钟锁，成功登录清零）；过期限流桶清理；已认证 per-user 限流（默认 300/min）；`hub/rate-limit.mjs` + security 14/14。详见 [launch-readiness.md](launch-readiness.md) §9。

## 16. 0.2.11：角色权限矩阵 + 成员管理 + 全局 bug 排查

- 产物：`dist/AgentLink-Studio-0.2.11-win-x64-tauri-setup.exe`，42,404,398 bytes，SHA-256 `423042b032869cde3b9e34d957b8c6bd0faac5694ec747020f13576d2d215795`；manifest `0.2.11`。
- 真实 updater **0.2.10 → 0.2.11 通过**（首次因残留 Tauri 实例超时，清理进程后重跑通过）；已安装 CDP、设置页更新 UI、启动预检、单实例通过；全量 10/10 test files passed。
- 变更：五角色权限矩阵（owner/admin/reviewer/member/viewer）+ 改角色/移除/转让/退出；修复 7 个真实缺陷（admin 邀请码越权、过期租约误挡、owner:null manifest、Studio 分发漏项、UI 转让按钮、leave UI、pending 移除）；6 个 Edge UI 脚本全过。详见 [launch-readiness.md](launch-readiness.md) §10。

## 17. 0.2.13：OVERLINK V5 浅色主题 + 动效

- 产物：`dist/AgentLink-Studio-0.2.13-win-x64-tauri-setup.exe`，42,425,696 bytes，SHA-256 `5f2bbddc3631890204a35dd45f8cf54f1913b71c90bcb2430b922c6a520da07f`；manifest `0.2.13`。
- 内容：`studio/renderer/theme-v5.css`（骨白 #EDF0EA 网格底、46% 白玻璃侧栏、signal-yellow 主按钮、20–24px 白玻璃卡片、cyan/teal/orange 状态、Bahnschrift 标题）；`styles.css` 末尾 V5 motion token 120/240/420/640ms + 入场/括角/进度/数字/状态/日志/抽屉/弹窗/Toast/信号柱/刻度环；旧 skeleton 扫光改无扫光 opacity pulse；`prefers-reduced-motion` 降级。现有 AgentLink Logo 原样保留。
- 真实 updater **0.2.12 → 0.2.13 通过**；已安装 CDP、设置页更新 UI、预检、单实例通过（`verify-update-ui` 曾经单次 click 重试超时，单独重跑通过）；全量 10/10 test files passed；7 个 Edge UI 脚本全过（新增 `studio-motion-ui`）。
- 期间修复：`web-server.mjs` 静态白名单加 `/theme-v5.css`；`markViewMotion` 在连续 render 中保留入场类，否则 `loadProject` 第二次 render 会清掉动画。详见 [motion-v5.md](motion-v5.md)。

## 18. 0.2.14：OVERLINK V5 正式界面完整迁移（两页 V5 + 白底应用图标）

- 产物：`dist/AgentLink-Studio-0.2.14-win-x64-tauri-setup.exe`，**42,686,874 bytes**，SHA-256 **27fc9fec545a4e6b38220adba124c3f2b04c4d4f84f62d70105fd7c670d99c33**；manifest `0.2.14`。release exe SHA-256 `180711edd940cdf1911a39ffb7edc2f0bbd97f6cc7b9ed4c2251e768961c0016`。
- 内容：正式 renderer 直接采用 V5 index.html/styles.css 的页面结构与组件；只保留「协同总览」「项目工作台」两页（按用户要求移除动效实验/视觉规范两个演示页）；接真实 Hub 项目/包/成员/运行流；V5 Canvas、reveal、hover 括角、运行抽屉 logIn、reduced-motion。侧栏图标换成 `studio/assets/icon.png` 白底应用图标（40px、无底板）；V5 AGENTLINK 字标保留。
- 真实 updater **0.2.13 → 0.2.14 通过**（最终重建件：安装后 exe ProductVersion 与注册表 DisplayVersion = 0.2.14）；更新设置 UI、已安装 CDP、预检、单实例通过；全量 10/10 test files；7 个真实 Edge UI 回归全通过（含 `studio-motion-ui` 的两页 V5 断言、白底 icon / 无多余导航断言）。
- 坑：Win 上 `CARGO_TARGET_DIR` 在 DSH workspace 内带 Low integrity ACL 时，Tauri build 复制 node.exe/runtime 会 `os error 5`；本版在 `%TEMP%` 新 target 构建成功（增量 rebuild 前先删 `release\node.exe` + `release\runtime`）。另：验证器依赖页面 `<title>` 精确为 `AgentLink Studio`，异视图标题曾导致 verify-update-ui 超时，已固定并重跑通过。
- 详细迁移记录见 [motion-v5.md](motion-v5.md)。
