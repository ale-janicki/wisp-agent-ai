use std::fs;
use std::path::{Path, PathBuf};
use std::thread;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, LogicalSize, Manager, Monitor, PhysicalPosition, PhysicalSize};

const PILL: (f64, f64) = (200.0, 32.0);
const PANEL: (f64, f64) = (760.0, 540.0);
const TOP_MARGIN: f64 = 6.0;
const WINDOW: (f64, f64) = (1100.0, 720.0);
const WINDOW_MIN: (f64, f64) = (900.0, 600.0);
const PILL_FILE: &str = "pill.json";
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
    let x = clamp_x(cursor_x - grab_px, width, monitor.position().x, monitor.size().width as i32);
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
    let saved = SavedPill {
        monitor: name,
        x,
        y,
        fraction: fraction_of(at.x, width, x, monitor.size().width as i32),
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

pub fn apply(app: &AppHandle, mode: &str, focus: bool) -> Result<(), String> {
    let window = app.get_webview_window("main").ok_or("janela principal ausente")?;
    let e = |err: tauri::Error| err.to_string();
    if mode == "window" {
        window.set_always_on_top(false).map_err(e)?;
        window.set_skip_taskbar(false).map_err(e)?;
        window.set_decorations(true).map_err(e)?;
        window.set_resizable(true).map_err(e)?;
        window.set_maximizable(true).map_err(e)?;
        window.set_minimizable(true).map_err(e)?;
        window.set_min_size(Some(LogicalSize::new(WINDOW_MIN.0, WINDOW_MIN.1))).map_err(e)?;
        window.set_size(LogicalSize::new(WINDOW.0, WINDOW.1)).map_err(e)?;
        window.center().map_err(e)?;
        window.show().map_err(e)?;
        if focus {
            window.set_focus().map_err(e)?;
        }
        return Ok(());
    }
    let (width, height) = match mode {
        "pill" => PILL,
        "panel" => PANEL,
        other => return Err(format!("modo desconhecido: {other}")),
    };
    if window.is_decorated().map_err(e)? {
        window.set_min_size(None::<LogicalSize<f64>>).map_err(e)?;
        window.unmaximize().map_err(e)?;
        window.set_maximizable(false).map_err(e)?;
        window.set_minimizable(false).map_err(e)?;
        window.set_resizable(false).map_err(e)?;
        window.set_decorations(false).map_err(e)?;
        window.set_skip_taskbar(true).map_err(e)?;
        window.set_always_on_top(true).map_err(e)?;
    }
    let monitors = app.available_monitors().map_err(|e| e.to_string())?;
    let (monitor, fraction) = pill_monitor(app, &monitors)?;
    let mon_x = monitor.position().x;
    let mon_w = monitor.size().width as i32;

    let scale = monitor.scale_factor();
    let w = (width * scale).round() as i32;
    let h = (height * scale).round() as i32;
    let pill_w = (PILL.0 * scale).round() as i32;
    let pill_x = x_from_fraction(fraction, pill_w, mon_x, mon_w);
    let x = if mode == "panel" { panel_x(pill_x, pill_w, w, mon_x, mon_w) } else { pill_x };
    let y = top_y(&monitor);

    window.set_size(PhysicalSize::new(w as u32, h as u32)).map_err(|e| e.to_string())?;
    window.set_position(PhysicalPosition::new(x, y)).map_err(|e| e.to_string())?;
    window.show().map_err(|e| e.to_string())?;
    if focus {
        window.set_focus().map_err(|e| e.to_string())?;
    }
    Ok(())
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
