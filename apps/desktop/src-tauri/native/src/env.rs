//! Environment variable editor backend (spec §4.6).
//!
//! * Reads/writes `HKCU\Environment` (User) and `HKLM\...\Session Manager\Environment` (Machine) directly,
//!   never via `setx` (which truncates at 1024 characters).
//! * Preserves the value type: `REG_EXPAND_SZ` stays `REG_EXPAND_SZ`; `%VAR%` text is never expanded on write.
//! * Writes a JSON backup of both scopes to `%APPDATA%\Scratchpad\env-backups\` before every change.
//! * Broadcasts `WM_SETTINGCHANGE("Environment")` after a successful write.
//! * Machine writes run in an elevated copy of the app (`--elevated-env-apply <file>`), so the main
//!   process never runs elevated.

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize, Default)]
pub enum Kind {
    #[default]
    #[serde(rename = "REG_SZ")]
    Sz,
    #[serde(rename = "REG_EXPAND_SZ")]
    ExpandSz,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Serialize)]
pub struct EnvVar {
    pub name: String,
    pub value: String,
    pub kind: Kind,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize, Hash, PartialOrd, Ord)]
pub enum EnvScope {
    User,
    Machine,
}

#[derive(Debug, Clone, Default, Deserialize, Serialize, PartialEq, Eq)]
pub struct Changes {
    #[serde(default)]
    pub set: Vec<EnvVar>,
    #[serde(default)]
    pub remove: Vec<String>,
}

impl Changes {
    pub fn is_empty(&self) -> bool {
        self.set.is_empty() && self.remove.is_empty()
    }
}

#[derive(Debug, thiserror::Error)]
pub enum EnvError {
    #[error("{0}")]
    Io(#[from] std::io::Error),
    #[error("{0}")]
    Json(#[from] serde_json::Error),
    #[error("Invalid variable name '{0}'. Names cannot be empty or contain '='.")]
    InvalidName(String),
    #[error("Administrator approval was cancelled. Machine variables were not changed.")]
    ElevationCancelled,
    #[error("The elevated helper failed (exit code {0}). Machine variables may not have been changed.")]
    ElevationFailed(u32),
    #[error("Backup '{0}' was not found.")]
    BackupNotFound(String),
    #[error("{0}")]
    Other(String),
}

pub type Result<T> = std::result::Result<T, EnvError>;

/// Storage the manager writes through. The registry on Windows; an in-memory map in tests.
pub trait EnvBackend: Send + Sync {
    fn list(&self, scope: EnvScope) -> Result<Vec<EnvVar>>;
    fn write(&self, scope: EnvScope, changes: &Changes) -> Result<()>;
    /// Tells running applications (Explorer, new terminals) that the environment changed.
    fn broadcast(&self) {}
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Backup {
    pub created_at: String,
    pub user: Vec<EnvVar>,
    pub machine: Vec<EnvVar>,
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BackupInfo {
    pub id: String,
    pub created_at: String,
    pub path: String,
}

pub fn validate_name(name: &str) -> Result<()> {
    if name.trim().is_empty() || name.contains('=') || name.contains('\0') {
        return Err(EnvError::InvalidName(name.to_string()));
    }
    Ok(())
}

/// Default backup folder: `%APPDATA%\Scratchpad\env-backups`.
pub fn default_backup_dir() -> PathBuf {
    let base = std::env::var_os("APPDATA").map(PathBuf::from).unwrap_or_else(std::env::temp_dir);
    base.join("Scratchpad").join("env-backups")
}

pub struct EnvManager<B: EnvBackend> {
    pub backend: B,
    pub backup_dir: PathBuf,
}

impl<B: EnvBackend> EnvManager<B> {
    pub fn new(backend: B, backup_dir: PathBuf) -> Self {
        Self { backend, backup_dir }
    }

    pub fn list(&self, scope: EnvScope) -> Result<Vec<EnvVar>> {
        let mut v = self.backend.list(scope)?;
        v.sort_by_key(|e| e.name.to_lowercase());
        Ok(v)
    }

    /// Writes a backup of both scopes. A scope that cannot be read (rare) is stored as empty, not skipped.
    pub fn backup(&self) -> Result<BackupInfo> {
        std::fs::create_dir_all(&self.backup_dir)?;
        let now = chrono::Local::now();
        let backup = Backup {
            created_at: now.to_rfc3339(),
            user: self.backend.list(EnvScope::User).unwrap_or_default(),
            machine: self.backend.list(EnvScope::Machine).unwrap_or_default(),
        };
        let stem = format!("env_{}", now.format("%Y%m%d_%H%M"));
        let mut id = stem.clone();
        let mut n = 2;
        while self.backup_dir.join(format!("{id}.json")).exists() {
            id = format!("{stem}_{n}");
            n += 1;
        }
        let path = self.backup_dir.join(format!("{id}.json"));
        std::fs::write(&path, serde_json::to_vec_pretty(&backup)?)?;
        Ok(BackupInfo { id, created_at: backup.created_at, path: path.to_string_lossy().into_owned() })
    }

    /// Backup → write → broadcast. The write is not attempted when the backup fails.
    pub fn apply(&self, scope: EnvScope, changes: &Changes) -> Result<Option<BackupInfo>> {
        if changes.is_empty() {
            return Ok(None);
        }
        for v in &changes.set {
            validate_name(&v.name)?;
        }
        let info = self.backup()?;
        self.backend.write(scope, changes)?;
        self.backend.broadcast();
        Ok(Some(info))
    }

    pub fn list_backups(&self) -> Result<Vec<BackupInfo>> {
        let mut out = Vec::new();
        let Ok(rd) = std::fs::read_dir(&self.backup_dir) else { return Ok(out) };
        for e in rd.flatten() {
            let p = e.path();
            if p.extension().and_then(|s| s.to_str()) != Some("json") {
                continue;
            }
            let Some(id) = p.file_stem().and_then(|s| s.to_str()).map(str::to_string) else { continue };
            let created_at = std::fs::read(&p)
                .ok()
                .and_then(|b| serde_json::from_slice::<Backup>(&b).ok())
                .map(|b| b.created_at)
                .unwrap_or_default();
            out.push(BackupInfo { id, created_at, path: p.to_string_lossy().into_owned() });
        }
        out.sort_by(|a, b| b.created_at.cmp(&a.created_at).then(b.id.cmp(&a.id)));
        Ok(out)
    }

    pub fn read_backup(&self, id: &str) -> Result<Backup> {
        if id.contains(['/', '\\']) || id.contains("..") {
            return Err(EnvError::BackupNotFound(id.to_string()));
        }
        let p = self.backup_dir.join(format!("{id}.json"));
        let bytes = std::fs::read(&p).map_err(|_| EnvError::BackupNotFound(id.to_string()))?;
        Ok(serde_json::from_slice(&bytes)?)
    }

    /// The changes that would bring `scope` back to the backup's state.
    pub fn restore_changes(&self, id: &str, scope: EnvScope) -> Result<Changes> {
        let b = self.read_backup(id)?;
        let target = match scope {
            EnvScope::User => b.user,
            EnvScope::Machine => b.machine,
        };
        Ok(diff(&self.backend.list(scope)?, &target))
    }

    /// Restores one scope from a backup (itself backed up first, so a restore can be undone).
    pub fn restore(&self, id: &str, scope: EnvScope) -> Result<Option<BackupInfo>> {
        let changes = self.restore_changes(id, scope)?;
        self.apply(scope, &changes)
    }

    /// Expands `%NAME%` the way Windows does for a new process: Machine values, then User values override,
    /// falling back to this process's environment. Unknown references are left as-is.
    pub fn expand(&self, value: &str) -> String {
        let mut table: BTreeMap<String, String> = BTreeMap::new();
        for (k, v) in std::env::vars() {
            table.insert(k.to_uppercase(), v);
        }
        for scope in [EnvScope::Machine, EnvScope::User] {
            for v in self.backend.list(scope).unwrap_or_default() {
                // Nested references inside registry values (e.g. Path=%SystemRoot%\system32) expand from the process env.
                let resolved = expand_with(&v.value, &|n| std::env::var(n).ok());
                table.insert(v.name.to_uppercase(), resolved);
            }
        }
        expand_with(value, &|n| table.get(&n.to_uppercase()).cloned())
    }
}

/// Changes turning `current` into `target` (names compared case-insensitively, as Windows does).
pub fn diff(current: &[EnvVar], target: &[EnvVar]) -> Changes {
    let cur: BTreeMap<String, &EnvVar> = current.iter().map(|v| (v.name.to_lowercase(), v)).collect();
    let tgt: BTreeMap<String, &EnvVar> = target.iter().map(|v| (v.name.to_lowercase(), v)).collect();
    let mut c = Changes::default();
    for (k, t) in &tgt {
        match cur.get(k) {
            Some(v) if v.value == t.value && v.kind == t.kind => {}
            _ => c.set.push((*t).clone()),
        }
    }
    for (k, v) in &cur {
        if !tgt.contains_key(k) {
            c.remove.push(v.name.clone());
        }
    }
    c
}

/// `%NAME%` expansion. `%%` and unterminated `%` are copied through.
pub fn expand_with(value: &str, lookup: &dyn Fn(&str) -> Option<String>) -> String {
    let mut out = String::with_capacity(value.len());
    let mut rest = value;
    while let Some(start) = rest.find('%') {
        out.push_str(&rest[..start]);
        let after = &rest[start + 1..];
        match after.find('%') {
            Some(end) if end > 0 => {
                let name = &after[..end];
                match lookup(name) {
                    Some(v) => out.push_str(&v),
                    None => {
                        out.push('%');
                        out.push_str(name);
                        out.push('%');
                    }
                }
                rest = &after[end + 1..];
            }
            Some(_) => {
                out.push_str("%%");
                rest = &after[1..];
            }
            None => {
                out.push_str(&rest[start..]);
                rest = "";
            }
        }
    }
    out.push_str(rest);
    out
}

/// Splits a PATH-like value into entries (empty entries are dropped).
pub fn split_path(value: &str) -> Vec<String> {
    value.split(';').map(str::trim).filter(|s| !s.is_empty()).map(str::to_string).collect()
}

pub fn paths_exist(paths: &[String], expand: impl Fn(&str) -> String) -> Vec<bool> {
    paths.iter().map(|p| Path::new(&expand(p)).exists()).collect()
}

/// In-memory backend for tests and for non-Windows development builds.
#[derive(Default)]
pub struct MemoryBackend {
    pub data: std::sync::Mutex<BTreeMap<EnvScope, Vec<EnvVar>>>,
    pub broadcasts: std::sync::atomic::AtomicUsize,
    pub fail_writes: std::sync::atomic::AtomicBool,
}

impl EnvBackend for MemoryBackend {
    fn list(&self, scope: EnvScope) -> Result<Vec<EnvVar>> {
        Ok(self.data.lock().unwrap().get(&scope).cloned().unwrap_or_default())
    }
    fn write(&self, scope: EnvScope, changes: &Changes) -> Result<()> {
        if self.fail_writes.load(std::sync::atomic::Ordering::SeqCst) {
            return Err(EnvError::Other("Access is denied.".into()));
        }
        let mut d = self.data.lock().unwrap();
        let vars = d.entry(scope).or_default();
        for r in &changes.remove {
            vars.retain(|v| !v.name.eq_ignore_ascii_case(r));
        }
        for s in &changes.set {
            match vars.iter_mut().find(|v| v.name.eq_ignore_ascii_case(&s.name)) {
                Some(v) => *v = s.clone(),
                None => vars.push(s.clone()),
            }
        }
        Ok(())
    }
    fn broadcast(&self) {
        self.broadcasts.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
    }
}

/// Request file passed to the elevated helper.
#[derive(Debug, Deserialize, Serialize)]
pub struct ElevatedRequest {
    pub scope: EnvScope,
    pub changes: Changes,
    /// Registry key under HKLM/HKCU to write to; tests point this at `Software\Scratchpad\Test`.
    pub key_override: Option<String>,
}

#[cfg(windows)]
pub mod registry {
    use super::*;
    use winreg::enums::*;
    use winreg::{RegKey, RegValue};

    pub const USER_KEY: &str = "Environment";
    pub const MACHINE_KEY: &str = r"SYSTEM\CurrentControlSet\Control\Session Manager\Environment";

    /// Reads and writes environment variables in the registry. `user_key`/`machine_key` are overridable so
    /// tests can run against `HKCU\Software\Scratchpad\Test` and never touch the real Environment keys.
    pub struct RegistryBackend {
        pub user_key: String,
        pub machine_key: String,
        /// When true, Machine writes always go through the elevated helper. When false (tests), they are
        /// written directly to `machine_key` under HKCU.
        pub elevate_machine: bool,
        pub broadcast_enabled: bool,
    }

    impl Default for RegistryBackend {
        fn default() -> Self {
            Self { user_key: USER_KEY.into(), machine_key: MACHINE_KEY.into(), elevate_machine: true, broadcast_enabled: true }
        }
    }

    fn to_wide_nul(s: &str) -> Vec<u8> {
        s.encode_utf16().chain(std::iter::once(0)).flat_map(|u| u.to_le_bytes()).collect()
    }

    fn from_wide(bytes: &[u8]) -> String {
        let units: Vec<u16> = bytes.chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect();
        let end = units.iter().position(|&u| u == 0).unwrap_or(units.len());
        String::from_utf16_lossy(&units[..end])
    }

    pub fn read_key(key: &RegKey) -> Result<Vec<EnvVar>> {
        let mut out = Vec::new();
        for item in key.enum_values() {
            let (name, val) = item?;
            let kind = match val.vtype {
                REG_EXPAND_SZ => Kind::ExpandSz,
                REG_SZ => Kind::Sz,
                _ => continue, // binary/DWORD values are not environment variables
            };
            out.push(EnvVar { name, value: from_wide(&val.bytes), kind });
        }
        Ok(out)
    }

    pub fn write_key(key: &RegKey, changes: &Changes) -> Result<()> {
        for name in &changes.remove {
            match key.delete_value(name) {
                Ok(()) => {}
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
                Err(e) => return Err(e.into()),
            }
        }
        for v in &changes.set {
            let vtype = match v.kind {
                Kind::ExpandSz => REG_EXPAND_SZ,
                Kind::Sz => REG_SZ,
            };
            key.set_raw_value(&v.name, &RegValue { bytes: to_wide_nul(&v.value).into(), vtype })?;
        }
        Ok(())
    }

    impl RegistryBackend {
        fn open(&self, scope: EnvScope, write: bool) -> Result<RegKey> {
            let flags = if write { KEY_READ | KEY_SET_VALUE } else { KEY_READ };
            let (root, path) = match scope {
                EnvScope::User => (RegKey::predef(HKEY_CURRENT_USER), &self.user_key),
                EnvScope::Machine if self.elevate_machine => (RegKey::predef(HKEY_LOCAL_MACHINE), &self.machine_key),
                EnvScope::Machine => (RegKey::predef(HKEY_CURRENT_USER), &self.machine_key),
            };
            if write && path != USER_KEY && path != MACHINE_KEY {
                return Ok(root.create_subkey(path)?.0);
            }
            Ok(root.open_subkey_with_flags(path, flags)?)
        }
    }

    impl EnvBackend for RegistryBackend {
        fn list(&self, scope: EnvScope) -> Result<Vec<EnvVar>> {
            read_key(&self.open(scope, false)?)
        }
        fn write(&self, scope: EnvScope, changes: &Changes) -> Result<()> {
            if scope == EnvScope::Machine && self.elevate_machine {
                return run_elevated(&ElevatedRequest { scope, changes: changes.clone(), key_override: None });
            }
            write_key(&self.open(scope, true)?, changes)
        }
        fn broadcast(&self) {
            if self.broadcast_enabled {
                broadcast_setting_change();
            }
        }
    }

    /// `SendMessageTimeout(HWND_BROADCAST, WM_SETTINGCHANGE, 0, "Environment", SMTO_ABORTIFHUNG, 5000)`.
    pub fn broadcast_setting_change() {
        use windows::Win32::Foundation::{HWND, LPARAM, WPARAM};
        use windows::Win32::UI::WindowsAndMessaging::{SendMessageTimeoutW, HWND_BROADCAST, SMTO_ABORTIFHUNG, WM_SETTINGCHANGE};
        let s: Vec<u16> = "Environment".encode_utf16().chain(std::iter::once(0)).collect();
        let mut result = 0usize;
        unsafe {
            let _ = SendMessageTimeoutW(HWND_BROADCAST as HWND, WM_SETTINGCHANGE, WPARAM(0), LPARAM(s.as_ptr() as isize), SMTO_ABORTIFHUNG, 5000, Some(&mut result));
        }
    }

    /// Launches this executable elevated (`runas`) with `--elevated-env-apply <request.json>` and waits for it.
    pub fn run_elevated(req: &ElevatedRequest) -> Result<()> {
        use windows::core::PCWSTR;
        use windows::Win32::Foundation::{CloseHandle, ERROR_CANCELLED};
        use windows::Win32::System::Threading::{GetExitCodeProcess, WaitForSingleObject, INFINITE};
        use windows::Win32::UI::Shell::{ShellExecuteExW, SEE_MASK_NOCLOSEPROCESS, SEE_MASK_NO_CONSOLE, SHELLEXECUTEINFOW};
        use windows::Win32::UI::WindowsAndMessaging::SW_HIDE;

        let dir = std::env::temp_dir().join("Scratchpad");
        std::fs::create_dir_all(&dir)?;
        let file = dir.join(format!("env-apply-{}-{}.json", std::process::id(), chrono::Local::now().format("%H%M%S%3f")));
        std::fs::write(&file, serde_json::to_vec(req)?)?;
        let exe = std::env::current_exe()?;
        let wide = |s: &str| s.encode_utf16().chain(std::iter::once(0)).collect::<Vec<u16>>();
        let verb = wide("runas");
        let exe_w = wide(&exe.to_string_lossy());
        let params = wide(&format!("--elevated-env-apply \"{}\"", file.display()));
        let mut info = SHELLEXECUTEINFOW {
            cbSize: std::mem::size_of::<SHELLEXECUTEINFOW>() as u32,
            fMask: SEE_MASK_NOCLOSEPROCESS | SEE_MASK_NO_CONSOLE,
            lpVerb: PCWSTR(verb.as_ptr()),
            lpFile: PCWSTR(exe_w.as_ptr()),
            lpParameters: PCWSTR(params.as_ptr()),
            nShow: SW_HIDE.0,
            ..Default::default()
        };
        let launched = unsafe { ShellExecuteExW(&mut info) };
        if let Err(e) = launched {
            let _ = std::fs::remove_file(&file);
            if e.code() == ERROR_CANCELLED.to_hresult() {
                return Err(EnvError::ElevationCancelled);
            }
            return Err(EnvError::Other(e.message()));
        }
        let mut code = 1u32;
        unsafe {
            WaitForSingleObject(info.hProcess, INFINITE);
            let _ = GetExitCodeProcess(info.hProcess, &mut code);
            let _ = CloseHandle(info.hProcess);
        }
        let _ = std::fs::remove_file(&file);
        if code != 0 {
            return Err(EnvError::ElevationFailed(code));
        }
        Ok(())
    }
}

/// Entry point of the elevated helper process. Applies the request to the Machine key and returns an exit code.
/// The unelevated parent already wrote the backup and performs the broadcast.
pub fn run_elevated_helper(request_file: &Path) -> i32 {
    let req: ElevatedRequest = match std::fs::read(request_file).ok().and_then(|b| serde_json::from_slice(&b).ok()) {
        Some(r) => r,
        None => return 2,
    };
    if req.changes.set.iter().any(|v| validate_name(&v.name).is_err()) {
        return 3;
    }
    #[cfg(windows)]
    {
        use winreg::enums::*;
        let root = winreg::RegKey::predef(HKEY_LOCAL_MACHINE);
        let path = req.key_override.as_deref().unwrap_or(registry::MACHINE_KEY);
        let key = match root.open_subkey_with_flags(path, KEY_READ | KEY_SET_VALUE) {
            Ok(k) => k,
            Err(_) => return 5,
        };
        match registry::write_key(&key, &req.changes) {
            Ok(()) => 0,
            Err(_) => 4,
        }
    }
    #[cfg(not(windows))]
    {
        let _ = req.scope;
        1
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn var(n: &str, v: &str, k: Kind) -> EnvVar {
        EnvVar { name: n.into(), value: v.into(), kind: k }
    }

    fn manager() -> (EnvManager<MemoryBackend>, tempfile::TempDir) {
        let dir = tempfile::tempdir().unwrap();
        let m = EnvManager::new(MemoryBackend::default(), dir.path().join("env-backups"));
        m.backend.data.lock().unwrap().insert(EnvScope::User, vec![var("Path", r"%USERPROFILE%\bin;C:\tools", Kind::ExpandSz), var("EDITOR", "code", Kind::Sz)]);
        m.backend.data.lock().unwrap().insert(EnvScope::Machine, vec![var("ComSpec", r"%SystemRoot%\system32\cmd.exe", Kind::ExpandSz)]);
        (m, dir)
    }

    #[test]
    fn apply_backs_up_first_and_broadcasts() {
        let (m, _d) = manager();
        let info = m.apply(EnvScope::User, &Changes { set: vec![var("EDITOR", "notepad", Kind::Sz)], remove: vec![] }).unwrap().unwrap();
        assert!(info.id.starts_with("env_"));
        let b = m.read_backup(&info.id).unwrap();
        assert_eq!(b.user.iter().find(|v| v.name == "EDITOR").unwrap().value, "code");
        assert_eq!(b.machine.len(), 1);
        assert_eq!(m.list(EnvScope::User).unwrap().iter().find(|v| v.name == "EDITOR").unwrap().value, "notepad");
        assert_eq!(m.backend.broadcasts.load(std::sync::atomic::Ordering::SeqCst), 1);
    }

    #[test]
    fn expand_sz_is_preserved_and_not_expanded() {
        let (m, _d) = manager();
        m.apply(EnvScope::User, &Changes { set: vec![var("Path", r"%USERPROFILE%\bin;C:\tools;%LOCALAPPDATA%\x", Kind::ExpandSz)], remove: vec![] }).unwrap();
        let p = m.list(EnvScope::User).unwrap().into_iter().find(|v| v.name == "Path").unwrap();
        assert_eq!(p.kind, Kind::ExpandSz);
        assert!(p.value.contains("%LOCALAPPDATA%"));
    }

    #[test]
    fn failed_write_still_leaves_backup_and_no_broadcast() {
        let (m, _d) = manager();
        m.backend.fail_writes.store(true, std::sync::atomic::Ordering::SeqCst);
        assert!(m.apply(EnvScope::User, &Changes { set: vec![var("X", "1", Kind::Sz)], remove: vec![] }).is_err());
        assert_eq!(m.list_backups().unwrap().len(), 1);
        assert_eq!(m.backend.broadcasts.load(std::sync::atomic::Ordering::SeqCst), 0);
    }

    #[test]
    fn backups_get_unique_ids_and_restore_round_trips() {
        let (m, _d) = manager();
        let first = m.apply(EnvScope::User, &Changes { set: vec![], remove: vec!["EDITOR".into()] }).unwrap().unwrap();
        let second = m.apply(EnvScope::User, &Changes { set: vec![var("NEW", "1", Kind::Sz)], remove: vec![] }).unwrap().unwrap();
        assert_ne!(first.id, second.id);
        assert_eq!(m.list_backups().unwrap().len(), 2);
        let c = m.restore_changes(&first.id, EnvScope::User).unwrap();
        assert_eq!(c.set, vec![var("EDITOR", "code", Kind::Sz)]);
        assert_eq!(c.remove, vec!["NEW".to_string()]);
        m.restore(&first.id, EnvScope::User).unwrap();
        let names: Vec<String> = m.list(EnvScope::User).unwrap().into_iter().map(|v| v.name).collect();
        assert_eq!(names, ["EDITOR", "Path"]);
        assert!(m.read_backup("../evil").is_err());
    }

    #[test]
    fn rejects_bad_names_before_writing() {
        let (m, _d) = manager();
        assert!(matches!(m.apply(EnvScope::User, &Changes { set: vec![var("A=B", "1", Kind::Sz)], remove: vec![] }), Err(EnvError::InvalidName(_))));
        assert!(m.list_backups().unwrap().is_empty());
    }

    #[test]
    fn expansion_rules() {
        let look = |n: &str| match n.to_uppercase().as_str() {
            "A" => Some("1".to_string()),
            "B" => Some("two".to_string()),
            _ => None,
        };
        assert_eq!(expand_with("%a%-%B%", &look), "1-two");
        assert_eq!(expand_with("%MISSING%\\x", &look), "%MISSING%\\x");
        assert_eq!(expand_with("100%% done %a", &look), "100%% done %a");
        let (m, _d) = manager();
        m.backend.data.lock().unwrap().get_mut(&EnvScope::User).unwrap().push(var("SP_TEST_ROOT", r"C:\sp", Kind::Sz));
        assert_eq!(m.expand(r"%sp_test_root%\bin"), r"C:\sp\bin");
    }

    #[test]
    fn diff_is_case_insensitive_and_detects_kind_changes() {
        let c = diff(&[var("PATH", "a", Kind::Sz)], &[var("Path", "a", Kind::ExpandSz)]);
        assert_eq!(c.set.len(), 1);
        assert!(c.remove.is_empty());
        assert_eq!(split_path("a; ;b;"), ["a", "b"]);
    }

    /// Registry round trip against HKCU\Software\Scratchpad\Test — never the real Environment key (spec §9).
    #[cfg(windows)]
    #[test]
    fn registry_round_trip_in_test_key() {
        use registry::RegistryBackend;
        let backend = RegistryBackend { user_key: r"Software\Scratchpad\Test\User".into(), machine_key: r"Software\Scratchpad\Test\Machine".into(), elevate_machine: false, broadcast_enabled: false };
        let dir = tempfile::tempdir().unwrap();
        let m = EnvManager::new(backend, dir.path().to_path_buf());
        let long = "x".repeat(5000);
        m.apply(EnvScope::User, &Changes { set: vec![var("SP_EXPAND", r"%USERPROFILE%\bin", Kind::ExpandSz), var("SP_LONG", &long, Kind::Sz)], remove: vec![] }).unwrap();
        let vars = m.list(EnvScope::User).unwrap();
        let e = vars.iter().find(|v| v.name == "SP_EXPAND").unwrap();
        assert_eq!(e.kind, Kind::ExpandSz);
        assert_eq!(e.value, r"%USERPROFILE%\bin");
        assert_eq!(vars.iter().find(|v| v.name == "SP_LONG").unwrap().value.len(), 5000);
        m.apply(EnvScope::User, &Changes { set: vec![], remove: vec!["SP_EXPAND".into(), "SP_LONG".into()] }).unwrap();
        assert!(m.list(EnvScope::User).unwrap().is_empty());
        let _ = winreg::RegKey::predef(winreg::enums::HKEY_CURRENT_USER).delete_subkey_all(r"Software\Scratchpad\Test");
    }
}
