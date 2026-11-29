use std::path::{Path, PathBuf};
use std::process::Command;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// Documents and media that are safe to hand to their default app. Anything else is only revealed in Explorer.
const OPEN_EXTENSIONS: &[&str] = &[
    "pdf", "txt", "md", "csv", "json", "log", "docx", "xlsx", "pptx", "odt", "ods", "odp", "rtf", "png", "jpg", "jpeg",
    "gif", "webp", "bmp", "mp3", "wav", "m4a", "mp4", "mov", "webm", "zip",
];

#[derive(Debug, PartialEq, Eq)]
enum Target {
    Url(String),
    Open(PathBuf),
    Reveal(PathBuf),
}

fn is_url(text: &str) -> bool {
    let lower = text.to_ascii_lowercase();
    (lower.starts_with("http://") || lower.starts_with("https://"))
        && text.chars().all(|c| !c.is_whitespace() && !c.is_control())
        && !text.contains('"')
}

fn from_file_url(text: &str) -> Option<String> {
    let rest = text.strip_prefix("file:///").or_else(|| text.strip_prefix("file://localhost/"))?;
    let mut bytes = rest.bytes();
    let mut raw = Vec::new();
    while let Some(b) = bytes.next() {
        if b == b'%' {
            let pair = [bytes.next()?, bytes.next()?];
            raw.push(u8::from_str_radix(std::str::from_utf8(&pair).ok()?, 16).ok()?);
        } else {
            raw.push(b);
        }
    }
    Some(String::from_utf8(raw).ok()?)
}

/// Only plain drive-letter paths pass: no UNC or device paths, no alternate data streams,
/// no 8.3 short names, no `..`. This runs before the file system is touched.
fn drive_path(text: &str) -> Result<String, String> {
    let bad = || Err("caminho inválido".to_string());
    if text.starts_with("\\\\") || text.starts_with("//") {
        return bad();
    }
    let b = text.as_bytes();
    if b.len() < 3 || !b[0].is_ascii_alphabetic() || b[1] != b':' || (b[2] != b'\\' && b[2] != b'/') {
        return bad();
    }
    let normal = text.replace('/', "\\");
    let tail = &normal[2..];
    if tail.contains(':') || tail.contains("\\\\") || tail.chars().any(|c| c.is_control() || c == '"' || c == '*' || c == '?' || c == '<' || c == '>' || c == '|') {
        return bad();
    }
    if tail.split('\\').any(|part| part.contains('~') || part == "..") {
        return bad();
    }
    Ok(normal)
}

/// True when the file may be opened with its default app; the name is compared without trailing dots and spaces.
fn opens_directly(path: &Path) -> bool {
    let name = match path.file_name().and_then(|n| n.to_str()) {
        Some(name) => name.trim_end_matches(|c: char| c == '.' || c == ' '),
        None => return false,
    };
    match name.rfind('.') {
        Some(dot) if dot > 0 => OPEN_EXTENSIONS.contains(&name[dot + 1..].to_ascii_lowercase().as_str()),
        _ => false,
    }
}

fn classify(raw: &str) -> Result<Target, String> {
    let text = raw.trim();
    if is_url(text) {
        return Ok(Target::Url(text.to_string()));
    }
    let local = match from_file_url(text) {
        Some(decoded) => decoded,
        None if text.to_ascii_lowercase().starts_with("file:") => return Err("caminho inválido".into()),
        None => text.to_string(),
    };
    let path = PathBuf::from(drive_path(&local)?);
    if !path.exists() {
        return Err("o arquivo não existe".into());
    }
    Ok(if path.is_dir() || !opens_directly(&path) { Target::Reveal(path) } else { Target::Open(path) })
}

fn explorer(args: &[String]) -> Result<(), String> {
    let mut command = Command::new("explorer.exe");
    command.args(args);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    // explorer.exe exits non-zero even when it worked, so only a failed spawn is an error.
    command.spawn().map(|_| ()).map_err(|e| e.to_string())
}

fn reveal(path: &Path) -> Result<(), String> {
    explorer(&[format!("/select,{}", path.display())])
}

#[tauri::command]
pub fn open_target(target: String) -> Result<(), String> {
    match classify(&target)? {
        Target::Url(url) => explorer(&[url]),
        Target::Open(path) => explorer(&[path.display().to_string()]),
        Target::Reveal(path) => reveal(&path),
    }
}

#[tauri::command]
pub fn reveal_path(path: String) -> Result<(), String> {
    match classify(&path)? {
        Target::Url(_) => Err("caminho inválido".into()),
        Target::Open(p) | Target::Reveal(p) => reveal(&p),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn web_links_open_and_odd_schemes_do_not() {
        assert_eq!(classify("https://example.com/a?b=1").unwrap(), Target::Url("https://example.com/a?b=1".into()));
        assert!(classify("javascript:alert(1)").is_err());
        assert!(classify("ftp://example.com").is_err());
        assert!(classify("https://example.com/a b").is_err());
    }

    #[test]
    fn only_plain_drive_paths_are_accepted() {
        assert_eq!(drive_path("C:/wisp/a.txt").unwrap(), r"C:\wisp\a.txt");
        assert!(drive_path("notas.txt").is_err());
        assert!(drive_path(r"\\server\share\a.txt").is_err());
        assert!(drive_path("//server/share/a.txt").is_err());
        assert!(drive_path(r"\\?\C:\wisp\a.txt").is_err());
        assert!(drive_path(r"\\.\pipe\x").is_err());
        assert!(drive_path(r"C:\wisp\a.txt:evil.exe").is_err());
        assert!(drive_path(r"C:\wisp\PROGRA~1\a.txt").is_err());
        assert!(drive_path(r"C:\wisp\..\a.txt").is_err());
    }

    #[test]
    fn unc_file_urls_are_refused_before_the_disk_is_touched() {
        assert!(classify("file://server/share/a.txt").is_err());
        assert!(classify("file:////server/share/a.txt").is_err());
        assert!(classify(r"\\server\share\a.txt").is_err());
        assert_eq!(from_file_url("file:///C:/wisp/a%20b.txt").as_deref(), Some("C:/wisp/a b.txt"));
        assert!(drive_path(&from_file_url("file://localhost//server/x").unwrap()).is_err());
    }

    #[test]
    fn missing_files_are_refused() {
        assert!(classify(r"C:\wisp\nao-existe-xyz.txt").is_err());
    }

    #[test]
    fn only_listed_documents_open_directly() {
        assert!(opens_directly(Path::new(r"C:\wisp\nota.PDF")));
        assert!(opens_directly(Path::new(r"C:\wisp\a.zip")));
        assert!(!opens_directly(Path::new(r"C:\wisp\setup.exe")));
        assert!(!opens_directly(Path::new(r"C:\wisp\setup.exe.")));
        assert!(!opens_directly(Path::new(r"C:\wisp\setup.exe . ")));
        assert!(!opens_directly(Path::new(r"C:\wisp\snap.msc")));
        assert!(!opens_directly(Path::new(r"C:\wisp\link.url")));
        assert!(!opens_directly(Path::new(r"C:\wisp\LEIAME")));
        assert!(!opens_directly(Path::new(r"C:\wisp\page.html")));
    }
}
