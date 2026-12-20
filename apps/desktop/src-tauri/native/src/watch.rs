//! External-change detection (spec §4.1, P1). Watches each file's parent folder (non-recursive) so atomic
//! saves by other editors (write temp + rename) are still seen, and reports changes for watched files only.

use notify::{Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

pub struct FileWatcher {
    watcher: Mutex<RecommendedWatcher>,
    files: Arc<Mutex<HashMap<String, PathBuf>>>,
    dirs: Mutex<HashMap<PathBuf, usize>>,
}

fn key(p: &Path) -> String {
    let s = p.to_string_lossy().replace('\\', "/");
    if cfg!(windows) { s.to_lowercase() } else { s }
}

impl FileWatcher {
    pub fn new<F: Fn(PathBuf) + Send + 'static>(on_change: F) -> notify::Result<Self> {
        let files: Arc<Mutex<HashMap<String, PathBuf>>> = Arc::default();
        let f2 = Arc::clone(&files);
        let watcher = notify::recommended_watcher(move |res: notify::Result<Event>| {
            let Ok(ev) = res else { return };
            if !matches!(ev.kind, EventKind::Modify(_) | EventKind::Create(_) | EventKind::Remove(_)) {
                return;
            }
            let files = f2.lock().unwrap();
            for p in &ev.paths {
                if let Some(orig) = files.get(&key(p)) {
                    on_change(orig.clone());
                }
            }
        })?;
        Ok(Self { watcher: Mutex::new(watcher), files, dirs: Mutex::default() })
    }

    pub fn watch(&self, file: &Path) -> notify::Result<()> {
        let k = key(file);
        if self.files.lock().unwrap().insert(k, file.to_path_buf()).is_some() {
            return Ok(());
        }
        let Some(dir) = file.parent().map(Path::to_path_buf) else { return Ok(()) };
        let mut dirs = self.dirs.lock().unwrap();
        let n = dirs.entry(dir.clone()).or_insert(0);
        if *n == 0 {
            self.watcher.lock().unwrap().watch(&dir, RecursiveMode::NonRecursive)?;
        }
        *n += 1;
        Ok(())
    }

    pub fn unwatch(&self, file: &Path) {
        if self.files.lock().unwrap().remove(&key(file)).is_none() {
            return;
        }
        let Some(dir) = file.parent().map(Path::to_path_buf) else { return };
        let mut dirs = self.dirs.lock().unwrap();
        if let Some(n) = dirs.get_mut(&dir) {
            *n -= 1;
            if *n == 0 {
                dirs.remove(&dir);
                let _ = self.watcher.lock().unwrap().unwatch(&dir);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc;
    use std::time::Duration;

    #[test]
    fn reports_changes_to_watched_files_only() {
        let dir = tempfile::tempdir().unwrap();
        let a = dir.path().join("a.txt");
        let b = dir.path().join("b.txt");
        std::fs::write(&a, "1").unwrap();
        std::fs::write(&b, "1").unwrap();
        let (tx, rx) = mpsc::channel();
        let w = FileWatcher::new(move |p| { let _ = tx.send(p); }).unwrap();
        w.watch(&a).unwrap();
        std::thread::sleep(Duration::from_millis(200));
        std::fs::write(&b, "2").unwrap();
        std::fs::write(&a, "2").unwrap();
        let got = rx.recv_timeout(Duration::from_secs(5)).unwrap();
        assert_eq!(got, a);
        assert!(rx.try_iter().all(|p| p == a));
    }
}
