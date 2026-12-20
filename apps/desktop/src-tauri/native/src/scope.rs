//! Path allow-list (spec §6.1): the webview may only read/write files the user picked (dialog, drag-drop,
//! "Open with", session restore of files previously picked) and files under folders the user opened.

use std::collections::HashSet;
use std::path::{Component, Path, PathBuf};
use std::sync::RwLock;

#[derive(Default)]
pub struct Scope {
    files: RwLock<HashSet<String>>,
    dirs: RwLock<Vec<String>>,
}

/// Absolute, `..`-free, separator- and (on Windows) case-normalized key.
pub fn normalize(p: &Path) -> Option<String> {
    let abs = std::path::absolute(p).ok()?;
    let mut parts: Vec<String> = Vec::new();
    for c in abs.components() {
        match c {
            Component::Prefix(px) => parts.push(px.as_os_str().to_string_lossy().into_owned()),
            Component::RootDir => {}
            Component::CurDir => {}
            Component::ParentDir => {
                parts.pop();
            }
            Component::Normal(s) => parts.push(s.to_string_lossy().into_owned()),
        }
    }
    let joined = parts.join("/");
    Some(if cfg!(windows) { joined.to_lowercase() } else { joined })
}

impl Scope {
    pub fn allow_file(&self, p: &Path) {
        if let Some(k) = normalize(p) {
            self.files.write().unwrap().insert(k);
        }
    }

    pub fn allow_dir(&self, p: &Path) {
        if let Some(k) = normalize(p) {
            let mut d = self.dirs.write().unwrap();
            if !d.contains(&k) {
                d.push(k);
            }
        }
    }

    pub fn is_allowed(&self, p: &Path) -> bool {
        let Some(k) = normalize(p) else { return false };
        if self.files.read().unwrap().contains(&k) {
            return true;
        }
        self.dirs.read().unwrap().iter().any(|d| k == *d || k.starts_with(&format!("{d}/")))
    }

    pub fn check(&self, p: &Path) -> Result<PathBuf, String> {
        if self.is_allowed(p) {
            Ok(p.to_path_buf())
        } else {
            Err(format!("EACCES: {} is outside the files and folders you opened.", p.display()))
        }
    }

    /// A working directory is allowed when it is inside an opened folder or is the folder of an opened file.
    pub fn allows_cwd(&self, dir: &Path) -> bool {
        if self.is_allowed(dir) {
            return true;
        }
        let Some(k) = normalize(dir) else { return false };
        self.files.read().unwrap().iter().any(|f| f.rsplit_once('/').map(|(parent, _)| parent == k).unwrap_or(false))
    }

    pub fn allowed_files(&self) -> Vec<String> {
        self.files.read().unwrap().iter().cloned().collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn files_and_dirs() {
        let s = Scope::default();
        let base = std::env::temp_dir();
        s.allow_file(&base.join("a.txt"));
        s.allow_dir(&base.join("proj"));
        assert!(s.is_allowed(&base.join("a.txt")));
        assert!(s.is_allowed(&base.join("proj").join("src").join("x.sql")));
        assert!(!s.is_allowed(&base.join("projx").join("y")));
        assert!(!s.is_allowed(&base.join("proj").join("..").join("secret.txt")));
        assert!(!s.is_allowed(&base.join("b.txt")));
        assert!(s.allows_cwd(&base));
        assert!(!s.allows_cwd(&base.join("other")));
    }
}
