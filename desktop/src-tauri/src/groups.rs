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
    read_library(&database()?)
}
fn read_library(db: &Path) -> Result<String, String> {
    let data = read(db)?;
    if data.is_empty() && db.is_file() {
        return Err("命令库为空文件。请刷新或从备份恢复。".into());
    }
    Ok(data)
}

fn replace(path: &Path, previous: &str, groups: Value) -> Result<String, String> {
    let _lock = WRITE.lock().unwrap();
    if !is_library(&groups) {
        return Err("命令库格式无效".into());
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
            archive(path, previous)?;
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

fn archive(path: &Path, data: &str) -> std::io::Result<()> {
    let dir = path.parent().unwrap().join("backups");
    fs::create_dir_all(&dir)?;
    let name = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let mut f = fs::OpenOptions::new()
        .create_new(true)
        .write(true)
        .open(dir.join(format!("{name}.json")))?;
    f.write_all(data.as_bytes())?;
    f.sync_all()
}
fn backup_path(db: &Path, key: &str) -> Result<PathBuf, String> {
    if key == "legacy" {
        return Ok(db.with_extension("json.bak"));
    }
    if key.is_empty() || key.len() > 24 || !key.bytes().all(|b| b.is_ascii_digit()) {
        return Err("无效备份编号".into());
    }
    Ok(db
        .parent()
        .unwrap()
        .join("backups")
        .join(format!("{key}.json")))
}
fn versions(db: &Path) -> Result<Vec<String>, String> {
    let dir = db.parent().unwrap().join("backups");
    let mut keys = Vec::new();
    if dir.exists() {
        for item in fs::read_dir(dir).map_err(|e| e.to_string())? {
            let path = item.map_err(|e| e.to_string())?.path();
            if let Some(key) = path.file_stem().and_then(|x| x.to_str()) {
                if backup_path(db, key).ok().as_ref() == Some(&path) {
                    keys.push(key.to_string())
                }
            }
        }
    }
    keys.sort_unstable_by(|a, b| b.cmp(a));
    if db.with_extension("json.bak").exists() {
        keys.push("legacy".into())
    }
    Ok(keys)
}
#[tauri::command]
pub fn list_backups() -> Result<Vec<String>, String> {
    versions(&database()?)
}
#[tauri::command]
pub fn read_backup(key: String) -> Result<String, String> {
    fs::read_to_string(backup_path(&database()?, &key)?).map_err(|e| e.to_string())
}

fn is_library(v: &Value) -> bool {
    v.is_array() || (v["version"] == 2 && v["groups"].is_array() && v["folders"].is_array())
}
fn expired(db: &Path, limit: usize, days: u64, now: u128) -> Result<Vec<String>, String> {
    if !(1..=1000).contains(&limit) || !(1..=3650).contains(&days) {
        return Err("保留范围无效".into());
    }
    let dir = db.parent().unwrap().join("backups");
    if !dir.exists() {
        return Ok(vec![]);
    }
    if dir.is_symlink()
        || !dir.canonicalize().map_err(|e| e.to_string())?.starts_with(
            db.parent()
                .unwrap()
                .canonicalize()
                .map_err(|e| e.to_string())?,
        )
    {
        return Err("不清理链接目录".into());
    }
    let mut output = vec![];
    let mut valid = 0;
    for key in versions(db)? {
        if key.len() != 19 || key == "legacy" {
            continue;
        }
        let ts = key.parse::<u128>().map_err(|e| e.to_string())?;
        if ts > now {
            continue;
        }
        let path = backup_path(db, &key)?;
        if !path
            .symlink_metadata()
            .map(|m| m.is_file())
            .unwrap_or(false)
        {
            continue;
        }
        let Ok(raw) = fs::read_to_string(&path) else {
            continue;
        };
        let Ok(value) = serde_json::from_str::<Value>(raw.trim_start_matches('\u{feff}')) else {
            continue;
        };
        let groups = value.as_array().or_else(|| value["groups"].as_array());
        if !is_library(&value)
            || !groups.is_some_and(|items| {
                items.iter().all(|g| {
                    g["name"].is_string()
                        && g["commands"].as_array().is_some_and(|cmds| {
                            !cmds.is_empty() && cmds.iter().all(Value::is_string)
                        })
                })
            })
            || value
                .get("folders")
                .and_then(Value::as_array)
                .is_some_and(|dirs| !dirs.iter().all(Value::is_string))
        {
            continue;
        }
        valid += 1;
        if valid > 1 && (valid > limit || now - ts > days as u128 * 86400_000_000_000) {
            output.push(key)
        }
    }
    Ok(output)
}
#[tauri::command]
pub async fn backup_cleanup(
    limit: usize,
    days: u64,
    execute: bool,
    expected: Option<Vec<String>>,
) -> Result<Vec<String>, String> {
    let _guard = WRITE.lock().unwrap();
    let db = database()?;
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    clean(&db, limit, days, now, execute, expected)
}
fn clean(
    db: &Path,
    limit: usize,
    days: u64,
    now: u128,
    execute: bool,
    expected: Option<Vec<String>>,
) -> Result<Vec<String>, String> {
    let keys = expired(db, limit, days, now)?;
    if execute {
        if let Some(expected) = expected {
            if expected != keys {
                return Err("备份已变动，请重新预览".into());
            }
        }
        for key in &keys {
            fs::remove_file(backup_path(db, key)?).map_err(|e| e.to_string())?
        }
    }
    Ok(keys)
}
#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn retention_respects_age_count_and_legacy() {
        let dir = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("target")
            .join(format!("retention-{}", std::process::id()));
        let db = dir.join("groups.json");
        fs::create_dir_all(dir.join("backups")).unwrap();
        let now = 1800000000000000000u128;
        let keys = [0, 1, 4, 50].map(|days: u128| (now - days * 86400_000_000_000).to_string());
        for key in &keys {
            fs::write(backup_path(&db, key).unwrap(), "[]").unwrap()
        }
        fs::write(backup_path(&db, "legacy").unwrap(), "[]").unwrap();
        assert_eq!(expired(&db, 2, 365, now).unwrap(), keys[2..]);
        assert_eq!(expired(&db, 100, 30, now).unwrap(), keys[3..]);
        assert_eq!(expired(&db, 1, 1, now).unwrap(), keys[1..]);
        assert!(expired(&db, 0, 1, now).is_err());
        fs::write(backup_path(&db, &keys[0]).unwrap(), "[{}]").unwrap();
        assert!(clean(&db, 1, 1, now, true, Some(keys[1..].to_vec())).is_err());
        assert_eq!(
            clean(&db, 1, 1, now, true, Some(keys[2..].to_vec())).unwrap(),
            keys[2..]
        );
        for key in &keys[2..] {
            assert!(!backup_path(&db, key).unwrap().exists());
        }
        assert!(clean(&db, 1, 1, now, true, None).unwrap().is_empty());
        for key in &keys[..2] {
            fs::remove_file(backup_path(&db, key).unwrap()).unwrap()
        }
        fs::remove_file(backup_path(&db, "legacy").unwrap()).unwrap();
        fs::remove_dir(dir.join("backups")).unwrap();
        fs::remove_dir(dir).unwrap()
    }
    #[test]
    fn missing_and_truncated_libraries_are_distinct() {
        let file = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("target")
            .join(format!("truncation-test-{}.json", std::process::id()));
        assert_eq!(read_library(&file).unwrap(), "");
        fs::write(&file, "").unwrap();
        assert!(read_library(&file).is_err());
        assert_eq!(fs::metadata(&file).unwrap().len(), 0);
        fs::remove_file(file).unwrap();
    }
    #[test]
    fn save_backup_and_reject_stale() {
        let dir = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("target")
            .join(format!("backup-test-{}", std::process::id()));
        let path = dir.join("groups.json");
        let initial = replace(&path, "", json!([{"name":"中文"}])).unwrap();
        assert!(replace(&path, "", json!([])).is_err());
        assert_eq!(initial, read(&path).unwrap());
        let current = replace(&path, &initial, json!([])).unwrap();
        assert_eq!(initial, read(&path.with_extension("json.bak")).unwrap());
        assert_eq!(current, read(&path).unwrap());
        let keys = versions(&path).unwrap();
        assert_eq!(keys.len(), 2);
        assert!(backup_path(&path, "../bad").is_err());
        let backup = backup_path(&path, &keys[0]).unwrap();
        assert_eq!(read(&backup).unwrap(), initial);
        fs::remove_file(backup).unwrap();
        fs::remove_dir(dir.join("backups")).unwrap();
        fs::write(dir.join("backups"), "blocked").unwrap();
        assert!(replace(&path, &current, json!([{}])).is_err());
        assert_eq!(read(&path).unwrap(), current);
        fs::remove_file(dir.join("backups")).unwrap();
        fs::remove_file(&path).unwrap();
        fs::remove_file(path.with_extension("json.bak")).unwrap();
        fs::remove_dir(dir).unwrap();
    }
}
