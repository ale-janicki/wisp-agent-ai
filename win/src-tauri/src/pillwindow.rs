use std::sync::Mutex;
use std::thread;

use tauri::{AppHandle, Manager, PhysicalPosition, PhysicalSize, WebviewUrl, WebviewWindowBuilder};

use crate::recording::RecordingState;
use crate::shell;

/// The label of the separate pill; the page that loads there draws only the pill.
pub const LABEL: &str = "pill";

/// One window decision at a time: the page, the tray and the watcher can all ask for it.
static SYNC_LOCK: Mutex<()> = Mutex::new(());

/// The Mac's ShellSurface.pillVisible, seen from the Windows side where the one window is also the resting pill:
/// with the regular window open the pill steps aside, and comes back only while the window is minimized or a meeting is recording.
pub fn separate_pill_needed(window_mode: bool, minimized: bool, recording: bool) -> bool {
    window_mode && (minimized || recording)
}

/// Shows, hides or creates the separate pill to match the window and the recording. Safe to call from anywhere: it runs on its own thread.
pub fn sync(app: &AppHandle) {
    let app = app.clone();
    thread::spawn(move || sync_now(&app));
}

pub fn sync_now(app: &AppHandle) {
    let Ok(_one) = SYNC_LOCK.lock() else { return };
    let Some(main) = app.get_webview_window("main") else { return };
    let recording = app.state::<RecordingState>().is_active();
    let minimized = main.is_minimized().unwrap_or(false);
    let wanted = separate_pill_needed(shell::in_window_mode(), minimized, recording);
    match (app.get_webview_window(LABEL), wanted) {
        (Some(pill), true) => {
            if !pill.is_visible().unwrap_or(false) {
                let _ = place(app, &pill);
                let _ = pill.show();
            }
        }
        (Some(pill), false) => {
            if pill.is_visible().unwrap_or(false) {
                let _ = pill.hide();
            }
        }
        (None, true) => {
            if let Err(error) = create(app) {
                if let Some(log) = app.try_state::<std::sync::Arc<crate::logging::Logger>>() {
                    log.line(&format!("separate pill not created: {error}"));
                }
            }
        }
        (None, false) => {}
    }
}

fn place(app: &AppHandle, pill: &tauri::WebviewWindow) -> Result<(), String> {
    let (x, y, w, h) = shell::pill_frame(app)?;
    pill.set_size(PhysicalSize::new(w, h)).map_err(|e| e.to_string())?;
    pill.set_position(PhysicalPosition::new(x, y)).map_err(|e| e.to_string())
}

fn create(app: &AppHandle) -> Result<(), String> {
    let pill = WebviewWindowBuilder::new(app, LABEL, WebviewUrl::App("index.html".into()))
        .title("Wisp")
        .inner_size(shell::PILL.0, shell::PILL.1)
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .resizable(false)
        .maximizable(false)
        .minimizable(false)
        .focused(false)
        .visible(false)
        .build()
        .map_err(|e| e.to_string())?;
    place(app, &pill)?;
    pill.show().map_err(|e| e.to_string())
}

/// Click on the separate pill: the regular window comes back from the taskbar and takes the keyboard (the Mac's WispWindowController.focus).
pub fn focus_window(app: &AppHandle) -> Result<(), String> {
    let main = app.get_webview_window("main").ok_or("janela principal ausente")?;
    if main.is_minimized().unwrap_or(false) {
        main.unminimize().map_err(|e| e.to_string())?;
    }
    main.show().map_err(|e| e.to_string())?;
    main.set_focus().map_err(|e| e.to_string())?;
    sync(app);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    const BUILD: &str = include_str!("../build.rs");
    const LIB: &str = include_str!("lib.rs");
    const MAIN_CAPABILITY: &str = include_str!("../capabilities/default.json");
    const PILL_CAPABILITY: &str = include_str!("../capabilities/pill.json");

    fn permissions(json: &str) -> Vec<String> {
        let value: serde_json::Value = serde_json::from_str(json).unwrap();
        value["permissions"].as_array().unwrap().iter().map(|p| p.as_str().unwrap().to_string()).collect()
    }

    fn windows(json: &str) -> Vec<String> {
        let value: serde_json::Value = serde_json::from_str(json).unwrap();
        value["windows"].as_array().unwrap().iter().map(|p| p.as_str().unwrap().to_string()).collect()
    }

    /// The commands declared in build.rs (they then need a permission each).
    fn declared() -> Vec<String> {
        let list = BUILD.split("const COMMANDS").nth(1).unwrap().split("];").next().unwrap();
        list.split('"').skip(1).step_by(2).map(str::to_string).collect()
    }

    /// The commands registered in lib.rs, by function name.
    fn registered() -> Vec<String> {
        let list = LIB.split("generate_handler![").nth(1).unwrap().split(']').next().unwrap();
        list.split(',').map(|name| name.trim().rsplit("::").next().unwrap().to_string()).filter(|name| !name.is_empty()).collect()
    }

    #[test]
    fn every_registered_command_is_declared_so_none_is_open_to_all_windows() {
        let mut declared = declared();
        let mut registered = registered();
        declared.sort();
        registered.sort();
        assert!(!registered.is_empty());
        assert_eq!(declared, registered);
    }

    #[test]
    fn the_main_window_has_a_permission_for_each_command_and_the_pill_window_is_not_in_its_capability() {
        let allowed = permissions(MAIN_CAPABILITY);
        for command in declared() {
            assert!(allowed.contains(&format!("allow-{}", command.replace('_', "-"))), "main lacks {command}");
        }
        assert_eq!(windows(MAIN_CAPABILITY), vec!["main"]);
    }

    #[test]
    fn the_pill_window_can_only_listen_and_bring_the_window_forward() {
        assert_eq!(windows(PILL_CAPABILITY), vec!["pill"]);
        assert_eq!(permissions(PILL_CAPABILITY), vec!["core:event:default", "allow-focus-window", "allow-recording-active"]);
        for forbidden in ["allow-apply-update", "allow-quit-app", "allow-open-target", "allow-reveal-path", "allow-terminal-spawn"] {
            assert!(!permissions(PILL_CAPABILITY).iter().any(|p| p == forbidden), "pill must not have {forbidden}");
        }
    }

    #[test]
    fn the_pill_window_is_the_only_window_the_pill_capability_names_and_it_exists_by_that_label() {
        assert_eq!(LABEL, "pill");
        assert!(!windows(MAIN_CAPABILITY).contains(&LABEL.to_string()));
    }

    #[test]
    fn the_pill_steps_aside_for_an_open_window() {
        assert!(!separate_pill_needed(true, false, false));
    }

    #[test]
    fn it_comes_back_when_the_window_is_minimized_or_a_meeting_records() {
        assert!(separate_pill_needed(true, true, false));
        assert!(separate_pill_needed(true, false, true));
    }

    #[test]
    fn outside_window_mode_the_one_window_is_the_pill_so_there_is_no_second_one() {
        assert!(!separate_pill_needed(false, false, false));
        assert!(!separate_pill_needed(false, true, true));
    }
}
