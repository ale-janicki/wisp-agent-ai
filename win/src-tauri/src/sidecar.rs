use std::fs;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::mpsc;
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

use serde::Serialize;
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Emitter, Manager};

use crate::logging::Logger;

const CREATE_NO_WINDOW: u32 = 0x0800_0000;
const READY_TIMEOUT: Duration = Duration::from_secs(60);

#[derive(Clone, Serialize)]
#[serde(tag = "status", rename_all = "lowercase")]
pub enum SidecarState {
    /// `step` names what is being done (the Mac's "Preparando o Wisp… <label>"); `fresh` is true while the runtime is still being installed for the first time.
    Preparing { step: Option<String>, fresh: bool },
    Ready { port: u16, token: String },
    Failed { message: String, fresh: bool },
}

impl SidecarState {
    fn preparing(fresh: bool) -> Self {
        Self::Preparing { step: None, fresh }
    }
}

pub struct SidecarHost {
    state: Mutex<SidecarState>,
    child: Mutex<Option<Child>>,
}

impl Default for SidecarHost {
    fn default() -> Self {
        Self { state: Mutex::new(SidecarState::preparing(false)), child: Mutex::new(None) }
    }
}

impl SidecarHost {
    pub fn state(&self) -> SidecarState {
        self.state.lock().map(|s| s.clone()).unwrap_or(SidecarState::preparing(false))
    }

    pub fn kill(&self) {
        if let Ok(mut slot) = self.child.lock() {
            if let Some(mut child) = slot.take() {
                let _ = child.kill();
                let _ = child.wait();
            }
        }
    }

    /// Failed -> Preparing under one lock; true for exactly the caller that made the change.
    fn claim_retry(&self) -> bool {
        let Ok(mut state) = self.state.lock() else { return false };
        if matches!(*state, SidecarState::Failed { .. }) {
            *state = SidecarState::preparing(false);
            true
        } else {
            false
        }
    }

    fn publish(&self, app: &AppHandle, next: SidecarState) {
        if let Ok(mut state) = self.state.lock() {
            *state = next.clone();
        }
        let _ = app.emit("sidecar://state", next);
    }
}

pub fn start(app: AppHandle, log: Arc<Logger>) {
    thread::spawn(move || {
        let host = app.state::<SidecarHost>();
        let fresh = runtime_fresh(&app);
        host.publish(&app, SidecarState::preparing(fresh));
        match bootstrap(&app, &log, fresh) {
            Ok((port, token)) => {
                log.line(&format!("sidecar ready on 127.0.0.1:{port}"));
                host.publish(&app, SidecarState::Ready { port, token });
                watch(&app, &log);
            }
            Err(message) => {
                log.line(&format!("sidecar failed: {message}"));
                host.publish(&app, SidecarState::Failed { message, fresh });
            }
        }
    });
}

fn watch(app: &AppHandle, log: &Logger) {
    let host = app.state::<SidecarHost>();
    loop {
        thread::sleep(Duration::from_secs(3));
        let exited = {
            let Ok(mut slot) = host.child.lock() else { return };
            let Some(child) = slot.as_mut() else { return };
            match child.try_wait() {
                Ok(Some(status)) => Some(status.to_string()),
                _ => None,
            }
        };
        if let Some(status) = exited {
            log.line(&format!("sidecar exited: {status}"));
            host.publish(app, SidecarState::Failed { message: "O Wisp parou de responder".into(), fresh: false });
            return;
        }
    }
}

/// The installed server: the runtime has never been prepared on this machine while it is missing.
fn serve_path(app: &AppHandle) -> Result<PathBuf, String> {
    let root = app.path().local_data_dir().map_err(|e| e.to_string())?.join("wisp");
    Ok(root.join("runtime").join("venv").join("Scripts").join("wisp-serve.exe"))
}

fn runtime_fresh(app: &AppHandle) -> bool {
    serve_path(app).map(|serve| !serve.exists()).unwrap_or(false)
}

fn bootstrap(app: &AppHandle, log: &Arc<Logger>, fresh: bool) -> Result<(u16, String), String> {
    let resources = resource_dir(app)?;
    let root = app.path().local_data_dir().map_err(|e| e.to_string())?.join("wisp");
    let runtime = root.join("runtime");
    let venv = runtime.join("venv");
    let python = runtime.join("python");
    let stamp = runtime.join("uv.lock.sha256");
    let serve = serve_path(app)?;
    let host = app.state::<SidecarHost>();

    let lock = fs::read(resources.join("uv.lock")).map_err(|e| format!("uv.lock ausente: {e}"))?;
    let hash = format!("{:x}", Sha256::digest(&lock));
    let stamped = fs::read_to_string(&stamp).map(|s| s.trim().to_string()).unwrap_or_default();

    if !serve.exists() || stamped != hash {
        log.line("preparing runtime (uv sync)");
        host.publish(app, SidecarState::Preparing { step: Some("instalando o Python e as dependências".into()), fresh });
        fs::create_dir_all(&runtime).map_err(|e| e.to_string())?;
        sync(&resources, &venv, &python, log)?;
        fs::write(&stamp, &hash).map_err(|e| e.to_string())?;
    }
    host.publish(app, SidecarState::Preparing { step: Some("iniciando o servidor".into()), fresh });
    spawn(app, &serve, log)
}

const PYTHON_VERSION: &str = "3.13";

/// uv cannot replace a launcher exe that Claude Code is running; the hooks that do it are short, the MCP servers are not.
const SYNC_RETRIES: u32 = 3;
const SYNC_RETRY_WAIT: Duration = Duration::from_secs(2);

fn file_in_use(stderr: &str) -> bool {
    let text = stderr.to_lowercase();
    text.contains("os error 32") || text.contains("being used by another process")
}

/// `attempt` counts the uv runs already made (1 after the first failure).
fn should_retry(stderr: &str, attempt: u32) -> bool {
    file_in_use(stderr) && attempt <= SYNC_RETRIES
}

fn sync(resources: &Path, venv: &Path, python: &Path, log: &Logger) -> Result<(), String> {
    let mut attempt = 0;
    loop {
        attempt += 1;
        let mut cmd = Command::new(resources.join("uv.exe"));
        cmd.args(["sync", "--frozen", "--no-dev", "--python", PYTHON_VERSION])
            .args(["--managed-python", "--project"])
            .arg(resources)
            .env("UV_PROJECT_ENVIRONMENT", venv)
            .env("UV_PYTHON_INSTALL_DIR", python)
            .stdin(Stdio::null());
        hide(&mut cmd);
        let out = cmd.output().map_err(|e| format!("não consegui rodar o uv: {e}"))?;
        log.line(&format!("uv sync: {}", out.status));
        log.line(&String::from_utf8_lossy(&out.stdout));
        let stderr = String::from_utf8_lossy(&out.stderr).into_owned();
        log.line(&stderr);
        if out.status.success() {
            return Ok(());
        }
        if !should_retry(&stderr, attempt) {
            return Err(failure_sentence(&stderr));
        }
        log.line("uv sync: arquivo em uso, tentando de novo");
        std::thread::sleep(SYNC_RETRY_WAIT);
    }
}

/// What the pill says when `uv sync` fails: a missing connection gets the Mac's "Sem internet" sentence, anything else the generic one.
fn failure_sentence(stderr: &str) -> String {
    // Only real connection errors: a generic "failed to fetch" (404, bad certificate, a broken index) is not a missing internet.
    const OFFLINE: [&str; 9] = [
        "dns error", "could not resolve", "no such host", "name or service not known", "tcp connect error", "connection refused", "connection reset",
        "network is unreachable", "timed out",
    ];
    let text = stderr.to_lowercase();
    if file_in_use(&text) {
        "Feche o Claude Code e tente de novo — ele está usando o Wisp".into()
    } else if OFFLINE.iter().any(|needle| text.contains(needle)) {
        "Sem internet — conecte e tente de novo".into()
    } else {
        "Não consegui preparar o Wisp (detalhes em app.log)".into()
    }
}

/// "Tentar de novo" on the failed pill: only a failed sidecar is restarted, and it goes through the same bootstrap as the first start.
pub fn retry(app: &AppHandle, log: Arc<Logger>) -> bool {
    let host = app.state::<SidecarHost>();
    // The check and the change to Preparing are one step under the state lock: a second invoke sees Preparing and does nothing.
    if !host.claim_retry() {
        return false;
    }
    host.kill();
    host.publish(app, SidecarState::preparing(runtime_fresh(app)));
    start(app.clone(), log);
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_missing_connection_says_sem_internet() {
        let uv = "error: Failed to fetch: `https://pypi.org/simple/httpx/`\n  Caused by: tcp connect error: connection refused";
        assert_eq!(failure_sentence(uv), "Sem internet — conecte e tente de novo");
        assert_eq!(failure_sentence("error: request timed out"), "Sem internet — conecte e tente de novo");
        assert_eq!(failure_sentence("dns error: no such host is known"), "Sem internet — conecte e tente de novo");
    }

    #[test]
    fn any_other_failure_keeps_the_generic_sentence() {
        assert_eq!(failure_sentence("error: lockfile out of date"), "Não consegui preparar o Wisp (detalhes em app.log)");
        assert_eq!(failure_sentence(""), "Não consegui preparar o Wisp (detalhes em app.log)");
    }

    #[test]
    fn a_file_held_open_by_claude_code_asks_to_close_it() {
        let uv = "error: failed to remove file `C:\\v\\Scripts/wisp.exe`: The process cannot access the file because it is being used by another process. (os error 32)";
        assert_eq!(failure_sentence(uv), "Feche o Claude Code e tente de novo — ele está usando o Wisp");
        assert_eq!(failure_sentence("io error (os error 32)"), "Feche o Claude Code e tente de novo — ele está usando o Wisp");
    }

    #[test]
    fn only_a_file_in_use_is_retried_and_at_most_three_times() {
        let busy = "error: failed to remove file: (os error 32)";
        assert!(should_retry(busy, 1) && should_retry(busy, 2) && should_retry(busy, 3));
        assert!(!should_retry(busy, 4));
        assert!(!should_retry("error: lockfile out of date", 1));
        assert!(!should_retry("dns error: no such host", 1));
    }

    #[test]
    fn a_plain_failed_to_fetch_is_not_blamed_on_the_internet() {
        let uv = "error: Failed to fetch: `https://pypi.org/simple/httpx/`\n  Caused by: HTTP status client error (404 Not Found)";
        assert_eq!(failure_sentence(uv), "Não consegui preparar o Wisp (detalhes em app.log)");
        assert_eq!(failure_sentence("error sending request for url (certificate verify failed)"), "Não consegui preparar o Wisp (detalhes em app.log)");
    }

    #[test]
    fn only_a_failed_sidecar_can_be_claimed_for_a_retry_and_only_once() {
        let host = SidecarHost::default();
        assert!(!host.claim_retry(), "Preparing is not retried");
        *host.state.lock().unwrap() = SidecarState::Ready { port: 1, token: "t".into() };
        assert!(!host.claim_retry(), "Ready is not retried");
        *host.state.lock().unwrap() = SidecarState::Failed { message: "x".into(), fresh: false };
        assert!(host.claim_retry());
        assert!(matches!(host.state(), SidecarState::Preparing { .. }));
        assert!(!host.claim_retry(), "the second invoke finds Preparing");
    }

    #[test]
    fn many_simultaneous_retries_start_exactly_one_bootstrap() {
        let host = Arc::new(SidecarHost::default());
        *host.state.lock().unwrap() = SidecarState::Failed { message: "x".into(), fresh: false };
        let winners: usize = (0..16)
            .map(|_| {
                let host = Arc::clone(&host);
                thread::spawn(move || host.claim_retry())
            })
            .collect::<Vec<_>>()
            .into_iter()
            .map(|t| usize::from(t.join().unwrap()))
            .sum();
        assert_eq!(winners, 1);
    }

    #[test]
    fn the_page_gets_the_step_and_whether_this_is_the_first_preparation() {
        let working = SidecarState::Preparing { step: Some("iniciando o servidor".into()), fresh: true };
        assert_eq!(serde_json::to_value(&working).unwrap(), serde_json::json!({"status": "preparing", "step": "iniciando o servidor", "fresh": true}));
        let failed = SidecarState::Failed { message: "Sem internet — conecte e tente de novo".into(), fresh: true };
        assert_eq!(serde_json::to_value(&failed).unwrap(), serde_json::json!({"status": "failed", "message": "Sem internet — conecte e tente de novo", "fresh": true}));
    }

    #[test]
    fn the_ready_line_is_the_only_thing_parse_ready_accepts() {
        assert_eq!(parse_ready(r#"{"ready": true, "port": 4242}"#), Some(4242));
        assert_eq!(parse_ready("serve: hello"), None);
    }
}

fn spawn(app: &AppHandle, serve: &Path, log: &Arc<Logger>) -> Result<(u16, String), String> {
    let token = random_token()?;
    let mut cmd = Command::new(serve);
    cmd.args(["--port", "0"])
        .env("WISP_SERVE_TOKEN", &token)
        .env("PYTHONUTF8", "1")
        .stdin(Stdio::null())
        .stdout(Stdio::piped());
    match log.handle() {
        Some(file) => cmd.stderr(Stdio::from(file)),
        None => cmd.stderr(Stdio::null()),
    };
    hide(&mut cmd);
    let mut child = cmd.spawn().map_err(|e| format!("não consegui iniciar o servidor: {e}"))?;
    let stdout = child.stdout.take().ok_or("sem stdout do servidor")?;

    let (tx, rx) = mpsc::channel();
    let reader_log = Arc::clone(log);
    thread::spawn(move || {
        let mut announced = false;
        for line in BufReader::new(stdout).lines().map_while(Result::ok) {
            if !announced {
                if let Some(port) = parse_ready(&line) {
                    announced = true;
                    let _ = tx.send(port);
                    continue;
                }
            }
            reader_log.line(&format!("serve: {line}"));
        }
    });

    app.state::<SidecarHost>().child.lock().map_err(|e| e.to_string())?.replace(child);
    match rx.recv_timeout(READY_TIMEOUT) {
        Ok(port) => Ok((port, token)),
        Err(_) => {
            app.state::<SidecarHost>().kill();
            Err("O servidor do Wisp não respondeu a tempo (detalhes em app.log)".into())
        }
    }
}

fn parse_ready(line: &str) -> Option<u16> {
    let value: serde_json::Value = serde_json::from_str(line.trim()).ok()?;
    if value.get("ready")?.as_bool()? {
        u16::try_from(value.get("port")?.as_u64()?).ok()
    } else {
        None
    }
}

fn random_token() -> Result<String, String> {
    let mut bytes = [0u8; 32];
    getrandom::getrandom(&mut bytes).map_err(|e| format!("sem entropia: {e}"))?;
    Ok(bytes.iter().map(|b| format!("{b:02x}")).collect())
}

pub(crate) fn resource_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = match std::env::var_os("WISP_RESOURCE_DIR") {
        Some(dir) => PathBuf::from(dir),
        None => app.path().resource_dir().map_err(|e| e.to_string())?,
    };
    let text = dir.to_string_lossy();
    Ok(match text.strip_prefix(r"\\?\") {
        Some(rest) => PathBuf::from(rest),
        None => dir,
    })
}

#[cfg(windows)]
fn hide(cmd: &mut Command) {
    use std::os::windows::process::CommandExt;
    cmd.creation_flags(CREATE_NO_WINDOW);
}

#[cfg(not(windows))]
fn hide(_cmd: &mut Command) {
    let _ = CREATE_NO_WINDOW;
}
