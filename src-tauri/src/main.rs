#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::fs::{self, OpenOptions};
use std::io::Write;
use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{Manager, RunEvent, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_shell::process::{CommandChild, CommandEvent};
use tauri_plugin_shell::ShellExt;
use tauri_plugin_updater::UpdaterExt;

#[derive(Default)]
struct BackendState {
    url: Mutex<Option<String>>,
    error: Mutex<Option<String>>,
    child: Mutex<Option<CommandChild>>,
}

#[derive(serde::Serialize)]
struct BackendStatus {
    url: Option<String>,
    error: Option<String>,
}

fn data_dir() -> PathBuf {
    if let Some(value) = std::env::var_os("AGENTLINK_STUDIO_DATA_DIR") {
        return PathBuf::from(value);
    }
    #[cfg(windows)]
    {
        return std::env::var_os("APPDATA")
            .map(PathBuf::from)
            .unwrap_or_default()
            .join("AgentLink Studio");
    }
    #[cfg(target_os = "macos")]
    {
        return std::env::var_os("HOME")
            .map(PathBuf::from)
            .unwrap_or_default()
            .join("Library")
            .join("Application Support")
            .join("AgentLink Studio");
    }
    #[cfg(all(not(windows), not(target_os = "macos")))]
    {
        if let Some(xdg) = std::env::var_os("XDG_DATA_HOME").filter(|v| !v.is_empty()) {
            return PathBuf::from(xdg).join("agentlink-studio");
        }
        return std::env::var_os("HOME")
            .map(PathBuf::from)
            .unwrap_or_default()
            .join(".local")
            .join("share")
            .join("agentlink-studio");
    }
}

fn default_install_dir_hint() -> String {
    #[cfg(windows)]
    {
        return std::env::var_os("LOCALAPPDATA")
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from("%LOCALAPPDATA%"))
            .join("AgentLink Studio")
            .display()
            .to_string();
    }
    #[cfg(target_os = "macos")]
    {
        return "/Applications/AgentLink Studio.app".to_string();
    }
    #[cfg(all(not(windows), not(target_os = "macos")))]
    {
        return "~/.local/bin (AppImage) or /usr/bin (deb)".to_string();
    }
}

#[cfg(windows)]
fn show_error_dialog(title: &str, message: &str) {
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::UI::WindowsAndMessaging::{MessageBoxW, MB_ICONERROR, MB_OK};
    let to_wide = |text: &str| OsStr::new(text).encode_wide().chain(std::iter::once(0)).collect::<Vec<u16>>();
    let text = to_wide(message);
    let caption = to_wide(title);
    unsafe {
        MessageBoxW(std::ptr::null_mut(), text.as_ptr(), caption.as_ptr(), MB_OK | MB_ICONERROR);
    }
}

#[cfg(not(windows))]
fn show_error_dialog(title: &str, message: &str) {
    eprintln!("{title}: {message}");
}

fn write_local_startup_error(message: &str) {
    if let Ok(exe) = std::env::current_exe() {
        let log = exe.with_file_name("agentlink-startup-error.log");
        let _ = fs::write(log, format!("{message}\n"));
    }
}

fn preflight_data_dir() -> Result<PathBuf, String> {
    let dir = data_dir();
    if dir.as_os_str().is_empty() {
        return Err("APPDATA / AGENTLINK_STUDIO_DATA_DIR is empty.".to_string());
    }
    fs::create_dir_all(&dir).map_err(|error| format!("create_dir_all({}) failed: {error}", dir.display()))?;
    let probe = dir.join(format!(".agentlink-write-test-{}", std::process::id()));
    fs::write(&probe, b"agentlink writable probe").map_err(|error| format!("write({}) failed: {error}", probe.display()))?;
    let _ = fs::remove_file(&probe);
    Ok(dir)
}

fn log_line(message: &str) {
    let dir = data_dir();
    let _ = fs::create_dir_all(&dir);
    if let Ok(mut file) = OpenOptions::new().create(true).append(true).open(dir.join("tauri.log")) {
        let secs = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
        let _ = writeln!(file, "[{secs}] {message}");
    }
}

fn runtime_candidates(app: &tauri::AppHandle) -> Vec<PathBuf> {
    let mut bases: Vec<PathBuf> = Vec::new();
    if let Ok(path) = app.path().resource_dir() {
        bases.push(path);
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(parent) = exe.parent() {
            bases.push(parent.to_path_buf());
        }
    }
    if let Ok(cwd) = std::env::current_dir() {
        bases.push(cwd);
    }
    // Helpful in `tauri dev`, where resources may not yet be copied next to the binary.
    bases.push(Path::new(env!("CARGO_MANIFEST_DIR")).to_path_buf());

    let mut candidates = Vec::new();
    for base in bases {
        for sub in ["runtime", "resources/runtime", "resources/resources/runtime", "src-tauri/resources/runtime"] {
            let candidate = base.join(sub);
            if candidate.join("scripts").join("start-studio.mjs").is_file() {
                candidates.push(candidate);
            }
        }
    }
    candidates
}

fn start_backend(app: &tauri::AppHandle, state: &BackendState) -> Result<(), String> {
    let runtime = runtime_candidates(app)
        .into_iter()
        .next()
        .ok_or_else(|| "找不到随应用打包的 Node 运行时（runtime/scripts/start-studio.mjs）。".to_string())?;
    let script = runtime.join("scripts").join("start-studio.mjs");
    let data = data_dir();
    fs::create_dir_all(&data).map_err(|error| format!("无法创建数据目录 {}: {error}", data.display()))?;

    // Give Node a fresh localhost port so an already-running Edge-mode Studio does not conflict.
    let listener = TcpListener::bind("127.0.0.1:0").map_err(|error| format!("无法选择本地端口: {error}"))?;
    let port = listener.local_addr().map_err(|error| format!("无法读取本地端口: {error}"))?.port();
    drop(listener);

    log_line(&format!("starting Node backend: script={} data={} port={port}", script.display(), data.display()));
    let command = app
        .shell()
        .sidecar("node")
        .map_err(|error| format!("无法定位内置 Node sidecar: {error}"))?
        .arg(script.to_string_lossy().to_string())
        .arg("--no-browser")
        .arg("--port")
        .arg(port.to_string())
        .arg("--data")
        .arg(data.to_string_lossy().to_string())
        .set_process_group(true)
        .kill_on_drop(true);
    let (mut rx, child) = command.spawn().map_err(|error| format!("无法启动内置 Node: {error}"))?;
    *state.child.lock().unwrap() = Some(child);

    let app_handle = app.clone();
    tauri::async_runtime::spawn(async move {
        let mut stderr_tail = String::new();
        let mut got_url = false;
        while let Some(event) = rx.recv().await {
            match event {
                CommandEvent::Stdout(line) => {
                    let text = String::from_utf8_lossy(&line).to_string();
                    log_line(&format!("[node] {}", text.trim_end()));
                    for part in text.lines() {
                        if let Some(rest) = part.strip_prefix("AgentLink Studio: ") {
                            let url = rest.trim().to_string();
                            got_url = true;
                            let state = app_handle.state::<BackendState>();
                            *state.url.lock().unwrap() = Some(url);
                        }
                    }
                }
                CommandEvent::Stderr(line) => {
                    let text = String::from_utf8_lossy(&line).to_string();
                    log_line(&format!("[node:stderr] {}", text.trim_end()));
                    if stderr_tail.len() < 3500 {
                        stderr_tail.push_str(&text);
                    }
                }
                CommandEvent::Error(error) => {
                    log_line(&format!("[node:error] {error}"));
                    if stderr_tail.len() < 3500 {
                        stderr_tail.push_str(&error);
                    }
                }
                CommandEvent::Terminated(payload) => {
                    log_line(&format!("[node] terminated: {payload:?}"));
                    let state = app_handle.state::<BackendState>();
                    state.child.lock().unwrap().take();
                    if !got_url {
                        *state.error.lock().unwrap() =
                            Some(format!("本机后端在就绪前退出（{payload:?}）。\n{stderr_tail}"));
                    }
                }
                _ => {}
            }
        }
    });
    Ok(())
}

#[tauri::command]
fn backend_status(state: tauri::State<'_, BackendState>) -> BackendStatus {
    BackendStatus {
        url: state.url.lock().unwrap().clone(),
        error: state.error.lock().unwrap().clone(),
    }
}

#[derive(serde::Serialize)]
struct UpdateInfo {
    current_version: String,
    version: String,
    notes: Option<String>,
    date: Option<String>,
}

#[tauri::command]
fn app_version() -> &'static str {
    env!("CARGO_PKG_VERSION")
}

#[tauri::command]
async fn check_update(app: tauri::AppHandle) -> Result<Option<UpdateInfo>, String> {
    let updater = app.updater().map_err(|error| error.to_string())?;
    let update = updater.check().await.map_err(|error| error.to_string())?;
    Ok(update.map(|update| UpdateInfo {
        current_version: update.current_version,
        version: update.version,
        notes: update.body,
        date: update.date.map(|date| date.to_string()),
    }))
}

#[tauri::command]
async fn install_update(app: tauri::AppHandle) -> Result<(), String> {
    let updater = app.updater().map_err(|error| error.to_string())?;
    let Some(update) = updater.check().await.map_err(|error| error.to_string())? else {
        return Err("当前没有可用更新。".to_string());
    };
    log_line(&format!("updater: downloading and installing version {}", update.version));
    let downloaded = Arc::new(AtomicU64::new(0));
    let download_progress = downloaded.clone();
    let download_finished = downloaded.clone();
    let app_for_install = app.clone();
    update
        .download_and_install(
            move |chunk_length, _content_length| {
                download_progress.fetch_add(chunk_length as u64, Ordering::Relaxed);
            },
            move || {
                log_line(&format!(
                    "updater: download finished ({} bytes)",
                    download_finished.load(Ordering::Relaxed)
                ));
                // On Windows download_and_install launches the NSIS installer and
                // exits the process with std::process::exit, which skips
                // RunEvent::Exit. Stop the Node sidecar here or node.exe stays
                // locked and the installer cannot replace it.
                if let Some(child) = app_for_install.state::<BackendState>().child.lock().unwrap().take() {
                    match child.kill() {
                        Ok(()) => log_line("updater: Node backend stopped before installer launch"),
                        Err(error) => log_line(&format!("updater: failed to stop Node backend before install: {error}")),
                    }
                }
            },
        )
        .await
        .map_err(|error| error.to_string())?;
    // On Windows download_and_install launches the NSIS updater and exits.
    // The call is kept for other platforms and for clarity.
    app.restart();
}

fn main() {
    if let Err(error) = preflight_data_dir() {
        let message = format!(
            "AgentLink Studio 无法写入本机数据目录，因此无法启动。\n\n\
             数据目录：\n{}\n\n错误：\n{error}\n\n\
             可能原因：\n\
             • 程序被安装到受限/沙箱目录，或当前用户没有写入权限（例如项目里的 dist 目录）\n\
             • APPDATA 环境变量异常\n\n\
             处理方法：\n\
             1. 关闭本窗口。\n\
             2. 在 Windows“设置 → 应用”里卸载 AgentLink Studio。\n\
             3. 把安装器复制到桌面/下载等普通目录，双击后使用默认安装目录：\n   {}\n\
             4. 从桌面或开始菜单的 AgentLink Studio 快捷方式启动。\n\n\
             详细错误会写到程序目录的 agentlink-startup-error.log。",
            data_dir().display(),
            default_install_dir_hint()
        );
        write_local_startup_error(&message);
        show_error_dialog("AgentLink Studio 启动失败", &message);
        std::process::exit(1);
    }

    let app = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.show();
                let _ = window.set_focus();
            }
        }))
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(BackendState::default())
        .invoke_handler(tauri::generate_handler![backend_status, app_version, check_update, install_update])
        .setup(|app| {
            log_line("Tauri application starting");
            let state = app.state::<BackendState>();
            if let Err(error) = start_backend(app.handle(), state.inner()) {
                log_line(&format!("backend start failed: {error}"));
                *state.error.lock().unwrap() = Some(error);
            }

            // Create the window explicitly (instead of from tauri.conf.json) so we
            // control the WebView2 data directory and can write diagnostics before
            // Tauri's own setup panic point.
            let webview_data = data_dir().join("webview");
            let _ = fs::create_dir_all(&webview_data);
            let mut window_builder = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                .title("AgentLink Studio")
                .inner_size(1420.0, 920.0)
                .min_inner_size(1080.0, 720.0)
                .resizable(true)
                .center();
            // Opt-in debugging hook for Windows WebView2 UI automation only; normal launches never open CDP.
            #[cfg(windows)]
            if let Ok(port) = std::env::var("AGENTLINK_TAURI_REMOTE_DEBUG_PORT") {
                if port.parse::<u16>().is_ok() {
                    window_builder = window_builder.additional_browser_args(&format!(
                        "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --remote-debugging-port={port}"
                    ));
                    log_line(&format!("WebView2 remote debugging port enabled: {port}"));
                }
            }
            let window = window_builder.data_directory(webview_data.clone()).build();
            match window {
                Ok(_) => log_line(&format!("window created (webview data={})", webview_data.display())),
                Err(error) => {
                    log_line(&format!("window creation failed: {error} (webview data={})", webview_data.display()));
                    if let Some(child) = state.child.lock().unwrap().take() {
                        let _ = child.kill();
                    }
                    let message = format!(
                        "无法创建 AgentLink Studio 窗口。\n\n错误：{error}\n\n\
                         请确认系统已安装 Microsoft Edge WebView2 Runtime。\n\
                         如果程序被安装到受限/沙箱目录（例如项目的 dist 目录），请卸载后从普通目录重新运行安装器，\n\
                         使用默认安装目录：{}\n\n\
                         也可查看程序目录下的 agentlink-startup-error.log 和 %APPDATA%\\AgentLink Studio\\tauri.log。",
                        default_install_dir_hint()
                    );
                    write_local_startup_error(&message);
                    show_error_dialog("AgentLink Studio 启动失败", &message);
                    std::process::exit(1);
                }
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .unwrap_or_else(|error| {
            let message = format!(
                "AgentLink Studio 初始化失败：\n\n{error}\n\n\
                 请确认已安装 Microsoft Edge WebView2，并且安装目录/数据目录可写。\n\
                 详细日志：%APPDATA%\\AgentLink Studio\\tauri.log\n\
                 默认安装目录：{}",
                default_install_dir_hint()
            );
            write_local_startup_error(&message);
            show_error_dialog("AgentLink Studio 启动失败", &message);
            std::process::exit(1);
        });

    app.run(|app_handle, event| {
            if let RunEvent::Exit = event {
                let state = app_handle.state::<BackendState>();
                let child = state.child.lock().unwrap().take();
                if let Some(child) = child {
                    match child.kill() {
                        Ok(()) => log_line("Node backend stopped"),
                        Err(error) => log_line(&format!("failed to stop Node backend: {error}")),
                    }
                }
            }
        });
}
