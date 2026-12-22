mod autostart;
mod logging;
mod opener;
mod recording;
mod shell;
mod sidecar;
mod terminal;

use std::sync::{Arc, Mutex};

use tauri::image::Image;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, RunEvent, State, Wry, WindowEvent};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};

use logging::Logger;
use sidecar::{SidecarHost, SidecarState};

/// Alt+Space is the Mac's ⌥Space; Ctrl+Alt+Space stays as the fallback for when another program holds Alt+Space.
const HOTKEYS: [&str; 2] = ["alt+space", "ctrl+alt+space"];
/// How long the page gets to flush pending writes after "Sair" before the app exits anyway.
const QUIT_GRACE: std::time::Duration = std::time::Duration::from_secs(5);

#[tauri::command]
fn sidecar_info(host: State<'_, SidecarHost>) -> SidecarState {
    host.state()
}

/// The failed pill's "Tentar de novo": prepares and starts the sidecar again; false when it was not in a failed state.
#[tauri::command]
fn retry_sidecar(app: AppHandle, log: State<'_, Arc<Logger>>) -> bool {
    sidecar::retry(&app, log.inner().clone())
}

#[tauri::command]
fn set_mode(app: AppHandle, mode: String, focus: bool) -> Result<(), String> {
    shell::apply(&app, &mode, focus)
}

#[tauri::command]
fn shell_move_pill(app: AppHandle, grab: f64) -> Result<(), String> {
    shell::move_pill(&app, grab)
}

#[tauri::command]
fn shell_drop_pill(app: AppHandle) -> Result<(), String> {
    shell::drop_pill(&app)
}

#[tauri::command]
fn shell_initial_mode(app: AppHandle) -> &'static str {
    if shell::was_window(&app) {
        "window"
    } else {
        "pill"
    }
}

#[tauri::command]
fn toggle_fullscreen(app: AppHandle) -> Result<(), String> {
    shell::toggle_fullscreen(&app)
}

/// Writes a line from the page into app.log (a failed save must leave a trace even when the sidecar is down).
#[tauri::command]
fn log_line(log: State<Arc<Logger>>, message: String) {
    log.line(&format!("page: {message}"));
}

/// Last resort for an edit nothing else could take (sidecar down, disk refused): the text goes to
/// %LOCALAPPDATA%/wisp/state/recovered. Returns the file written.
/// Recovery copies never overwrite and stay bounded: a page bug cannot fill the disk.
const KEEP_UNSAVED_LIMIT: usize = 64 * 1024 * 1024;

#[tauri::command]
fn keep_unsaved(app: AppHandle, log: State<Arc<Logger>>, name: String, text: String) -> Result<String, String> {
    let dir = app.path().local_data_dir().map_err(|e| e.to_string())?.join("wisp").join("state").join("recovered");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0);
    if text.len() > KEEP_UNSAVED_LIMIT {
        return Err(format!("unsaved edit too large to keep ({} bytes)", text.len()));
    }
    let safe: String = name.chars().take(120).map(|c| if c.is_alphanumeric() || c == '.' || c == '-' { c } else { '_' }).collect();
    let target = dir.join(format!("{stamp}-{safe}"));
    let mut file = std::fs::OpenOptions::new().write(true).create_new(true).open(&target).map_err(|e| e.to_string())?;
    std::io::Write::write_all(&mut file, text.as_bytes()).map_err(|e| e.to_string())?;
    log.line(&format!("unsaved edit of {name} kept at {}", target.display()));
    Ok(target.display().to_string())
}

#[tauri::command]
fn quit_app(app: AppHandle) {
    app.state::<SidecarHost>().kill();
    app.exit(0);
}

/// Asks the page to finish pending writes (it answers with quit_app); exits by itself if it does not.
fn request_quit(app: &AppHandle) {
    let _ = app.emit("shell://quit", ());
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(QUIT_GRACE);
        app.state::<SidecarHost>().kill();
        app.exit(0);
    });
}

fn open_panel(app: &AppHandle) {
    let _ = app.emit("shell://open", ());
}

/// The link of the meeting the tray menu offers to join, if any.
#[derive(Default)]
pub struct NextMeeting {
    url: Mutex<Option<String>>,
    pub label: Mutex<Option<String>>,
}

/// The tray menu: the next meeting (with Entrar when it has a link) above the usual items.
fn tray_menu(app: &AppHandle, next: Option<&str>, joinable: bool) -> tauri::Result<Menu<Wry>> {
    let menu = Menu::new(app)?;
    if let Some(label) = next {
        menu.append(&MenuItem::with_id(app, "next", label, false, None::<&str>)?)?;
        if joinable {
            menu.append(&MenuItem::with_id(app, "join", "Entrar", true, None::<&str>)?)?;
        }
        menu.append(&MenuItem::with_id(app, "agenda", "Abrir na Agenda", true, None::<&str>)?)?;
        menu.append(&PredefinedMenuItem::separator(app)?)?;
    }
    menu.append(&MenuItem::with_id(app, "open", "Abrir", true, None::<&str>)?)?;
    menu.append(&MenuItem::with_id(app, "centre", "Centralizar a pílula", true, None::<&str>)?)?;
    menu.append(&MenuItem::with_id(app, "quit", "Sair", true, None::<&str>)?)?;
    Ok(menu)
}

#[tauri::command]
fn set_next_meeting(
    app: AppHandle,
    state: State<'_, NextMeeting>,
    label: Option<String>,
    url: Option<String>,
) -> Result<(), String> {
    let label = label.map(|l| l.trim().chars().take(80).collect::<String>()).filter(|l| !l.is_empty());
    let url = url.filter(|_| label.is_some());
    *state.url.lock().map_err(|e| e.to_string())? = url.clone();
    *state.label.lock().map_err(|e| e.to_string())? = label.clone();
    let menu = tray_menu(&app, label.as_deref(), url.is_some()).map_err(|e| e.to_string())?;
    let tray = app.tray_by_id(recording::TRAY_ID).ok_or("ícone da bandeja ausente")?;
    tray.set_menu(Some(menu)).map_err(|e| e.to_string())?;
    let recording = app.state::<recording::RecordingState>().is_active();
    tray.set_tooltip(Some(recording::tooltip_with(recording, label.as_deref()))).map_err(|e| e.to_string())
}

pub fn run() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, shortcut, event| {
                    if event.state() != ShortcutState::Pressed {
                        return;
                    }
                    let bookmark = recording::BOOKMARK_HOTKEY.parse::<Shortcut>().ok();
                    if bookmark.as_ref() == Some(shortcut) {
                        let _ = app.emit("meetings://bookmark", ());
                    } else {
                        let _ = app.emit("shell://toggle", ());
                    }
                })
                .build(),
        )
        .manage(SidecarHost::default())
        .manage(terminal::TerminalHost::default())
        .manage(recording::RecordingState::default())
        .manage(NextMeeting::default())
        .invoke_handler(tauri::generate_handler![
            sidecar_info,
            retry_sidecar,
            set_mode,
            shell_move_pill,
            shell_drop_pill,
            shell_initial_mode,
            toggle_fullscreen,
            quit_app,
            log_line,
            keep_unsaved,
            terminal::terminal_spawn,
            terminal::terminal_write,
            terminal::terminal_resize,
            terminal::terminal_kill,
            terminal::terminal_shells,
            terminal::terminal_home,
            terminal::terminal_list_dir,
            terminal::terminal_executables,
            terminal::terminal_git_status,
            terminal::terminal_read_history,
            autostart::autostart_status,
            autostart::autostart_set,
            recording::set_recording,
            set_next_meeting,
            opener::open_target,
            opener::reveal_path,
        ])
        .on_window_event(|window, event| {
            match event {
                WindowEvent::CloseRequested { api, .. } => {
                    api.prevent_close();
                    let _ = window.emit("shell://close", ());
                }
                WindowEvent::Moved(_) | WindowEvent::Resized(_) => shell::remember_window(window.app_handle()),
                _ => {}
            }
        })
        .setup(|app| {
            let handle = app.handle().clone();
            let log_dir = app.path().local_data_dir()?.join("wisp").join("logs");
            let log = Arc::new(Logger::open(&log_dir)?);
            app.manage(log.clone());
            log.line("wisp started");

            for hotkey in HOTKEYS {
                if let Err(e) = app.global_shortcut().register(hotkey) {
                    log.line(&format!("hotkey {hotkey} not registered: {e}"));
                }
            }

            let menu = tray_menu(&handle, None, false)?;
            TrayIconBuilder::with_id(recording::TRAY_ID)
                .icon(Image::from_bytes(include_bytes!("../icons/icon.png"))?)
                .tooltip("Wisp")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "open" => open_panel(app),
                    "join" => {
                        let url = app.state::<NextMeeting>().url.lock().ok().and_then(|g| g.clone());
                        if let Some(url) = url {
                            let _ = opener::open_target(url);
                        }
                    }
                    "agenda" => {
                        let _ = app.emit("shell://agenda", ());
                    }
                    "centre" => {
                        let _ = shell::reset_pill(app);
                    }
                    "quit" => request_quit(app),
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        open_panel(tray.app_handle());
                    }
                })
                .build(app)?;

            // A window left open at quit comes back; otherwise the app starts as the pill.
            let start = if shell::was_window(&handle) { "window" } else { "pill" };
            shell::apply(&handle, start, false)?;
            shell::watch_monitors(handle.clone());
            sidecar::start(handle, log);
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building the Wisp app");

    app.run(|app, event| {
        if let RunEvent::Exit = event {
            app.state::<SidecarHost>().kill();
            app.state::<terminal::TerminalHost>().kill_all();
        }
    });
}
