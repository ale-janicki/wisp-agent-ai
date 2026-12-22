use std::sync::atomic::{AtomicBool, Ordering};

use tauri::image::Image;
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_global_shortcut::GlobalShortcutExt;

pub const TRAY_ID: &str = "wisp-tray";
pub const BOOKMARK_HOTKEY: &str = "ctrl+alt+b";
pub const TOOLTIP_IDLE: &str = "Wisp";
pub const TOOLTIP_RECORDING: &str = "Wisp · gravando";

const RED: [u8; 4] = [0xF2, 0x55, 0x5A, 0xFF];
const RING: [u8; 4] = [0x11, 0x12, 0x14, 0xFF];

#[derive(Default)]
pub struct RecordingState {
    active: AtomicBool,
}

impl RecordingState {
    pub fn is_active(&self) -> bool {
        self.active.load(Ordering::SeqCst)
    }
}

pub fn tooltip(active: bool) -> &'static str {
    if active {
        TOOLTIP_RECORDING
    } else {
        TOOLTIP_IDLE
    }
}

/// The tray tooltip: the recording wins; otherwise the next meeting, which is the closest Windows has to the Mac's menu bar title.
pub fn tooltip_with(active: bool, next: Option<&str>) -> String {
    match (active, next) {
        (false, Some(label)) => format!("{TOOLTIP_IDLE} · {label}"),
        _ => tooltip(active).to_string(),
    }
}

pub fn with_red_dot(rgba: &[u8], width: u32, height: u32) -> Vec<u8> {
    let (w, h) = (width as usize, height as usize);
    let mut out = rgba.to_vec();
    if w == 0 || h == 0 || rgba.len() != w * h * 4 {
        return out;
    }
    let radius = (w.min(h) as f32) * 0.18;
    let ring = radius * 1.35;
    let (cx, cy) = (w as f32 - ring - 0.5, h as f32 - ring - 0.5);
    for y in 0..h {
        for x in 0..w {
            let d = ((x as f32 - cx).powi(2) + (y as f32 - cy).powi(2)).sqrt();
            let colour = if d <= radius {
                RED
            } else if d <= ring {
                RING
            } else {
                continue;
            };
            let at = (y * w + x) * 4;
            out[at..at + 4].copy_from_slice(&colour);
        }
    }
    out
}

fn base_icon() -> Result<Image<'static>, String> {
    Image::from_bytes(include_bytes!("../icons/icon.png")).map_err(|e| e.to_string())
}

fn recording_icon() -> Result<Image<'static>, String> {
    let base = base_icon()?;
    Ok(Image::new_owned(with_red_dot(base.rgba(), base.width(), base.height()), base.width(), base.height()))
}

/// Ctrl+Alt+B marks the current moment of the meeting, but only while recording (the Mac registers its ⌃⌥B the same way).
fn bookmark_hotkey(app: &AppHandle, active: bool) -> Result<(), String> {
    let keys = app.global_shortcut();
    if active && !keys.is_registered(BOOKMARK_HOTKEY) {
        keys.register(BOOKMARK_HOTKEY).map_err(|e| e.to_string())
    } else if !active && keys.is_registered(BOOKMARK_HOTKEY) {
        keys.unregister(BOOKMARK_HOTKEY).map_err(|e| e.to_string())
    } else {
        Ok(())
    }
}

pub fn apply(app: &AppHandle, active: bool) -> Result<(), String> {
    let tray = app.tray_by_id(TRAY_ID).ok_or("ícone da bandeja ausente")?;
    let icon = if active { recording_icon()? } else { base_icon()? };
    tray.set_icon(Some(icon)).map_err(|e| e.to_string())?;
    let next = app.state::<crate::NextMeeting>().label.lock().ok().and_then(|g| g.clone());
    tray.set_tooltip(Some(tooltip_with(active, next.as_deref()))).map_err(|e| e.to_string())?;
    bookmark_hotkey(app, active)
}

#[tauri::command]
pub fn set_recording(app: AppHandle, state: State<'_, RecordingState>, active: bool) -> Result<(), String> {
    if state.active.swap(active, Ordering::SeqCst) == active {
        return Ok(());
    }
    let done = apply(&app, active);
    // The separate pill (window mode) shows while recording; the page asks for the dot.
    let _ = app.emit("shell://recording", active);
    crate::pillwindow::sync(&app);
    done
}

/// Whether a meeting is recording now, for a page that opens after it started (the separate pill).
#[tauri::command]
pub fn recording_active(state: State<'_, RecordingState>) -> bool {
    state.is_active()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn blank(w: u32, h: u32) -> Vec<u8> {
        vec![0x20; (w * h * 4) as usize]
    }

    fn px(buf: &[u8], w: u32, x: u32, y: u32) -> [u8; 4] {
        let at = ((y * w + x) * 4) as usize;
        [buf[at], buf[at + 1], buf[at + 2], buf[at + 3]]
    }

    #[test]
    fn the_dot_is_red_in_the_bottom_right_and_the_rest_is_untouched() {
        let base = blank(32, 32);
        let out = with_red_dot(&base, 32, 32);
        assert_eq!(out.len(), base.len());
        assert_eq!(px(&out, 32, 26, 26), RED);
        assert_eq!(px(&out, 32, 2, 2), [0x20; 4]);
        assert_eq!(px(&out, 32, 30, 2), [0x20; 4]);
        assert_eq!(px(&out, 32, 2, 30), [0x20; 4]);
    }

    #[test]
    fn a_buffer_that_is_not_rgba_of_that_size_comes_back_unchanged() {
        assert_eq!(with_red_dot(&[1, 2, 3], 32, 32), vec![1, 2, 3]);
        assert_eq!(with_red_dot(&[], 0, 0), Vec::<u8>::new());
    }

    #[test]
    fn the_tooltip_names_the_next_meeting_unless_recording() {
        assert_eq!(tooltip_with(false, Some("Daily · em 5 min")), "Wisp · Daily · em 5 min");
        assert_eq!(tooltip_with(true, Some("Daily · em 5 min")), "Wisp · gravando");
        assert_eq!(tooltip_with(false, None), "Wisp");
    }

    #[test]
    fn the_tooltip_says_recording_only_while_recording() {
        assert_eq!(tooltip(true), "Wisp · gravando");
        assert_eq!(tooltip(false), "Wisp");
    }
}
