/// Every command the app registers in `generate_handler!`. Declaring them here makes each one need its own permission
/// (`allow-<name>`), so a window only gets the commands its capability names. A test keeps this list equal to lib.rs.
const COMMANDS: &[&str] = &[
    "sidecar_info",
    "retry_sidecar",
    "set_mode",
    "shell_move_pill",
    "shell_drop_pill",
    "shell_initial_mode",
    "toggle_fullscreen",
    "quit_app",
    "apply_update",
    "open_notices",
    "log_line",
    "keep_unsaved",
    "terminal_spawn",
    "terminal_write",
    "terminal_resize",
    "terminal_kill",
    "terminal_shells",
    "terminal_home",
    "terminal_list_dir",
    "terminal_executables",
    "terminal_git_status",
    "terminal_read_history",
    "autostart_status",
    "autostart_set",
    "set_recording",
    "recording_active",
    "focus_window",
    "set_next_meeting",
    "open_target",
    "reveal_path",
];

fn main() {
    let app = tauri_build::AppManifest::new().commands(COMMANDS);
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(app)).expect("failed to run tauri-build");
}
