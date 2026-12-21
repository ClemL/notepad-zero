//! Tauri commands. Every file-system command checks the path against the picked-paths scope (spec §6.1):
//! the webview can only touch files the user opened, dropped, picked or that sit under an opened folder.
//! Errors are plain strings; they never include file contents, env values or query results (spec §6.5).

use crate::state::AppState;
use scratchpad_native::env::{self, Changes, EnvScope, EnvVar};
use scratchpad_native::run::{self, Callbacks, RunRequest};
use scratchpad_native::search::{self, FilePreview, Hit, SearchQuery};
use serde::Serialize;
use serde_json::Value;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;
use tauri::ipc::{Channel, InvokeBody, Request, Response};
use tauri::{AppHandle, Manager, State};
use tauri_plugin_dialog::DialogExt;

type R<T> = Result<T, String>;

fn io_err(path: &Path, e: std::io::Error) -> String {
    match e.kind() {
        std::io::ErrorKind::NotFound => format!("ENOENT: {} does not exist.", path.display()),
        std::io::ErrorKind::PermissionDenied => format!("EACCES: access to {} was denied.", path.display()),
        _ => format!("{}: {e}", path.display()),
    }
}

async fn blocking<T: Send + 'static>(f: impl FnOnce() -> T + Send + 'static) -> R<T> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(|e| e.to_string())
}

// ------------------------------------------------------------------------------------------ app

#[tauri::command]
pub fn startup_files(st: State<AppState>) -> Vec<String> {
    std::mem::take(&mut *st.startup_files.lock().unwrap())
}

#[tauri::command]
pub fn app_exit(app: AppHandle) {
    app.exit(0);
}

// ------------------------------------------------------------------------------------------ files

#[tauri::command]
pub async fn fs_read(path: String, st: State<'_, AppState>) -> R<Response> {
    let p = st.scope.check(Path::new(&path))?;
    let bytes = blocking(move || std::fs::read(&p).map_err(|e| io_err(&p, e))).await??;
    Ok(Response::new(bytes))
}

/// Most bytes one `fs_read_from` call returns; tail mode calls again until it reaches the end.
pub const READ_FROM_CAP: u64 = 16 * 1024 * 1024;

/// Most head bytes `fs_read_from` returns.
pub const READ_FROM_HEAD_CAP: u32 = 64 * 1024;

/// Tail mode. Layout: the file's current length (u64 LE), the head length H (u32 LE), the file's first H bytes
/// (H = min(head_len, length, READ_FROM_HEAD_CAP)), then the bytes from `offset` to the end (at most READ_FROM_CAP).
/// A length below `offset`, or a head that differs from the one seen before, tells the caller the file was replaced.
/// std opens with FILE_SHARE_READ | WRITE | DELETE on Windows, so a log another process holds open can be read.
#[tauri::command]
pub async fn fs_read_from(path: String, offset: u64, head_len: Option<u32>, st: State<'_, AppState>) -> R<Response> {
    let p = st.scope.check(Path::new(&path))?;
    let head_len = head_len.unwrap_or(0);
    let out = blocking(move || read_from(&p, offset, READ_FROM_CAP, head_len).map_err(|e| io_err(&p, e))).await??;
    Ok(Response::new(out))
}

pub fn read_from(p: &Path, offset: u64, cap: u64, head_len: u32) -> std::io::Result<Vec<u8>> {
    use std::io::{Read, Seek, SeekFrom};
    let mut f = std::fs::File::open(p)?;
    let len = f.metadata()?.len();
    let mut out = len.to_le_bytes().to_vec();
    let h = (head_len.min(READ_FROM_HEAD_CAP) as u64).min(len);
    let mut head = Vec::with_capacity(h as usize);
    (&mut f).take(h).read_to_end(&mut head)?;
    out.extend_from_slice(&(head.len() as u32).to_le_bytes());
    out.extend_from_slice(&head);
    if len > offset {
        f.seek(SeekFrom::Start(offset))?;
        f.take((len - offset).min(cap)).read_to_end(&mut out)?;
    }
    Ok(out)
}

/// Body: raw bytes. Header `x-path`: URI-encoded absolute path. Writes temp + rename so a crash never
/// leaves a truncated file; falls back to an in-place write where rename is not allowed (e.g. locked folder ACLs).
#[tauri::command]
pub async fn fs_write(request: Request<'_>, st: State<'_, AppState>) -> R<()> {
    let path = request
        .headers()
        .get("x-path")
        .and_then(|v| v.to_str().ok())
        .map(percent_decode)
        .ok_or("Missing x-path header.")?;
    let InvokeBody::Raw(bytes) = request.body() else { return Err("Expected a binary body.".into()) };
    let bytes = bytes.clone();
    let p = st.scope.check(Path::new(&path))?;
    blocking(move || write_atomic(&p, &bytes)).await?
}

pub fn write_atomic(p: &Path, bytes: &[u8]) -> R<()> {
    let tmp = p.with_file_name(format!(".{}.scratchpad-tmp", p.file_name().and_then(|s| s.to_str()).unwrap_or("file")));
    let r = std::fs::write(&tmp, bytes).and_then(|_| std::fs::rename(&tmp, p));
    if r.is_err() {
        let _ = std::fs::remove_file(&tmp);
        std::fs::write(p, bytes).map_err(|e| io_err(p, e))?;
    }
    Ok(())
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

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Stat {
    exists: bool,
    size: u64,
    is_dir: bool,
}

#[tauri::command]
pub fn fs_stat(path: String, st: State<AppState>) -> R<Stat> {
    let p = st.scope.check(Path::new(&path))?;
    Ok(match std::fs::metadata(&p) {
        Ok(m) => Stat { exists: true, size: m.len(), is_dir: m.is_dir() },
        Err(_) => Stat { exists: false, size: 0, is_dir: false },
    })
}

#[tauri::command]
pub async fn fs_open_dialog(multiple: bool, app: AppHandle) -> R<Vec<String>> {
    let a = app.clone();
    let picked = blocking(move || {
        let d = a.dialog().file();
        if multiple { d.blocking_pick_files() } else { d.blocking_pick_file().map(|f| vec![f]) }
    })
    .await?;
    let st = app.state::<AppState>();
    Ok(picked
        .unwrap_or_default()
        .into_iter()
        .filter_map(|f| f.into_path().ok())
        .map(|p| {
            st.scope.allow_file(&p);
            p.to_string_lossy().into_owned()
        })
        .collect())
}

#[tauri::command]
pub async fn fs_save_dialog(suggested_name: String, app: AppHandle) -> R<Option<String>> {
    let a = app.clone();
    let picked = blocking(move || a.dialog().file().set_file_name(&suggested_name).blocking_save_file()).await?;
    let Some(p) = picked.and_then(|f| f.into_path().ok()) else { return Ok(None) };
    app.state::<AppState>().scope.allow_file(&p);
    Ok(Some(p.to_string_lossy().into_owned()))
}

#[tauri::command]
pub async fn fs_pick_folder(app: AppHandle) -> R<Option<String>> {
    let a = app.clone();
    let picked = blocking(move || a.dialog().file().blocking_pick_folder()).await?;
    let Some(p) = picked.and_then(|f| f.into_path().ok()) else { return Ok(None) };
    app.state::<AppState>().scope.allow_dir(&p);
    Ok(Some(p.to_string_lossy().into_owned()))
}

#[derive(Serialize)]
pub struct Entry {
    name: String,
    path: String,
    kind: &'static str,
}

#[tauri::command]
pub async fn fs_list_dir(path: String, st: State<'_, AppState>) -> R<Vec<Entry>> {
    let p = st.scope.check(Path::new(&path))?;
    blocking(move || {
        let mut out: Vec<Entry> = std::fs::read_dir(&p)
            .map_err(|e| io_err(&p, e))?
            .flatten()
            .map(|e| {
                let is_dir = e.file_type().map(|t| t.is_dir()).unwrap_or(false);
                Entry { name: e.file_name().to_string_lossy().into_owned(), path: e.path().to_string_lossy().into_owned(), kind: if is_dir { "directory" } else { "file" } }
            })
            .collect();
        out.sort_by(|a, b| (a.kind != "directory").cmp(&(b.kind != "directory")).then(a.name.to_lowercase().cmp(&b.name.to_lowercase())));
        Ok(out)
    })
    .await?
}

#[tauri::command]
pub fn fs_child(dir: String, name: String, st: State<AppState>) -> R<Option<String>> {
    if name.contains(['/', '\\']) || name == ".." {
        return Err("Invalid name.".into());
    }
    let d = st.scope.check(Path::new(&dir))?;
    let p = d.join(name);
    Ok(p.is_file().then(|| p.to_string_lossy().into_owned()))
}

#[tauri::command]
pub fn fs_watch(path: String, st: State<AppState>) -> R<()> {
    let p = st.scope.check(Path::new(&path))?;
    if let Some(w) = &st.watcher {
        w.watch(&p).map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub fn fs_unwatch(path: String, st: State<AppState>) {
    if let Some(w) = &st.watcher {
        w.unwatch(Path::new(&path));
    }
}

/// Markdown preview images: resolves `relative` against an opened file and, if it is an image that exists,
/// allows exactly that file on the asset protocol. Returns the absolute path for `convertFileSrc`.
#[tauri::command]
pub fn resolve_resource(base: String, relative: String, app: AppHandle, st: State<AppState>) -> R<Option<String>> {
    let base = st.scope.check(Path::new(&base))?;
    if relative.contains("://") || relative.starts_with("data:") {
        return Ok(None);
    }
    let rel = relative.split(['?', '#']).next().unwrap_or("");
    let target: PathBuf = base.parent().unwrap_or(Path::new("")).join(rel);
    let ext = target.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase();
    if !matches!(ext.as_str(), "png" | "jpg" | "jpeg" | "gif" | "svg" | "webp" | "bmp" | "ico") || !target.is_file() {
        return Ok(None);
    }
    let target = std::fs::canonicalize(&target).map_err(|e| io_err(&target, e))?;
    app.asset_protocol_scope().allow_file(&target).map_err(|e| e.to_string())?;
    Ok(Some(target.to_string_lossy().into_owned()))
}

// ------------------------------------------------------------------------------------------ search

#[tauri::command]
pub async fn search_run(id: u64, root: String, query: SearchQuery, limit: usize, on_hits: Channel<Vec<Hit>>, st: State<'_, AppState>) -> R<usize> {
    let root = st.scope.check(Path::new(&root))?;
    let cancel = Arc::new(AtomicBool::new(false));
    st.searches.lock().unwrap().insert(id, Arc::clone(&cancel));
    let c2 = Arc::clone(&cancel);
    let r = blocking(move || search::search(&root, &query, limit, &c2, |hits| { let _ = on_hits.send(hits); })).await?;
    st.searches.lock().unwrap().remove(&id);
    r.map(|s| s.files_scanned).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn search_cancel(id: u64, st: State<AppState>) {
    if let Some(c) = st.searches.lock().unwrap().get(&id) {
        c.store(true, Ordering::SeqCst);
    }
}

#[tauri::command]
pub async fn replace_preview(root: String, query: SearchQuery, replacement: String, st: State<'_, AppState>) -> R<Vec<FilePreview>> {
    let root = st.scope.check(Path::new(&root))?;
    blocking(move || search::replace_preview(&root, &query, &replacement).map_err(|e| e.to_string())).await?
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ApplyOut {
    written: usize,
    total_replacements: usize,
    errors: Vec<(String, String)>,
}

/// `files`: (path, expected text after replacement) pairs from the preview the user approved.
#[tauri::command]
pub async fn replace_apply(files: Vec<(String, String)>, query: SearchQuery, replacement: String, st: State<'_, AppState>) -> R<ApplyOut> {
    for (p, _) in &files {
        st.scope.check(Path::new(p))?;
    }
    let r = blocking(move || search::replace_apply(&files, &query, &replacement)).await?.map_err(|e| e.to_string())?;
    Ok(ApplyOut { written: r.written, total_replacements: r.total_replacements, errors: r.errors })
}

// ------------------------------------------------------------------------------------------ run

#[derive(Clone, Serialize)]
#[serde(tag = "type", content = "data", rename_all = "camelCase")]
pub enum RunEvent {
    Stdout(String),
    Stderr(String),
    Exit(i32),
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RunStarted {
    id: u64,
    command_line: String,
}

#[tauri::command]
pub async fn run_start(req: RunRequest, on_event: Channel<RunEvent>, st: State<'_, AppState>) -> R<RunStarted> {
    let (script, temp) = match (&req.file, &req.text) {
        (Some(f), _) => (st.scope.check(Path::new(f))?, None),
        (None, Some(t)) => {
            let p = run::write_temp_script(t).map_err(|e| e.to_string())?;
            (p.clone(), Some(p))
        }
        _ => return Err("Nothing to run.".into()),
    };
    if let Some(cwd) = &req.cwd {
        if !st.scope.allows_cwd(Path::new(cwd)) {
            return Err(format!("EACCES: {cwd} is not the folder of an opened file."));
        }
    }
    let shell = run::resolve_shell(req.shell.unwrap_or_default())?;
    let args = run::build_args(&req, &script);
    let id = st.next_id.fetch_add(1, Ordering::SeqCst);
    let (c1, c2, c3) = (on_event.clone(), on_event.clone(), on_event);
    let app = st.app.clone();
    let proc = run::spawn(
        &shell,
        &args,
        req.cwd.as_deref(),
        temp,
        Callbacks {
            on_stdout: Box::new(move |s| { let _ = c1.send(RunEvent::Stdout(s)); }),
            on_stderr: Box::new(move |s| { let _ = c2.send(RunEvent::Stderr(s)); }),
            on_exit: Box::new(move |code| {
                let _ = c3.send(RunEvent::Exit(code));
                app.state::<AppState>().runs.lock().unwrap().remove(&id);
            }),
        },
    )?;
    let command_line = proc.command_line.clone();
    st.runs.lock().unwrap().insert(id, proc);
    Ok(RunStarted { id, command_line })
}

#[tauri::command]
pub fn run_kill(id: u64, st: State<AppState>) {
    if let Some(p) = st.runs.lock().unwrap().get(&id) {
        p.kill();
    }
}

#[tauri::command]
pub fn run_has_motw(path: String, st: State<AppState>) -> R<bool> {
    let p = st.scope.check(Path::new(&path))?;
    Ok(run::has_mark_of_the_web(&p.to_string_lossy()))
}

// ------------------------------------------------------------------------------------------ environment

#[tauri::command]
pub fn env_list(scope: EnvScope, st: State<AppState>) -> R<Vec<EnvVar>> {
    st.env.list(scope).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn env_apply(scope: EnvScope, changes: Changes, st: State<'_, AppState>) -> R<Option<String>> {
    let m = Arc::clone(&st.env);
    let r = blocking(move || m.apply(scope, &changes)).await?;
    r.map(|b| b.map(|b| b.path)).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn env_backups(st: State<AppState>) -> R<Vec<env::BackupInfo>> {
    st.env.list_backups().map_err(|e| e.to_string())
}

/// Restores User, then Machine (the latter only prompts for elevation when it actually differs).
#[tauri::command]
pub async fn env_restore(id: String, st: State<'_, AppState>) -> R<()> {
    let m = Arc::clone(&st.env);
    blocking(move || -> R<()> {
        for scope in [EnvScope::User, EnvScope::Machine] {
            let c = m.restore_changes(&id, scope).map_err(|e| e.to_string())?;
            m.apply(scope, &c).map_err(|e| e.to_string())?;
        }
        Ok(())
    })
    .await?
}

#[tauri::command]
pub fn env_expand(value: String, st: State<AppState>) -> String {
    st.env.expand(&value)
}

#[tauri::command]
pub fn env_paths_exist(paths: Vec<String>, st: State<AppState>) -> Vec<bool> {
    env::paths_exist(&paths, |p| st.env.expand(p))
}

// ------------------------------------------------------------------------------------------ session & settings

fn collect_paths(v: &Value, out: &mut Vec<String>) {
    match v {
        Value::Object(m) => {
            if let (Some(Value::String(p)), true) = (m.get("path"), m.contains_key("id")) {
                out.push(p.clone());
            }
            m.values().for_each(|c| collect_paths(c, out));
        }
        Value::Array(a) => a.iter().for_each(|c| collect_paths(c, out)),
        _ => {}
    }
}

/// The session file stores the UI state plus the paths that were in scope when it was written, so that
/// restored tabs can be read again after a restart without widening the scope to arbitrary paths.
#[tauri::command]
pub fn session_load(st: State<AppState>) -> R<Option<Value>> {
    let p = st.data_dir.join("session").join("session.json");
    let Ok(bytes) = std::fs::read(&p) else { return Ok(None) };
    let v: Value = serde_json::from_slice(&bytes).map_err(|e| e.to_string())?;
    if let Some(Value::Array(paths)) = v.get("allowed") {
        for s in paths.iter().filter_map(Value::as_str) {
            st.scope.allow_file(Path::new(s));
        }
    }
    Ok(v.get("state").cloned())
}

#[tauri::command]
pub async fn session_save(state: Value, st: State<'_, AppState>) -> R<()> {
    let mut paths = Vec::new();
    collect_paths(&state, &mut paths);
    paths.retain(|p| st.scope.is_allowed(Path::new(p)));
    paths.sort();
    paths.dedup();
    let body = serde_json::to_vec(&serde_json::json!({ "state": state, "allowed": paths })).map_err(|e| e.to_string())?;
    let dir = st.data_dir.join("session");
    std::fs::create_dir_all(&dir).map_err(|e| io_err(&dir, e))?;
    let p = dir.join("session.json");
    blocking(move || write_atomic(&p, &body)).await?
}

fn store_path(st: &AppState, name: &str) -> R<PathBuf> {
    match name {
        "settings" | "sql-connections" => Ok(st.data_dir.join(format!("{name}.json"))),
        _ => Err("Unknown store.".into()),
    }
}

#[tauri::command]
pub fn store_load(name: String, st: State<AppState>) -> R<Option<Value>> {
    let p = store_path(&st, &name)?;
    match std::fs::read(&p) {
        Ok(b) => Ok(serde_json::from_slice(&b).ok()),
        Err(_) => Ok(None),
    }
}

#[tauri::command]
pub fn store_save(name: String, value: Value, st: State<AppState>) -> R<()> {
    let p = store_path(&st, &name)?;
    write_atomic(&p, &serde_json::to_vec_pretty(&value).map_err(|e| e.to_string())?)
}

// ------------------------------------------------------------------------------------------ helpers (JSON-RPC)

const SIDECAR_METHODS: &[&str] = &["ping", "tsql.lint", "tsql.format", "sql.query"];
const PS_METHODS: &[&str] = &["ping", "ps.lint", "ps.format", "ps.parameters"];

#[tauri::command]
pub async fn sidecar_request(method: String, params: Value, st: State<'_, AppState>) -> R<Value> {
    if !SIDECAR_METHODS.contains(&method.as_str()) {
        return Err(format!("Unknown sidecar method '{method}'."));
    }
    let client = st.sidecar()?;
    let timeout = if method == "sql.query" { Duration::from_secs(600) } else { Duration::from_secs(20) };
    blocking(move || client.call(&method, params, timeout).map_err(|e| e.to_string())).await?
}

#[tauri::command]
pub async fn ps_request(method: String, params: Value, st: State<'_, AppState>) -> R<Value> {
    if !PS_METHODS.contains(&method.as_str()) {
        return Err(format!("Unknown PowerShell worker method '{method}'."));
    }
    let client = st.ps_worker()?;
    // The first call loads PSScriptAnalyzer, which can take several seconds.
    blocking(move || client.call(&method, params, Duration::from_secs(60)).map_err(|e| e.to_string())).await?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn read_from_returns_length_and_tail() {
        let dir = std::env::temp_dir().join(format!("sp-readfrom-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let p = dir.join("app.log");
        std::fs::write(&p, b"line1\nline2\n").unwrap();
        // (length, head, data)
        let parse = |out: Vec<u8>| {
            let len = u64::from_le_bytes(out[..8].try_into().unwrap());
            let h = u32::from_le_bytes(out[8..12].try_into().unwrap()) as usize;
            (len, out[12..12 + h].to_vec(), out[12 + h..].to_vec())
        };
        assert_eq!(parse(read_from(&p, 6, READ_FROM_CAP, 0).unwrap()), (12, vec![], b"line2\n".to_vec()));
        // Head plus data from the same open handle.
        assert_eq!(parse(read_from(&p, 6, READ_FROM_CAP, 5).unwrap()), (12, b"line1".to_vec(), b"line2\n".to_vec()));
        // Capped read, then nothing new, then truncation reports the smaller length and a head clipped to it.
        assert_eq!(parse(read_from(&p, 0, 3, 0).unwrap()).2, b"lin".to_vec());
        assert_eq!(parse(read_from(&p, 12, READ_FROM_CAP, 0).unwrap()), (12, vec![], vec![]));
        std::fs::write(&p, b"x").unwrap();
        assert_eq!(parse(read_from(&p, 12, READ_FROM_CAP, 5).unwrap()), (1, b"x".to_vec(), vec![]));
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn decodes_percent_paths() {
        assert_eq!(percent_decode("C%3A%5CUsers%5Cj%20d%5C%C3%A9.sql"), "C:\\Users\\j d\\é.sql");
        assert_eq!(percent_decode("100%"), "100%");
    }

    #[test]
    fn collects_ref_paths_only() {
        let v = serde_json::json!({ "tabs": [{ "fileRef": { "id": "a", "name": "a.sql", "path": "/x/a.sql" } }, { "path": "/not/a/ref" }], "recent": [{ "ref": { "id": "b", "path": "/y/b.md" } }] });
        let mut out = Vec::new();
        collect_paths(&v, &mut out);
        out.sort();
        assert_eq!(out, ["/x/a.sql", "/y/b.md"]);
    }

    #[test]
    fn atomic_write_replaces_content() {
        let d = std::env::temp_dir().join(format!("sp-aw-{}", std::process::id()));
        std::fs::create_dir_all(&d).unwrap();
        let f = d.join("a.txt");
        std::fs::write(&f, "old content that is longer").unwrap();
        write_atomic(&f, b"new").unwrap();
        assert_eq!(std::fs::read(&f).unwrap(), b"new");
        assert_eq!(std::fs::read_dir(&d).unwrap().count(), 1);
        std::fs::remove_dir_all(d).unwrap();
    }
}
