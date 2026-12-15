use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Mutex;
use std::thread;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, LogicalSize, Manager, Monitor, PhysicalPosition, PhysicalSize};

const PILL: (f64, f64) = (200.0, 32.0);
/// The pill widened to show a line of text, and with a notice card (76 high) 6 under it: the Mac's active strip and notice frame.
const ACTIVE: (f64, f64) = (420.0, 32.0);
const NOTICE: (f64, f64) = (420.0, 114.0);
const PANEL: (f64, f64) = (860.0, 540.0);
const TOP_MARGIN: f64 = 6.0;
const WINDOW: (f64, f64) = (1280.0, 820.0);
const WINDOW_MIN: (f64, f64) = (900.0, 600.0);
const PILL_FILE: &str = "pill.json";
const WINDOW_FILE: &str = "window.json";
/// How long the window must stay still before its frame is written.
const FRAME_SETTLE: Duration = Duration::from_millis(400);
/// A just-applied mode shuffles the window around; those moves are not the user's.
const APPLY_QUIET_MS: u64 = 800;
const WATCH_EVERY: Duration = Duration::from_secs(2);
const AVATAR_LIMIT: u64 = 2 * 1024 * 1024;

static LAST_APPLY: AtomicU64 = AtomicU64::new(0);
static CURRENT_MODE: Mutex<String> = Mutex::new(String::new());
/// Serialises read-modify-write of window.json between the worker thread and apply().
static WINDOW_FILE_LOCK: Mutex<()> = Mutex::new(());
/// When the window last moved or resized, and whether the one worker that waits for it to settle is running.
static LAST_FRAME_EVENT: AtomicU64 = AtomicU64::new(0);
static FRAME_WORKER: AtomicBool = AtomicBool::new(false);

fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

/// The window the user left open at quit comes back at the next launch, where they left it (the Mac's windowMode and frame autosave).
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Default)]
struct SavedWindow {
    open: bool,
    frame: Option<Frame>,
}

#[derive(Serialize, Deserialize, Debug, Clone, Copy, PartialEq)]
struct Frame {
    x: i32,
    y: i32,
    width: u32,
    height: u32,
}

/// Whether enough of the frame's title bar is on one of the monitors (x, y, width, height) to grab it.
fn frame_visible(frame: &Frame, monitors: &[(i32, i32, i32, i32)]) -> bool {
    const GRAB: i32 = 80;
    monitors.iter().any(|&(mx, my, mw, mh)| {
        frame.x + GRAB < mx + mw && frame.x + frame.width as i32 - GRAB > mx && frame.y >= my - 8 && frame.y + GRAB < my + mh
    })
}

/// A saved frame made to fit a work area (x, y, width, height): never larger than it, and inside it.
fn fit_frame(frame: Frame, area: (i32, i32, i32, i32)) -> Frame {
    let (ax, ay, aw, ah) = area;
    let width = frame.width.min(aw.max(1) as u32);
    let height = frame.height.min(ah.max(1) as u32);
    Frame {
        x: frame.x.clamp(ax, (ax + aw - width as i32).max(ax)),
        y: frame.y.clamp(ay, (ay + ah - height as i32).max(ay)),
        width,
        height,
    }
}

fn window_path(app: &AppHandle) -> Option<PathBuf> {
    app.path().app_config_dir().ok().map(|dir| dir.join(WINDOW_FILE))
}

fn read_window(path: &Path) -> Option<SavedWindow> {
    serde_json::from_str(&fs::read_to_string(path).ok()?).ok()
}

fn update_window(app: &AppHandle, change: impl FnOnce(&mut SavedWindow)) {
    let Some(path) = window_path(app) else { return };
    let _guard = WINDOW_FILE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut saved = read_window(&path).unwrap_or_default();
    let before = saved.clone();
    change(&mut saved);
    if saved != before {
        if let Ok(bytes) = serde_json::to_vec(&saved) {
            let _ = write_atomic(&path, &bytes);
        }
    }
}

/// True when the window was open as a regular window when the app last ran.
pub fn was_window(app: &AppHandle) -> bool {
    window_path(app).and_then(|p| read_window(&p)).is_some_and(|saved| saved.open)
}

/// Writes the window's frame once it has stopped moving; ignores the moves a mode change makes by itself.
pub fn remember_window(app: &AppHandle) {
    // Only the regular window has a frame worth keeping; dragging the pill moves the same window.
    let in_window_mode = CURRENT_MODE.lock().map(|m| *m == "window").unwrap_or(false);
    if !in_window_mode || now_ms().saturating_sub(LAST_APPLY.load(Ordering::SeqCst)) < APPLY_QUIET_MS {
        return;
    }
    LAST_FRAME_EVENT.store(now_ms(), Ordering::SeqCst);
    // One worker waits for the window to stop moving, however many events arrive meanwhile.
    if FRAME_WORKER.swap(true, Ordering::SeqCst) {
        return;
    }
    let app = app.clone();
    thread::spawn(move || {
        while now_ms().saturating_sub(LAST_FRAME_EVENT.load(Ordering::SeqCst)) < FRAME_SETTLE.as_millis() as u64 {
            thread::sleep(FRAME_SETTLE / 2);
        }
        FRAME_WORKER.store(false, Ordering::SeqCst);
        let Some(window) = app.get_webview_window("main") else { return };
        let regular = window.is_decorated().unwrap_or(false)
            && !window.is_minimized().unwrap_or(true)
            && !window.is_maximized().unwrap_or(true)
            && !window.is_fullscreen().unwrap_or(true);
        if !regular {
            return;
        }
        if let (Ok(at), Ok(size)) = (window.outer_position(), window.outer_size()) {
            let frame = Frame { x: at.x, y: at.y, width: size.width, height: size.height };
            update_window(&app, |saved| saved.frame = Some(frame));
        }
    });
}

pub fn toggle_fullscreen(app: &AppHandle) -> Result<(), String> {
    let window = app.get_webview_window("main").ok_or("janela principal ausente")?;
    if !window.is_decorated().map_err(|e| e.to_string())? {
        return Ok(());
    }
    let full = window.is_fullscreen().map_err(|e| e.to_string())?;
    window.set_fullscreen(!full).map_err(|e| e.to_string())
}

const BASE64: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

fn base64(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let n = (u32::from(chunk[0]) << 16) | (u32::from(*chunk.get(1).unwrap_or(&0)) << 8) | u32::from(*chunk.get(2).unwrap_or(&0));
        out.push(BASE64[(n >> 18) as usize & 63] as char);
        out.push(BASE64[(n >> 12) as usize & 63] as char);
        out.push(if chunk.len() > 1 { BASE64[(n >> 6) as usize & 63] as char } else { '=' });
        out.push(if chunk.len() > 2 { BASE64[n as usize & 63] as char } else { '=' });
    }
    out
}

fn picture_type(path: &Path) -> Option<&'static str> {
    match path.extension()?.to_str()?.to_ascii_lowercase().as_str() {
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "gif" => Some("image/gif"),
        "webp" => Some("image/webp"),
        _ => None,
    }
}

/// The persona picture as a data URL (the page's CSP only takes `data:` images); None for a missing, oversized or non-picture file.
pub fn avatar_image(path: &str) -> Option<String> {
    let path = Path::new(path);
    let kind = picture_type(path)?;
    let meta = fs::metadata(path).ok()?;
    if !meta.is_file() || meta.len() > AVATAR_LIMIT {
        return None;
    }
    let bytes = fs::read(path).ok()?;
    Some(format!("data:{kind};base64,{}", base64(&bytes)))
}

#[cfg(windows)]
mod focus {
    use std::sync::atomic::{AtomicIsize, Ordering};
    use windows_sys::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, SetForegroundWindow};

    static PREVIOUS: AtomicIsize = AtomicIsize::new(0);

    /// Remembers the window that has the keyboard, to give it back when the panel closes.
    pub fn remember() {
        let hwnd = unsafe { GetForegroundWindow() };
        PREVIOUS.store(hwnd as isize, Ordering::SeqCst);
    }

    pub fn restore() {
        let hwnd = PREVIOUS.swap(0, Ordering::SeqCst);
        if hwnd != 0 {
            unsafe { SetForegroundWindow(hwnd as *mut core::ffi::c_void) };
        }
    }

    pub fn forget() {
        PREVIOUS.store(0, Ordering::SeqCst);
    }
}

#[cfg(not(windows))]
mod focus {
    pub fn remember() {}
    pub fn restore() {}
    pub fn forget() {}
}

fn monitor_signature(app: &AppHandle) -> String {
    app.available_monitors()
        .map(|list| {
            list.iter()
                .map(|m| format!("{}@{},{}:{}x{}*{}", m.name().cloned().unwrap_or_default(), m.position().x, m.position().y, m.size().width, m.size().height, m.scale_factor()))
                .collect::<Vec<_>>()
                .join("|")
        })
        .unwrap_or_default()
}

/// The pill and the panel follow a change of monitors or resolution (the Mac's didChangeScreenParameters).
pub fn watch_monitors(app: AppHandle) {
    thread::spawn(move || {
        let mut last = monitor_signature(&app);
        loop {
            thread::sleep(WATCH_EVERY);
            let now = monitor_signature(&app);
            if now == last {
                continue;
            }
            last = now;
            let mode = CURRENT_MODE.lock().map(|m| m.clone()).unwrap_or_default();
            if !mode.is_empty() && mode != "window" {
                let _ = apply(&app, &mode, false);
            }
        }
    });
}
const CENTRE: f64 = 0.5;

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
struct SavedPill {
    monitor: String,
    x: i32,
    y: i32,
    fraction: f64,
}

fn free_range(width: i32, mon_width: i32) -> i32 {
    (mon_width - width).max(0)
}

fn clamp_x(x: i32, width: i32, mon_x: i32, mon_width: i32) -> i32 {
    mon_x + (x - mon_x).clamp(0, free_range(width, mon_width))
}

fn fraction_of(x: i32, width: i32, mon_x: i32, mon_width: i32) -> f64 {
    let range = free_range(width, mon_width);
    if range == 0 {
        return CENTRE;
    }
    f64::from((x - mon_x).clamp(0, range)) / f64::from(range)
}

fn x_from_fraction(fraction: f64, width: i32, mon_x: i32, mon_width: i32) -> i32 {
    let range = free_range(width, mon_width);
    let f = if fraction.is_finite() { fraction.clamp(0.0, 1.0) } else { CENTRE };
    mon_x + (f * f64::from(range)).round() as i32
}

fn panel_x(pill_x: i32, pill_width: i32, panel_width: i32, mon_x: i32, mon_width: i32) -> i32 {
    clamp_x(pill_x + pill_width / 2 - panel_width / 2, panel_width, mon_x, mon_width)
}

fn pick_monitor(spans: &[(i32, i32)], x: i32) -> Option<usize> {
    let inside = spans.iter().position(|&(start, width)| x >= start && x < start + width);
    inside.or_else(|| {
        spans
            .iter()
            .enumerate()
            .min_by_key(|&(_, &(start, width))| (x - start).abs().min((x - (start + width)).abs()))
            .map(|(i, _)| i)
    })
}

fn match_monitor(known: &[(String, i32, i32)], saved: &SavedPill) -> Option<usize> {
    known
        .iter()
        .position(|(name, _, _)| !saved.monitor.is_empty() && *name == saved.monitor)
        .or_else(|| known.iter().position(|&(_, x, y)| x == saved.x && y == saved.y))
}

fn describe(monitor: &Monitor) -> (String, i32, i32) {
    let origin = monitor.position();
    (monitor.name().cloned().unwrap_or_default(), origin.x, origin.y)
}

fn pill_path(app: &AppHandle) -> Option<PathBuf> {
    app.path().app_config_dir().ok().map(|dir| dir.join(PILL_FILE))
}

fn read_saved(path: &Path) -> Option<SavedPill> {
    let text = fs::read_to_string(path).ok()?;
    let saved: SavedPill = serde_json::from_str(&text).ok()?;
    saved.fraction.is_finite().then_some(saved)
}

fn write_atomic(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir)?;
    }
    let tmp = path.with_extension("json.tmp");
    fs::write(&tmp, bytes)?;
    if fs::rename(&tmp, path).is_err() {
        thread::sleep(Duration::from_millis(50));
        fs::rename(&tmp, path)?;
    }
    Ok(())
}

fn pill_monitor(app: &AppHandle, monitors: &[Monitor]) -> Result<(Monitor, f64), String> {
    let saved = pill_path(app).and_then(|path| read_saved(&path));
    if let Some(saved) = saved {
        let known: Vec<_> = monitors.iter().map(describe).collect();
        if let Some(i) = match_monitor(&known, &saved) {
            return Ok((monitors[i].clone(), saved.fraction));
        }
    }
    let primary = app
        .primary_monitor()
        .map_err(|e| e.to_string())?
        .ok_or("nenhum monitor principal")?;
    Ok((primary, CENTRE))
}

fn top_y(monitor: &Monitor) -> i32 {
    monitor.position().y + (TOP_MARGIN * monitor.scale_factor()).round() as i32
}

fn spans(monitors: &[Monitor]) -> Vec<(i32, i32)> {
    monitors.iter().map(|m| (m.position().x, m.size().width as i32)).collect()
}

pub fn move_pill(app: &AppHandle, grab: f64) -> Result<(), String> {
    let window = app.get_webview_window("main").ok_or("janela principal ausente")?;
    let monitors = app.available_monitors().map_err(|e| e.to_string())?;
    let cursor_x = app.cursor_position().map_err(|e| e.to_string())?.x.round() as i32;
    let index = pick_monitor(&spans(&monitors), cursor_x).ok_or("nenhum monitor")?;
    let monitor = &monitors[index];
    let width = window.outer_size().map_err(|e| e.to_string())?.width as i32;
    let grab_px = (grab * monitor.scale_factor()).round() as i32;
    let pill_w = (PILL.0 * monitor.scale_factor()).round() as i32;
    let side = ((width - pill_w) / 2).max(0);
    let pill_x = clamp_x(cursor_x - grab_px, pill_w, monitor.position().x, monitor.size().width as i32);
    let x = pill_x - side;
    window
        .set_position(PhysicalPosition::new(x, top_y(monitor)))
        .map_err(|e| e.to_string())
}

pub fn drop_pill(app: &AppHandle) -> Result<(), String> {
    let window = app.get_webview_window("main").ok_or("janela principal ausente")?;
    let monitors = app.available_monitors().map_err(|e| e.to_string())?;
    let at = window.outer_position().map_err(|e| e.to_string())?;
    let width = window.outer_size().map_err(|e| e.to_string())?.width as i32;
    let index = pick_monitor(&spans(&monitors), at.x + width / 2).ok_or("nenhum monitor")?;
    let monitor = &monitors[index];
    let (name, x, y) = describe(monitor);
    let pill_w = (PILL.0 * monitor.scale_factor()).round() as i32;
    let pill_at = at.x + ((width - pill_w) / 2).max(0);
    let saved = SavedPill {
        monitor: name,
        x,
        y,
        fraction: fraction_of(pill_at, pill_w, x, monitor.size().width as i32),
    };
    let path = pill_path(app).ok_or("sem pasta de configuracao")?;
    let bytes = serde_json::to_vec(&saved).map_err(|e| e.to_string())?;
    write_atomic(&path, &bytes).map_err(|e| e.to_string())
}

pub fn reset_pill(app: &AppHandle) -> Result<(), String> {
    if let Some(path) = pill_path(app) {
        match fs::remove_file(&path) {
            Ok(()) => {}
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return Err(e.to_string()),
        }
    }
    let window = app.get_webview_window("main").ok_or("janela principal ausente")?;
    if window.is_decorated().map_err(|e| e.to_string())? {
        return Ok(());
    }
    let pill_w = (PILL.0 * window.scale_factor().map_err(|e| e.to_string())?).round() as u32;
    let width = window.outer_size().map_err(|e| e.to_string())?.width;
    apply(app, if width > pill_w { "panel" } else { "pill" }, false)
}

fn logical_size(mode: &str) -> Option<(f64, f64)> {
    match mode {
        "pill" => Some(PILL),
        "active" => Some(ACTIVE),
        "notice" => Some(NOTICE),
        "panel" => Some(PANEL),
        _ => None,
    }
}

pub fn apply(app: &AppHandle, mode: &str, focus: bool) -> Result<(), String> {
    let window = app.get_webview_window("main").ok_or("janela principal ausente")?;
    let e = |err: tauri::Error| err.to_string();
    LAST_APPLY.store(now_ms(), Ordering::SeqCst);
    let was = CURRENT_MODE.lock().map(|m| m.clone()).unwrap_or_default();
    if mode == "window" {
        window.set_always_on_top(false).map_err(e)?;
        window.set_skip_taskbar(false).map_err(e)?;
        window.set_decorations(true).map_err(e)?;
        window.set_resizable(true).map_err(e)?;
        window.set_maximizable(true).map_err(e)?;
        window.set_minimizable(true).map_err(e)?;
        window.set_min_size(Some(LogicalSize::new(WINDOW_MIN.0, WINDOW_MIN.1))).map_err(e)?;
        let monitors = app.available_monitors().map_err(|e| e.to_string())?;
        let rects: Vec<_> = monitors
            .iter()
            .map(|m| (m.position().x, m.position().y, m.size().width as i32, m.size().height as i32))
            .collect();
        let saved = window_path(app).and_then(|p| read_window(&p)).and_then(|s| s.frame);
        let fitted = saved.filter(|f| frame_visible(f, &rects)).map(|f| {
            // A frame saved on a bigger screen is shrunk to the work area of the monitor it lands on.
            let on = rects.iter().position(|r| frame_visible(&f, &[*r])).and_then(|i| monitors.get(i));
            match on {
                Some(m) => {
                    let area = m.work_area();
                    fit_frame(f, (area.position.x, area.position.y, area.size.width as i32, area.size.height as i32))
                }
                None => f,
            }
        });
        match fitted {
            Some(f) => {
                window.set_size(PhysicalSize::new(f.width, f.height)).map_err(e)?;
                window.set_position(PhysicalPosition::new(f.x, f.y)).map_err(e)?;
            }
            None => {
                window.set_size(LogicalSize::new(WINDOW.0, WINDOW.1)).map_err(e)?;
                window.center().map_err(e)?;
            }
        }
        window.show().map_err(e)?;
        if focus {
            window.set_focus().map_err(e)?;
        }
        update_window(app, |saved| saved.open = true);
        focus::forget();
        set_current(mode);
        return Ok(());
    }
    let (width, height) = logical_size(mode).ok_or_else(|| format!("modo desconhecido: {mode}"))?;
    // Leaving the panel hands the keyboard back to the app that had it, unless the user already went elsewhere.
    if was == "panel" && mode != "panel" {
        if window.is_focused().unwrap_or(false) {
            focus::restore();
        } else {
            focus::forget();
        }
    }
    if window.is_decorated().map_err(e)? {
        window.set_fullscreen(false).map_err(e)?;
        window.set_min_size(None::<LogicalSize<f64>>).map_err(e)?;
        window.unmaximize().map_err(e)?;
        window.set_maximizable(false).map_err(e)?;
        window.set_minimizable(false).map_err(e)?;
        window.set_resizable(false).map_err(e)?;
        window.set_decorations(false).map_err(e)?;
        window.set_skip_taskbar(true).map_err(e)?;
        window.set_always_on_top(true).map_err(e)?;
    }
    update_window(app, |saved| saved.open = false);
    let monitors = app.available_monitors().map_err(|e| e.to_string())?;
    let (monitor, fraction) = pill_monitor(app, &monitors)?;
    let mon_x = monitor.position().x;
    let mon_w = monitor.size().width as i32;

    let scale = monitor.scale_factor();
    let w = (width * scale).round() as i32;
    let h = (height * scale).round() as i32;
    let pill_w = (PILL.0 * scale).round() as i32;
    let pill_x = x_from_fraction(fraction, pill_w, mon_x, mon_w);
    let x = if mode == "pill" { pill_x } else { panel_x(pill_x, pill_w, w, mon_x, mon_w) };
    let y = top_y(&monitor);

    window.set_size(PhysicalSize::new(w as u32, h as u32)).map_err(|e| e.to_string())?;
    window.set_position(PhysicalPosition::new(x, y)).map_err(|e| e.to_string())?;
    window.show().map_err(|e| e.to_string())?;
    if focus {
        if mode == "panel" && was != "panel" && !window.is_focused().unwrap_or(false) {
            focus::remember();
        }
        window.set_focus().map_err(|e| e.to_string())?;
    }
    set_current(mode);
    Ok(())
}

fn set_current(mode: &str) {
    if let Ok(mut current) = CURRENT_MODE.lock() {
        *current = mode.to_string();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clamp_keeps_the_window_inside_the_monitor() {
        assert_eq!(clamp_x(-50, 200, 0, 1920), 0);
        assert_eq!(clamp_x(1800, 200, 0, 1920), 1720);
        assert_eq!(clamp_x(500, 200, 0, 1920), 500);
        assert_eq!(clamp_x(-5000, 200, -1920, 1920), -1920);
        assert_eq!(clamp_x(5000, 200, 1920, 1920), 3640);
    }

    #[test]
    fn clamp_pins_a_window_wider_than_the_monitor_to_its_origin() {
        assert_eq!(clamp_x(300, 2000, 100, 1000), 100);
    }

    #[test]
    fn fraction_and_x_round_trip() {
        let (width, mon_x, mon_w) = (200, 1920, 2560);
        for x in [1920, 2000, 3000, 4280] {
            let f = fraction_of(x, width, mon_x, mon_w);
            assert_eq!(x_from_fraction(f, width, mon_x, mon_w), x);
        }
        assert_eq!(fraction_of(1920, width, mon_x, mon_w), 0.0);
        assert_eq!(fraction_of(4280, width, mon_x, mon_w), 1.0);
    }

    #[test]
    fn fraction_is_clamped_and_defaults_to_centre() {
        assert_eq!(fraction_of(-500, 200, 0, 1920), 0.0);
        assert_eq!(fraction_of(9000, 200, 0, 1920), 1.0);
        assert_eq!(fraction_of(10, 200, 0, 200), CENTRE);
        assert_eq!(x_from_fraction(f64::NAN, 200, 0, 1000), 400);
        assert_eq!(x_from_fraction(2.0, 200, 0, 1000), 800);
        assert_eq!(x_from_fraction(CENTRE, 200, 0, 1000), 400);
    }

    #[test]
    fn fraction_survives_a_resolution_change() {
        let f = fraction_of(860, 200, 0, 1920);
        let moved = x_from_fraction(f, 200, 0, 2560);
        assert_eq!(moved, 1180);
    }

    #[test]
    fn panel_is_centred_on_the_pill_and_clamped() {
        assert_eq!(panel_x(860, 200, 760, 0, 1920), 580);
        assert_eq!(panel_x(0, 200, 760, 0, 1920), 0);
        assert_eq!(panel_x(1720, 200, 760, 0, 1920), 1160);
    }

    #[test]
    fn picks_the_monitor_under_the_cursor_or_the_nearest() {
        let spans = [(0, 1920), (1920, 2560), (-1280, 1280)];
        assert_eq!(pick_monitor(&spans, 100), Some(0));
        assert_eq!(pick_monitor(&spans, 1920), Some(1));
        assert_eq!(pick_monitor(&spans, -1), Some(2));
        assert_eq!(pick_monitor(&spans, 9000), Some(1));
        assert_eq!(pick_monitor(&spans, -5000), Some(2));
        assert_eq!(pick_monitor(&[], 0), None);
    }

    #[test]
    fn matches_the_saved_monitor_by_name_then_by_position() {
        let known = vec![
            ("\\\\.\\DISPLAY1".to_string(), 0, 0),
            ("\\\\.\\DISPLAY2".to_string(), 1920, 0),
        ];
        let by_name = SavedPill { monitor: "\\\\.\\DISPLAY2".into(), x: 0, y: 0, fraction: 0.2 };
        assert_eq!(match_monitor(&known, &by_name), Some(1));
        let by_position = SavedPill { monitor: "gone".into(), x: 1920, y: 0, fraction: 0.2 };
        assert_eq!(match_monitor(&known, &by_position), Some(1));
        let missing = SavedPill { monitor: "gone".into(), x: 5000, y: 0, fraction: 0.2 };
        assert_eq!(match_monitor(&known, &missing), None);
        let unnamed = SavedPill { monitor: String::new(), x: 5000, y: 0, fraction: 0.2 };
        assert_eq!(match_monitor(&known, &unnamed), None);
    }

    #[test]
    fn saved_pill_round_trips_through_an_atomic_write() {
        let dir = std::env::temp_dir().join(format!("wisp-pill-{}", std::process::id()));
        let path = dir.join(PILL_FILE);
        let saved = SavedPill { monitor: "M".into(), x: 10, y: 20, fraction: 0.25 };
        write_atomic(&path, &serde_json::to_vec(&saved).unwrap()).unwrap();
        assert_eq!(read_saved(&path), Some(saved.clone()));
        let next = SavedPill { fraction: 0.75, ..saved };
        write_atomic(&path, &serde_json::to_vec(&next).unwrap()).unwrap();
        assert_eq!(read_saved(&path), Some(next));
        assert!(!path.with_extension("json.tmp").exists());
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn base64_matches_the_standard_alphabet_and_padding() {
        assert_eq!(base64(b""), "");
        assert_eq!(base64(b"f"), "Zg==");
        assert_eq!(base64(b"fo"), "Zm8=");
        assert_eq!(base64(b"foo"), "Zm9v");
        assert_eq!(base64(b"foobar"), "Zm9vYmFy");
    }

    #[test]
    fn only_small_pictures_become_data_urls() {
        let dir = std::env::temp_dir().join(format!("wisp-avatar-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let png = dir.join("a.PNG");
        fs::write(&png, b"foo").unwrap();
        assert_eq!(avatar_image(png.to_str().unwrap()).as_deref(), Some("data:image/png;base64,Zm9v"));
        let text = dir.join("a.txt");
        fs::write(&text, b"foo").unwrap();
        assert_eq!(avatar_image(text.to_str().unwrap()), None);
        assert_eq!(avatar_image(dir.join("missing.png").to_str().unwrap()), None);
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_saved_window_frame_must_be_reachable_on_a_monitor() {
        let monitors = [(0, 0, 1920, 1080)];
        let on = Frame { x: 100, y: 100, width: 1280, height: 820 };
        assert!(frame_visible(&on, &monitors));
        assert!(!frame_visible(&Frame { x: 3000, ..on }, &monitors));
        assert!(!frame_visible(&Frame { x: -1300, ..on }, &monitors));
        assert!(!frame_visible(&Frame { y: 1050, ..on }, &monitors));
        assert!(frame_visible(&Frame { x: 2000, ..on }, &[(0, 0, 1920, 1080), (1920, 0, 2560, 1440)]));
    }

    #[test]
    fn a_saved_frame_is_shrunk_and_moved_into_the_work_area() {
        let area = (0, 0, 1366, 728);
        let big = Frame { x: 100, y: 100, width: 2000, height: 1200 };
        assert_eq!(fit_frame(big, area), Frame { x: 0, y: 0, width: 1366, height: 728 });
        let low = Frame { x: 900, y: 600, width: 1280, height: 820 };
        assert_eq!(fit_frame(low, area), Frame { x: 86, y: 0, width: 1280, height: 728 });
        let ok = Frame { x: 10, y: 10, width: 900, height: 600 };
        assert_eq!(fit_frame(ok, area), ok);
    }

    #[test]
    fn saved_window_round_trips_and_defaults_to_closed() {
        let saved = SavedWindow { open: true, frame: Some(Frame { x: 1, y: 2, width: 3, height: 4 }) };
        let text = serde_json::to_string(&saved).unwrap();
        assert_eq!(serde_json::from_str::<SavedWindow>(&text).unwrap(), saved);
        assert!(!SavedWindow::default().open);
    }

    #[test]
    fn modes_have_the_mac_sizes() {
        assert_eq!(logical_size("panel"), Some((860.0, 540.0)));
        assert_eq!(logical_size("active"), Some((420.0, 32.0)));
        assert_eq!(logical_size("notice"), Some((420.0, 114.0)));
        assert_eq!(logical_size("window"), None);
    }

    #[test]
    fn unreadable_or_non_finite_saves_are_ignored() {
        let dir = std::env::temp_dir().join(format!("wisp-pill-bad-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join(PILL_FILE);
        assert_eq!(read_saved(&path), None);
        fs::write(&path, "not json").unwrap();
        assert_eq!(read_saved(&path), None);
        fs::remove_dir_all(&dir).unwrap();
    }
}
