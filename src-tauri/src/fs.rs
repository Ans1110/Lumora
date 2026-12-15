use crate::error::{Error, Result};
use serde::Serialize;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    name: String,
    path: String,
    is_dir: bool,
}

/// Directories that are never interesting in a notes tree and can be huge.
const SKIP: &[&str] = &["node_modules", "target", "dist", "build", "__pycache__"];

/// One level only: the tree expands lazily so opening a huge folder stays instant.
#[tauri::command]
pub async fn list_dir(path: String) -> Result<Vec<Entry>> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut out: Vec<Entry> = fs::read_dir(&path)?
            .filter_map(|e| e.ok())
            .filter_map(|e| {
                let name = e.file_name().to_string_lossy().into_owned();
                if name.starts_with('.') || SKIP.contains(&name.as_str()) {
                    return None;
                }
                // file_type() does not follow symlinks; fall back to metadata for links.
                let ft = e.file_type().ok()?;
                let is_dir = if ft.is_symlink() { e.path().is_dir() } else { ft.is_dir() };
                Some(Entry { path: e.path().to_string_lossy().into_owned(), name, is_dir })
            })
            .collect();
        out.sort_unstable_by(|a, b| {
            b.is_dir.cmp(&a.is_dir).then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
        });
        Ok(out)
    })
    .await
    .map_err(|e| Error(e.to_string()))?
}

#[tauri::command]
pub async fn read_text(path: String) -> Result<String> {
    let bytes = tauri::async_runtime::spawn_blocking(move || fs::read(path))
        .await
        .map_err(|e| Error(e.to_string()))??;
    Ok(String::from_utf8(bytes).unwrap_or_else(|e| String::from_utf8_lossy(e.as_bytes()).into_owned()))
}

/// Raw bytes go over IPC as a binary body (no JSON number array) -> no 4x memory blow-up.
#[tauri::command]
pub async fn read_bytes(path: String) -> Result<tauri::ipc::Response> {
    let bytes = tauri::async_runtime::spawn_blocking(move || fs::read(path))
        .await
        .map_err(|e| Error(e.to_string()))??;
    Ok(tauri::ipc::Response::new(bytes))
}

/// Atomic write: temp file in same dir + rename, so a crash never leaves a half-written note.
pub fn atomic_write(path: &Path, data: &[u8]) -> Result<()> {
    let dir = path.parent().ok_or("invalid path")?;
    let name = path.file_name().ok_or("invalid path")?.to_string_lossy();
    let tmp: PathBuf = dir.join(format!(".{name}.lumora-tmp"));
    {
        let mut f = fs::File::create(&tmp)?;
        f.write_all(data)?;
        f.sync_data()?;
    }
    fs::rename(&tmp, path).map_err(|e| {
        let _ = fs::remove_file(&tmp);
        e.into()
    })
}

#[tauri::command]
pub async fn write_text(path: String, content: String) -> Result<()> {
    tauri::async_runtime::spawn_blocking(move || atomic_write(Path::new(&path), content.as_bytes()))
        .await
        .map_err(|e| Error(e.to_string()))?
}

#[tauri::command]
pub fn create_file(path: String) -> Result<()> {
    let p = Path::new(&path);
    if p.exists() {
        return Err("file already exists".into());
    }
    if let Some(parent) = p.parent() {
        fs::create_dir_all(parent)?;
    }
    fs::File::create(p)?;
    Ok(())
}

#[tauri::command]
pub fn create_dir(path: String) -> Result<()> {
    Ok(fs::create_dir_all(path)?)
}

#[tauri::command]
pub fn rename_path(from: String, to: String) -> Result<()> {
    if Path::new(&to).exists() {
        return Err("target already exists".into());
    }
    Ok(fs::rename(from, to)?)
}

/// Recursive copy of a file or folder (tree paste / duplicate / F5). Never overwrites.
#[tauri::command]
pub async fn copy_path(from: String, to: String) -> Result<()> {
    tauri::async_runtime::spawn_blocking(move || {
        let (from, to) = (Path::new(&from), Path::new(&to));
        if to.exists() {
            return Err("target already exists".into());
        }
        if to.starts_with(from) {
            return Err("cannot copy a folder into itself".into());
        }
        copy_rec(from, to)
    })
    .await
    .map_err(|e| Error(e.to_string()))?
}

fn copy_rec(from: &Path, to: &Path) -> Result<()> {
    let meta = fs::symlink_metadata(from)?;
    if meta.file_type().is_symlink() {
        // copy the link itself: following it could recurse forever (link to an ancestor)
        std::os::unix::fs::symlink(fs::read_link(from)?, to)?;
    } else if meta.is_dir() {
        fs::create_dir(to)?;
        for e in fs::read_dir(from)? {
            let e = e?;
            copy_rec(&e.path(), &to.join(e.file_name()))?;
        }
    } else {
        fs::copy(from, to)?;
    }
    Ok(())
}

/// Moves to the macOS Trash via Finder so deletes are recoverable.
#[tauri::command]
pub fn trash_path(path: String) -> Result<()> {
    let escaped = path.replace('\\', "\\\\").replace('"', "\\\"");
    let status = std::process::Command::new("osascript")
        .args(["-e", &format!("tell application \"Finder\" to delete POSIX file \"{escaped}\"")])
        .output()?;
    if status.status.success() {
        Ok(())
    } else {
        Err(Error(String::from_utf8_lossy(&status.stderr).into_owned()))
    }
}

#[tauri::command]
pub fn reveal_in_finder(path: String) -> Result<()> {
    std::process::Command::new("open").args(["-R", &path]).spawn()?;
    Ok(())
}

/// Flat list of files for quick-open (Cmd+P). Bounded so a giant folder can't stall the app.
#[tauri::command]
pub async fn list_files(root: String) -> Result<Vec<String>> {
    tauri::async_runtime::spawn_blocking(move || {
        const MAX: usize = 50_000;
        let mut out = Vec::new();
        let mut stack = vec![PathBuf::from(root)];
        while let Some(dir) = stack.pop() {
            let Ok(rd) = fs::read_dir(&dir) else { continue };
            for e in rd.flatten() {
                let name = e.file_name();
                let name = name.to_string_lossy();
                if name.starts_with('.') || SKIP.contains(&name.as_ref()) {
                    continue;
                }
                match e.file_type() {
                    Ok(t) if t.is_dir() => stack.push(e.path()),
                    Ok(t) if t.is_file() => out.push(e.path().to_string_lossy().into_owned()),
                    _ => {}
                }
                if out.len() >= MAX {
                    return Ok(out);
                }
            }
        }
        Ok(out)
    })
    .await
    .map_err(|e| Error(e.to_string()))?
}

/// Open http(s)/mailto links in the default browser. Anything else is refused.
#[tauri::command]
pub fn open_external(url: String) -> Result<()> {
    let ok = url.starts_with("https://") || url.starts_with("http://") || url.starts_with("mailto:");
    if !ok {
        return Err("only http(s) and mailto links can be opened".into());
    }
    std::process::Command::new("open").arg(&url).spawn()?;
    Ok(())
}

#[tauri::command]
pub fn path_exists(path: String) -> bool {
    Path::new(&path).exists()
}

/// Binary write. The bytes come as the raw IPC body (no JSON number array); the
/// destination path travels in the `x-path` header (URI-encoded).
#[tauri::command]
pub async fn write_bytes(request: tauri::ipc::Request<'_>) -> Result<()> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("expected raw bytes".into());
    };
    let path = header_path(&request)?;
    let bytes = bytes.clone();
    tauri::async_runtime::spawn_blocking(move || atomic_write(Path::new(&path), &bytes))
        .await
        .map_err(|e| Error(e.to_string()))?
}

pub fn header_path(request: &tauri::ipc::Request<'_>) -> Result<String> {
    let raw = request
        .headers()
        .get("x-path")
        .and_then(|v| v.to_str().ok())
        .ok_or("missing x-path header")?;
    Ok(percent_decode(raw))
}

fn percent_decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' && i + 2 < b.len() {
            if let Ok(v) = u8::from_str_radix(&s[i + 1..i + 3], 16) {
                out.push(v);
                i += 3;
                continue;
            }
        }
        out.push(b[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// "dir" | "file" | null — used to route dropped paths.
#[tauri::command]
pub fn path_kind(path: String) -> Option<&'static str> {
    let m = std::fs::metadata(&path).ok()?;
    Some(if m.is_dir() { "dir" } else { "file" })
}

/// Open a local file in the user's default *web browser* (not the default app for .html,
/// which may be Lumora itself). Falls back to Safari if the browser can't be determined.
#[tauri::command]
pub fn open_in_browser(path: String) -> Result<()> {
    let browser = default_browser().unwrap_or_else(|| "com.apple.Safari".into());
    std::process::Command::new("open").args(["-b", &browser, &path]).spawn()?;
    Ok(())
}

/// Bundle id of the https/http handler from LaunchServices' user preferences.
fn default_browser() -> Option<String> {
    let home = std::env::var("HOME").ok()?;
    let plist = format!("{home}/Library/Preferences/com.apple.LaunchServices/com.apple.launchservices.secure.plist");
    let out = std::process::Command::new("plutil").args(["-convert", "json", "-o", "-", &plist]).output().ok()?;
    let v: serde_json::Value = serde_json::from_slice(&out.stdout).ok()?;
    let handlers = v.get("LSHandlers")?.as_array()?;
    for scheme in ["https", "http"] {
        if let Some(h) = handlers.iter().find(|h| h.get("LSHandlerURLScheme").and_then(|s| s.as_str()) == Some(scheme)) {
            if let Some(id) = h.get("LSHandlerRoleAll").and_then(|s| s.as_str()) {
                return Some(id.to_owned());
            }
        }
    }
    None
}
