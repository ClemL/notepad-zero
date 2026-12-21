use scratchpad_native::env::{default_backup_dir, EnvManager};
use scratchpad_native::rpc::{ChildSpec, RpcClient};
use scratchpad_native::run::RunningProcess;
use scratchpad_native::scope::Scope;
use scratchpad_native::watch::FileWatcher;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64};
use std::sync::{Arc, Mutex, OnceLock};
use tauri::{AppHandle, Emitter, Manager};

#[cfg(windows)]
pub type Backend = scratchpad_native::env::registry::RegistryBackend;
/// Non-Windows development builds edit an in-memory table so the UI can be exercised without a registry.
#[cfg(not(windows))]
pub type Backend = scratchpad_native::env::MemoryBackend;

pub struct AppState {
    pub app: AppHandle,
    pub scope: Scope,
    pub data_dir: PathBuf,
    pub startup_files: Mutex<Vec<String>>,
    pub closing: AtomicBool,
    pub watcher: Option<FileWatcher>,
    pub searches: Mutex<HashMap<u64, Arc<AtomicBool>>>,
    pub runs: Mutex<HashMap<u64, Arc<RunningProcess>>>,
    pub next_id: AtomicU64,
    pub env: Arc<EnvManager<Backend>>,
    sidecar: OnceLock<Result<Arc<RpcClient>, String>>,
    ps_worker: OnceLock<Result<Arc<RpcClient>, String>>,
}

impl AppState {
    pub fn new(app: AppHandle) -> Result<Self, Box<dyn std::error::Error>> {
        // Spec §4.1: %APPDATA%\Scratchpad (session under session\). Other OSes: the platform app-data folder.
        let data_dir = match std::env::var_os("APPDATA") {
            Some(a) if cfg!(windows) => PathBuf::from(a).join("Scratchpad"),
            _ => app.path().app_data_dir()?,
        };
        std::fs::create_dir_all(&data_dir)?;
        let app2 = app.clone();
        let watcher = FileWatcher::new(move |p| {
            let _ = app2.emit("file-changed", p.to_string_lossy().into_owned());
        })
        .ok();
        Ok(Self {
            app,
            scope: Scope::default(),
            data_dir,
            startup_files: Mutex::default(),
            closing: AtomicBool::new(false),
            watcher,
            searches: Mutex::default(),
            runs: Mutex::default(),
            next_id: AtomicU64::new(1),
            env: Arc::new(EnvManager::new(Backend::default(), default_backup_dir())),
            sidecar: OnceLock::new(),
            ps_worker: OnceLock::new(),
        })
    }

    fn resource(&self, rel: &str) -> Option<PathBuf> {
        let p = self.app.path().resource_dir().ok()?.join(rel);
        p.exists().then_some(p)
    }

    /// .NET sidecar: bundled `sidecar/` resource, else `SCRATCHPAD_SIDECAR`, else the repo's publish folder (dev).
    pub fn sidecar(&self) -> Result<Arc<RpcClient>, String> {
        self.sidecar
            .get_or_init(|| {
                let exe = if cfg!(windows) { "Scratchpad.Sidecar.exe" } else { "Scratchpad.Sidecar" };
                let dev = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../sidecar/publish").join(exe);
                let path = self
                    .resource(&format!("sidecar/{exe}"))
                    .or_else(|| std::env::var_os("SCRATCHPAD_SIDECAR").map(PathBuf::from))
                    .or_else(|| dev.exists().then_some(dev))
                    .ok_or_else(|| "The T-SQL sidecar is not installed (run `pnpm build:sidecar`).".to_string())?;
                Ok(Arc::new(RpcClient::new(ChildSpec { program: path, args: vec![], cwd: None })))
            })
            .clone()
    }

    /// PowerShell lint/format worker: `pwsh -File ps-worker.ps1` (Windows PowerShell 5.1 if pwsh is absent).
    pub fn ps_worker(&self) -> Result<Arc<RpcClient>, String> {
        self.ps_worker
            .get_or_init(|| {
                let dev = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("resources/ps-worker.ps1");
                let script = self.resource("ps-worker.ps1").or_else(|| dev.exists().then_some(dev)).ok_or("ps-worker.ps1 is missing.")?;
                let shell = scratchpad_native::run::resolve_shell(scratchpad_native::run::Shell::Pwsh)?;
                // Bypass applies to this bundled worker only; user scripts follow the "Execution policy" setting.
                let args = ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File"]
                    .iter()
                    .map(|s| s.to_string())
                    .chain(std::iter::once(script.to_string_lossy().into_owned()))
                    .collect();
                Ok(Arc::new(RpcClient::new(ChildSpec { program: shell, args, cwd: None })))
            })
            .clone()
    }
}
