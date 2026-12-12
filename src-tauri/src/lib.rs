use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, RunEvent, WindowEvent};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

/// Repo root, used by dev builds: src-tauri/..
const DEV_ROOT: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/..");

/// Where the config and the core live. Dev: the repo, run with the system Node.
/// Installed: the `runtime` folder the installer puts next to the exe (see scripts/build-core.mjs).
fn root() -> PathBuf {
    if cfg!(debug_assertions) {
        return PathBuf::from(DEV_ROOT);
    }
    std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(|dir| dir.join("runtime")))
        .unwrap_or_else(|| PathBuf::from("runtime"))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct AppConfig {
    hotkey: String,
    selection_hotkey: Option<String>,
    hide_on_blur: bool,
    core_port: u16,
    voice: Option<VoiceConfig>,
}

#[derive(Deserialize)]
struct VoiceConfig {
    hotkey: String,
}

/// Where the UI finds the core, and the per-launch secret it must present.
#[derive(Clone, Serialize)]
struct CoreInfo {
    port: u16,
    token: String,
}

struct CoreProcess(Mutex<Option<Child>>);

fn load_config() -> AppConfig {
    let path = root().join("hudly.config.json");
    let raw = std::fs::read_to_string(&path)
        .unwrap_or_else(|e| panic!("cannot read {}: {e}", path.display()));
    serde_json::from_str(&raw).unwrap_or_else(|e| panic!("invalid {}: {e}", path.display()))
}

/// Starts the Node core with a fresh token for this launch.
fn spawn_core(info: &CoreInfo) -> std::io::Result<Child> {
    let root = root();
    let mut cmd = if cfg!(debug_assertions) {
        let mut c = Command::new("node");
        c.arg(root.join("core").join("src").join("index.ts"));
        c
    } else {
        // The bundled Node and core, so customers do not need Node installed.
        let mut c = Command::new(root.join("node.exe"));
        c.arg(root.join("core").join("index.mjs"))
            .env("HUDLY_ROOT", &root);
        c
    };
    cmd.env("HUDLY_TOKEN", &info.token)
        .env("HUDLY_PORT", info.port.to_string())
        .stdout(Stdio::inherit())
        .stderr(Stdio::inherit());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd.spawn()
}

#[tauri::command]
fn get_core(info: tauri::State<CoreInfo>) -> CoreInfo {
    info.inner().clone()
}

/// Shows the window centered horizontally, in the upper part of the screen (like Spotlight),
/// so it grows downward when a chat starts.
fn reveal(app: &AppHandle) {
    let Some(w) = app.get_webview_window("main") else {
        return;
    };
    if !w.is_visible().unwrap_or(false)
        && let (Ok(Some(monitor)), Ok(size)) = (w.current_monitor(), w.outer_size())
    {
        let area = monitor.size();
        let origin = monitor.position();
        let x = origin.x + (area.width as i32 - size.width as i32) / 2;
        let y = origin.y + (area.height as f64 * 0.2) as i32;
        let _ = w.set_position(PhysicalPosition::new(x, y));
    }
    let _ = w.show();
    let _ = w.set_focus();
}

/// The window in front right now (the app whose selected text the selection hotkey copies).
#[cfg(windows)]
fn foreground_window() -> i64 {
    #[link(name = "user32")]
    unsafe extern "system" {
        fn GetForegroundWindow() -> *mut std::ffi::c_void;
    }
    // SAFETY: no arguments; returns a window handle or null.
    unsafe { GetForegroundWindow() as i64 }
}

#[cfg(not(windows))]
fn foreground_window() -> i64 {
    0
}

fn toggle(app: &AppHandle) {
    let Some(w) = app.get_webview_window("main") else {
        return;
    };
    if w.is_visible().unwrap_or(false) && w.is_focused().unwrap_or(false) {
        let _ = w.hide();
    } else {
        reveal(app);
    }
}

/// Keeps the Hudly window out of every screen capture (WDA_EXCLUDEFROMCAPTURE, Windows 10 2004+).
/// When the assistant looks at the screen it sees what is behind the launcher, not the launcher;
/// it also keeps the chat out of screen shares and recordings.
#[cfg(windows)]
fn exclude_from_capture(w: &tauri::WebviewWindow) {
    #[link(name = "user32")]
    unsafe extern "system" {
        fn SetWindowDisplayAffinity(hwnd: *mut std::ffi::c_void, affinity: u32) -> i32;
    }
    const WDA_EXCLUDEFROMCAPTURE: u32 = 0x11;
    if let Ok(hwnd) = w.hwnd() {
        // SAFETY: a valid top-level window handle owned by this process.
        unsafe {
            SetWindowDisplayAffinity(hwnd.0, WDA_EXCLUDEFROMCAPTURE);
        }
    }
}

/// The window only ever shows the app itself. A link in an answer must never load a web page
/// inside it (that page would sit in a trusted, always-on-top window): links open in the
/// user's browser from the UI instead, and any other navigation is refused here.
fn is_app_url(url: &tauri::Url) -> bool {
    match url.scheme() {
        "tauri" => url.host_str() == Some("localhost"),
        "http" | "https" => {
            matches!(url.host_str(), Some("tauri.localhost"))
                || (cfg!(debug_assertions)
                    && url.host_str() == Some("localhost")
                    && url.port() == Some(1420))
        }
        _ => false,
    }
}

fn navigation_guard<R: tauri::Runtime>() -> tauri::plugin::TauriPlugin<R> {
    tauri::plugin::Builder::new("navigation-guard")
        .on_navigation(|_, url| {
            let ok = is_app_url(url);
            if !ok {
                eprintln!("[hudly] blocked navigation to {url}");
            }
            ok
        })
        .build()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let config = load_config();
    let info = CoreInfo {
        port: config.core_port,
        token: uuid::Uuid::new_v4().to_string(),
    };
    let hotkey = config.hotkey.clone();
    let voice_hotkey = config.voice.map(|v| v.hotkey);
    let selection_hotkey = config.selection_hotkey.clone();
    let hide_on_blur = config.hide_on_blur;

    let app = tauri::Builder::default()
        .plugin(navigation_guard())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .manage(info)
        .manage(CoreProcess(Mutex::new(None)))
        .invoke_handler(tauri::generate_handler![get_core])
        .setup(move |app| {
            #[cfg(windows)]
            if let Some(w) = app.get_webview_window("main") {
                exclude_from_capture(&w);
            }

            let child = spawn_core(app.state::<CoreInfo>().inner())?;
            *app.state::<CoreProcess>().0.lock().unwrap() = Some(child);

            app.global_shortcut()
                .on_shortcut(hotkey.as_str(), |app, _shortcut, event| {
                    if event.state == ShortcutState::Pressed {
                        toggle(app);
                    }
                })?;

            // Hold to talk, release to send. The UI records between the two events.
            if let Some(voice_hotkey) = &voice_hotkey {
                app.global_shortcut().on_shortcut(
                    voice_hotkey.as_str(),
                    |app, _shortcut, event| match event.state {
                        ShortcutState::Pressed => {
                            reveal(app);
                            let _ = app.emit("voice", "start");
                        }
                        ShortcutState::Released => {
                            let _ = app.emit("voice", "stop");
                        }
                    },
                )?;
            }

            // Selected text: the UI asks the core to copy it from this window, then shows itself.
            // The window is not shown here, so the user's app keeps the focus (and its selection).
            if let Some(selection_hotkey) = &selection_hotkey {
                app.global_shortcut().on_shortcut(
                    selection_hotkey.as_str(),
                    |app, _shortcut, event| {
                        if event.state == ShortcutState::Pressed {
                            let _ = app.emit("selection", foreground_window());
                        }
                    },
                )?;
            }

            let show =
                MenuItem::with_id(app, "show", format!("Show ({hotkey})"), true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "Quit Hudly", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&show, &quit])?;
            TrayIconBuilder::new()
                .icon(app.default_window_icon().cloned().expect("app icon"))
                .tooltip("Hudly")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "show" => toggle(app),
                    "quit" => app.exit(0),
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        toggle(tray.app_handle());
                    }
                })
                .build(app)?;

            reveal(app.handle());
            Ok(())
        })
        .on_window_event(move |window, event| match event {
            WindowEvent::Focused(false) if hide_on_blur => {
                let _ = window.hide();
            }
            // Closing only hides; quit from the tray.
            WindowEvent::CloseRequested { api, .. } => {
                api.prevent_close();
                let _ = window.hide();
            }
            _ => {}
        })
        .build(tauri::generate_context!())
        .expect("error while building Hudly");

    app.run(|app, event| {
        if let RunEvent::Exit = event
            && let Some(mut child) = app.state::<CoreProcess>().0.lock().unwrap().take()
        {
            let _ = child.kill();
        }
    });
}

#[cfg(test)]
mod tests {
    use super::is_app_url;

    fn ok(u: &str) -> bool {
        is_app_url(&u.parse().unwrap())
    }

    #[test]
    fn only_the_app_itself_may_load() {
        assert!(ok("tauri://localhost/index.html"));
        assert!(ok("http://tauri.localhost/"));
        assert!(!ok("https://example.com/"));
        assert!(!ok("http://tauri.localhost.evil.com/"));
        assert!(!ok("file:///C:/Windows/win.ini"));
        assert!(!ok("http://localhost:8080/"));
    }
}
