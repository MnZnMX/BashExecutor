//! Finished batches only. Readers never see a partially written snapshot.
use serde_json::{json, Value};
use std::{
    fs, io,
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::Mutex,
    time::{SystemTime, UNIX_EPOCH},
};

static LOG_LOCK: Mutex<()> = Mutex::new(());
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
    plain_file(&path)?;
    let mut record: Value = serde_json::from_slice(&fs::read(&path)?)?;
    if record["id"] != id || !record["job"]["groups"].is_array() || !record["attempts"].is_array() {
        return Err(io::Error::new(io::ErrorKind::InvalidData, "历史文件损坏"));
    }
    let plain = path.with_extension("out");
    let archive = path.with_extension("out.gz");
    let packed = !plain.try_exists()? && archive.try_exists()?;
    record["archived"] = json!(packed);
    record["bytes"] = json!(fs::metadata(if packed { archive } else { plain })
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
    records.sort_by(|a, b| {
        b["start"]
            .as_u64()
            .cmp(&a["start"].as_u64())
            .then_with(|| b["id"].as_str().cmp(&a["id"].as_str()))
    });
    Ok(json!({"records":records,"skipped":skipped,"folder":dir}))
}
fn detail(dir: &Path, id: &str) -> io::Result<Value> {
    let mut data = read(dir, id)?;
    if !data["bytes"].is_null() {
        match output(dir, id, data["archived"] == true) {
            Ok((_, value)) => data["output"] = value,
            Err(_) => data["outputError"] = json!(true),
        }
    }
    Ok(data)
}
fn remove(dir: &Path, id: &str, whole: bool) -> io::Result<()> {
    read(dir, id)?;
    let path = file(dir, id)?;
    for ext in ["out", "out.gz"] {
        let log = path.with_extension(ext);
        if log.try_exists()? {
            fs::remove_file(log)?
        }
    }
    if whole {
        fs::remove_file(path)?
    }
    Ok(())
}
#[tauri::command]
pub async fn history_list() -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(|| list(&root()?).map_err(|e| e.to_string()))
        .await
        .map_err(|e| e.to_string())?
}
#[tauri::command]
pub async fn history_detail(id: String) -> Result<Value, String> {
    detail(&root()?, &id).map_err(|e| e.to_string())
}
#[tauri::command]
pub async fn history_remove(id: String, whole: bool) -> Result<(), String> {
    let _guard = LOG_LOCK.lock().map_err(|_| "日志锁异常")?;
    remove(&root()?, &id, whole).map_err(|e| e.to_string())
}

const MAX: u64 = 32 * 1024 * 1024;
fn invalid(message: &str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, message)
}
fn plain_file(path: &Path) -> io::Result<fs::Metadata> {
    let m = path.symlink_metadata()?;
    if !m.is_file() || m.len() > MAX {
        return Err(invalid("文件大小或类型异常"));
    }
    Ok(m)
}
fn output(dir: &Path, id: &str, packed: bool) -> io::Result<(Vec<u8>, Value)> {
    let path = file(dir, id)?.with_extension(if packed { "out.gz" } else { "out" });
    plain_file(&path)?;
    let mut buf = vec![];
    if packed {
        flate2::read::GzDecoder::new(fs::File::open(path)?)
            .take(MAX + 1)
            .read_to_end(&mut buf)?;
    } else {
        buf = fs::read(path)?
    }
    if buf.len() as u64 > MAX {
        return Err(invalid("输出过大"));
    }
    let data: Value = serde_json::from_slice(&buf)?;
    if !data
        .as_array()
        .is_some_and(|xs| xs.iter().all(Value::is_string))
    {
        return Err(invalid("输出格式损坏"));
    }
    Ok((buf, data))
}
fn check_dir(dir: &Path) -> io::Result<()> {
    if dir.exists()
        && (dir.is_symlink()
            || dir.parent().is_some_and(Path::is_symlink)
            || dir.canonicalize()?
                != dir
                    .parent()
                    .unwrap()
                    .parent()
                    .unwrap()
                    .canonicalize()?
                    .join(dir.parent().unwrap().file_name().unwrap())
                    .join(dir.file_name().unwrap()))
    {
        return Err(invalid("不处理链接目录"));
    }
    Ok(())
}
fn convert(dir: &Path, id: &str, pack: bool) -> io::Result<()> {
    check_dir(dir)?;
    let path = file(dir, id)?;
    plain_file(&path)?;
    let record = read(dir, id)?;
    if record["bytes"].is_null() || record["archived"] == pack {
        return Err(invalid("文件状态已变化，请刷新"));
    }
    let raw = path.with_extension("out");
    let gzip = path.with_extension("out.gz");
    let (src, dest) = if pack { (raw, gzip) } else { (gzip, raw) };
    let (bytes, _) = output(dir, id, !pack)?;
    let tmp = path.with_extension("out.tmp");
    let mut out = fs::OpenOptions::new()
        .create_new(true)
        .write(true)
        .open(&tmp)?;
    let result = (|| -> io::Result<()> {
        if pack {
            let mut encoder =
                flate2::write::GzEncoder::new(&mut out, flate2::Compression::default());
            encoder.write_all(&bytes)?;
            encoder.finish()?;
        } else {
            out.write_all(&bytes)?
        }
        out.sync_all()?;
        drop(out);
        if dest.try_exists()? {
            return Err(invalid("目标文件已存在"));
        }
        fs::rename(&tmp, &dest)?;
        if !output(dir, id, pack).is_ok_and(|(decoded, _)| decoded == bytes) {
            fs::remove_file(&dest)?;
            return Err(invalid("输出校验失败，已保留原文件"));
        }
        if let Err(err) = fs::remove_file(src) {
            let _ = fs::remove_file(dest);
            return Err(err);
        }
        Ok(())
    })();
    if result.is_err() {
        let _ = fs::remove_file(tmp);
    }
    result
}
#[tauri::command]
pub async fn history_archive(id: String, pack: bool) -> Result<(), String> {
    let _guard = LOG_LOCK.lock().map_err(|_| "日志锁异常")?;
    convert(&root()?, &id, pack).map_err(|e| e.to_string())
}
fn maintain(
    dir: &Path,
    p: &Value,
    execute: bool,
    expected: Option<Value>,
    now: u64,
) -> io::Result<Value> {
    check_dir(dir)?;
    let number = |key: &str, cap: u64| {
        p[key]
            .as_u64()
            .filter(|x| (1..=cap).contains(x))
            .ok_or_else(|| invalid("日志保留设置无效"))
    };
    let age = number("archiveDays", 3650)? * 86400000;
    let keep = number("logDays", 3650)? * 86400000;
    let cap = number("logMiB", 102400)? * 1024 * 1024;
    let archive = p["autoArchive"] == true;
    let clean = p["autoCleanLogs"] == true;
    let mut candidates = vec![];
    let mut used = 0u64;
    let mut full = false;
    let records = list(dir)?;
    for r in records["records"].as_array().unwrap() {
        let Some(id) = r["id"].as_str() else { continue };
        let Some(start) = r["start"].as_u64().filter(|s| *s <= now) else {
            continue;
        };
        let pieces: Vec<_> = id.split('-').collect();
        if pieces.len() != 3
            || pieces[0].len() != 19
            || !pieces.iter().all(|v| v.parse::<u64>().is_ok())
        {
            continue;
        }
        let packed = r["archived"] == true;
        let path = file(dir, id)?;
        if r["bytes"].is_null()
            || plain_file(&path).is_err()
            || (!packed && path.with_extension("out.gz").try_exists()?)
        {
            continue;
        }
        let log = path.with_extension(if packed { "out.gz" } else { "out" });
        let Ok(m) = plain_file(&log) else { continue };
        let expired = clean && used > 0 && (full || now - start > keep || used + m.len() > cap);
        let compress = archive && !packed && now - start >= age;
        // Protect the newest readable output even if newer records are corrupt.
        if (used == 0 || expired || compress) && output(dir, id, packed).is_err() {
            continue;
        }
        if expired {
            full = true;
        } else {
            used += m.len();
        }
        if !expired && !compress {
            continue;
        }
        candidates.push(json!({"id":id,"start":start,"bytes":m.len(),"packed":packed,"modified":m.modified()?.duration_since(UNIX_EPOCH).unwrap_or_default().as_nanos().to_string(),"action":if expired{"清理"}else{"归档"}}));
    }
    let result = Value::Array(candidates);
    if execute {
        if expected.is_some_and(|old| old != result) {
            return Err(invalid("日志已变化，请重新预览"));
        }
        for entry in result.as_array().unwrap() {
            let id = entry["id"].as_str().unwrap();
            if entry["action"] == "清理" {
                let ext = if entry["packed"] == true {
                    "out.gz"
                } else {
                    "out"
                };
                fs::remove_file(file(dir, id)?.with_extension(ext))?
            } else {
                convert(dir, id, true)?
            }
        }
    }
    Ok(result)
}
#[tauri::command]
pub async fn history_policy(
    policy: Value,
    execute: bool,
    expected: Option<Value>,
) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = LOG_LOCK.lock().map_err(|_| "日志锁异常")?;
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as u64;
        maintain(&root()?, &policy, execute, expected, now).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn archive_and_retention() {
        let dir = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("target")
            .join(format!("retention-log-{}", std::process::id()));
        let now = 200 * 86400000u64;
        let ids=[0,10,90].map(|days|save(&dir,1,json!({"start":now-days*86400000u64,"attempts":[],"job":{"groups":[]},"output":["中文内容"]})).unwrap());
        let p = json!({"autoArchive":true,"autoCleanLogs":true,"archiveDays":7,"logDays":30,"logMiB":1});
        let preview = maintain(&dir, &p, false, None, now).unwrap();
        assert_eq!(preview[0]["action"], "归档");
        assert_eq!(preview[1]["action"], "清理");
        assert!(maintain(&dir, &p, true, Some(json!([])), now).is_err());
        assert_eq!(detail(&dir, &ids[2]).unwrap()["output"][0], "中文内容");
        maintain(&dir, &p, true, Some(preview), now).unwrap();
        assert_eq!(detail(&dir, &ids[1]).unwrap()["archived"], true);
        assert_eq!(detail(&dir, &ids[1]).unwrap()["output"][0], "中文内容");
        assert!(detail(&dir, &ids[2]).unwrap()["bytes"].is_null());
        convert(&dir, &ids[1], false).unwrap();
        assert_eq!(detail(&dir, &ids[1]).unwrap()["output"][0], "中文内容");
        assert_eq!(list(&dir).unwrap()["records"].as_array().unwrap().len(), 3);
        for id in ids {
            remove(&dir, &id, true).unwrap()
        }
        fs::remove_dir(dir).unwrap();
    }
    #[test]
    fn capacity_and_corruption() {
        let dir = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("target")
            .join(format!("cap-log-{}", std::process::id()));
        let ids=[4,3,2,1].map(|start|save(&dir,1,json!({"start":start,"attempts":[],"job":{"groups":[]},"output":["a".repeat(if start>1{600000}else{1})]})).unwrap());
        let p = json!({"autoArchive":false,"autoCleanLogs":true,"archiveDays":7,"logDays":30,"logMiB":1});
        fs::write(
            file(&dir, &ids[0]).unwrap().with_extension("out"),
            "not-json",
        )
        .unwrap();
        let rows = maintain(&dir, &p, false, None, 500).unwrap();
        assert_eq!(rows.as_array().unwrap().len(), 2);
        assert_eq!(rows[0]["id"], ids[2]);
        assert_eq!(rows[1]["id"], ids[3]);
        assert_eq!(detail(&dir, &ids[0]).unwrap()["outputError"], true);
        let mut bad = p.clone();
        bad["logDays"] = json!(0);
        assert!(maintain(&dir, &bad, true, None, 500).is_err());
        for id in ids {
            remove(&dir, &id, true).unwrap()
        }
        fs::remove_dir(dir).unwrap();
    }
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
