use serde_json::{json, Value};
use std::{
    io::Write,
    os::windows::process::CommandExt,
    process::{Command, Stdio},
};

pub fn command(profile: Option<&Value>) -> Result<Command, String> {
    let mut cmd = Command::new("wsl.exe");
    cmd.creation_flags(0x08000000);
    if let Some(p) = profile {
        for (key, flag) in [("distro", "--distribution"), ("user", "--user")] {
            let v = p[key].as_str().unwrap_or("").trim();
            if v.starts_with('-') || v.len() > 256 || v.chars().any(char::is_control) {
                return Err("发行版或用户名无效".into());
            }
            if !v.is_empty() {
                cmd.args([flag, v]);
            }
        }
    }
    Ok(cmd)
}
fn names(running: bool) -> Result<Vec<String>, String> {
    let mut cmd = command(None)?;
    cmd.arg("--list");
    if running {
        cmd.arg("--running");
    }
    let out = cmd.arg("--quiet").output().map_err(|e| e.to_string())?;
    if !out.status.success() {
        return Err("无法列出 WSL 发行版".into());
    }
    let bytes = out.stdout;
    let s = if bytes.contains(&0) {
        String::from_utf16_lossy(
            &bytes
                .chunks_exact(2)
                .map(|b| u16::from_le_bytes([b[0], b[1]]))
                .collect::<Vec<_>>(),
        )
    } else {
        String::from_utf8_lossy(&bytes).into_owned()
    };
    Ok(s.trim_start_matches('\u{feff}')
        .lines()
        .map(str::trim)
        .filter(|v| !v.is_empty())
        .map(String::from)
        .collect())
}
#[tauri::command]
pub async fn wsl_list() -> Result<Vec<Value>, String> {
    let all = names(false)?;
    let running = names(true)?;
    Ok(all
        .iter()
        .map(|name| json!({"name":name,"running":running.contains(name)}))
        .collect())
}
fn python(profile: &Value, script: &str, data: Value) -> Result<Value, String> {
    let mut child = command(Some(profile))?
        .args(["--exec", "python3", "-I", "-B", "-c", script])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| e.to_string())?;
    let sent = child
        .stdin
        .take()
        .unwrap()
        .write_all(data.to_string().as_bytes());
    let out = child.wait_with_output().map_err(|e| e.to_string())?;
    if sent.is_err() || !out.status.success() {
        return Err("检查失败，请核对发行版、用户、Python 3 和 /bin/bash".into());
    }
    serde_json::from_slice(&out.stdout).map_err(|e| e.to_string())
}
const PROBE: &str = r#"import os,pwd,sys,json
p=os.path.expanduser(json.load(sys.stdin))
print(json.dumps(dict(distro=os.getenv("WSL_DISTRO_NAME"),user=pwd.getpwuid(os.getuid()).pw_name,path=p,accessible=os.path.isdir(p) and os.access(p,os.X_OK),bash=os.access('/bin/bash',os.X_OK),python=sys.version.split()[0])))"#;
#[tauri::command]
pub async fn wsl_probe(profile: Value) -> Result<Value, String> {
    python(&profile, PROBE, profile["cwd"].clone())
}
const CHECK: &str = r#"import json,subprocess,sys
def check(line):
 try:
  p=subprocess.run(['/bin/bash','--noprofile','--norc','-n'],input=(line+'\n').encode(),env={'PATH':'/usr/bin:/bin','LC_ALL':'C'},stdout=subprocess.DEVNULL,stderr=subprocess.PIPE,timeout=3)
  return p.stderr.decode(errors='replace')[:512].strip() or ('Bash 解析失败' if p.returncode else '')
 except subprocess.TimeoutExpired: return '解析超时'
print(json.dumps([check(s) for s in json.load(sys.stdin)]))"#;
#[tauri::command]
pub async fn syntax_check(profile: Value, commands: Vec<String>) -> Result<Value, String> {
    if commands.len() > 1000 || commands.iter().map(String::len).sum::<usize>() > 4_000_000 {
        return Err("检查上限为 1000 条、4 MB".into());
    }
    python(&profile, CHECK, json!(commands))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rejects_options() {
        assert!(command(Some(&json!({"user":"--help"}))).is_err())
    }
    #[test]
    #[ignore = "requires WSL"]
    fn profile_check() {
        let all = names(false).unwrap();
        let _ = names(true).unwrap();
        let info = python(&json!({}), PROBE, json!("~")).unwrap();
        assert!(all.contains(&info["distro"].as_str().unwrap().to_string()));
        assert_eq!(info["accessible"], true);
        let rows = python(&info, CHECK, json!(["exit 55", "if then", "echo ok"])).unwrap();
        assert_eq!(rows[0], "");
        assert_ne!(rows[1], "");
        assert_eq!(rows[2], "");
    }
}
