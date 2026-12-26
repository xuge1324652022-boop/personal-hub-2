//! 平台积分与模型 Token 用量分账存储，支持后台只读扫描与主动静默同步。
use super::credit_runner;
use super::*;
use crate::lock_unpoisoned;
use chrono::{DateTime, Local, NaiveDate, NaiveDateTime, TimeZone};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::io::{Cursor, Read, Seek, SeekFrom};
use std::sync::OnceLock;
use std::time::{Duration, SystemTime};

#[derive(Clone, Copy, PartialEq, Eq)]
struct FileVersion {
  modified: SystemTime,
  len: u64,
}

impl FileVersion {
  fn read(file: &std::fs::File) -> Option<Self> {
    let metadata = file.metadata().ok()?;
    Some(Self {
      modified: metadata.modified().ok()?,
      len: metadata.len(),
    })
  }

  fn read_path(path: &Path) -> Option<Self> {
    let metadata = std::fs::metadata(path).ok()?;
    Some(Self {
      modified: metadata.modified().ok()?,
      len: metadata.len(),
    })
  }
}

#[derive(Clone, PartialEq, Eq)]
struct MiniMaxCacheFingerprint {
  fixed: [Option<FileVersion>; 5], // index, data_0..=data_3
  external_count: usize,
  external_total_len: u64,
  external_max_modified: Option<SystemTime>,
}

#[derive(Clone, Default)]
struct MiniMaxParsedCache {
  responses: Vec<MiniMaxCreditResponse>,
  signin_claimed_at: Option<i64>,
  signin_points: Option<i64>,
  truncated: bool,
  read_error: bool,
}

#[derive(Clone)]
struct MiniMaxCreditResponse {
  observed_at: Option<i64>,
  grants: Vec<(i64, i64, i64, i64, i64)>, // (kind, granted, expires, used, limit)
}

type QoderLogCache = HashMap<PathBuf, (FileVersion, Option<QoderCredits>)>;
type TraeExportCache = HashMap<(PathBuf, String), FileVersion>;
type MiniMaxParsedCacheMap = HashMap<PathBuf, (MiniMaxCacheFingerprint, MiniMaxParsedCache)>;

static QODER_LOG_CACHE: OnceLock<Mutex<QoderLogCache>> = OnceLock::new();
static TRAE_EXPORT_CACHE: OnceLock<Mutex<TraeExportCache>> = OnceLock::new();
static MINIMAX_CACHE: OnceLock<Mutex<MiniMaxParsedCacheMap>> = OnceLock::new();
static CREDIT_SYNC_LOCK: OnceLock<tokio::sync::Mutex<()>> = OnceLock::new();

const MAX_EXPORT_BYTES: usize = 8 * 1024 * 1024;
const MAX_CACHE_FILE_BYTES: u64 = 64 * 1024 * 1024;
const MAX_BLOCK_KEY_BYTES: usize = 8 * 1024;
const MAX_BLOCK_HEADER_BYTES: usize = 64 * 1024;
const MAX_BLOCK_BODY_BYTES: usize = 4 * 1024 * 1024;
const MAX_DECOMPRESSED_BYTES: usize = 8 * 1024 * 1024;
const BLOCKFILE_HEADER_BYTES: usize = 8192;
const BLOCKFILE_MAGIC: u32 = 0xc104_cac3;
const STALE_THRESHOLD_MS: i64 = 24 * 60 * 60 * 1000;
const DAY_MS: i64 = 24 * 60 * 60 * 1000;
/// 过滤远超常规有效期的哨兵到期时间（10 年），避免将“永不过期”批次误报为即将过期。
const MAX_EXPIRY_HORIZON_MS: i64 = 3650 * DAY_MS;
const QODER_BG_TIMEOUT: Duration = Duration::from_secs(20);
const QODER_BG_POLL_INTERVAL: Duration = Duration::from_millis(500);
const QODER_BG_FLUSH_WAIT: Duration = Duration::from_millis(300);

/// MiniMax 桌面端自 2026-12 起由 agent.minimax.cn 迁移到 code.minimax.cn，新旧域名的缓存都需识别。
const MINIMAX_API_HOSTS: &[&str] = &["agent.minimax.cn", "code.minimax.cn"];
const MINIMAX_CREDIT_DETAILS_PATH: &str = "/minimax-cloud/api/v1/credit/details";
const MINIMAX_SIGNIN_STATUS_PATH: &str = "/minimax-cloud/api/v1/signin/status";

/// 判断 Chromium 缓存键是否指向官方域名下的指定接口（路径后只允许查询串或结束）。
fn minimax_cache_key_matches(key: &str, path: &str) -> bool {
  MINIMAX_API_HOSTS.iter().any(|host| {
    let url = format!("https://{host}{path}");
    key.match_indices(&url).any(|(start, _)| {
      let before_ok = start == 0 || key.as_bytes()[start - 1] == b'/';
      let after_ok = matches!(key.as_bytes().get(start + url.len()), None | Some(b'?') | Some(b'#'));
      before_ok && after_ok
    })
  })
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QoderCredits {
  used: f64,
  total: f64,
  remaining: f64,
  observed_at: i64,
  /// 账号当前没有生效的额度包（如体验额度到期后服务端返回 0/0/0）。
  #[serde(default, skip_serializing_if = "std::ops::Not::not")]
  plan_inactive: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TraeBalance {
  pub available_minor: i64,
  pub observed_at: i64,
  pub source: String,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct MiniMaxExpiry {
  pub expires_at: i64,
  pub remaining_minor: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TraeCredits {
  used_minor: i64,
  records: i64,
  first_day: Option<String>,
  last_day: Option<String>,
  balance: Option<TraeBalance>,
  last_synced_at: Option<i64>,
  recent_7d_used_minor: i64,
  recent_30d_used_minor: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlatformSyncStatus {
  /// "updated" | "unchanged" | "stale" | "already_running" | "missing" | "error"
  pub status: String,
  pub source_observed_at: Option<i64>,
  pub checked_at: i64,
  pub detail: String,
  pub hint: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CreditPlatformStatuses {
  pub trae: PlatformSyncStatus,
  pub qoder: PlatformSyncStatus,
  pub minimax: PlatformSyncStatus,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CreditUsage {
  minimax_used_minor: Option<i64>,
  minimax_granted_minor: Option<i64>,
  minimax_remaining_minor: Option<i64>,
  minimax_next_expiry: Option<MiniMaxExpiry>,
  minimax_updated_at: Option<i64>,
  minimax_observed_at: Option<i64>,
  qoder: Option<QoderCredits>,
  trae: TraeCredits,
  trae_sync_error: bool,
  checked_at: i64,
  platforms: CreditPlatformStatuses,
}

fn format_local_short(ms: i64) -> String {
  DateTime::from_timestamp_millis(ms)
    .map(|dt| dt.with_timezone(&Local).format("%m/%d %H:%M").to_string())
    .unwrap_or_else(|| "未知时间".into())
}

fn local_naive_to_utc_ms(naive: NaiveDateTime) -> i64 {
  Local
    .from_local_datetime(&naive)
    .earliest()
    .or_else(|| Local.from_local_datetime(&naive).latest())
    .map(|dt| dt.timestamp_millis())
    .unwrap_or_else(|| naive.and_utc().timestamp_millis())
}

// ==========================================
// Qoder 日志扫描与后台静默刷新
// ==========================================

fn qoder_log_dir() -> Option<PathBuf> {
  if cfg!(any(test, debug_assertions))
    && let Ok(custom) = std::env::var("PH_QODER_LOG_DIR")
  {
    let trimmed = custom.trim();
    if !trimmed.is_empty() {
      return Some(PathBuf::from(trimmed));
    }
  }
  installation::env_dir("APPDATA").map(|dir| dir.join("com.qoder.app.stable/logs"))
}

fn qoder_snapshot(line: &str) -> Option<QoderCredits> {
  // 兼容不同客户端语言版本，不再硬依赖中文「用量响应摘要」。
  if !line.contains("account.getQuotaUsage") || !line.contains("qoderUsage") {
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
  // 新版客户端在没有附加额度包时写入字符串 "missing"，只有对象才计入。
  let add_on = usage.get("addOnQuota").filter(|quota| quota.is_object());
  let amount = |field| {
    let extra = match add_on {
      Some(quota) => read(quota, field)?,
      None => 0.0,
    };
    Some(read(plan, field)? + extra)
  };
  let total = amount("total")?;
  let user_type_invalid = usage.get("userType").and_then(Value::as_str) == Some("invalid");
  Some(QoderCredits {
    used: amount("used")?,
    total,
    remaining: amount("remaining")?,
    observed_at,
    plan_inactive: user_type_invalid || total <= 0.0,
  })
}

#[derive(Default)]
struct QoderScanOutcome {
  snapshot: Option<QoderCredits>,
  log_dir_exists: bool,
  unreadable_files: usize,
  read_error: Option<String>,
}

fn read_qoder_log_file(
  path: &Path,
  cache: &mut QoderLogCache,
  retained: &mut QoderLogCache,
) -> Result<Option<QoderCredits>, std::io::ErrorKind> {
  let file = std::fs::File::open(path).map_err(|err| err.kind())?;
  let version = FileVersion::read(&file);
  let snapshot = match (version, cache.remove(path)) {
    (Some(current), Some((previous, snapshot))) if current == previous => snapshot,
    _ => BufReader::new(file)
      .lines()
      .map_while(Result::ok)
      .filter_map(|line| qoder_snapshot(&line))
      .max_by_key(|snapshot| snapshot.observed_at),
  };
  if let Some(version) = version {
    retained.insert(path.to_path_buf(), (version, snapshot.clone()));
  }
  Ok(snapshot)
}

fn scan_qoder_logs_in(root: &Path, cache: &mut QoderLogCache) -> QoderScanOutcome {
  let entries = match std::fs::read_dir(root) {
    Ok(entries) => entries,
    Err(err) if err.kind() == std::io::ErrorKind::NotFound => return QoderScanOutcome::default(),
    Err(err) => {
      return QoderScanOutcome {
        read_error: Some(format!("无法读取 Qoder 日志目录：{err}")),
        ..Default::default()
      };
    }
  };
  let mut retained = HashMap::new();
  let mut latest: Option<QoderCredits> = None;
  let mut unreadable_files = 0usize;
  let mut consider = |snapshot: Option<QoderCredits>| {
    if let Some(snapshot) = snapshot
      && latest
        .as_ref()
        .is_none_or(|last| snapshot.observed_at > last.observed_at)
    {
      latest = Some(snapshot);
    }
  };
  for entry in entries.flatten() {
    let dir = entry.path();
    let mut main_has_snapshot = false;
    match read_qoder_log_file(&dir.join("main.log"), cache, &mut retained) {
      Ok(snapshot) => {
        main_has_snapshot = snapshot.is_some();
        consider(snapshot);
      }
      Err(std::io::ErrorKind::NotFound) => {}
      Err(_) => unreadable_files += 1,
    }
    // 兜底读取 renderer.log：若新版或特定场景下快照仅写入渲染进程日志，也能按最新时间戳拾取。
    // 仅当同目录 main.log 未读出快照时，才将 renderer.log 的读取失败计入提示，避免锁文件误报。
    match read_qoder_log_file(&dir.join("renderer.log"), cache, &mut retained) {
      Ok(snapshot) => consider(snapshot),
      Err(std::io::ErrorKind::NotFound) => {}
      Err(_) if !main_has_snapshot => unreadable_files += 1,
      Err(_) => {}
    }
  }
  *cache = retained;
  QoderScanOutcome {
    snapshot: latest,
    log_dir_exists: true,
    unreadable_files,
    read_error: None,
  }
}

fn scan_qoder_logs() -> QoderScanOutcome {
  let Some(root) = qoder_log_dir() else {
    return QoderScanOutcome::default();
  };
  let mut cache = lock_unpoisoned(QODER_LOG_CACHE.get_or_init(Default::default));
  scan_qoder_logs_in(&root, &mut cache)
}

fn read_stored_qoder_snapshot(conn: &Connection, profile_id: &str) -> Result<Option<QoderCredits>, String> {
  let raw: Option<String> = conn
    .query_row(
      "SELECT data FROM agent_qoder_credit_snapshot WHERE profile_id=?1",
      [profile_id],
      |row| row.get(0),
    )
    .optional()
    .map_err(|e| e.to_string())?;
  raw
    .map(|text| serde_json::from_str(&text))
    .transpose()
    .map_err(|e| e.to_string())
}

fn save_qoder_snapshot(conn: &Connection, profile_id: &str, snapshot: &QoderCredits) -> Result<bool, String> {
  let mut stored = snapshot.clone();
  // 额度包失效后服务端只返回 0/0/0：保留历史已用数值，仅推进观测时间并标记失效。
  if snapshot.plan_inactive && snapshot.total <= 0.0 && snapshot.used <= 0.0
    && let Some(previous) = read_stored_qoder_snapshot(conn, profile_id).ok().flatten()
    && (previous.total > 0.0 || previous.used > 0.0)
  {
    stored.used = previous.used;
    stored.total = previous.total;
    stored.remaining = previous.remaining;
  }
  let snapshot = &stored;
  let raw = serde_json::to_string(snapshot).map_err(|e| e.to_string())?;
  conn
    .execute(
      "INSERT INTO agent_qoder_credit_snapshot (profile_id, observed_at, data) VALUES (?1, ?2, ?3)
       ON CONFLICT(profile_id) DO UPDATE SET observed_at=excluded.observed_at, data=excluded.data
       WHERE excluded.observed_at > agent_qoder_credit_snapshot.observed_at",
      params![profile_id, snapshot.observed_at, raw],
    )
    .map(|changed| changed != 0)
    .map_err(|e| e.to_string())
}

fn build_qoder_passive_status(
  scan: &QoderScanOutcome,
  stored: Option<&QoderCredits>,
  updated: bool,
  checked_at: i64,
) -> PlatformSyncStatus {
  let stored_observed_at = stored.map(|q| q.observed_at);
  if let Some(err) = &scan.read_error {
    return PlatformSyncStatus {
      status: "error".into(),
      source_observed_at: stored_observed_at,
      checked_at,
      detail: err.clone(),
      hint: Some("请检查本机 Qoder 日志目录权限".into()),
    };
  }
  if updated {
    return PlatformSyncStatus {
      status: "updated".into(),
      source_observed_at: stored_observed_at,
      checked_at,
      detail: "已从本机日志更新额度快照".into(),
      hint: None,
    };
  }
  let Some(observed_at) = stored_observed_at else {
    return PlatformSyncStatus {
      status: "missing".into(),
      source_observed_at: None,
      checked_at,
      detail: if scan.log_dir_exists {
        "本机日志中暂未找到额度快照".into()
      } else {
        "未检测到 Qoder 日志目录".into()
      },
      hint: Some("请登录 Qoder 后同步。".into()),
    };
  };
  let stale = checked_at.saturating_sub(observed_at) > STALE_THRESHOLD_MS;
  PlatformSyncStatus {
    status: if stale { "stale" } else { "unchanged" }.into(),
    source_observed_at: Some(observed_at),
    checked_at,
    detail: if stale {
      format!("快照停留在 {}", format_local_short(observed_at))
    } else {
      "本机日志无更新快照".into()
    },
    hint: if scan.unreadable_files > 0 {
      Some(format!("有 {} 个日志文件暂时无法读取", scan.unreadable_files))
    } else if stale {
      Some("点击「同步平台积分」刷新。".into())
    } else {
      None
    },
  }
}

#[cfg(windows)]
fn refresh_qoder_on_hidden_desktop(
  exe: &Path,
  before_observed_at: Option<i64>,
) -> Result<(QoderScanOutcome, bool, bool, u32, Option<u32>), String> {
  let mut proc = credit_runner::HiddenDesktopProcess::spawn(exe)?;
  let deadline = std::time::Instant::now() + QODER_BG_TIMEOUT;
  let mut latest_scan;
  let mut exited_early = false;
  let mut early_exit_code = None;
  loop {
    std::thread::sleep(QODER_BG_POLL_INTERVAL);
    latest_scan = scan_qoder_logs();
    let got_newer = latest_scan
      .snapshot
      .as_ref()
      .is_some_and(|snap| before_observed_at.is_none_or(|prev| snap.observed_at > prev));
    if got_newer {
      std::thread::sleep(QODER_BG_FLUSH_WAIT);
      let flushed = scan_qoder_logs();
      if flushed.snapshot.is_some() {
        latest_scan = flushed;
      }
      break;
    }
    if !proc.is_alive() {
      exited_early = true;
      early_exit_code = proc.exit_code();
      latest_scan = scan_qoder_logs();
      break;
    }
    if std::time::Instant::now() >= deadline {
      break;
    }
  }
  let report = proc.shutdown();
  // 给 Windows 进程表短暂回收时间，避免刚终止的瞬态进程条目触发误报。
  let exited_globally = credit_runner::wait_until_executable_exited(exe, Duration::from_secs(2));
  let remaining = if !exited_globally {
    report.remaining_processes.max(1)
  } else {
    report.remaining_processes
  };
  Ok((latest_scan, report.clean_exit && exited_globally, exited_early, remaining, early_exit_code))
}

fn sync_qoder_active(conn: &Connection, profile_id: &str) -> Result<PlatformSyncStatus, String> {
  let initial_scan = scan_qoder_logs();
  let mut updated_from_existing = false;
  if let Some(snapshot) = &initial_scan.snapshot {
    updated_from_existing = save_qoder_snapshot(conn, profile_id, snapshot)?;
  }
  let before_snapshot = read_stored_qoder_snapshot(conn, profile_id)?;
  let before_observed_at = before_snapshot.as_ref().map(|q| q.observed_at);
  let checked_at = now_ms();

  if let Some(err) = initial_scan.read_error {
    return Ok(PlatformSyncStatus {
      status: "error".into(),
      source_observed_at: before_observed_at,
      checked_at,
      detail: err,
      hint: Some("请检查本机 Qoder 日志目录权限".into()),
    });
  }

  let exe = match super::resolve_signed_agent_executable("qoder") {
    Ok(path) => path,
    Err(reason) => {
      return Ok(PlatformSyncStatus {
        status: if before_observed_at.is_some() { "error" } else { "missing" }.into(),
        source_observed_at: before_observed_at,
        checked_at,
        detail: if updated_from_existing {
          format!("已读取本地新快照，但无法后台启动 Qoder：{reason}")
        } else {
          reason
        },
        hint: Some("请确认已安装官方签名版 Qoder 客户端".into()),
      });
    }
  };

  let running = match credit_runner::is_executable_running(&exe) {
    Ok(flag) => flag,
    Err(err) => {
      return Ok(PlatformSyncStatus {
        status: "error".into(),
        source_observed_at: before_observed_at,
        checked_at,
        detail: err,
        hint: Some("为保护当前会话，未自动启动或关闭 Qoder".into()),
      });
    }
  };

  if running {
    return Ok(PlatformSyncStatus {
      status: if updated_from_existing {
        "updated"
      } else {
        "already_running"
      }
      .into(),
      source_observed_at: before_observed_at,
      checked_at,
      detail: if updated_from_existing {
        "Qoder 正在运行，已读取最新日志并更新快照".into()
      } else {
        "Qoder 正在运行，未重复后台启动或关闭".into()
      },
      hint: if updated_from_existing {
        None
      } else {
        Some("请在 Qoder 查看用量后重试".into())
      },
    });
  }

  #[cfg(windows)]
  {
    match refresh_qoder_on_hidden_desktop(&exe, before_observed_at) {
      Ok((scan, clean_exit, exited_early, remaining, exit_code)) => {
        let mut updated_bg = false;
        if let Some(snapshot) = &scan.snapshot {
          updated_bg = save_qoder_snapshot(conn, profile_id, snapshot)?;
        }
        let after_snapshot = read_stored_qoder_snapshot(conn, profile_id)?;
        let after_observed_at = after_snapshot.as_ref().map(|q| q.observed_at);
        let done_at = now_ms();
        let cleanup_hint = (!clean_exit).then(|| {
          format!("检测到仍有约 {remaining} 个 Qoder 后台进程未退出，请在任务管理器确认")
        });
        if updated_bg || updated_from_existing {
          Ok(PlatformSyncStatus {
            status: "updated".into(),
            source_observed_at: after_observed_at,
            checked_at: done_at,
            detail: if clean_exit {
              "Qoder 已刷新并关闭".into()
            } else {
              "已刷新 Qoder 快照，但后台进程未完全退出".into()
            },
            hint: cleanup_hint,
          })
        } else {
          let detail = if exited_early {
            match exit_code {
              Some(code) => format!("已在后台启动 Qoder，但客户端提前退出（0x{code:08x}）且未写入新额度快照"),
              None => "已在后台启动 Qoder，但客户端提前退出且未写入新额度快照".into(),
            }
          } else if clean_exit {
            "已在后台启动并关闭 Qoder，但 20 秒内未取得新额度快照".into()
          } else {
            "后台刷新 Qoder 超时，且仍有进程未完全退出".into()
          };
          Ok(PlatformSyncStatus {
            status: if clean_exit && !exited_early { "unchanged" } else { "error" }.into(),
            source_observed_at: after_observed_at,
            checked_at: done_at,
            detail,
            hint: cleanup_hint.or_else(|| Some("请确认网络正常且已在 Qoder 中保持登录状态".into())),
          })
        }
      }
      Err(err) => Ok(PlatformSyncStatus {
        status: "error".into(),
        source_observed_at: before_observed_at,
        checked_at: now_ms(),
        detail: err,
        hint: Some("本次未改变现有快照，可稍后重试或手动打开 Qoder".into()),
      }),
    }
  }

  #[cfg(not(windows))]
  {
    Ok(build_qoder_passive_status(
      &initial_scan,
      before_snapshot.as_ref(),
      updated_from_existing,
      checked_at,
    ))
  }
}

// ==========================================
// TRAE Work CN CSV 解析与扫描
// ==========================================

fn parse_credit_minor(raw: &str) -> Option<i64> {
  let raw = raw.trim();
  let (whole, fraction) = raw.split_once('.').unwrap_or((raw, ""));
  if whole.is_empty()
    || fraction.len() > 2
    || !whole.bytes().chain(fraction.bytes()).all(|b| b.is_ascii_digit())
  {
    return None;
  }
  let fraction = match fraction.len() {
    0 => 0,
    1 => fraction.parse::<i64>().ok()? * 10,
    _ => fraction.parse().ok()?,
  };
  whole.parse::<i64>().ok()?.checked_mul(100)?.checked_add(fraction)
}

fn parse_trae_timestamp(raw: &str) -> Option<NaiveDateTime> {
  let trimmed = raw.trim();
  for fmt in [
    "%Y/%m/%d %H:%M:%S",
    "%Y/%m/%d %H:%M",
    "%Y-%m-%d %H:%M:%S",
    "%Y-%m-%d %H:%M",
  ] {
    if let Ok(dt) = NaiveDateTime::parse_from_str(trimmed, fmt) {
      return Some(dt);
    }
  }
  None
}

fn find_balance_column(header: &csv::StringRecord) -> Option<usize> {
  header.iter().position(|name| {
    let name = name.trim_start_matches('\u{feff}').trim();
    ["当前总可用积分", "可用余额", "剩余积分", "总可用积分"].contains(&name)
  })
}

fn import_trae(conn: &mut Connection, profile: &str, csv: &[u8]) -> Result<(usize, bool), String> {
  if csv.len() > MAX_EXPORT_BYTES {
    return Err("TRAE 导出文件应小于 8 MB".into());
  }
  let mut reader = csv::ReaderBuilder::new().trim(csv::Trim::All).from_reader(Cursor::new(csv));
  let header = reader
    .headers()
    .map_err(|e| format!("无法读取 CSV 表头：{e}"))?
    .clone();
  let column = |name: &str| {
    header
      .iter()
      .position(|item| item.trim_start_matches('\u{feff}') == name)
      .ok_or_else(|| format!("请使用 TRAE Work 的用量明细 CSV，缺少「{name}」列"))
  };
  let time = column("时间")?;
  let label = column("使用记录")?;
  let model = column("模型名称")?;
  let origin = column("积分消耗来源")?;
  let credits = column("积分消耗")?;
  let balance_col = find_balance_column(&header);
  let mut latest_balance: Option<(i64, i64)> = None; // (row_utc_ms, available_minor)
  let tx = conn.transaction().map_err(|e| e.to_string())?;
  let mut occurrences = HashMap::new();
  let mut imported = 0;
  for (line, row) in reader.records().enumerate() {
    let row = row.map_err(|e| format!("无法读取第 {} 行：{e}", line + 2))?;
    let get = |i| row.get(i).unwrap_or_default();
    let timestamp = parse_trae_timestamp(get(time))
      .ok_or_else(|| format!("第 {} 行的时间格式不受支持", line + 2))?;
    let minor = parse_credit_minor(get(credits))
      .ok_or_else(|| format!("第 {} 行的积分格式无效", line + 2))?;
    // 同一天后续新增的明细与原导出范围重叠时，只按内容身份去重，新明细照常入账。
    let identity = serde_json::json!([timestamp.to_string(), get(label), get(model), get(origin), minor]);
    let digest = format!("{:x}", Sha256::digest(identity.to_string().as_bytes()));
    let sequence = occurrences.entry(digest.clone()).or_insert(0u64);
    let id = format!("{digest}:{sequence}");
    *sequence += 1;
    imported += tx
      .execute(
        "INSERT OR IGNORE INTO agent_trae_credit_events (profile_id, id, day, amount_minor) VALUES (?1, ?2, ?3, ?4)",
        params![profile, id, timestamp.date().to_string(), minor],
      )
      .map_err(|e| e.to_string())?;
    if let Some(col) = balance_col {
      let raw = get(col);
      let cleaned = raw.replace([',', '，'], "");
      if !cleaned.trim().is_empty() {
        let available = parse_credit_minor(&cleaned)
          .ok_or_else(|| format!("第 {} 行的可用余额格式无效", line + 2))?;
        let row_ms = local_naive_to_utc_ms(timestamp);
        if latest_balance.is_none_or(|(prev_ms, _)| row_ms >= prev_ms) {
          latest_balance = Some((row_ms, available));
        }
      }
    }
  }
  let mut balance_updated = false;
  if let Some((observed_at, available_minor)) = latest_balance {
    let changed = tx
      .execute(
        "INSERT INTO agent_trae_balance_snapshot (profile_id, observed_at, available_minor, source) VALUES (?1, ?2, ?3, 'export_csv')
         ON CONFLICT(profile_id) DO UPDATE SET observed_at=excluded.observed_at, available_minor=excluded.available_minor, source=excluded.source
         WHERE excluded.observed_at >= agent_trae_balance_snapshot.observed_at
           AND (excluded.observed_at > agent_trae_balance_snapshot.observed_at OR excluded.available_minor != agent_trae_balance_snapshot.available_minor)",
        params![profile, observed_at, available_minor],
      )
      .map_err(|e| e.to_string())?;
    balance_updated = changed > 0;
  }
  tx.commit().map_err(|e| e.to_string())?;
  Ok((imported, balance_updated))
}

fn import_trae_export(conn: &mut Connection, profile: &str, bytes: &[u8]) -> Result<(usize, bool), String> {
  let digest = format!("{:x}", Sha256::digest(bytes));
  let seen: bool = conn
    .query_row(
      "SELECT EXISTS(SELECT 1 FROM agent_trae_credit_exports WHERE profile_id=?1 AND digest=?2)",
      params![profile, digest],
      |row| row.get(0),
    )
    .map_err(|e| e.to_string())?;
  if seen {
    return Ok((0, false));
  }
  let (imported, balance_updated) = import_trae(conn, profile, bytes)?;
  conn
    .execute(
      "INSERT OR IGNORE INTO agent_trae_credit_exports (profile_id, digest, imported_at) VALUES (?1, ?2, ?3)",
      params![profile, digest, now_ms()],
    )
    .map_err(|e| e.to_string())?;
  Ok((imported, balance_updated))
}

fn scan_trae_export(
  conn: &mut Connection,
  profile: &str,
  path: PathBuf,
) -> Result<(usize, bool), String> {
  let file = std::fs::File::open(&path).map_err(|e| e.to_string())?;
  let version = FileVersion::read(&file);
  let key = (path, profile.to_owned());
  {
    let cache = lock_unpoisoned(TRAE_EXPORT_CACHE.get_or_init(Default::default));
    if version.is_some() && cache.get(&key).copied() == version {
      return Ok((0, false));
    }
  }
  let mut bytes = Vec::new();
  file
    .take(MAX_EXPORT_BYTES as u64 + 1)
    .read_to_end(&mut bytes)
    .map_err(|e| e.to_string())?;
  let result = import_trae_export(conn, profile, &bytes)?;
  if let Some(version) = version {
    let mut cache = lock_unpoisoned(TRAE_EXPORT_CACHE.get_or_init(Default::default));
    cache.insert(key, version);
  }
  Ok(result)
}

#[derive(Default)]
struct TraeScanOutcome {
  failed: bool,
  imported: usize,
  balance_updated: bool,
  scanned_files: usize,
  errors: Vec<String>,
}

impl TraeScanOutcome {
  fn record_file(&mut self, path: &Path, result: Result<(usize, bool), String>) {
    self.scanned_files += 1;
    match result {
      Ok((imported, balance_updated)) => {
        self.imported += imported;
        self.balance_updated |= balance_updated;
      }
      Err(err) => {
        self.failed = true;
        if self.errors.len() < 3 {
          let name = path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("CSV");
          self.errors.push(format!("{name}：{err}"));
        }
      }
    }
  }
}

fn scan_trae_exports(
  repo: &AgentWorkbenchRepository,
  conn: &mut Connection,
  profile: &str,
) -> TraeScanOutcome {
  let mut outcome = TraeScanOutcome::default();
  let Some(parent) = repo.db_path.parent() else {
    return outcome;
  };
  let exports_dir = parent.join("trae-work-usage");
  let files = match std::fs::read_dir(&exports_dir) {
    Ok(files) => files,
    Err(error) => {
      if error.kind() != std::io::ErrorKind::NotFound {
        outcome.failed = true;
        outcome.errors.push(format!("无法读取导出目录：{error}"));
      }
      return outcome;
    }
  };
  let mut paths: Vec<PathBuf> = Vec::new();
  for entry in files {
    let Ok(entry) = entry else {
      outcome.failed = true;
      continue;
    };
    let path = entry.path();
    if !path.extension().is_some_and(|ext| ext.eq_ignore_ascii_case("csv"))
      || !super::is_non_reparse_file(&path)
    {
      continue;
    }
    paths.push(path);
  }
  paths.sort();
  for path in paths {
    let res = scan_trae_export(conn, profile, path.clone());
    outcome.record_file(&path, res);
  }
  outcome
}

fn all_trae_downloads(directory: &Path) -> Vec<PathBuf> {
  let Ok(entries) = std::fs::read_dir(directory) else {
    return Vec::new();
  };
  let mut matched: Vec<((NaiveDate, SystemTime), PathBuf)> = entries
    .flatten()
    .filter_map(|entry| {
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
      let path = entry.path();
      if start > end
        || start.format("%Y-%m-%d").to_string() != start_text
        || end.format("%Y-%m-%d").to_string() != end_text
        || !super::is_non_reparse_file(&path)
      {
        return None;
      }
      let metadata = entry.metadata().ok()?;
      if metadata.len() > MAX_EXPORT_BYTES as u64 {
        return None;
      }
      Some(((end, metadata.modified().ok()?), path))
    })
    .collect();
  // 按结束日期与修改时间升序导入，确保余额和明细按时间演进。
  matched.sort_by_key(|(key, _)| *key);
  matched.into_iter().map(|(_, path)| path).collect()
}

fn build_trae_status(
  scan: &TraeScanOutcome,
  trae: &TraeCredits,
  checked_at: i64,
  included_downloads: bool,
) -> PlatformSyncStatus {
  let source_observed_at = trae.last_synced_at.or_else(|| {
    trae
      .last_day
      .as_deref()
      .and_then(|d| NaiveDate::parse_from_str(d, "%Y-%m-%d").ok())
      .and_then(|d| d.and_hms_opt(0, 0, 0))
      .map(local_naive_to_utc_ms)
  });
  if scan.failed {
    return PlatformSyncStatus {
      status: "error".into(),
      source_observed_at,
      checked_at,
      detail: if scan.errors.is_empty() {
        "部分 TRAE 明细 CSV 读取失败，已保留历史数据".into()
      } else {
        format!("部分 CSV 读取失败：{}", scan.errors.join("；"))
      },
      hint: Some("请检查下载目录中的 usage_*.csv 格式或重新导出后手动导入".into()),
    };
  }
  if scan.imported > 0 || scan.balance_updated {
    let mut parts = Vec::new();
    if scan.imported > 0 {
      parts.push(format!("新增 {} 笔明细", scan.imported));
    }
    if scan.balance_updated {
      parts.push("可用余额已更新".into());
    }
    return PlatformSyncStatus {
      status: "updated".into(),
      source_observed_at,
      checked_at,
      detail: parts.join(" · "),
      hint: None,
    };
  }
  if trae.records == 0 && trae.balance.is_none() {
    return PlatformSyncStatus {
      status: "missing".into(),
      source_observed_at: None,
      checked_at,
      detail: "暂无 TRAE 积分明细或余额记录".into(),
      hint: Some("导入用量 CSV 或录入余额。".into()),
    };
  }
  let stale = source_observed_at.is_some_and(|ms| checked_at.saturating_sub(ms) > STALE_THRESHOLD_MS);
  PlatformSyncStatus {
    status: if stale { "stale" } else { "unchanged" }.into(),
    source_observed_at,
    checked_at,
    detail: if included_downloads {
      "暂无新 CSV".into()
    } else {
      "无新记录".into()
    },
    hint: stale.then(|| "导出 CSV 到下载目录。".into()),
  }
}

// ==========================================
// MiniMax Chromium Blockfile 缓存扫描
// ==========================================

fn minimax_cache_dir() -> Option<PathBuf> {
  if cfg!(any(test, debug_assertions))
    && let Ok(custom) = std::env::var("PH_MINIMAX_CACHE_DIR")
  {
    let trimmed = custom.trim();
    if !trimmed.is_empty() {
      return Some(PathBuf::from(trimmed));
    }
  }
  installation::env_dir("APPDATA").map(|dir| dir.join("MiniMax/Cache/Cache_Data"))
}

fn minimax_cache_fingerprint(dir: &Path) -> Option<MiniMaxCacheFingerprint> {
  if !dir.is_dir() {
    return None;
  }
  let fixed = [
    FileVersion::read_path(&dir.join("index")),
    FileVersion::read_path(&dir.join("data_0")),
    FileVersion::read_path(&dir.join("data_1")),
    FileVersion::read_path(&dir.join("data_2")),
    FileVersion::read_path(&dir.join("data_3")),
  ];
  let mut external_count = 0usize;
  let mut external_total_len = 0u64;
  let mut external_max_modified: Option<SystemTime> = None;
  if let Ok(entries) = std::fs::read_dir(dir) {
    for entry in entries.flatten() {
      let name = entry.file_name();
      let Some(name_str) = name.to_str() else { continue };
      if !name_str.starts_with("f_") || !name_str[2..].bytes().all(|b| b.is_ascii_hexdigit()) {
        continue;
      }
      if let Ok(meta) = entry.metadata()
        && meta.is_file()
      {
        external_count += 1;
        external_total_len = external_total_len.saturating_add(meta.len());
        if let Ok(modified) = meta.modified()
          && external_max_modified.is_none_or(|prev| modified > prev)
        {
          external_max_modified = Some(modified);
        }
      }
    }
  }
  Some(MiniMaxCacheFingerprint {
    fixed,
    external_count,
    external_total_len,
    external_max_modified,
  })
}

fn read_u32_le(buf: &[u8], off: usize) -> Option<u32> {
  let slice = buf.get(off..off.checked_add(4)?)?;
  Some(u32::from_le_bytes(slice.try_into().ok()?))
}

fn read_i32_le(buf: &[u8], off: usize) -> Option<i32> {
  let slice = buf.get(off..off.checked_add(4)?)?;
  Some(i32::from_le_bytes(slice.try_into().ok()?))
}

fn read_exact_range(path: &Path, offset: u64, size: usize) -> Result<Vec<u8>, bool> {
  // Err(true) 表示 I/O 错误（如被占用），Err(false) 表示不存在或越界。
  if !super::is_non_reparse_file(path) {
    return Err(false);
  }
  let mut file = std::fs::File::open(path).map_err(|e| e.kind() != std::io::ErrorKind::NotFound)?;
  let meta = file.metadata().map_err(|_| true)?;
  let end = offset.checked_add(size as u64).ok_or(false)?;
  if end > meta.len() || meta.len() > MAX_CACHE_FILE_BYTES {
    return Err(false);
  }
  file.seek(SeekFrom::Start(offset)).map_err(|_| true)?;
  let mut out = vec![0u8; size];
  file.read_exact(&mut out).map_err(|_| true)?;
  Ok(out)
}

fn read_cache_block(dir: &Path, data_1: &[u8], addr: u32, size: usize) -> Result<Vec<u8>, bool> {
  if addr == 0 || size == 0 || size > MAX_BLOCK_BODY_BYTES {
    return Err(false);
  }
  let initialized = (addr >> 31) & 1;
  if initialized == 0 {
    return Err(false);
  }
  let file_type = (addr >> 28) & 7;
  if file_type == 0 {
    let file_num = addr & 0x0fff_ffff;
    let path = dir.join(format!("f_{file_num:06x}"));
    return read_exact_range(&path, 0, size);
  }
  let block_size: u64 = match file_type {
    1 => 36,
    2 => 256,
    3 => 1024,
    4 => 4096,
    _ => return Err(false),
  };
  let file_num = (addr >> 16) & 0xff;
  if file_num > 15 {
    return Err(false);
  }
  let block_num = (addr & 0xffff) as u64;
  let offset = (BLOCKFILE_HEADER_BYTES as u64)
    .checked_add(block_num.checked_mul(block_size).ok_or(false)?)
    .ok_or(false)?;
  if file_num == 1 {
    let start = usize::try_from(offset).map_err(|_| false)?;
    let end = start.checked_add(size).ok_or(false)?;
    return data_1.get(start..end).map(|s| s.to_vec()).ok_or(false);
  }
  read_exact_range(&dir.join(format!("data_{file_num}")), offset, size)
}

struct ParsedHttpHeaders {
  is_ok_200: bool,
  date_ms: Option<i64>,
  content_encoding: Option<String>,
}

fn parse_http_headers(raw: &[u8]) -> ParsedHttpHeaders {
  let mut is_ok_200 = false;
  let mut date_ms = None;
  let mut content_encoding = None;
  for part in raw.split(|&b| b == 0) {
    let Ok(line) = std::str::from_utf8(part) else { continue };
    let line = line.trim();
    if line.is_empty() {
      continue;
    }
    if !is_ok_200
      && line.starts_with("HTTP/")
      && line.split_whitespace().nth(1) == Some("200")
    {
      is_ok_200 = true;
      continue;
    }
    if let Some((name, value)) = line.split_once(':') {
      let name = name.trim();
      let value = value.trim();
      if date_ms.is_none()
        && name.eq_ignore_ascii_case("date")
        && let Ok(dt) = DateTime::parse_from_rfc2822(value)
      {
        date_ms = Some(dt.timestamp_millis());
      } else if content_encoding.is_none() && name.eq_ignore_ascii_case("content-encoding") {
        let enc = value.split(',').next().unwrap_or("").trim().to_ascii_lowercase();
        if !enc.is_empty() {
          content_encoding = Some(enc);
        }
      }
    }
  }
  ParsedHttpHeaders {
    is_ok_200,
    date_ms,
    content_encoding,
  }
}

fn read_bounded<R: Read>(reader: R, max_bytes: usize) -> Option<Vec<u8>> {
  let mut out = Vec::new();
  reader.take(max_bytes as u64 + 1).read_to_end(&mut out).ok()?;
  if out.len() > max_bytes {
    return None;
  }
  Some(out)
}

fn decompress_cache_body(body: &[u8], encoding: Option<&str>) -> Option<Vec<u8>> {
  match encoding.map(|e| e.trim().to_ascii_lowercase()).as_deref() {
    None | Some("") | Some("identity") => {
      (body.len() <= MAX_DECOMPRESSED_BYTES).then(|| body.to_vec())
    }
    Some("gzip") | Some("x-gzip") => {
      read_bounded(flate2::read::GzDecoder::new(body), MAX_DECOMPRESSED_BYTES)
    }
    Some("deflate") => read_bounded(flate2::read::ZlibDecoder::new(body), MAX_DECOMPRESSED_BYTES),
    Some("br") => read_bounded(brotli::Decompressor::new(body, 4096), MAX_DECOMPRESSED_BYTES),
    Some("zstd") => {
      let mut src = body;
      let decoder = ruzstd::decoding::StreamingDecoder::new(&mut src).ok()?;
      read_bounded(decoder, MAX_DECOMPRESSED_BYTES)
    }
    _ => None,
  }
}

fn parse_minimax_credit_value(v: &Value) -> Option<(Vec<(i64, i64, i64, i64, i64)>, bool)> {
  if v.pointer("/base_resp/status_code").and_then(Value::as_i64) != Some(0) {
    return None;
  }
  let details = v.get("details")?.as_array()?;
  let mut grants = Vec::new();
  for item in details {
    let amount = |k: &str| item.get(k)?.as_str().and_then(parse_credit_minor);
    if let (Some(kind), Some(start), Some(end), Some(used), Some(limit)) = (
      item.get("credit_type").and_then(Value::as_i64),
      item.get("granted_at_ms").and_then(Value::as_i64),
      item.get("expire_at_ms").and_then(Value::as_i64),
      amount("consumed_amount"),
      amount("granted_amount"),
    ) && used <= limit
      && start > 0
    {
      grants.push((kind, start, end, used, limit));
    }
  }
  let total_count = v.get("total_count").and_then(Value::as_u64);
  let truncated = total_count.is_some_and(|total| (total as usize) > details.len());
  Some((grants, truncated))
}

fn parse_minimax_signin_claimed(v: &Value) -> Option<i64> {
  if v.pointer("/base_resp/status_code").and_then(Value::as_i64) != Some(0) {
    return None;
  }
  let days = v.pointer("/data/days")?.as_array()?;
  for day in days {
    if day.get("is_today").and_then(Value::as_bool) == Some(true)
      && day.get("status").and_then(Value::as_i64) == Some(2)
    {
      let points = day.get("points").and_then(Value::as_i64).unwrap_or(0);
      let bonus = day.get("bonus_points").and_then(Value::as_i64).unwrap_or(0);
      return Some(points.saturating_add(bonus));
    }
  }
  None
}

fn minimax_grants(bytes: &[u8]) -> Vec<(i64, i64, i64, i64, i64)> {
  let mut grants = Vec::new();
  for (i, _) in bytes.windows(12).enumerate().filter(|(_, w)| *w == b"{\"details\":[") {
    let Some(Ok(v)) = serde_json::Deserializer::from_slice(&bytes[i..])
      .into_iter::<Value>()
      .next()
    else {
      continue;
    };
    if let Some((parsed, _)) = parse_minimax_credit_value(&v) {
      grants.extend(parsed);
    }
  }
  grants
}

fn parse_minimax_blockfile(dir: &Path) -> MiniMaxParsedCache {
  let mut parsed = MiniMaxParsedCache::default();
  let data_1_path = dir.join("data_1");
  let data_1 = match std::fs::read(&data_1_path) {
    Ok(bytes) => bytes,
    Err(err) => {
      if err.kind() != std::io::ErrorKind::NotFound {
        parsed.read_error = true;
      }
      return parsed;
    }
  };
  let valid_blockfile = data_1.len() >= BLOCKFILE_HEADER_BYTES
    && (data_1.len() as u64) <= MAX_CACHE_FILE_BYTES
    && read_u32_le(&data_1, 0) == Some(BLOCKFILE_MAGIC)
    && read_i32_le(&data_1, 12) == Some(256);

  if valid_blockfile {
    let mut off = BLOCKFILE_HEADER_BYTES;
    while off + 256 <= data_1.len() {
      let state = read_u32_le(&data_1, off + 0x14).unwrap_or(u32::MAX);
      let key_len = read_i32_le(&data_1, off + 0x20).unwrap_or(-1);
      let long_key = read_u32_le(&data_1, off + 0x24).unwrap_or(0);
      let ds0 = read_i32_le(&data_1, off + 0x28).unwrap_or(-1);
      let ds1 = read_i32_le(&data_1, off + 0x2c).unwrap_or(-1);
      let da0 = read_u32_le(&data_1, off + 0x38).unwrap_or(0);
      let da1 = read_u32_le(&data_1, off + 0x3c).unwrap_or(0);
      off += 256;

      if state > 2
        || !(1..=MAX_BLOCK_KEY_BYTES as i32).contains(&key_len)
        || !(16..=MAX_BLOCK_HEADER_BYTES as i32).contains(&ds0)
        || !(2..=MAX_BLOCK_BODY_BYTES as i32).contains(&ds1)
        || da0 == 0
        || da1 == 0
      {
        continue;
      }
      let entry_off = off - 256;
      let key_len = key_len as usize;
      let key_bytes = if long_key == 0 {
        let Some(slice) = data_1.get(entry_off + 0x60..entry_off + 0x60 + key_len) else {
          continue;
        };
        slice.to_vec()
      } else {
        match read_cache_block(dir, &data_1, long_key, key_len) {
          Ok(bytes) => bytes,
          Err(io_err) => {
            parsed.read_error |= io_err;
            continue;
          }
        }
      };
      let key_text = String::from_utf8_lossy(&key_bytes);
      let is_credit = minimax_cache_key_matches(&key_text, MINIMAX_CREDIT_DETAILS_PATH);
      let is_signin = !is_credit && minimax_cache_key_matches(&key_text, MINIMAX_SIGNIN_STATUS_PATH);
      if !is_credit && !is_signin {
        continue;
      }

      let hdr_bytes = match read_cache_block(dir, &data_1, da0, ds0 as usize) {
        Ok(bytes) => bytes,
        Err(io_err) => {
          parsed.read_error |= io_err;
          continue;
        }
      };
      let headers = parse_http_headers(&hdr_bytes);
      if !headers.is_ok_200 {
        continue;
      }
      let body_raw = match read_cache_block(dir, &data_1, da1, ds1 as usize) {
        Ok(bytes) => bytes,
        Err(io_err) => {
          parsed.read_error |= io_err;
          continue;
        }
      };
      let Some(body) = decompress_cache_body(&body_raw, headers.content_encoding.as_deref()) else {
        continue;
      };
      let Ok(value) = serde_json::from_slice::<Value>(&body) else {
        continue;
      };
      if is_credit {
        if let Some((grants, truncated)) = parse_minimax_credit_value(&value) {
          parsed.responses.push(MiniMaxCreditResponse {
            observed_at: headers.date_ms,
            grants,
          });
          parsed.truncated |= truncated;
        }
      } else if is_signin
        && let Some(points) = parse_minimax_signin_claimed(&value)
        && let Some(date_ms) = headers.date_ms
        && parsed.signin_claimed_at.is_none_or(|prev| date_ms > prev)
      {
        parsed.signin_claimed_at = Some(date_ms);
        parsed.signin_points = Some(points);
      }
    }
    parsed.responses.sort_by_key(|r| r.observed_at.unwrap_or(0));
  }

  // 若 blockfile 未命中有结构化索引的 credit/details（如旧缓存或残缺文件），做一次明文降级扫描。
  if parsed.responses.is_empty() {
    let mut fallback_grants = minimax_grants(&data_1);
    for i in 2..=3 {
      let path = dir.join(format!("data_{i}"));
      if !path.metadata().is_ok_and(|m| m.len() <= MAX_CACHE_FILE_BYTES) {
        continue;
      }
      match std::fs::read(path) {
        Ok(bytes) => fallback_grants.extend(minimax_grants(&bytes)),
        Err(err) if err.kind() != std::io::ErrorKind::NotFound => parsed.read_error = true,
        Err(_) => {}
      }
    }
    if !fallback_grants.is_empty() {
      parsed.responses.push(MiniMaxCreditResponse {
        observed_at: None,
        grants: fallback_grants,
      });
    }
  }

  parsed
}

fn load_minimax_parsed_cache(dir: &Path) -> Option<MiniMaxParsedCache> {
  let fingerprint = minimax_cache_fingerprint(dir)?;
  {
    let cache = lock_unpoisoned(MINIMAX_CACHE.get_or_init(Default::default));
    if let Some((prev_fp, parsed)) = cache.get(dir)
      && *prev_fp == fingerprint
    {
      return Some(parsed.clone());
    }
  }
  let parsed = parse_minimax_blockfile(dir);
  let mut cache = lock_unpoisoned(MINIMAX_CACHE.get_or_init(Default::default));
  cache.insert(dir.to_path_buf(), (fingerprint, parsed.clone()));
  Some(parsed)
}

#[derive(Default)]
struct MiniMaxScanOutcome {
  dir_exists: bool,
  read_error: bool,
  updated: bool,
  signin_claimed_at: Option<i64>,
  signin_points: Option<i64>,
  truncated: bool,
}

fn minimax_db_summary(conn: &Connection, profile_id: &str) -> Result<(i64, Option<i64>, Option<i64>, Option<i64>), String> {
  conn
    .query_row(
      "SELECT COUNT(*), SUM(used), SUM(amount), MAX(source_observed_at)
       FROM agent_minimax_grants WHERE profile_id=?1",
      [profile_id],
      |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
    )
    .map_err(|e| e.to_string())
}

fn scan_minimax(conn: &Connection, profile_id: &str) -> Result<MiniMaxScanOutcome, String> {
  let Some(dir) = minimax_cache_dir() else {
    return Ok(MiniMaxScanOutcome::default());
  };
  let Some(parsed) = load_minimax_parsed_cache(&dir) else {
    return Ok(MiniMaxScanOutcome::default());
  };
  let before = minimax_db_summary(conn, profile_id)?;
  let now = now_ms();
  for response in &parsed.responses {
    for &(kind, start, end, used, limit) in &response.grants {
      if let Some(obs) = response.observed_at {
        conn
          .execute(
            "INSERT INTO agent_minimax_grants(profile_id,kind,granted,expires,used,amount,updated_at,source_observed_at)
             VALUES(?1,?2,?3,?4,?5,?6,?7,?8)
             ON CONFLICT(profile_id,kind,granted,expires) DO UPDATE SET
               used = excluded.used,
               amount = excluded.amount,
               updated_at = excluded.updated_at,
               source_observed_at = excluded.source_observed_at
             WHERE excluded.source_observed_at > COALESCE(source_observed_at, 0)
                OR (excluded.source_observed_at = COALESCE(source_observed_at, 0)
                    AND (excluded.used != used OR amount IS NULL OR excluded.amount != amount))
                OR source_observed_at IS NULL",
            params![profile_id, kind, start, end, used, limit, now, obs],
          )
          .map_err(|e| e.to_string())?;
      } else {
        // 无 HTTP Date 的降级明文扫描：不覆盖已有真实时间的记录，仅在额度增长或补全时写入。
        conn
          .execute(
            "INSERT INTO agent_minimax_grants(profile_id,kind,granted,expires,used,amount,updated_at)
             VALUES(?1,?2,?3,?4,?5,?6,?7)
             ON CONFLICT(profile_id,kind,granted,expires) DO UPDATE SET
               used = max(used, excluded.used),
               amount = excluded.amount,
               updated_at = excluded.updated_at
             WHERE source_observed_at IS NULL AND (excluded.used > used OR amount IS NULL)",
            params![profile_id, kind, start, end, used, limit, now],
          )
          .map_err(|e| e.to_string())?;
      }
    }
  }
  let after = minimax_db_summary(conn, profile_id)?;
  // 仅当条目数/已用/总额变化，或已有非空 source_observed_at 向后推进时才记为 updated（避免首次迁移回填旧时间误报）。
  let observed_advanced = match (before.3, after.3) {
    (Some(prev), Some(curr)) => curr > prev,
    _ => false,
  };
  let updated = before.0 != after.0 || before.1 != after.1 || before.2 != after.2 || observed_advanced;

  Ok(MiniMaxScanOutcome {
    dir_exists: true,
    read_error: parsed.read_error,
    updated,
    signin_claimed_at: parsed.signin_claimed_at,
    signin_points: parsed.signin_points,
    truncated: parsed.truncated,
  })
}

fn build_minimax_status(
  scan: &MiniMaxScanOutcome,
  has_records: bool,
  observed_at: Option<i64>,
  updated_at: Option<i64>,
  checked_at: i64,
) -> PlatformSyncStatus {
  let effective_time = observed_at.or(updated_at);
  let truncate_suffix = if scan.truncated {
    "（当前仅缓存第 1 页明细，如需完整历史请在客户端翻页查看）"
  } else {
    ""
  };
  if scan.updated {
    return PlatformSyncStatus {
      status: "updated".into(),
      source_observed_at: effective_time,
      checked_at,
      detail: "已从 MiniMax 本机缓存更新积分明细".into(),
      hint: if scan.truncated {
        Some(truncate_suffix.trim_matches(['（', '）']).into())
      } else {
        None
      },
    };
  }
  if let Some(signin_at) = scan.signin_claimed_at
    && observed_at.is_none_or(|obs| signin_at > obs + 60_000)
  {
    let pts_text = scan
      .signin_points
      .filter(|&p| p > 0)
      .map(|p| format!("（+{p} 积分）"))
      .unwrap_or_default();
    let stale_time = effective_time
      .map(format_local_short)
      .unwrap_or_else(|| "暂无记录".into());
    return PlatformSyncStatus {
      status: "stale".into(),
      source_observed_at: effective_time,
      checked_at,
      detail: format!("签到{pts_text} · 明细截至 {stale_time}"),
      hint: Some(format!(
        "打开「积分明细」即可同步。{truncate_suffix}"
      )),
    };
  }
  if scan.read_error && !has_records {
    return PlatformSyncStatus {
      status: "error".into(),
      source_observed_at: None,
      checked_at,
      detail: "读取 MiniMax 缓存失败（可能正被占用）".into(),
      hint: Some("请稍后重试，或关闭 MiniMax 客户端后再同步".into()),
    };
  }
  if !has_records {
    return PlatformSyncStatus {
      status: if scan.dir_exists { "unchanged" } else { "missing" }.into(),
      source_observed_at: None,
      checked_at,
      detail: if scan.dir_exists {
        "本机缓存中暂无积分明细".into()
      } else {
        "未检测到 MiniMax 客户端缓存目录".into()
      },
      hint: Some("登录后打开「积分明细」。".into()),
    };
  }
  let stale = effective_time.is_some_and(|ms| checked_at.saturating_sub(ms) > STALE_THRESHOLD_MS);
  let base_hint = if scan.read_error {
    "缓存占用，请稍后重试。".to_string()
  } else if stale {
    format!("打开「积分明细」即可同步。{truncate_suffix}")
  } else if scan.truncated {
    truncate_suffix.trim_matches(['（', '）']).to_string()
  } else {
    String::new()
  };
  PlatformSyncStatus {
    status: if stale { "stale" } else { "unchanged" }.into(),
    source_observed_at: effective_time,
    checked_at,
    detail: if stale {
      format!("明细缓存停留在 {}", format_local_short(effective_time.unwrap_or(checked_at)))
    } else {
      "本机缓存无新积分变动".into()
    },
    hint: (!base_hint.is_empty()).then_some(base_hint),
  }
}

// ==========================================
// 聚合读取与 Tauri Commands
// ==========================================

struct RawCreditSnapshot {
  minimax_used_minor: Option<i64>,
  minimax_granted_minor: Option<i64>,
  minimax_remaining_minor: Option<i64>,
  minimax_next_expiry: Option<MiniMaxExpiry>,
  minimax_updated_at: Option<i64>,
  minimax_observed_at: Option<i64>,
  qoder: Option<QoderCredits>,
  trae: TraeCredits,
}

fn read_raw_snapshot(conn: &Connection, profile_id: &str) -> Result<RawCreditSnapshot, String> {
  read_raw_snapshot_at(conn, profile_id, now_ms(), Local::now().date_naive())
}

fn read_raw_snapshot_at(
  conn: &Connection,
  profile_id: &str,
  now: i64,
  today: NaiveDate,
) -> Result<RawCreditSnapshot, String> {
  let qoder: Option<String> = conn
    .query_row(
      "SELECT data FROM agent_qoder_credit_snapshot WHERE profile_id=?1",
      [profile_id],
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
      [profile_id],
      |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
    )
    .optional()
    .map_err(|e| e.to_string())?;
  let balance = balance.map(|(available_minor, observed_at, source)| TraeBalance {
    available_minor,
    observed_at,
    source,
  });
  let today_str = today.to_string();
  let start_7d_str = (today - chrono::Duration::days(6)).to_string();
  let start_30d_str = (today - chrono::Duration::days(29)).to_string();
  let (used_minor, records, first_day, last_day, recent_7d_used_minor, recent_30d_used_minor, last_imported_at): (
    i64,
    i64,
    Option<String>,
    Option<String>,
    i64,
    i64,
    Option<i64>,
  ) = conn
    .query_row(
      "SELECT coalesce(sum(amount_minor),0), count(*), min(day), max(day),
              coalesce(sum(CASE WHEN day >= ?2 AND day <= ?4 THEN amount_minor ELSE 0 END), 0),
              coalesce(sum(CASE WHEN day >= ?3 AND day <= ?4 THEN amount_minor ELSE 0 END), 0),
              (SELECT max(imported_at) FROM agent_trae_credit_exports WHERE profile_id=?1 AND imported_at > 0)
       FROM agent_trae_credit_events WHERE profile_id=?1",
      params![profile_id, start_7d_str, start_30d_str, today_str],
      |row| {
        Ok((
          row.get(0)?,
          row.get(1)?,
          row.get(2)?,
          row.get(3)?,
          row.get(4)?,
          row.get(5)?,
          row.get(6)?,
        ))
      },
    )
    .map_err(|e| e.to_string())?;
  let last_synced_at = [last_imported_at, balance.as_ref().map(|b| b.observed_at)]
    .into_iter()
    .flatten()
    .max();
  let (
    minimax_used_minor,
    minimax_granted_minor,
    minimax_remaining_minor,
    minimax_updated_at,
    minimax_observed_at,
  ): (
    Option<i64>,
    Option<i64>,
    Option<i64>,
    Option<i64>,
    Option<i64>,
  ) = conn
    .query_row(
      "SELECT SUM(used),
         CASE WHEN COUNT(amount)=COUNT(*) THEN SUM(amount) END,
         CASE WHEN COUNT(amount)=COUNT(*) THEN SUM(CASE WHEN expires>?2 THEN MAX(0,amount-used) ELSE 0 END) END,
         MAX(updated_at),
         MAX(source_observed_at)
       FROM agent_minimax_grants WHERE profile_id=?1",
      params![profile_id, now],
      |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?)),
    )
    .map_err(|e| e.to_string())?;
  let minimax_next_expiry = if minimax_remaining_minor.is_some_and(|rem| rem > 0) {
    let max_expiry = now.saturating_add(MAX_EXPIRY_HORIZON_MS);
    conn
      .query_row(
        "SELECT expires, SUM(amount - used)
         FROM agent_minimax_grants
         WHERE profile_id=?1 AND amount IS NOT NULL AND amount > used AND expires > ?2 AND expires <= ?3
         GROUP BY expires
         ORDER BY expires ASC
         LIMIT 1",
        params![profile_id, now, max_expiry],
        |row| {
          Ok(MiniMaxExpiry {
            expires_at: row.get(0)?,
            remaining_minor: row.get(1)?,
          })
        },
      )
      .optional()
      .map_err(|e| e.to_string())?
  } else {
    None
  };
  Ok(RawCreditSnapshot {
    minimax_used_minor,
    minimax_granted_minor,
    minimax_remaining_minor,
    minimax_next_expiry,
    minimax_updated_at,
    minimax_observed_at,
    qoder,
    trae: TraeCredits {
      used_minor,
      records,
      first_day,
      last_day,
      balance,
      last_synced_at,
      recent_7d_used_minor,
      recent_30d_used_minor,
    },
  })
}

fn neutral_status(source_observed_at: Option<i64>, checked_at: i64, detail: &str) -> PlatformSyncStatus {
  PlatformSyncStatus {
    status: if source_observed_at.is_some() {
      "unchanged"
    } else {
      "missing"
    }
    .into(),
    source_observed_at,
    checked_at,
    detail: detail.into(),
    hint: None,
  }
}

fn into_credit_usage(
  raw: RawCreditSnapshot,
  trae_sync_error: bool,
  checked_at: i64,
  platforms: CreditPlatformStatuses,
) -> CreditUsage {
  CreditUsage {
    minimax_used_minor: raw.minimax_used_minor,
    minimax_granted_minor: raw.minimax_granted_minor,
    minimax_remaining_minor: raw.minimax_remaining_minor,
    minimax_next_expiry: raw.minimax_next_expiry,
    minimax_updated_at: raw.minimax_updated_at,
    minimax_observed_at: raw.minimax_observed_at,
    qoder: raw.qoder,
    trae: raw.trae,
    trae_sync_error,
    checked_at,
    platforms,
  }
}

fn read_usage_only(
  conn: &Connection,
  profile_id: &str,
  trae_status: PlatformSyncStatus,
  trae_sync_error: bool,
) -> Result<CreditUsage, String> {
  let checked_at = now_ms();
  let raw = read_raw_snapshot(conn, profile_id)?;
  let qoder_status = neutral_status(
    raw.qoder.as_ref().map(|q| q.observed_at),
    checked_at,
    "未检查",
  );
  let minimax_status = neutral_status(
    raw.minimax_observed_at.or(raw.minimax_updated_at),
    checked_at,
    "未检查",
  );
  Ok(into_credit_usage(
    raw,
    trae_sync_error,
    checked_at,
    CreditPlatformStatuses {
      trae: trae_status,
      qoder: qoder_status,
      minimax: minimax_status,
    },
  ))
}

fn scan_trae_all(
  repo: &AgentWorkbenchRepository,
  conn: &mut Connection,
  profile_id: &str,
  download_dir: Option<&Path>,
) -> TraeScanOutcome {
  let mut scan = scan_trae_exports(repo, conn, profile_id);
  if let Some(dir) = download_dir {
    for path in all_trae_downloads(dir) {
      let res = scan_trae_export(conn, profile_id, path.clone());
      scan.record_file(&path, res);
    }
  }
  scan
}

/// 轻量只读扫描本机积分记录（用于后台每分钟轮询，绝不启动外部客户端）。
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
  let download_dir = (include_download == Some(true))
    .then(|| app.path().download_dir().ok())
    .flatten();
  let profile_for_task = profile_id.clone();

  let usage = tokio::task::spawn_blocking(move || -> Result<CreditUsage, String> {
    let mut conn = repo.open_connection()?;
    let trae_scan = scan_trae_all(&repo, &mut conn, &profile_for_task, download_dir.as_deref());
    let qoder_scan = scan_qoder_logs();
    let mut qoder_updated = false;
    if let Some(snapshot) = &qoder_scan.snapshot {
      qoder_updated = save_qoder_snapshot(&conn, &profile_for_task, snapshot)?;
    }
    let minimax_scan = scan_minimax(&conn, &profile_for_task)?;
    let checked_at = now_ms();
    let raw = read_raw_snapshot(&conn, &profile_for_task)?;
    let trae_status = build_trae_status(&trae_scan, &raw.trae, checked_at, download_dir.is_some());
    let qoder_status = build_qoder_passive_status(
      &qoder_scan,
      raw.qoder.as_ref(),
      qoder_updated,
      checked_at,
    );
    let minimax_status = build_minimax_status(
      &minimax_scan,
      raw.minimax_used_minor.is_some(),
      raw.minimax_observed_at,
      raw.minimax_updated_at,
      checked_at,
    );
    Ok(into_credit_usage(
      raw,
      trae_scan.failed,
      checked_at,
      CreditPlatformStatuses {
        trae: trae_status,
        qoder: qoder_status,
        minimax: minimax_status,
      },
    ))
  })
  .await
  .map_err(|e| format!("后台读取积分失败：{e}"))??;

  state
    .require_authorized_profile(&profile_id)
    .await
    .map_err(|reason| format!("账号归属校验失败：{reason}"))?;
  Ok(usage)
}

/// 主动同步平台积分：仅由用户点击触发。
/// 在独立隐藏桌面后台启动未运行的 Qoder 官方客户端并等待新快照，完成后彻底关闭并销毁桌面；
/// 若 Qoder 已在运行则不重复启动或关闭。同时扫描 MiniMax 缓存与 TRAE 下载目录。
#[tauri::command]
pub async fn agent_credit_sync(
  app: AppHandle,
  profile_id: String,
  state: tauri::State<'_, crate::travel_db::TravelSessionState>,
) -> Result<CreditUsage, String> {
  let profile_id = state
    .require_authorized_profile(&profile_id)
    .await
    .map_err(|reason| format!("账号归属校验失败：{reason}"))?;
  let lock = CREDIT_SYNC_LOCK.get_or_init(|| tokio::sync::Mutex::new(()));
  let Ok(_guard) = lock.try_lock() else {
    return Err("积分同步正在进行中，请稍候完成".into());
  };
  let repo = AgentWorkbenchRepository::open_for_app(&app)?;
  let download_dir = app.path().download_dir().ok();
  let profile_for_task = profile_id.clone();

  let usage = tokio::task::spawn_blocking(move || -> Result<CreditUsage, String> {
    let mut conn = repo.open_connection()?;
    // Qoder 可能等待客户端刷新；并行读取本机明细，各线程独立连接，汇合后再读快照。
    let (trae_scan, minimax_scan, qoder_status) = std::thread::scope(|scope| {
      let qoder = scope.spawn(|| sync_qoder_active(&repo.open_connection()?, &profile_for_task));
      let trae = scan_trae_all(&repo, &mut conn, &profile_for_task, download_dir.as_deref());
      let minimax = scan_minimax(&conn, &profile_for_task)?;
      let status = qoder.join().map_err(|_| "Qoder 同步异常".to_string())??;
      Ok::<_, String>((trae, minimax, status))
    })?;
    let checked_at = now_ms();
    let raw = read_raw_snapshot(&conn, &profile_for_task)?;
    let trae_status = build_trae_status(&trae_scan, &raw.trae, checked_at, download_dir.is_some());
    let minimax_status = build_minimax_status(
      &minimax_scan,
      raw.minimax_used_minor.is_some(),
      raw.minimax_observed_at,
      raw.minimax_updated_at,
      checked_at,
    );
    Ok(into_credit_usage(
      raw,
      trae_scan.failed,
      checked_at,
      CreditPlatformStatuses {
        trae: trae_status,
        qoder: qoder_status,
        minimax: minimax_status,
      },
    ))
  })
  .await
  .map_err(|e| format!("后台同步积分任务异常：{e}"))??;

  state
    .require_authorized_profile(&profile_id)
    .await
    .map_err(|reason| format!("账号归属校验失败：{reason}"))?;
  Ok(usage)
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
  let (imported, balance_updated) = import_trae_export(&mut conn, &profile_id, &bytes)?;
  let message = match (imported, balance_updated) {
    (0, false) => Some("暂无新明细或余额变化".into()),
    (0, true) => Some("余额已更新，暂无新明细".into()),
    (n, true) => Some(format!("已导入 {n} 笔明细并更新可用余额")),
    (n, false) => Some(format!("已导入 {n} 笔明细")),
  };
  let checked_at = now_ms();
  let trae_status = PlatformSyncStatus {
    status: if imported > 0 || balance_updated {
      "updated"
    } else {
      "unchanged"
    }
    .into(),
    source_observed_at: Some(checked_at),
    checked_at,
    detail: message.clone().unwrap_or_default(),
    hint: None,
  };
  Ok(TraeSyncOutcome {
    imported,
    balance_updated,
    message,
    usage: read_usage_only(&conn, &profile_id, trae_status, false)?,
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
  let now = now_ms();
  conn
    .execute(
      "INSERT INTO agent_trae_balance_snapshot (profile_id, observed_at, available_minor, source) VALUES (?1, ?2, ?3, 'user_confirmed')
       ON CONFLICT(profile_id) DO UPDATE SET observed_at=excluded.observed_at, available_minor=excluded.available_minor, source=excluded.source",
      params![profile_id, now, available_minor],
    )
    .map_err(|e| format!("写入可用余额快照失败：{e}"))?;
  let trae_status = PlatformSyncStatus {
    status: "updated".into(),
    source_observed_at: Some(now),
    checked_at: now,
    detail: "已手动记录可用余额".into(),
    hint: None,
  };
  read_usage_only(&conn, &profile_id, trae_status, false)
}

#[cfg(test)]
mod tests {
  use super::*;
  use std::io::Write;

  fn in_memory_credit_db() -> Connection {
    let conn = Connection::open_in_memory().unwrap();
    conn.execute_batch(include_str!("../migrations/agent_workbench/0008_agent_credits.sql")).unwrap();
    conn.execute_batch(include_str!("../migrations/agent_workbench/0009_trae_credit_exports.sql")).unwrap();
    conn.execute_batch(include_str!("../migrations/agent_workbench/0010_credit_balance.sql")).unwrap();
    conn.execute_batch(include_str!("../migrations/agent_workbench/0011_minimax.sql")).unwrap();
    conn.execute_batch(include_str!("../migrations/agent_workbench/0012_minimax_balance.sql")).unwrap();
    conn.execute_batch(include_str!("../migrations/agent_workbench/0013_credit_source_time.sql")).unwrap();
    conn
  }

  fn make_block_addr(file_type: u32, file_num: u32, block_num: u32) -> u32 {
    (1 << 31) | ((file_type & 7) << 28) | ((file_num & 0xff) << 16) | (block_num & 0xffff)
  }

  fn write_entry(data_1: &mut [u8], entry_block: usize, key: &str, ds0: usize, da0: u32, ds1: usize, da1: u32) {
    let off = BLOCKFILE_HEADER_BYTES + entry_block * 256;
    data_1[off + 0x14..off + 0x18].copy_from_slice(&0u32.to_le_bytes());
    data_1[off + 0x20..off + 0x24].copy_from_slice(&(key.len() as i32).to_le_bytes());
    data_1[off + 0x24..off + 0x28].copy_from_slice(&0u32.to_le_bytes());
    data_1[off + 0x28..off + 0x2c].copy_from_slice(&(ds0 as i32).to_le_bytes());
    data_1[off + 0x2c..off + 0x30].copy_from_slice(&(ds1 as i32).to_le_bytes());
    data_1[off + 0x38..off + 0x3c].copy_from_slice(&da0.to_le_bytes());
    data_1[off + 0x3c..off + 0x40].copy_from_slice(&da1.to_le_bytes());
    data_1[off + 0x60..off + 0x60 + key.len()].copy_from_slice(key.as_bytes());
  }

  #[test]
  fn minimax_ignores_incomplete_cache_entries() {
    let bytes = br#"junk{"details":[{"credit_type":2,"granted_amount":"400.00","consumed_amount":"9.33","granted_at_ms":1,"expire_at_ms":2}],"base_resp":{"status_code":0}}{"details":["#;
    assert_eq!(minimax_grants(bytes), vec![(2, 1, 2, 933, 40000)]);
  }

  #[test]
  fn minimax_blockfile_parses_gzip_external_and_arbitrary_key_order_and_signin() {
    let dir = std::env::temp_dir().join(format!("ph_mm_bf_{}", Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    let mut data_1 = vec![0u8; BLOCKFILE_HEADER_BYTES + 16 * 256];
    data_1[0..4].copy_from_slice(&BLOCKFILE_MAGIC.to_le_bytes());
    data_1[12..16].copy_from_slice(&256i32.to_le_bytes());

    // 1. credit/details: base_resp 在 details 前面 + gzip 压缩 + 外部文件 f_00000a + total_count 截断
    let hdr_credit = b"HTTP/1.1 200\0date:Sat, 12 Dec 2026 18:05:21 GMT\0content-encoding:gzip\0content-type:application/json\0";
    let hdr_credit_block = 4;
    data_1[BLOCKFILE_HEADER_BYTES + hdr_credit_block * 256..BLOCKFILE_HEADER_BYTES + hdr_credit_block * 256 + hdr_credit.len()]
      .copy_from_slice(hdr_credit);
    let body_json = br#"{"base_resp":{"status_code":0},"total_count":25,"details":[{"credit_type":2,"granted_amount":"400.00","consumed_amount":"12.50","granted_at_ms":100,"expire_at_ms":900}]}"#;
    let mut gz = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::default());
    gz.write_all(body_json).unwrap();
    let gz_bytes = gz.finish().unwrap();
    std::fs::write(dir.join("f_00000a"), &gz_bytes).unwrap();
    write_entry(
      &mut data_1,
      0,
      "1/0/https://agent.minimax.cn/minimax-cloud/api/v1/credit/details?page_number=1&page_size=20",
      hdr_credit.len(),
      make_block_addr(2, 1, hdr_credit_block as u32),
      gz_bytes.len(),
      make_block_addr(0, 0, 0x0a),
    );

    // 2. signin/status: br 压缩，今日已签到 400
    let hdr_signin = b"HTTP/1.1 200\0date:Tue, 15 Dec 2026 06:26:09 GMT\0content-encoding:br\0";
    let hdr_signin_block = 6;
    data_1[BLOCKFILE_HEADER_BYTES + hdr_signin_block * 256..BLOCKFILE_HEADER_BYTES + hdr_signin_block * 256 + hdr_signin.len()]
      .copy_from_slice(hdr_signin);
    let signin_json = br#"{"base_resp":{"status_code":0},"data":{"days":[{"day_no":1,"points":400,"bonus_points":0,"status":2,"is_today":true}]}}"#;
    let mut br_bytes = Vec::new();
    {
      let mut enc = brotli::CompressorWriter::new(&mut br_bytes, 4096, 4, 20);
      enc.write_all(signin_json).unwrap();
    }
    let signin_body_block = 8;
    data_1[BLOCKFILE_HEADER_BYTES + signin_body_block * 256..BLOCKFILE_HEADER_BYTES + signin_body_block * 256 + br_bytes.len()]
      .copy_from_slice(&br_bytes);
    write_entry(
      &mut data_1,
      2,
      "1/0/https://code.minimax.cn/minimax-cloud/api/v1/signin/status?biz_id=3",
      hdr_signin.len(),
      make_block_addr(2, 1, hdr_signin_block as u32),
      br_bytes.len(),
      make_block_addr(2, 1, signin_body_block as u32),
    );

    std::fs::write(dir.join("data_1"), &data_1).unwrap();
    let parsed = parse_minimax_blockfile(&dir);
    assert!(!parsed.read_error);
    assert!(parsed.truncated);
    assert_eq!(parsed.responses.len(), 1);
    assert_eq!(
      parsed.responses[0].observed_at,
      Some(DateTime::parse_from_rfc2822("Sat, 12 Dec 2026 18:05:21 GMT").unwrap().timestamp_millis())
    );
    assert_eq!(parsed.responses[0].grants, vec![(2, 100, 900, 1250, 40000)]);
    assert_eq!(parsed.signin_points, Some(400));
    assert_eq!(
      parsed.signin_claimed_at,
      Some(DateTime::parse_from_rfc2822("Tue, 15 Dec 2026 06:26:09 GMT").unwrap().timestamp_millis())
    );

    let _ = std::fs::remove_dir_all(&dir);
  }

  #[test]
  #[ignore = "reads real local MiniMax blockfile cache without modifying any user files"]
  fn minimax_real_cache_read_only_check() {
    let dir = minimax_cache_dir().expect("MiniMax cache dir");
    let parsed = parse_minimax_blockfile(&dir);
    println!(
      "MiniMax real cache: responses={}, read_error={}, truncated={}, signin_claimed_at={:?}, signin_points={:?}",
      parsed.responses.len(),
      parsed.read_error,
      parsed.truncated,
      parsed.signin_claimed_at.map(format_local_short),
      parsed.signin_points
    );
    for (i, r) in parsed.responses.iter().enumerate() {
      println!(
        "  resp[{i}]: observed_at={:?}, grants_count={}",
        r.observed_at.map(format_local_short),
        r.grants.len()
      );
    }
    assert!(!parsed.read_error);
    assert!(!parsed.responses.is_empty());
  }

  #[test]
  fn credit_import_is_idempotent_and_keeps_identical_entries() {
    let mut conn = in_memory_credit_db();
    let header = "时间,使用记录,模型名称,积分消耗来源,积分消耗\n";
    let item = "2026/11/23 14:22,标题,Flash,TRAE,6.03\n";
    let report = format!("\u{feff}{header}{item}{item}");
    assert_eq!(import_trae(&mut conn, "p", report.as_bytes()).unwrap(), (2, false));
    assert_eq!(import_trae(&mut conn, "p", report.as_bytes()).unwrap(), (0, false));
    let total: i64 = conn.query_row("SELECT sum(amount_minor) FROM agent_trae_credit_events", [], |row| row.get(0)).unwrap();
    assert_eq!(total, 1206);
  }

  #[test]
  fn trae_overlapping_export_only_counts_new_same_day_entries_once() {
    let mut conn = in_memory_credit_db();
    let header = "时间,使用记录,模型名称,积分消耗来源,积分消耗\n";
    let day1 = format!(
      "\u{feff}{header}2026/11/23 10:00,早间提问,Flash,TRAE,1.00\n2026/11/23 11:00,午间提问,Flash,TRAE,2.00\n"
    );
    assert_eq!(import_trae(&mut conn, "p", day1.as_bytes()).unwrap(), (2, false));
    let day1_later = format!(
      "\u{feff}{header}2026/11/23 10:00,早间提问,Flash,TRAE,1.00\n2026/11/23 11:00,午间提问,Flash,TRAE,2.00\n2026-11-23 15:00:30,傍晚提问,Flash,TRAE,4.50\n"
    );
    assert_eq!(import_trae(&mut conn, "p", day1_later.as_bytes()).unwrap(), (1, false));
    let (total, count): (i64, i64) = conn
      .query_row("SELECT sum(amount_minor), count(*) FROM agent_trae_credit_events", [], |row| Ok((row.get(0)?, row.get(1)?)))
      .unwrap();
    assert_eq!(total, 750);
    assert_eq!(count, 3);
  }

  #[test]
  fn trae_older_csv_does_not_overwrite_newer_balance_and_picks_latest_row() {
    let mut conn = in_memory_credit_db();
    // 升序排列：应取 15:00 那行的 1500.00，而非 10:00 的 1900.00
    let newer = "\u{feff}时间,使用记录,模型名称,积分消耗来源,积分消耗,当前总可用积分\n2026/12/04 10:00,旧,Flash,TRAE,1.00,1900.00\n2026/12/04 15:00,新,Flash,TRAE,2.00,1500.00\n";
    assert_eq!(import_trae(&mut conn, "p", newer.as_bytes()).unwrap(), (2, true));

    // 再导入一份更早日期的 CSV，不得覆盖 12/04 的余额
    let older = "\u{feff}时间,使用记录,模型名称,积分消耗来源,积分消耗,当前总可用积分\n2026/11/23 14:22,历史,Flash,TRAE,6.03,2000.00\n";
    assert_eq!(import_trae(&mut conn, "p", older.as_bytes()).unwrap(), (1, false));

    let (available, source): (i64, String) = conn
      .query_row("SELECT available_minor, source FROM agent_trae_balance_snapshot WHERE profile_id='p'", [], |row| Ok((row.get(0)?, row.get(1)?)))
      .unwrap();
    assert_eq!(available, 150_000);
    assert_eq!(source, "export_csv");
  }

  #[test]
  fn all_trae_downloads_returns_all_valid_files_sorted_ascending() {
    let dir = std::env::temp_dir().join(format!("ph_trae_dl_{}", Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join("usage_2026-12-01_2026-12-10.csv"), b"a").unwrap();
    std::fs::write(dir.join("usage_2026-11-01_2026-11-30.csv"), b"b").unwrap();
    std::fs::write(dir.join("usage_2026-12-01_2026-12-10 (1).csv"), b"c").unwrap();
    std::fs::write(dir.join("other.csv"), b"d").unwrap();
    std::fs::write(dir.join("usage_2026-12-10_2026-12-01.csv"), b"e").unwrap();
    let files = all_trae_downloads(&dir);
    let names: Vec<String> = files
      .iter()
      .map(|p| p.file_name().unwrap().to_string_lossy().into_owned())
      .collect();
    assert_eq!(names.len(), 3);
    assert_eq!(names[0], "usage_2026-11-01_2026-11-30.csv");
    assert!(names[1].starts_with("usage_2026-12-01_2026-12-10"));
    assert!(names[2].starts_with("usage_2026-12-01_2026-12-10"));
    let _ = std::fs::remove_dir_all(&dir);
  }

  #[test]
  fn credit_snapshot_uses_actual_balance_and_accepts_english_logs() {
    let zh = r#"[2026-11-23T06:19:00.287Z] 用量响应摘要 {"operation":"account.getQuotaUsage","status":200,"qoderUsage":{"usageType":"credits","userQuota":{"used":26,"total":300,"remaining":274},"addOnQuota":{"used":0,"total":100,"remaining":100}},"enterpriseUsage":{"used":500}}"#;
    let snapshot = qoder_snapshot(zh).unwrap();
    assert_eq!((snapshot.used, snapshot.total, snapshot.remaining), (26.0, 400.0, 374.0));

    let en = r#"[2026-11-23T07:00:00.000Z] [INFO] Quota response summary {"operation":"account.getQuotaUsage","status":200,"qoderUsage":{"usageType":"credits","userQuota":{"used":30,"total":300,"remaining":270}}}"#;
    let snapshot_en = qoder_snapshot(en).unwrap();
    assert_eq!((snapshot_en.used, snapshot_en.total, snapshot_en.remaining), (30.0, 300.0, 270.0));
    assert!(snapshot_en.observed_at > snapshot.observed_at);

    assert!(qoder_snapshot(&zh.replace("\"credits\"", "\"tokens\"")).is_none());
  }

  #[test]
  fn qoder_scan_falls_back_to_renderer_log_and_picks_newest() {
    let dir = std::env::temp_dir().join(format!("ph_qoder_logs_{}", Uuid::new_v4()));
    let s1 = dir.join("session-1");
    let s2 = dir.join("session-2");
    std::fs::create_dir_all(&s1).unwrap();
    std::fs::create_dir_all(&s2).unwrap();
    let old_main = "[2026-12-15T06:00:00.000Z] [INFO] {\"operation\":\"account.getQuotaUsage\",\"status\":200,\"qoderUsage\":{\"usageType\":\"credits\",\"userQuota\":{\"used\":10,\"total\":100,\"remaining\":90}}}\n";
    let newer_renderer = "[2026-12-15T07:00:00.000Z] [INFO] [renderer] {\"operation\":\"account.getQuotaUsage\",\"status\":200,\"qoderUsage\":{\"usageType\":\"credits\",\"userQuota\":{\"used\":25,\"total\":100,\"remaining\":75}}}\n";
    std::fs::write(s1.join("main.log"), old_main).unwrap();
    std::fs::write(s2.join("renderer.log"), newer_renderer).unwrap();

    let mut cache = QoderLogCache::new();
    let outcome = scan_qoder_logs_in(&dir, &mut cache);
    assert!(outcome.log_dir_exists);
    assert_eq!(outcome.unreadable_files, 0);
    let snap = outcome.snapshot.expect("应从 renderer.log 兜底读到最新快照");
    assert_eq!((snap.used, snap.total, snap.remaining), (25.0, 100.0, 75.0));

    // 同一时间戳时保持 main.log 优先
    let same_ts_main = "[2026-12-15T07:00:00.000Z] [INFO] {\"operation\":\"account.getQuotaUsage\",\"status\":200,\"qoderUsage\":{\"usageType\":\"credits\",\"userQuota\":{\"used\":30,\"total\":100,\"remaining\":70}}}\n";
    std::fs::write(s2.join("main.log"), same_ts_main).unwrap();
    let outcome2 = scan_qoder_logs_in(&dir, &mut cache);
    assert_eq!(outcome2.snapshot.unwrap().used, 30.0);

    let _ = std::fs::remove_dir_all(&dir);
  }

  #[test]
  fn snapshot_computes_trae_recent_windows_and_minimax_next_expiry() {
    let conn = in_memory_credit_db();
    let today = NaiveDate::from_ymd_opt(2026, 12, 15).unwrap();
    let now = 1_797_321_600_000i64; // 2026-12-15T08:00:00Z

    // TRAE: 含 7 天内（12-09、12-15）、30 天内（11-16）、超过 30 天（11-15）与未来脏日期（12-16）
    for (id, day, minor) in [
      ("a", "2026-12-15", 1000i64),
      ("b", "2026-12-09", 400),
      ("c", "2026-12-08", 2000),
      ("d", "2026-11-16", 300),
      ("e", "2026-11-15", 9999),
      ("f", "2026-12-16", 8888),
    ] {
      conn
        .execute(
          "INSERT INTO agent_trae_credit_events (profile_id, id, day, amount_minor) VALUES ('p', ?1, ?2, ?3)",
          params![id, day, minor],
        )
        .unwrap();
    }

    // MiniMax: 已过期、已用完、同一最早到期日两笔、较晚到期、超过 10 年哨兵
    for (kind, granted, expires, used, amount) in [
      (1, 1, now - DAY_MS, 0, 5000),
      (1, 2, now + DAY_MS, 4000, 4000),
      (2, 3, now + 5 * DAY_MS, 1000, 4000),
      (3, 4, now + 5 * DAY_MS, 500, 1500),
      (2, 5, now + 20 * DAY_MS, 0, 10000),
      (2, 6, now + MAX_EXPIRY_HORIZON_MS + DAY_MS, 0, 99999),
    ] {
      conn
        .execute(
          "INSERT INTO agent_minimax_grants (profile_id, kind, granted, expires, used, amount, updated_at) VALUES ('p', ?1, ?2, ?3, ?4, ?5, ?6)",
          params![kind, granted, expires, used, amount, now],
        )
        .unwrap();
    }

    let raw = read_raw_snapshot_at(&conn, "p", now, today).unwrap();
    assert_eq!(raw.trae.recent_7d_used_minor, 1400);
    assert_eq!(raw.trae.recent_30d_used_minor, 3700);
    assert_eq!(
      raw.minimax_next_expiry,
      Some(MiniMaxExpiry {
        expires_at: now + 5 * DAY_MS,
        remaining_minor: 4000,
      })
    );

    // 验证前端契约的精确 camelCase JSON 键名
    let json = serde_json::to_value(into_credit_usage(
      raw,
      false,
      now,
      CreditPlatformStatuses {
        trae: neutral_status(None, now, ""),
        qoder: neutral_status(None, now, ""),
        minimax: neutral_status(None, now, ""),
      },
    ))
    .unwrap();
    assert_eq!(json["trae"]["recent7dUsedMinor"], 1400);
    assert_eq!(json["trae"]["recent30dUsedMinor"], 3700);
    assert_eq!(json["minimaxNextExpiry"]["expiresAt"], now + 5 * DAY_MS);
    assert_eq!(json["minimaxNextExpiry"]["remainingMinor"], 4000);

    // 若仅剩超长哨兵批次，不返回近期到期提醒
    let conn2 = in_memory_credit_db();
    conn2
      .execute(
        "INSERT INTO agent_minimax_grants (profile_id, kind, granted, expires, used, amount, updated_at) VALUES ('p', 2, 1, ?1, 0, 1000, ?2)",
        params![now + MAX_EXPIRY_HORIZON_MS + DAY_MS, now],
      )
      .unwrap();
    assert_eq!(read_raw_snapshot_at(&conn2, "p", now, today).unwrap().minimax_next_expiry, None);

    // 若存在 amount 为 NULL 的不完整批次，不返回到期提醒
    let conn3 = in_memory_credit_db();
    conn3
      .execute(
        "INSERT INTO agent_minimax_grants (profile_id, kind, granted, expires, used, amount, updated_at) VALUES ('p', 2, 1, ?1, 100, 1000, ?2), ('p', 2, 2, ?1, 50, NULL, ?2)",
        params![now + 2 * DAY_MS, now],
      )
      .unwrap();
    assert_eq!(read_raw_snapshot_at(&conn3, "p", now, today).unwrap().minimax_next_expiry, None);
  }

  #[test]
  fn minimax_status_flags_stale_when_signin_is_newer_than_details_cache() {
    let old_obs = DateTime::parse_from_rfc3339("2026-12-12T18:05:21Z").unwrap().timestamp_millis();
    let signin_at = DateTime::parse_from_rfc3339("2026-12-15T06:26:09Z").unwrap().timestamp_millis();
    let scan = MiniMaxScanOutcome {
      dir_exists: true,
      signin_claimed_at: Some(signin_at),
      signin_points: Some(400),
      ..Default::default()
    };
    let status = build_minimax_status(&scan, true, Some(old_obs), Some(signin_at), signin_at + 10_000);
    assert_eq!(status.status, "stale");
    assert!(status.detail.contains("+400"));
    assert_eq!(status.source_observed_at, Some(old_obs));
    assert!(status.hint.unwrap().contains("积分明细"));
  }

  #[test]
  fn minimax_cache_keys_accept_new_code_domain_and_reject_lookalikes() {
    let credit = MINIMAX_CREDIT_DETAILS_PATH;
    assert!(minimax_cache_key_matches("1/0/https://agent.minimax.cn/minimax-cloud/api/v1/credit/details?page_number=1", credit));
    assert!(minimax_cache_key_matches("1/0/https://code.minimax.cn/minimax-cloud/api/v1/credit/details?page_size=20", credit));
    assert!(minimax_cache_key_matches("https://code.minimax.cn/minimax-cloud/api/v1/credit/details", credit));
    assert!(!minimax_cache_key_matches("1/0/https://code.minimax.cn/minimax-cloud/api/v1/credit/details-extra", credit));
    assert!(!minimax_cache_key_matches("1/0/https://evil.example/?https://code.minimax.cn/minimax-cloud/api/v1/credit/details", credit));
    assert!(!minimax_cache_key_matches("1/0/https://code.minimax.cn.evil.example/minimax-cloud/api/v1/credit/details", credit));
  }

  #[test]
  fn qoder_missing_add_on_and_inactive_plan_keep_history() {
    let active = r#"[2026-12-18T06:24:00.000Z] [INFO] 用量响应摘要 {"operation":"account.getQuotaUsage","status":200,"qoderUsage":{"userType":"personal","usageType":"credits","userQuota":{"total":100,"used":100,"remaining":0,"cap":"missing"},"addOnQuota":"missing"}}"#;
    let snapshot = qoder_snapshot(active).expect("字符串 missing 的附加包不应导致解析失败");
    assert_eq!((snapshot.used, snapshot.total, snapshot.remaining, snapshot.plan_inactive), (100.0, 100.0, 0.0, false));

    let inactive_line = r#"[2026-12-25T10:34:39.510Z] [INFO] 用量响应摘要 {"operation":"account.getQuotaUsage","status":200,"qoderUsage":{"userType":"invalid","usageType":"credits","isQuotaExceeded":true,"userQuota":{"total":0,"used":0,"remaining":0,"cap":"missing","available":"missing"},"addOnQuota":"missing","orgResourcePackage":"missing"},"enterpriseUsage":"missing"}"#;
    let inactive = qoder_snapshot(inactive_line).expect("失效额度也应解析出快照");
    assert!(inactive.plan_inactive);

    let conn = in_memory_credit_db();
    assert!(save_qoder_snapshot(&conn, "p", &snapshot).unwrap());
    assert!(save_qoder_snapshot(&conn, "p", &inactive).unwrap());
    let stored = read_raw_snapshot(&conn, "p").unwrap().qoder.unwrap();
    assert_eq!((stored.used, stored.total, stored.remaining), (100.0, 100.0, 0.0), "失效额度不得清零历史记录");
    assert!(stored.plan_inactive);
    assert_eq!(stored.observed_at, inactive.observed_at);
    assert!(!save_qoder_snapshot(&conn, "p", &inactive).unwrap(), "同一时间戳不应重复记为更新");
    let json = serde_json::to_value(&stored).unwrap();
    assert_eq!(json["planInactive"], true);

    // 没有历史记录时如实保存 0/0/0。
    let fresh = in_memory_credit_db();
    assert!(save_qoder_snapshot(&fresh, "p", &inactive).unwrap());
    assert_eq!(read_raw_snapshot(&fresh, "p").unwrap().qoder.unwrap().total, 0.0);
  }

  #[cfg(windows)]
  #[test]
  #[ignore = "launches real Qoder on a hidden Windows desktop and shuts down its job object"]
  fn qoder_hidden_desktop_sync_roundtrip() {
    let exe = crate::agent_workbench::resolve_signed_agent_executable("qoder").expect("resolve signed Qoder.exe");
    println!("Resolved signed Qoder executable: {}", exe.display());
    assert!(
      !credit_runner::is_executable_running(&exe).unwrap(),
      "Qoder 正在运行，请先关闭 Qoder 再执行后台启停测试"
    );
    let before = scan_qoder_logs().snapshot.map(|s| s.observed_at);
    let (scan, clean_exit, exited_early, remaining, exit_code) =
      refresh_qoder_on_hidden_desktop(&exe, before).expect("hidden desktop refresh");
    println!(
      "Qoder hidden sync finished: clean_exit={clean_exit}, exited_early={exited_early}, exit_code={exit_code:?} (hex={}), remaining={remaining}, snapshot={:?}",
      exit_code.map(|c| format!("0x{c:08x}")).unwrap_or_else(|| "none".into()),
      scan.snapshot
    );
    assert!(clean_exit && remaining == 0, "同步结束后不得残留 Qoder 后台进程");
    let snap = scan.snapshot.expect("应读取到 Qoder 额度快照");
    assert!(
      before.is_none_or(|prev| snap.observed_at > prev),
      "应产生比启动前 ({before:?}) 更新的快照，实际 {}",
      snap.observed_at
    );
  }
}
