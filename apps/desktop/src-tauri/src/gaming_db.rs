//! 管理游戏生涯数据库、游戏库和游玩会话的本机事务。

use crate::gaming_steam::{
  read_steam_connection_status, SteamConnectionStatus, SystemSteamCredentialStore,
};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::AppHandle;
use uuid::Uuid;

const GAMING_DB_FILENAME: &str = "gaming-life.sqlite3";

const MIGRATIONS: &[(i64, &str, &str)] = &[
  (
    1,
    "0001_initial.sql",
    include_str!("../migrations/gaming/0001_initial.sql"),
  ),
  (
    2,
    "0002_manual_records.sql",
    include_str!("../migrations/gaming/0002_manual_records.sql"),
  ),
  (
    3,
    "0003_library_and_ownership.sql",
    include_str!("../migrations/gaming/0003_library_and_ownership.sql"),
  ),
  (
    4,
    "0004_scan_and_process_tracking.sql",
    include_str!("../migrations/gaming/0004_scan_and_process_tracking.sql"),
  ),
  (
    5,
    "0005_process_tracking_heartbeat.sql",
    include_str!("../migrations/gaming/0005_process_tracking_heartbeat.sql"),
  ),
];

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GamingPlatformInfo {
  pub id: String,
  pub display_name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GamingEntryRecord {
  pub id: String,
  pub game_id: String,
  pub title: String,
  pub platform_id: String,
  pub account_id: String,
  pub external_game_id: String,
  pub preferred_source: String,
  pub category: String,
  pub excluded: bool,
  pub ownership_status: String,
  pub library_source: String,
  pub cover_url: Option<String>,
  pub playtime_known: bool,
  pub last_synced_at: Option<i64>,
  pub latest_manual_played_date: Option<String>,
  pub manual_log_count: i64,
  pub session_count: i64,
  pub install_dir: Option<String>,
  pub executable_path: Option<String>,
  pub tracker_enabled: bool,
  pub tracker_process_name: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProcessTrackingConfig {
  pub entry_id: String,
  pub enabled: bool,
  pub process_name: String,
  pub executable_path: Option<String>,
  pub created_at: i64,
  pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SetProcessTrackingInput {
  pub entry_id: String,
  pub enabled: bool,
  pub process_name: String,
  pub executable_path: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PlaytimeSnapshotRecord {
  pub entry_id: String,
  pub source: String,
  pub observed_at: i64,
  pub lifetime_seconds: i64,
  pub recent_14d_seconds: Option<i64>,
  pub last_played_at: Option<i64>,
  pub original_unit: String,
  pub precision: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ManualPlaytimeLogRecord {
  pub id: String,
  pub entry_id: String,
  pub game_id: String,
  pub title: String,
  pub platform_id: String,
  pub played_date: String,
  pub duration_seconds: i64,
  pub original_unit: String,
  pub has_explicit_time_range: bool,
  pub started_at: Option<i64>,
  pub ended_at: Option<i64>,
  pub note: Option<String>,
  pub created_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PlaySessionRecord {
  pub entry_id: String,
  pub source: String,
  pub source_session_id: String,
  pub started_at: i64,
  pub ended_at: i64,
  pub duration_seconds: i64,
  pub precision: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GamingCloudConnectedAccount {
  pub id: Option<String>,
  pub user_id: String,
  pub platform_id: String,
  pub external_id: String,
  pub disconnected_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GamingCloudEntry {
  pub id: Option<String>,
  pub user_id: String,
  pub platform_id: String,
  pub external_game_id: String,
  pub game_title: String,
  pub ownership_status: String,
  pub library_source: String,
  pub cover_url: Option<String>,
  pub playtime_known: bool,
  pub lifetime_seconds: i64,
  pub recent_14d_seconds: Option<i64>,
  pub last_played_at: Option<i64>,
  pub category: String,
  pub excluded: bool,
  pub install_dir: Option<String>,
  pub executable_path: Option<String>,
  pub last_synced_at: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GamingCloudSession {
  pub id: Option<String>,
  pub user_id: String,
  pub platform_id: String,
  pub external_game_id: String,
  pub source: String,
  pub source_session_id: String,
  pub started_at: i64,
  pub ended_at: i64,
  pub duration_seconds: i64,
  pub precision: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GamingCloudSyncBundle {
  pub entries: Vec<GamingCloudEntry>,
  pub accounts: Vec<GamingCloudConnectedAccount>,
  pub sessions: Vec<GamingCloudSession>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GamingCloudRestoreResult {
  pub restored_entries: usize,
  pub restored_accounts: usize,
  pub restored_sessions: usize,
  pub updated_entries: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GamingProfileData {
  pub profile_id: String,
  pub schema_version: i64,
  pub platforms: Vec<GamingPlatformInfo>,
  pub entries: Vec<GamingEntryRecord>,
  pub snapshots: Vec<PlaytimeSnapshotRecord>,
  pub manual_logs: Vec<ManualPlaytimeLogRecord>,
  pub sessions: Vec<PlaySessionRecord>,
  pub steam_connection: SteamConnectionStatus,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GamingPlaytimeRow {
  id: String,
  game_id: String,
  platform_id: String,
  category: String,
  excluded: bool,
  preferred_source: String,
  snapshot: Option<PlaytimeSnapshotRecord>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AddManualRecordInput {
  pub entry_id: Option<String>,
  pub title: String,
  pub platform_id: String,
  pub played_date: String,
  pub duration_seconds: i64,
  pub original_unit: String,
  pub started_at: Option<i64>,
  pub ended_at: Option<i64>,
  pub category: Option<String>,
  pub excluded: Option<bool>,
  pub ownership_status: Option<String>,
  pub note: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AddLibraryGameInput {
  pub title: String,
  pub platform_id: String,
  pub ownership_status: String,
  pub category: Option<String>,
  pub excluded: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LibraryGameAddedResult {
  pub entry_id: String,
  pub game_id: String,
  pub ownership_status: String,
  pub playtime_known: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ManualRecordSavedResult {
  pub log_id: String,
  pub entry_id: String,
  pub game_id: String,
  pub saved_as_session: bool,
  pub lifetime_seconds: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportLibraryItemInput {
  pub title: String,
  pub platform_id: String,
  pub ownership_status: String,
  pub lifetime_seconds: Option<i64>,
  pub original_unit: Option<String>,
  pub external_game_id: Option<String>,
  pub category: Option<String>,
  pub excluded: Option<bool>,
  pub last_played_at: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BatchImportLibraryResult {
  pub imported_at: i64,
  pub inserted_count: usize,
  pub duplicate_count: usize,
  pub invalid_count: usize,
}

pub(crate) struct XboxSyncMetadata {
  pub account_external_id: String,
  pub covers_by_title_id: std::collections::HashMap<String, String>,
}

pub fn normalize_profile_id(user_id: Option<&str>) -> String {
  match user_id.map(str::trim).filter(|s| !s.is_empty()) {
    Some(uid) => format!("user:{uid}"),
    None => "guest".to_string(),
  }
}

pub(crate) fn now_unix_seconds() -> i64 {
  SystemTime::now()
    .duration_since(UNIX_EPOCH)
    .map(|d| d.as_secs() as i64)
    .unwrap_or(1)
    .max(1)
}

fn is_leap_year(year: i32) -> bool {
  (year % 4 == 0 && year % 100 != 0) || (year % 400 == 0)
}

pub fn is_valid_calendar_date(date: &str) -> bool {
  let bytes = date.as_bytes();
  if bytes.len() != 10 || bytes[4] != b'-' || bytes[7] != b'-' {
    return false;
  }
  let year: i32 = match date[0..4].parse() {
    Ok(v) if (1970..=2100).contains(&v) => v,
    _ => return false,
  };
  let month: u32 = match date[5..7].parse() {
    Ok(v) if (1..=12).contains(&v) => v,
    _ => return false,
  };
  let day: u32 = match date[8..10].parse() {
    Ok(v) => v,
    _ => return false,
  };
  let max_day = match month {
    1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
    4 | 6 | 9 | 11 => 30,
    2 => {
      if is_leap_year(year) {
        29
      } else {
        28
      }
    }
    _ => return false,
  };
  (1..=max_day).contains(&day)
}

fn validate_category(category: &str) -> Result<&str, String> {
  match category {
    "game" | "software" | "unclassified" => Ok(category),
    _ => Err(format!("无效条目分类：{category}")),
  }
}

fn validate_original_unit(unit: &str) -> Result<&str, String> {
  match unit {
    "minutes" | "seconds" => Ok(unit),
    _ => Err(format!("无效时长单位：{unit}")),
  }
}

pub(crate) fn validate_ownership_status(status: &str) -> Result<&str, String> {
  match status {
    "owned" | "subscription" | "installed_only" | "played_only" | "manual_added" => Ok(status),
    _ => Err(format!("无效拥有状态：{status}")),
  }
}

pub struct GamingRepository {
  db_path: PathBuf,
}

impl GamingRepository {
  pub fn open(db_path: PathBuf) -> Result<Self, String> {
    let repo = Self { db_path };
    let mut conn = repo.open_connection()?;
    Self::run_migrations(&mut conn)?;
    Ok(repo)
  }

  pub fn open_for_app(app: &AppHandle) -> Result<Self, String> {
    Self::open(crate::db_support::workbench_database_path(app, "PH_GAMING_DB_DIR", GAMING_DB_FILENAME)?)
  }

  pub(crate) fn open_connection(&self) -> Result<Connection, String> {
    let conn = crate::db_support::open_database_connection(&self.db_path, "游戏生涯", false)?;
    let fk_enabled: i64 = conn
      .query_row("PRAGMA foreign_keys;", [], |row| row.get(0))
      .map_err(|e| format!("校验 SQLite 外键开关失败：{e}"))?;
    if fk_enabled != 1 {
      return Err("SQLite 外键约束未启用，已中止访问".to_string());
    }

    Ok(conn)
  }

  fn run_migrations(conn: &mut Connection) -> Result<i64, String> {
    let current_version: i64 = conn
      .query_row("PRAGMA user_version", [], |r| r.get(0))
      .unwrap_or(0);
    if current_version >= 5 {
      return Ok(current_version);
    }

    conn
      .execute_batch(
        "CREATE TABLE IF NOT EXISTS gaming_schema_migrations (
          version INTEGER PRIMARY KEY NOT NULL,
          name TEXT NOT NULL,
          applied_at INTEGER NOT NULL CHECK (applied_at > 0)
        ) STRICT;",
      )
      .map_err(|e| format!("初始化迁移版本表失败：{e}"))?;

    for &(version, name, sql) in MIGRATIONS {
      let already_applied: bool = conn
        .query_row(
          "SELECT 1 FROM gaming_schema_migrations WHERE version = ?1",
          params![version],
          |_| Ok(true),
        )
        .optional()
        .map_err(|e| format!("查询迁移版本 {version} 失败：{e}"))?
        .unwrap_or(false);

      if already_applied {
        continue;
      }

      let tx = conn
        .transaction()
        .map_err(|e| format!("开启迁移事务 {name} 失败：{e}"))?;

      tx.execute_batch(sql)
        .map_err(|e| format!("执行迁移 {name} 失败（已回滚）：{e}"))?;

      tx.execute(
        "INSERT INTO gaming_schema_migrations (version, name, applied_at) VALUES (?1, ?2, ?3)",
        params![version, name, now_unix_seconds()],
      )
      .map_err(|e| format!("记录迁移版本 {name} 失败（已回滚）：{e}"))?;

      tx.pragma_update(None, "user_version", version)
        .map_err(|e| format!("更新 user_version 失败（已回滚）：{e}"))?;

      tx.commit()
        .map_err(|e| format!("提交迁移事务 {name} 失败：{e}"))?;
    }

    let current_version: i64 = conn
      .query_row(
        "SELECT COALESCE(MAX(version), 0) FROM gaming_schema_migrations",
        [],
        |row| row.get(0),
      )
      .map_err(|e| format!("读取当前迁移版本失败：{e}"))?;

    Ok(current_version)
  }

  fn get_playtime_summary(&self, profile_id: &str) -> Result<Vec<GamingPlaytimeRow>, String> {
    let conn = self.open_connection()?;
    let mut stmt = conn
      .prepare(
        "SELECT e.id, e.game_id, a.platform_id, COALESCE(c.category, 'unclassified'),
                COALESCE(c.excluded, 0), e.preferred_source,
                s.observed_at, s.lifetime_seconds, s.recent_14d_seconds,
                s.last_played_at, s.original_unit, s.precision
         FROM game_platform_entries e
         JOIN game_accounts a ON a.id = e.account_id AND a.profile_id = e.profile_id
         LEFT JOIN game_categories c ON c.game_id = e.game_id
         LEFT JOIN playtime_snapshots s ON s.entry_id = e.id
           AND s.source = e.preferred_source
           AND s.observed_at = (SELECT MAX(p.observed_at) FROM playtime_snapshots p
                                WHERE p.entry_id = e.id AND p.source = e.preferred_source)
         WHERE e.profile_id = ?1",
      )
      .map_err(|e| format!("查询全平台累计时长失败：{e}"))?;
    let rows = stmt.query_map(params![profile_id], |row| {
      let id: String = row.get(0)?;
      let preferred_source: String = row.get(5)?;
      let snapshot = match row.get::<_, Option<i64>>(6)? {
        Some(observed_at) => Some(PlaytimeSnapshotRecord {
          entry_id: id.clone(),
          source: preferred_source.clone(),
          observed_at,
          lifetime_seconds: row.get(7)?,
          recent_14d_seconds: row.get(8)?,
          last_played_at: row.get(9)?,
          original_unit: row.get(10)?,
          precision: row.get(11)?,
        }),
        None => None,
      };
      Ok(GamingPlaytimeRow {
        id,
        game_id: row.get(1)?,
        platform_id: row.get(2)?,
        category: row.get(3)?,
        excluded: row.get(4)?,
        preferred_source,
        snapshot,
      })
    }).map_err(|e| format!("读取全平台累计时长失败：{e}"))?;
    rows.collect::<rusqlite::Result<Vec<_>>>()
      .map_err(|e| format!("解析全平台累计时长失败：{e}"))
  }

  pub fn get_overview(&self, profile_id: &str) -> Result<GamingProfileData, String> {
    let conn = self.open_connection()?;

    let schema_version: i64 = conn
      .query_row(
        "SELECT COALESCE(MAX(version), 0) FROM gaming_schema_migrations",
        [],
        |row| row.get(0),
      )
      .map_err(|e| format!("读取数据库架构版本失败：{e}"))?;

    let platforms = {
      let mut stmt = conn
        .prepare("SELECT id, display_name FROM game_platforms ORDER BY rowid ASC")
        .map_err(|e| format!("查询平台列表失败：{e}"))?;
      let rows = stmt
        .query_map([], |row| {
          Ok(GamingPlatformInfo {
            id: row.get(0)?,
            display_name: row.get(1)?,
          })
        })
        .map_err(|e| format!("读取平台列表失败：{e}"))?;
      let mut items = Vec::new();
      for r in rows {
        items.push(r.map_err(|e| format!("解析平台行失败：{e}"))?);
      }
      items
    };

    let entries = {
      let mut stmt = conn
        .prepare(
          "SELECT
             e.id,
             e.game_id,
             g.title,
             a.platform_id,
             e.account_id,
             e.external_game_id,
             e.preferred_source,
             COALESCE(c.category, 'unclassified') AS category,
             COALESCE(c.excluded, 0) AS excluded,
             COALESCE(lm.ownership_status, CASE WHEN e.preferred_source = 'manual' THEN 'manual_added' ELSE 'played_only' END) AS ownership_status,
             COALESCE(lm.library_source, e.preferred_source) AS library_source,
             lm.cover_url,
             COALESCE(lm.playtime_known, 1) AS playtime_known,
             lm.last_synced_at,
             (SELECT MAX(m.played_date) FROM manual_playtime_logs m WHERE m.entry_id = e.id) AS latest_manual_played_date,
             (SELECT COUNT(1) FROM manual_playtime_logs m WHERE m.entry_id = e.id) AS manual_log_count,
             (SELECT COUNT(1) FROM play_sessions s WHERE s.entry_id = e.id) AS session_count,
             lm.install_dir,
             lm.executable_path,
             COALESCE(tc.enabled, 0) AS tracker_enabled,
             tc.process_name AS tracker_process_name
           FROM game_platform_entries e
           INNER JOIN games g
             ON g.id = e.game_id AND g.profile_id = e.profile_id
           INNER JOIN game_accounts a
             ON a.id = e.account_id AND a.profile_id = e.profile_id
           LEFT JOIN game_categories c
             ON c.game_id = g.id
           LEFT JOIN game_entry_library_meta lm
             ON lm.entry_id = e.id
           LEFT JOIN game_process_tracking_configs tc
             ON tc.entry_id = e.id
           WHERE e.profile_id = ?1
           ORDER BY g.title COLLATE NOCASE ASC, a.platform_id ASC",
        )
        .map_err(|e| format!("查询游戏条目失败：{e}"))?;

      let rows = stmt
        .query_map(params![profile_id], |row| {
          let excluded_int: i64 = row.get(8)?;
          let playtime_known_int: i64 = row.get(12)?;
          let tracker_enabled_int: i64 = row.get(19)?;
          Ok(GamingEntryRecord {
            id: row.get(0)?,
            game_id: row.get(1)?,
            title: row.get(2)?,
            platform_id: row.get(3)?,
            account_id: row.get(4)?,
            external_game_id: row.get(5)?,
            preferred_source: row.get(6)?,
            category: row.get(7)?,
            excluded: excluded_int != 0,
            ownership_status: row.get(9)?,
            library_source: row.get(10)?,
            cover_url: row.get(11)?,
            playtime_known: playtime_known_int != 0,
            last_synced_at: row.get(13)?,
            latest_manual_played_date: row.get(14)?,
            manual_log_count: row.get(15)?,
            session_count: row.get(16)?,
            install_dir: row.get(17)?,
            executable_path: row.get(18)?,
            tracker_enabled: tracker_enabled_int != 0,
            tracker_process_name: row.get(20)?,
          })
        })
        .map_err(|e| format!("读取游戏条目失败：{e}"))?;

      let mut items = Vec::new();
      for r in rows {
        items.push(r.map_err(|e| format!("解析游戏条目失败：{e}"))?);
      }
      items
    };

    let snapshots = {
      let mut stmt = conn
        .prepare(
          "SELECT
             s.entry_id,
             s.source,
             s.observed_at,
             s.lifetime_seconds,
             s.recent_14d_seconds,
             s.last_played_at,
             s.original_unit,
             s.precision
           FROM playtime_snapshots s
           INNER JOIN game_platform_entries e
             ON e.id = s.entry_id
           WHERE e.profile_id = ?1
           ORDER BY s.observed_at ASC",
        )
        .map_err(|e| format!("查询时长快照失败：{e}"))?;

      let rows = stmt
        .query_map(params![profile_id], |row| {
          Ok(PlaytimeSnapshotRecord {
            entry_id: row.get(0)?,
            source: row.get(1)?,
            observed_at: row.get(2)?,
            lifetime_seconds: row.get(3)?,
            recent_14d_seconds: row.get(4)?,
            last_played_at: row.get(5)?,
            original_unit: row.get(6)?,
            precision: row.get(7)?,
          })
        })
        .map_err(|e| format!("读取时长快照失败：{e}"))?;

      let mut items = Vec::new();
      for r in rows {
        items.push(r.map_err(|e| format!("解析时长快照失败：{e}"))?);
      }
      items
    };

    let manual_logs = {
      let mut stmt = conn
        .prepare(
          "SELECT
             m.id,
             m.entry_id,
             e.game_id,
             g.title,
             a.platform_id,
             m.played_date,
             m.duration_seconds,
             m.original_unit,
             m.has_explicit_time_range,
             ps.started_at,
             ps.ended_at,
             m.note,
             m.created_at
           FROM manual_playtime_logs m
           INNER JOIN game_platform_entries e
             ON e.id = m.entry_id
           INNER JOIN games g
             ON g.id = e.game_id AND g.profile_id = e.profile_id
           INNER JOIN game_accounts a
             ON a.id = e.account_id AND a.profile_id = e.profile_id
           LEFT JOIN play_sessions ps
             ON ps.entry_id = m.entry_id
            AND ps.source = 'manual'
            AND ps.source_session_id = m.source_session_id
           WHERE e.profile_id = ?1
           ORDER BY m.played_date DESC, m.created_at DESC",
        )
        .map_err(|e| format!("查询手动补录记录失败：{e}"))?;

      let rows = stmt
        .query_map(params![profile_id], |row| {
          let has_range_int: i64 = row.get(8)?;
          Ok(ManualPlaytimeLogRecord {
            id: row.get(0)?,
            entry_id: row.get(1)?,
            game_id: row.get(2)?,
            title: row.get(3)?,
            platform_id: row.get(4)?,
            played_date: row.get(5)?,
            duration_seconds: row.get(6)?,
            original_unit: row.get(7)?,
            has_explicit_time_range: has_range_int != 0,
            started_at: row.get(9)?,
            ended_at: row.get(10)?,
            note: row.get(11)?,
            created_at: row.get(12)?,
          })
        })
        .map_err(|e| format!("读取手动补录记录失败：{e}"))?;

      let mut items = Vec::new();
      for r in rows {
        items.push(r.map_err(|e| format!("解析手动补录记录失败：{e}"))?);
      }
      items
    };

    let sessions = {
      let mut stmt = conn
        .prepare(
          "SELECT
             ps.entry_id,
             ps.source,
             ps.source_session_id,
             ps.started_at,
             ps.ended_at,
             ps.duration_seconds,
             ps.precision
           FROM play_sessions ps
           INNER JOIN game_platform_entries e
             ON e.id = ps.entry_id
           WHERE e.profile_id = ?1
           ORDER BY ps.started_at DESC",
        )
        .map_err(|e| format!("查询游玩会话失败：{e}"))?;

      let rows = stmt
        .query_map(params![profile_id], |row| {
          Ok(PlaySessionRecord {
            entry_id: row.get(0)?,
            source: row.get(1)?,
            source_session_id: row.get(2)?,
            started_at: row.get(3)?,
            ended_at: row.get(4)?,
            duration_seconds: row.get(5)?,
            precision: row.get(6)?,
          })
        })
        .map_err(|e| format!("读取游玩会话失败：{e}"))?;

      let mut items = Vec::new();
      for r in rows {
        items.push(r.map_err(|e| format!("解析游玩会话失败：{e}"))?);
      }
      items
    };

    let cred_store = SystemSteamCredentialStore;
    let steam_connection = read_steam_connection_status(self, &cred_store, profile_id)?;

    Ok(GamingProfileData {
      profile_id: profile_id.to_string(),
      schema_version,
      platforms,
      entries,
      snapshots,
      manual_logs,
      sessions,
      steam_connection,
    })
  }

  pub fn add_manual_record(
    &self,
    profile_id: &str,
    input: AddManualRecordInput,
  ) -> Result<ManualRecordSavedResult, String> {
    let trimmed_title = input.title.trim();
    if trimmed_title.is_empty() {
      return Err("游戏名称不能为空".to_string());
    }
    if trimmed_title.chars().count() > 160 {
      return Err("游戏名称不能超过 160 个字符".to_string());
    }

    let trimmed_date = input.played_date.trim();
    if !is_valid_calendar_date(trimmed_date) {
      return Err("游玩日期必须为有效的公历日期（YYYY-MM-DD）".to_string());
    }

    if input.duration_seconds <= 0 {
      return Err("游玩时长必须大于 0".to_string());
    }
    if input.duration_seconds > 365 * 24 * 3600 * 10 {
      return Err("单次补录时长超出合理上限".to_string());
    }

    let original_unit = validate_original_unit(input.original_unit.trim())?;
    let category = match input.category.as_deref() {
      Some(c) => validate_category(c.trim())?,
      None => "game",
    };
    let ownership_status = match input.ownership_status.as_deref() {
      Some(s) => validate_ownership_status(s.trim())?,
      None => "played_only",
    };
    let excluded = input.excluded.unwrap_or(false);
    let note = input
      .note
      .as_deref()
      .map(str::trim)
      .filter(|s| !s.is_empty())
      .map(str::to_string);

    let explicit_range = match (input.started_at, input.ended_at) {
      (None, None) => None,
      (Some(start), Some(end)) => {
        if start <= 0 || end <= start {
          return Err("结束时间必须晚于开始时间".to_string());
        }
        let span = end - start;
        if input.duration_seconds > span {
          return Err("游玩时长不能超过填写的起止时间跨度".to_string());
        }
        Some((start, end))
      }
      _ => {
        return Err("起止时间必须同时填写，或均留空以保存为补录记录".to_string());
      }
    };

    let mut conn = self.open_connection()?;
    let tx = conn
      .transaction()
      .map_err(|e| format!("开启补录保存事务失败：{e}"))?;

    // 1. 确认平台合法存在
    let platform_exists: bool = tx
      .query_row(
        "SELECT 1 FROM game_platforms WHERE id = ?1",
        params![input.platform_id],
        |_| Ok(true),
      )
      .optional()
      .map_err(|e| format!("校验平台失败：{e}"))?
      .unwrap_or(false);
    if !platform_exists {
      return Err(format!("不支持的平台标识：{}", input.platform_id));
    }

    // 2. 获取或创建该账号在对应平台下的本机手动账户
    let manual_account_id: String = match tx
      .query_row(
        "SELECT id FROM game_accounts
         WHERE profile_id = ?1 AND platform_id = ?2 AND external_id = 'manual'",
        params![profile_id, input.platform_id],
        |row| row.get::<_, String>(0),
      )
      .optional()
      .map_err(|e| format!("查询本机手动平台账户失败：{e}"))?
    {
      Some(existing) => existing,
      None => {
        let new_account_id = Uuid::new_v4().to_string();
        tx.execute(
          "INSERT INTO game_accounts (id, profile_id, platform_id, external_id, disconnected_at)
           VALUES (?1, ?2, ?3, 'manual', NULL)",
          params![new_account_id, profile_id, input.platform_id],
        )
        .map_err(|e| format!("创建本机手动平台账户失败：{e}"))?;
        new_account_id
      }
    };

    // 3. 解析目标手动 entry_id / game_id：
    //    - 若显式传入 entry_id，严格校验其属于当前 profile_id；若指向的是平台同步条目（非 manual），则保留原平台条目，
    //      并在本机手动账户下关联同一 game_id 创建/复用手动条目，实现双来源共存；
    //    - 否则仅在同一 (profile_id, manual_account_id) 下按精确标题复用手动条目；若同平台已存在同步游戏，关联同一 game_id。
    let (entry_id, game_id) = if let Some(req_entry_id) = input
      .entry_id
      .as_deref()
      .map(str::trim)
      .filter(|s| !s.is_empty())
    {
      let found: Option<(String, String, String, String)> = tx
        .query_row(
          "SELECT e.id, e.game_id, a.platform_id, e.preferred_source
           FROM game_platform_entries e
           INNER JOIN game_accounts a
             ON a.id = e.account_id AND a.profile_id = e.profile_id
           WHERE e.id = ?1 AND e.profile_id = ?2",
          params![req_entry_id, profile_id],
          |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        )
        .optional()
        .map_err(|e| format!("校验指定游戏条目失败：{e}"))?;

      match found {
        Some((eid, gid, pid, pref_src)) => {
          if pid != input.platform_id {
            return Err("指定条目的平台与表单所选平台不一致".to_string());
          }
          if pref_src == "manual" {
            (eid, gid)
          } else {
            // 对平台同步条目补充手动记录时，保留原平台条目，在 manual 账户下创建/复用同 game_id 条目
            let sibling_manual: Option<String> = tx
              .query_row(
                "SELECT id FROM game_platform_entries
                 WHERE profile_id = ?1 AND account_id = ?2 AND game_id = ?3
                 LIMIT 1",
                params![profile_id, manual_account_id, gid],
                |row| row.get(0),
              )
              .optional()
              .map_err(|e| format!("查询同游戏手动条目失败：{e}"))?;

            if let Some(manual_eid) = sibling_manual {
              (manual_eid, gid)
            } else {
              let new_entry_id = Uuid::new_v4().to_string();
              let external_game_id = format!("manual:{new_entry_id}");
              tx.execute(
                "INSERT INTO game_platform_entries
                   (id, profile_id, account_id, game_id, external_game_id, preferred_source)
                 VALUES (?1, ?2, ?3, ?4, ?5, 'manual')",
                params![new_entry_id, profile_id, manual_account_id, gid, external_game_id],
              )
              .map_err(|e| format!("创建同游戏手动补录条目失败：{e}"))?;
              (new_entry_id, gid)
            }
          }
        }
        None => return Err("目标游戏条目不存在或不属于当前账号".to_string()),
      }
    } else {
      let existing_same_platform: Option<(String, String)> = tx
        .query_row(
          "SELECT e.id, e.game_id
           FROM game_platform_entries e
           INNER JOIN games g
             ON g.id = e.game_id AND g.profile_id = e.profile_id
           WHERE e.profile_id = ?1
             AND e.account_id = ?2
             AND lower(trim(g.title)) = lower(trim(?3))
           LIMIT 1",
          params![profile_id, manual_account_id, trimmed_title],
          |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()
        .map_err(|e| format!("查询同平台手动条目失败：{e}"))?;

      if let Some((eid, gid)) = existing_same_platform {
        (eid, gid)
      } else {
        // 检查同一平台是否已有平台同步的同名游戏；若有则关联到同一 game_id，双来源共存且防重叠相加
        let existing_synced_same_platform_game: Option<String> = tx
          .query_row(
            "SELECT e.game_id
             FROM game_platform_entries e
             INNER JOIN game_accounts a
               ON a.id = e.account_id AND a.profile_id = e.profile_id
             INNER JOIN games g
               ON g.id = e.game_id AND g.profile_id = e.profile_id
             WHERE e.profile_id = ?1
               AND a.platform_id = ?2
               AND a.external_id != 'manual'
               AND lower(trim(g.title)) = lower(trim(?3))
             LIMIT 1",
            params![profile_id, input.platform_id, trimmed_title],
            |row| row.get(0),
          )
          .optional()
          .map_err(|e| format!("查询同平台同步游戏失败：{e}"))?;

        let new_game_id = if let Some(existing_gid) = existing_synced_same_platform_game {
          existing_gid
        } else {
          let gid = Uuid::new_v4().to_string();
          tx.execute(
            "INSERT INTO games (id, profile_id, title) VALUES (?1, ?2, ?3)",
            params![gid, profile_id, trimmed_title],
          )
          .map_err(|e| format!("保存游戏条目失败：{e}"))?;

          tx.execute(
            "INSERT INTO game_categories (game_id, category, excluded) VALUES (?1, ?2, ?3)",
            params![gid, category, if excluded { 1 } else { 0 }],
          )
          .map_err(|e| format!("保存游戏分类失败：{e}"))?;
          gid
        };

        let new_entry_id = Uuid::new_v4().to_string();
        let external_game_id = format!("manual:{new_entry_id}");

        tx.execute(
          "INSERT INTO game_platform_entries
             (id, profile_id, account_id, game_id, external_game_id, preferred_source)
           VALUES (?1, ?2, ?3, ?4, ?5, 'manual')",
          params![
            new_entry_id,
            profile_id,
            manual_account_id,
            new_game_id,
            external_game_id
          ],
        )
        .map_err(|e| format!("保存平台关联条目失败：{e}"))?;

        (new_entry_id, new_game_id)
      }
    };

    // 写入或更新手动条目的游戏库元数据（有补录时长 -> playtime_known = 1；不因仅有游玩记录反推拥有权）
    tx.execute(
      "INSERT INTO game_entry_library_meta
         (entry_id, ownership_status, library_source, cover_url, playtime_known, last_synced_at)
       VALUES (?1, ?2, 'manual', NULL, 1, NULL)
       ON CONFLICT(entry_id) DO UPDATE SET
         ownership_status = CASE WHEN ?3 = 1 THEN excluded.ownership_status ELSE game_entry_library_meta.ownership_status END,
         playtime_known = 1",
      params![
        entry_id,
        ownership_status,
        if input.ownership_status.is_some() { 1 } else { 0 }
      ],
    )
    .map_err(|e| format!("更新手动条目库元数据失败：{e}"))?;

    // 若用户在补录时明确修改了分类或排除标记，也同步更新该条目的分类表
    if input.category.is_some() || input.excluded.is_some() {
      let existing_cat: Option<(String, i64)> = tx
        .query_row(
          "SELECT category, excluded FROM game_categories WHERE game_id = ?1",
          params![game_id],
          |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()
        .map_err(|e| format!("读取当前分类状态失败：{e}"))?;

      let final_cat = input
        .category
        .as_deref()
        .map(str::trim)
        .unwrap_or_else(|| existing_cat.as_ref().map(|(c, _)| c.as_str()).unwrap_or("game"));
      let final_excluded = input
        .excluded
        .unwrap_or_else(|| existing_cat.as_ref().map(|(_, ex)| *ex != 0).unwrap_or(false));

      tx.execute(
        "INSERT INTO game_categories (game_id, category, excluded)
         VALUES (?1, ?2, ?3)
         ON CONFLICT(game_id) DO UPDATE SET category = excluded.category, excluded = excluded.excluded",
        params![game_id, final_cat, if final_excluded { 1 } else { 0 }],
      )
      .map_err(|e| format!("更新游戏分类失败：{e}"))?;
    }

    // 4. 写入补录明细；只有明确填写起止时间时，才同时写入 play_sessions
    let log_id = Uuid::new_v4().to_string();
    let created_at = now_unix_seconds();
    let (has_explicit_time_range, source_session_id) = match explicit_range {
      Some((started_at, ended_at)) => {
        tx.execute(
          "INSERT INTO play_sessions
             (entry_id, source, source_session_id, started_at, ended_at, duration_seconds, precision)
           VALUES (?1, 'manual', ?2, ?3, ?4, ?5, 'user_reported')",
          params![entry_id, log_id, started_at, ended_at, input.duration_seconds],
        )
        .map_err(|e| format!("保存起止时间会话失败：{e}"))?;
        (1_i64, Some(log_id.clone()))
      }
      None => (0_i64, None),
    };

    tx.execute(
      "INSERT INTO manual_playtime_logs
         (id, entry_id, played_date, duration_seconds, original_unit, has_explicit_time_range, source_session_id, note, created_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
      params![
        log_id,
        entry_id,
        trimmed_date,
        input.duration_seconds,
        original_unit,
        has_explicit_time_range,
        source_session_id,
        note,
        created_at
      ],
    )
    .map_err(|e| format!("保存手动补录明细失败：{e}"))?;

    // 5. 重算该条目的 manual 来源快照（不触碰其他平台来源，避免重叠相加）
    let lifetime_seconds = Self::recompute_manual_snapshot(&tx, &entry_id, original_unit)?;

    tx.commit()
      .map_err(|e| format!("提交补录事务失败：{e}"))?;

    Ok(ManualRecordSavedResult {
      log_id,
      entry_id,
      game_id,
      saved_as_session: explicit_range.is_some(),
      lifetime_seconds,
    })
  }

  fn recompute_manual_snapshot(
    tx: &rusqlite::Transaction<'_>,
    entry_id: &str,
    original_unit: &str,
  ) -> Result<i64, String> {
    let total_manual_seconds: i64 = tx
      .query_row(
        "SELECT COALESCE(SUM(duration_seconds), 0) FROM manual_playtime_logs WHERE entry_id = ?1",
        params![entry_id],
        |row| row.get(0),
      )
      .map_err(|e| format!("汇总补录时长失败：{e}"))?;

    let latest_session_end: Option<i64> = tx
      .query_row(
        "SELECT MAX(ended_at) FROM play_sessions WHERE entry_id = ?1 AND source = 'manual'",
        params![entry_id],
        |row| row.get(0),
      )
      .map_err(|e| format!("查询最近会话结束时间失败：{e}"))?;

    let prev_max_observed: Option<i64> = tx
      .query_row(
        "SELECT MAX(observed_at) FROM playtime_snapshots WHERE entry_id = ?1 AND source = 'manual'",
        params![entry_id],
        |row| row.get(0),
      )
      .map_err(|e| format!("查询历史快照时间戳失败：{e}"))?;

    let now = now_unix_seconds();
    let observed_at = match prev_max_observed {
      Some(prev) if prev >= now => prev + 1,
      _ => now,
    };

    tx.execute(
      "INSERT INTO playtime_snapshots
         (entry_id, source, observed_at, lifetime_seconds, recent_14d_seconds, last_played_at, original_unit, precision)
       VALUES (?1, 'manual', ?2, ?3, NULL, ?4, ?5, 'user_reported')",
      params![
        entry_id,
        observed_at,
        total_manual_seconds,
        latest_session_end,
        original_unit
      ],
    )
    .map_err(|e| format!("写入手动补录时长快照失败：{e}"))?;

    Ok(total_manual_seconds)
  }

  pub fn update_game_classification(
    &self,
    profile_id: &str,
    game_id: &str,
    category: &str,
    excluded: bool,
  ) -> Result<(), String> {
    let valid_cat = validate_category(category.trim())?;
    let mut conn = self.open_connection()?;
    let tx = conn
      .transaction()
      .map_err(|e| format!("开启分类更新事务失败：{e}"))?;

    let owns_game: bool = tx
      .query_row(
        "SELECT 1 FROM games WHERE id = ?1 AND profile_id = ?2",
        params![game_id, profile_id],
        |_| Ok(true),
      )
      .optional()
      .map_err(|e| format!("校验游戏归属失败：{e}"))?
      .unwrap_or(false);

    if !owns_game {
      return Err("目标游戏不存在或不属于当前账号".to_string());
    }

    tx.execute(
      "INSERT INTO game_categories (game_id, category, excluded)
       VALUES (?1, ?2, ?3)
       ON CONFLICT(game_id) DO UPDATE SET category = excluded.category, excluded = excluded.excluded",
      params![game_id, valid_cat, if excluded { 1 } else { 0 }],
    )
    .map_err(|e| format!("更新分类与排除状态失败：{e}"))?;

    tx.commit()
      .map_err(|e| format!("提交分类更新事务失败：{e}"))?;
    Ok(())
  }

  pub fn delete_manual_record(&self, profile_id: &str, log_id: &str) -> Result<(), String> {
    let mut conn = self.open_connection()?;
    let tx = conn
      .transaction()
      .map_err(|e| format!("开启删除补录事务失败：{e}"))?;

    let target: Option<(String, String, Option<String>, String)> = tx
      .query_row(
        "SELECT m.entry_id, e.game_id, m.source_session_id, m.original_unit
         FROM manual_playtime_logs m
         INNER JOIN game_platform_entries e ON e.id = m.entry_id
         WHERE m.id = ?1 AND e.profile_id = ?2",
        params![log_id, profile_id],
        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
      )
      .optional()
      .map_err(|e| format!("查询待删除补录记录失败：{e}"))?;

    let Some((entry_id, game_id, source_session_id, original_unit)) = target else {
      return Err("目标补录记录不存在或不属于当前账号".to_string());
    };

    tx.execute(
      "DELETE FROM manual_playtime_logs WHERE id = ?1",
      params![log_id],
    )
    .map_err(|e| format!("删除补录记录失败：{e}"))?;

    if let Some(session_id) = source_session_id {
      tx.execute(
        "DELETE FROM play_sessions
         WHERE entry_id = ?1 AND source = 'manual' AND source_session_id = ?2",
        params![entry_id, session_id],
      )
      .map_err(|e| format!("删除关联游玩会话失败：{e}"))?;
    }

    let remaining_manual_logs: i64 = tx
      .query_row(
        "SELECT COUNT(1) FROM manual_playtime_logs WHERE entry_id = ?1",
        params![entry_id],
        |row| row.get(0),
      )
      .map_err(|e| format!("检查剩余补录记录失败：{e}"))?;

    let other_source_snapshots: i64 = tx
      .query_row(
        "SELECT COUNT(1) FROM playtime_snapshots WHERE entry_id = ?1 AND source != 'manual'",
        params![entry_id],
        |row| row.get(0),
      )
      .map_err(|e| format!("检查其他来源快照失败：{e}"))?;

    if remaining_manual_logs > 0 {
      Self::recompute_manual_snapshot(&tx, &entry_id, &original_unit)?;
    } else if other_source_snapshots == 0 {
      // 纯手动条目且已无剩余记录，清理空条目与无关联游戏
      tx.execute(
        "DELETE FROM game_platform_entries WHERE id = ?1 AND profile_id = ?2",
        params![entry_id, profile_id],
      )
      .map_err(|e| format!("清理空手动条目失败：{e}"))?;

      let remaining_entries_for_game: i64 = tx
        .query_row(
          "SELECT COUNT(1) FROM game_platform_entries WHERE game_id = ?1 AND profile_id = ?2",
          params![game_id, profile_id],
          |row| row.get(0),
        )
        .map_err(|e| format!("检查游戏剩余关联条目失败：{e}"))?;

      if remaining_entries_for_game == 0 {
        tx.execute(
          "DELETE FROM games WHERE id = ?1 AND profile_id = ?2",
          params![game_id, profile_id],
        )
        .map_err(|e| format!("清理无关联游戏失败：{e}"))?;
      }
    } else {
      tx.execute(
        "DELETE FROM playtime_snapshots WHERE entry_id = ?1 AND source = 'manual'",
        params![entry_id],
      )
      .map_err(|e| format!("清理手动时长快照失败：{e}"))?;
    }

    tx.commit()
      .map_err(|e| format!("提交删除补录事务失败：{e}"))?;
    Ok(())
  }

  /// 手动添加游戏到「我的游戏库」（不填时长时 playtime_known = false，界面显示为「未知」而非「0 小时」）
  pub fn add_manual_library_game(
    &self,
    profile_id: &str,
    input: AddLibraryGameInput,
  ) -> Result<LibraryGameAddedResult, String> {
    let trimmed_title = input.title.trim();
    if trimmed_title.is_empty() {
      return Err("游戏名称不能为空".to_string());
    }
    if trimmed_title.chars().count() > 160 {
      return Err("游戏名称不能超过 160 个字符".to_string());
    }

    let ownership_status = validate_ownership_status(input.ownership_status.trim())?;
    let category = match input.category.as_deref() {
      Some(c) => validate_category(c.trim())?,
      None => "game",
    };
    let excluded = input.excluded.unwrap_or(false);

    let mut conn = self.open_connection()?;
    let tx = conn
      .transaction()
      .map_err(|e| format!("开启添加游戏库事务失败：{e}"))?;

    let platform_exists: bool = tx
      .query_row(
        "SELECT 1 FROM game_platforms WHERE id = ?1",
        params![input.platform_id],
        |_| Ok(true),
      )
      .optional()
      .map_err(|e| format!("校验平台失败：{e}"))?
      .unwrap_or(false);
    if !platform_exists {
      return Err(format!("不支持的平台标识：{}", input.platform_id));
    }

    let manual_account_id: String = match tx
      .query_row(
        "SELECT id FROM game_accounts
         WHERE profile_id = ?1 AND platform_id = ?2 AND external_id = 'manual'",
        params![profile_id, input.platform_id],
        |row| row.get::<_, String>(0),
      )
      .optional()
      .map_err(|e| format!("查询本机手动平台账户失败：{e}"))?
    {
      Some(existing) => existing,
      None => {
        let new_account_id = Uuid::new_v4().to_string();
        tx.execute(
          "INSERT INTO game_accounts (id, profile_id, platform_id, external_id, disconnected_at)
           VALUES (?1, ?2, ?3, 'manual', NULL)",
          params![new_account_id, profile_id, input.platform_id],
        )
        .map_err(|e| format!("创建本机手动平台账户失败：{e}"))?;
        new_account_id
      }
    };

    let existing_same_platform: Option<(String, String)> = tx
      .query_row(
        "SELECT e.id, e.game_id
         FROM game_platform_entries e
         INNER JOIN games g ON g.id = e.game_id AND g.profile_id = e.profile_id
         WHERE e.profile_id = ?1
           AND e.account_id = ?2
           AND lower(trim(g.title)) = lower(trim(?3))
         LIMIT 1",
        params![profile_id, manual_account_id, trimmed_title],
        |row| Ok((row.get(0)?, row.get(1)?)),
      )
      .optional()
      .map_err(|e| format!("查询已有同平台手动条目失败：{e}"))?;

    let (entry_id, game_id, playtime_known) = if let Some((eid, gid)) = existing_same_platform {
      let has_snapshot: bool = tx
        .query_row(
          "SELECT 1 FROM playtime_snapshots WHERE entry_id = ?1 LIMIT 1",
          params![eid],
          |_| Ok(true),
        )
        .optional()
        .map_err(|e| format!("检查历史快照失败：{e}"))?
        .unwrap_or(false);

      tx.execute(
        "INSERT INTO game_entry_library_meta
           (entry_id, ownership_status, library_source, cover_url, playtime_known, last_synced_at)
         VALUES (?1, ?2, 'manual', NULL, ?3, NULL)
         ON CONFLICT(entry_id) DO UPDATE SET ownership_status = excluded.ownership_status",
        params![eid, ownership_status, if has_snapshot { 1 } else { 0 }],
      )
      .map_err(|e| format!("更新游戏库拥有状态失败：{e}"))?;

      (eid, gid, has_snapshot)
    } else {
      let new_game_id = Uuid::new_v4().to_string();
      let new_entry_id = Uuid::new_v4().to_string();
      let external_game_id = format!("manual:{new_entry_id}");

      tx.execute(
        "INSERT INTO games (id, profile_id, title) VALUES (?1, ?2, ?3)",
        params![new_game_id, profile_id, trimmed_title],
      )
      .map_err(|e| format!("保存游戏条目失败：{e}"))?;

      tx.execute(
        "INSERT INTO game_categories (game_id, category, excluded) VALUES (?1, ?2, ?3)",
        params![new_game_id, category, if excluded { 1 } else { 0 }],
      )
      .map_err(|e| format!("保存游戏分类失败：{e}"))?;

      tx.execute(
        "INSERT INTO game_platform_entries
           (id, profile_id, account_id, game_id, external_game_id, preferred_source)
         VALUES (?1, ?2, ?3, ?4, ?5, 'manual')",
        params![
          new_entry_id,
          profile_id,
          manual_account_id,
          new_game_id,
          external_game_id
        ],
      )
      .map_err(|e| format!("保存游戏库条目失败：{e}"))?;

      tx.execute(
        "INSERT INTO game_entry_library_meta
           (entry_id, ownership_status, library_source, cover_url, playtime_known, last_synced_at)
         VALUES (?1, ?2, 'manual', NULL, 0, NULL)",
        params![new_entry_id, ownership_status],
      )
      .map_err(|e| format!("保存游戏库元数据失败：{e}"))?;

      (new_entry_id, new_game_id, false)
    };

    tx.commit()
      .map_err(|e| format!("提交添加游戏库事务失败：{e}"))?;

    Ok(LibraryGameAddedResult {
      entry_id,
      game_id,
      ownership_status: ownership_status.to_string(),
      playtime_known,
    })
  }

  /// 通用 CSV/JSON 批量导入跨平台游戏库：
  /// 1. 同一 (profile_id, platform_id, import 账户, external_game_id) 重复导入绝不重复建项，绝不累加时长；
  /// 2. 未提供时长时 playtime_known = 0（界面显示「未知」），明确提供 0 时 playtime_known = 1（界面显示「0 小时」）；
  /// 3. 严格按传入的 ownership_status 分别保存 owned / subscription / installed_only / played_only / manual_added；
  /// 4. 绝不写入 play_sessions，不伪造每日会话；
  /// 5. 若同一平台已有官方/其他来源同名游戏，关联到同一 game_id 以便防重叠去重。
  pub fn import_library_entries(
    &self,
    profile_id: &str,
    items: Vec<ImportLibraryItemInput>,
  ) -> Result<BatchImportLibraryResult, String> {
    self.import_library_entries_from(profile_id, items, "import", None)
  }

  pub(crate) fn import_library_entries_from(
    &self,
    profile_id: &str,
    items: Vec<ImportLibraryItemInput>,
    source: &str,
    xbox: Option<&XboxSyncMetadata>,
  ) -> Result<BatchImportLibraryResult, String> {
    if items.is_empty() {
      return Ok(BatchImportLibraryResult {
        imported_at: now_unix_seconds(),
        inserted_count: 0,
        duplicate_count: 0,
        invalid_count: 0,
      });
    }

    let mut conn = self.open_connection()?;
    let tx = conn
      .transaction()
      .map_err(|e| format!("开启批量导入事务失败：{e}"))?;

    let imported_at = now_unix_seconds();
    let mut inserted_count = 0usize;
    let mut duplicate_count = 0usize;
    let mut invalid_count = 0usize;
    let mut seen_in_batch = std::collections::HashSet::<String>::new();
    let account_external_id = xbox.map(|data| data.account_external_id.as_str()).unwrap_or("import");
    if xbox.is_some() {
      let existing: Option<String> = tx.query_row(
        "SELECT external_id FROM game_accounts
         WHERE profile_id=?1 AND platform_id='xbox' AND external_id LIKE 'openxbl:%' LIMIT 1",
        [profile_id], |row| row.get(0),
      ).optional().map_err(|e| format!("读取 Xbox 账号绑定失败：{e}"))?;
      if existing.as_deref().is_some_and(|id| id != account_external_id) {
        return Err("这个 Personal Hub 资料已同步过另一个 Xbox 账号，请使用原 Xbox 账号。".into());
      }
      if existing.is_none() {
        let account_id = Uuid::new_v4().to_string();
        tx.execute(
          "INSERT INTO game_accounts (id, profile_id, platform_id, external_id) VALUES (?1,?2,'xbox',?3)",
          params![account_id, profile_id, account_external_id],
        ).map_err(|e| format!("创建 Xbox 账户失败：{e}"))?;
        tx.execute(
          "UPDATE game_platform_entries SET account_id=?1 WHERE profile_id=?2
            AND account_id IN (SELECT id FROM game_accounts WHERE profile_id=?2 AND platform_id='xbox' AND external_id='import')
            AND id IN (SELECT entry_id FROM game_entry_library_meta WHERE library_source='openxbl')",
          params![account_id, profile_id],
        ).map_err(|e| format!("迁移 Xbox 导入记录失败：{e}"))?;
      }
    }

    for item in items {
      let trimmed_title = item.title.trim();
      if trimmed_title.is_empty() || trimmed_title.chars().count() > 160 {
        invalid_count += 1;
        continue;
      }

      let platform_id = item.platform_id.trim();
      if (source == "openxbl" && platform_id != "xbox")
        || (source == "legendary" && platform_id != "epic")
      {
        invalid_count += 1;
        continue;
      }
      let platform_exists: bool = tx
        .query_row(
          "SELECT 1 FROM game_platforms WHERE id = ?1",
          params![platform_id],
          |_| Ok(true),
        )
        .optional()
        .map_err(|e| format!("校验平台失败：{e}"))?
        .unwrap_or(false);
      if !platform_exists {
        invalid_count += 1;
        continue;
      }

      let Ok(ownership_status) = validate_ownership_status(item.ownership_status.trim()) else {
        invalid_count += 1;
        continue;
      };

      let category = match item.category.as_deref() {
        Some(c) => match validate_category(c.trim()) {
          Ok(valid) => valid,
          Err(_) => {
            invalid_count += 1;
            continue;
          }
        },
        None => "game",
      };

      let original_unit = match item.original_unit.as_deref() {
        Some(u) => match validate_original_unit(u.trim()) {
          Ok(valid) => valid,
          Err(_) => {
            invalid_count += 1;
            continue;
          }
        },
        None => "minutes",
      };

      if let Some(secs) = item.lifetime_seconds
        && (!(0..=365 * 24 * 3600 * 20).contains(&secs)) {
          invalid_count += 1;
          continue;
        }

      if let Some(ts) = item.last_played_at
        && (ts <= 0 || ts > 4_102_444_800) {
          invalid_count += 1;
          continue;
        }

      let excluded = item.excluded.unwrap_or(false);
      let normalized_title = trimmed_title.to_lowercase();
      let trimmed_ext = item
        .external_game_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());

      let (external_game_id, has_explicit_ext) = match trimmed_ext {
        Some(ext) => (ext.to_string(), true),
        None => (format!("import:title:{normalized_title}"), false),
      };
      let cover_url = xbox.and_then(|data| data.covers_by_title_id.get(&external_game_id));

      let batch_key = if has_explicit_ext {
        format!("{platform_id}::ext::{external_game_id}")
      } else {
        format!("{platform_id}::title:{normalized_title}")
      };

      if !seen_in_batch.insert(batch_key) {
        duplicate_count += 1;
        continue;
      }

      // 1. 获取或创建该账号在对应平台下的 import 账户
      let import_account_id: String = match tx
        .query_row(
          "SELECT id FROM game_accounts
           WHERE profile_id = ?1 AND platform_id = ?2 AND external_id = ?3",
          params![profile_id, platform_id, account_external_id],
          |row| row.get::<_, String>(0),
        )
        .optional()
        .map_err(|e| format!("查询导入账户失败：{e}"))?
      {
        Some(existing) => existing,
        None => {
          let new_acc_id = Uuid::new_v4().to_string();
          tx.execute(
            "INSERT INTO game_accounts (id, profile_id, platform_id, external_id, disconnected_at)
             VALUES (?1, ?2, ?3, ?4, NULL)",
            params![new_acc_id, profile_id, platform_id, account_external_id],
          )
          .map_err(|e| format!("创建平台导入账户失败：{e}"))?;
          new_acc_id
        }
      };

      // 2. 检查该平台导入账户下是否已存在相同条目（严格防重复建项、防累加时长）
      // - 若有显式外部 ID，仅按 external_game_id 去重；同名但外部 ID 不同的两条记录允许同时新增保存（如 edition-a 与 edition-b）
      // - 只有缺少外部 ID 时，才按 (platform_id, title) 兜底去重
      let existing_import_entry: Option<String> = if has_explicit_ext {
        tx.query_row(
          "SELECT e.id
           FROM game_platform_entries e
           WHERE e.profile_id = ?1
             AND e.account_id = ?2
             AND e.external_game_id = ?3
           LIMIT 1",
          params![profile_id, import_account_id, external_game_id],
          |row| row.get(0),
        )
        .optional()
        .map_err(|e| format!("检查重复外部ID导入条目失败：{e}"))?
      } else {
        tx.query_row(
          "SELECT e.id
           FROM game_platform_entries e
           INNER JOIN games g ON g.id = e.game_id AND g.profile_id = e.profile_id
           WHERE e.profile_id = ?1
             AND e.account_id = ?2
             AND (e.external_game_id = ?3 OR lower(trim(g.title)) = ?4)
           LIMIT 1",
          params![profile_id, import_account_id, external_game_id, normalized_title],
          |row| row.get(0),
        )
        .optional()
        .map_err(|e| format!("检查重复同名导入条目失败：{e}"))?
      };

      if let Some(entry_id) = existing_import_entry {
        if xbox.is_some() {
          tx.execute(
            "UPDATE game_entry_library_meta SET last_synced_at=?2,
              playtime_known=CASE WHEN ?3 IS NULL THEN playtime_known ELSE 1 END,
              cover_url=COALESCE(?4, cover_url)
             WHERE entry_id=?1 AND library_source='openxbl'",
            params![entry_id, imported_at, item.lifetime_seconds, cover_url],
          ).map_err(|e| format!("更新 Xbox 库元数据失败：{e}"))?;
          if let Some(seconds) = item.lifetime_seconds {
            tx.execute(
              "INSERT INTO playtime_snapshots
                 (entry_id, source, observed_at, lifetime_seconds, last_played_at, original_unit, precision)
               VALUES (?1,'import',?2,?3,COALESCE(?4,(SELECT last_played_at FROM playtime_snapshots
                 WHERE entry_id=?1 AND source='import' ORDER BY observed_at DESC LIMIT 1)),'minutes','platform_reported')
               ON CONFLICT(entry_id,source,observed_at) DO UPDATE SET
                 lifetime_seconds=excluded.lifetime_seconds, last_played_at=excluded.last_played_at",
              params![entry_id, imported_at, seconds, item.last_played_at],
            ).map_err(|e| format!("更新 Xbox 时长失败：{e}"))?;
          }
        }
        duplicate_count += 1;
        continue;
      }

      // 3. 若同平台已有其他来源（如 Steam 官方）同名游戏，则关联同一 game_id 以便防重叠统计；否则新建 games 记录
      let existing_same_platform_game: Option<String> = tx
        .query_row(
          "SELECT e.game_id
           FROM game_platform_entries e
           INNER JOIN game_accounts a ON a.id = e.account_id AND a.profile_id = e.profile_id
           INNER JOIN games g ON g.id = e.game_id AND g.profile_id = e.profile_id
           WHERE e.profile_id = ?1
             AND a.platform_id = ?2
             AND lower(trim(g.title)) = ?3
           LIMIT 1",
          params![profile_id, platform_id, normalized_title],
          |row| row.get(0),
        )
        .optional()
        .map_err(|e| format!("查询同平台同名游戏失败：{e}"))?;

      let game_id = if let Some(gid) = existing_same_platform_game {
        gid
      } else {
        let new_gid = Uuid::new_v4().to_string();
        tx.execute(
          "INSERT INTO games (id, profile_id, title) VALUES (?1, ?2, ?3)",
          params![new_gid, profile_id, trimmed_title],
        )
        .map_err(|e| format!("保存导入游戏主记录失败：{e}"))?;

        tx.execute(
          "INSERT INTO game_categories (game_id, category, excluded) VALUES (?1, ?2, ?3)",
          params![new_gid, category, if excluded { 1 } else { 0 }],
        )
        .map_err(|e| format!("保存导入游戏分类失败：{e}"))?;
        new_gid
      };

      let entry_id = Uuid::new_v4().to_string();
      tx.execute(
        "INSERT INTO game_platform_entries
           (id, profile_id, account_id, game_id, external_game_id, preferred_source)
         VALUES (?1, ?2, ?3, ?4, ?5, 'import')",
        params![
          entry_id,
          profile_id,
          import_account_id,
          game_id,
          external_game_id
        ],
      )
      .map_err(|e| format!("保存导入平台条目失败：{e}"))?;

      let playtime_known = item.lifetime_seconds.is_some();
      tx.execute(
        "INSERT INTO game_entry_library_meta
           (entry_id, ownership_status, library_source, cover_url, playtime_known, last_synced_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        params![
          entry_id,
          ownership_status,
          source,
          cover_url,
          if playtime_known { 1 } else { 0 },
          imported_at
        ],
      )
      .map_err(|e| format!("保存导入库元数据失败：{e}"))?;

      if let Some(lifetime_seconds) = item.lifetime_seconds {
        let last_played_at = item.last_played_at.filter(|&t| t > 0);
        tx.execute(
          "INSERT INTO playtime_snapshots
             (entry_id, source, observed_at, lifetime_seconds, recent_14d_seconds, last_played_at, original_unit, precision)
           VALUES (?1, 'import', ?2, ?3, NULL, ?4, ?5, ?6)",
          params![
            entry_id,
            imported_at,
            lifetime_seconds,
            last_played_at,
            original_unit,
            if source == "openxbl" { "platform_reported" } else { "user_reported" }
          ],
        )
        .map_err(|e| format!("保存导入时长快照失败：{e}"))?;
      }

      inserted_count += 1;
    }

    tx.commit()
      .map_err(|e| format!("提交批量导入事务失败：{e}"))?;

    Ok(BatchImportLibraryResult {
      imported_at,
      inserted_count,
      duplicate_count,
      invalid_count,
    })
  }

  /// 扫描本机所有可用清单（Epic、GOG、Windows PC），并根据当前账号库标记是否已入库
  pub fn scan_local_installed_games(
    &self,
    profile_id: &str,
  ) -> Result<crate::gaming_scanner::ScanLocalGamesResult, String> {
    let raw_candidates = crate::gaming_scanner::scan_all_local_installed_manifests();
    let conn = self.open_connection()?;

    // 预加载当前账号所有条目的 (platform_id, external_game_id) 和 (platform_id, lower(title))
    let mut stmt = conn
      .prepare(
        "SELECT a.platform_id, e.external_game_id, lower(trim(g.title))
         FROM game_platform_entries e
         INNER JOIN game_accounts a ON a.id = e.account_id AND a.profile_id = e.profile_id
         INNER JOIN games g ON g.id = e.game_id AND g.profile_id = e.profile_id
         WHERE e.profile_id = ?1",
      )
      .map_err(|e| format!("预读条目去重索引失败：{e}"))?;

    let mut existing_ext_keys = std::collections::HashSet::new();
    let mut existing_title_keys = std::collections::HashSet::new();

    let rows = stmt
      .query_map(params![profile_id], |row| {
        let plat: String = row.get(0)?;
        let ext: String = row.get(1)?;
        let title: String = row.get(2)?;
        Ok((plat, ext, title))
      })
      .map_err(|e| format!("读取去重条目失败：{e}"))?;

    for r in rows.flatten() {
      existing_ext_keys.insert(format!("{}::{}", r.0, r.1.to_lowercase()));
      existing_title_keys.insert(format!("{}::{}", r.0, r.2));
    }

    let mut items = Vec::new();
    let mut new_found = 0usize;

    for mut c in raw_candidates {
      let plat = c.platform_id.to_lowercase();
      let title_norm = c.title.trim().to_lowercase();
      let title_key = format!("{plat}::{title_norm}");

      let ext_key = c
        .external_game_id
        .as_ref()
        .map(|ext| format!("{plat}::{}", ext.trim().to_lowercase()));

      let is_duplicate = ext_key
        .as_ref()
        .map(|k| existing_ext_keys.contains(k))
        .unwrap_or(false)
        || existing_title_keys.contains(&title_key);

      c.already_in_library = is_duplicate;
      if !is_duplicate {
        new_found += 1;
      }
      items.push(c);
    }

    let total_found = items.len();
    Ok(crate::gaming_scanner::ScanLocalGamesResult {
      scanned_at: now_unix_seconds(),
      items,
      total_found,
      new_found,
    })
  }

  /// 批量将用户确认的本机已安装条目入库：
  /// 严格口径：只标「本机已安装」（installed_only），时长未知（playtime_known = 0，不建快照），绝不推断拥有权
  pub fn import_installed_entries(
    &self,
    profile_id: &str,
    items: Vec<crate::gaming_scanner::ImportInstalledGameInput>,
  ) -> Result<crate::gaming_scanner::BatchImportInstalledResult, String> {
    if items.is_empty() {
      return Ok(crate::gaming_scanner::BatchImportInstalledResult {
        imported_at: now_unix_seconds(),
        inserted_count: 0,
        duplicate_count: 0,
      });
    }

    let mut conn = self.open_connection()?;
    let tx = conn
      .transaction()
      .map_err(|e| format!("开启导入已安装游戏事务失败：{e}"))?;

    let imported_at = now_unix_seconds();
    let mut inserted_count = 0usize;
    let mut duplicate_count = 0usize;

    for item in items {
      let trimmed_title = item.title.trim();
      if trimmed_title.is_empty() {
        continue;
      }
      let platform_id = item.platform_id.trim();
      let normalized_title = trimmed_title.to_lowercase();
      let external_game_id = item
        .external_game_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string())
        .unwrap_or_else(|| format!("local_scan:{normalized_title}"));

      let scan_account_id: String = match tx
        .query_row(
          "SELECT id FROM game_accounts
           WHERE profile_id = ?1 AND platform_id = ?2 AND external_id = 'local_scan'",
          params![profile_id, platform_id],
          |row| row.get::<_, String>(0),
        )
        .optional()
        .map_err(|e| format!("查询本机扫描账户失败：{e}"))?
      {
        Some(existing) => existing,
        None => {
          let new_acc_id = Uuid::new_v4().to_string();
          tx.execute(
            "INSERT INTO game_accounts (id, profile_id, platform_id, external_id, disconnected_at)
             VALUES (?1, ?2, ?3, 'local_scan', NULL)",
            params![new_acc_id, profile_id, platform_id],
          )
          .map_err(|e| format!("创建平台扫描账户失败：{e}"))?;
          new_acc_id
        }
      };

      let existing_entry: Option<String> = tx
        .query_row(
          "SELECT e.id
           FROM game_platform_entries e
           INNER JOIN games g ON g.id = e.game_id AND g.profile_id = e.profile_id
           WHERE e.profile_id = ?1
             AND e.account_id = ?2
             AND (e.external_game_id = ?3 OR lower(trim(g.title)) = ?4)
           LIMIT 1",
          params![profile_id, scan_account_id, external_game_id, normalized_title],
          |row| row.get(0),
        )
        .optional()
        .map_err(|e| format!("检查已有已安装条目失败：{e}"))?;

      if existing_entry.is_some() {
        duplicate_count += 1;
        continue;
      }

      let existing_same_platform_game: Option<String> = tx
        .query_row(
          "SELECT e.game_id
           FROM game_platform_entries e
           INNER JOIN game_accounts a ON a.id = e.account_id AND a.profile_id = e.profile_id
           INNER JOIN games g ON g.id = e.game_id AND g.profile_id = e.profile_id
           WHERE e.profile_id = ?1
             AND a.platform_id = ?2
             AND lower(trim(g.title)) = ?3
           LIMIT 1",
          params![profile_id, platform_id, normalized_title],
          |row| row.get(0),
        )
        .optional()
        .map_err(|e| format!("查询同平台游戏失败：{e}"))?;

      let game_id = if let Some(gid) = existing_same_platform_game {
        gid
      } else {
        let new_gid = Uuid::new_v4().to_string();
        tx.execute(
          "INSERT INTO games (id, profile_id, title) VALUES (?1, ?2, ?3)",
          params![new_gid, profile_id, trimmed_title],
        )
        .map_err(|e| format!("创建游戏主记录失败：{e}"))?;

        let category = item.category.as_deref().unwrap_or("game");
        let excluded = item.excluded.unwrap_or(false);
        tx.execute(
          "INSERT INTO game_categories (game_id, category, excluded) VALUES (?1, ?2, ?3)",
          params![new_gid, category, if excluded { 1 } else { 0 }],
        )
        .map_err(|e| format!("创建游戏分类失败：{e}"))?;
        new_gid
      };

      let entry_id = Uuid::new_v4().to_string();
      tx.execute(
        "INSERT INTO game_platform_entries
           (id, profile_id, account_id, game_id, external_game_id, preferred_source)
         VALUES (?1, ?2, ?3, ?4, ?5, 'local_scan')",
        params![
          entry_id,
          profile_id,
          scan_account_id,
          game_id,
          external_game_id
        ],
      )
      .map_err(|e| format!("插入平台已安装条目失败：{e}"))?;

      tx.execute(
        "INSERT INTO game_entry_library_meta
           (entry_id, ownership_status, library_source, cover_url, playtime_known, last_synced_at, install_dir, executable_path)
         VALUES (?1, 'installed_only', 'local_scan', NULL, 0, ?2, ?3, ?4)",
        params![
          entry_id,
          imported_at,
          item.install_dir,
          item.executable_path
        ],
      )
      .map_err(|e| format!("保存已安装库元数据失败：{e}"))?;

      if let Some(ref exe_path) = item.executable_path {
        let exe_name = std::path::Path::new(exe_path)
          .file_name()
          .map(|n| n.to_string_lossy().to_string())
          .unwrap_or_else(|| "game.exe".to_string());

        tx.execute(
          "INSERT INTO game_process_tracking_configs
             (entry_id, enabled, process_name, executable_path, created_at, updated_at)
           VALUES (?1, 0, ?2, ?3, ?4, ?4)
           ON CONFLICT(entry_id) DO NOTHING",
          params![entry_id, exe_name, exe_path, imported_at],
        )
        .map_err(|e| format!("初始化进程追踪配置失败：{e}"))?;
      }

      inserted_count += 1;
    }

    tx.commit()
      .map_err(|e| format!("提交导入已安装游戏事务失败：{e}"))?;

    Ok(crate::gaming_scanner::BatchImportInstalledResult {
      imported_at,
      inserted_count,
      duplicate_count,
    })
  }

  /// 配置游戏条目的进程追踪（默认关闭，可开启并指定可执行文件名或路径）
  pub fn set_process_tracking_config(
    &self,
    profile_id: &str,
    input: SetProcessTrackingInput,
  ) -> Result<ProcessTrackingConfig, String> {
    let conn = self.open_connection()?;
    let now = now_unix_seconds();

    let owns: bool = conn
      .query_row(
        "SELECT 1 FROM game_platform_entries WHERE id = ?1 AND profile_id = ?2",
        params![input.entry_id, profile_id],
        |_| Ok(true),
      )
      .optional()
      .map_err(|e| format!("校验条目归属失败：{e}"))?
      .unwrap_or(false);

    if !owns {
      return Err("条目不存在或不属于当前账号".to_string());
    }

    let process_name = input.process_name.trim();
    if process_name.is_empty() {
      return Err("进程名称不能为空".to_string());
    }

    conn.execute(
      "INSERT INTO game_process_tracking_configs
         (entry_id, enabled, process_name, executable_path, created_at, updated_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?5)
       ON CONFLICT(entry_id) DO UPDATE SET
         enabled = excluded.enabled,
         process_name = excluded.process_name,
         executable_path = excluded.executable_path,
         updated_at = excluded.updated_at",
      params![
        input.entry_id,
        if input.enabled { 1 } else { 0 },
        process_name,
        input.executable_path,
        now
      ],
    )
    .map_err(|e| format!("更新进程追踪配置失败：{e}"))?;

    // 用户在界面上关闭追踪时，立即结算此条目在途的活跃会话
    if !input.enabled {
      let _ = self.settle_active_session_for_entry(&input.entry_id);
    }

    Ok(ProcessTrackingConfig {
      entry_id: input.entry_id,
      enabled: input.enabled,
      process_name: process_name.to_string(),
      executable_path: input.executable_path,
      created_at: now,
      updated_at: now,
    })
  }

  /// 记录一条进程运行时长会话（precision = 'process_runtime'，不写快照，不和平台累计直接相加）
  pub fn record_process_runtime_session(
    &self,
    profile_id: &str,
    entry_id: &str,
    started_at: i64,
    ended_at: i64,
  ) -> Result<(), String> {
    if ended_at <= started_at {
      return Err("结束时间必须晚于开始时间".to_string());
    }
    let duration_seconds = ended_at - started_at;
    let conn = self.open_connection()?;

    let owns: bool = conn
      .query_row(
        "SELECT 1 FROM game_platform_entries WHERE id = ?1 AND profile_id = ?2",
        params![entry_id, profile_id],
        |_| Ok(true),
      )
      .optional()
      .map_err(|e| format!("校验条目归属失败：{e}"))?
      .unwrap_or(false);

    if !owns {
      return Err("条目不存在或不属于当前账号".to_string());
    }

    let session_id = Uuid::new_v4().to_string();
    conn.execute(
      "INSERT INTO play_sessions
         (entry_id, source, source_session_id, started_at, ended_at, duration_seconds, precision)
       VALUES (?1, 'process_tracker', ?2, ?3, ?4, ?5, 'process_runtime')",
      params![entry_id, session_id, started_at, ended_at, duration_seconds],
    )
    .map_err(|e| format!("保存进程运行时长会话失败：{e}"))?;

    Ok(())
  }

  /// 结算指定条目的当前活跃会话（例如用户在界面上关闭了追踪）
  pub fn settle_active_session_for_entry(&self, entry_id: &str) -> Result<bool, String> {
    let conn = self.open_connection()?;
    let existing: Option<(i64, i64)> = conn
      .query_row(
        "SELECT started_at, last_heartbeat_at FROM game_process_active_sessions WHERE entry_id = ?1",
        params![entry_id],
        |row| Ok((row.get(0)?, row.get(1)?)),
      )
      .optional()
      .map_err(|e| format!("查询活跃会话失败：{e}"))?;

    if let Some((started_at, last_heartbeat)) = existing {
      let ended_at = if last_heartbeat > started_at { last_heartbeat } else { started_at + 1 };
      let duration = ended_at - started_at;
      let session_id = format!("proc-{}", Uuid::new_v4());
      conn.execute(
        "INSERT INTO play_sessions
           (entry_id, source, source_session_id, started_at, ended_at, duration_seconds, precision)
         VALUES (?1, 'process_tracker', ?2, ?3, ?4, ?5, 'process_runtime')",
        params![entry_id, session_id, started_at, ended_at, duration],
      ).map_err(|e| format!("写入结算会话失败：{e}"))?;
      conn.execute(
        "DELETE FROM game_process_active_sessions WHERE entry_id = ?1",
        params![entry_id],
      ).map_err(|e| format!("删除活跃会话记录失败：{e}"))?;
      Ok(true)
    } else {
      Ok(false)
    }
  }

  /// 结算指定账号下的全部活跃会话（例如切换账号或正常退出）
  pub fn settle_active_sessions_for_profile(
    &self,
    conn: &Connection,
    profile_id: &str,
  ) -> Result<usize, String> {
    let table_exists: bool = conn
      .query_row(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name='game_process_active_sessions'",
        [],
        |_| Ok(true),
      )
      .optional()
      .map_err(|e| format!("检查活跃会话表失败：{e}"))?
      .unwrap_or(false);

    if !table_exists {
      return Ok(0);
    }

    let mut stmt = conn
      .prepare(
        "SELECT entry_id, started_at, last_heartbeat_at
         FROM game_process_active_sessions
         WHERE profile_id = ?1",
      )
      .map_err(|e| format!("查询待结算活跃会话失败：{e}"))?;

    let to_settle: Vec<(String, i64, i64)> = stmt
      .query_map(params![profile_id], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))
      .map_err(|e| format!("读取待结算活跃会话失败：{e}"))?
      .filter_map(|r| r.ok())
      .collect();

    let mut count = 0;
    for (entry_id, started_at, last_heartbeat) in to_settle {
      let ended_at = if last_heartbeat > started_at { last_heartbeat } else { started_at + 1 };
      let duration = ended_at - started_at;
      let session_id = format!("proc-{}", Uuid::new_v4());
      let _ = conn.execute(
        "INSERT INTO play_sessions
           (entry_id, source, source_session_id, started_at, ended_at, duration_seconds, precision)
         VALUES (?1, 'process_tracker', ?2, ?3, ?4, ?5, 'process_runtime')",
        params![&entry_id, session_id, started_at, ended_at, duration],
      );
      count += 1;
      let _ = conn.execute(
        "DELETE FROM game_process_active_sessions WHERE entry_id = ?1",
        params![&entry_id],
      );
    }

    Ok(count)
  }

  /// 异常崩溃启动时恢复：将上次未正常结算的活跃会话按最后心跳保存为正式会话
  pub fn recover_orphaned_process_sessions(&self) -> Result<usize, String> {
    let conn = self.open_connection()?;
    let table_exists: bool = conn
      .query_row(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name='game_process_active_sessions'",
        [],
        |_| Ok(true),
      )
      .optional()
      .map_err(|e| format!("检查活跃会话表失败：{e}"))?
      .unwrap_or(false);

    if !table_exists {
      return Ok(0);
    }

    let mut stmt = conn
      .prepare(
        "SELECT entry_id, started_at, last_heartbeat_at
         FROM game_process_active_sessions",
      )
      .map_err(|e| format!("查询孤立活跃会话失败：{e}"))?;

    let rows: Vec<(String, i64, i64)> = stmt
      .query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))
      .map_err(|e| format!("读取孤立活跃会话失败：{e}"))?
      .filter_map(|r| r.ok())
      .collect();

    let mut recovered = 0;
    for (entry_id, started_at, last_heartbeat) in rows {
      let ended_at = if last_heartbeat > started_at { last_heartbeat } else { started_at + 1 };
      let duration = ended_at - started_at;
      let session_id = format!("proc-recovered-{}", Uuid::new_v4());
      let _ = conn.execute(
        "INSERT INTO play_sessions
           (entry_id, source, source_session_id, started_at, ended_at, duration_seconds, precision)
         VALUES (?1, 'process_tracker', ?2, ?3, ?4, ?5, 'process_runtime')",
        params![&entry_id, session_id, started_at, ended_at, duration],
      );
      recovered += 1;
    }

    let _ = conn.execute("DELETE FROM game_process_active_sessions", []);
    Ok(recovered)
  }

  /// 后台或显式触发单次进程追踪心跳（完整路径匹配、休眠补偿、启动退出检测）
  pub fn tick_process_tracking(
    &self,
    profile_id: &str,
    current_time: i64,
  ) -> Result<Vec<String>, String> {
    let conn = self.open_connection()?;

    let table_exists: bool = conn
      .query_row(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name='game_process_active_sessions'",
        [],
        |_| Ok(true),
      )
      .optional()
      .map_err(|e| format!("检查活跃会话表失败：{e}"))?
      .unwrap_or(false);

    if !table_exists {
      return Ok(Vec::new());
    }

    // 1. 读取当前用户所有 enabled = 1 的追踪配置
    let mut stmt = conn
      .prepare(
        "SELECT c.entry_id, c.process_name, c.executable_path
         FROM game_process_tracking_configs c
         JOIN game_platform_entries e ON e.id = c.entry_id
         WHERE e.profile_id = ?1 AND c.enabled = 1",
      )
      .map_err(|e| format!("查询追踪配置失败：{e}"))?;

    let configs: Vec<(String, String, Option<String>)> = stmt
      .query_map(params![profile_id], |row| {
        Ok((
          row.get::<_, String>(0)?,
          row.get::<_, String>(1)?,
          row.get::<_, Option<String>>(2)?,
        ))
      })
      .map_err(|e| format!("读取追踪配置失败：{e}"))?
      .filter_map(|r| r.ok())
      .collect();

    let mut active_entry_ids = Vec::new();

    // 2. 如果当前 profile 没有启用的配置，结算该 profile 的任何未退出会话并返回
    if configs.is_empty() {
      self.settle_active_sessions_for_profile(&conn, profile_id)?;
      return Ok(active_entry_ids);
    }

    let paths: Vec<_> = configs.iter().filter_map(|c| c.2.as_deref()).collect();
    let running = crate::gaming_tracker::running_paths(&paths);
    for (entry_id, process_name, executable_path) in configs {
      let is_running = executable_path.as_deref().is_some_and(|p| running.contains(&crate::gaming_tracker::normalize_windows_path(p)));

      let existing: Option<(i64, i64)> = conn
        .query_row(
          "SELECT started_at, last_heartbeat_at FROM game_process_active_sessions WHERE entry_id = ?1",
          params![&entry_id],
          |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()
        .map_err(|e| format!("查询活跃会话失败：{e}"))?;

      if is_running {
        active_entry_ids.push(entry_id.clone());
        if let Some((started_at, last_heartbeat)) = existing {
          // 休眠检测：心跳间隔 > 120 秒，将休眠前片段截断结算，唤醒后重新起算
          if current_time - last_heartbeat > 120 {
            let ended_at = if last_heartbeat > started_at { last_heartbeat } else { started_at + 1 };
            let duration = ended_at - started_at;
            let session_id = format!("proc-{}", Uuid::new_v4());
            let _ = conn.execute(
              "INSERT INTO play_sessions
                 (entry_id, source, source_session_id, started_at, ended_at, duration_seconds, precision)
               VALUES (?1, 'process_tracker', ?2, ?3, ?4, ?5, 'process_runtime')",
              params![&entry_id, session_id, started_at, ended_at, duration],
            );
            let _ = conn.execute(
              "UPDATE game_process_active_sessions SET started_at = ?1, last_heartbeat_at = ?1 WHERE entry_id = ?2",
              params![current_time, &entry_id],
            );
          } else {
            // 正常心跳更新
            let _ = conn.execute(
              "UPDATE game_process_active_sessions SET last_heartbeat_at = ?1 WHERE entry_id = ?2",
              params![current_time, &entry_id],
            );
          }
        } else {
          // 进程刚刚启动
          let exe_path_str = executable_path.unwrap_or_default();
          let _ = conn.execute(
            "INSERT INTO game_process_active_sessions (entry_id, profile_id, started_at, last_heartbeat_at, executable_path, process_name)
             VALUES (?1, ?2, ?3, ?3, ?4, ?5)",
            params![&entry_id, profile_id, current_time, exe_path_str, process_name],
          );
        }
      } else if let Some((started_at, last_heartbeat)) = existing {
        // 进程刚刚退出：结算该会话
        let ended_at = if last_heartbeat > started_at { last_heartbeat } else { started_at + 1 };
        let duration = ended_at - started_at;
        let session_id = format!("proc-{}", Uuid::new_v4());
        let _ = conn.execute(
          "INSERT INTO play_sessions
             (entry_id, source, source_session_id, started_at, ended_at, duration_seconds, precision)
           VALUES (?1, 'process_tracker', ?2, ?3, ?4, ?5, 'process_runtime')",
          params![&entry_id, session_id, started_at, ended_at, duration],
        );
        let _ = conn.execute(
          "DELETE FROM game_process_active_sessions WHERE entry_id = ?1",
          params![&entry_id],
        );
      }
    }

    Ok(active_entry_ids)
  }

  pub fn export_cloud_bundle(
    &self,
    profile_id: &str,
    user_id: &str,
  ) -> Result<GamingCloudSyncBundle, String> {
    let conn = self.open_connection()?;

    // 1. 查询公开绑定的平台账号 (绝不读取系统安全凭据中的 API Key)
    let accounts = {
      let mut stmt = conn
        .prepare(
          "SELECT id, platform_id, external_id, disconnected_at
           FROM game_accounts
           WHERE profile_id = ?1
           ORDER BY platform_id ASC",
        )
        .map_err(|e| format!("查询云同步平台账号失败：{e}"))?;

      let rows = stmt
        .query_map(params![profile_id], |row| {
          let disc_int: Option<i64> = row.get(3)?;
          let disconnected_at = disc_int.map(|ts| ts.to_string());
          Ok(GamingCloudConnectedAccount {
            id: Some(row.get(0)?),
            user_id: user_id.to_string(),
            platform_id: row.get(1)?,
            external_id: row.get(2)?,
            disconnected_at,
          })
        })
        .map_err(|e| format!("读取云同步平台账号失败：{e}"))?;

      let mut items = Vec::new();
      for r in rows {
        items.push(r.map_err(|e| format!("解析云同步平台账号失败：{e}"))?);
      }
      items
    };

    // 2. 查询游戏条目与最新快照
    let entries = {
      let mut stmt = conn
        .prepare(
          "SELECT
             e.id,
             a.platform_id,
             e.external_game_id,
             g.title,
             COALESCE(lm.ownership_status, CASE WHEN e.preferred_source = 'manual' THEN 'manual_added' ELSE 'played_only' END),
             COALESCE(lm.library_source, e.preferred_source),
             lm.cover_url,
             COALESCE(lm.playtime_known, 1),
             COALESCE(c.category, 'game'),
             COALESCE(c.excluded, 0),
             lm.install_dir,
             lm.executable_path,
             lm.last_synced_at,
             (SELECT s.lifetime_seconds FROM playtime_snapshots s WHERE s.entry_id = e.id ORDER BY s.observed_at DESC LIMIT 1) AS lifetime_seconds,
             (SELECT s.recent_14d_seconds FROM playtime_snapshots s WHERE s.entry_id = e.id ORDER BY s.observed_at DESC LIMIT 1) AS recent_14d_seconds,
             (SELECT s.last_played_at FROM playtime_snapshots s WHERE s.entry_id = e.id ORDER BY s.observed_at DESC LIMIT 1) AS last_played_at
           FROM game_platform_entries e
           INNER JOIN games g
             ON g.id = e.game_id AND g.profile_id = e.profile_id
           INNER JOIN game_accounts a
             ON a.id = e.account_id AND a.profile_id = e.profile_id
           LEFT JOIN game_categories c
             ON c.game_id = g.id
           LEFT JOIN game_entry_library_meta lm
             ON lm.entry_id = e.id
           WHERE e.profile_id = ?1
           ORDER BY g.title COLLATE NOCASE ASC",
        )
        .map_err(|e| format!("查询云同步游戏条目失败：{e}"))?;

      let rows = stmt
        .query_map(params![profile_id], |row| {
          let playtime_known_int: i64 = row.get(7)?;
          let excluded_int: i64 = row.get(9)?;
          let lifetime_opt: Option<i64> = row.get(13)?;
          let recent_14d: Option<i64> = row.get(14)?;
          let last_played: Option<i64> = row.get(15)?;

          Ok(GamingCloudEntry {
            id: Some(row.get(0)?),
            user_id: user_id.to_string(),
            platform_id: row.get(1)?,
            external_game_id: row.get(2)?,
            game_title: row.get(3)?,
            ownership_status: row.get(4)?,
            library_source: row.get(5)?,
            cover_url: row.get(6)?,
            playtime_known: playtime_known_int != 0,
            category: row.get(8)?,
            excluded: excluded_int != 0,
            install_dir: row.get(10)?,
            executable_path: row.get(11)?,
            last_synced_at: row.get(12)?,
            lifetime_seconds: lifetime_opt.unwrap_or(0),
            recent_14d_seconds: recent_14d,
            last_played_at: last_played,
          })
        })
        .map_err(|e| format!("读取云同步游戏条目失败：{e}"))?;

      let mut items = Vec::new();
      for r in rows {
        items.push(r.map_err(|e| format!("解析云同步游戏条目失败：{e}"))?);
      }
      items
    };

    // 3. 查询游玩会话
    let sessions = {
      let mut stmt = conn
        .prepare(
          "SELECT
             a.platform_id,
             e.external_game_id,
             ps.source,
             ps.source_session_id,
             ps.started_at,
             ps.ended_at,
             ps.duration_seconds,
             ps.precision
           FROM play_sessions ps
           INNER JOIN game_platform_entries e
             ON e.id = ps.entry_id
           INNER JOIN game_accounts a
             ON a.id = e.account_id AND a.profile_id = e.profile_id
           WHERE e.profile_id = ?1
           ORDER BY ps.started_at ASC",
        )
        .map_err(|e| format!("查询云同步会话失败：{e}"))?;

      let rows = stmt
        .query_map(params![profile_id], |row| {
          Ok(GamingCloudSession {
            id: None,
            user_id: user_id.to_string(),
            platform_id: row.get(0)?,
            external_game_id: row.get(1)?,
            source: row.get(2)?,
            source_session_id: row.get(3)?,
            started_at: row.get(4)?,
            ended_at: row.get(5)?,
            duration_seconds: row.get(6)?,
            precision: row.get(7)?,
          })
        })
        .map_err(|e| format!("读取云同步会话失败：{e}"))?;

      let mut items = Vec::new();
      for r in rows {
        items.push(r.map_err(|e| format!("解析云同步会话失败：{e}"))?);
      }
      items
    };

    Ok(GamingCloudSyncBundle {
      entries,
      accounts,
      sessions,
    })
  }

  pub fn restore_cloud_bundle(
    &self,
    profile_id: &str,
    bundle: GamingCloudSyncBundle,
  ) -> Result<GamingCloudRestoreResult, String> {
    let mut conn = self.open_connection()?;
    let tx = conn
      .transaction()
      .map_err(|e| format!("开启云同步还原事务失败：{e}"))?;

    let now = now_unix_seconds();
    let mut restored_accounts = 0usize;
    let mut restored_entries = 0usize;
    let mut updated_entries = 0usize;
    let mut restored_sessions = 0usize;

    // 1. 还原平台账号绑定记录
    for acc in &bundle.accounts {
      let platform_id = acc.platform_id.trim();
      let external_id = acc.external_id.trim();
      if platform_id.is_empty() || external_id.is_empty() {
        continue;
      }
      // 校验平台是否存在
      let exists_platform: bool = tx
        .query_row(
          "SELECT 1 FROM game_platforms WHERE id = ?1",
          params![platform_id],
          |_| Ok(true),
        )
        .optional()
        .map_err(|e| format!("校验平台失败：{e}"))?
        .unwrap_or(false);
      if !exists_platform {
        continue;
      }

      let existing_id: Option<String> = tx
        .query_row(
          "SELECT id FROM game_accounts WHERE profile_id = ?1 AND platform_id = ?2 AND external_id = ?3",
          params![profile_id, platform_id, external_id],
          |row| row.get(0),
        )
        .optional()
        .map_err(|e| format!("查询已有游戏账号失败：{e}"))?;

      if existing_id.is_none() {
        let new_id = acc
          .id
          .clone()
          .filter(|s| !s.trim().is_empty())
          .unwrap_or_else(|| Uuid::new_v4().to_string());
        tx.execute(
          "INSERT INTO game_accounts (id, profile_id, platform_id, external_id) VALUES (?1, ?2, ?3, ?4)",
          params![new_id, profile_id, platform_id, external_id],
        )
        .map_err(|e| format!("恢复平台账号失败：{e}"))?;
        restored_accounts += 1;
      }
    }

    // 2. 还原游戏库条目与时长快照
    for entry in &bundle.entries {
      let title = entry.game_title.trim();
      let platform_id = entry.platform_id.trim();
      let external_game_id = entry.external_game_id.trim();
      if title.is_empty() || platform_id.is_empty() || external_game_id.is_empty() {
        continue;
      }

      // 获取或创建关联账号
      let account_id: String = {
        let maybe_acc: Option<String> = tx
          .query_row(
            "SELECT id FROM game_accounts WHERE profile_id = ?1 AND platform_id = ?2 ORDER BY rowid ASC LIMIT 1",
            params![profile_id, platform_id],
            |row| row.get(0),
          )
          .optional()
          .map_err(|e| format!("匹配游戏账号失败：{e}"))?;

        if let Some(aid) = maybe_acc {
          aid
        } else {
          let new_aid = Uuid::new_v4().to_string();
          let ext_id = if platform_id == "steam" {
            "cloud_steam"
          } else if platform_id == "xbox" {
            "cloud_xbox"
          } else {
            "cloud_sync"
          };
          tx.execute(
            "INSERT INTO game_accounts (id, profile_id, platform_id, external_id) VALUES (?1, ?2, ?3, ?4)",
            params![new_aid, profile_id, platform_id, ext_id],
          )
          .map_err(|e| format!("自动创建云同步占位账号失败：{e}"))?;
          new_aid
        }
      };

      // 检查条目是否已存在
      let existing_entry: Option<(String, String)> = tx
        .query_row(
          "SELECT id, game_id FROM game_platform_entries WHERE profile_id = ?1 AND account_id = ?2 AND external_game_id = ?3",
          params![profile_id, &account_id, external_game_id],
          |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()
        .map_err(|e| format!("查询已有条目失败：{e}"))?;

      let category = match entry.category.as_str() {
        "game" | "software" | "unclassified" => &entry.category,
        _ => "game",
      };
      let ownership_status = match entry.ownership_status.as_str() {
        "owned" | "subscription" | "installed_only" | "played_only" | "manual_added" => {
          &entry.ownership_status
        }
        _ => "manual_added",
      };

      match existing_entry {
        None => {
          // 全新设备/新条目入库
          let game_id = Uuid::new_v4().to_string();
          let entry_id = entry
            .id
            .clone()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| Uuid::new_v4().to_string());

          tx.execute(
            "INSERT INTO games (id, profile_id, title) VALUES (?1, ?2, ?3)",
            params![&game_id, profile_id, title],
          )
          .map_err(|e| format!("还原游戏主体失败：{e}"))?;

          tx.execute(
            "INSERT INTO game_categories (game_id, category, excluded) VALUES (?1, ?2, ?3)",
            params![&game_id, category, if entry.excluded { 1 } else { 0 }],
          )
          .map_err(|e| format!("还原游戏分类失败：{e}"))?;

          tx.execute(
            "INSERT INTO game_platform_entries (id, profile_id, account_id, game_id, external_game_id, preferred_source)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![
              &entry_id,
              profile_id,
              &account_id,
              &game_id,
              external_game_id,
              &entry.library_source
            ],
          )
          .map_err(|e| format!("还原游戏平台条目失败：{e}"))?;

          tx.execute(
            "INSERT INTO game_entry_library_meta
               (entry_id, ownership_status, library_source, cover_url, playtime_known, last_synced_at, install_dir, executable_path)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            params![
              &entry_id,
              ownership_status,
              &entry.library_source,
              entry.cover_url.as_deref(),
              if entry.playtime_known { 1 } else { 0 },
              entry.last_synced_at.unwrap_or(now),
              entry.install_dir.as_deref(),
              entry.executable_path.as_deref(),
            ],
          )
          .map_err(|e| format!("还原游戏元数据失败：{e}"))?;

          // 还原初始快照（若已知时长且 > 0）
          if entry.playtime_known && entry.lifetime_seconds > 0 {
            tx.execute(
              "INSERT INTO playtime_snapshots
                 (entry_id, source, observed_at, lifetime_seconds, recent_14d_seconds, last_played_at, original_unit, precision)
               VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'seconds', 'platform_reported')",
              params![
                &entry_id,
                &entry.library_source,
                now,
                entry.lifetime_seconds,
                entry.recent_14d_seconds,
                entry.last_played_at,
              ],
            )
            .map_err(|e| format!("还原游玩时长快照失败：{e}"))?;
          }

          restored_entries += 1;
        }
        Some((entry_id, game_id)) => {
          // 已存在条目：幂等更新元数据，绝不重复生成条目，绝不累加时长！
          tx.execute(
            "UPDATE game_entry_library_meta
             SET cover_url = COALESCE(cover_url, ?1),
                 ownership_status = ?2,
                 playtime_known = ?3,
                 last_synced_at = ?4,
                 install_dir = COALESCE(install_dir, ?5),
                 executable_path = COALESCE(executable_path, ?6)
             WHERE entry_id = ?7",
            params![
              entry.cover_url.as_deref(),
              ownership_status,
              if entry.playtime_known { 1 } else { 0 },
              now,
              entry.install_dir.as_deref(),
              entry.executable_path.as_deref(),
              &entry_id,
            ],
          )
          .map_err(|e| format!("更新游戏元数据失败：{e}"))?;

          tx.execute(
            "UPDATE game_categories SET category = ?1, excluded = ?2 WHERE game_id = ?3",
            params![category, if entry.excluded { 1 } else { 0 }, &game_id],
          )
          .map_err(|e| format!("更新游戏分类失败：{e}"))?;

          // 核心时长幂等防重：检查本地现有最新快照时长
          let local_lifetime: Option<i64> = tx
            .query_row(
              "SELECT lifetime_seconds FROM playtime_snapshots WHERE entry_id = ?1 ORDER BY observed_at DESC LIMIT 1",
              params![&entry_id],
              |row| row.get(0),
            )
            .optional()
            .map_err(|e| format!("查询本地快照失败：{e}"))?;

          match local_lifetime {
            None => {
              if entry.playtime_known && entry.lifetime_seconds > 0 {
                tx.execute(
                  "INSERT INTO playtime_snapshots
                     (entry_id, source, observed_at, lifetime_seconds, recent_14d_seconds, last_played_at, original_unit, precision)
                   VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'seconds', 'platform_reported')",
                  params![
                    &entry_id,
                    &entry.library_source,
                    now,
                    entry.lifetime_seconds,
                    entry.recent_14d_seconds,
                    entry.last_played_at,
                  ],
                )
                .map_err(|e| format!("补充游玩时长快照失败：{e}"))?;
              }
            }
            Some(existing_sec) => {
              // 关键：绝对不相加 (existing_sec + entry.lifetime_seconds 严厉禁止)！
              // 仅当云端时长明确大于本地时长时，才更新/插入最新观测快照
              if entry.lifetime_seconds > existing_sec {
                tx.execute(
                  "INSERT INTO playtime_snapshots
                     (entry_id, source, observed_at, lifetime_seconds, recent_14d_seconds, last_played_at, original_unit, precision)
                   VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'seconds', 'platform_reported')",
                  params![
                    &entry_id,
                    &entry.library_source,
                    now,
                    entry.lifetime_seconds,
                    entry.recent_14d_seconds,
                    entry.last_played_at,
                  ],
                )
                .map_err(|e| format!("记录更新游玩时长快照失败：{e}"))?;
              }
              // 若 entry.lifetime_seconds <= existing_sec，直接保持本地，零操作！
            }
          }

          updated_entries += 1;
        }
      }
    }

    // 3. 还原游玩会话
    for sess in &bundle.sessions {
      let platform_id = sess.platform_id.trim();
      let external_game_id = sess.external_game_id.trim();
      let source_session_id = sess.source_session_id.trim();
      if platform_id.is_empty() || external_game_id.is_empty() || source_session_id.is_empty() {
        continue;
      }

      let maybe_entry_id: Option<String> = tx
        .query_row(
          "SELECT e.id FROM game_platform_entries e
           INNER JOIN game_accounts a ON a.id = e.account_id AND a.profile_id = e.profile_id
           WHERE e.profile_id = ?1 AND a.platform_id = ?2 AND e.external_game_id = ?3",
          params![profile_id, platform_id, external_game_id],
          |row| row.get(0),
        )
        .optional()
        .map_err(|e| format!("查找会话对应条目失败：{e}"))?;

      if let Some(entry_id) = maybe_entry_id {
        let inserted = tx.execute(
          "INSERT OR IGNORE INTO play_sessions
             (entry_id, source, source_session_id, started_at, ended_at, duration_seconds, precision)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
          params![
            &entry_id,
            &sess.source,
            source_session_id,
            sess.started_at,
            sess.ended_at,
            sess.duration_seconds,
            &sess.precision,
          ],
        )
        .map_err(|e| format!("还原游玩会话失败：{e}"))?;

        if inserted > 0 {
          restored_sessions += 1;
        }
      }
    }

    tx.commit().map_err(|e| format!("提交云同步还原事务失败：{e}"))?;

    Ok(GamingCloudRestoreResult {
      restored_entries,
      restored_accounts,
      restored_sessions,
      updated_entries,
    })
  }
}

#[tauri::command]
pub async fn gaming_export_cloud_bundle(
  app: AppHandle,
  auth: tauri::State<'_, crate::travel_db::TravelSessionState>, user_id: Option<String>,
) -> Result<GamingCloudSyncBundle, String> {
  auth.check_account_partition(user_id.as_deref()).await?;
  let uid = match user_id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
    Some(u) => u,
    None => return Err("必须登录用户账号才能导出云同步数据".into()),
  };
  let profile_id = normalize_profile_id(Some(uid));
  let repo = GamingRepository::open_for_app(&app)?;
  repo.export_cloud_bundle(&profile_id, uid)
}

#[tauri::command]
pub async fn gaming_restore_cloud_bundle(
  app: AppHandle,
  auth: tauri::State<'_, crate::travel_db::TravelSessionState>, user_id: Option<String>,
  bundle: GamingCloudSyncBundle,
) -> Result<GamingCloudRestoreResult, String> {
  auth.check_account_partition(user_id.as_deref()).await?;
  let uid = match user_id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
    Some(u) => u,
    None => return Err("必须登录用户账号才能恢复云同步数据".into()),
  };
  let profile_id = normalize_profile_id(Some(uid));
  let repo = GamingRepository::open_for_app(&app)?;
  repo.restore_cloud_bundle(&profile_id, bundle)
}

#[tauri::command]
pub async fn gaming_get_overview(
  app: AppHandle,
  auth: tauri::State<'_, crate::travel_db::TravelSessionState>, user_id: Option<String>,
) -> Result<GamingProfileData, String> {
  auth.check_account_partition(user_id.as_deref()).await?;
  tauri::async_runtime::spawn_blocking(move || {
    let profile_id = normalize_profile_id(user_id.as_deref());
    let repo = GamingRepository::open_for_app(&app)?;
    repo.get_overview(&profile_id)
  })
  .await
  .map_err(|err| err.to_string())?
}

#[tauri::command]
pub async fn gaming_get_playtime_summary(
  app: AppHandle,
  auth: tauri::State<'_, crate::travel_db::TravelSessionState>, user_id: Option<String>,
) -> Result<Vec<GamingPlaytimeRow>, String> {
  auth.check_account_partition(user_id.as_deref()).await?;
  let profile_id = normalize_profile_id(user_id.as_deref());
  GamingRepository::open_for_app(&app)?.get_playtime_summary(&profile_id)
}

#[tauri::command]
pub async fn gaming_add_manual_record(
  app: AppHandle,
  auth: tauri::State<'_, crate::travel_db::TravelSessionState>, user_id: Option<String>,
  input: AddManualRecordInput,
) -> Result<ManualRecordSavedResult, String> {
  auth.check_account_partition(user_id.as_deref()).await?;
  let profile_id = normalize_profile_id(user_id.as_deref());
  let repo = GamingRepository::open_for_app(&app)?;
  repo.add_manual_record(&profile_id, input)
}

#[tauri::command]
pub async fn gaming_add_manual_library_game(
  app: AppHandle,
  auth: tauri::State<'_, crate::travel_db::TravelSessionState>, user_id: Option<String>,
  input: AddLibraryGameInput,
) -> Result<LibraryGameAddedResult, String> {
  auth.check_account_partition(user_id.as_deref()).await?;
  let profile_id = normalize_profile_id(user_id.as_deref());
  let repo = GamingRepository::open_for_app(&app)?;
  repo.add_manual_library_game(&profile_id, input)
}

#[tauri::command]
pub async fn gaming_import_library_entries(
  app: AppHandle,
  auth: tauri::State<'_, crate::travel_db::TravelSessionState>, user_id: Option<String>,
  items: Vec<ImportLibraryItemInput>,
  source: Option<String>,
) -> Result<BatchImportLibraryResult, String> {
  auth.check_account_partition(user_id.as_deref()).await?;
  let profile_id = normalize_profile_id(user_id.as_deref());
  let repo = GamingRepository::open_for_app(&app)?;
  match source.as_deref() {
    None => repo.import_library_entries(&profile_id, items),
    Some(source @ ("openxbl" | "legendary")) => {
      repo.import_library_entries_from(&profile_id, items, source, None)
    }
    _ => Err("无法识别游戏库导入来源。".into()),
  }
}

#[tauri::command]
pub async fn gaming_update_game_classification(
  app: AppHandle,
  auth: tauri::State<'_, crate::travel_db::TravelSessionState>, user_id: Option<String>,
  game_id: String,
  category: String,
  excluded: bool,
) -> Result<(), String> {
  auth.check_account_partition(user_id.as_deref()).await?;
  let profile_id = normalize_profile_id(user_id.as_deref());
  let repo = GamingRepository::open_for_app(&app)?;
  repo.update_game_classification(&profile_id, &game_id, &category, excluded)
}

#[tauri::command]
pub async fn gaming_delete_manual_record(
  app: AppHandle,
  auth: tauri::State<'_, crate::travel_db::TravelSessionState>, user_id: Option<String>,
  log_id: String,
) -> Result<(), String> {
  auth.check_account_partition(user_id.as_deref()).await?;
  let profile_id = normalize_profile_id(user_id.as_deref());
  let repo = GamingRepository::open_for_app(&app)?;
  repo.delete_manual_record(&profile_id, &log_id)
}

#[tauri::command]
pub async fn gaming_scan_installed_games(
  app: AppHandle,
  auth: tauri::State<'_, crate::travel_db::TravelSessionState>, user_id: Option<String>,
) -> Result<crate::gaming_scanner::ScanLocalGamesResult, String> {
  auth.check_account_partition(user_id.as_deref()).await?;
  let profile_id = normalize_profile_id(user_id.as_deref());
  let repo = GamingRepository::open_for_app(&app)?;
  repo.scan_local_installed_games(&profile_id)
}

#[tauri::command]
pub async fn gaming_import_installed_entries(
  app: AppHandle,
  auth: tauri::State<'_, crate::travel_db::TravelSessionState>, user_id: Option<String>,
  items: Vec<crate::gaming_scanner::ImportInstalledGameInput>,
) -> Result<crate::gaming_scanner::BatchImportInstalledResult, String> {
  auth.check_account_partition(user_id.as_deref()).await?;
  let profile_id = normalize_profile_id(user_id.as_deref());
  let repo = GamingRepository::open_for_app(&app)?;
  repo.import_installed_entries(&profile_id, items)
}

#[tauri::command]
pub async fn gaming_set_process_tracking_config(
  app: AppHandle,
  auth: tauri::State<'_, crate::travel_db::TravelSessionState>, user_id: Option<String>,
  input: SetProcessTrackingInput,
) -> Result<ProcessTrackingConfig, String> {
  auth.check_account_partition(user_id.as_deref()).await?;
  set_current_tracking_user(user_id.clone());
  let profile_id = normalize_profile_id(user_id.as_deref());
  let repo = GamingRepository::open_for_app(&app)?;
  repo.set_process_tracking_config(&profile_id, input)
}

#[tauri::command]
pub async fn gaming_record_process_session(
  app: AppHandle,
  auth: tauri::State<'_, crate::travel_db::TravelSessionState>, user_id: Option<String>,
  entry_id: String,
  started_at: i64,
  ended_at: i64,
) -> Result<(), String> {
  auth.check_account_partition(user_id.as_deref()).await?;
  let profile_id = normalize_profile_id(user_id.as_deref());
  let repo = GamingRepository::open_for_app(&app)?;
  repo.record_process_runtime_session(&profile_id, &entry_id, started_at, ended_at)
}

use std::sync::RwLock;

static CURRENT_TRACKING_USER: RwLock<Option<String>> = RwLock::new(None);

pub fn set_current_tracking_user(user_id: Option<String>) {
  if let Ok(mut lock) = CURRENT_TRACKING_USER.write() {
    *lock = user_id;
  }
}

pub fn get_current_tracking_user() -> Option<String> {
  CURRENT_TRACKING_USER.read().ok().and_then(|u| u.clone())
}

#[tauri::command]
pub async fn gaming_set_active_user(
  app: AppHandle,
  auth: tauri::State<'_, crate::travel_db::TravelSessionState>, user_id: Option<String>,
) -> Result<(), String> {
  auth.check_account_partition(user_id.as_deref()).await?;
  let old_user = get_current_tracking_user();
  let old_profile = normalize_profile_id(old_user.as_deref());
  let new_profile = normalize_profile_id(user_id.as_deref());

  if old_profile != new_profile
    && let Ok(repo) = GamingRepository::open_for_app(&app)
      && let Ok(conn) = repo.open_connection() {
        let _ = repo.settle_active_sessions_for_profile(&conn, &old_profile);
      }

  set_current_tracking_user(user_id);
  Ok(())
}

#[cfg(test)]
mod tests {
  use super::*;
  use std::path::Path;

  fn temp_db_path(label: &str) -> PathBuf {
    crate::db_support::temp_db_path(&format!("gaming-{label}"), "gaming-life.sqlite3")
  }

  fn cleanup_db(path: &Path) {
    if let Some(dir) = path.parent() {
      let _ = std::fs::remove_dir_all(dir);
    }
  }

  #[test]
  fn playtime_summary_reads_only_the_profiles_latest_preferred_snapshot() {
    let path = temp_db_path("steam-summary");
    let repo = GamingRepository::open(path.clone()).unwrap();
    let conn = repo.open_connection().unwrap();
    conn.execute_batch(
      "INSERT INTO game_accounts VALUES
         ('steam-a','user:a','steam','account-a',NULL),
         ('steam-b','user:b','steam','account-b',NULL),
         ('xbox-a','user:a','xbox','account-x',NULL);
       INSERT INTO games VALUES ('obs','user:a','OBS Studio'), ('wallpaper','user:a','Wallpaper Engine'),
         ('other','user:b','Other account game'), ('xbox','user:a','Xbox game');
       INSERT INTO game_categories VALUES ('obs','software',0);
       INSERT INTO game_platform_entries VALUES
         ('obs','user:a','steam-a','obs','1905180','steam'),
         ('wallpaper','user:a','steam-a','wallpaper','431960','steam'),
         ('other','user:b','steam-b','other','10','steam'),
         ('xbox','user:a','xbox-a','xbox','20','manual');
       INSERT INTO playtime_snapshots VALUES
         ('obs','steam',10,3600,NULL,NULL,'seconds','platform_reported'),
         ('obs','steam',20,7200,NULL,NULL,'seconds','platform_reported'),
         ('obs','manual',30,10800,NULL,NULL,'seconds','user_reported'),
         ('other','steam',20,3600,NULL,NULL,'seconds','platform_reported'),
         ('xbox','manual',20,3600,NULL,NULL,'seconds','user_reported');",
    ).unwrap();
    let rows = repo.get_playtime_summary("user:a").unwrap();
    assert_eq!(rows.len(), 3);
    assert!(rows.iter().any(|row| row.platform_id == "xbox"));
    let obs = rows.iter().find(|row| row.id == "obs").unwrap();
    assert_eq!(obs.category, "software");
    assert_eq!(obs.snapshot.as_ref().unwrap().lifetime_seconds, 7_200);
    assert!(rows.iter().find(|row| row.id == "wallpaper").unwrap().snapshot.is_none());
    drop(conn);
    cleanup_db(&path);
  }

  #[test]
  fn test_empty_db_boots_cleanly_with_fk_and_migrations() {
    let path = temp_db_path("empty-boot");
    let repo = GamingRepository::open(path.clone()).expect("open empty db");
    let overview = repo
      .get_overview(&normalize_profile_id(None))
      .expect("get guest overview");

    assert_eq!(overview.profile_id, "guest");
    assert_eq!(overview.schema_version, 5);
    assert_eq!(overview.platforms.len(), 15);
    assert!(overview.entries.is_empty());
    assert!(overview.snapshots.is_empty());
    assert!(overview.manual_logs.is_empty());
    assert!(overview.sessions.is_empty());

    // 确认 SQLite 外键真正生效（向非法 platform_id 插入应报错）
    let conn = repo.open_connection().expect("reopen conn");
    let fk_err = conn.execute(
      "INSERT INTO game_accounts (id, profile_id, platform_id, external_id)
       VALUES ('acc-invalid', 'guest', 'non-existent-platform', 'x')",
      [],
    );
    assert!(fk_err.is_err(), "外键约束必须阻止非法 platform_id 插入");

    drop(conn);
    drop(repo);
    cleanup_db(&path);
  }

  #[test]
  fn test_manual_backfill_without_time_range_does_not_fabricate_session_and_persists_across_restart() {
    let path = temp_db_path("backfill-restart");
    let profile = normalize_profile_id(Some("acc-001"));

    {
      let repo = GamingRepository::open(path.clone()).expect("open db");
      let saved = repo
        .add_manual_record(
          &profile,
          AddManualRecordInput {
            entry_id: None,
            title: "黑神话：悟空".to_string(),
            platform_id: "steam".to_string(),
            played_date: "2026-11-18".to_string(),
            duration_seconds: 5400,
            original_unit: "minutes".to_string(),
            started_at: None,
            ended_at: None,
            category: Some("game".to_string()),
            excluded: Some(false),
            ownership_status: None,
            note: Some("第一章补录".to_string()),
          },
        )
        .expect("save backfill");

      assert!(!saved.saved_as_session, "未填起止时间不得保存为会话");
      assert_eq!(saved.lifetime_seconds, 5400);
    }

    // 模拟重启：重新打开 SQLite 文件读回
    {
      let repo_after_restart = GamingRepository::open(path.clone()).expect("reopen db");
      let overview = repo_after_restart
        .get_overview(&profile)
        .expect("load overview after restart");

      assert_eq!(overview.entries.len(), 1);
      assert_eq!(overview.entries[0].title, "黑神话：悟空");
      assert_eq!(overview.entries[0].platform_id, "steam");
      assert_eq!(overview.entries[0].category, "game");
      assert!(!overview.entries[0].excluded);
      assert_eq!(overview.entries[0].ownership_status, "played_only");
      assert!(overview.entries[0].playtime_known);
      assert_eq!(
        overview.entries[0].latest_manual_played_date.as_deref(),
        Some("2026-11-18")
      );
      assert_eq!(overview.entries[0].manual_log_count, 1);
      assert_eq!(overview.entries[0].session_count, 0);

      assert_eq!(overview.manual_logs.len(), 1);
      assert!(!overview.manual_logs[0].has_explicit_time_range);
      assert_eq!(overview.manual_logs[0].started_at, None);
      assert_eq!(overview.manual_logs[0].ended_at, None);
      assert!(
        overview.sessions.is_empty(),
        "仅填日期和时长时，play_sessions 必须为空，严禁编造起止时间"
      );

      assert_eq!(overview.snapshots.len(), 1);
      assert_eq!(overview.snapshots[0].lifetime_seconds, 5400);
      assert_eq!(overview.snapshots[0].last_played_at, None);
      assert_eq!(overview.snapshots[0].precision, "user_reported");
    }

    cleanup_db(&path);
  }

  #[test]
  fn test_manual_record_with_explicit_time_range_saves_session_and_accumulates_same_platform() {
    let path = temp_db_path("explicit-session");
    let profile = normalize_profile_id(Some("acc-002"));
    let repo = GamingRepository::open(path.clone()).expect("open db");

    // 第 1 条：仅补录日期与时长
    let first = repo
      .add_manual_record(
        &profile,
        AddManualRecordInput {
          entry_id: None,
          title: "艾尔登法环".to_string(),
          platform_id: "steam".to_string(),
          played_date: "2026-11-17".to_string(),
          duration_seconds: 3600,
          original_unit: "minutes".to_string(),
          started_at: None,
          ended_at: None,
          category: Some("game".to_string()),
          excluded: Some(false),
          ownership_status: None,
          note: None,
        },
      )
      .expect("save first");
    assert!(!first.saved_as_session);

    // 第 2 条：同一平台同游戏明确填写起止时间（20:00 ~ 21:30）
    let start_ts = 1_795_003_200_i64;
    let end_ts = start_ts + 5400;
    let second = repo
      .add_manual_record(
        &profile,
        AddManualRecordInput {
          entry_id: None,
          title: "艾尔登法环".to_string(),
          platform_id: "steam".to_string(),
          played_date: "2026-11-18".to_string(),
          duration_seconds: 5400,
          original_unit: "minutes".to_string(),
          started_at: Some(start_ts),
          ended_at: Some(end_ts),
          category: None,
          excluded: None,
          ownership_status: None,
          note: Some("夜晚实打".to_string()),
        },
      )
      .expect("save second");

    assert!(second.saved_as_session);
    assert_eq!(second.entry_id, first.entry_id);
    assert_eq!(second.lifetime_seconds, 9000);

    // 第 3 条：不同平台同名游戏不按名称盲目合并
    let ps_record = repo
      .add_manual_record(
        &profile,
        AddManualRecordInput {
          entry_id: None,
          title: "艾尔登法环".to_string(),
          platform_id: "playstation".to_string(),
          played_date: "2026-11-18".to_string(),
          duration_seconds: 1800,
          original_unit: "minutes".to_string(),
          started_at: None,
          ended_at: None,
          category: Some("game".to_string()),
          excluded: Some(false),
          ownership_status: None,
          note: None,
        },
      )
      .expect("save ps record");
    assert_ne!(ps_record.game_id, first.game_id);

    let overview = repo.get_overview(&profile).expect("overview");
    assert_eq!(overview.entries.len(), 2);
    assert_eq!(overview.sessions.len(), 1);
    assert_eq!(overview.sessions[0].started_at, start_ts);
    assert_eq!(overview.sessions[0].ended_at, end_ts);
    assert_eq!(overview.sessions[0].duration_seconds, 5400);

    drop(repo);
    cleanup_db(&path);
  }

  #[test]
  fn test_account_isolation_and_non_game_exclusion_and_failure_atomicity() {
    let path = temp_db_path("isolation-and-errors");
    let guest = normalize_profile_id(None);
    let user_a = normalize_profile_id(Some("alice-uuid"));
    let user_b = normalize_profile_id(Some("bob-uuid"));
    let repo = GamingRepository::open(path.clone()).expect("open db");

    // 访客写入 1 条
    let guest_res = repo
      .add_manual_record(
        &guest,
        AddManualRecordInput {
          entry_id: None,
          title: "塞尔达传说：王国之泪".to_string(),
          platform_id: "nintendo".to_string(),
          played_date: "2026-11-18".to_string(),
          duration_seconds: 7200,
          original_unit: "minutes".to_string(),
          started_at: None,
          ended_at: None,
          category: Some("game".to_string()),
          excluded: Some(false),
          ownership_status: Some("owned".to_string()),
          note: None,
        },
      )
      .expect("guest save");

    // Alice 写入 1 条游戏 + 1 条软件 + 1 条仅入库无时长的订阅游戏
    let alice_game = repo
      .add_manual_record(
        &user_a,
        AddManualRecordInput {
          entry_id: None,
          title: "空洞骑士".to_string(),
          platform_id: "steam".to_string(),
          played_date: "2026-11-18".to_string(),
          duration_seconds: 3600,
          original_unit: "minutes".to_string(),
          started_at: None,
          ended_at: None,
          category: Some("game".to_string()),
          excluded: Some(false),
          ownership_status: None,
          note: None,
        },
      )
      .expect("alice game save");

    let alice_software = repo
      .add_manual_record(
        &user_a,
        AddManualRecordInput {
          entry_id: None,
          title: "Wallpaper Engine".to_string(),
          platform_id: "steam".to_string(),
          played_date: "2026-11-18".to_string(),
          duration_seconds: 10800,
          original_unit: "minutes".to_string(),
          started_at: None,
          ended_at: None,
          category: Some("software".to_string()),
          excluded: Some(true),
          ownership_status: None,
          note: None,
        },
      )
      .expect("alice software save");

    let alice_sub = repo
      .add_manual_library_game(
        &user_a,
        AddLibraryGameInput {
          title: "极限竞速：地平线 5".to_string(),
          platform_id: "xbox".to_string(),
          ownership_status: "subscription".to_string(),
          category: Some("game".to_string()),
          excluded: Some(false),
        },
      )
      .expect("alice sub save");
    assert_eq!(alice_sub.ownership_status, "subscription");
    assert!(!alice_sub.playtime_known, "仅入库未填时长时 playtime_known 必须为 false");

    // 账号隔离检查
    assert_eq!(repo.get_overview(&guest).unwrap().entries.len(), 1);
    assert_eq!(repo.get_overview(&user_a).unwrap().entries.len(), 3);
    assert_eq!(repo.get_overview(&user_b).unwrap().entries.len(), 0);

    // 跨账号修改分类必须被拒绝
    let cross_update =
      repo.update_game_classification(&user_b, &alice_game.game_id, "software", true);
    assert!(cross_update.is_err());

    // 本账号修改排除状态成功并持久保留
    repo
      .update_game_classification(&user_a, &alice_software.game_id, "software", true)
      .expect("alice update classification");
    let alice_entries = repo.get_overview(&user_a).unwrap().entries;
    let sw = alice_entries
      .iter()
      .find(|e| e.game_id == alice_software.game_id)
      .expect("software entry");
    assert_eq!(sw.category, "software");
    assert!(sw.excluded);

    // 非法输入（仅填开始时间未填结束时间、非法日期）必须报错且不写入脏数据
    let bad_partial_time = repo.add_manual_record(
      &user_b,
      AddManualRecordInput {
        entry_id: None,
        title: "脏数据测试".to_string(),
        platform_id: "steam".to_string(),
        played_date: "2026-11-18".to_string(),
        duration_seconds: 1800,
        original_unit: "minutes".to_string(),
        started_at: Some(1_795_003_200),
        ended_at: None,
        category: Some("game".to_string()),
        excluded: Some(false),
        ownership_status: None,
        note: None,
      },
    );
    assert!(bad_partial_time.is_err());

    let bad_date = repo.add_manual_record(
      &user_b,
      AddManualRecordInput {
        entry_id: None,
        title: "非法日期测试".to_string(),
        platform_id: "steam".to_string(),
        played_date: "2026-02-29".to_string(),
        duration_seconds: 1800,
        original_unit: "minutes".to_string(),
        started_at: None,
        ended_at: None,
        category: Some("game".to_string()),
        excluded: Some(false),
        ownership_status: None,
        note: None,
      },
    );
    assert!(bad_date.is_err());
    assert_eq!(repo.get_overview(&user_b).unwrap().entries.len(), 0);

    // 删除单条访客补录记录后，孤立条目被干净清理
    repo
      .delete_manual_record(&guest, &guest_res.log_id)
      .expect("delete guest record");
    assert_eq!(repo.get_overview(&guest).unwrap().entries.len(), 0);
    assert_eq!(repo.get_overview(&user_a).unwrap().entries.len(), 3);

    drop(repo);
    cleanup_db(&path);
  }

  #[test]
  fn test_batch_import_idempotency_ownership_unknown_playtime_and_restart() {
    let path = temp_db_path("batch-import");
    let user_a = normalize_profile_id(Some("import-alice"));
    let user_b = normalize_profile_id(Some("import-bob"));

    let make_batch = || {
      vec![
        ImportLibraryItemInput {
          title: "心灵杀手 2".to_string(),
          platform_id: "epic".to_string(),
          ownership_status: "owned".to_string(),
          lifetime_seconds: Some(7200),
          original_unit: Some("minutes".to_string()),
          external_game_id: Some("epic-aw2".to_string()),
          category: Some("game".to_string()),
          excluded: Some(false),
          last_played_at: None,
        },
        ImportLibraryItemInput {
          title: "极限竞速：地平线 5".to_string(),
          platform_id: "xbox".to_string(),
          ownership_status: "subscription".to_string(),
          lifetime_seconds: None, // 缺失时长 -> 必须显示「未知」
          original_unit: None,
          external_game_id: None,
          category: Some("game".to_string()),
          excluded: Some(false),
          last_played_at: None,
        },
        ImportLibraryItemInput {
          title: "巫师 3：狂猎".to_string(),
          platform_id: "gog".to_string(),
          ownership_status: "installed_only".to_string(),
          lifetime_seconds: Some(0), // 明确 0 -> 显示「0 小时」
          original_unit: Some("minutes".to_string()),
          external_game_id: Some("gog-1207664643".to_string()),
          category: Some("game".to_string()),
          excluded: Some(false),
          last_played_at: None,
        },
        // 批内重复项
        ImportLibraryItemInput {
          title: "心灵杀手 2".to_string(),
          platform_id: "epic".to_string(),
          ownership_status: "owned".to_string(),
          lifetime_seconds: Some(7200),
          original_unit: Some("minutes".to_string()),
          external_game_id: Some("epic-aw2".to_string()),
          category: Some("game".to_string()),
          excluded: Some(false),
          last_played_at: None,
        },
        // 无效项（非法平台）
        ImportLibraryItemInput {
          title: "无效平台条目".to_string(),
          platform_id: "unknown-store".to_string(),
          ownership_status: "owned".to_string(),
          lifetime_seconds: None,
          original_unit: None,
          external_game_id: None,
          category: Some("game".to_string()),
          excluded: Some(false),
          last_played_at: None,
        },
      ]
    };

    {
      let repo = GamingRepository::open(path.clone()).expect("open db");

      // 首次导入：新增 3 条、批内重复 1 条、无效 1 条
      let first = repo
        .import_library_entries(&user_a, make_batch())
        .expect("first batch import");
      assert_eq!(first.inserted_count, 3);
      assert_eq!(first.duplicate_count, 1);
      assert_eq!(first.invalid_count, 1);

      // 重复导入同一批次：全部识别为重复，不重复建项、不累加时长
      let second = repo
        .import_library_entries(&user_a, make_batch())
        .expect("second batch import");
      assert_eq!(second.inserted_count, 0);
      assert_eq!(second.duplicate_count, 4);
      assert_eq!(second.invalid_count, 1);
    }

    // 模拟重启重新打开 SQLite 文件读回
    {
      let reopened = GamingRepository::open(path.clone()).expect("reopen db");
      let alice = reopened.get_overview(&user_a).expect("alice overview");
      let bob = reopened.get_overview(&user_b).expect("bob overview");

      assert_eq!(alice.entries.len(), 3, "重复导入绝不得产生重复条目");
      assert!(alice.sessions.is_empty(), "批量导入不得编造 play_sessions");
      assert!(bob.entries.is_empty(), "多账号隔离：Bob 不得看到 Alice 的导入记录");

      let aw2 = alice.entries.iter().find(|e| e.title == "心灵杀手 2").unwrap();
      assert_eq!(aw2.ownership_status, "owned");
      assert!(aw2.playtime_known);
      let aw2_snaps: Vec<_> = alice.snapshots.iter().filter(|s| s.entry_id == aw2.id).collect();
      assert_eq!(aw2_snaps.len(), 1);
      assert_eq!(aw2_snaps[0].lifetime_seconds, 7200, "重复导入绝不得累加时长");

      let fh5 = alice.entries.iter().find(|e| e.title == "极限竞速：地平线 5").unwrap();
      assert_eq!(fh5.ownership_status, "subscription");
      assert!(!fh5.playtime_known, "没有时长时 playtime_known 必须为 false（显示未知）");
      assert!(alice.snapshots.iter().all(|s| s.entry_id != fh5.id));

      let w3 = alice.entries.iter().find(|e| e.title == "巫师 3：狂猎").unwrap();
      assert_eq!(w3.ownership_status, "installed_only");
      assert!(w3.playtime_known, "明确 0 时 playtime_known 必须为 true（显示 0 小时）");
      let w3_snap = alice.snapshots.iter().find(|s| s.entry_id == w3.id).unwrap();
      assert_eq!(w3_snap.lifetime_seconds, 0);
    }

    cleanup_db(&path);
  }

  #[test]
  fn test_batch_import_same_name_different_external_ids_and_timestamp_validation() {
    let path = temp_db_path("batch-import-editions");
    let user_a = normalize_profile_id(Some("import-editions-alice"));
    let repo = GamingRepository::open(path.clone()).expect("open db");

    // 1. 同平台、同名、外部 ID 分别为 edition-a 和 edition-b 的两条记录，必须同时被作为新增保存
    let editions_batch = vec![
      ImportLibraryItemInput {
        title: "赛博朋克 2077".to_string(),
        platform_id: "gog".to_string(),
        ownership_status: "owned".to_string(),
        lifetime_seconds: Some(3600),
        original_unit: Some("minutes".to_string()),
        external_game_id: Some("edition-a".to_string()),
        category: Some("game".to_string()),
        excluded: Some(false),
        last_played_at: Some(1709164800), // 2024-02-29 闰日时间戳
      },
      ImportLibraryItemInput {
        title: "赛博朋克 2077".to_string(),
        platform_id: "gog".to_string(),
        ownership_status: "owned".to_string(),
        lifetime_seconds: Some(7200),
        original_unit: Some("minutes".to_string()),
        external_game_id: Some("edition-b".to_string()),
        category: Some("game".to_string()),
        excluded: Some(false),
        last_played_at: None,
      },
      // 异常时间戳测试项（负数）
      ImportLibraryItemInput {
        title: "Bad Timestamp Negative".to_string(),
        platform_id: "gog".to_string(),
        ownership_status: "owned".to_string(),
        lifetime_seconds: None,
        original_unit: None,
        external_game_id: Some("bad-ts-neg".to_string()),
        category: Some("game".to_string()),
        excluded: Some(false),
        last_played_at: Some(-100),
      },
      // 异常时间戳测试项（超上限）
      ImportLibraryItemInput {
        title: "Bad Timestamp Future".to_string(),
        platform_id: "gog".to_string(),
        ownership_status: "owned".to_string(),
        lifetime_seconds: None,
        original_unit: None,
        external_game_id: Some("bad-ts-future".to_string()),
        category: Some("game".to_string()),
        excluded: Some(false),
        last_played_at: Some(9999999999),
      },
    ];

    let res = repo
      .import_library_entries(&user_a, editions_batch.clone())
      .expect("import editions");

    assert_eq!(res.inserted_count, 2, "edition-a 与 edition-b 必须均作为新增入库");
    assert_eq!(res.duplicate_count, 0);
    assert_eq!(res.invalid_count, 2, "两个异常时间戳项必须判定为无效");

    // 检查 SQLite 数据：必须存在两条 platform_entries，且共享同一个 game_id
    let overview = repo.get_overview(&user_a).expect("overview");
    assert_eq!(overview.entries.len(), 2);
    let entry_a = overview.entries.iter().find(|e| e.external_game_id == "edition-a").unwrap();
    let entry_b = overview.entries.iter().find(|e| e.external_game_id == "edition-b").unwrap();
    assert_eq!(entry_a.title, "赛博朋克 2077");
    assert_eq!(entry_b.title, "赛博朋克 2077");
    assert_eq!(entry_a.game_id, entry_b.game_id, "同名游戏应关联同一 game_id 跨版本归并展示");

    // 再次导入完全相同的批次：edition-a 与 edition-b 必须均被判为重复
    let res_repeat = repo
      .import_library_entries(&user_a, editions_batch)
      .expect("repeat import editions");
    assert_eq!(res_repeat.inserted_count, 0);
    assert_eq!(res_repeat.duplicate_count, 2, "再次导入时两个版本均判为重复");
    assert_eq!(res_repeat.invalid_count, 2);

    // 2. 缺少外部 ID 时的按名称兜底行为
    let fallback_first = repo
      .import_library_entries(
        &user_a,
        vec![ImportLibraryItemInput {
          title: "空洞骑士".to_string(),
          platform_id: "epic".to_string(),
          ownership_status: "owned".to_string(),
          lifetime_seconds: Some(1800),
          original_unit: Some("minutes".to_string()),
          external_game_id: None,
          category: Some("game".to_string()),
          excluded: Some(false),
          last_played_at: None,
        }],
      )
      .expect("import fallback first");
    assert_eq!(fallback_first.inserted_count, 1);

    // 再次导入同样无外部 ID 的同名项，按名称兜底判重复
    let fallback_second = repo
      .import_library_entries(
        &user_a,
        vec![ImportLibraryItemInput {
          title: "空洞骑士".to_string(),
          platform_id: "epic".to_string(),
          ownership_status: "owned".to_string(),
          lifetime_seconds: Some(1800),
          original_unit: Some("minutes".to_string()),
          external_game_id: None,
          category: Some("game".to_string()),
          excluded: Some(false),
          last_played_at: None,
        }],
      )
      .expect("import fallback second");
    assert_eq!(fallback_second.inserted_count, 0);
    assert_eq!(fallback_second.duplicate_count, 1);

    drop(repo);
    cleanup_db(&path);
  }

  #[test]
  fn test_local_installed_scan_import_and_process_tracking_isolation() {
    let path = temp_db_path("scan-tracker");
    let user_a = normalize_profile_id(Some("scanner-alice"));
    let repo = GamingRepository::open(path.clone()).expect("open db");

    // 1. 本机扫描结果导入测试
    let scan_inputs = vec![
      crate::gaming_scanner::ImportInstalledGameInput {
        title: "黑神话：悟空".to_string(),
        platform_id: "epic".to_string(),
        external_game_id: Some("epic-bmw".to_string()),
        install_dir: Some(r"D:\Games\BlackMythWukong".to_string()),
        executable_path: Some(r"D:\Games\BlackMythWukong\b1.exe".to_string()),
        category: Some("game".to_string()),
        excluded: Some(false),
      },
      crate::gaming_scanner::ImportInstalledGameInput {
        title: "独立武侠模拟器".to_string(),
        platform_id: "windows".to_string(),
        external_game_id: Some("win-wuxia".to_string()),
        install_dir: Some(r"C:\Games\Wuxia".to_string()),
        executable_path: Some(r"C:\Games\Wuxia\Wuxia.exe".to_string()),
        category: Some("game".to_string()),
        excluded: Some(false),
      },
    ];

    let import_res = repo
      .import_installed_entries(&user_a, scan_inputs.clone())
      .expect("import installed entries");
    assert_eq!(import_res.inserted_count, 2);
    assert_eq!(import_res.duplicate_count, 0);

    // 再次导入完全相同的清单，幂等去重
    let repeat_res = repo
      .import_installed_entries(&user_a, scan_inputs)
      .expect("repeat import installed entries");
    assert_eq!(repeat_res.inserted_count, 0);
    assert_eq!(repeat_res.duplicate_count, 2);

    let overview = repo.get_overview(&user_a).expect("overview");
    assert_eq!(overview.entries.len(), 2);

    for entry in &overview.entries {
      assert_eq!(entry.ownership_status, "installed_only", "清单扫描入库只标「本机已安装」");
      assert_eq!(entry.library_source, "local_scan");
      assert!(!entry.playtime_known, "扫描入库时长必须为未知（不虚构 0 小时）");
      assert!(entry.install_dir.is_some());
      assert!(entry.executable_path.is_some());
      assert!(!entry.tracker_enabled, "进程追踪必须默认关闭");
      assert_eq!(entry.session_count, 0, "扫描入库绝不得虚构会话");
    }

    // 2. 进程追踪配置启用与会话记录
    let entry_wukong = overview.entries.iter().find(|e| e.title == "黑神话：悟空").unwrap();

    let set_cfg = repo
      .set_process_tracking_config(
        &user_a,
        SetProcessTrackingInput {
          entry_id: entry_wukong.id.clone(),
          enabled: true,
          process_name: "b1.exe".to_string(),
          executable_path: entry_wukong.executable_path.clone(),
        },
      )
      .expect("set tracking config");
    assert!(set_cfg.enabled);
    assert_eq!(set_cfg.process_name, "b1.exe");

    // 记录一条进程运行时长会话
    let started_at = 1_795_300_000;
    let ended_at = started_at + 3600;
    repo
      .record_process_runtime_session(&user_a, &entry_wukong.id, started_at, ended_at)
      .expect("record process session");

    let overview_after = repo.get_overview(&user_a).expect("overview after");
    let wukong_after = overview_after.entries.iter().find(|e| e.title == "黑神话：悟空").unwrap();
    assert!(wukong_after.tracker_enabled);
    assert_eq!(wukong_after.tracker_process_name.as_deref(), Some("b1.exe"));
    assert_eq!(wukong_after.session_count, 1);

    // 关键校验：play_sessions 中必须为 process_runtime，且绝不生成 playtime_snapshots（不与平台累计相加）
    let session = overview_after.sessions.iter().find(|s| s.entry_id == entry_wukong.id).unwrap();
    assert_eq!(session.source, "process_tracker");
    assert_eq!(session.precision, "process_runtime");
    assert_eq!(session.duration_seconds, 3600);
    assert!(
      overview_after.snapshots.iter().all(|s| s.entry_id != entry_wukong.id),
      "进程追踪会话绝不得修改或生成快照，不和平台累计直接相加"
    );

    // 3. 完整路径匹配与 Windows 进程追踪状态校验
    use crate::gaming_tracker::{is_executable_running, normalize_windows_path};

    // 路径标准化与扩展前缀处理
    assert_eq!(
      normalize_windows_path(r#""C:/Games/BlackMyth/b1.exe" "#),
      r"c:\games\blackmyth\b1.exe"
    );
    assert_eq!(
      normalize_windows_path(r"\\?\C:\Games\BlackMyth\b1.exe"),
      r"c:\games\blackmyth\b1.exe"
    );

    // 路径缺失或空路径坚决不计入（返回 false）
    assert!(!is_executable_running(None));
    assert!(!is_executable_running(Some("")));
    assert!(!is_executable_running(Some("   ")));
    assert!(!is_executable_running(Some(r"C:\nonexistent_dir\b1.exe")));

    // 针对当前运行中的测试进程进行全路径与同名异目录隔离校验
    if let Ok(current_exe) = std::env::current_exe() {
      let current_exe_str = current_exe.to_string_lossy().to_string();
      // 真实自身完整路径必须能被识别为运行中
      assert!(is_executable_running(Some(&current_exe_str)));

      // 关键：不同目录下的同名程序绝对不得判定为运行
      if let Some(file_name) = current_exe.file_name().and_then(|n| n.to_str()) {
        let fake_path = format!(r"C:\FakeOtherDir\{file_name}");
        assert!(!is_executable_running(Some(&fake_path)));
      }
    }

    // 4. 崩溃恢复与心跳持久化测试（无须依赖关闭回调）
    let conn = repo.open_connection().unwrap();
    conn.execute(
      "INSERT INTO game_process_active_sessions
         (entry_id, profile_id, started_at, last_heartbeat_at, executable_path, process_name)
       VALUES (?1, 'user_1', 1795400000, 1795400045, 'C:\\Games\\b1.exe', 'b1.exe')",
      params![&entry_wukong.id],
    ).unwrap();

    // 模拟异常崩溃后重启打开仓储：孤立活跃会话自动按最后心跳结算为正式会话
    let recovered = repo.recover_orphaned_process_sessions().unwrap();
    assert_eq!(recovered, 1, "异常崩溃启动时必须恢复未结算的活跃会话");

    let active_count: i64 = conn.query_row(
      "SELECT count(*) FROM game_process_active_sessions",
      [],
      |r| r.get(0),
    ).unwrap();
    assert_eq!(active_count, 0, "恢复后活跃会话表必须清空");

    let recovered_session: (String, i64, i64) = conn.query_row(
      "SELECT precision, duration_seconds, ended_at FROM play_sessions WHERE entry_id = ?1 ORDER BY ended_at DESC LIMIT 1",
      params![&entry_wukong.id],
      |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
    ).unwrap();
    assert_eq!(recovered_session.0, "process_runtime");
    assert_eq!(recovered_session.1, 45); // 1795400045 - 1795400000 = 45s
    assert_eq!(recovered_session.2, 1795400045);

    // 5. 停用追踪与账号切换安全结算测试
    conn.execute(
      "INSERT INTO game_process_active_sessions
         (entry_id, profile_id, started_at, last_heartbeat_at, executable_path, process_name)
       VALUES (?1, 'user_1', 1795500000, 1795500030, 'C:\\Games\\b1.exe', 'b1.exe')",
      params![&entry_wukong.id],
    ).unwrap();

    // 用户在界面关闭追踪 -> 立即结算该 entry 的活跃会话
    let settled_entry = repo.settle_active_session_for_entry(&entry_wukong.id).unwrap();
    assert!(settled_entry);

    // 切换账号 -> 结算当前账号的所有活跃会话
    conn.execute(
      "INSERT INTO game_process_active_sessions
         (entry_id, profile_id, started_at, last_heartbeat_at, executable_path, process_name)
       VALUES (?1, 'user_1', 1795600000, 1795600060, 'C:\\Games\\b1.exe', 'b1.exe')",
      params![&entry_wukong.id],
    ).unwrap();
    let settled_profile = repo.settle_active_sessions_for_profile(&conn, "user_1").unwrap();
    assert_eq!(settled_profile, 1);

    drop(conn);

    drop(repo);
    cleanup_db(&path);
  }

  #[test]
  fn test_cloud_bundle_export_and_restore_blank_device() {
    let path_src = temp_db_path("gaming_cloud_src");
    let repo_src = GamingRepository::open(path_src.clone()).expect("open src db");
    let path_dest = temp_db_path("gaming_cloud_dest");
    let repo_dest = GamingRepository::open(path_dest.clone()).expect("open dest db");

    // 1. 在源数据库中添加游戏与时长、会话
    let _ = repo_src.import_library_entries(
      "user:uid_test",
      vec![
        ImportLibraryItemInput {
          title: "Black Myth: Wukong".into(),
          platform_id: "steam".into(),
          ownership_status: "owned".into(),
          lifetime_seconds: Some(7200),
          original_unit: Some("seconds".into()),
          external_game_id: Some("2358720".into()),
          category: Some("game".into()),
          excluded: Some(false),
          last_played_at: Some(1730000000),
        },
        ImportLibraryItemInput {
          title: "Forza Horizon 5".into(),
          platform_id: "xbox".into(),
          ownership_status: "subscription".into(),
          lifetime_seconds: Some(3600),
          original_unit: Some("seconds".into()),
          external_game_id: Some("forza-5".into()),
          category: Some("game".into()),
          excluded: Some(false),
          last_played_at: Some(1730000100),
        },
      ],
    ).unwrap();

    // 模拟一段游玩会话
    let overview_src = repo_src.get_overview("user:uid_test").unwrap();
    assert_eq!(overview_src.entries.len(), 2);
    let wukong_entry = overview_src.entries.iter().find(|e| e.external_game_id == "2358720").unwrap();

    let conn_src = repo_src.open_connection().unwrap();
    conn_src.execute(
      "INSERT INTO play_sessions (entry_id, source, source_session_id, started_at, ended_at, duration_seconds, precision)
       VALUES (?1, 'process_tracker', 'sess-001', 1730000000, 1730001800, 1800, 'process_runtime')",
      params![&wukong_entry.id],
    ).unwrap();
    drop(conn_src);

    // 2. 导出 Cloud Bundle
    let bundle = repo_src.export_cloud_bundle("user:uid_test", "uid_test").unwrap();
    assert_eq!(bundle.entries.len(), 2);
    assert_eq!(bundle.sessions.len(), 1);
    // 安全验证：bundle 中绝不含任何密钥字段
    assert!(bundle.accounts.iter().all(|a| !a.external_id.contains("api_key") && !a.external_id.contains("token")));

    let wukong_cloud = bundle.entries.iter().find(|e| e.external_game_id == "2358720").unwrap();
    assert_eq!(wukong_cloud.lifetime_seconds, 7200);
    assert_eq!(wukong_cloud.game_title, "Black Myth: Wukong");

    // 3. 在全新的目标空白数据库上还原
    let overview_dest_empty = repo_dest.get_overview("user:uid_test").unwrap();
    assert_eq!(overview_dest_empty.entries.len(), 0, "全新设备初始化条目数必须为 0");

    let restore_result = repo_dest.restore_cloud_bundle("user:uid_test", bundle.clone()).unwrap();
    assert_eq!(restore_result.restored_entries, 2, "全新设备必须完整恢复 2 条游戏记录");
    assert_eq!(restore_result.restored_sessions, 1, "全新设备必须完整恢复 1 条会话记录");

    let overview_dest_restored = repo_dest.get_overview("user:uid_test").unwrap();
    assert_eq!(overview_dest_restored.entries.len(), 2, "恢复后条目数必须精准为 2");
    assert_eq!(overview_dest_restored.snapshots.len(), 2, "恢复后时长快照数必须精准为 2");
    assert_eq!(overview_dest_restored.sessions.len(), 1, "恢复后会话数必须精准为 1");

    let restored_wukong = overview_dest_restored.entries.iter().find(|e| e.external_game_id == "2358720").unwrap();
    assert_eq!(restored_wukong.title, "Black Myth: Wukong");
    assert_eq!(restored_wukong.ownership_status, "owned");
    let restored_snapshot = overview_dest_restored.snapshots.iter().find(|s| s.entry_id == restored_wukong.id).unwrap();
    assert_eq!(restored_snapshot.lifetime_seconds, 7200, "恢复后累计时长必须精准为 7200 秒");

    // 4. 重复同步防重与幂等测试 (Idempotence)
    let second_restore = repo_dest.restore_cloud_bundle("user:uid_test", bundle).unwrap();
    assert_eq!(second_restore.restored_entries, 0, "再次重复恢复不得新增条目");
    assert_eq!(second_restore.updated_entries, 2, "再次重复恢复应作为幂等更新处理");

    let overview_after_repeat = repo_dest.get_overview("user:uid_test").unwrap();
    assert_eq!(overview_after_repeat.entries.len(), 2, "重复恢复后条目数严禁增加");
    assert_eq!(overview_after_repeat.sessions.len(), 1, "重复恢复后会话数严禁增加");

    let wukong_after_repeat = overview_after_repeat.entries.iter().find(|e| e.external_game_id == "2358720").unwrap();
    let snapshot_after_repeat = overview_after_repeat.snapshots.iter().find(|s| s.entry_id == wukong_after_repeat.id).unwrap();
    assert_eq!(snapshot_after_repeat.lifetime_seconds, 7200, "重复恢复后累计时长绝不得累加或翻倍");

    drop(repo_src);
    drop(repo_dest);
    cleanup_db(&path_src);
    cleanup_db(&path_dest);
  }
}
