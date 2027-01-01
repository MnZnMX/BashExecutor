use serde_json::Value;
use std::{
    fs,
    io::{ErrorKind, Write},
    path::{Path, PathBuf},
    sync::Mutex,
};

static WRITE: Mutex<()> = Mutex::new(());

pub fn root() -> Result<PathBuf, String> {
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let mut root = exe.parent().ok_or("找不到程序目录")?.to_path_buf();
    if root.ends_with("src-tauri/target/debug") || root.ends_with("src-tauri/target/release") {
        root = root
            .ancestors()
            .nth(4)
            .ok_or("找不到项目目录")?
            .to_path_buf();
    }
    Ok(root)
}
fn database() -> Result<PathBuf, String> {
    Ok(root()?.join("commands/groups.json"))
}

fn read(path: &Path) -> Result<String, String> {
    match fs::read_to_string(path) {
        Ok(data) => Ok(data),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(String::new()),
        Err(e) => Err(e.to_string()),
    }
}

#[tauri::command]
pub fn read_groups() -> Result<String, String> {
    read(&database()?)
}

fn replace(path: &Path, previous: &str, groups: Value) -> Result<String, String> {
    let _lock = WRITE.lock().unwrap();
    if !groups.is_array() {
        return Err("需要命令组数组".into());
    }
    let data = serde_json::to_string_pretty(&groups).map_err(|e| e.to_string())? + "\n";
    if read(path)? != previous {
        return Err("文件已被其他窗口修改，请刷新后再编辑".into());
    }
    fs::create_dir_all(path.parent().unwrap()).map_err(|e| e.to_string())?;
    let tmp = path.with_extension(format!("{}.tmp", std::process::id()));
    let mut file = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&tmp)
        .map_err(|e| e.to_string())?;
    let saved = (|| -> std::io::Result<()> {
        file.write_all(data.as_bytes())?;
        file.sync_all()?;
        drop(file);
        if !previous.is_empty() {
            fs::write(path.with_extension("json.bak"), previous)?;
        }
        fs::rename(&tmp, path)
    })();
    if let Err(e) = saved {
        let _ = fs::remove_file(tmp);
        return Err(e.to_string());
    }
    Ok(data)
}

#[tauri::command]
pub fn save_groups(previous: String, groups: Value) -> Result<String, String> {
    replace(&database()?, &previous, groups)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn save_backup_and_reject_stale() {
        let path = std::env::temp_dir().join(format!(
            "be-{}-{}.json",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let initial = replace(&path, "", json!([{"name":"中文"}])).unwrap();
        assert!(replace(&path, "", json!([])).is_err());
        assert_eq!(initial, read(&path).unwrap());
        let current = replace(&path, &initial, json!([])).unwrap();
        assert_eq!(initial, read(&path.with_extension("json.bak")).unwrap());
        assert_eq!(current, read(&path).unwrap());
        fs::remove_file(&path).unwrap();
        fs::remove_file(path.with_extension("json.bak")).unwrap();
    }
}
