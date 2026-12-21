//! Line-delimited JSON-RPC 2.0 client over a child process's stdio (spec §2: .NET sidecar and the
//! PowerShell lint worker). One request/response per line; responses are correlated by id, so calls can
//! overlap. The child is started on first use and restarted after it exits. stderr is drained (never logged:
//! it can contain file contents or query text, spec §6.5).

use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::path::PathBuf;
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{channel, Sender};
use std::sync::{Arc, Mutex};
use std::time::Duration;

#[derive(Debug, Clone)]
pub struct ChildSpec {
    pub program: PathBuf,
    pub args: Vec<String>,
    pub cwd: Option<PathBuf>,
}

#[derive(Debug, thiserror::Error, PartialEq)]
pub enum RpcError {
    #[error("Could not start {0}: {1}")]
    Spawn(String, String),
    #[error("The helper process exited unexpectedly.")]
    Exited,
    #[error("The request timed out after {0} s.")]
    Timeout(u64),
    #[error("{message}")]
    Remote { code: i64, message: String },
    #[error("{0}")]
    Io(String),
}

type Pending = Arc<Mutex<HashMap<u64, Sender<Result<Value, RpcError>>>>>;

struct Running {
    child: Child,
    stdin: ChildStdin,
    pending: Pending,
}

pub struct RpcClient {
    spec: ChildSpec,
    state: Mutex<Option<Running>>,
    next_id: AtomicU64,
}

impl RpcClient {
    pub fn new(spec: ChildSpec) -> Self {
        Self { spec, state: Mutex::new(None), next_id: AtomicU64::new(1) }
    }

    fn start(&self) -> Result<Running, RpcError> {
        let mut cmd = Command::new(&self.spec.program);
        cmd.args(&self.spec.args).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
        if let Some(d) = &self.spec.cwd {
            cmd.current_dir(d);
        }
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
        }
        let mut child = cmd.spawn().map_err(|e| RpcError::Spawn(self.spec.program.display().to_string(), e.to_string()))?;
        let stdin = child.stdin.take().unwrap();
        let stdout = child.stdout.take().unwrap();
        let stderr = child.stderr.take().unwrap();
        let pending: Pending = Arc::default();
        let p2 = Arc::clone(&pending);
        std::thread::spawn(move || {
            let reader = BufReader::new(stdout);
            for line in reader.lines() {
                let Ok(line) = line else { break };
                let line = line.trim_start_matches('\u{feff}').trim();
                if line.is_empty() {
                    continue;
                }
                let Ok(msg) = serde_json::from_str::<Value>(line) else { continue };
                let Some(id) = msg.get("id").and_then(Value::as_u64) else { continue };
                let Some(tx) = p2.lock().unwrap().remove(&id) else { continue };
                let result = if let Some(err) = msg.get("error") {
                    Err(RpcError::Remote {
                        code: err.get("code").and_then(Value::as_i64).unwrap_or(-32000),
                        message: err.get("message").and_then(Value::as_str).unwrap_or("Unknown error").to_string(),
                    })
                } else {
                    Ok(msg.get("result").cloned().unwrap_or(Value::Null))
                };
                let _ = tx.send(result);
            }
            // Child exited: fail everything still waiting.
            for (_, tx) in p2.lock().unwrap().drain() {
                let _ = tx.send(Err(RpcError::Exited));
            }
        });
        std::thread::spawn(move || {
            let mut r = BufReader::new(stderr);
            let mut sink = Vec::new();
            while r.read_until(b'\n', &mut sink).map(|n| n > 0).unwrap_or(false) {
                sink.clear();
            }
        });
        Ok(Running { child, stdin, pending })
    }

    /// Sends one request and waits for its response.
    pub fn call(&self, method: &str, params: Value, timeout: Duration) -> Result<Value, RpcError> {
        let id = self.next_id.fetch_add(1, Ordering::SeqCst);
        let (tx, rx) = channel();
        {
            let mut st = self.state.lock().unwrap();
            let alive = match st.as_mut() {
                Some(r) => matches!(r.child.try_wait(), Ok(None)),
                None => false,
            };
            if !alive {
                *st = Some(self.start()?);
            }
            let r = st.as_mut().unwrap();
            r.pending.lock().unwrap().insert(id, tx);
            let line = json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params }).to_string();
            if let Err(e) = writeln!(r.stdin, "{line}").and_then(|_| r.stdin.flush()) {
                r.pending.lock().unwrap().remove(&id);
                *st = None;
                return Err(RpcError::Io(e.to_string()));
            }
        }
        match rx.recv_timeout(timeout) {
            Ok(r) => r,
            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {
                if let Some(r) = self.state.lock().unwrap().as_ref() {
                    r.pending.lock().unwrap().remove(&id);
                }
                Err(RpcError::Timeout(timeout.as_secs()))
            }
            Err(_) => Err(RpcError::Exited),
        }
    }

    pub fn is_running(&self) -> bool {
        self.state.lock().unwrap().as_mut().map(|r| matches!(r.child.try_wait(), Ok(None))).unwrap_or(false)
    }

    pub fn shutdown(&self) {
        if let Some(mut r) = self.state.lock().unwrap().take() {
            let _ = r.child.kill();
            let _ = r.child.wait();
        }
    }
}

impl Drop for RpcClient {
    fn drop(&mut self) {
        self.shutdown();
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    /// A tiny echo server in POSIX sh + sed: answers `{"id":N,...,"params":P}` with `{"id":N,"result":P}`.
    fn echo_spec() -> ChildSpec {
        let script = r#"while IFS= read -r line; do
  id=$(printf '%s' "$line" | sed -n 's/.*"id":\([0-9]*\).*/\1/p')
  method=$(printf '%s' "$line" | sed -n 's/.*"method":"\([^"]*\)".*/\1/p')
  case "$method" in
    fail) printf '{"jsonrpc":"2.0","id":%s,"error":{"code":-1,"message":"boom"}}\n' "$id" ;;
    die) exit 3 ;;
    slow) sleep 2; printf '{"jsonrpc":"2.0","id":%s,"result":"late"}\n' "$id" ;;
    *) printf 'noise on stderr\n' >&2; printf '{"jsonrpc":"2.0","id":%s,"result":"%s"}\n' "$id" "$method" ;;
  esac
done"#;
        ChildSpec { program: "/bin/sh".into(), args: vec!["-c".into(), script.into()], cwd: None }
    }

    #[test]
    fn request_response_error_and_restart() {
        let c = RpcClient::new(echo_spec());
        let t = Duration::from_secs(5);
        assert_eq!(c.call("ping", json!({}), t).unwrap(), json!("ping"));
        assert_eq!(c.call("fail", json!({}), t), Err(RpcError::Remote { code: -1, message: "boom".into() }));
        assert_eq!(c.call("die", json!({}), t), Err(RpcError::Exited));
        std::thread::sleep(Duration::from_millis(100));
        assert_eq!(c.call("again", json!({}), t).unwrap(), json!("again"));
        assert_eq!(c.call("slow", json!({}), Duration::from_millis(300)), Err(RpcError::Timeout(0)));
        c.shutdown();
        assert!(!c.is_running());
    }

    #[test]
    fn missing_program_reports_spawn_error() {
        let c = RpcClient::new(ChildSpec { program: "/nonexistent/sidecar".into(), args: vec![], cwd: None });
        assert!(matches!(c.call("x", json!({}), Duration::from_secs(1)), Err(RpcError::Spawn(_, _))));
    }
}
