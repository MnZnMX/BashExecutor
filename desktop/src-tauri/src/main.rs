#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod groups;
mod history;
mod wsl;
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    io::{BufRead, BufReader, Write},
    os::windows::process::CommandExt,
    process::Stdio,
    sync::{mpsc, Mutex},
    thread,
};
use tauri::{ipc::Channel, Manager, State};

#[tauri::command]
async fn browse_wsl(path: String, profile: Option<Value>) -> Result<Value, String> {
    list_wsl(&path, profile.as_ref())
}
fn list_wsl(path: &str, profile: Option<&Value>) -> Result<Value, String> {
    if !(path == "~" || path.starts_with("~/") || path.starts_with('/'))
        || path.chars().any(char::is_control)
    {
        return Err("请输入 WSL 绝对路径".into());
    }
    // Only the fixed script is executable. The selected path is a data argument.
    let script = r#"import os,sys,json,itertools
p=os.path.abspath(os.path.expanduser(sys.argv[1]))
if os.path.isfile(p): p=os.path.dirname(p)
with os.scandir(p) as items:
 rows=[dict(name=e.name,dir=e.is_dir()) for e in itertools.islice(items,2001) if e.name.isprintable()]
rows.sort(key=lambda x:(not x['dir'],x['name'].casefold()))
print(json.dumps(dict(path=p,parent=os.path.dirname(p),entries=rows[:2000],truncated=len(rows)>2000)))"#;
    let output = wsl::command(profile)?
        .args(["--exec", "python3", "-I", "-B", "-c", script, path])
        .creation_flags(0x08000000)
        .output()
        .map_err(|e| e.to_string())?;
    if !output.status.success() {
        return Err("无法读取目录，请检查路径和 WSL 权限".into());
    }
    serde_json::from_slice(&output.stdout).map_err(|e| e.to_string())
}
fn spawn_bridge(profile: Option<&Value>) -> Result<std::process::Child, String> {
    // Stream bundled Python over stdin to avoid Windows command line size limits.
    const SOURCE: &str = concat!(
        include_str!("../../../group_model.py"),
        "\n",
        include_str!("../backend/session.py"),
        "\n",
        include_str!("../backend/bridge.py")
    );
    let mut child = wsl::command(profile)?
        .args([
            "--exec",
            "python3",
            "-I",
            "-B",
            "-u",
            "-c",
            "import sys\nf=sys.stdin.buffer.raw\nn=int(f.readline())\nb=bytearray()\nwhile len(b)<n:\n chunk=f.read(n-len(b))\n if not chunk: sys.exit(1)\n b.extend(chunk)\nexec(b)",
        ])
        .creation_flags(0x08000000)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("无法启动 WSL: {e}"))?;
    let input = child.stdin.as_mut().unwrap();
    writeln!(input, "{}", SOURCE.len())
        .and_then(|_| input.write_all(SOURCE.as_bytes()))
        .map_err(|e| e.to_string())?;
    Ok(child)
}

#[derive(Default)]
struct Sessions(Mutex<HashMap<u32, mpsc::Sender<Value>>>);

#[tauri::command]
async fn open_terminal(
    app: tauri::AppHandle,
    id: u32,
    cols: u16,
    rows: u16,
    cwd: Option<String>,
    profile: Option<Value>,
    events: Channel<Value>,
) -> Result<(), String> {
    let sessions = app.state::<Sessions>();
    let (tx, rx) = mpsc::channel::<Value>();
    tx.send(json!({"cols":cols,"rows":rows,"cwd":cwd,"clean":profile.as_ref().and_then(|p|p["clean"].as_bool()).unwrap_or(false)})).unwrap();
    // Reserve capacity atomically, but never hold the input/ACK lock across a WSL cold start.
    {
        let mut map = sessions.0.lock().unwrap();
        if map.contains_key(&id) || map.len() >= 12 {
            return Err("终端已存在或达到 12 个会话上限".into());
        }
        map.insert(id, tx);
    }
    let started = tauri::async_runtime::spawn_blocking(move || spawn_bridge(profile.as_ref()))
        .await
        .map_err(|e| e.to_string())
        .and_then(|result| result);
    let mut child = match started {
        Ok(child) => child,
        Err(err) => {
            sessions.0.lock().unwrap().remove(&id);
            return Err(err);
        }
    };
    let mut input = child.stdin.take().unwrap();
    let output = child.stdout.take().unwrap();
    let errors = child.stderr.take().unwrap();
    thread::spawn(move || {
        for message in rx {
            if writeln!(input, "{message}").is_err() {
                break;
            }
        }
    });
    let stderr = thread::spawn(move || {
        use std::io::Read;
        let mut data = Vec::new();
        let mut stream = BufReader::new(errors);
        let _ = stream.by_ref().take(32768).read_to_end(&mut data);
        // Bound diagnostics, but keep draining stderr so the child can always exit.
        let _ = std::io::copy(&mut stream, &mut std::io::sink());
        String::from_utf8_lossy(&data).replace('\0', "")
    });
    thread::spawn(move || {
        for line in BufReader::new(output).lines().map_while(Result::ok) {
            if let Ok(mut event) = serde_json::from_str::<Value>(&line) {
                if event["kind"] == "history" {
                    event = match history::store(id, event["value"].take()) {
                        Ok(key) => json!({"kind":"saved","value":key}),
                        Err(e) => json!({"kind":"archive_error","value":e}),
                    };
                }
                if events.send(event).is_err() {
                    break;
                }
            }
        }
        app.state::<Sessions>().0.lock().unwrap().remove(&id);
        let ok = child.wait().is_ok_and(|s| s.success());
        let details = stderr.join().unwrap_or_default();
        let message = if ok {
            "会话已结束".to_string()
        } else {
            format!("WSL 会话异常结束，请检查发行版、Linux 用户、起始目录、Bash 和 Python 3.10+。\r\n{details}")
        };
        let _ = events.send(json!({"kind":"exit","value":message}));
    });
    Ok(())
}

#[tauri::command]
fn terminal_event(id: u32, event: Value, sessions: State<Sessions>) -> Result<(), String> {
    let mut map = sessions.0.lock().unwrap();
    if event["kind"] == "close" {
        map.remove(&id);
        return Ok(());
    }
    let tx = map.get(&id).ok_or("会话已关闭")?;
    tx.send(event).map_err(|_| "终端连接中断".into())
}

fn main() {
    tauri::Builder::default()
        .manage(Sessions::default())
        .invoke_handler(tauri::generate_handler![
            open_terminal,
            terminal_event,
            browse_wsl,
            wsl::wsl_list,
            wsl::wsl_probe,
            wsl::syntax_check,
            groups::backup_cleanup,
            groups::list_backups,
            groups::read_backup,
            groups::read_groups,
            history::history_list,
            history::history_detail,
            history::history_remove,
            history::history_archive,
            history::history_policy,
            groups::save_groups
        ])
        .on_window_event(|window, event| {
            if matches!(event, tauri::WindowEvent::Destroyed) {
                window.state::<Sessions>().0.lock().unwrap().clear();
            }
        })
        .run(tauri::generate_context!())
        .expect("BashExecutor 启动失败");
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    #[test]
    #[ignore = "requires WSL and Python 3"]
    fn browse_wsl_home() {
        assert!(list_wsl("C:/tmp", None).is_err());
        let home = list_wsl("~", None).unwrap();
        assert!(home["path"].as_str().unwrap().starts_with('/'));
        assert!(home["entries"].is_array());
    }
    #[test]
    #[ignore = "requires WSL and Python 3"]
    fn parallel_reopen() {
        // Exercise the actual Windows stdio bootstrap and shutdown across repeated waves.
        for _ in 0..4 {
            thread::scope(|scope| {
                for _ in 0..3 {
                    scope.spawn(windows_wsl_pty_roundtrip);
                }
            });
        }
    }
    #[test]
    #[ignore = "requires WSL and Python 3"]
    fn windows_wsl_pty_roundtrip() {
        let mut proc = spawn_bridge(None).unwrap();
        let mut input = proc.stdin.take().unwrap();
        let output = proc.stdout.take().unwrap();
        let (tx, rx) = mpsc::channel();
        thread::spawn(move || {
            for line in BufReader::new(output).lines().map_while(Result::ok) {
                if tx
                    .send(serde_json::from_str::<Value>(&line).unwrap())
                    .is_err()
                {
                    break;
                }
            }
        });
        writeln!(
            input,
            "{}",
            json!({"cols":80,"rows":24,"cwd":"~/bash_test"})
        )
        .unwrap();
        let mut text = String::new();
        let mut started = false;
        loop {
            let message = rx
                .recv_timeout(Duration::from_secs(12))
                .expect("WSL timeout");
            match message["kind"].as_str().unwrap() {
                "prompt" if !started => {
                    started = true;
                    writeln!(
                        input,
                        "{}",
                        json!({"kind":"input","data":"export BE_MANUAL=中文; BEFORE=$BASHPID; TOTAL=$((17+25))\r"})
                    )
                    .unwrap();
                }
                "prompt" => {
                    if !text.contains("sent-batch") {
                        text.push_str("sent-batch");
                        let batch = json!({"kind":"submit","params":{}, "groups":[{
                            "name":"检查","cwd":"~","timeout":3,
                            "commands":["test \"$BASHPID\" = \"$BEFORE\"", "echo $BE_MANUAL-$TOTAL"]
                        }]});
                        writeln!(input, "{}", batch).unwrap();
                    }
                }
                "confirm" => panic!("Unexpected confirmation request"),
                "result" => {
                    assert_eq!(message["value"]["error"], false);
                    assert!(text.contains("中文-42"));
                    break;
                }
                "output" => {
                    text.push_str(message["value"].as_str().unwrap());
                    writeln!(input, "{}", json!({"kind":"ack"})).unwrap();
                }
                _ => {}
            }
        }
        drop(input);
        assert!(proc.wait().unwrap().success());
    }
}
