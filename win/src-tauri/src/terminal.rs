use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc;
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use portable_pty::{native_pty_system, ChildKiller, CommandBuilder, MasterPty, PtySize};
use serde::Serialize;
use tauri::ipc::Channel;
use tauri::State;

#[cfg_attr(not(windows), allow(dead_code))]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;
#[cfg(windows)]
const NULL_DEVICE: &str = "NUL";
#[cfg(not(windows))]
const NULL_DEVICE: &str = "/dev/null";
const GIT_TIMEOUT: Duration = Duration::from_secs(1);
const HISTORY_TAIL_BYTES: u64 = 4_000_000;
const MAX_LISTED: usize = 5_000;

#[derive(Clone, Serialize)]
#[serde(tag = "event", rename_all = "camelCase")]
pub enum PtyEvent {
    Output { text: String },
    Exit { code: Option<u32> },
    /// The folder the shell process is in now, read from outside, so a shell with no marks is followed too.
    Directory { path: String },
}

/// How often the shell process's folder is read.
const CWD_POLL: Duration = Duration::from_millis(500);

/// The folder as the shell would print it: no trailing separator, except on a drive root (`C:\`).
fn normalize_cwd(raw: &str) -> String {
    let trimmed = raw.trim_end_matches(['\\', '/']);
    if trimmed.len() == 2 && trimmed.ends_with(':') {
        format!("{trimmed}\\")
    } else {
        trimmed.to_string()
    }
}

/// The current folder of a process, read from its own PEB (`RTL_USER_PROCESS_PARAMETERS.CurrentDirectory`).
/// cmd and Git Bash keep it up to date; PowerShell does not move it with Set-Location, so for it the marks (or an OSC 9;9 in
/// its prompt) are the way. None when the process is gone, not readable, or not the same bitness as the app.
#[cfg(all(windows, target_pointer_width = "64"))]
fn process_cwd(pid: u32) -> Option<String> {
    use std::ffi::c_void;
    use windows_sys::Win32::Foundation::{CloseHandle, HANDLE};
    use windows_sys::Win32::System::Threading::OpenProcess;

    const PROCESS_VM_READ: u32 = 0x0010;
    const PROCESS_QUERY_LIMITED_INFORMATION: u32 = 0x1000;
    /// Offsets in a 64-bit PEB and RTL_USER_PROCESS_PARAMETERS.
    const PEB_PROCESS_PARAMETERS: usize = 0x20;
    const PARAMS_CURRENT_DIRECTORY: usize = 0x38;
    const MAX_PATH_BYTES: usize = 32_767 * 2;

    #[repr(C)]
    struct ProcessBasicInformation {
        exit_status: i32,
        peb: *mut c_void,
        affinity_mask: usize,
        base_priority: i32,
        process_id: usize,
        parent_process_id: usize,
    }

    #[link(name = "ntdll")]
    extern "system" {
        fn NtQueryInformationProcess(process: HANDLE, class: u32, info: *mut c_void, length: u32, returned: *mut u32) -> i32;
    }
    #[link(name = "kernel32")]
    extern "system" {
        fn ReadProcessMemory(process: HANDLE, base: *const c_void, buffer: *mut c_void, size: usize, read: *mut usize) -> i32;
        fn IsWow64Process2(process: HANDLE, process_machine: *mut u16, native_machine: *mut u16) -> i32;
    }

    unsafe fn read<T: Copy>(process: HANDLE, address: usize) -> Option<T> {
        let mut value = std::mem::MaybeUninit::<T>::uninit();
        let mut got = 0usize;
        let ok = ReadProcessMemory(process, address as *const c_void, value.as_mut_ptr() as *mut c_void, std::mem::size_of::<T>(), &mut got);
        (ok != 0 && got == std::mem::size_of::<T>()).then(|| value.assume_init())
    }

    unsafe {
        let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_VM_READ, 0, pid);
        if process.is_null() {
            return None;
        }
        let found = (|| {
            // A 32-bit child (WOW64) has another PEB layout: not read. A process machine of 0 (UNKNOWN) means it is not WOW64.
            let (mut machine, mut native) = (0u16, 0u16);
            if IsWow64Process2(process, &mut machine, &mut native) == 0 || machine != 0 {
                return None;
            }
            let mut info: ProcessBasicInformation = std::mem::zeroed();
            let status = NtQueryInformationProcess(
                process,
                0,
                &mut info as *mut ProcessBasicInformation as *mut c_void,
                std::mem::size_of::<ProcessBasicInformation>() as u32,
                std::ptr::null_mut(),
            );
            if status != 0 || info.peb.is_null() {
                return None;
            }
            let params: usize = read(process, info.peb as usize + PEB_PROCESS_PARAMETERS)?;
            // A UNICODE_STRING: length and capacity in bytes (u16 each), then the pointer at +8.
            let length: u16 = read(process, params + PARAMS_CURRENT_DIRECTORY)?;
            let buffer: usize = read(process, params + PARAMS_CURRENT_DIRECTORY + 8)?;
            let bytes = length as usize;
            if bytes == 0 || bytes % 2 != 0 || bytes > MAX_PATH_BYTES || buffer == 0 {
                return None;
            }
            let mut units = vec![0u16; bytes / 2];
            let mut got = 0usize;
            let ok = ReadProcessMemory(process, buffer as *const c_void, units.as_mut_ptr() as *mut c_void, bytes, &mut got);
            (ok != 0 && got == bytes).then(|| String::from_utf16_lossy(&units))
        })();
        CloseHandle(process);
        found.map(|raw| normalize_cwd(&raw))
    }
}

#[cfg(not(all(windows, target_pointer_width = "64")))]
fn process_cwd(_pid: u32) -> Option<String> {
    None
}

struct PtySession {
    serial: u64,
    master: Arc<Mutex<Box<dyn MasterPty + Send>>>,
    writer: Arc<Mutex<Box<dyn Write + Send>>>,
    killer: Box<dyn ChildKiller + Send + Sync>,
    _job: Job,
}

impl PtySession {
    fn end(mut self) {
        let _ = self.killer.kill();
    }
}

type Sessions = Arc<Mutex<HashMap<String, PtySession>>>;

#[derive(Default)]
pub struct TerminalHost {
    sessions: Sessions,
}

impl TerminalHost {
    pub fn kill_all(&self) {
        let all: Vec<PtySession> = match self.sessions.lock() {
            Ok(mut map) => map.drain().map(|(_, session)| session).collect(),
            Err(_) => return,
        };
        for session in all {
            session.end();
        }
    }
}

#[cfg(windows)]
struct Job(windows_sys::Win32::Foundation::HANDLE);

#[cfg(windows)]
unsafe impl Send for Job {}

#[cfg(windows)]
impl Job {
    fn holding(process: Option<std::os::windows::io::RawHandle>) -> Job {
        use windows_sys::Win32::Foundation::{CloseHandle, HANDLE};
        use windows_sys::Win32::System::JobObjects::{
            AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation, SetInformationJobObject,
            JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
        };
        unsafe {
            let job: HANDLE = CreateJobObjectW(std::ptr::null(), std::ptr::null());
            if job.is_null() {
                return Job(std::ptr::null_mut());
            }
            let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
            info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            let limited = SetInformationJobObject(
                job,
                JobObjectExtendedLimitInformation,
                &info as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION as *const std::ffi::c_void,
                std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
            );
            let assigned = match process {
                Some(handle) if limited != 0 => AssignProcessToJobObject(job, handle as HANDLE),
                _ => 0,
            };
            if assigned == 0 {
                CloseHandle(job);
                return Job(std::ptr::null_mut());
            }
            Job(job)
        }
    }
}

#[cfg(windows)]
impl Drop for Job {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe { windows_sys::Win32::Foundation::CloseHandle(self.0) };
        }
    }
}

#[cfg(not(windows))]
struct Job;

#[cfg(not(windows))]
impl Job {
    fn holding(_process: Option<*mut std::ffi::c_void>) -> Job {
        Job
    }
}

static SERIAL: AtomicU64 = AtomicU64::new(1);

fn take(sessions: &Sessions, id: &str) -> Option<PtySession> {
    sessions.lock().ok().and_then(|mut map| map.remove(id))
}

fn take_serial(sessions: &Sessions, id: &str, serial: u64) -> Option<PtySession> {
    let mut map = sessions.lock().ok()?;
    if map.get(id).map(|s| s.serial) == Some(serial) {
        map.remove(id)
    } else {
        None
    }
}

const PROGRAMS: [(&str, &str, &str); 4] = [
    ("pwsh", "pwsh.exe", "PowerShell 7"),
    ("powershell", "powershell.exe", "Windows PowerShell"),
    ("bash", "bash.exe", "Git Bash"),
    ("cmd", "cmd.exe", "Prompt de Comando"),
];

fn find_in_path(name: &str) -> Option<PathBuf> {
    let path = std::env::var_os("PATH")?;
    std::env::split_paths(&path).map(|dir| dir.join(name)).find(|candidate| candidate.is_file())
}

/// True when `root` is a Git for Windows install: `bin\bash.exe` beside `usr\bin`, and either `cmd\git.exe` or `mingw64`.
/// A lone `bash.exe` (the WSL launcher, a shim, a planted file) does not pass.
fn is_git_for_windows(root: &Path) -> bool {
    root.join("bin").join("bash.exe").is_file()
        && root.join("usr").join("bin").is_dir()
        && (root.join("cmd").join("git.exe").is_file() || root.join("mingw64").is_dir())
}

/// The first candidate folder that is a Git for Windows install and is not a place anyone can drop files into by
/// accident: never a drive root, never the user profile or one of its parents.
fn pick_git_root(candidates: impl IntoIterator<Item = PathBuf>, profile: Option<&Path>) -> Option<PathBuf> {
    candidates.into_iter().find(|root| {
        root.parent().is_some() && !profile.is_some_and(|home| home.starts_with(root)) && is_git_for_windows(root)
    })
}

/// `InstallPath` of the Git for Windows installer (machine-wide, then per-user).
#[cfg(windows)]
fn git_registry_install_path() -> Option<PathBuf> {
    let system = std::env::var_os("SystemRoot")?;
    let reg = PathBuf::from(system).join("System32").join("reg.exe");
    for hive in ["HKLM", "HKCU"] {
        let mut command = Command::new(&reg);
        command.args(["query", &format!(r"{hive}\Software\GitForWindows"), "/v", "InstallPath"]).stdin(Stdio::null()).stderr(Stdio::null());
        std::os::windows::process::CommandExt::creation_flags(&mut command, CREATE_NO_WINDOW);
        let Ok(output) = command.output() else { continue };
        if !output.status.success() {
            continue;
        }
        let text = String::from_utf8_lossy(&output.stdout);
        if let Some(line) = text.lines().find(|line| line.trim_start().starts_with("InstallPath")) {
            if let Some((_, value)) = line.split_once("REG_SZ") {
                return Some(PathBuf::from(value.trim()));
            }
        }
    }
    None
}
#[cfg(not(windows))]
fn git_registry_install_path() -> Option<PathBuf> {
    None
}

/// Where the Git for Windows installer puts Git: Program Files (any bitness) and, for a per-user install, `LOCALAPPDATA\Programs\Git`.
fn standard_git_roots(var: impl Fn(&str) -> Option<std::ffi::OsString>) -> Vec<PathBuf> {
    [("ProgramFiles", "Git"), ("ProgramW6432", "Git"), ("ProgramFiles(x86)", "Git"), ("LOCALAPPDATA", r"Programs\Git")]
        .iter()
        .filter_map(|(variable, rest)| var(variable).map(|base| PathBuf::from(base).join(rest)))
        .collect()
}

/// Git for Windows' bash. `bash.exe` on the PATH is usually the WSL launcher in System32, so it is looked up
/// only inside a verified Git for Windows install: the registry path, the usual install folders, then the install git.exe sits in.
fn find_git_bash() -> Option<PathBuf> {
    let mut roots: Vec<PathBuf> = Vec::new();
    roots.extend(git_registry_install_path());
    roots.extend(standard_git_roots(|variable| std::env::var_os(variable)));
    if let Some(git) = find_in_path("git.exe") {
        roots.extend(git.ancestors().skip(1).take(3).map(Path::to_path_buf));
    }
    let profile = std::env::var_os("USERPROFILE").map(PathBuf::from);
    pick_git_root(roots, profile.as_deref()).map(|root| root.join("bin").join("bash.exe"))
}

fn find_program(shell: &str) -> Option<PathBuf> {
    let (_, exe, _) = PROGRAMS.iter().find(|(name, _, _)| *name == shell)?;
    if shell == "bash" {
        find_git_bash()
    } else {
        find_in_path(exe)
    }
}

/// The per-user folder for the scripts the shells source at start-up.
fn integration_dir() -> Result<PathBuf, String> {
    let base = std::env::var_os("LOCALAPPDATA").or_else(|| std::env::var_os("TEMP")).ok_or_else(|| "sem pasta de dados".to_string())?;
    let dir = PathBuf::from(base).join("Wisp").join("terminal");
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir)
}

/// Writes a script the shell reads, only when it differs from what is there (shells that run at the same time read the same file).
fn write_script(name: &str, content: &str) -> Result<PathBuf, String> {
    let path = integration_dir()?.join(name);
    let same = |path: &Path| fs::read_to_string(path).map(|existing| existing == content).unwrap_or(false);
    if same(&path) {
        return Ok(path);
    }
    let staged = path.with_extension(format!("{}.tmp", SERIAL.fetch_add(1, Ordering::Relaxed)));
    fs::write(&staged, content).map_err(|e| e.to_string())?;
    if fs::rename(&staged, &path).is_err() {
        let _ = fs::remove_file(&staged);
        if !same(&path) {
            return Err("não consegui gravar o script do shell".to_string());
        }
    }
    Ok(path)
}

/// The prompt cmd shows, with the marks the blocks need (`cwd`, `A`, `B`); the hook script writes the rest.
fn cmd_prompt(nonce: &str) -> String {
    format!("$E]6973;{nonce};cwd=$P$E\\$E]6973;{nonce};A$E\\$P$G$E]6973;{nonce};B$E\\")
}

fn merge_path(machine: Option<String>, user: Option<String>, inherited: &str) -> String {
    if machine.is_none() && user.is_none() {
        return inherited.to_string();
    }
    let complete = machine.is_some() && user.is_some();
    let mut parts: Vec<String> = Vec::new();
    let mut sources = vec![machine.unwrap_or_default(), user.unwrap_or_default()];
    if !complete {
        sources.push(inherited.to_string());
    }
    for source in &sources {
        for entry in source.split(';') {
            let entry = entry.trim();
            if entry.is_empty() || parts.iter().any(|seen| seen.eq_ignore_ascii_case(entry)) {
                continue;
            }
            parts.push(entry.to_string());
        }
    }
    parts.join(";")
}

#[cfg(windows)]
fn registry_path(root: windows_sys::Win32::System::Registry::HKEY, subkey: &str) -> Option<String> {
    use windows_sys::Win32::System::Environment::ExpandEnvironmentStringsW;
    use windows_sys::Win32::System::Registry::{RegGetValueW, RRF_NOEXPAND, RRF_RT_REG_EXPAND_SZ, RRF_RT_REG_SZ};

    let wide = |text: &str| -> Vec<u16> { text.encode_utf16().chain(std::iter::once(0)).collect() };
    let key = wide(subkey);
    let name = wide("Path");
    let flags = RRF_RT_REG_SZ | RRF_RT_REG_EXPAND_SZ | RRF_NOEXPAND;
    let mut bytes: u32 = 0;
    let status = unsafe { RegGetValueW(root, key.as_ptr(), name.as_ptr(), flags, std::ptr::null_mut(), std::ptr::null_mut(), &mut bytes) };
    if status != 0 || bytes == 0 {
        return None;
    }
    let mut raw: Vec<u16> = vec![0; bytes as usize / 2 + 1];
    let mut capacity = (raw.len() * 2) as u32;
    let status = unsafe { RegGetValueW(root, key.as_ptr(), name.as_ptr(), flags, std::ptr::null_mut(), raw.as_mut_ptr().cast(), &mut capacity) };
    if status != 0 {
        return None;
    }
    let len = raw.iter().position(|unit| *unit == 0).unwrap_or(raw.len());
    let mut source: Vec<u16> = raw[..len].to_vec();
    source.push(0);
    let needed = unsafe { ExpandEnvironmentStringsW(source.as_ptr(), std::ptr::null_mut(), 0) };
    if needed == 0 {
        return None;
    }
    let mut out: Vec<u16> = vec![0; needed as usize];
    let written = unsafe { ExpandEnvironmentStringsW(source.as_ptr(), out.as_mut_ptr(), needed) };
    if written == 0 || written > needed {
        return None;
    }
    let end = out.iter().position(|unit| *unit == 0).unwrap_or(out.len());
    Some(String::from_utf16_lossy(&out[..end]))
}

#[cfg(windows)]
fn fresh_path() -> Option<String> {
    use windows_sys::Win32::System::Registry::{HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE};

    let machine = registry_path(HKEY_LOCAL_MACHINE, r"SYSTEM\CurrentControlSet\Control\Session Manager\Environment");
    let user = registry_path(HKEY_CURRENT_USER, "Environment");
    if machine.is_none() && user.is_none() {
        return None;
    }
    let inherited = std::env::var("PATH").unwrap_or_default();
    Some(merge_path(machine, user, &inherited))
}

#[derive(Serialize)]
pub struct ShellInfo {
    id: &'static str,
    label: &'static str,
}

#[tauri::command]
pub fn terminal_shells() -> Vec<ShellInfo> {
    PROGRAMS
        .iter()
        .filter(|(id, _, _)| find_program(id).is_some())
        .map(|(id, _, label)| ShellInfo { id: *id, label: *label })
        .collect()
}

#[tauri::command]
pub fn terminal_home() -> String {
    std::env::var("USERPROFILE").or_else(|_| std::env::var("HOME")).unwrap_or_else(|_| "C:\\".to_string())
}

fn is_withheld(key: &str) -> bool {
    let key = key.to_ascii_uppercase();
    key.starts_with("WISP_")
        || key.starts_with("CLAUDE_CODE_")
        || key.starts_with("CODEX_")
        || ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "OPENAI_API_KEY", "CLAUDE_CONFIG_DIR", "CLAUDECODE", "COLUMNS", "LINES"].contains(&key.as_str())
}

const BASE64: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

fn base64(input: &[u8]) -> String {
    let mut out = String::with_capacity((input.len() + 2) / 3 * 4);
    for chunk in input.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = chunk.get(1).copied().unwrap_or(0) as u32;
        let b2 = chunk.get(2).copied().unwrap_or(0) as u32;
        let n = (b0 << 16) | (b1 << 8) | b2;
        out.push(BASE64[((n >> 18) & 63) as usize] as char);
        out.push(BASE64[((n >> 12) & 63) as usize] as char);
        out.push(if chunk.len() > 1 { BASE64[((n >> 6) & 63) as usize] as char } else { '=' });
        out.push(if chunk.len() > 2 { BASE64[(n & 63) as usize] as char } else { '=' });
    }
    out
}

fn encoded_command(script: &str) -> String {
    let bytes: Vec<u8> = script.encode_utf16().flat_map(|unit| unit.to_le_bytes()).collect();
    base64(&bytes)
}

fn decode_chunk(pending: &mut Vec<u8>) -> String {
    let mut out = String::new();
    let mut start = 0;
    loop {
        match std::str::from_utf8(&pending[start..]) {
            Ok(text) => {
                out.push_str(text);
                start = pending.len();
                break;
            }
            Err(err) => {
                let good = start + err.valid_up_to();
                out.push_str(&String::from_utf8_lossy(&pending[start..good]));
                match err.error_len() {
                    Some(len) => {
                        out.push('\u{FFFD}');
                        start = good + len;
                    }
                    None => {
                        start = good;
                        break;
                    }
                }
            }
        }
    }
    pending.drain(..start);
    out
}

/// The Windows user locale name (`pt-BR`), or None where it cannot be read.
#[cfg(windows)]
fn ui_locale() -> Option<String> {
    #[link(name = "kernel32")]
    extern "system" {
        fn GetUserDefaultLocaleName(name: *mut u16, length: i32) -> i32;
    }
    let mut buffer = [0u16; 85];
    let written = unsafe { GetUserDefaultLocaleName(buffer.as_mut_ptr(), buffer.len() as i32) };
    (written > 1).then(|| String::from_utf16_lossy(&buffer[..written as usize - 1]))
}

#[cfg(not(windows))]
fn ui_locale() -> Option<String> {
    None
}

/// `pt-BR` as `pt_BR.UTF-8`; a locale that is not language-REGION (`en`, `` or `sr-Latn-RS`) takes the Mac's default.
fn lang_from_locale(locale: Option<&str>) -> String {
    const DEFAULT: &str = "en_US.UTF-8";
    let Some(locale) = locale else { return DEFAULT.to_string() };
    let mut parts = locale.split(['-', '_']);
    let (Some(language), Some(region), None) = (parts.next(), parts.next(), parts.next()) else { return DEFAULT.to_string() };
    let valid = language.len() >= 2 && language.chars().all(|c| c.is_ascii_lowercase()) && region.len() == 2 && region.chars().all(|c| c.is_ascii_uppercase());
    if valid {
        format!("{language}_{region}.UTF-8")
    } else {
        DEFAULT.to_string()
    }
}

/// A UNC (`\\host\share`) or device (`\\?\`, `\\.\`) path, which reaches the network or a device as soon as it is looked at.
fn is_network_path(path: &str) -> bool {
    // Win32 treats any two leading separators, mixed or not (`\\`, `//`, `\/`, `/\`), as UNC or device paths.
    let mut chars = path.chars();
    matches!((chars.next(), chars.next()), (Some('\\' | '/'), Some('\\' | '/')))
}

/// The folder a shell starts in: the one asked for when it is a local folder that exists, else home (when that is local too).
fn spawn_cwd(cwd: Option<&str>, home: &str) -> Option<String> {
    let usable = |dir: &str| !is_network_path(dir) && Path::new(dir).is_dir();
    cwd.filter(|dir| usable(dir)).or(Some(home).filter(|dir| usable(dir))).map(str::to_string)
}

/// The process to start for a shell: its program, arguments, environment and folder.
fn build_command(shell: &str, cwd: Option<&str>, nonce: Option<&str>, integration: Option<&str>) -> Result<CommandBuilder, String> {
    let (_, exe, _) = PROGRAMS.iter().find(|(name, _, _)| *name == shell).ok_or_else(|| format!("shell desconhecido: {shell}"))?;
    let program = find_program(shell).ok_or_else(|| format!("{exe} não encontrado"))?;

    let mut command = CommandBuilder::new(&program);
    for (key, _) in std::env::vars() {
        if is_withheld(&key) {
            command.env_remove(&key);
        }
    }
    #[cfg(windows)]
    if let Some(path) = fresh_path() {
        command.env("PATH", path);
    }
    command.env("TERM", "xterm-256color");
    command.env("TERM_PROGRAM", "Wisp");
    command.env("TERM_PROGRAM_VERSION", env!("CARGO_PKG_VERSION"));
    command.env("COLORTERM", "truecolor");
    // As on the Mac, a LANG the user already has is kept; otherwise it comes from the system's language.
    if std::env::var_os("LANG").map_or(true, |lang| lang.is_empty()) {
        command.env("LANG", lang_from_locale(ui_locale().as_deref()));
    }
    if let Some(nonce) = nonce {
        command.env("WISP_MARK_NONCE", nonce);
    }
    match shell {
        "pwsh" | "powershell" => {
            command.arg("-NoLogo");
            if let Some(script) = integration {
                command.arg("-NoProfile");
                command.arg("-NoExit");
                command.arg("-EncodedCommand");
                command.arg(encoded_command(script));
            }
        }
        "bash" => {
            // /etc/profile moves to $HOME unless told to stay, and the pane starts in the folder it was given.
            command.env("CHERE_INVOKING", "1");
            match integration {
                Some(script) => {
                    let rc = write_script("wisp.bashrc", script)?;
                    command.arg("--init-file");
                    command.arg(rc.to_string_lossy().replace('\\', "/"));
                    command.arg("-i");
                }
                None => {
                    command.arg("--login");
                    command.arg("-i");
                }
            }
        }
        "cmd" => {
            if let (Some(script), Some(nonce)) = (integration, nonce) {
                if nonce.is_empty() || !nonce.chars().all(|c| c.is_ascii_alphanumeric()) {
                    return Err("marca inválida".to_string());
                }
                let hook = write_script("wisp-hook.cmd", script)?;
                command.env("WISP_CMD_HOOK", hook.as_os_str());
                command.env("PROMPT", cmd_prompt(nonce));
            }
        }
        _ => {}
    }
    // Never a network or device path: looking at one reaches out to a host a program named.
    if let Some(dir) = spawn_cwd(cwd, &terminal_home()) {
        command.cwd(dir);
    }
    Ok(command)
}

#[tauri::command(async)]
#[allow(clippy::too_many_arguments)]
pub fn terminal_spawn(
    host: State<'_, TerminalHost>,
    id: String,
    shell: String,
    cwd: Option<String>,
    cols: u16,
    rows: u16,
    nonce: Option<String>,
    integration: Option<String>,
    on_event: Channel<PtyEvent>,
) -> Result<(), String> {
    let command = build_command(&shell, cwd.as_deref(), nonce.as_deref(), integration.as_deref())?;

    let pair = native_pty_system()
        .openpty(PtySize { rows: rows.max(1), cols: cols.max(2), pixel_width: 0, pixel_height: 0 })
        .map_err(|e| e.to_string())?;
    let mut child = pair.slave.spawn_command(command).map_err(|e| e.to_string())?;
    drop(pair.slave);
    let mut reader = pair.master.try_clone_reader().map_err(|e| e.to_string())?;
    let writer = pair.master.take_writer().map_err(|e| e.to_string())?;
    let killer = child.clone_killer();
    let pid = child.process_id();
    #[cfg(windows)]
    let job = Job::holding(child.as_raw_handle());
    #[cfg(not(windows))]
    let job = Job::holding(None);

    let serial = SERIAL.fetch_add(1, Ordering::Relaxed);
    let old = {
        let mut map = host.sessions.lock().map_err(|_| "terminal ocupado".to_string())?;
        map.insert(
            id.clone(),
            PtySession { serial, master: Arc::new(Mutex::new(pair.master)), writer: Arc::new(Mutex::new(writer)), killer, _job: job },
        )
    };
    if let Some(old) = old {
        old.end();
    }

    let (done_tx, done_rx) = mpsc::channel::<Option<u32>>();
    let sessions = Arc::clone(&host.sessions);
    let waiting_id = id.clone();
    thread::spawn(move || {
        let code = child.wait().ok().map(|status| status.exit_code());
        drop(take_serial(&sessions, &waiting_id, serial));
        let _ = done_tx.send(code);
    });
    if let Some(pid) = pid {
        // The shell's folder, read from outside while the session lives: the first reading is the baseline, a change is reported.
        let sessions = Arc::clone(&host.sessions);
        let events = on_event.clone();
        let watched = id.clone();
        thread::spawn(move || {
            let mut last = process_cwd(pid);
            loop {
                thread::sleep(CWD_POLL);
                let alive = sessions.lock().map(|map| map.get(&watched).is_some_and(|s| s.serial == serial)).unwrap_or(false);
                if !alive {
                    return;
                }
                if let Some(path) = process_cwd(pid) {
                    if last.as_deref() != Some(path.as_str()) {
                        last = Some(path.clone());
                        if events.send(PtyEvent::Directory { path }).is_err() {
                            return;
                        }
                    }
                }
            }
        });
    }
    let sessions = Arc::clone(&host.sessions);
    thread::spawn(move || {
        let mut pending: Vec<u8> = Vec::new();
        let mut buffer = [0u8; 8192];
        loop {
            match reader.read(&mut buffer) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    pending.extend_from_slice(&buffer[..n]);
                    let text = decode_chunk(&mut pending);
                    if !text.is_empty() && on_event.send(PtyEvent::Output { text }).is_err() {
                        if let Some(session) = take_serial(&sessions, &id, serial) {
                            session.end();
                        }
                        return;
                    }
                }
            }
        }
        let code = done_rx.recv_timeout(Duration::from_secs(5)).ok().flatten();
        let _ = on_event.send(PtyEvent::Exit { code });
    });
    Ok(())
}

fn handles(host: &TerminalHost, id: &str) -> Result<(Arc<Mutex<Box<dyn Write + Send>>>, Arc<Mutex<Box<dyn MasterPty + Send>>>), String> {
    let map = host.sessions.lock().map_err(|_| "terminal ocupado".to_string())?;
    let session = map.get(id).ok_or_else(|| "sessão encerrada".to_string())?;
    Ok((Arc::clone(&session.writer), Arc::clone(&session.master)))
}

#[tauri::command(async)]
pub fn terminal_write(host: State<'_, TerminalHost>, id: String, data: String) -> Result<(), String> {
    let (writer, _) = handles(&host, &id)?;
    let mut writer = writer.lock().map_err(|_| "terminal ocupado".to_string())?;
    writer.write_all(data.as_bytes()).map_err(|e| e.to_string())?;
    writer.flush().map_err(|e| e.to_string())
}

#[tauri::command(async)]
pub fn terminal_resize(host: State<'_, TerminalHost>, id: String, cols: u16, rows: u16) -> Result<(), String> {
    let (_, master) = handles(&host, &id)?;
    let master = master.lock().map_err(|_| "terminal ocupado".to_string())?;
    master
        .resize(PtySize { rows: rows.max(1), cols: cols.max(2), pixel_width: 0, pixel_height: 0 })
        .map_err(|e| e.to_string())
}

#[tauri::command(async)]
pub fn terminal_kill(host: State<'_, TerminalHost>, id: String) -> Result<(), String> {
    if let Some(session) = take(&host.sessions, &id) {
        session.end();
    }
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DirEntryInfo {
    name: String,
    is_dir: bool,
}

#[tauri::command(async)]
pub fn terminal_list_dir(path: String) -> Vec<DirEntryInfo> {
    if is_network_path(&path) {
        return Vec::new();
    }
    let Ok(entries) = fs::read_dir(&path) else { return Vec::new() };
    entries
        .flatten()
        .take(MAX_LISTED)
        .map(|entry| DirEntryInfo { name: entry.file_name().to_string_lossy().into_owned(), is_dir: entry.path().is_dir() })
        .collect()
}

const EXECUTABLE_EXTENSIONS: [&str; 5] = ["exe", "cmd", "bat", "com", "ps1"];

#[tauri::command(async)]
pub fn terminal_executables() -> Vec<String> {
    let Some(path) = std::env::var_os("PATH") else { return Vec::new() };
    let mut seen = HashSet::new();
    let mut names = Vec::new();
    for dir in std::env::split_paths(&path) {
        let Ok(entries) = fs::read_dir(&dir) else { continue };
        for entry in entries.flatten() {
            let file = entry.path();
            let Some(extension) = file.extension().and_then(|e| e.to_str()) else { continue };
            if !EXECUTABLE_EXTENSIONS.contains(&extension.to_ascii_lowercase().as_str()) {
                continue;
            }
            let Some(stem) = file.file_stem().and_then(|s| s.to_str()) else { continue };
            if seen.insert(stem.to_ascii_lowercase()) {
                names.push(stem.to_string());
            }
        }
    }
    names
}

#[derive(Serialize)]
pub struct GitRaw {
    porcelain: String,
    shortstat: String,
}

fn run_git(directory: &str, args: &[&str]) -> Option<String> {
    let mut command = Command::new("git");
    command
        .args(["-c", "core.fsmonitor=false", "-c"])
        .arg(format!("core.hooksPath={NULL_DEVICE}"))
        .args(["-c", "core.untrackedCache=false"])
        .arg("-C")
        .arg(directory)
        .args(args)
        .env("GIT_OPTIONAL_LOCKS", "0")
        .env("LC_ALL", "C")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    let mut child = command.spawn().ok()?;
    let mut stdout = child.stdout.take()?;
    let reader = thread::spawn(move || {
        let mut data = Vec::new();
        let _ = stdout.read_to_end(&mut data);
        data
    });
    let deadline = Instant::now() + GIT_TIMEOUT;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break Some(status),
            Ok(None) if Instant::now() < deadline => thread::sleep(Duration::from_millis(10)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                break None;
            }
        }
    };
    let data = reader.join().ok()?;
    match status {
        Some(status) if status.success() => Some(String::from_utf8_lossy(&data).into_owned()),
        _ => None,
    }
}

#[tauri::command(async)]
pub fn terminal_git_status(directory: String) -> Option<GitRaw> {
    if is_network_path(&directory) || !Path::new(&directory).is_dir() {
        return None;
    }
    let porcelain = run_git(&directory, &["status", "--porcelain=v2", "--branch"])?;
    let shortstat = run_git(&directory, &["diff", "HEAD", "--shortstat"]).unwrap_or_default();
    Some(GitRaw { porcelain, shortstat })
}

fn psreadline_dir() -> Option<PathBuf> {
    let appdata = std::env::var_os("APPDATA")?;
    fs::canonicalize(PathBuf::from(appdata).join("Microsoft").join("Windows").join("PowerShell").join("PSReadLine")).ok()
}

fn is_history_file(file: &Path, dir: &Path) -> bool {
    let Ok(resolved) = fs::canonicalize(file) else { return false };
    let named = resolved
        .file_name()
        .and_then(|n| n.to_str())
        .map(|n| n.to_ascii_lowercase().ends_with("_history.txt"))
        .unwrap_or(false);
    named && resolved.parent() == Some(dir)
}

/// Git Bash keeps its history in `.bash_history` straight under the user's profile folder.
fn is_bash_history(file: &Path, homes: &[PathBuf]) -> bool {
    let Ok(resolved) = fs::canonicalize(file) else { return false };
    let named = resolved.file_name().and_then(|n| n.to_str()) == Some(".bash_history");
    named && resolved.parent().map(|parent| homes.iter().any(|home| fs::canonicalize(home).map(|h| h == parent).unwrap_or(false))).unwrap_or(false)
}

#[tauri::command(async)]
pub fn terminal_read_history(path: String) -> Option<String> {
    let file = Path::new(&path);
    let homes: Vec<PathBuf> = ["USERPROFILE", "HOME"].iter().filter_map(std::env::var_os).map(PathBuf::from).collect();
    let in_psreadline = psreadline_dir().map(|dir| is_history_file(file, &dir)).unwrap_or(false);
    if !in_psreadline && !is_bash_history(file, &homes) {
        return None;
    }
    let mut handle = fs::File::open(file).ok()?;
    let size = handle.metadata().ok()?.len();
    let start = size.saturating_sub(HISTORY_TAIL_BYTES);
    handle.seek(SeekFrom::Start(start)).ok()?;
    let mut data = Vec::new();
    handle.read_to_end(&mut data).ok()?;
    if start > 0 {
        if let Some(newline) = data.iter().position(|b| *b == b'\n') {
            data.drain(..=newline);
        }
    }
    Some(String::from_utf8_lossy(&data).into_owned())
}

#[cfg(test)]
mod tests {
    fn git_layout(base: &Path) {
        fs::create_dir_all(base.join("bin")).unwrap();
        fs::create_dir_all(base.join("usr").join("bin")).unwrap();
        fs::create_dir_all(base.join("cmd")).unwrap();
        fs::write(base.join("bin").join("bash.exe"), b"").unwrap();
        fs::write(base.join("cmd").join("git.exe"), b"").unwrap();
    }

    #[test]
    fn only_a_real_git_for_windows_layout_is_taken_as_the_git_bash() {
        let base = std::env::temp_dir().join(format!("wisp-gitroot-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        let real = base.join("Git");
        git_layout(&real);
        // A lone bash.exe (a shim, a planted file, the WSL launcher) has no usr\bin and no cmd\git.exe.
        let planted = base.join("planted");
        fs::create_dir_all(planted.join("bin")).unwrap();
        fs::write(planted.join("bin").join("bash.exe"), b"").unwrap();
        assert!(is_git_for_windows(&real));
        assert!(!is_git_for_windows(&planted));
        assert_eq!(pick_git_root(vec![planted.clone(), real.clone()], None), Some(real.clone()));
        assert_eq!(pick_git_root(vec![planted], None), None);
        // mingw64 stands in for cmd\git.exe.
        let other = base.join("Other");
        fs::create_dir_all(other.join("bin")).unwrap();
        fs::create_dir_all(other.join("usr").join("bin")).unwrap();
        fs::create_dir_all(other.join("mingw64")).unwrap();
        fs::write(other.join("bin").join("bash.exe"), b"").unwrap();
        assert!(is_git_for_windows(&other));
        // The user profile and its parents are refused even when they look like Git; so is a drive root.
        let profile = real.join("home").join("me");
        assert_eq!(pick_git_root(vec![real.clone()], Some(&profile)), None);
        assert_eq!(pick_git_root(vec![real.clone()], Some(&base.join("elsewhere"))), Some(real));
        let root = base.ancestors().last().unwrap().to_path_buf();
        assert_eq!(pick_git_root(vec![root], None), None);
        let _ = fs::remove_dir_all(&base);
    }

    use super::*;

    #[test]
    fn merge_path_joins_machine_then_user() {
        assert_eq!(merge_path(Some("C:\\a;C:\\b".into()), Some("C:\\c".into()), "C:\\old"), "C:\\a;C:\\b;C:\\c");
    }

    #[test]
    fn merge_path_drops_empty_and_duplicate_entries() {
        assert_eq!(merge_path(Some("C:\\a;;C:\\B;".into()), Some("c:\\b;C:\\c".into()), ""), "C:\\a;C:\\B;C:\\c");
    }

    #[test]
    fn merge_path_keeps_inherited_when_registry_unreadable() {
        assert_eq!(merge_path(None, None, "C:\\old;C:\\x"), "C:\\old;C:\\x");
    }

    #[test]
    fn merge_path_appends_inherited_when_one_half_is_missing() {
        assert_eq!(merge_path(Some("C:\\a".into()), None, "C:\\old;C:\\a"), "C:\\a;C:\\old");
    }

    #[test]
    fn base64_matches_the_rfc_vectors() {
        assert_eq!(base64(b""), "");
        assert_eq!(base64(b"M"), "TQ==");
        assert_eq!(base64(b"Ma"), "TWE=");
        assert_eq!(base64(b"Man"), "TWFu");
        assert_eq!(base64(b"foobar"), "Zm9vYmFy");
    }

    #[test]
    fn the_encoded_command_is_utf16le() {
        assert_eq!(encoded_command("A"), "QQA=");
    }

    #[test]
    fn a_character_cut_between_two_reads_is_kept_for_the_next() {
        let mut pending = "ação".as_bytes()[..2].to_vec();
        assert_eq!(decode_chunk(&mut pending), "a");
        pending.extend_from_slice(&"ação".as_bytes()[2..]);
        assert_eq!(decode_chunk(&mut pending), "ção");
        assert!(pending.is_empty());
    }

    #[test]
    fn an_invalid_byte_becomes_the_replacement_character() {
        let mut pending = vec![b'a', 0xFF, b'b'];
        assert_eq!(decode_chunk(&mut pending), "a\u{FFFD}b");
    }

    #[test]
    fn only_a_history_file_inside_the_psreadline_folder_is_read() {
        let base = std::env::temp_dir().join(format!("wisp-history-test-{}", std::process::id()));
        let dir = base.join("PSReadLine");
        fs::create_dir_all(&dir).unwrap();
        let dir = fs::canonicalize(&dir).unwrap();
        let good = dir.join("ConsoleHost_history.txt");
        let other = dir.join("notes.txt");
        let outside = base.join("x_history.txt");
        for file in [&good, &other, &outside] {
            fs::write(file, "dir\n").unwrap();
        }
        assert!(is_history_file(&good, &dir));
        assert!(!is_history_file(&other, &dir));
        assert!(!is_history_file(&outside, &dir));
        assert!(!is_history_file(&dir.join("..").join("x_history.txt"), &dir));
        assert!(!is_history_file(&dir.join("missing_history.txt"), &dir));
        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn only_dot_bash_history_straight_under_the_profile_is_read() {
        let base = std::env::temp_dir().join(format!("wisp-bash-history-test-{}", std::process::id()));
        let sub = base.join("sub");
        fs::create_dir_all(&sub).unwrap();
        let good = base.join(".bash_history");
        let nested = sub.join(".bash_history");
        let other = base.join("secrets.txt");
        for file in [&good, &nested, &other] {
            fs::write(file, "ls\n").unwrap();
        }
        let homes = vec![base.clone()];
        assert!(is_bash_history(&good, &homes));
        assert!(!is_bash_history(&nested, &homes));
        assert!(!is_bash_history(&other, &homes));
        assert!(!is_bash_history(&base.join("missing"), &homes));
        assert!(!is_bash_history(&good, &[]));
        let _ = fs::remove_dir_all(&base);
    }

    /// Runs a real shell on a ConPTY: types each line once the output has `until`, and returns everything it printed.
    #[cfg(windows)]
    fn drive(command: CommandBuilder, steps: &[(&str, &str)]) -> String {
        let pair = native_pty_system().openpty(PtySize { rows: 30, cols: 200, pixel_width: 0, pixel_height: 0 }).unwrap();
        let mut child = pair.slave.spawn_command(command).unwrap();
        drop(pair.slave);
        let mut reader = pair.master.try_clone_reader().unwrap();
        let mut writer = pair.master.take_writer().unwrap();
        let (tx, rx) = mpsc::channel::<Vec<u8>>();
        thread::spawn(move || {
            let mut buffer = [0u8; 4096];
            while let Ok(n) = reader.read(&mut buffer) {
                if n == 0 || tx.send(buffer[..n].to_vec()).is_err() {
                    break;
                }
            }
        });
        let mut seen = String::new();
        for (typed, until) in steps {
            if !typed.is_empty() {
                writer.write_all(typed.as_bytes()).unwrap();
                writer.flush().unwrap();
            }
            let from = seen.len();
            let deadline = Instant::now() + Duration::from_secs(30);
            while !seen[from..].contains(until) && Instant::now() < deadline {
                if let Ok(chunk) = rx.recv_timeout(Duration::from_millis(200)) {
                    let text = String::from_utf8_lossy(&chunk).into_owned();
                    // ConPTY asks where the cursor is and waits; a terminal answers.
                    if text.contains("\x1b[6n") {
                        writer.write_all(b"\x1b[1;1R").unwrap();
                        writer.flush().unwrap();
                    }
                    seen.push_str(&text);
                }
            }
            assert!(seen[from..].contains(until), "never saw {until:?} in {seen:?}");
            // Let what is still in flight (a second prompt, a redraw) arrive, so the next step starts from a quiet screen.
            while let Ok(chunk) = rx.recv_timeout(Duration::from_millis(400)) {
                let text = String::from_utf8_lossy(&chunk).into_owned();
                if text.contains("\x1b[6n") {
                    writer.write_all(b"\x1b[1;1R").unwrap();
                    writer.flush().unwrap();
                }
                seen.push_str(&text);
            }
        }
        let _ = child.kill();
        seen
    }

    #[test]
    fn the_per_user_git_install_under_localappdata_is_a_candidate() {
        let base = std::env::temp_dir().join(format!("wisp-gituser-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        let local = base.join("Local");
        git_layout(&local.join("Programs").join("Git"));
        let roots = standard_git_roots(|name| match name {
            "LOCALAPPDATA" => Some(local.clone().into_os_string()),
            _ => None,
        });
        assert_eq!(roots, vec![local.join("Programs").join("Git")]);
        assert_eq!(pick_git_root(roots, None), Some(local.join("Programs").join("Git")));
        let _ = fs::remove_dir_all(&base);
    }

    #[cfg(windows)]
    #[test]
    fn cmd_on_a_real_conpty_sends_the_prompt_marks_and_the_hook_marks_with_the_exit_code() {
        let hook = include_str!("../../src/features/terminal/cmdHook.cmd").replace("\r\n", "\n").replace('\n', "\r\n").replace("@ESC@", "\x1b");
        let command = build_command("cmd", Some(&std::env::temp_dir().to_string_lossy()), Some("abc123"), Some(&hook)).unwrap();
        let seen = drive(
            command,
            &[
                ("", "abc123;B"),
                ("call \"%WISP_CMD_HOOK%\" C ZWNobyBoaQ & echo hi & call \"%WISP_CMD_HOOK%\" D\r", "abc123;D;0"),
                ("call \"%WISP_CMD_HOOK%\" C eA & cmd /c exit 7 & call \"%WISP_CMD_HOOK%\" D\r", "abc123;D;7"),
            ],
        );
        let at = |needle: &str| seen.find(needle).unwrap_or_else(|| panic!("missing {needle:?} in {seen:?}"));
        assert!(at("abc123;cwd=") < at("abc123;A"));
        assert!(at("abc123;A") < at("abc123;B"));
        assert!(at("abc123;B") < at("abc123;cmd=ZWNobyBoaQ"));
        assert!(at("abc123;cmd=ZWNobyBoaQ") < at("abc123;C"));
        assert!(at("abc123;C") < at("abc123;D;0"));
        assert!(at("abc123;D;0") < at("abc123;D;7"));
    }

    #[cfg(windows)]
    #[test]
    fn git_bash_on_a_real_conpty_sends_the_marks_and_the_typed_command() {
        if find_git_bash().is_none() {
            return;
        }
        let rc = include_str!("../../src/features/terminal/bashIntegration.sh").replace('\r', "");
        let command = build_command("bash", Some(&std::env::temp_dir().to_string_lossy()), Some("abc123"), Some(&rc)).unwrap();
        let seen = drive(command, &[("", "abc123;B"), ("echo hello\r", "abc123;D;0"), ("false\r", "abc123;D;1")]);
        let at = |needle: &str| seen.find(needle).unwrap_or_else(|| panic!("missing {needle:?} in {seen:?}"));
        assert!(at("abc123;cwd=") < at("abc123;A"));
        assert!(at("abc123;A") < at("abc123;B"));
        assert!(at("abc123;cmd=ZWNobyBoZWxsbw") < at("abc123;C"));
        assert!(at("abc123;C") < at("abc123;D;0"));
        assert!(at("abc123;D;0") < at("abc123;D;1"));
    }

    /// A command can swallow the `& call hook D` at the end of the line it runs on (a `rem`, a `::` after the `&`, an `if`
    /// that is false). The prompt still comes back, and asking the hook for the exit code there (what the session does)
    /// closes the block with the real code. A `::` that is only an argument swallows nothing.
    #[cfg(windows)]
    #[test]
    fn cmd_on_a_real_conpty_a_swallowed_end_mark_is_recovered_at_the_next_prompt() {
        let hook = include_str!("../../src/features/terminal/cmdHook.cmd").replace("\r\n", "\n").replace('\n', "\r\n").replace("@ESC@", "\x1b");
        let command = build_command("cmd", Some(&std::env::temp_dir().to_string_lossy()), Some("abc123"), Some(&hook)).unwrap();
        let ask = "call \"%WISP_CMD_HOOK%\" D\r";
        let line = |body: &str| format!("call \"%WISP_CMD_HOOK%\" C eA & {body} & call \"%WISP_CMD_HOOK%\" D\r");
        let seen = drive(
            command,
            &[
                ("", "abc123;B"),
                (&line("echo x & rem y"), "abc123;B"),
                (ask, "abc123;D;0"),
                (&line(":: y"), "abc123;B"),
                (ask, "abc123;D;0"),
                (&line("if 1==2 echo no"), "abc123;B"),
                (ask, "abc123;D;0"),
                (&line("echo x :: y"), "abc123;B"),
            ],
        );
        let runs: Vec<&str> = seen.split("abc123;C").skip(1).collect();
        assert_eq!(runs.len(), 4, "{seen:?}");
        let order = |run: &str| (run.find("abc123;A"), run.find("abc123;D;0"));
        for run in [runs[0], runs[1], runs[2]] {
            let (a, d) = order(run);
            assert!(a.is_some() && d.is_some() && a < d, "the end mark was not swallowed before the prompt: {run:?}");
        }
        let (a, d) = order(runs[3]);
        assert!(d.is_some() && d < a, "a :: argument swallowed the end mark: {:?}", runs[3]);
    }

    #[test]
    fn the_cmd_prompt_carries_the_directory_and_the_prompt_marks() {
        assert_eq!(cmd_prompt("ab12"), "$E]6973;ab12;cwd=$P$E\\$E]6973;ab12;A$E\\$P$G$E]6973;ab12;B$E\\");
    }

    #[test]
    fn a_script_is_written_once_and_left_alone_while_it_is_the_same() {
        let name = format!("wisp-test-{}.cmd", std::process::id());
        let first = write_script(&name, "echo a").unwrap();
        assert_eq!(fs::read_to_string(&first).unwrap(), "echo a");
        let stamp = fs::metadata(&first).unwrap().modified().unwrap();
        assert_eq!(write_script(&name, "echo a").unwrap(), first);
        assert_eq!(fs::metadata(&first).unwrap().modified().unwrap(), stamp);
        write_script(&name, "echo b").unwrap();
        assert_eq!(fs::read_to_string(&first).unwrap(), "echo b");
        let _ = fs::remove_file(&first);
    }

    #[test]
    fn engine_variables_are_withheld_and_the_rest_is_not() {
        assert!(is_withheld("anthropic_api_key"));
        assert!(is_withheld("WISP_MARK_NONCE"));
        assert!(is_withheld("CLAUDE_CODE_ENTRYPOINT"));
        assert!(!is_withheld("PATH"));
        assert!(!is_withheld("USERPROFILE"));
    }

    #[test]
    fn lang_comes_from_the_language_and_region_of_the_system() {
        assert_eq!(lang_from_locale(Some("pt-BR")), "pt_BR.UTF-8");
        assert_eq!(lang_from_locale(Some("en-US")), "en_US.UTF-8");
        assert_eq!(lang_from_locale(Some("de_DE")), "de_DE.UTF-8");
        assert_eq!(lang_from_locale(Some("en")), "en_US.UTF-8");
        assert_eq!(lang_from_locale(Some("sr-Latn-RS")), "en_US.UTF-8");
        assert_eq!(lang_from_locale(Some("")), "en_US.UTF-8");
        assert_eq!(lang_from_locale(None), "en_US.UTF-8");
    }

    #[test]
    fn a_network_or_device_path_is_never_a_spawn_folder() {
        for bad in ["\\\\evil\\share", "//evil/share", "\\/evil/share", "/\\evil\\share", "\\\\?\\C:\\", "\\\\.\\pipe\\x"] {
            assert!(is_network_path(bad), "{bad}");
        }
        assert!(!is_network_path("C:\\work"));
        let local = std::env::temp_dir().to_string_lossy().into_owned();
        assert_eq!(spawn_cwd(Some("\\\\evil\\share"), &local).as_deref(), Some(local.as_str()));
        assert_eq!(spawn_cwd(Some(&local), "\\\\evil\\share").as_deref(), Some(local.as_str()));
        assert_eq!(spawn_cwd(Some("\\\\evil\\share"), "\\\\also\\bad"), None);
        assert_eq!(spawn_cwd(None, &local).as_deref(), Some(local.as_str()));
        assert!(terminal_list_dir("\\\\evil\\share".to_string()).is_empty());
        assert!(terminal_git_status("\\\\evil\\share".to_string()).is_none());
    }

    #[test]
    fn a_folder_loses_its_trailing_separator_but_a_drive_root_keeps_it() {
        assert_eq!(normalize_cwd("C:\\Users\\dev\\"), "C:\\Users\\dev");
        assert_eq!(normalize_cwd("C:\\Users\\dev"), "C:\\Users\\dev");
        assert_eq!(normalize_cwd("C:\\"), "C:\\");
        assert_eq!(normalize_cwd("D:"), "D:\\");
    }

    #[cfg(all(windows, target_pointer_width = "64"))]
    #[test]
    fn a_32_bit_process_is_not_read() {
        let wow = Path::new("C:\\Windows\\SysWOW64\\cmd.exe");
        if !wow.is_file() {
            return;
        }
        let mut child = Command::new(wow).args(["/c", "ping", "-n", "20", "127.0.0.1"]).stdout(Stdio::null()).spawn().unwrap();
        let read = process_cwd(child.id());
        let _ = child.kill();
        let _ = child.wait();
        assert_eq!(read, None);
    }

    #[cfg(all(windows, target_pointer_width = "64"))]
    #[test]
    fn the_folder_of_a_running_process_is_read_from_outside() {
        let dir = std::env::temp_dir().join(format!("wisp-cwd-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let mut child = Command::new("cmd").args(["/c", "ping", "-n", "20", "127.0.0.1"]).current_dir(&dir).stdout(Stdio::null()).spawn().unwrap();
        let read = process_cwd(child.id());
        let _ = child.kill();
        let _ = child.wait();
        let _ = fs::remove_dir_all(&dir);
        let expected = normalize_cwd(dir.to_str().unwrap());
        assert!(read.as_deref().is_some_and(|path| path.eq_ignore_ascii_case(&expected)), "read {read:?}, expected {expected}");
    }
}
