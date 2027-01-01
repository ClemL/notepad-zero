//! PowerShell runner (spec §4.4): builds the exact command line, streams stdout/stderr line by line,
//! and kills the whole process tree on Stop (Windows: job object with KILL_ON_JOB_CLOSE).
//!
//! The process starts suspended and joins the job before it runs its first instruction. Joined after starting, a
//! script could launch a child in the gap, and that child would sit outside the job and survive Stop.

use serde::{Deserialize, Serialize};
use std::io::{BufRead, BufReader, Read};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum Shell {
    #[default]
    Pwsh,
    Powershell,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct RunRequest {
    pub file: Option<String>,
    pub text: Option<String>,
    #[serde(default)]
    pub shell: Option<Shell>,
    #[serde(default)]
    pub args: Vec<String>,
    pub cwd: Option<String>,
    #[serde(default)]
    pub load_profile: bool,
    #[serde(default)]
    pub execution_policy_bypass: bool,
}

/// Finds an executable on PATH (honors PATHEXT on Windows).
pub fn which(name: &str) -> Option<PathBuf> {
    let path = std::env::var_os("PATH")?;
    let exts: Vec<String> = if cfg!(windows) {
        std::env::var("PATHEXT").unwrap_or_else(|_| ".EXE;.CMD;.BAT".into()).split(';').map(|s| s.to_ascii_lowercase()).collect()
    } else {
        vec![String::new()]
    };
    for dir in std::env::split_paths(&path) {
        for ext in &exts {
            let cand = dir.join(format!("{name}{ext}"));
            if cand.is_file() {
                return Some(cand);
            }
        }
    }
    None
}

/// pwsh if requested and installed, else Windows PowerShell (spec: "falls back to powershell.exe if pwsh is missing").
pub fn resolve_shell(shell: Shell) -> Result<PathBuf, String> {
    if shell == Shell::Pwsh {
        if let Some(p) = which("pwsh") {
            return Ok(p);
        }
    }
    which("powershell").ok_or_else(|| "Neither pwsh nor powershell.exe was found on PATH.".to_string())
}

pub fn build_args(req: &RunRequest, script: &Path) -> Vec<String> {
    let mut a = vec!["-NoLogo".to_string()];
    if !req.load_profile {
        a.push("-NoProfile".into());
    }
    a.push("-NonInteractive".into());
    if req.execution_policy_bypass {
        a.push("-ExecutionPolicy".into());
        a.push("Bypass".into());
    }
    a.push("-File".into());
    a.push(script.to_string_lossy().into_owned());
    a.extend(req.args.iter().cloned());
    a
}

/// Display form of the command line, quoted the way Windows would parse it (shown in the Output header).
pub fn display_command_line(program: &Path, args: &[String]) -> String {
    let q = |s: &str| {
        if s.is_empty() || s.contains([' ', '\t', '"']) {
            format!("\"{}\"", s.replace('"', "\\\""))
        } else {
            s.to_string()
        }
    };
    std::iter::once(q(&program.to_string_lossy())).chain(args.iter().map(|a| q(a))).collect::<Vec<_>>().join(" ")
}

/// Writes F8 selections to %TEMP%\Scratchpad\ as UTF-8 with BOM (Windows PowerShell 5.1 needs the BOM for non-ASCII).
pub fn write_temp_script(text: &str) -> std::io::Result<PathBuf> {
    let dir = std::env::temp_dir().join("Scratchpad");
    std::fs::create_dir_all(&dir)?;
    let name = format!("selection_{}_{}.ps1", std::process::id(), chrono::Local::now().format("%Y%m%d_%H%M%S%3f"));
    let p = dir.join(name);
    let mut bytes = vec![0xEF, 0xBB, 0xBF];
    bytes.extend_from_slice(text.replace("\r\n", "\n").replace('\n', "\r\n").as_bytes());
    std::fs::write(&p, bytes)?;
    Ok(p)
}

/// Decodes one output line: UTF-8 when valid, else Windows-1252 (console code page fallback).
pub fn decode_line(b: &[u8]) -> String {
    match std::str::from_utf8(b) {
        Ok(s) => s.to_string(),
        Err(_) => encoding_rs::WINDOWS_1252.decode_without_bom_handling(b).0.into_owned(),
    }
}

/// True when the file has a Mark-of-the-Web Zone.Identifier stream with ZoneId 3 (Internet) or 4 (Untrusted).
pub fn has_mark_of_the_web(path: &str) -> bool {
    #[cfg(windows)]
    {
        if let Ok(s) = std::fs::read_to_string(format!("{path}:Zone.Identifier")) {
            return s.lines().any(|l| matches!(l.trim(), "ZoneId=3" | "ZoneId=4"));
        }
        false
    }
    #[cfg(not(windows))]
    {
        let _ = path;
        false
    }
}

#[cfg(windows)]
mod job {
    use windows::Win32::Foundation::{CloseHandle, HANDLE};
    use windows::Win32::System::Diagnostics::ToolHelp::{CreateToolhelp32Snapshot, Thread32First, Thread32Next, TH32CS_SNAPTHREAD, THREADENTRY32};
    use windows::Win32::System::JobObjects::*;
    use windows::Win32::System::Threading::{OpenProcess, OpenThread, ResumeThread, PROCESS_SET_QUOTA, PROCESS_TERMINATE, THREAD_SUSPEND_RESUME};

    pub struct Job(pub HANDLE);
    unsafe impl Send for Job {}
    unsafe impl Sync for Job {}

    impl Job {
        pub fn for_pid(pid: u32) -> windows::core::Result<Job> {
            unsafe {
                let job = CreateJobObjectW(None, None)?;
                let mut info = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
                info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
                SetInformationJobObject(job, JobObjectExtendedLimitInformation, &info as *const _ as *const _, std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32)?;
                let proc = OpenProcess(PROCESS_SET_QUOTA | PROCESS_TERMINATE, false, pid)?;
                let r = AssignProcessToJobObject(job, proc);
                let _ = CloseHandle(proc);
                r?;
                Ok(Job(job))
            }
        }
        pub fn terminate(&self) {
            unsafe {
                let _ = TerminateJobObject(self.0, 1);
            }
        }
    }
    /// Resumes a process started with CREATE_SUSPENDED. std::process::Command keeps no handle to the main thread,
    /// so the process's threads (a suspended process has exactly one) are found in a Toolhelp snapshot.
    pub fn resume_process(pid: u32) -> windows::core::Result<()> {
        unsafe {
            let snap = CreateToolhelp32Snapshot(TH32CS_SNAPTHREAD, 0)?;
            let mut entry = THREADENTRY32 { dwSize: std::mem::size_of::<THREADENTRY32>() as u32, ..Default::default() };
            let mut resumed = 0;
            let mut result = Ok(());
            let mut more = Thread32First(snap, &mut entry).is_ok();
            while more {
                if entry.th32OwnerProcessID == pid {
                    match OpenThread(THREAD_SUSPEND_RESUME, false, entry.th32ThreadID) {
                        Ok(t) => {
                            if ResumeThread(t) == u32::MAX {
                                result = Err(windows::core::Error::from_thread());
                            } else {
                                resumed += 1;
                            }
                            let _ = CloseHandle(t);
                        }
                        Err(e) => result = Err(e),
                    }
                }
                more = Thread32Next(snap, &mut entry).is_ok();
            }
            let _ = CloseHandle(snap);
            if resumed == 0 && result.is_ok() {
                result = Err(windows::core::Error::from_thread());
            }
            result
        }
    }

    impl Drop for Job {
        fn drop(&mut self) {
            unsafe {
                let _ = CloseHandle(self.0);
            }
        }
    }
}

pub struct RunningProcess {
    child: Arc<Mutex<Child>>,
    #[cfg(windows)]
    job: Option<Arc<job::Job>>,
    pub command_line: String,
    temp_file: Option<PathBuf>,
}

impl RunningProcess {
    /// Kills the process tree.
    pub fn kill(&self) {
        #[cfg(windows)]
        if let Some(j) = &self.job {
            j.terminate();
            return;
        }
        // Elsewhere the child leads its own process group (see spawn); signal the whole group, so a command the shell
        // started does not outlive Stop and keep the output pipes open.
        #[cfg(unix)]
        {
            let pid = self.child.lock().unwrap().id();
            let _ = Command::new("kill").args(["-KILL", "--", &format!("-{pid}")]).stdout(Stdio::null()).stderr(Stdio::null()).status();
        }
        let _ = self.child.lock().unwrap().kill();
    }
}

pub struct Callbacks {
    pub on_stdout: Box<dyn Fn(String) + Send + Sync>,
    pub on_stderr: Box<dyn Fn(String) + Send + Sync>,
    pub on_exit: Box<dyn FnOnce(i32) + Send>,
}

fn pump<R: Read + Send + 'static>(r: R, cb: Arc<dyn Fn(String) + Send + Sync>) -> std::thread::JoinHandle<()> {
    std::thread::spawn(move || {
        let mut reader = BufReader::new(r);
        let mut buf = Vec::new();
        loop {
            buf.clear();
            match reader.read_until(b'\n', &mut buf) {
                Ok(0) | Err(_) => break,
                Ok(_) => cb(decode_line(&buf)),
            }
        }
    })
}

/// Spawns `program args` and streams output. Used for PowerShell runs; generic so it is testable with any program.
pub fn spawn(program: &Path, args: &[String], cwd: Option<&str>, temp_file: Option<PathBuf>, cb: Callbacks) -> Result<Arc<RunningProcess>, String> {
    let mut cmd = Command::new(program);
    cmd.args(args).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    if let Some(d) = cwd {
        cmd.current_dir(d);
    }
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        const CREATE_SUSPENDED: u32 = 0x0000_0004;
        cmd.creation_flags(CREATE_NO_WINDOW | CREATE_SUSPENDED);
    }
    let mut child = cmd.spawn().map_err(|e| format!("Could not start {}: {e}", program.display()))?;
    // Without a job (creation refused, e.g. by a policy), Stop still kills the shell itself.
    #[cfg(windows)]
    let job = job::Job::for_pid(child.id()).ok().map(Arc::new);
    #[cfg(windows)]
    if let Err(e) = job::resume_process(child.id()) {
        let _ = child.kill();
        let _ = child.wait();
        return Err(format!("Could not start {}: {e}", program.display()));
    }
    let stdout = child.stdout.take().unwrap();
    let stderr = child.stderr.take().unwrap();
    let command_line = display_command_line(program, args);
    let child = Arc::new(Mutex::new(child));
    let rp = Arc::new(RunningProcess {
        child: Arc::clone(&child),
        #[cfg(windows)]
        job,
        command_line,
        temp_file,
    });
    let out_cb: Arc<dyn Fn(String) + Send + Sync> = Arc::from(cb.on_stdout);
    let err_cb: Arc<dyn Fn(String) + Send + Sync> = Arc::from(cb.on_stderr);
    let t1 = pump(stdout, out_cb);
    let t2 = pump(stderr, err_cb);
    let rp2 = Arc::clone(&rp);
    let on_exit = cb.on_exit;
    std::thread::spawn(move || {
        let _ = t1.join();
        let _ = t2.join();
        let code = loop {
            if let Ok(Some(status)) = child.lock().unwrap().try_wait() {
                break status.code().unwrap_or(-1);
            }
            std::thread::sleep(std::time::Duration::from_millis(20));
        };
        if let Some(t) = &rp2.temp_file {
            let _ = std::fs::remove_file(t);
        }
        on_exit(code);
    });
    Ok(rp)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[cfg(any(unix, windows))]
    use std::sync::mpsc;

    #[test]
    fn builds_the_spec_command_line() {
        let req = RunRequest { args: vec!["-Name".into(), "Jane Doe".into()], ..Default::default() };
        let a = build_args(&req, Path::new("C:\\scripts\\My Script.ps1"));
        assert_eq!(a, ["-NoLogo", "-NoProfile", "-NonInteractive", "-File", "C:\\scripts\\My Script.ps1", "-Name", "Jane Doe"]);
        let line = display_command_line(Path::new("pwsh"), &a);
        assert_eq!(line, "pwsh -NoLogo -NoProfile -NonInteractive -File \"C:\\scripts\\My Script.ps1\" -Name \"Jane Doe\"");
        let req = RunRequest { load_profile: true, execution_policy_bypass: true, ..Default::default() };
        assert_eq!(build_args(&req, Path::new("a.ps1")), ["-NoLogo", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", "a.ps1"]);
    }

    #[test]
    fn temp_script_has_bom_and_crlf() {
        let p = write_temp_script("Write-Output 'é'\nexit 3").unwrap();
        let b = std::fs::read(&p).unwrap();
        assert_eq!(&b[..3], &[0xEF, 0xBB, 0xBF]);
        assert!(String::from_utf8_lossy(&b).contains("\r\nexit 3"));
        std::fs::remove_file(p).unwrap();
    }

    #[test]
    fn decodes_non_utf8_output() {
        assert_eq!(decode_line(&[0x93, b'h', b'i', 0x94]), "\u{201c}hi\u{201d}");
    }

    #[cfg(unix)]
    #[test]
    fn streams_output_and_exit_code() {
        let (tx, rx) = mpsc::channel::<(String, String)>();
        let (tx2, rx2) = (tx.clone(), tx.clone());
        let (etx, erx) = mpsc::channel();
        let _p = spawn(
            Path::new("/bin/sh"),
            &["-c".into(), "echo out1; echo err1 >&2; echo out2; exit 7".into()],
            None,
            None,
            Callbacks {
                on_stdout: Box::new(move |s| tx.send(("out".into(), s)).unwrap()),
                on_stderr: Box::new(move |s| tx2.send(("err".into(), s)).unwrap()),
                on_exit: Box::new(move |c| etx.send(c).unwrap()),
            },
        )
        .unwrap();
        drop(rx2);
        assert_eq!(erx.recv_timeout(std::time::Duration::from_secs(10)).unwrap(), 7);
        let lines: Vec<(String, String)> = rx.try_iter().collect();
        assert!(lines.contains(&("out".into(), "out1\n".into())));
        assert!(lines.contains(&("err".into(), "err1\n".into())));
    }

    #[cfg(windows)]
    #[test]
    fn streams_output_and_exit_code_on_windows() {
        let (tx, rx) = mpsc::channel::<(String, String)>();
        let tx2 = tx.clone();
        let (etx, erx) = mpsc::channel();
        let _p = spawn(
            Path::new("cmd.exe"),
            &["/d".into(), "/c".into(), "echo out1& echo err1 1>&2& exit /b 7".into()],
            None,
            None,
            Callbacks {
                on_stdout: Box::new(move |s| tx.send(("out".into(), s)).unwrap()),
                on_stderr: Box::new(move |s| tx2.send(("err".into(), s)).unwrap()),
                on_exit: Box::new(move |c| etx.send(c).unwrap()),
            },
        )
        .unwrap();
        // The process starts suspended: an exit code proves it was resumed.
        assert_eq!(erx.recv_timeout(std::time::Duration::from_secs(20)).unwrap(), 7);
        let lines: Vec<(String, String)> = rx.try_iter().map(|(k, l)| (k, l.trim_end().to_string())).collect();
        assert!(lines.contains(&("out".into(), "out1".into())), "{lines:?}");
        assert!(lines.contains(&("err".into(), "err1".into())), "{lines:?}");
    }

    /// Stop ends the children a script started, not just the shell. (The start-up gap that suspended start closes is
    /// microseconds wide, too narrow to hit on demand; this checks the job itself.)
    #[cfg(windows)]
    #[test]
    fn kill_stops_the_whole_process_tree() {
        use windows::Win32::Foundation::{CloseHandle, WAIT_OBJECT_0};
        use windows::Win32::System::Threading::{OpenProcess, WaitForSingleObject, PROCESS_SYNCHRONIZE};
        let (tx, rx) = mpsc::channel::<String>();
        let (etx, erx) = mpsc::channel();
        let script = "$c = Start-Process -FilePath ping.exe -ArgumentList '-n','120','127.0.0.1' -WindowStyle Hidden -PassThru; Write-Output \"child=$($c.Id)\"; Start-Sleep -Seconds 120";
        let shell = resolve_shell(Shell::Pwsh).unwrap();
        let p = spawn(
            &shell,
            &["-NoLogo".into(), "-NoProfile".into(), "-NonInteractive".into(), "-Command".into(), script.into()],
            None,
            None,
            Callbacks { on_stdout: Box::new(move |s| { let _ = tx.send(s); }), on_stderr: Box::new(|_| {}), on_exit: Box::new(move |c| { let _ = etx.send(c); }) },
        )
        .unwrap();
        let line = rx.recv_timeout(std::time::Duration::from_secs(60)).expect("the script never reported its child");
        let child_pid: u32 = line.trim().strip_prefix("child=").expect(&line).parse().unwrap();
        let child = unsafe { OpenProcess(PROCESS_SYNCHRONIZE, false, child_pid) }.expect("child is running");

        p.kill();

        assert!(erx.recv_timeout(std::time::Duration::from_secs(20)).is_ok(), "the run never ended");
        let waited = unsafe { WaitForSingleObject(child, 10_000) };
        unsafe {
            let _ = CloseHandle(child);
        }
        assert_eq!(waited, WAIT_OBJECT_0, "the script's child survived Stop");
    }

    #[cfg(unix)]
    #[test]
    fn kill_stops_the_process() {
        let (etx, erx) = mpsc::channel();
        let p = spawn(Path::new("/bin/sh"), &["-c".into(), "sleep 30".into()], None, None, Callbacks { on_stdout: Box::new(|_| {}), on_stderr: Box::new(|_| {}), on_exit: Box::new(move |c| etx.send(c).unwrap()) }).unwrap();
        p.kill();
        assert!(erx.recv_timeout(std::time::Duration::from_secs(5)).is_ok());
    }
}
