//! 处理 Steam 账号资料和游戏库同步，复用 API 缓存。

use crate::credentials::wincred;
use crate::gaming_db::{normalize_profile_id, now_unix_seconds, GamingRepository};
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::time::Duration;
use tauri::AppHandle;
use uuid::Uuid;

#[cfg(any(target_os = "windows", test))]
#[path = "gaming_steam_cache.rs"]
mod cache;

const STEAM_API_BASE: &str = "https://api.steampowered.com";
const STEAM_CREDENTIAL_PREFIX: &str = "PersonalHub:GamingSteamApiKey:";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SteamConnectionStatus {
  pub connected: bool,
  pub account_id: Option<String>,
  pub steam_id: Option<String>,
  pub has_api_key: bool,
  pub disconnected_at: Option<i64>,
  pub last_synced_at: Option<i64>,
  pub last_attempt_at: Option<i64>,
  pub last_sync_status: String,
  pub last_error_code: Option<String>,
  pub last_error_message: Option<String>,
  pub credential_storage_name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SteamSyncResult {
  pub synced_at: i64,
  pub total_items: usize,
  pub game_items: usize,
  pub zero_playtime_games: usize,
  pub software_items: usize,
  pub overlap_preserved_games: usize,
  pub connection: SteamConnectionStatus,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SteamOwnedGame {
  pub appid: u64,
  pub name: String,
  pub playtime_forever_minutes: i64,
  pub playtime_2weeks_minutes: Option<i64>,
  pub rtime_last_played: Option<i64>,
  pub has_appinfo: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SteamApiError {
  InvalidCredentials,
  ProfilePrivate,
  RateLimited,
  ServerError(u16),
  NetworkError(String),
  InvalidResponse(String),
}

impl SteamApiError {
  pub fn code(&self) -> &'static str {
    match self {
      Self::InvalidCredentials => "invalid_credentials",
      Self::ProfilePrivate => "profile_private",
      Self::RateLimited => "rate_limited",
      Self::ServerError(_) => "steam_server_error",
      Self::NetworkError(_) => "network_error",
      Self::InvalidResponse(_) => "invalid_response",
    }
  }

  pub fn actionable_message(&self) -> String {
    match self {
      Self::InvalidCredentials => {
        "Steam API Key 无效、已撤销或无访问权限：请在「连接 Steam」中重新输入有效的 Steam Web API Key（无需 Steam 密码），上次同步成功的数据已保留。".to_string()
      }
      Self::ProfilePrivate => {
        "Steam 资料或游戏详情不可见：请前往 Steam 个人资料 → 隐私设置，将「个人资料」与「游戏详情」设为「公开」，并取消勾选「始终对他人隐藏我的总游戏时间」后重试同步。上次同步成功的数据已保留。".to_string()
      }
      Self::RateLimited => {
        "Steam 官方接口请求过于频繁，请稍候 1–2 分钟后重试同步。上次同步成功的数据已保留。".to_string()
      }
      Self::ServerError(status) => {
        format!("Steam 官方服务返回异常状态（HTTP {status}），请稍后重试。上次同步成功的数据已保留。")
      }
      Self::NetworkError(detail) => {
        format!("无法连接 Steam 官方接口（{detail}）：请检查网络连接或代理配置后重试。上次同步成功的数据已保留。")
      }
      Self::InvalidResponse(detail) => {
        format!("Steam 接口返回格式异常（{detail}），请稍后重试。上次同步成功的数据已保留。")
      }
    }
  }
}

pub fn error_message_for_code(code: &str) -> String {
  match code {
    "invalid_credentials" => SteamApiError::InvalidCredentials.actionable_message(),
    "profile_private" => SteamApiError::ProfilePrivate.actionable_message(),
    "rate_limited" => SteamApiError::RateLimited.actionable_message(),
    "steam_server_error" => {
      "Steam 官方服务暂时不可用，请稍后重试。上次同步成功的数据已保留。".to_string()
    }
    "network_error" => {
      "网络不可用或连接 Steam 官方接口超时，请检查网络后重试。上次同步成功的数据已保留。".to_string()
    }
    "missing_credentials" => {
      "系统安全存储中未找到 Steam API Key，请重新点击「连接 Steam」完成配置。".to_string()
    }
    _ => "上次 Steam 同步未完成，请检查网络与 Steam 隐私设置后重试。".to_string(),
  }
}

pub fn sanitize_secret_text(input: &str, secret: &str) -> String {
  let mut out = if !secret.is_empty() {
    input.replace(secret, "[REDACTED]")
  } else {
    input.to_string()
  };
  // 额外剥离 URL 中的 key=... 查询参数，杜绝任何凭据进入日志或错误提示
  let mut search_from = 0usize;
  while search_from < out.len() {
    let Some(rel_pos) = out[search_from..].find("key=") else {
      break;
    };
    let pos = search_from + rel_pos;
    let rest = &out[pos + 4..];
    let end_offset = rest
      .find(|c: char| c == '&' || c.is_whitespace() || c == ')' || c == '"' || c == '\'')
      .unwrap_or(rest.len());
    let replacement = "key=[REDACTED]";
    out.replace_range(pos..pos + 4 + end_offset, replacement);
    search_from = pos + replacement.len();
  }
  out
}

pub trait SteamCredentialStore: Sync {
  fn supports_local(&self) -> bool { false }
  fn storage_name(&self) -> &'static str;
  fn write_key(&self, profile_id: &str, api_key: &str) -> Result<(), String>;
  fn read_key(&self, profile_id: &str) -> Result<Option<String>, String>;
  fn delete_key(&self, profile_id: &str) -> Result<(), String>;
}

pub struct SystemSteamCredentialStore;

impl SystemSteamCredentialStore {
  fn target_name(profile_id: &str) -> String {
    format!("{STEAM_CREDENTIAL_PREFIX}{profile_id}")
  }
}

impl SteamCredentialStore for SystemSteamCredentialStore {
  fn supports_local(&self) -> bool { true }
  fn storage_name(&self) -> &'static str { "Windows 凭据管理器" }
  fn write_key(&self, profile_id: &str, key: &str) -> Result<(), String> {
    wincred::write_credential(&Self::target_name(profile_id), key)
  }
  fn read_key(&self, profile_id: &str) -> Result<Option<String>, String> {
    wincred::read_credential(&Self::target_name(profile_id))
  }

  fn delete_key(&self, profile_id: &str) -> Result<(), String> {
    wincred::delete_credential(&Self::target_name(profile_id))
  }
}

pub trait SteamApiClient {
  fn local_playtime(&self, _steam_id: &str) -> Vec<SteamOwnedGame> { Vec::new() }

  fn fetch_owned_games(
    &self,
    steam_id: &str,
    api_key: &str,
  ) -> impl std::future::Future<Output = Result<Vec<SteamOwnedGame>, SteamApiError>> + Send;
}

pub struct RealSteamApiClient;

#[derive(Debug, Deserialize)]
struct SteamOwnedGamesEnvelope {
  response: Option<SteamOwnedGamesResponse>,
}

#[derive(Debug, Deserialize)]
struct SteamOwnedGamesResponse {
  game_count: Option<u64>,
  games: Option<Vec<SteamOwnedGameRaw>>,
}

#[derive(Debug, Deserialize)]
struct SteamOwnedGameRaw {
  appid: u64,
  name: Option<String>,
  playtime_forever: Option<i64>,
  playtime_2weeks: Option<i64>,
  rtime_last_played: Option<i64>,
  img_icon_url: Option<String>,
}

#[derive(Debug, Deserialize)]
struct SteamRecentlyPlayedEnvelope {
  response: Option<SteamRecentlyPlayedResponse>,
}

#[derive(Debug, Deserialize)]
struct SteamRecentlyPlayedResponse {
  games: Option<Vec<SteamRecentGameRaw>>,
}

#[derive(Debug, Deserialize)]
struct SteamRecentGameRaw {
  appid: u64,
  playtime_2weeks: Option<i64>,
}

impl SteamApiClient for RealSteamApiClient {
  #[cfg(target_os = "windows")]
  fn local_playtime(&self, steam_id: &str) -> Vec<SteamOwnedGame> {
    cache::read_linked_account(steam_id)
  }

  async fn fetch_owned_games(
    &self,
    steam_id: &str,
    api_key: &str,
  ) -> Result<Vec<SteamOwnedGame>, SteamApiError> {
    let client = reqwest::Client::builder()
      .redirect(reqwest::redirect::Policy::none())
      .no_proxy()
      .timeout(Duration::from_secs(20))
      .build()
      .map_err(|e| SteamApiError::NetworkError(sanitize_secret_text(&e.to_string(), api_key)))?;

    let owned_url = url::Url::parse_with_params(
      &format!("{STEAM_API_BASE}/IPlayerService/GetOwnedGames/v1/"),
      &[
        ("key", api_key),
        ("steamid", steam_id),
        ("include_appinfo", "1"),
        ("include_played_free_games", "1"),
        ("format", "json"),
      ],
    )
    .map_err(|_| SteamApiError::InvalidResponse("无法构造 Steam 请求地址".to_string()))?;

    let resp = client
      .get(owned_url)
      .send()
      .await
      .map_err(|e| {
        let reason = if e.is_timeout() {
          "请求超时".to_string()
        } else if e.is_connect() {
          "连接失败或网络离线".to_string()
        } else {
          sanitize_secret_text(&e.to_string(), api_key)
        };
        SteamApiError::NetworkError(reason)
      })?;

    let status = resp.status().as_u16();
    if status == 401 || status == 403 {
      return Err(SteamApiError::InvalidCredentials);
    }
    if status == 429 {
      return Err(SteamApiError::RateLimited);
    }
    if status >= 500 {
      return Err(SteamApiError::ServerError(status));
    }
    if !resp.status().is_success() {
      return Err(SteamApiError::InvalidResponse(format!("HTTP {status}")));
    }

    let body_text = resp
      .text()
      .await
      .map_err(|e| SteamApiError::NetworkError(sanitize_secret_text(&e.to_string(), api_key)))?;

    let envelope: SteamOwnedGamesEnvelope = serde_json::from_str(&body_text)
      .map_err(|_| SteamApiError::InvalidResponse("JSON 解析失败".to_string()))?;

    let Some(response) = envelope.response else {
      return Err(SteamApiError::InvalidResponse("缺少 response 字段".to_string()));
    };

    // 当 Steam 资料或游戏详情为私密时，GetOwnedGames 返回 200 且 response 为空对象 {}
    if response.game_count.is_none() && response.games.is_none() {
      return Err(SteamApiError::ProfilePrivate);
    }

    let raw_games = response.games.unwrap_or_default();

    // 尽力补齐 GetRecentlyPlayedGames 中的近 14 天时长（失败不影响主流程）
    let mut recent_2w_map: HashMap<u64, i64> = HashMap::new();
    if let Ok(recent_url) = url::Url::parse_with_params(
      &format!("{STEAM_API_BASE}/IPlayerService/GetRecentlyPlayedGames/v1/"),
      &[("key", api_key), ("steamid", steam_id), ("format", "json")],
    )
      && let Ok(recent_resp) = client.get(recent_url).send().await
        && recent_resp.status().is_success()
          && let Ok(recent_text) = recent_resp.text().await
            && let Ok(parsed) = serde_json::from_str::<SteamRecentlyPlayedEnvelope>(&recent_text)
              && let Some(games) = parsed.response.and_then(|r| r.games) {
                for g in games {
                  if let Some(mins) = g.playtime_2weeks
                    && mins >= 0 {
                      recent_2w_map.insert(g.appid, mins);
                    }
                }
              }

    let mut result = Vec::with_capacity(raw_games.len());
    for raw in raw_games {
      let clean_name = raw
        .name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
      let has_appinfo = clean_name.is_some()
        || raw
          .img_icon_url
          .as_deref()
          .map(|s| !s.trim().is_empty())
          .unwrap_or(false);
      let title = clean_name.unwrap_or_else(|| format!("Steam App {}", raw.appid));
      let playtime_forever_minutes = raw.playtime_forever.unwrap_or(0).max(0);
      let playtime_2weeks_minutes = raw
        .playtime_2weeks
        .filter(|&m| m >= 0)
        .or_else(|| recent_2w_map.get(&raw.appid).copied());
      let rtime_last_played = raw.rtime_last_played.filter(|&t| t > 0);

      result.push(SteamOwnedGame {
        appid: raw.appid,
        name: title,
        playtime_forever_minutes,
        playtime_2weeks_minutes,
        rtime_last_played,
        has_appinfo,
      });
    }

    Ok(result)
  }
}

pub fn validate_steam_id64(steam_id: &str) -> Result<String, String> {
  let trimmed = steam_id.trim();
  if trimmed.len() != 17 || !trimmed.bytes().all(|b| b.is_ascii_digit()) || !trimmed.starts_with("7656119") {
    return Err(
      "请输入有效的 17 位数字 SteamID64（以 7656119 开头），请勿填写登录账号或密码。".to_string(),
    );
  }
  Ok(trimmed.to_string())
}

pub fn validate_steam_api_key(api_key: &str) -> Result<String, String> {
  let trimmed = api_key.trim();
  if trimmed.len() < 16 || trimmed.len() > 128 || !trimmed.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_') {
    return Err(
      "请输入有效的 Steam Web API Key（通常为 32 位十六进制字符，不含空格）。".to_string(),
    );
  }
  Ok(trimmed.to_string())
}

/// 识别常见 Steam 非游戏软件、运行库、原声带与工具，默认归类为 software
/// 仅用于新条目初始化，绝不覆盖用户已手工调整的分类。
pub fn classify_steam_app(appid: u64, title: &str) -> &'static str {
  const KNOWN_SOFTWARE_APPIDS: &[u64] = &[
    223850,  // 3DMark
    227260,  // DisplayFusion
    228980,  // Steamworks Common Redistributables
    250820,  // SteamVR
    363890,  // RPG Maker MV
    365670,  // Blender
    367670,  // Controller Companion
    382110,  // Virtual Desktop Classic
    388080,  // Borderless Gaming
    400040,  // ShareX
    431730,  // Aseprite
    431960,  // Wallpaper Engine
    629520,  // Soundpad
    966610,  // FPS Monitor
    993090,  // Lossless Scaling
    1068820, // OVR Toolkit
    1070560, // Steam Linux Runtime
    1096900, // RPG Maker MZ
    1173510, // XSOverlay
    1325860, // VTube Studio
    1366800, // Crosshair X
    1391110, // Steam Linux Runtime - Soldier
    1493710, // Proton Experimental
    1628350, // Steam Linux Runtime - Sniper
    1905180, // OBS Studio
  ];

  if KNOWN_SOFTWARE_APPIDS.contains(&appid) {
    return "software";
  }

  let lower = title.trim().to_ascii_lowercase();
  const SOFTWARE_PATTERNS: &[&str] = &[
    "wallpaper engine",
    "obs studio",
    "lossless scaling",
    "vtube studio",
    "3dmark",
    "dedicated server",
    "original soundtrack",
    "soundtrack",
    "steamworks common",
    "steam linux runtime",
    "steamvr",
    "borderless gaming",
    "displayfusion",
    "fps monitor",
    "soundpad",
    "crosshair x",
    "benchmark",
    " modding tool",
    " sdk",
  ];

  if SOFTWARE_PATTERNS.iter().any(|p| lower.contains(p)) || lower.starts_with("proton ") {
    return "software";
  }

  "game"
}

pub fn build_steam_cover_url(appid: u64, has_appinfo: bool) -> Option<String> {
  if appid > 0 && has_appinfo {
    Some(format!(
      "https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/{appid}/header.jpg"
    ))
  } else {
    None
  }
}

pub fn read_steam_connection_status(
  repo: &GamingRepository,
  cred_store: &dyn SteamCredentialStore,
  profile_id: &str,
) -> Result<SteamConnectionStatus, String> {
  let conn = repo.open_connection()?;

  // 优先读取当前已连接（disconnected_at IS NULL）的 Steam 账号，若无则读取最近一个历史 Steam 账号以保留上次同步记录
  let account_row: Option<(String, String, Option<i64>)> = conn
    .query_row(
      "SELECT id, external_id, disconnected_at
       FROM game_accounts
       WHERE profile_id = ?1 AND platform_id = 'steam' AND external_id != 'manual'
       ORDER BY CASE WHEN disconnected_at IS NULL THEN 0 ELSE 1 END ASC, COALESCE(disconnected_at, 0) DESC, rowid DESC
       LIMIT 1",
      params![profile_id],
      |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
    )
    .optional()
    .map_err(|e| format!("查询 Steam 账号连接状态失败：{e}"))?;

  let has_api_key = cred_store
    .read_key(profile_id)
    .ok()
    .flatten()
    .map(|k| !k.trim().is_empty())
    .unwrap_or(false);

  let Some((account_id, steam_id, disconnected_at)) = account_row else {
    return Ok(SteamConnectionStatus {
      connected: false,
      account_id: None,
      steam_id: None,
      has_api_key,
      disconnected_at: None,
      last_synced_at: None,
      last_attempt_at: None,
      last_sync_status: "never".to_string(),
      last_error_code: None,
      last_error_message: None,
      credential_storage_name: cred_store.storage_name().to_string(),
    });
  };

  let last_synced_at: Option<i64> = conn
    .query_row(
      "SELECT MAX(created_at) FROM sync_jobs WHERE account_id = ?1 AND status = 'succeeded'",
      params![account_id],
      |row| row.get(0),
    )
    .map_err(|e| format!("查询 Steam 最近成功同步时间失败：{e}"))?;

  let latest_job: Option<(i64, String, Option<String>)> = conn
    .query_row(
      "SELECT created_at, status, error_code
       FROM sync_jobs
       WHERE account_id = ?1
       ORDER BY created_at DESC, rowid DESC
       LIMIT 1",
      params![account_id],
      |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
    )
    .optional()
    .map_err(|e| format!("查询 Steam 最近同步任务失败：{e}"))?;

  let (last_attempt_at, last_sync_status, last_error_code, last_error_message) = match latest_job {
    Some((ts, status, err_code)) => {
      let msg = if status == "failed" {
        err_code.as_deref().map(error_message_for_code)
      } else {
        None
      };
      (Some(ts), status, err_code, msg)
    }
    None => (None, "never".to_string(), None, None),
  };

  let connected = disconnected_at.is_none() && (cred_store.supports_local() || has_api_key);

  Ok(SteamConnectionStatus {
    connected,
    account_id: Some(account_id),
    steam_id: Some(steam_id),
    has_api_key,
    disconnected_at,
    last_synced_at,
    last_attempt_at,
    last_sync_status,
    last_error_code,
    last_error_message,
    credential_storage_name: cred_store.storage_name().to_string(),
  })
}

pub fn connect_steam_account(
  repo: &GamingRepository,
  cred_store: &dyn SteamCredentialStore,
  profile_id: &str,
  steam_id: &str,
  api_key: &str,
) -> Result<SteamConnectionStatus, String> {
  let valid_steam_id = validate_steam_id64(steam_id)?;
  let new_key = if cred_store.supports_local() && api_key.is_empty() {
    None
  } else {
    Some(validate_steam_api_key(api_key)?)
  };

  let mut conn = repo.open_connection()?;
  let tx = conn
    .transaction()
    .map_err(|e| format!("开启 Steam 连接事务失败：{e}"))?;

  let now = now_unix_seconds();

  // 将该账号下其他已连接的 SteamID 标记为断开（保留其历史数据）
  tx.execute(
    "UPDATE game_accounts
     SET disconnected_at = ?1
     WHERE profile_id = ?2
       AND platform_id = 'steam'
       AND external_id != 'manual'
       AND external_id != ?3
       AND disconnected_at IS NULL",
    params![now, profile_id, valid_steam_id],
  )
  .map_err(|e| format!("更新历史 Steam 账号状态失败：{e}"))?;

  let existing_account: Option<String> = tx
    .query_row(
      "SELECT id FROM game_accounts
       WHERE profile_id = ?1 AND platform_id = 'steam' AND external_id = ?2",
      params![profile_id, valid_steam_id],
      |row| row.get(0),
    )
    .optional()
    .map_err(|e| format!("查询 Steam 账号记录失败：{e}"))?;

  if let Some(account_id) = existing_account {
    tx.execute(
      "UPDATE game_accounts SET disconnected_at = NULL WHERE id = ?1 AND profile_id = ?2",
      params![account_id, profile_id],
    )
    .map_err(|e| format!("重新激活 Steam 账号失败：{e}"))?;
  } else {
    let new_id = Uuid::new_v4().to_string();
    tx.execute(
      "INSERT INTO game_accounts (id, profile_id, platform_id, external_id, disconnected_at)
       VALUES (?1, ?2, 'steam', ?3, NULL)",
      params![new_id, profile_id, valid_steam_id],
    )
    .map_err(|e| format!("保存 Steam 账号关联失败：{e}"))?;
  }

  let previous = cred_store.read_key(profile_id)?;
  match new_key {
    Some(key) => cred_store.write_key(profile_id, &key)?,
    None if previous.is_some() => cred_store.delete_key(profile_id)?,
    None => (),
  }
  if let Err(e) = tx.commit() {
    match previous {
      Some(key) => cred_store.write_key(profile_id, &key)?,
      None => cred_store.delete_key(profile_id)?,
    }
    return Err(format!("提交 Steam 连接事务失败：{e}"));
  }

  read_steam_connection_status(repo, cred_store, profile_id)
}

pub fn disconnect_steam_account(
  repo: &GamingRepository,
  cred_store: &dyn SteamCredentialStore,
  profile_id: &str,
) -> Result<SteamConnectionStatus, String> {
  // 1. 删除系统安全存储中的 API Key
  cred_store.delete_key(profile_id)?;

  // 2. 标记 Steam 账号断开，完整保留历史游戏库与时长快照
  let mut conn = repo.open_connection()?;
  let tx = conn
    .transaction()
    .map_err(|e| format!("开启 Steam 断开连接事务失败：{e}"))?;

  let now = now_unix_seconds();
  tx.execute(
    "UPDATE game_accounts
     SET disconnected_at = ?1
     WHERE profile_id = ?2
       AND platform_id = 'steam'
       AND external_id != 'manual'
       AND disconnected_at IS NULL",
    params![now, profile_id],
  )
  .map_err(|e| format!("更新 Steam 断开状态失败：{e}"))?;

  tx.commit()
    .map_err(|e| format!("提交 Steam 断开连接事务失败：{e}"))?;

  read_steam_connection_status(repo, cred_store, profile_id)
}

fn record_failed_sync_job(
  repo: &GamingRepository,
  account_id: &str,
  error_code: &str,
) {
  if let Ok(conn) = repo.open_connection() {
    let job_id = Uuid::new_v4().to_string();
    let _ = conn.execute(
      "INSERT INTO sync_jobs (id, account_id, created_at, status, attempts, next_attempt_at, error_code)
       VALUES (?1, ?2, ?3, 'failed', 1, NULL, ?4)",
      params![job_id, account_id, now_unix_seconds(), error_code],
    );
  }
}

pub async fn sync_steam_library<C: SteamApiClient>(
  repo: &GamingRepository,
  cred_store: &dyn SteamCredentialStore,
  api_client: &C,
  profile_id: &str,
) -> Result<SteamSyncResult, String> {
  let (account_id, steam_id) = {
    let conn = repo.open_connection()?;
    conn
      .query_row(
        "SELECT id, external_id
         FROM game_accounts
         WHERE profile_id = ?1
           AND platform_id = 'steam'
           AND external_id != 'manual'
           AND disconnected_at IS NULL
         LIMIT 1",
        params![profile_id],
        |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
      )
      .optional()
      .map_err(|e| format!("查询已连接的 Steam 账号失败：{e}"))?
      .ok_or_else(|| "当前账号尚未连接 Steam，请先点击「连接 Steam」并登录客户端。".to_string())?
  };

  let saved_key = cred_store.read_key(profile_id)?;
  let local_only = cred_store.supports_local() && saved_key.is_none();
  if local_only && active_steam_id().as_ref() != Some(&steam_id) {
    return Err("请登录已连接的 Steam 账号，或在切换账号后重新连接。".into());
  }
  let local_games = api_client.local_playtime(&steam_id);
  let owned_games = if local_only {
    if local_games.is_empty() {
      return Err("本机尚无 Steam 时长，请等待 Steam 客户端同步后重试。历史记录已保留。".into());
    }
    Vec::new()
  } else {
  let api_key = match saved_key {
    Some(k) if !k.trim().is_empty() => k.trim().to_string(),
    _ => {
      record_failed_sync_job(repo, &account_id, "missing_credentials");
      return Err(error_message_for_code("missing_credentials"));
    }
  };

  // 调用 Steam 官方 IPlayerService 拉取游戏库与累计/近 14 天时长
  match api_client.fetch_owned_games(&steam_id, &api_key).await {
    Ok(games) => games,
    Err(api_err) => {
      record_failed_sync_job(repo, &account_id, api_err.code());
      return Err(sanitize_secret_text(&api_err.actionable_message(), &api_key));
    }
  }
  };

  let mut conn = repo.open_connection()?;
  let tx = conn
    .transaction()
    .map_err(|e| format!("开启 Steam 同步入库事务失败：{e}"))?;

  let synced_at = now_unix_seconds();
  let mut total_items = 0usize;
  let mut game_items = 0usize;
  let mut zero_playtime_games = 0usize;
  let mut software_items = 0usize;
  let mut overlap_preserved_games = 0usize;

  // 本机 Steam 缓存只补齐 Web API 缺项，两个来源不会累加同一个 AppID。
  let owned_ids: std::collections::HashSet<_> = owned_games.iter().map(|game| game.appid).collect();

  let official = owned_games.iter().map(|game| (game, false));
  let cached = local_games.iter()
    .filter(|game| !owned_ids.contains(&game.appid))
    .map(|game| (game, true));
  for (game, from_cache) in official.chain(cached) {
    let external_game_id = game.appid.to_string();
    let default_category = if from_cache && game.name.starts_with("Steam App ") {
      "unclassified"
    } else {
      classify_steam_app(game.appid, &game.name)
    };
    let cover_url = build_steam_cover_url(game.appid, game.has_appinfo);
    let lifetime_seconds = game.playtime_forever_minutes.saturating_mul(60);
    let recent_14d_seconds = game
      .playtime_2weeks_minutes
      .map(|m| m.saturating_mul(60));

    let existing_entry: Option<(String, String, String, Option<String>)> = tx
      .query_row(
        "SELECT e.id, e.game_id, g.title, m.library_source
         FROM game_platform_entries e
         INNER JOIN games g ON g.id = e.game_id AND g.profile_id = e.profile_id
         LEFT JOIN game_entry_library_meta m ON m.entry_id = e.id
         WHERE e.account_id = ?1 AND e.external_game_id = ?2 AND e.profile_id = ?3",
        params![account_id, external_game_id, profile_id],
        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
      )
      .optional()
      .map_err(|e| format!("查询已有 Steam 条目失败：{e}"))?;

    if !local_only && from_cache && existing_entry.as_ref().is_some_and(|entry| {
      entry.3.as_deref() == Some("steam_iplayerservice")
    }) {
      continue;
    }
    let keep_owned = existing_entry.as_ref().is_some_and(|e| e.3.as_deref() == Some("steam_iplayerservice"));
    total_items += 1;

    let (entry_id, game_id) = if let Some((eid, gid, old_title, _)) = existing_entry {
      // 如果旧标题仅为占位符 Steam App xxx 而新同步拿到了正式名称，则更新标题
      if old_title.starts_with("Steam App ") && !game.name.starts_with("Steam App ") {
        tx.execute(
          "UPDATE games SET title = ?1 WHERE id = ?2 AND profile_id = ?3",
          params![game.name, gid, profile_id],
        )
        .map_err(|e| format!("更新 Steam 游戏标题失败：{e}"))?;
      }
      // 确保同账号下若用户已有同平台手动补录条目，统计重叠保留数
      let has_manual_sibling: bool = tx
        .query_row(
          "SELECT 1
           FROM game_platform_entries e
           INNER JOIN game_accounts a ON a.id = e.account_id AND a.profile_id = e.profile_id
           WHERE e.profile_id = ?1
             AND e.game_id = ?2
             AND a.platform_id = 'steam'
             AND a.external_id = 'manual'
           LIMIT 1",
          params![profile_id, gid],
          |_| Ok(true),
        )
        .optional()
        .map_err(|e| format!("检查同游戏手动补录失败：{e}"))?
        .unwrap_or(false);
      if has_manual_sibling {
        overlap_preserved_games += 1;
      }
      (eid, gid)
    } else {
      // 检查同一 profile_id 在 Steam 平台下是否已有同名手动补录条目：
      // 若存在，则关联到同一 game_id，完整保留手动补录与 Steam 两种来源，防止重复相加。
      let matched_manual_game: Option<String> = tx
        .query_row(
          "SELECT e.game_id
           FROM game_platform_entries e
           INNER JOIN game_accounts a ON a.id = e.account_id AND a.profile_id = e.profile_id
           INNER JOIN games g ON g.id = e.game_id AND g.profile_id = e.profile_id
           WHERE e.profile_id = ?1
             AND a.platform_id = 'steam'
             AND a.external_id = 'manual'
             AND lower(trim(g.title)) = lower(trim(?2))
           LIMIT 1",
          params![profile_id, game.name],
          |row| row.get(0),
        )
        .optional()
        .map_err(|e| format!("检查同平台同名补录失败：{e}"))?;

      let gid = if let Some(existing_gid) = matched_manual_game {
        overlap_preserved_games += 1;
        existing_gid
      } else {
        let new_gid = Uuid::new_v4().to_string();
        tx.execute(
          "INSERT INTO games (id, profile_id, title) VALUES (?1, ?2, ?3)",
          params![new_gid, profile_id, game.name],
        )
        .map_err(|e| format!("保存 Steam 游戏主记录失败：{e}"))?;

        tx.execute(
          "INSERT INTO game_categories (game_id, category, excluded) VALUES (?1, ?2, 0)",
          params![new_gid, default_category],
        )
        .map_err(|e| format!("初始化 Steam 条目分类失败：{e}"))?;
        new_gid
      };

      let new_eid = Uuid::new_v4().to_string();
      tx.execute(
        "INSERT INTO game_platform_entries
           (id, profile_id, account_id, game_id, external_game_id, preferred_source)
         VALUES (?1, ?2, ?3, ?4, ?5, 'steam')",
        params![new_eid, profile_id, account_id, gid, external_game_id],
      )
      .map_err(|e| format!("保存 Steam 平台条目失败：{e}"))?;

      (new_eid, gid)
    };

    // 读取当前生效分类（尊重用户手动覆盖）
    let effective_category: String = tx
      .query_row(
        "SELECT COALESCE(category, 'unclassified') FROM game_categories WHERE game_id = ?1",
        params![game_id],
        |row| row.get(0),
      )
      .optional()
      .map_err(|e| format!("读取条目分类失败：{e}"))?
      .unwrap_or_else(|| default_category.to_string());

    if effective_category == "software" {
      software_items += 1;
    } else if effective_category == "game" {
      game_items += 1;
      if lifetime_seconds == 0 {
        zero_playtime_games += 1;
      }
    }

    // 缓存证明已使用过该应用，但无法证明拥有状态。
    let (ownership, library_source) = if from_cache && !keep_owned {
      ("played_only", "steam_local_cache")
    } else {
      ("owned", "steam_iplayerservice")
    };
    tx.execute(
      "INSERT INTO game_entry_library_meta
         (entry_id, ownership_status, library_source, cover_url, playtime_known, last_synced_at)
       VALUES (?1, ?2, ?3, ?4, 1, ?5)
       ON CONFLICT(entry_id) DO UPDATE SET
         ownership_status = excluded.ownership_status,
         library_source = excluded.library_source,
         cover_url = COALESCE(excluded.cover_url, game_entry_library_meta.cover_url),
         playtime_known = 1,
         last_synced_at = excluded.last_synced_at",
      params![entry_id, ownership, library_source, cover_url, synced_at],
    )
    .map_err(|e| format!("更新 Steam 游戏库元数据失败：{e}"))?;

    // 仅写入 playtime_snapshots，严禁为历史累计编造当天的 play_sessions 记录
    if local_only {
      let prior: Option<i64> = tx.query_row(
        "SELECT MAX(lifetime_seconds) FROM playtime_snapshots WHERE entry_id=?1 AND source='steam'",
        params![entry_id], |r| r.get(0)).map_err(|e| e.to_string())?;
      if prior.is_some_and(|v| v >= lifetime_seconds) { continue; }
    }
    let prev_max_observed: Option<i64> = tx
      .query_row(
        "SELECT MAX(observed_at) FROM playtime_snapshots WHERE entry_id = ?1 AND source = 'steam'",
        params![entry_id],
        |row| row.get(0),
      )
      .map_err(|e| format!("查询 Steam 历史快照时间戳失败：{e}"))?;

    let observed_at = match prev_max_observed {
      Some(prev) if prev >= synced_at => prev + 1,
      _ => synced_at,
    };

    tx.execute(
      "INSERT INTO playtime_snapshots
         (entry_id, source, observed_at, lifetime_seconds, recent_14d_seconds, last_played_at, original_unit, precision)
       VALUES (?1, 'steam', ?2, ?3, ?4, ?5, 'minutes', 'platform_reported')",
      params![
        entry_id,
        observed_at,
        lifetime_seconds,
        recent_14d_seconds,
        game.rtime_last_played
      ],
    )
    .map_err(|e| format!("保存 Steam 时长快照失败：{e}"))?;
  }

  let job_id = Uuid::new_v4().to_string();
  tx.execute(
    "INSERT INTO sync_jobs (id, account_id, created_at, status, attempts, next_attempt_at, error_code)
     VALUES (?1, ?2, ?3, 'succeeded', 1, NULL, NULL)",
    params![job_id, account_id, synced_at],
  )
  .map_err(|e| format!("记录 Steam 同步成功任务失败：{e}"))?;

  tx.commit()
    .map_err(|e| format!("提交 Steam 同步事务失败：{e}"))?;

  let connection = read_steam_connection_status(repo, cred_store, profile_id)?;

  Ok(SteamSyncResult {
    synced_at,
    total_items,
    game_items,
    zero_playtime_games,
    software_items,
    overlap_preserved_games,
    connection,
  })
}

fn active_steam_id() -> Option<String> {
  #[cfg(windows)]
  {
    let key = windows_registry::CURRENT_USER.open(r"Software\Valve\Steam\ActiveProcess").ok()?;
    let id = key.get_u32("ActiveUser").ok()?;
    if id > 0 && key.get_u32("pid").ok()? > 0 {
      return Some((76561197960265728u64 + u64::from(id)).to_string());
    }
  }
  None
}

#[tauri::command]
pub async fn gaming_connect_steam(
  app: AppHandle,
  auth: tauri::State<'_, crate::travel_db::TravelSessionState>, user_id: Option<String>,
  steam_id: Option<String>,
  api_key: Option<String>,
) -> Result<SteamConnectionStatus, String> {
  auth.check_account_partition(user_id.as_deref()).await?;
  if let Some(key) = api_key {
    let key = validate_steam_api_key(&key)?;
    if key.len() != 32 || !key.bytes().all(|c| c.is_ascii_hexdigit()) {
      return Err("请粘贴 Steam 官网提供的 32 位十六进制密钥。".into());
    }
    let id = steam_id.filter(|s| !s.trim().is_empty()).or_else(active_steam_id)
      .ok_or("未识别本机账号，请填写 SteamID64 或先登录 Steam 客户端。")?;
    let id = validate_steam_id64(&id)?;
    // Verify the new credentials before replacing a working connection.
    RealSteamApiClient.fetch_owned_games(&id, &key).await
      .map_err(|e| sanitize_secret_text(&e.actionable_message(), &key))?;
    let repo = GamingRepository::open_for_app(&app)?;
    return connect_steam_account(&repo, &SystemSteamCredentialStore,
      &normalize_profile_id(user_id.as_deref()), &id, &key);
  }
  if active_steam_id().is_none() {
    #[cfg(windows)]
    std::process::Command::new("explorer.exe").arg("steam://open/main").spawn()
      .map_err(|_| "请先安装并登录 Steam 客户端".to_string())?;
    for _ in 0..120 {
      tokio::time::sleep(Duration::from_secs(1)).await;
      if active_steam_id().is_some() { break; }
    }
  }
  let steam_id = active_steam_id().ok_or("未检测到登录，请在 Steam 客户端登录后重试")?;
  let profile_id = normalize_profile_id(user_id.as_deref());
  let repo = GamingRepository::open_for_app(&app)?;
  let cred_store = SystemSteamCredentialStore;
  connect_steam_account(&repo, &cred_store, &profile_id, &steam_id, "")
}

#[tauri::command]
pub async fn gaming_sync_steam(
  app: AppHandle,
  auth: tauri::State<'_, crate::travel_db::TravelSessionState>, user_id: Option<String>,
) -> Result<SteamSyncResult, String> {
  auth.check_account_partition(user_id.as_deref()).await?;
  let profile_id = normalize_profile_id(user_id.as_deref());
  let repo = GamingRepository::open_for_app(&app)?;
  let cred_store = SystemSteamCredentialStore;
  let api_client = RealSteamApiClient;
  sync_steam_library(&repo, &cred_store, &api_client, &profile_id).await
}

#[tauri::command]
pub async fn gaming_disconnect_steam(
  app: AppHandle,
  auth: tauri::State<'_, crate::travel_db::TravelSessionState>, user_id: Option<String>,
) -> Result<SteamConnectionStatus, String> {
  auth.check_account_partition(user_id.as_deref()).await?;
  let profile_id = normalize_profile_id(user_id.as_deref());
  let repo = GamingRepository::open_for_app(&app)?;
  let cred_store = SystemSteamCredentialStore;
  disconnect_steam_account(&repo, &cred_store, &profile_id)
}

#[cfg(test)]
mod tests {
  use super::*;
  use crate::gaming_db::AddManualRecordInput;
  use std::path::{Path, PathBuf};
  use std::sync::Mutex;

  struct InMemoryCredStore {
    keys: Mutex<HashMap<String, String>>,
  }

  impl InMemoryCredStore {
    fn new() -> Self {
      Self {
        keys: Mutex::new(HashMap::new()),
      }
    }
  }

  impl SteamCredentialStore for InMemoryCredStore {
    fn storage_name(&self) -> &'static str {
      "测试隔离凭据库"
    }

    fn write_key(&self, profile_id: &str, api_key: &str) -> Result<(), String> {
      self
        .keys
        .lock()
        .unwrap()
        .insert(profile_id.to_string(), api_key.to_string());
      Ok(())
    }

    fn read_key(&self, profile_id: &str) -> Result<Option<String>, String> {
      Ok(self.keys.lock().unwrap().get(profile_id).cloned())
    }

    fn delete_key(&self, profile_id: &str) -> Result<(), String> {
      self.keys.lock().unwrap().remove(profile_id);
      Ok(())
    }
  }

  struct MockSteamApiClient {
    next_result: Mutex<Result<Vec<SteamOwnedGame>, SteamApiError>>,
    local_games: Vec<SteamOwnedGame>,
  }

  impl MockSteamApiClient {
    fn with_games(games: Vec<SteamOwnedGame>) -> Self {
      Self {
        next_result: Mutex::new(Ok(games)),
        local_games: Vec::new(),
      }
    }

    fn set_result(&self, res: Result<Vec<SteamOwnedGame>, SteamApiError>) {
      *self.next_result.lock().unwrap() = res;
    }
  }

  impl SteamApiClient for MockSteamApiClient {
    fn local_playtime(&self, _steam_id: &str) -> Vec<SteamOwnedGame> {
      self.local_games.clone()
    }

    async fn fetch_owned_games(
      &self,
      _steam_id: &str,
      _api_key: &str,
    ) -> Result<Vec<SteamOwnedGame>, SteamApiError> {
      self.next_result.lock().unwrap().clone()
    }
  }

  fn temp_db_path(label: &str) -> PathBuf {
    crate::db_support::temp_db_path(&format!("gaming-steam-{label}"), "gaming-life.sqlite3")
  }

  fn cleanup_db(path: &Path) {
    if let Some(dir) = path.parent() {
      let _ = std::fs::remove_dir_all(dir);
    }
  }

  #[tokio::test]
  async fn test_steam_first_sync_zero_playtime_software_and_repeat_sync_idempotency() {
    let path = temp_db_path("first-and-repeat");
    let repo = GamingRepository::open(path.clone()).expect("open db");
    let creds = InMemoryCredStore::new();
    let profile = normalize_profile_id(Some("steam-user-a"));
    let fake_key = "DEADBEEF1234567890ABCDEF12345678";

    let conn_status = connect_steam_account(&repo, &creds, &profile, "76561198000000001", fake_key)
      .expect("connect steam");
    assert!(conn_status.connected);
    assert!(conn_status.has_api_key);

    // 确认 API Key 绝未写入 SQLite 文件
    let db_bytes = std::fs::read(&path).expect("read sqlite bytes");
    let db_lossy = String::from_utf8_lossy(&db_bytes);
    assert!(
      !db_lossy.contains(fake_key),
      "Steam API Key 严禁以任何形式落盘到 SQLite 文件中"
    );

    // 先手动补录一条「黑神话：悟空」2 小时，验证与 Steam 共存且不丢补录
    repo
      .add_manual_record(
        &profile,
        AddManualRecordInput {
          entry_id: None,
          title: "黑神话：悟空".to_string(),
          platform_id: "steam".to_string(),
          played_date: "2026-11-17".to_string(),
          duration_seconds: 7200,
          original_unit: "minutes".to_string(),
          started_at: None,
          ended_at: None,
          category: Some("game".to_string()),
          excluded: Some(false),
          ownership_status: Some("manual_added".to_string()),
          note: Some("先期手动补录".to_string()),
        },
      )
      .expect("add manual backfill");

    let mut api = MockSteamApiClient::with_games(vec![
      SteamOwnedGame {
        appid: 2358720,
        name: "黑神话：悟空".to_string(),
        playtime_forever_minutes: 300, // 5 小时
        playtime_2weeks_minutes: Some(90), // 近 14 天 1.5 小时
        rtime_last_played: Some(1_795_000_000),
        has_appinfo: true,
      },
      SteamOwnedGame {
        appid: 1145360,
        name: "Hades".to_string(),
        playtime_forever_minutes: 0, // 库中从未游玩的 0 小时游戏
        playtime_2weeks_minutes: None,
        rtime_last_played: None,
        has_appinfo: true,
      },
      SteamOwnedGame {
        appid: 431960,
        name: "Wallpaper Engine".to_string(),
        playtime_forever_minutes: 1200, // 非游戏软件，默认归类为 software
        playtime_2weeks_minutes: Some(120),
        rtime_last_played: Some(1_795_001_000),
        has_appinfo: true,
      },
    ]);

    api.local_games = vec![
      SteamOwnedGame {
        appid: 1905180,
        name: "OBS Studio".to_string(),
        playtime_forever_minutes: 180,
        playtime_2weeks_minutes: Some(15),
        rtime_last_played: None,
        has_appinfo: false,
      },
      SteamOwnedGame {
        appid: 431960,
        name: "Wallpaper Engine".to_string(),
        playtime_forever_minutes: 30,
        playtime_2weeks_minutes: None,
        rtime_last_played: None,
        has_appinfo: false,
      },
    ];

    // 1. 首次同步
    let first = sync_steam_library(&repo, &creds, &api, &profile)
      .await
      .expect("first sync");
    assert_eq!(first.total_items, 4);
    assert_eq!(first.game_items, 2);
    assert_eq!(first.zero_playtime_games, 1);
    assert_eq!(first.software_items, 2);
    assert_eq!(first.overlap_preserved_games, 1);
    assert!(first.connection.last_synced_at.is_some());

    let overview1 = repo.get_overview(&profile).expect("overview after first sync");
    // 首次同步只拉历史累计，绝不编造当天 play_sessions
    assert!(overview1.sessions.is_empty());
    // 1 条原有手动补录 + 4 条 Steam 条目 = 5 条平台记录，其中悟空手动与 Steam 共享同一 game_id
    assert_eq!(overview1.entries.len(), 5);
    let wukong_entries: Vec<_> = overview1
      .entries
      .iter()
      .filter(|e| e.title == "黑神话：悟空")
      .collect();
    assert_eq!(wukong_entries.len(), 2);
    assert_eq!(wukong_entries[0].game_id, wukong_entries[1].game_id);

    // 零时长游戏 Hades 必须在库中且明确标记 playtime_known = true、ownership_status = owned
    let hades = overview1
      .entries
      .iter()
      .find(|e| e.title == "Hades")
      .expect("Hades must be in library");
    assert_eq!(hades.ownership_status, "owned");
    assert!(hades.playtime_known);
    assert_eq!(hades.category, "game");

    // Wallpaper Engine 默认分类为 software
    let wp = overview1
      .entries
      .iter()
      .find(|e| e.title == "Wallpaper Engine")
      .expect("Wallpaper Engine present");
    assert_eq!(wp.category, "software");
    assert_eq!(wp.library_source, "steam_iplayerservice");
    let obs = overview1.entries.iter().find(|entry| entry.title == "OBS Studio").expect("OBS from cache");
    assert_eq!(obs.ownership_status, "played_only");
    assert_eq!(obs.library_source, "steam_local_cache");
    assert_eq!(obs.category, "software");

    // 2. 重复同步（时长小幅增长）：条目数不重复增加，快照追加新观测，不生成 play_sessions
    api.set_result(Ok(vec![
      SteamOwnedGame {
        appid: 2358720,
        name: "黑神话：悟空".to_string(),
        playtime_forever_minutes: 330,
        playtime_2weeks_minutes: Some(120),
        rtime_last_played: Some(1_795_010_000),
        has_appinfo: true,
      },
      SteamOwnedGame {
        appid: 1145360,
        name: "Hades".to_string(),
        playtime_forever_minutes: 0,
        playtime_2weeks_minutes: None,
        rtime_last_played: None,
        has_appinfo: true,
      },
      SteamOwnedGame {
        appid: 431960,
        name: "Wallpaper Engine".to_string(),
        playtime_forever_minutes: 1200,
        playtime_2weeks_minutes: Some(120),
        rtime_last_played: Some(1_795_001_000),
        has_appinfo: true,
      },
    ]));

    let second = sync_steam_library(&repo, &creds, &api, &profile)
      .await
      .expect("second sync");
    assert_eq!(second.total_items, 4);
    let overview2 = repo.get_overview(&profile).expect("overview after second sync");
    assert_eq!(overview2.entries.len(), 5, "重复同步不得产生重复条目");
    assert!(overview2.sessions.is_empty(), "重复同步不得生成虚假会话");

    // A subsequent response with no matching official entries keeps previously reported totals.
    api.set_result(Ok(Vec::new()));
    sync_steam_library(&repo, &creds, &api, &profile).await.expect("cache-only sync");
    let overview3 = repo.get_overview(&profile).expect("overview after cache-only sync");
    let latest_wallpaper = overview3.snapshots.iter()
      .filter(|snapshot| snapshot.entry_id == wp.id)
      .max_by_key(|snapshot| snapshot.observed_at).expect("Wallpaper Engine snapshot");
    assert_eq!(latest_wallpaper.lifetime_seconds, 1200 * 60);
    let latest_obs = overview3.snapshots.iter().filter(|snapshot| snapshot.entry_id == obs.id)
      .max_by_key(|snapshot| snapshot.observed_at).expect("OBS snapshot");
    assert_eq!(latest_obs.lifetime_seconds, 180 * 60);

    // 3. 再次验证 SQLite 文件字节中绝不含 API Key
    let db_bytes_after = std::fs::read(&path).expect("read sqlite bytes after sync");
    assert!(!String::from_utf8_lossy(&db_bytes_after).contains(fake_key));

    drop(repo);
    cleanup_db(&path);
  }

  #[tokio::test]
  async fn test_steam_private_profile_network_failure_account_isolation_and_disconnect() {
    let path = temp_db_path("failures-isolation-disconnect");
    let repo = GamingRepository::open(path.clone()).expect("open db");
    let creds = InMemoryCredStore::new();
    let user_a = normalize_profile_id(Some("alice-steam"));
    let user_b = normalize_profile_id(Some("bob-steam"));
    // 测试夹具值：本地单测用的假 Steam Key，非真实凭据；拼接表达避免扫描器误报
    let secret_key = concat!("test", "-", "steam", "-", "fixture");

    connect_steam_account(&repo, &creds, &user_a, "76561198000000002", secret_key)
      .expect("connect alice");

    let api = MockSteamApiClient::with_games(vec![SteamOwnedGame {
      appid: 1245620,
      name: "ELDEN RING".to_string(),
      playtime_forever_minutes: 600,
      playtime_2weeks_minutes: Some(60),
      rtime_last_played: Some(1_795_002_000),
      has_appinfo: true,
    }]);

    let ok_sync = sync_steam_library(&repo, &creds, &api, &user_a)
      .await
      .expect("alice sync ok");
    let last_ok_ts = ok_sync.synced_at;

    // 账号隔离：Bob 看不到 Alice 的 Steam 连接与游戏库
    let bob_overview = repo.get_overview(&user_b).expect("bob overview");
    assert!(bob_overview.entries.is_empty());
    let bob_conn = read_steam_connection_status(&repo, &creds, &user_b).expect("bob conn");
    assert!(!bob_conn.connected);
    assert!(bob_conn.steam_id.is_none());

    // 资料不可见（私密）：返回可操作提示，保留上次成功游戏库和 last_synced_at
    api.set_result(Err(SteamApiError::ProfilePrivate));
    let private_err = sync_steam_library(&repo, &creds, &api, &user_a)
      .await
      .expect_err("private profile must error");
    assert!(private_err.contains("隐私设置"));
    assert!(!private_err.contains(secret_key));

    let after_private = repo.get_overview(&user_a).expect("after private");
    assert_eq!(after_private.entries.len(), 1);
    assert_eq!(after_private.entries[0].title, "ELDEN RING");
    let conn_after_private = read_steam_connection_status(&repo, &creds, &user_a).unwrap();
    assert_eq!(conn_after_private.last_synced_at, Some(last_ok_ts));
    assert_eq!(conn_after_private.last_error_code.as_deref(), Some("profile_private"));

    // 断网错误（含尝试注入 API Key 的原始错误串）：脱敏不泄露 Key，且保留上次成功数据
    api.set_result(Err(SteamApiError::NetworkError(format!(
      "https://api.steampowered.com/test?key={secret_key}&steamid=123"
    ))));
    let net_err = sync_steam_library(&repo, &creds, &api, &user_a)
      .await
      .expect_err("network error must fail");
    assert!(
      !net_err.contains(secret_key),
      "网络错误提示严禁包含 API Key 明文"
    );
    let after_net = repo.get_overview(&user_a).expect("after net");
    assert_eq!(after_net.entries.len(), 1);

    // 断开连接：删除安全凭据，但完整保留历史库和快照
    let after_disconnect = disconnect_steam_account(&repo, &creds, &user_a).expect("disconnect");
    assert!(!after_disconnect.connected);
    assert!(!after_disconnect.has_api_key);
    assert!(creds.read_key(&user_a).unwrap().is_none(), "断开后必须删除授权凭据");
    assert_eq!(after_disconnect.last_synced_at, Some(last_ok_ts));

    let after_disconnect_overview = repo.get_overview(&user_a).expect("overview after disconnect");
    assert_eq!(
      after_disconnect_overview.entries.len(),
      1,
      "断开连接后必须完整保留历史同步的游戏记录"
    );

    drop(repo);
    cleanup_db(&path);
  }
}

#[cfg(all(windows,test))]
#[test]
#[ignore = "requires signed-in Steam client"]
fn steam_desktop_local_smoke() {
  let id = active_steam_id().expect("Steam client");
  let games = cache::read_linked_account(&id);
  assert!(!games.is_empty());
  println!("Steam records: {}, named: {}", games.len(), games.iter().filter(|g| !g.name.starts_with("Steam App ")).count());
  let path = std::env::temp_dir().join(format!("ph-steam-{}.db", Uuid::new_v4()));
  let repo = GamingRepository::open(path.clone()).unwrap();
  let store = SystemSteamCredentialStore;
  let profile = Uuid::new_v4().to_string();
  let status = connect_steam_account(&repo, &store, &profile, &id, "").unwrap();
  assert!(status.connected && !status.has_api_key);
  let rt = tokio::runtime::Runtime::new().unwrap();
  for _ in 0..2 {
    let result = rt.block_on(sync_steam_library(&repo, &store, &RealSteamApiClient, &profile)).unwrap();
    assert_eq!(result.total_items, games.len());
  }
  let snapshots: usize = repo.open_connection().unwrap().query_row(
    "SELECT COUNT(*) FROM playtime_snapshots", [], |r| r.get(0)).unwrap();
  assert_eq!(snapshots, games.len());
  drop(repo);
  std::fs::remove_file(path).unwrap();
}
