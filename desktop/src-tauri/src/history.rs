//! Finished batches only. Readers never see a partially written snapshot.
use serde_json::{json, Value};
use std::{
    fs, io,
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};

fn root() -> Result<PathBuf, String> {
    Ok(super::groups::root()?.join("logs/desktop"))
}
fn valid(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.bytes().all(|b| b.is_ascii_digit() || b == b'-')
}
fn file(root: &Path, id: &str) -> io::Result<PathBuf> {
    if !valid(id) {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, "无效记录编号"));
    }
    Ok(root.join(format!("{id}.json")))
}
fn save(dir: &Path, terminal: u32, mut data: Value) -> io::Result<String> {
    fs::create_dir_all(dir)?;
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let id = format!("{}-{}-{}", nanos, std::process::id(), terminal);
    data["id"] = json!(id);
    data["terminal"] = json!(terminal);
    let outputs = data
        .as_object_mut()
        .unwrap()
        .remove("output")
        .unwrap_or(Value::Null);
    let tmp = dir.join(format!("{id}.tmp"));
    let log = dir.join(format!("{id}.out"));
    fs::write(&tmp, serde_json::to_vec(&data)?)?;
    if let Err(e) = fs::write(&log, serde_json::to_vec(&outputs)?)
        .and_then(|_| fs::rename(&tmp, file(dir, &id)?))
    {
        let _ = fs::remove_file(tmp);
        let _ = fs::remove_file(log);
        return Err(e);
    }
    Ok(id)
}
pub fn store(terminal: u32, data: Value) -> Result<String, String> {
    save(&root()?, terminal, data).map_err(|e| e.to_string())
}
fn read(dir: &Path, id: &str) -> io::Result<Value> {
    let path = file(dir, id)?;
    let mut record: Value = serde_json::from_slice(&fs::read(&path)?)?;
    if record["id"] != id || !record["job"]["groups"].is_array() || !record["attempts"].is_array() {
        return Err(io::Error::new(io::ErrorKind::InvalidData, "历史文件损坏"));
    }
    record["bytes"] = json!(fs::metadata(path.with_extension("out"))
        .ok()
        .map(|m| m.len()));
    Ok(record)
}
fn list(dir: &Path) -> io::Result<Value> {
    let mut records = Vec::new();
    let mut skipped = 0;
    if dir.try_exists()? {
        for item in fs::read_dir(dir)? {
            let path = item?.path();
            if path.extension().and_then(|x| x.to_str()) != Some("json") {
                continue;
            }
            if let Some(id) = path.file_stem().and_then(|x| x.to_str()) {
                match read(dir, id) {
                    Ok(mut record) => {
                        record.as_object_mut().unwrap().remove("attempts");
                        records.push(record)
                    }
                    Err(_) => skipped += 1,
                }
            }
        }
    }
    records.sort_by_key(|r| std::cmp::Reverse(r["start"].as_u64()));
    Ok(json!({"records":records,"skipped":skipped,"folder":dir}))
}
fn detail(dir: &Path, id: &str) -> io::Result<Value> {
    let mut data = read(dir, id)?;
    if !data["bytes"].is_null() {
        data["output"] = serde_json::from_slice(&fs::read(file(dir, id)?.with_extension("out"))?)?;
    }
    Ok(data)
}
fn remove(dir: &Path, id: &str, whole: bool) -> io::Result<()> {
    read(dir, id)?;
    let path = file(dir, id)?;
    let log = path.with_extension("out");
    if log.try_exists()? {
        fs::remove_file(log)?
    }
    if whole {
        fs::remove_file(path)?
    }
    Ok(())
}
#[tauri::command]
pub async fn history_list() -> Result<Value, String> {
    list(&root()?).map_err(|e| e.to_string())
}
#[tauri::command]
pub async fn history_detail(id: String) -> Result<Value, String> {
    detail(&root()?, &id).map_err(|e| e.to_string())
}
#[tauri::command]
pub async fn history_remove(id: String, whole: bool) -> Result<(), String> {
    remove(&root()?, &id, whole).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn isolated_files_and_cleanup() {
        let dir = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("target")
            .join(format!("history-test-{}", std::process::id()));
        let data =
            json!({"job":{"groups":[{"name":"中文"}]},"output":["ok"],"attempts":[],"start":123});
        let id = save(&dir, 3, data).unwrap();
        assert_eq!(list(&dir).unwrap()["records"][0]["terminal"], 3);
        assert_eq!(detail(&dir, &id).unwrap()["output"][0], "ok");
        assert!(remove(&dir, "../other", true).is_err());
        remove(&dir, &id, false).unwrap();
        assert!(detail(&dir, &id).unwrap()["bytes"].is_null());
        remove(&dir, &id, true).unwrap();
        assert_eq!(list(&dir).unwrap()["records"], json!([]));
        fs::remove_dir(dir).unwrap();
    }
}
