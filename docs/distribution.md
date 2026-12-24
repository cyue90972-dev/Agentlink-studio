# 产品化与 Windows 分发（0.2.2）

日期：2026-12-18 ～ 2026-12-19。对应验证：`distribution-verification.json`。

> **后续更新（2026-12-19）：Tauri 2 尝试已成功。** 本轮记录的是补装 Rust + MSVC 之前做出的便携 ZIP 方案；紧接的下一轮已补齐工具链，生成并实际验证了 **Tauri NSIS 安装器**（`dist/AgentLink-Studio-0.2.2-win-x64-tauri-setup.exe`），现在优先推荐使用该安装器。实现、踩坑、验证与限制见 [tauri.md](tauri.md)。下文保留上一轮的过程与理由作为历史记录；其中“本轮没采用 Tauri / 本机无 Rust”等为当时状态。

## 1. GitHub 调研与选型

| 候选 | GitHub / 官方文档 | 结论 |
|---|---|---|
| **Tauri 2** | <https://github.com/tauri-apps/tauri>（约 114k★，Rust）；官方 sidecar 文档 <https://v2.tauri.app/develop/sidecar/>；Windows 安装器文档 <https://v2.tauri.app/distribute/windows-installer/> | 长期最合适：可把 `node.exe scripts/start-studio.mjs --no-browser` 作为 sidecar，Windows 用 NSIS/WiX 生成安装器，WebView2 承载 UI。**本轮没采用**：本机 `rustc/cargo` 未安装，安装 Rust 工具链 + 配置 sidecar/权限/打包属于单独一轮；不是当前能立刻验证的分发。 |
| **Pake** | <https://github.com/tw93/Pake>（约 64.6k★） | 基于 Tauri 的网页打包器，适合“URL → 桌面窗口”，但我们还需要本地 Node sidecar、Hub、自动更新/安装器；仍要 Rust 与定制。仅作参考。 |
| **Inno Setup 相关开源仓库** | 例如 LocalMaqagr（2★）、Pinchy_Env_installer（2★）、xan105/node-innosetup（0★） | GitHub 查询“windows installer inno setup node”结果很少且维护/星标低；Inno Setup 本体成熟，但本机没有 `iscc`。不引入这些第三方包装。 |
| **WinGet / Microsoft Store / MSIX** | 平台分发通道 | 以后可做 WinGet manifest、签名 MSIX；本轮没有证书和 CI，不强行上架。 |
| **自制 Node 单文件（pkg/SEA）** | Node 官方 SEA 等 | 可能减小体积，但需 postject/签名，Edge app-mode 仍需系统 Edge；当前打包的 Node runtime 已可接受（ZIP 约 38 MB），不增加复杂度。 |

已核实本机工具链：无 Rust/Cargo、无 Go、无 .NET SDK（只有 .NET 8 runtime）、无 NSIS/ISCC。当前最可靠、可测试的交付是：

> **自带 Node 24 运行时的 Windows 便携 ZIP + 无管理员 PowerShell 安装/卸载 + VBS 隐藏启动器 + Edge app 窗口。**

没有直接复制上述开源仓库的代码；只借鉴了“sidecar 进程 + WebView 安装器 + sidecar 权限声明”的产品结构，以 CLI 脚本实现当前后端。

## 2. 产物

```text
dist/
  AgentLink-Studio-0.2.2-win-x64/
    Install AgentLink Studio.cmd
    Install-AgentLinkStudio.ps1
    Uninstall AgentLink Studio.cmd
    Uninstall-AgentLinkStudio.ps1
    README-DISTRIBUTION.txt
    VERSION.txt
    app/
      node.exe                          # Node.js v24.22.0，随包携带（约 89.5 MiB）
      studio/ hub/ src/ scripts/ ...    # Studio 本地服务、Hub、旧 CLI/DSH 适配
      docs/ examples/ ...               # 文档 + 演示项目
      Start AgentLink Studio.vbs        # 主启动入口（隐藏控制台）
      Start AgentLink Studio (debug).cmd
      THIRD-PARTY-NOTICES.md
  AgentLink-Studio-0.2.2-win-x64.zip   # 约 38.1 MB
  AgentLink-Studio-0.2.2-win-x64-manifest.json
```

`node scripts/build-distribution.mjs`（或 `npm run dist:build`）重新生成；构建前会清理旧 stage/zip。manifest 包含版本、内置 Node 版本、文件数、字节数、zip SHA-256。

**当前产物**：ZIP 约 38.1 MB、解压约 97.3 MB（约 260 个文件），内置 Node v24.22.0。**具体字节数与 SHA-256 以 `dist/` 根目录下的 `AgentLink-Studio-0.2.2-win-x64-manifest.json` 和 `docs/distribution-verification.json` 为准**。

> 这两个 JSON 验证文件放在 ZIP 外面：ZIP 的 SHA 无法写进 ZIP 自己的文档（会循环改变哈希）。ZIP 内的 `app/docs/` 不包含 `distribution-verification.json`；发布时请把外面的 manifest 与哈希一起贴到 release notes。每次文档/代码修改后需要重新运行 `node scripts/build-distribution.mjs` 与 `node scripts/verify-distribution.mjs`。

## 3. 用户流程

### 便携使用
解压 ZIP → 双击 `AgentLink-Studio-0.2.2-win-x64\app\Start AgentLink Studio.vbs`。它会用自带 Node 启动 Studio 本地服务，然后打开 Edge 应用窗口。首次启动 Hub 自动在 `127.0.0.1:8787` 起；Studio 服务默认 `127.0.0.1:8790`。

### 安装（当前用户，无需管理员）
双击 `Install AgentLink Studio.cmd`（内部运行 Windows PowerShell 的 `Install-AgentLinkStudio.ps1`）：

1. 将 `app` 复制到 `%LOCALAPPDATA%\Programs\AgentLink Studio\app`；
2. 把卸载脚本/卸载 CMD 复制到安装目录；
3. 在桌面和「开始菜单 → 程序」创建 `AgentLink Studio.lnk`：
   - 目标：`C:\Windows\System32\wscript.exe`
   - 参数：`"<安装目录>\app\Start AgentLink Studio.vbs"`
   - 图标：`app\studio\assets\icon.ico`
4. 写入 `HKCU\Software\Microsoft\Windows\CurrentVersion\Uninstall\AgentLinkStudio`（名称/版本/InstallLocation/UninstallString/DisplayIcon/NoModify/NoRepair）→ 设置 → 应用 里可见并可卸载。

### 卸载
Windows 设置 → 应用 → AgentLink Studio，或安装目录的 `Uninstall AgentLink Studio.cmd`。

- 默认**保留** `%APPDATA%\AgentLink Studio` 中的 Studio 配置、`runs/`、工作副本等用户数据。
- 卸载器先尽力停止从该安装目录启动的隐藏 Node 服务，再移除快捷方式、HKCU 卸载项和安装目录。
- 若要同时清数据：`powershell.exe -File Uninstall-AgentLinkStudio.ps1 -InstallDir "<目录>" -PurgeData`（只删默认数据目录 `%APPDATA%\AgentLink Studio`）。

### 更新
重新下载新版本 ZIP → 再运行一次 `Install AgentLink Studio.cmd`。安装器会替换 `app`，但保留 `%APPDATA%\AgentLink Studio` 用户数据。尚无自动更新/增量更新。

### 环境检查
```powershell
cd <安装目录>\app
.\node.exe scripts\studio-doctor.mjs
```
检查 Windows / Node / Git / Edge / 数据目录可写，列出 5 个 Harness 的检测状态与登录提示。`Start AgentLink Studio (debug).cmd` 可看到启动日志（普通用户路径用 VBS 隐藏控制台）。

## 4. 必需项与限制

- **安装体积**：ZIP 38 MB，展开 97 MB（Node runtime 占 94 MB）。这是为无需用户另装 Node 的取舍；Tauri 版本可显著减小。
- **Edge**：应用窗口依赖本机 Microsoft Edge（Windows 10/11 自带；没有 Edge 时 `start-studio` 回退默认浏览器而非应用窗口）。不打包 Edge/WebView2 Runtime。
- **Git**：实际使用项目、Hub Git 操作、demo 需要 Git for Windows；安装器不会自动装 Git。
- **Harness**：DSH Desktop + Agent Bridge，或已安装并登录的 Codex/Gemini/Qwen/Kimi CLI。Node 已自带；**不需要**用户自行安装 Node（开发机除外）。安装包没有内置任何模型账号/密钥。
- **无签名**：不是代码签名证书签名的安装包，SmartScreen 可能提示；无自动更新、无 MSIX、未上架 WinGet/Microsoft Store。
- **仅 Windows x64**：无 macOS/Linux 构建。Hub 服务代码可移植但当前打包仅 Windows。
- **无防火墙规则**：Studio/Hub 都默认绑 127.0.0.1。联网协作时由用户在 Settings 填可达 Hub 地址；公网 HTTPS 部署仍是下一阶段。
- **安装不包含测试/开发依赖**：dist 的 `app/scripts` 有脚本，但没有 `node_modules`（playwright-core）和 tests；要跑 UI 自动化需源码仓库 + `npm install`。

## 5. 验证（`node scripts/verify-distribution.mjs`）

全流程都在临时目录运行，**不改真实桌面/开始菜单/HKCU**：

1. 校验 ZIP 字节数与 SHA-256 与 manifest 一致；解压到临时目录。
2. 用 Windows PowerShell 5（`powershell.exe -File ...`）运行安装器到临时 `installed`；`-DesktopDir/-StartMenuDir` 指向临时目录，`-NoRegistry`；验证 `node.exe`、卸载器存在。
3. 通过 WScript.Shell 读取临时桌面 `.lnk`，确认 Target=`wscript.exe`、Arguments 指向已安装的 `Start AgentLink Studio.vbs`、图标=`icon.ico`。
4. 用安装后的内置 `node.exe` 运行 `scripts/studio-doctor.mjs`，exit 0，确认 Git/Edge/Node/Harness 检测。
5. 用内置 `node.exe` 启动安装后的 `start-studio.mjs --no-browser`，随机端口 + 临时数据目录；调用 `/api/studio/info`、`/api/studio/call bootstrap`，确认 `hub.connected=true`、`agent.available=true`（本机 DSH Bridge）。
6. 用 **wscript.exe → 已安装 VBS** 启动（环境变量 `AGENTLINK_STUDIO_NO_BROWSER=1` + 临时端口/数据），再确认 `/api/studio/info` 通；按端口找到 Node 服务并停止。
7. 运行安装目录的卸载器，断言安装目录和临时快捷方式被移除、用户数据仍保留。
8. 全部结果写入 `docs/distribution-verification.json`、`steps` 记录 8 个步骤，最新 `passed: true`。

安装/卸载器不写注册表的测试路径覆盖了快捷方式与卸载主流程；真实安装写入的 HKCU 卸载项格式已实现，但本轮未在真实 HKCU 做不可逆测试（避免改动用户系统；编写脚本时按 HKCU 用户权限，无需管理员）。

## 6. 发布流程（建议）

1. 改版本：`package.json`、`package-lock.json`、`hub/server.mjs`、`studio/web-server.mjs`、`studio/agent/acp-client.mjs`、`studio/agent/harnesses.mjs`（当前都 0.2.2）；更新文档版本。
2. 重跑：`node scripts/run-tests.mjs`、UI e2e（按需真实模型）、`studio-reliability-ui`、`studio-lifecycle-ui`、`studio-harness-ui`。
3. `node scripts/build-distribution.mjs` → 生成 dist 与 manifest。
4. `node scripts/verify-distribution.mjs`（Windows PowerShell 5；需要当前用户可执行 PowerShell COM/Start-Process；在 DSH 沙箱下需完整进程权限）。
5. 保存 manifest 与 `docs/distribution-verification.json`；发布 ZIP 时给出 SHA-256。
6. 下一步：给 `AgentLink Studio.cmd` 做数字签名（需代码签名证书）、Tauri/NSIS 安装器、自动更新与 WinGet manifest。

## 7. 本轮未做 / 后续

- Tauri sidecar + NSIS 安装器（需 Rust 工具链；当前已把后端做成可独立启动的 `node start-studio.mjs --no-browser`，可作 sidecar）。
- 代码签名、SmartScreen 治理、自动更新、增量更新、多语言安装界面。
- 安装器图形界面（当前为 PowerShell 控制台 + 一条 CMD）；HKCU 卸载项已在脚本中实现但未在真实系统做写入测试。
- Git/DSH 自动检测+一键安装引导（doctor 已提供）。
- 多架构（arm64）、macOS/Linux。
- 公网 Hub/TLS、两机连接联调（仍暂缓）。
