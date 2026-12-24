# OVERLINK V5 正式界面迁移记录（0.2.14）

这一版不是给旧 Studio 换色，而是把 `design/overlink-concept/v5/index.html` 的页面结构、`styles.css` 的组件系统，以及 Canvas / 动效接进真实客户端，再由真实 Hub / Studio 数据驱动。

## 生产界面结构

侧栏只保留两个正式入口；V5 设计稿里的“动效实验 / 视觉规范”两个演示页按用户要求移除（导航、快捷指令、DOM 和对应 JS 均删除）：

1. **协同总览**：V5 Hero + `#link-canvas` 链路场、指标轨、项目档案卡、筛选与传输记录。
2. **项目工作台**：V5 项目档案头、本地上传源 uplink、四列任务看板（待认领 / 进行中 / 待验收 / 已集成）、项目动态、任务卡。
3. **快捷指令**：Ctrl+K 调出 V5 command palette，搜索“项目工作台”可真实进入项目；其余指令为上传、加入、设置。
4. **全局层**：V5 顶栏、侧栏 LINK STATUS 遥测、`#aether-canvas` 全屏背景与 `#aether-fx` 前景线、Toast、模态框、运行抽屉。

## 文件与实现

- `studio/renderer/index.html`：直接采用 V5 的页面骨架与 inline SVG sprite；`<title>` 固定为 `AgentLink Studio`，供 Tauri CDP / 单实例 / 更新验证器识别。
- `studio/renderer/styles.css`：采用 V5 完整样式表作为唯一基础样式（旧 `theme-v5.css` 补丁已删除）。
- `studio/renderer/product.css`：生产兼容补充层：白底应用图标尺寸、旧表单/成员/Scope 编辑器等组件的 V5 表面样式。
- `studio/renderer/app.js`：以旧生产业务逻辑为底，重写总览/项目看板/运行抽屉/模态包装；接上 V5 两份 Canvas（aether、link field）及 reveal / hover / flicker；真实 API 全部保留。已移除旧 `motionView*`、`motionSignalMeter` 等中间动效层与两套演示页脚本。
- `studio/web-server.mjs`：静态白名单新增 `/product.css`，移除旧 `/theme-v5.css`。

### 图标

侧栏 brand mark 最终使用 **软件自带的白色圆角蓝绿双环应用图标** `studio/assets/icon.png`（与桌面快捷方式、任务栏同一个 256×256 图标）。`<img src="./icon.png" width="40" height="40">` 直接放在 V5 浅色侧栏，不加底板；保留 V5 的 `AGENTLINK / STUDIO / OVERLINK` 字标、V5 侧栏布局。旧蓝紫渐变双链环 SVG 标已从页面移除。

### 真实数据映射

- 总览：`bootstrap.projects` 的真实角色/成员数/工作包数/各状态数量映射到 V5 `project-card`、`stat-rail`、`transmission log`；`owned` / `active` 筛选为真实过滤。
- 工作台：`getProject` 的 revision、members、packages、events、localOrigin 映射到 `ws-head`、`uplink`、`task-card`、`ws-log-items`；`idle/claimed/submitted/integrated` 映射到 V5 的四条 lane。
- 任务卡保留真实操作 hook：`run-task`、`view-run`、`cancel-task`、`retry-task`、`release-task`、`integrate`、`edit-package`；所有角色权限、依赖阻塞与包/成员弹窗沿用生产逻辑。
- 运行抽屉：真实 `state.runs` 的日志、状态、阶段、changedFiles、checks、workspace 等渲染为 V5 execution stream（`.drawer-layer.open .run-drawer`）。新日志用 V5 `log-line is-new` / `logIn`。
- 模态框：现有邀请成员（角色矩阵）、项目上传/加入、包范围编辑器、设置/账号安全/更新等全部复用真实处理逻辑，外观嵌套在 V5 `modal-shell` 中。

### 视觉与动效

- V5 骨白底 `#EDF0EA`、白色玻璃表面、signal yellow 主按钮、cyan / deep teal / orange 状态、Bahnschrift display 字体；V5 的圆角、边框、标签、卡片、抽屉、弹窗样式。
- `revealUp`（`.view.is-active .reveal`）、`lineRise` Hero 标题、项目卡 hover 四角 signal-yellow 括角、进度条 `growX`、`viewSwitch` / `switch-flicker` 切换闪动。
- Canvas：`aether-canvas` 全屏量化链路背景、`aether-fx` 前景刻度/数据包、hero `link-canvas` 指针链路场（由 `drawAether` / `drawField` 驱动，遵循 `state.reduced`）。
- 运行日志、任务状态新卡 `cardLand`、范围/芯片闪烁、toast 入退场、模态/抽屉 420ms 面板过渡均沿用 V5 keyframes。
- `prefers-reduced-motion: reduce`：JS `state.reduced`、`body[data-motion="reduce"]` 与 CSS media 三重降级；不设手动开关（原设计稿的“减弱动态”开关在已移除的动效实验页里）。

## 验证

- `scripts/studio-motion-ui.mjs` → **MOTION UI CHECK PASSED**；报告 `studio-motion-ui.json`
  - 只有 2 个 `.nav-item`：`协同总览`、`项目工作台`；`#view-motion/#view-system` 数量为 0，页面文本不再包含“动效实验/视觉规范”。
  - `.brand-mark` 40px、`background-image: none`、无底板；`img[src="./icon.png"]` 自然宽度 256；旧 logo SVG rect 数为 0。
  - 总览 3 张真实项目卡、`[data-stat="projects"]=03`、V5 `revealUp/lineRise`、`aetherWidth=1420`、`linkFieldWidth=570`。
  - hover 括角；Ctrl+K 搜“项目工作台”真实进入 workspace；真实看板四列、2 个包；真实 run 打开 V5 抽屉，新日志 `animationName=logIn`；reduced-motion 页面 `body.dataset.motion=reduce` 且 reveal 动画为 none。
- 全量 `node scripts/run-tests.mjs` → **10/10 test files passed**。
- 7 个真实 Edge UI 回归全部通过：harness / collab / account / reliability / lifecycle / roles / motion（脚本 `studio-motion-ui.mjs` 已改为两页 V5 断言）。
- 最终安装器：`dist/AgentLink-Studio-0.2.14-win-x64-tauri-setup.exe`，**42,686,874 bytes**，SHA-256 **27fc9fec545a4e6b38220adba124c3f2b04c4d4f84f62d70105fd7c670d99c33**；releaseExe SHA-256 `180711edd940cdf1911a39ffb7edc2f0bbd97f6cc7b9ed4c2251e768961c0016`（6,391,808 bytes）。
- 真实 updater **0.2.13 → 0.2.14** 通过（旧进程正常退出、NSIS 安装、安装后 exe ProductVersion 与注册表 DisplayVersion 均为 0.2.14）；设置页更新 UI、已安装 CDP、启动预检、单实例通过。期间发现并修复：页面标题必须固定为 `AgentLink Studio`（否则 CDP 验证器无法识别页面）。
- 截图：[20-v5-overview.png](screenshots/20-v5-overview.png)、[20-v5-workspace.png](screenshots/20-v5-workspace.png)、[20-v5-run-drawer.png](screenshots/20-v5-run-drawer.png)。

## 未做

- True OS 级验收沙箱、Authenticode 代码签名、公网 HTTPS 更新通道等仍同此前边界（见 Tauri/launch-readiness 文档）。
- 动效实验 / 视觉规范仅为设计稿演示页，已按用户要求从生产 UI 移除；它们的 V5 样式能力仍被总览、工作台、弹窗和抽屉使用。
- 0.2.13 是中途只换主题/动效层的构建，不是最终交付；以 0.2.14 为准。
