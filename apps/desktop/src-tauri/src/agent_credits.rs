//! Platform credits stay in a separate ledger from model Token usage.
use super::*;
use crate::lock_unpoisoned;
use chrono::{DateTime, NaiveDate, NaiveDateTime};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::io::{Cursor, Read};
use std::sync::OnceLock;
use std::time::SystemTime;

#[derive(Clone, Copy, PartialEq, Eq)]
struct FileVersion {
  modified: SystemTime,
  len: u64,
}

impl FileVersion {
  fn read(file: &std::fs::File) -> Option<Self> {
    let metadata = file.metadata().ok()?;
    Some(Self { modified: metadata.modified().ok()?, len: metadata.len() })
  }
}

type QoderLogCache = HashMap<PathBuf, (FileVersion, Option<QoderCredits>)>;
type TraeExportCache = HashMap<(PathBuf, String), FileVersion>;
static QODER_LOG_CACHE: OnceLock<Mutex<QoderLogCache>> = OnceLock::new();
static TRAE_EXPORT_CACHE: OnceLock<Mutex<TraeExportCache>> = OnceLock::new();

const MAX_EXPORT_BYTES: usize = 8 * 1024 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QoderCredits {
  used: f64,
  total: f64,
  remaining: f64,
  observed_at: i64,
}

fn qoder_log_dir() -> Option<PathBuf> {
  // 测试/调试构建允许覆盖日志目录，发布包只读官方客户端目录。
  if cfg!(any(test, debug_assertions))
    && let Ok(custom) = std::env::var("PH_QODER_LOG_DIR") {
      let trimmed = custom.trim();
      if !trimmed.is_empty() {
        return Some(PathBuf::from(trimmed));
      }
    }
  installation::env_dir("APPDATA").map(|dir| dir.join("com.qoder.app.stable/logs"))
}

fn qoder_snapshot(line: &str) -> Option<QoderCredits> {
  if !line.contains("account.getQuotaUsage") || !line.contains("用量响应摘要") {
    return None;
  }
  let (time, payload) = line.split_once(']')?;
  let observed_at = DateTime::parse_from_rfc3339(time.strip_prefix('[')?)
    .ok()?
    .timestamp_millis();
  let value: Value = serde_json::from_str(&payload[payload.find('{')?..]).ok()?;
  if value.get("operation")?.as_str()? != "account.getQuotaUsage"
    || value.get("status")?.as_u64()? != 200
  {
    return None;
  }
  let usage = value.get("qoderUsage")?;
  if usage.get("usageType")?.as_str()? != "credits" {
    return None;
  }
  let read = |quota: &Value, field: &str| {
    quota
      .get(field)?
      .as_f64()
      .filter(|value| value.is_finite() && *value >= 0.0)
  };
  let plan = usage.get("userQuota")?;
  let add_on = usage.get("addOnQuota").filter(|quota| !quota.is_null());
  let amount = |field| {
    let extra = match add_on {
      Some(quota) => read(quota, field)?,
      None => 0.0,
    };
    Some(read(plan, field)? + extra)
  };
  Some(QoderCredits {
    used: amount("used")?,
    total: amount("total")?,
    remaining: amount("remaining")?,
    observed_at,
  })
}

fn latest_qoder_snapshot() -> Option<QoderCredits> {
  let root = qoder_log_dir()?;
  let mut retained = HashMap::new();
  let mut cache = lock_unpoisoned(QODER_LOG_CACHE.get_or_init(Default::default));
  let mut latest: Option<QoderCredits> = None;
  for entry in std::fs::read_dir(root).ok()?.flatten() {
    let path = entry.path().join("main.log");
    let Ok(file) = std::fs::File::open(&path) else { continue; };
    let version = FileVersion::read(&file);
    let snapshot = match (version, cache.remove(&path)) {
      (Some(current), Some((previous, snapshot))) if current == previous => snapshot,
      _ => BufReader::new(file).lines().map_while(Result::ok)
        .filter_map(|line| qoder_snapshot(&line))
        .max_by_key(|snapshot| snapshot.observed_at),
    };
    if let Some(version) = version {
      retained.insert(path, (version, snapshot.clone()));
    }
    if let Some(snapshot) = snapshot
      && latest.as_ref().is_none_or(|last| snapshot.observed_at > last.observed_at) {
        latest = Some(snapshot);
      }
  }
  *cache = retained;
  latest
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TraeBalance {
  pub available_minor: i64,
  pub observed_at: i64,
  pub source: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TraeCredits {
  used_minor: i64,
  records: i64,
  first_day: Option<String>,
  last_day: Option<String>,
  balance: Option<TraeBalance>,
  last_synced_at: Option<i64>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CreditUsage {
  minimax_used_minor: Option<i64>,
  minimax_granted_minor: Option<i64>,
  minimax_remaining_minor: Option<i64>,
  minimax_updated_at: Option<i64>,
  qoder: Option<QoderCredits>,
  trae: TraeCredits,
  trae_sync_error: bool,
}

fn parse_credit_minor(raw: &str) -> Option<i64> {
  let raw = raw.trim();
  let (whole, fraction) = raw.split_once('.').unwrap_or((raw, ""));
  if whole.is_empty() || fraction.len() > 2 || !whole.bytes().chain(fraction.bytes()).all(|b| b.is_ascii_digit()) {
    return None;
  }
  let fraction = match fraction.len() {
    0 => 0,
    1 => fraction.parse::<i64>().ok()? * 10,
    _ => fraction.parse().ok()?,
  };
  whole.parse::<i64>().ok()?.checked_mul(100)?.checked_add(fraction)
}

fn find_balance_column(header: &csv::StringRecord) -> Option<usize> {
  header
    .iter()
    .position(|name| {
      let name = name.trim_start_matches('﻿').trim();
      ["当前总可用积分", "可用余额", "剩余积分", "总可用积分"].contains(&name)
    })
}

fn import_trae(conn: &mut Connection, profile: &str, csv: &[u8]) -> Result<usize, String> {
  if csv.len() > MAX_EXPORT_BYTES {
    return Err("TRAE 导出文件应小于 8 MB".into());
  }
  let mut reader = csv::ReaderBuilder::new().trim(csv::Trim::All).from_reader(Cursor::new(csv));
  let header = reader.headers().map_err(|e| format!("无法读取 CSV 表头：{e}"))?.clone();
  let column = |name: &str| {
    header
      .iter()
      .position(|item| item.trim_start_matches('﻿') == name)
      .ok_or_else(|| format!("请使用 TRAE Work 的用量明细 CSV，缺少「{name}」列"))
  };
  let time = column("时间")?;
  let label = column("使用记录")?;
  let model = column("模型名称")?;
  let origin = column("积分消耗来源")?;
  let credits = column("积分消耗")?;
  let balance_col = find_balance_column(&header);
  let mut balance_minor: Option<i64> = None;
  let tx = conn.transaction().map_err(|e| e.to_string())?;
  let mut occurrences = HashMap::new();
  let mut imported = 0;
  for (line, row) in reader.records().enumerate() {
    let row = row.map_err(|e| format!("无法读取第 {} 行：{e}", line + 2))?;
    let get = |i| row.get(i).unwrap_or_default();
    let timestamp = NaiveDateTime::parse_from_str(get(time), "%Y/%m/%d %H:%M")
      .map_err(|_| format!("第 {} 行的时间格式不受支持", line + 2))?;
    let minor = parse_credit_minor(get(credits))
      .ok_or_else(|| format!("第 {} 行的积分格式无效", line + 2))?;
    // 同一天后续新增的明细与原导出范围重叠时，只按内容身份去重，新明细照常入账。
    let identity = serde_json::json!([timestamp.to_string(), get(label), get(model), get(origin), minor]);
    let digest = format!("{:x}", Sha256::digest(identity.to_string().as_bytes()));
    let sequence = occurrences.entry(digest.clone()).or_insert(0u64);
    let id = format!("{digest}:{sequence}");
    *sequence += 1;
    imported += tx.execute(
      "INSERT OR IGNORE INTO agent_trae_credit_events (profile_id, id, day, amount_minor) VALUES (?1, ?2, ?3, ?4)",
      params![profile, id, timestamp.date().to_string(), minor],
    ).map_err(|e| e.to_string())?;
    if balance_minor.is_none()
      && let Some(col) = balance_col {
        let raw = get(col);
        let cleaned = raw.replace([',', '，'], "");
        if !cleaned.trim().is_empty() {
          balance_minor = Some(
            parse_credit_minor(&cleaned)
              .ok_or_else(|| format!("第 {} 行的可用余额格式无效", line + 2))?,
          );
        }
      }
  }
  if let Some(available_minor) = balance_minor {
    tx.execute(
      "INSERT INTO agent_trae_balance_snapshot (profile_id, observed_at, available_minor, source) VALUES (?1, ?2, ?3, 'export_csv')
       ON CONFLICT(profile_id) DO UPDATE SET observed_at=excluded.observed_at, available_minor=excluded.available_minor, source=excluded.source
       WHERE excluded.observed_at >= agent_trae_balance_snapshot.observed_at",
      params![profile, now_ms(), available_minor],
    ).map_err(|e| e.to_string())?;
  }
  tx.commit().map_err(|e| e.to_string())?;
  Ok(imported)
}

fn import_trae_export(conn: &mut Connection, profile: &str, bytes: &[u8]) -> Result<usize, String> {
  let digest = format!("{:x}", Sha256::digest(bytes));
  let seen: bool = conn
    .query_row(
      "SELECT EXISTS(SELECT 1 FROM agent_trae_credit_exports WHERE profile_id=?1 AND digest=?2)",
      params![profile, digest],
      |row| row.get(0),
    )
    .map_err(|e| e.to_string())?;
  if seen {
    return Ok(0);
  }
  let imported = import_trae(conn, profile, bytes)?;
  conn.execute(
    "INSERT OR IGNORE INTO agent_trae_credit_exports (profile_id, digest, imported_at) VALUES (?1, ?2, ?3)",
    params![profile, digest, now_ms()],
  ).map_err(|e| e.to_string())?;
  Ok(imported)
}

fn scan_trae_export(
  conn: &mut Connection,
  profile: &str,
  path: PathBuf,
) -> Result<bool, String> {
  let file = std::fs::File::open(&path).map_err(|e| e.to_string())?;
  let version = FileVersion::read(&file);
  let key = (path, profile.to_owned());
  let mut cache = lock_unpoisoned(TRAE_EXPORT_CACHE.get_or_init(Default::default));
  if version.is_some() && cache.get(&key).copied() == version {
    return Ok(false);
  }
  let mut bytes = Vec::new();
  file.take(MAX_EXPORT_BYTES as u64 + 1).read_to_end(&mut bytes).map_err(|e| e.to_string())?;
  let imported = import_trae_export(conn, profile, &bytes)?;
  if let Some(version) = version {
    cache.insert(key, version);
  }
  Ok(imported > 0)
}

#[derive(Default)]
struct TraeScanOutcome {
  failed: bool,
}

fn scan_trae_exports(repo: &AgentWorkbenchRepository, conn: &mut Connection, profile: &str) -> TraeScanOutcome {
  // Other TRAE products can export the same header. Only read the directory
  // reserved for TRAE Work exports.
  let Some(parent) = repo.db_path.parent() else {
    return TraeScanOutcome::default();
  };
  let exports_dir = parent.join("trae-work-usage");
  let files = match std::fs::read_dir(&exports_dir) {
    Ok(files) => files,
    Err(error) => {
      return TraeScanOutcome {
        failed: error.kind() != std::io::ErrorKind::NotFound,
      };
    }
  };
  let mut failed = false;
  for entry in files {
    let Ok(entry) = entry else {
      failed = true;
      continue;
    };
    let path = entry.path();
    if !path.extension().is_some_and(|ext| ext.eq_ignore_ascii_case("csv"))
      || !entry.file_type().is_ok_and(|ty| ty.is_file())
    {
      continue;
    }
    if scan_trae_export(conn, profile, path).is_err() { failed = true; }
  }
  TraeScanOutcome { failed }
}

fn latest_trae_download(directory: &std::path::Path) -> Option<PathBuf> {
  std::fs::read_dir(directory).ok()?.flatten().filter_map(|entry| {
    let name = entry.file_name();
    let dates = name.to_str()?.strip_prefix("usage_")?.strip_suffix(".csv")?;
    let dates = if let Some((range, version)) = dates.split_once(" (") {
      let version = version.strip_suffix(')')?;
      if version.is_empty() || !version.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
      }
      range
    } else {
      dates
    };
    let (start_text, end_text) = dates.split_once('_')?;
    let start = NaiveDate::parse_from_str(start_text, "%Y-%m-%d").ok()?;
    let end = NaiveDate::parse_from_str(end_text, "%Y-%m-%d").ok()?;
    let kind = entry.file_type().ok()?;
    if start > end || start.format("%Y-%m-%d").to_string() != start_text
      || end.format("%Y-%m-%d").to_string() != end_text || !kind.is_file()
    {
      return None;
    }
    let metadata = entry.metadata().ok()?;
    if metadata.len() > MAX_EXPORT_BYTES as u64 {
      return None;
    }
    Some(((end, metadata.modified().ok()?), entry.path()))
  }).max_by_key(|(key, _)| *key).map(|(_, path)| path)
}

fn save_qoder_snapshot(conn: &Connection, profile_id: &str, snapshot: &QoderCredits) -> Result<bool, String> {
  let raw = serde_json::to_string(snapshot).map_err(|e| e.to_string())?;
  conn.execute(
    "INSERT INTO agent_qoder_credit_snapshot (profile_id, observed_at, data) VALUES (?1, ?2, ?3)
     ON CONFLICT(profile_id) DO UPDATE SET observed_at=excluded.observed_at, data=excluded.data
     WHERE excluded.observed_at > agent_qoder_credit_snapshot.observed_at",
    params![profile_id, snapshot.observed_at, raw],
  ).map(|changed| changed != 0).map_err(|e| e.to_string())
}

fn minimax_grants(bytes: &[u8]) -> Vec<(i64,i64,i64,i64,i64)> {
  let mut grants = Vec::new();
  for (i,_) in bytes.windows(12).enumerate().filter(|(_,w)| *w == b"{\"details\":[") {
    let Some(Ok(v)) = serde_json::Deserializer::from_slice(&bytes[i..]).into_iter::<Value>().next() else { continue };
    if v.pointer("/base_resp/status_code").and_then(Value::as_i64) != Some(0) { continue; }
    for item in v["details"].as_array().into_iter().flatten() {
      let amount = |k: &str| item[k].as_str().and_then(parse_credit_minor);
      if let (Some(kind), Some(start), Some(end), Some(used), Some(limit)) =
        (item["credit_type"].as_i64(),item["granted_at_ms"].as_i64(),item["expire_at_ms"].as_i64(),amount("consumed_amount"),amount("granted_amount")) {
        if used <= limit && start > 0 { grants.push((kind,start,end,used,limit)); }
      }
    }
  }
  grants
}

fn scan_minimax(conn: &Connection, profile_id: &str) -> Result<(), String> {
  if let Some(root) = installation::env_dir("APPDATA") {
    for i in 1..=3 {
      let path = root.join(format!("MiniMax/Cache/Cache_Data/data_{i}"));
      if !path.metadata().is_ok_and(|m| m.len() <= 64*1024*1024) { continue; }
      if let Ok(bytes) = std::fs::read(path) {
        for (kind,start,end,used,limit) in minimax_grants(&bytes) {
          conn.execute("INSERT INTO agent_minimax_grants(profile_id,kind,granted,expires,used,amount,updated_at) VALUES(?1,?2,?3,?4,?5,?6,?7)
            ON CONFLICT(profile_id,kind,granted,expires) DO UPDATE SET used=max(used,excluded.used), amount=excluded.amount, updated_at=excluded.updated_at WHERE excluded.used>used OR amount IS NULL",
            params![profile_id,kind,start,end,used,limit,now_ms()]).map_err(|e|e.to_string())?;
        }
      }
    }
  }
  Ok(())
}

fn read_usage(conn: &Connection, profile_id: &str, trae_sync_error: bool) -> Result<CreditUsage, String> {
  let qoder: Option<String> = conn
    .query_row(
      "SELECT data FROM agent_qoder_credit_snapshot WHERE profile_id=?1",
      [&profile_id],
      |row| row.get(0),
    )
    .optional()
    .map_err(|e| e.to_string())?;
  let qoder = qoder
    .map(|raw| serde_json::from_str(&raw))
    .transpose()
    .map_err(|e| e.to_string())?;
  let balance: Option<(i64, i64, String)> = conn
    .query_row(
      "SELECT available_minor, observed_at, source FROM agent_trae_balance_snapshot WHERE profile_id=?1",
      [&profile_id],
      |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
    )
    .optional()
    .map_err(|e| e.to_string())?;
  let balance = balance.map(|(available_minor, observed_at, source)| TraeBalance {
    available_minor,
    observed_at,
    source,
  });
  let (used_minor, records, first_day, last_day, last_imported_at): (i64, i64, Option<String>, Option<String>, Option<i64>) = conn
    .query_row(
      "SELECT coalesce(sum(amount_minor),0), count(*), min(day), max(day),
              (SELECT max(imported_at) FROM agent_trae_credit_exports WHERE profile_id=?1 AND imported_at > 0)
       FROM agent_trae_credit_events WHERE profile_id=?1",
      [&profile_id],
      |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?)),
    )
    .map_err(|e| e.to_string())?;
  let last_synced_at = [
    last_imported_at,
    balance.as_ref().map(|b| b.observed_at),
  ]
  .into_iter()
  .flatten()
  .max();
  let (minimax_used_minor,minimax_granted_minor,minimax_remaining_minor,minimax_updated_at) =
    conn.query_row("SELECT SUM(used),
      CASE WHEN COUNT(amount)=COUNT(*) THEN SUM(amount) END,
      CASE WHEN COUNT(amount)=COUNT(*) THEN SUM(CASE WHEN expires>?2 THEN MAX(0,amount-used) ELSE 0 END) END,
      MAX(updated_at) FROM agent_minimax_grants WHERE profile_id=?1",
      params![profile_id,now_ms()], |row| Ok((row.get(0)?,row.get(1)?,row.get(2)?,row.get(3)?)))
      .map_err(|e| e.to_string())?;
  Ok(CreditUsage {
    minimax_used_minor,
    minimax_granted_minor,
    minimax_remaining_minor,
    minimax_updated_at,
    qoder,
    trae: TraeCredits {
      used_minor,
      records,
      first_day,
      last_day,
      balance,
      last_synced_at,
    },
    trae_sync_error,
  })
}

#[tauri::command]
pub async fn agent_credit_usage(
  include_download: Option<bool>,
  app: AppHandle,
  profile_id: String,
  state: tauri::State<'_, crate::travel_db::TravelSessionState>,
) -> Result<CreditUsage, String> {
  let profile_id = state
    .require_authorized_profile(&profile_id)
    .await
    .map_err(|reason| format!("账号归属校验失败：{reason}"))?;
  let repo = AgentWorkbenchRepository::open_for_app(&app)?;
  let mut conn = repo.open_connection()?;
  let mut scan = scan_trae_exports(&repo, &mut conn, &profile_id);
  if include_download == Some(true)
    && let Some(path) = app.path().download_dir().ok().and_then(|dir| latest_trae_download(&dir))
    && scan_trae_export(&mut conn, &profile_id, path).is_err() {
    scan.failed = true;
  }
  if let Some(snapshot) = latest_qoder_snapshot() {
    save_qoder_snapshot(&conn, &profile_id, &snapshot)?;
  }
  scan_minimax(&conn, &profile_id)?;
  read_usage(&conn, &profile_id, scan.failed)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TraeSyncOutcome {
  imported: usize,
  balance_updated: bool,
  message: Option<String>,
  usage: CreditUsage,
}

#[tauri::command]
pub async fn agent_credit_import_trae_csv(
  app: AppHandle,
  profile_id: String,
  bytes: Vec<u8>,
  state: tauri::State<'_, crate::travel_db::TravelSessionState>,
) -> Result<TraeSyncOutcome, String> {
  let profile_id = state
    .require_authorized_profile(&profile_id)
    .await
    .map_err(|reason| format!("账号归属校验失败：{reason}"))?;
  let repo = AgentWorkbenchRepository::open_for_app(&app)?;
  let mut conn = repo.open_connection()?;
  let imported = import_trae_export(&mut conn, &profile_id, &bytes)?;
  Ok(TraeSyncOutcome {
    imported,
    balance_updated: false,
    message: (imported == 0).then(|| "暂无新明细".into()),
    usage: read_usage(&conn, &profile_id, false)?,
  })
}

#[tauri::command]
pub async fn agent_credit_set_trae_balance(
  app: AppHandle,
  profile_id: String,
  available_minor: i64,
  state: tauri::State<'_, crate::travel_db::TravelSessionState>,
) -> Result<CreditUsage, String> {
  let profile_id = state
    .require_authorized_profile(&profile_id)
    .await
    .map_err(|reason| format!("账号归属校验失败：{reason}"))?;
  if available_minor < 0 {
    return Err("可用余额不能为负数".into());
  }
  let repo = AgentWorkbenchRepository::open_for_app(&app)?;
  let conn = repo.open_connection()?;
  conn.execute(
    "INSERT INTO agent_trae_balance_snapshot (profile_id, observed_at, available_minor, source) VALUES (?1, ?2, ?3, 'user_confirmed')
     ON CONFLICT(profile_id) DO UPDATE SET observed_at=excluded.observed_at, available_minor=excluded.available_minor, source=excluded.source",
    params![profile_id, now_ms(), available_minor],
  ).map_err(|e| format!("写入可用余额快照失败：{e}"))?;
  read_usage(&conn, &profile_id, false)
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn minimax_ignores_incomplete_cache_entries() {
    let bytes = br#"junk{"details":[{"credit_type":2,"granted_amount":"400.00","consumed_amount":"9.33","granted_at_ms":1,"expire_at_ms":2}],"base_resp":{"status_code":0}}{"details":["#;
    assert_eq!(minimax_grants(bytes), vec![(2,1,2,933,40000)]);
  }

  #[test]
  #[ignore = "reads real client exports and quota logs from the local Windows account"]
  fn installed_clients_credit_sources() {
    let export_dir = std::env::var_os("PH_TRAE_ACCEPTANCE_EXPORT_DIR")
      .map(PathBuf::from)
      .expect("provide the official TRAE Work export directory");
    let mut conn = Connection::open_in_memory().unwrap();
    conn.execute_batch(include_str!("../migrations/agent_workbench/0008_agent_credits.sql")).unwrap();
    conn.execute_batch(include_str!("../migrations/agent_workbench/0009_trae_credit_exports.sql")).unwrap();
    conn.execute_batch(include_str!("../migrations/agent_workbench/0010_credit_balance.sql")).unwrap();
    let mut csv_count = 0;
    let mut new_entries = 0;
    for entry in std::fs::read_dir(export_dir).unwrap().flatten() {
      let path = entry.path();
      if !path.is_file() || !path.extension().is_some_and(|extension| extension.eq_ignore_ascii_case("csv")) {
        continue;
      }
      let bytes = std::fs::read(path).unwrap();
      csv_count += 1;
      new_entries += import_trae_export(&mut conn, "local-acceptance", &bytes).unwrap();
      assert_eq!(import_trae_export(&mut conn, "local-acceptance", &bytes).unwrap(), 0);
    }
    assert!(csv_count > 0, "no official TRAE Work export was found");
    assert!(new_entries > 0, "the supplied exports did not yield any credit records");

    let snapshot = latest_qoder_snapshot().expect("no credit snapshot in official Qoder logs");
    assert!(snapshot.observed_at > 0);
    if let Ok(expected) = std::env::var("PH_QODER_ACCEPTANCE_MIN_TIMESTAMP") {
      assert!(snapshot.observed_at >= expected.parse::<i64>().unwrap(), "Qoder refresh result was not imported");
    }
    assert!(save_qoder_snapshot(&conn, "local-acceptance", &snapshot).unwrap());
    assert!(!save_qoder_snapshot(&conn, "local-acceptance", &snapshot).unwrap());
    println!("TRAE exports parsed: {csv_count}; unique credit records: {new_entries}; official Qoder quota snapshot accepted");
  }

  #[test]
  fn credit_import_is_idempotent_and_keeps_identical_entries() {
    let mut conn = Connection::open_in_memory().unwrap();
    conn.execute_batch(include_str!("../migrations/agent_workbench/0008_agent_credits.sql")).unwrap();
    conn.execute_batch(include_str!("../migrations/agent_workbench/0009_trae_credit_exports.sql")).unwrap();
    conn.execute_batch(include_str!("../migrations/agent_workbench/0010_credit_balance.sql")).unwrap();
    let header = "时间,使用记录,模型名称,积分消耗来源,积分消耗\n";
    let item = "2026/11/23 14:22,标题,Flash,TRAE,6.03\n";
    let report = format!("\u{feff}{header}{item}{item}");
    assert_eq!(import_trae(&mut conn, "p", report.as_bytes()).unwrap(), 2);
    assert_eq!(import_trae(&mut conn, "p", report.as_bytes()).unwrap(), 0);
    let total: i64 = conn.query_row("SELECT sum(amount_minor) FROM agent_trae_credit_events", [], |row| row.get(0)).unwrap();
    assert_eq!(total, 1206);
  }

  #[test]
  fn trae_overlapping_export_only_counts_new_same_day_entries_once() {
    let mut conn = Connection::open_in_memory().unwrap();
    conn.execute_batch(include_str!("../migrations/agent_workbench/0008_agent_credits.sql")).unwrap();
    conn.execute_batch(include_str!("../migrations/agent_workbench/0009_trae_credit_exports.sql")).unwrap();
    conn.execute_batch(include_str!("../migrations/agent_workbench/0010_credit_balance.sql")).unwrap();
    let header = "时间,使用记录,模型名称,积分消耗来源,积分消耗\n";
    let day1 = format!(
      "\u{feff}{header}2026/11/23 10:00,早间提问,Flash,TRAE,1.00\n2026/11/23 11:00,午间提问,Flash,TRAE,2.00\n"
    );
    assert_eq!(import_trae(&mut conn, "p", day1.as_bytes()).unwrap(), 2);
    // 第二次导出范围与上次重叠（含已入账明细），并补充同日稍后新增的一笔
    let day1_later = format!(
      "\u{feff}{header}2026/11/23 10:00,早间提问,Flash,TRAE,1.00\n2026/11/23 11:00,午间提问,Flash,TRAE,2.00\n2026/11/23 15:00,傍晚提问,Flash,TRAE,4.50\n"
    );
    assert_eq!(import_trae(&mut conn, "p", day1_later.as_bytes()).unwrap(), 1, "重叠明细不得重复计数，新增明细必须入账");
    let (total, count): (i64, i64) = conn.query_row(
      "SELECT sum(amount_minor), count(*) FROM agent_trae_credit_events",
      [],
      |row| Ok((row.get(0)?, row.get(1)?)),
    ).unwrap();
    assert_eq!(total, 750);
    assert_eq!(count, 3);
  }

  #[test]
  fn trae_export_balance_column_writes_snapshot() {
    let mut conn = Connection::open_in_memory().unwrap();
    conn.execute_batch(include_str!("../migrations/agent_workbench/0008_agent_credits.sql")).unwrap();
    conn.execute_batch(include_str!("../migrations/agent_workbench/0009_trae_credit_exports.sql")).unwrap();
    conn.execute_batch(include_str!("../migrations/agent_workbench/0010_credit_balance.sql")).unwrap();
    let report = "\u{feff}时间,使用记录,模型名称,积分消耗来源,积分消耗,当前总可用积分\n2026/11/23 14:22,标题,Flash,TRAE,6.03,1993.97\n";
    assert_eq!(import_trae(&mut conn, "p", report.as_bytes()).unwrap(), 1);
    let (available, source): (i64, String) = conn.query_row(
      "SELECT available_minor, source FROM agent_trae_balance_snapshot WHERE profile_id='p'",
      [],
      |row| Ok((row.get(0)?, row.get(1)?)),
    ).unwrap();
    assert_eq!(available, 199_397);
    assert_eq!(source, "export_csv");
  }

  #[test]
  fn credit_snapshot_uses_actual_balance_and_excludes_enterprise_quota() {
    let line = r#"[2026-11-23T06:19:00.287Z] 用量响应摘要 {"operation":"account.getQuotaUsage","status":200,"qoderUsage":{"usageType":"credits","userQuota":{"used":26,"total":300,"remaining":274},"addOnQuota":{"used":0,"total":100,"remaining":100}},"enterpriseUsage":{"used":500}}"#;
    let snapshot = qoder_snapshot(line).unwrap();
    assert_eq!((snapshot.used, snapshot.total, snapshot.remaining), (26.0, 400.0, 374.0));
    assert!(qoder_snapshot(&line.replace("\"credits\"", "\"tokens\"")).is_none());
  }

  #[test]
  fn qoder_snapshot_time_ordering_keeps_latest() {
    let older = r#"[2026-11-23T06:19:00.287Z] 用量响应摘要 {"operation":"account.getQuotaUsage","status":200,"qoderUsage":{"usageType":"credits","userQuota":{"used":26,"total":300,"remaining":274}}}"#;
    let newer = r#"[2026-11-23T07:00:00.000Z] 用量响应摘要 {"operation":"account.getQuotaUsage","status":200,"qoderUsage":{"usageType":"credits","userQuota":{"used":26,"total":300,"remaining":274}}}"#;
    let a = qoder_snapshot(older).unwrap();
    let b = qoder_snapshot(newer).unwrap();
    assert!(b.observed_at > a.observed_at, "即使额度数字相同，新快照时间也必须更新");
  }
}
