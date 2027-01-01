//! Saving a file so that a crash or power cut leaves either its old contents or its new ones, never a mix.
//!
//! The new contents go to a temp file beside the original and are flushed to disk; the temp file then takes the
//! original's place. On Windows that step is ReplaceFileW rather than a rename: a rename swaps in a brand-new file,
//! which drops the original's ACL, attributes (hidden, archive), creation time, hard links and alternate data
//! streams such as the Mark-of-the-Web Zone.Identifier. ReplaceFileW carries them over to the new contents.

use std::fs::File;
use std::io::{self, Write};
use std::path::{Path, PathBuf};

/// Writes `bytes` to `path` atomically (see the module comment).
///
/// When the folder refuses the temp file, or another program holds the file open without delete sharing so it
/// cannot be replaced, the file is overwritten in place instead, as Notepad does. That fallback is limited to
/// access errors: after a full disk, for example, an in-place write would truncate the original and then fail too.
pub fn write_atomic(path: &Path, bytes: &[u8]) -> io::Result<()> {
    let tmp = sibling(path, "tmp");
    let r = write_synced(&tmp, bytes).and_then(|()| replace(path, &tmp));
    match r {
        Ok(()) => Ok(()),
        Err(e) => {
            let _ = std::fs::remove_file(&tmp);
            if is_access_error(&e) {
                write_synced(path, bytes)
            } else {
                Err(e)
            }
        }
    }
}

/// `.name.<pid>.scratchpad-<suffix>` in the same folder: the same volume, so the swap never copies, and the process
/// id keeps two Scratchpad windows saving the same file from sharing a temp file.
fn sibling(path: &Path, suffix: &str) -> PathBuf {
    let name = path.file_name().and_then(|s| s.to_str()).unwrap_or("file");
    path.with_file_name(format!(".{name}.{}.scratchpad-{suffix}", std::process::id()))
}

fn write_synced(path: &Path, bytes: &[u8]) -> io::Result<()> {
    let mut f = File::create(path)?;
    f.write_all(bytes)?;
    f.sync_all()
}

fn is_access_error(e: &io::Error) -> bool {
    // 32 ERROR_SHARING_VIOLATION and 33 ERROR_LOCK_VIOLATION: the file is open in another program. 1175
    // ERROR_UNABLE_TO_REMOVE_REPLACED and 1176 ERROR_UNABLE_TO_MOVE_REPLACEMENT (with a backup name) are how
    // ReplaceFileW reports the same, and both leave the original untouched.
    e.kind() == io::ErrorKind::PermissionDenied || (cfg!(windows) && matches!(e.raw_os_error(), Some(32 | 33 | 1175 | 1176)))
}

/// Puts `tmp` in `path`'s place. On failure `path` still holds the original contents.
#[cfg(windows)]
fn replace(path: &Path, tmp: &Path) -> io::Result<()> {
    use windows::core::HSTRING;
    use windows::Win32::Storage::FileSystem::{ReplaceFileW, REPLACEFILE_IGNORE_ACL_ERRORS, REPLACEFILE_IGNORE_MERGE_ERRORS};
    if !path.exists() {
        return std::fs::rename(tmp, path);
    }
    // With a backup name, every failure leaves the original recoverable; without one, ERROR_UNABLE_TO_MOVE_REPLACEMENT
    // deletes it. The ignore flags keep a save working when an ACL or stream cannot be copied, as Explorer does.
    let backup = sibling(path, "bak");
    let flags = REPLACEFILE_IGNORE_MERGE_ERRORS | REPLACEFILE_IGNORE_ACL_ERRORS;
    let r = unsafe { ReplaceFileW(&HSTRING::from(path), &HSTRING::from(tmp), &HSTRING::from(backup.as_path()), flags, None, None) };
    match r.map_err(io::Error::from) {
        Ok(()) => {
            let _ = std::fs::remove_file(&backup);
            Ok(())
        }
        // ERROR_UNABLE_TO_MOVE_REPLACEMENT_2: the original was moved to the backup name, but the new contents could not
        // be moved in. Finish the swap by hand, or put the original back.
        Err(e) if e.raw_os_error() == Some(1177) => match std::fs::rename(tmp, path) {
            Ok(()) => {
                let _ = std::fs::remove_file(&backup);
                Ok(())
            }
            Err(_) => {
                let _ = std::fs::rename(&backup, path);
                Err(e)
            }
        },
        // Anything else, including ERROR_UNABLE_TO_REMOVE_REPLACED and ERROR_UNABLE_TO_MOVE_REPLACEMENT with a backup
        // name, leaves both files under their own names.
        Err(e) => Err(e),
    }
}

#[cfg(not(windows))]
fn replace(path: &Path, tmp: &Path) -> io::Result<()> {
    std::fs::rename(tmp, path)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn leftovers(dir: &Path) -> Vec<String> {
        std::fs::read_dir(dir).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).filter(|n| n.contains(".scratchpad-")).collect()
    }

    #[test]
    fn replaces_contents_and_leaves_no_temp_files() {
        let dir = tempfile::tempdir().unwrap();
        let f = dir.path().join("notes.txt");
        std::fs::write(&f, "old content that is longer").unwrap();
        write_atomic(&f, b"new").unwrap();
        assert_eq!(std::fs::read(&f).unwrap(), b"new");
        assert!(leftovers(dir.path()).is_empty());
    }

    #[test]
    fn creates_a_file_that_does_not_exist() {
        let dir = tempfile::tempdir().unwrap();
        let f = dir.path().join("new.sql");
        write_atomic(&f, b"SELECT 1;").unwrap();
        assert_eq!(std::fs::read(&f).unwrap(), b"SELECT 1;");
        assert!(leftovers(dir.path()).is_empty());
    }

    #[test]
    fn a_missing_folder_is_an_error_not_a_fallback() {
        let dir = tempfile::tempdir().unwrap();
        let f = dir.path().join("no-such-folder").join("a.txt");
        assert_eq!(write_atomic(&f, b"x").unwrap_err().kind(), io::ErrorKind::NotFound);
    }

    /// What a rename would lose: an alternate data stream (Mark-of-the-Web), the hidden attribute and the creation time.
    #[cfg(windows)]
    #[test]
    fn keeps_streams_attributes_and_creation_time() {
        use std::os::windows::fs::MetadataExt;
        const FILE_ATTRIBUTE_HIDDEN: u32 = 0x2;
        let dir = tempfile::tempdir().unwrap();
        let f = dir.path().join("downloaded.ps1");
        std::fs::write(&f, "Write-Output 1").unwrap();
        let zone = format!("{}:Zone.Identifier", f.display());
        std::fs::write(&zone, "[ZoneTransfer]\r\nZoneId=3\r\n").unwrap();
        let set_hidden = std::process::Command::new("attrib").arg("+h").arg(&f).status().unwrap();
        assert!(set_hidden.success());
        let created = std::fs::metadata(&f).unwrap().creation_time();
        std::thread::sleep(std::time::Duration::from_millis(50));

        write_atomic(&f, b"Write-Output 2").unwrap();

        assert_eq!(std::fs::read(&f).unwrap(), b"Write-Output 2");
        assert_eq!(std::fs::read_to_string(&zone).unwrap(), "[ZoneTransfer]\r\nZoneId=3\r\n");
        let meta = std::fs::metadata(&f).unwrap();
        assert_ne!(meta.file_attributes() & FILE_ATTRIBUTE_HIDDEN, 0, "hidden attribute was dropped");
        assert_eq!(meta.creation_time(), created, "creation time was reset");
        assert!(leftovers(dir.path()).is_empty());
    }

    /// Another program has the file open without delete sharing (like a log viewer): ReplaceFileW cannot replace it,
    /// so the save falls back to writing in place, which that sharing mode allows.
    #[cfg(windows)]
    #[test]
    fn falls_back_to_writing_in_place_when_the_file_is_held_open() {
        use std::os::windows::fs::OpenOptionsExt;
        const FILE_SHARE_READ: u32 = 0x1;
        const FILE_SHARE_WRITE: u32 = 0x2;
        let dir = tempfile::tempdir().unwrap();
        let f = dir.path().join("app.log");
        std::fs::write(&f, "old").unwrap();
        let _held = std::fs::OpenOptions::new().read(true).share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE).open(&f).unwrap();
        write_atomic(&f, b"new").unwrap();
        assert_eq!(std::fs::read(&f).unwrap(), b"new");
        assert!(leftovers(dir.path()).is_empty());
    }
}
