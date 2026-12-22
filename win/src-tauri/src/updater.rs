use std::fs;
use std::path::{Path, PathBuf};
#[cfg(windows)]
use std::process::{Command, Stdio};

use serde::Deserialize;
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Manager};

use crate::logging::Logger;
use crate::sidecar::SidecarHost;
use crate::terminal::TerminalHost;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;
#[cfg(windows)]
const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;

/// What the server wrote after it verified the download against the published digest (`downloads/pending-update.json`).
const PENDING: &str = "pending-update.json";

/// Runs after this process is gone. It waits for the app to exit and does nothing if the app is still alive; hashes the
/// private copy once more right before running it; runs it silently and checks the exit code; then starts the app again
/// (the new one after a success, the old one after a failure) and leaves a line in app.log either way.
/// The paths and the digest travel in the environment, so nothing the user's folders contain can end up inside the script.
#[cfg_attr(not(windows), allow(dead_code))]
const HELPER: &str = "function Say($m) { Add-Content -LiteralPath $env:WISP_UPDATE_LOG -Value ('[{0}] update: {1}' -f [DateTimeOffset]::UtcNow.ToUnixTimeSeconds(), $m) }; \
$app = Get-Process -Id $env:WISP_UPDATE_PID -ErrorAction SilentlyContinue; \
if ($app) { $null = $app.WaitForExit(30000); if (-not $app.HasExited) { Say 'the app is still running, installer not run'; exit 1 } }; \
try { \
if ((Get-FileHash -LiteralPath $env:WISP_UPDATE_SETUP -Algorithm SHA256).Hash -ne $env:WISP_UPDATE_SHA) { Say 'the installer changed after it was checked, not run' } \
else { $run = Start-Process -FilePath $env:WISP_UPDATE_SETUP -ArgumentList '/S' -Wait -PassThru; if ($run.ExitCode -eq 0) { Say 'installed' } else { Say ('the installer failed with exit code ' + $run.ExitCode + ', the old version is started again') } } \
} catch { Say ('could not run the installer: ' + $_.Exception.Message) }; \
Start-Process -FilePath $env:WISP_UPDATE_EXE; \
Remove-Item -LiteralPath $env:WISP_UPDATE_DIR -Recurse -Force -ErrorAction SilentlyContinue";

#[derive(Deserialize)]
struct Pending {
    id: String,
    file: String,
    sha256: String,
}

fn state_dir(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app.path().local_data_dir().map_err(|e| e.to_string())?.join("wisp").join("state"))
}

fn is_sha256(text: &str) -> bool {
    text.len() == 64 && text.bytes().all(|b| b.is_ascii_hexdigit())
}

fn hex_digest(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

/// A bare file name: no folders, no drive, no stream, no dots-only trick.
fn plain_name(name: &str) -> bool {
    !name.is_empty() && name != "." && name != ".." && !name.contains(['\\', '/', ':']) && name.to_ascii_lowercase().ends_with(".exe")
}

/// The installer the server verified for `update_id`: its file in the downloads folder and the digest the server recorded.
/// Whatever the page says is only the id; the file and the digest come from the record.
fn verified(downloads: &Path, update_id: &str) -> Result<(PathBuf, String), String> {
    let text = fs::read_to_string(downloads.join(PENDING)).map_err(|_| "não há atualização verificada para instalar".to_string())?;
    let pending: Pending = serde_json::from_str(&text).map_err(|_| "registro da atualização inválido".to_string())?;
    if pending.id.is_empty() || pending.id != update_id {
        return Err("atualização desconhecida".into());
    }
    if !is_sha256(&pending.sha256) || !plain_name(&pending.file) {
        return Err("registro da atualização inválido".into());
    }
    Ok((downloads.join(&pending.file), pending.sha256.to_ascii_lowercase()))
}

/// Reads `source`, checks it against `digest`, and writes the same bytes to `target`, which is read back and checked again.
/// What runs is the copy in a folder only this app made, so swapping the original in the shared folder changes nothing.
fn stage(source: &Path, target: &Path, digest: &str) -> Result<(), String> {
    let bytes = fs::read(source).map_err(|_| "instalador ausente".to_string())?;
    if hex_digest(&bytes) != digest {
        return Err("O arquivo baixado não confere com o publicado; não foi aberto.".into());
    }
    fs::write(target, &bytes).map_err(|e| e.to_string())?;
    let copy = fs::read(target).map_err(|e| e.to_string())?;
    if hex_digest(&copy) != digest {
        let _ = fs::remove_file(target);
        return Err("A cópia do instalador não confere com o publicado; não foi aberta.".into());
    }
    Ok(())
}

/// A new folder under the state dir with a random name, made by this process (`create_dir` fails if it already exists).
/// It sits under %LOCALAPPDATA%, which only the user, SYSTEM and administrators can enter.
fn private_dir(state: &Path) -> Result<PathBuf, String> {
    let mut bytes = [0u8; 12];
    getrandom::getrandom(&mut bytes).map_err(|e| format!("sem entropia: {e}"))?;
    let name: String = bytes.iter().map(|b| format!("{b:02x}")).collect();
    let dir = state.join(format!("update-{name}"));
    fs::create_dir(&dir).map_err(|e| e.to_string())?;
    Ok(dir)
}

/// The in-app install, like Sparkle's. The page names the update by an opaque id. The digest comes from the server's own record,
/// the verified file is copied to a private folder and hashed again, the app lets go of its files (the server, the terminals)
/// and a helper installs the copy silently and relaunches the app once this process has exited.
pub fn apply(app: &AppHandle, log: &Logger, update_id: &str) -> Result<(), String> {
    let state = state_dir(app)?;
    let (source, digest) = verified(&state.join("downloads"), update_id)?;
    let dir = private_dir(&state)?;
    let installer = dir.join(source.file_name().ok_or("instalador ausente")?);
    if let Err(error) = stage(&source, &installer, &digest) {
        let _ = fs::remove_dir_all(&dir);
        return Err(error);
    }
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let log_file = app.path().local_data_dir().map_err(|e| e.to_string())?.join("wisp").join("logs").join("app.log");
    if let Err(error) = spawn_helper(&installer, &digest, &dir, &exe, &log_file) {
        let _ = fs::remove_dir_all(&dir);
        return Err(error);
    }
    log.line(&format!("update: installer staged in {}, quitting", dir.display()));
    app.state::<SidecarHost>().kill();
    app.state::<TerminalHost>().kill_all();
    app.exit(0);
    Ok(())
}

#[cfg(windows)]
fn spawn_helper(installer: &Path, digest: &str, dir: &Path, exe: &Path, log_file: &Path) -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    Command::new("powershell.exe")
        .args(["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", HELPER])
        .env("WISP_UPDATE_PID", std::process::id().to_string())
        .env("WISP_UPDATE_SETUP", installer)
        .env("WISP_UPDATE_SHA", digest)
        .env("WISP_UPDATE_DIR", dir)
        .env("WISP_UPDATE_EXE", exe)
        .env("WISP_UPDATE_LOG", log_file)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .creation_flags(CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP)
        .spawn()
        .map(|_| ())
        .map_err(|e| format!("não consegui iniciar a atualização: {e}"))
}

#[cfg(not(windows))]
fn spawn_helper(_installer: &Path, _digest: &str, _dir: &Path, _exe: &Path, _log_file: &Path) -> Result<(), String> {
    Err("a atualização no app só existe no Windows".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    const GOOD: &str = "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824";

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("wisp-updater-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn record(dir: &Path, id: &str, file: &str, sha: &str) {
        fs::write(dir.join(PENDING), format!(r#"{{"id":"{id}","file":"{file}","sha256":"{sha}"}}"#)).unwrap();
    }

    #[test]
    fn only_a_64_digit_hex_is_a_digest() {
        assert!(is_sha256(&"a".repeat(64)));
        assert!(!is_sha256(&"a".repeat(63)));
        assert!(!is_sha256(&format!("{}g", "a".repeat(63))));
    }

    #[test]
    fn the_file_name_must_be_a_bare_exe() {
        assert!(plain_name("Wisp-Setup.exe"));
        assert!(!plain_name("..\\evil.exe"));
        assert!(!plain_name("sub/evil.exe"));
        assert!(!plain_name("C:evil.exe"));
        assert!(!plain_name("notes.txt"));
        assert!(!plain_name(".."));
    }

    #[test]
    fn the_server_record_decides_the_file_and_the_digest_and_the_page_only_names_it() {
        let dir = scratch("record");
        record(&dir, "abc123", "Wisp-Setup.exe", GOOD);
        let (file, digest) = verified(&dir, "abc123").unwrap();
        assert_eq!(file, dir.join("Wisp-Setup.exe"));
        assert_eq!(digest, GOOD);
        assert!(verified(&dir, "other").is_err());
        assert!(verified(&dir, "").is_err());
        record(&dir, "abc123", "..\\evil.exe", GOOD);
        assert!(verified(&dir, "abc123").is_err());
        record(&dir, "abc123", "Wisp-Setup.exe", "zz");
        assert!(verified(&dir, "abc123").is_err());
        fs::remove_file(dir.join(PENDING)).unwrap();
        assert!(verified(&dir, "abc123").is_err());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn staging_copies_only_bytes_that_match_the_digest_and_runs_the_copy() {
        let dir = scratch("stage");
        let source = dir.join("Wisp-Setup.exe");
        fs::write(&source, b"hello").unwrap();
        let copy = dir.join("copy.exe");
        stage(&source, &copy, GOOD).unwrap();
        assert_eq!(fs::read(&copy).unwrap(), b"hello");
        fs::write(&source, b"swapped").unwrap();
        let other = dir.join("other.exe");
        assert!(stage(&source, &other, GOOD).is_err());
        assert!(!other.exists(), "a file that does not match is never copied");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn each_private_folder_is_new_and_randomly_named() {
        let dir = scratch("private");
        let a = private_dir(&dir).unwrap();
        let b = private_dir(&dir).unwrap();
        assert_ne!(a, b);
        assert!(a.file_name().unwrap().to_string_lossy().starts_with("update-"));
        assert!(a.is_dir() && b.is_dir());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_helper_checks_before_it_runs_and_after_and_has_no_path_inside_it() {
        let at = |needle: &str| HELPER.find(needle).unwrap_or_else(|| panic!("missing {needle}"));
        // The app must be gone first; if it is not, nothing runs.
        assert!(at("WaitForExit") < at("-not $app.HasExited") && at("-not $app.HasExited") < at("Get-FileHash"));
        assert!(HELPER[at("-not $app.HasExited")..].contains("exit 1"));
        // The copy is hashed right before it runs, and the exit code decides what is logged.
        assert!(at("Get-FileHash") < at("Start-Process -FilePath $env:WISP_UPDATE_SETUP"));
        assert!(HELPER.contains("'/S'") && HELPER.contains("-Wait -PassThru") && HELPER.contains("ExitCode -eq 0"));
        // The app is started again after the installer step (old or new), and failures leave a line.
        assert!(at("ExitCode -eq 0") < HELPER.rfind("Start-Process -FilePath $env:WISP_UPDATE_EXE").unwrap());
        assert!(HELPER.contains("exit code") && HELPER.contains("changed after it was checked"));
        assert!(!HELPER.contains('\\') && !HELPER.contains('"'));
    }
}
