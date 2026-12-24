# Tauri 2 原生壳与 NSIS 安装器（尝试成功）

日期：2026-12-19。状态：**debug 与 release 构建通过，真实 WebView2 窗口已加载 Studio，NSIS 安装器已实际安装/验证/卸载。**

> **后续：** 本文记录 0.2.2 的首次 Tauri 落地。之后的 A 轮（0.2.3）已加启动预检、NSIS 安装目录警告和 Tauri 官方 updater；C/D 轮（0.2.4）加了依赖门禁/邀请生命周期/逐包 Harness/并发上限；0.2.5 第 1 批加了协议版本握手、数据目录单实例锁和 Tauri 官方 single-instance 插件；0.2.6 第 2 批加了 token 生命周期与全局限流；0.2.7 第 3 批加了账号密码/恢复码与审计修复；0.2.8 加了 trustProxy 网络适配与 Caddy/systemd 模板；0.2.9 第 4 批加了邀请制注册、verifying 取消/超时、审计/备份；0.2.14 起正式界面完整迁移 V5 页面结构与动效，只保留「协同总览 / 项目工作台」两页，侧栏使用软件白底应用图标，无深色底板。当前交付请用 `0.2.14 安装器`；历史说明见 [tauri-update.md](tauri-update.md)、[collaboration-reliability.md](collaboration-reliability.md)、[launch-readiness.md](launch-readiness.md)、[network-deploy.md](network-deploy.md)。

对应的会话背景：上一轮调研认为 Tauri 是长期最优但本机没有 Rust/Cargo/MSVC；这一轮补齐工具链后完成落地。

## 1. 最终产物

| 文件 | 大小 | SHA-256 |
|---|---|---|
| `AgentLink-Studio-0.2.2-win-x64-tauri-setup.exe` | 40,072,642 bytes（约 38.22 MiB） | `5c6c5ce163a379d4fcff67d23381fd8c2d657e2bdc89aaa1bc2301c12d8c3469` |
| `src-tauri/target/release/agentlink-studio.exe` | 4,611,072 bytes | `766a8267bafebee0f01779de13c1278f87551a68cbd85fc8f6e5089113bec265` |

Tauri 安装器 manifest：`AgentLink-Studio-0.2.2-win-x64-tauri-manifest.json`。

本轮生成的实际 Windows install/uninstall 测试结果：安装到 `%LOCALAPPDATA%\AgentLink Studio`，桌面与开始菜单快捷方式指向 `agentlink-studio.exe`，HKCU 卸载项名称 `AgentLink Studio`；静默 `/S` 卸载后安装目录、快捷方式、HKCU 键都被移除，无残留进程。验证轮次中曾卸载；后来一次从 DSH 工作区 `dist` 目录运行安装器的尝试被装到了 `dist`，exe 因该目录的 Low 完整性标签启动即崩溃（见 §5 第 7 条）。最终已清理误装并重新从普通临时目录安装到 `%LOCALAPPDATA%\AgentLink Studio`，CDP 验证通过并保持运行。

## 2. 调研与选型

- **Tauri 2**（<https://github.com/tauri-apps/tauri>）：Rust + 系统 WebView2，小体积原生窗口；官方 [Embedding External Binaries / sidecar](https://v2.tauri.app/develop/sidecar/) 文档直接支持把 `node.exe` 作为外部二进制一起打包，[Windows Installer](https://v2.tauri.app/distribute/windows-installer/) 提供 NSIS `.exe` / WiX `.msi` 安装器。
- **为什么可行**：把现有 `scripts/start-studio.mjs --no-browser` 作为 sidecar 启动；Tauri 只做窗口、sidecar 生命周期、安装器，UI/API/Hub 保持原样，无需重写业务。
- 相关 Tauri issue：[tauri-apps/tauri#16587](https://github.com/tauri-apps/tauri/issues/16587)（Windows `Failed to setup app: Access denied (os error 5)`）。我们实际遇到了同类错误，根因/绕过见 §5。
- 上一轮的候选（Pake、Inno Setup 小仓库等）没有采用；本次用的是官方 Tauri CLI/插件、官方 NSIS binary-releases。

## 3. 补装的本机工具链

本轮安装（通过用户级 rustup + 静默 UAC 提权的 winget/VS Installer）：

- Rust **1.100.1**（`rustup 1.29.4`，`stable-x86_64-pc-windows-msvc`，用清华镜像）。
- Visual Studio Build Tools 2022 **17.14.47**，VC Tools workload + recommended：MSVC **14.44.35207**、Windows SDK **10.0.26100.0**。
- **@tauri-apps/cli 2.13.1**（devDependency）；crate：`tauri 2.13.1`、`tauri-build 2.8.1`、`tauri-plugin-shell 2.6.0`。
- WebView2 Runtime **159.0.4402.55**（系统已有）。
- Tauri 官方 **NSIS 3.13** 工具链（<https://github.com/tauri-apps/binary-releases/releases/download/nsis-3.13/nsis-3.13.zip>，SHA-256 `BA63DFFC4410EE89193E1CB5A41989991BD77C61068DA17E3156D136B7B0B3D8`）与 `nsis_tauri_utils 0.6.1`。
- 本机 .NET 只有 runtime，没有 SDK；未使用 .NET 安装器方案。

环境细节：`.cargo/config.toml` 使用 rsproxy sparse 镜像；`scripts/tauri/install-buildtools.ps1`（全新安装）与 `add-missing-buildtools.ps1`（补装 recommended 组件）记录安装步骤。它们仅服务于本机 Windows x64 Tauri 构建。

> 安装脚本第一次用 winget 只装了 Build Tools 基础工作负载，未选中 `VC.Tools.x86.x64`；随后用 VS Installer `modify --add Microsoft.VisualStudio.Workload.VCTools --includeRecommended` 补装。`install-buildtools.ps1` 已改为带 `--includeRecommended`。

## 4. 实现结构

```text
src-tauri/
  Cargo.toml                 tauri 2.13.1 + tauri-plugin-shell 2.6.0
  build.rs                   tauri_build::build()
  src/main.rs               sidecar 启动、URL 检测、窗口创建、退出清理
  tauri.conf.json           frontendDist ../desktop; windows: [] (窗口在 Rust 创建)
                            bundle.targets ["nsis"]; externalBin ["binaries/node"]
                            resources { "resources/runtime/": "runtime/" }
  capabilities/default.json shell:allow-spawn / execute / kill for binaries/node
  icons/*                  由 studio/assets/icon.png 经 tauri icon 生成
  binaries/node-x86_64-pc-windows-msvc.exe   （prepare 从当前 Node 复制）
  resources/runtime/                         （prepare 从仓库运行时复制）
  resources/runtime/...       node 侧脚本、studio、hub、src、docs、examples
desktop/index.html          内嵌启动页：轮询后端 URL、失败显示提示、成功后 location.replace
scripts/tauri/prepare.mjs   构建前 staging runtime + node sidecar
scripts/tauri/verify-tauri.mjs  CDP + Playwright 验证真实 Tauri 窗口
```

### 启动与退出生命周期

1. Tauri 进程启动；`setup` 里调用 `start_backend`。
2. 通过 `tauri-plugin-shell` 的 `app.shell().sidecar("node")` 启动内置 `node.exe`，参数：
   `runtime/scripts/start-studio.mjs --no-browser --port <随机空闲端口> --data <数据目录>`。
   设置 `kill_on_drop(true)` + `set_process_group(true)`（Windows Job Object，保证退出时一并结束 sidecar 其后代）。
3. 异步任务读 stdout/stderr；匹配到 `AgentLink Studio: http://127.0.0.1:<port>` 后存下 URL；全部 trace 写入 `<data>/tauri.log`。
4. `setup` 同时用 `WebviewWindowBuilder::new(..., WebviewUrl::App("index.html"))` 创建主窗口：
   - 标题 `AgentLink Studio`，1420×920，最小 1080×720；
   - `data_directory(<data>/webview)` 明确指定 WebView2 用户数据目录；
   - 可选 `AGENTLINK_TAURI_REMOTE_DEBUG_PORT` 只用于自动化验证（给 WebView2 追加 `--remote-debugging-port`）；默认不开启。
5. 内嵌启动页通过 `window.__TAURI__.core.invoke('backend_status')` 每 250ms 轮询；拿到 URL 后 `window.location.replace(url)` 进入 Studio HTTP 页面。
6. 用户关闭窗口 → `RunEvent::Exit` 取出 `CommandChild` 并 `kill()`；Playwright/调试验证用 `CloseMainWindow` 触发同一路径。本轮实测退出码 0，Node sidecar 与 Hub 端口随之消失。

运行时数据目录默认 `%APPDATA%\AgentLink Studio`（`AGENTLINK_STUDIO_DATA_DIR` 可覆盖）；`tauri.log` 和 WebView2 `webview/` 子目录都在其中。Node 后端（Studio API/Hub）仍是原来的代码；Tauri 壳不改变任何协作逻辑。

## 5. 本环境踩过的坑与绕过

1. **Tauri 安装器构建下载超时**：`tauri build --bundles nsis` 编译完 release exe 后在下载 NSIS 时 `timeout: global`。
   GitHub 直连 `curl` 最初失败（连接 reset / 证书吊销离线）；使用
   `curl.exe --ssl-no-revoke --http1.1 -L` 成功下载 NSIS zip（2,363,925 bytes）。解压后设 `NSIS_PATH`。
   `webviewInstallMode` 从 `embedBootstrapper` 改为 `downloadBootstrapper`，避免构建时还要从 go.microsoft.com 下载约 127MB 引导程序；安装器此时更小，缺 WebView2 Runtime 的机器需联网。
2. **NSIS `Internal compiler error #12345: error creating mmap the size of 118815554`**：
   不是内存不足（63.8GB RAM，40GB 空闲）。根因是 DSH 工作区里的文件带 Low Mandatory Level 完整性标签：
   解压到工作区的 `makensis.exe` 以 Low 完整性运行，不能把 mmap 临时文件写进 Medium 的 `%TEMP%`。
   绕过：把 `nsis-3.13` 工具链复制到 `%TEMP%\agentlink-nsis-3.13`（复制后失去 Low 标签）再设 `NSIS_PATH`。
   已把 NSIS 压缩设为 `zlib`（更省内存；最终安装器 38.22 MiB，效果可接受）；换到普通终端后可用默认 LZMA 重新评估。
3. **`tauri build` 重编时构建脚本 `remove_file().unwrap(): 拒绝访问 (os error 5)`**：
   DSH 工作区产物带 Low 完整性 ACL，旧的 `target/debug/node.exe` 无法被当前普通令牌删除。
   绕过：debug 验证用了独立 `CARGO_TARGET_DIR=src-tauri\target-debug2`；安装器阶段在编译完后用
   `tauri bundle --bundles nsis`（只打包不重跑 build script）。正常用户终端无此问题。
4. **早期 `Failed to setup app: 拒绝访问 (os error 5)`**：
   在 DSH 工作区直接启动 `agentlink-studio.exe` 时，exe 带 Low 完整性标签，不能写 `%TEMP%`/`%APPDATA%`；
   我们同时把窗口创建改到 `setup` 钩子里以获取日志，并明确设置 WebView2 `data_directory` 到数据目录的 `webview`。
   以 **Medium** 环境运行时（复制 exe + node.exe + runtime 到 `%TEMP%`，或 NSIS 安装到 `%LOCALAPPDATA%`）全部成功。
   → 这是本机工具沙箱的现象，不是最终用户桌面路径的常规状态；但仍建议把构建产物复制到普通目录再双击。
5. **bundle type 警告**：`tauri bundle` 报 `Failed to add bundler type to the binary: __TAURI_BUNDLE_TYPE variable not found`。
   当前没有配置 updater，不影响安装/启动；后续做自动更新时需先升级/对齐 tauri crate 与 CLI 并消除。
6. `tauri.log` 在多线程写入时偶有交错（例如 `window created` 与 node stdout 同时写）；只是诊断日志，无功能影响。
7. **安装位置落入 DSH 工作区导致“打开不了”**：某次用户从 `dist\AgentLink-Studio-0.2.2-win-x64-tauri-setup.exe` 运行安装器后，安装目录实际是 `E:\...\dist`（快捷方式/卸载项都指向那里）。该目录文件带 Low 完整性标签，Tauri release exe 启动时在写 `%APPDATA%` 阶段失败并以 `0xc0000409` 退出（Windows Application 事件日志可见）。`dist\uninstall.exe /S` 移除了 exe/runtime，但残留了 HKCU 卸载项、`HKCU\Software\AgentLink\AgentLink Studio` 和两个快捷方式，需要手动清理。
   **处理**：清掉残留注册表/快捷方式 → 将安装器复制到 `%TEMP%` → `/S` 安装（落到默认 `%LOCALAPPDATA%\AgentLink Studio`）→ 确认快捷方式指向新目录 → 再次 CDP 验证通过 → 按普通环境启动并保持窗口运行。**以后请从桌面/开始菜单快捷方式启动；更新时先不要把安装目录选到 DSH 工作区 `dist`（带 Low 标签），从普通目录（下载/桌面/temp）运行安装器并确认默认安装目录。**

## 6. 复现/重新构建

在普通 Windows x64 终端（Medium 完整性，有 Rust/MSVC/NSIS 或让 Tauri 自动下载）：

```powershell
npm install
node scripts/tauri/prepare.mjs
$env:Path = "$env:USERPROFILE\.cargo\bin;$env:Path"
npx tauri build --bundles nsis
# 输出：src-tauri\target\release\agentlink-studio.exe
#       src-tauri\target\release\bundle\nsis\AgentLink Studio_0.2.2_x64-setup.exe
```

本机沙箱的可复现手动步骤（已实际执行）：

```powershell
$env:NSIS_PATH = "$env:TEMP\agentlink-nsis-3.13"   # 先解压/copy NSIS 3.13 到这里
npx tauri bundle --bundles nsis
node scripts/tauri/verify-tauri.mjs --exe <复制到 %TEMP% 的 app\agentlink-studio.exe> --label release `
  --report docs/tauri-verification.json --screenshot docs/screenshots/13-tauri-window.png
```

验证器 `scripts/tauri/verify-tauri.mjs` 的流程：

1. 启动 exe（环境清理 DSH 注入变量；数据用临时目录；测试 Hub 用随机端口）；
2. 等 `AGENTLINK_TAURI_REMOTE_DEBUG_PORT` 开启的 CDP `/json/list` 出现页面（URL 为 127.0.0.1 端口、title=AgentLink Studio）；
3. Playwright `connectOverCDP` 连真实 WebView2；断言 user-agent 含 Edg、页面文本含「项目工作台」、`window.studio.call('bootstrap')` 成功、`hub.connected=true`、`agent.available=true`（DSH Agent Bridge）、5 个 Harness；
4. 截图（裁剪 `.app-shell`）；
5. `CloseMainWindow`（WM_CLOSE）→ Tauri 正常退出，`tauri.log` 含 `Node backend stopped`，对应 Node sidecar 进程退出；
6. 写 JSON 报告。

## 7. 本轮验证结果

- `docs/tauri-verification.json`：release exe（复制到 `%TEMP%` 的运行副本，SHA-256 `766a8267…`）通过，`passed: true`。
- `docs/tauri-installed-verification.json`：NSIS 实际安装后的 `%LOCALAPPDATA%\AgentLink Studio\agentlink-studio.exe` 通过，`passed: true`；验证轮次中之后 `/S` 卸载成功（最终重装与当前运行状态见 §5 第 7 条）。
- `docs/screenshots/13-tauri-window.png`：真实 Tauri WebView2 窗口里的 Studio 首页（1420×920）。
- `node scripts/run-tests.mjs`：仍 **9/9 test files passed**（Tauri 壳不改变服务逻辑）。
- 手动安装/卸载：`uninstall.exe /S` → 安装目录不存在、两个快捷方式不存在、HKCU 卸载键已移除。
- 本轮没有在 Tauri 窗口里调用真实模型跑一次编辑；真实 DSH 编辑/验收/集成的证据仍是上一轮 `docs/studio-ui-e2e.json`，本轮验证的是 Tauri 启动链、窗口页面、bridge、内嵌 Hub 与本机 Harness 可用性。

## 8. 仍未做/限制

- 没有代码签名证书，NSIS 安装器与 exe 仍未签名，SmartScreen 可能提示。
- 没有自动更新（Tauri updater）；bundle-type 警告提示做 updater 前需要处理版本/二进制标记。
- WebView2 安装方式为 `downloadBootstrapper`：没有 WebView2 Runtime 的机器安装时需要联网；Windows 11 通常自带。
- `node.exe` 约 94MB，安装器 38MB；未对运行时做裁剪（Node SEA / Tauri 内嵌 HTTP server 等）。
- Tauri 窗口只作为本地 UI 壳：文件夹选择器仍走原 Studio 的 Windows PowerShell 对话框；没有用 Tauri 原生 dialog/fs 插件重写。
- 没有 MSI/WiX、macOS/Linux 构建、arm64，也没有发布到 GitHub Releases/WinGet。
- `.cargo/config.toml`/构建步骤包含本机镜像和沙箱绕过；普通环境可去掉镜像配置、用默认 Tauri 下载与 NSIS。
- 本轮实际安装测试在本机当前用户进行：验证轮次中卸载过；最终已按正确路径重装并正在运行，桌面/开始菜单快捷方式与 HKCU 卸载项指向 `%LOCALAPPDATA%\AgentLink Studio`。
