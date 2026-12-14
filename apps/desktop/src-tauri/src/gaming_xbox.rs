//! 调用 Xbox 数据接口并转换为游戏生涯的记录格式。

use crate::credentials::wincred;
use crate::gaming_db::{normalize_profile_id, BatchImportLibraryResult, GamingRepository, ImportLibraryItemInput, XboxSyncMetadata};
use reqwest::{header::HeaderValue, redirect::Policy, Client, Method};
use serde_json::Value;
use std::time::Duration;
use tauri::AppHandle;

static XBOX_OPERATIONS: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

#[derive(serde::Deserialize, serde::Serialize)]
struct XboxCredential {
  api_key: String,
  xuid: String,
}

fn target(profile_id: &str) -> String {
  crate::cloud_server::credential(&format!("PersonalHub:GamingOpenXbl:{profile_id}"))
}

#[tauri::command]
pub async fn gaming_preview_xbox_history(api_key: String) -> Result<Value, String> {
  openxbl_get(&api_key, "/v2/player/titleHistory").await
}

async fn openxbl_get(api_key: &str, path: &str) -> Result<Value, String> {
  openxbl_request(api_key, path, None).await
}

async fn openxbl_request(api_key: &str, path: &str, body: Option<Value>) -> Result<Value, String> {
  let key = api_key.trim();
  if key.is_empty() || key.len() > 512 || !key.bytes().all(|b| b.is_ascii_graphic()) {
    return Err("请输入有效的 OpenXBL API Key。".into());
  }
  let mut key = HeaderValue::from_str(key).map_err(|_| "OpenXBL API Key 格式无效。")?;
  key.set_sensitive(true);
  let client = Client::builder()
    .no_proxy()
    .https_only(true)
    .redirect(Policy::none())
    .timeout(Duration::from_secs(20))
    .build()
    .map_err(|_| "无法初始化 OpenXBL 网络请求。")?;
  let method = if body.is_some() { Method::POST } else { Method::GET };
  let request = client
    .request(method, format!("https://api.xbl.io{path}"))
    .header("X-Authorization", key)
    .header("Accept", "application/json");
  let request = if let Some(body) = body { request.json(&body) } else { request };
  let mut response = request
    .send()
    .await
    .map_err(|_| "无法连接 OpenXBL，请检查网络后重试。")?;
  match response.status().as_u16() {
    200 => {}
    401 | 403 => return Err("OpenXBL 拒绝授权，请检查 API Key 和 Xbox 账号绑定。".into()),
    429 => return Err("OpenXBL 请求过于频繁，请稍后重试。".into()),
    _ => return Err("OpenXBL 暂时无法读取游玩记录，请稍后重试。".into()),
  }
  let mut body = Vec::new();
  while let Some(chunk) = response.chunk().await.map_err(|_| "读取 OpenXBL 响应中断。")? {
    if body.len() + chunk.len() > 4 * 1024 * 1024 {
      return Err("OpenXBL 响应超出可导入大小。".into());
    }
    body.extend_from_slice(&chunk);
  }
  serde_json::from_slice(&body).map_err(|_| "OpenXBL 返回了无法识别的数据。".into())
}

fn payload(value: &Value) -> &Value {
  value.get("content").filter(|item| item.is_object()).unwrap_or(value)
}

fn digits(value: &Value, max_len: usize) -> Option<String> {
  let text = value.as_str().map(str::to_owned).or_else(|| value.as_u64().map(|n| n.to_string()))?;
  (!text.is_empty() && text.len() <= max_len && text.bytes().all(|b| b.is_ascii_digit())).then_some(text)
}

async fn xbox_identity(key: &str) -> Result<String, String> {
  let response = openxbl_get(key, "/v2/account").await?;
  let data = payload(&response);
  [&data["xuid"], &data["profileUsers"][0]["id"], &data["people"][0]["xuid"]]
    .into_iter()
    .find_map(|value| digits(value, 20))
    .ok_or_else(|| "OpenXBL 未返回可验证的 Xbox 账号 ID。".into())
}

fn cover_url(item: &Value) -> Option<String> {
  let images = item["images"].as_array().into_iter().flatten();
  std::iter::once(&item["displayImage"])
    .chain(images.map(|image| &image["url"]))
    .filter_map(Value::as_str)
    .find_map(|raw| {
      if raw.len() > 2048 { return None; }
      let normalized = raw.strip_prefix("//").map(|rest| format!("https://{rest}"));
      let mut url = url::Url::parse(normalized.as_deref().unwrap_or(raw)).ok()?;
      if !matches!(url.scheme(), "http" | "https")
        || !url.username().is_empty() || url.password().is_some() || url.port().is_some()
        || !matches!(url.host_str(), Some("store-images.s-microsoft.com" | "images-eds-ssl.xboxlive.com" | "images-eds.xboxlive.com"))
      {
        return None;
      }
      url.set_scheme("https").ok()?;
      Some(url.to_string())
    })
}

fn reported_minutes(value: &Value) -> Option<i64> {
  value.as_i64().or_else(|| value.as_str()?.parse().ok())
    .filter(|n| (0..=20 * 365 * 24 * 60).contains(n))
}

fn playtime_stats(response: &Value, xuid: &str) -> std::collections::HashMap<String, i64> {
  payload(response)["statlistscollection"].as_array().into_iter().flatten()
    .flat_map(|list| list["stats"].as_array().into_iter().flatten())
    .filter_map(|stat| {
      if stat["name"].as_str() != Some("MinutesPlayed")
        || digits(&stat["xuid"], 20).is_some_and(|owner| owner != xuid)
      {
        return None;
      }
      Some((digits(&stat["titleid"], 12)?, reported_minutes(&stat["value"])? * 60))
    }).collect()
}

async fn enrich_playtime(credential: &XboxCredential, games: &mut [ImportLibraryItemInput]) {
  for group in games.chunks_mut(50) {
    let stats: Vec<_> = group.iter().filter_map(|game| {
      let id = game.external_game_id.as_deref()?;
      game.lifetime_seconds.is_none().then(|| serde_json::json!({ "name": "MinutesPlayed", "titleId": id }))
    }).collect();
    if stats.is_empty() { continue; }
    let query = serde_json::json!({ "xuids": [&credential.xuid], "stats": stats });
    let Ok(response) = openxbl_request(&credential.api_key, "/v2/player/stats", Some(query)).await else {
      // Keep the title list and existing snapshots if the optional stats endpoint fails.
      break;
    };
    let seconds = playtime_stats(&response, &credential.xuid);
    for game in group {
      if let Some(value) = game.external_game_id.as_ref().and_then(|id| seconds.get(id))
        && game.lifetime_seconds.is_none() { game.lifetime_seconds = Some(*value); }
    }
  }
}

fn parse_history(response: &Value, metadata: &mut XboxSyncMetadata) -> Result<Vec<ImportLibraryItemInput>, String> {
  let titles = payload(response)["titles"].as_array().ok_or("OpenXBL 未返回可识别的游戏历史。")?;
  Ok(titles.iter().filter_map(|item| {
    if item["type"].as_str().is_some_and(|kind| !kind.eq_ignore_ascii_case("game")) {
      return None;
    }
    let title = item["name"].as_str()?.trim();
    if title.is_empty() || title.chars().count() > 160 { return None; }
    let id = digits(&item["titleId"], 12)?;
    if let Some(cover) = cover_url(item) {
      metadata.covers_by_title_id.insert(id.clone(), cover);
    }
    let history = &item["titleHistory"];
    let minutes = [&item["minutesPlayed"], &history["minutesPlayed"]].into_iter().find_map(reported_minutes);
    let last_played_at = history["lastTimePlayed"].as_str().or_else(|| item["lastTimePlayed"].as_str())
      .and_then(|date| chrono::DateTime::parse_from_rfc3339(date).ok())
      .map(|date| date.timestamp()).filter(|n| (1..=4_102_444_800).contains(n));
    Some(ImportLibraryItemInput {
      title: title.to_owned(),
      platform_id: "xbox".into(),
      ownership_status: "played_only".into(),
      lifetime_seconds: minutes.map(|n| n * 60),
      original_unit: Some("minutes".into()),
      external_game_id: Some(id),
      category: Some("game".into()),
      excluded: None,
      last_played_at,
    })
  }).collect())
}

#[tauri::command]
pub async fn gaming_xbox_connected(auth: tauri::State<'_, crate::travel_db::TravelSessionState>, user_id: Option<String>) -> Result<bool, String> {
  auth.check_account_partition(user_id.as_deref()).await?;
  tauri::async_runtime::spawn_blocking(move || {
    wincred::read_credential(&target(&normalize_profile_id(user_id.as_deref()))).map(|value| value.is_some())
  })
  .await
  .map_err(|err| err.to_string())?
}

#[tauri::command]
pub async fn gaming_connect_xbox(auth: tauri::State<'_, crate::travel_db::TravelSessionState>, user_id: Option<String>, api_key: String) -> Result<(), String> {
  auth.check_account_partition(user_id.as_deref()).await?;
  let _guard = XBOX_OPERATIONS.lock().await;
  let profile = normalize_profile_id(user_id.as_deref());
  let xuid = xbox_identity(&api_key).await?;
  let credential = XboxCredential { api_key: api_key.trim().into(), xuid };
  let secret = serde_json::to_string(&credential).map_err(|_| "无法保存 Xbox 凭据。")?;
  wincred::write_credential(&target(&profile), &secret)
}

#[tauri::command]
pub async fn gaming_disconnect_xbox(auth: tauri::State<'_, crate::travel_db::TravelSessionState>, user_id: Option<String>) -> Result<(), String> {
  auth.check_account_partition(user_id.as_deref()).await?;
  let _guard = XBOX_OPERATIONS.lock().await;
  wincred::delete_credential(&target(&normalize_profile_id(user_id.as_deref())))
}

#[tauri::command]
pub async fn gaming_sync_xbox(app: AppHandle, auth: tauri::State<'_, crate::travel_db::TravelSessionState>, user_id: Option<String>) -> Result<BatchImportLibraryResult, String> {
  auth.check_account_partition(user_id.as_deref()).await?;
  let _guard = XBOX_OPERATIONS.lock().await;
  let profile = normalize_profile_id(user_id.as_deref());
  let stored = wincred::read_credential(&target(&profile))?.ok_or("请先连接 Xbox。")?;
  let credential: XboxCredential = serde_json::from_str(&stored).map_err(|_| "Xbox 凭据无效，请重新连接。")?;
  if xbox_identity(&credential.api_key).await? != credential.xuid {
    return Err("OpenXBL 绑定的 Xbox 账号已变更，请重新连接。".into());
  }
  let mut metadata = XboxSyncMetadata {
    account_external_id: format!("openxbl:{}", credential.xuid),
    covers_by_title_id: Default::default(),
  };
  let history = openxbl_get(&credential.api_key, "/v2/player/titleHistory").await?;
  let mut games = parse_history(&history, &mut metadata)?;
  enrich_playtime(&credential, &mut games).await;
  let repo = GamingRepository::open_for_app(&app)?;
  repo.import_library_entries_from(&profile, games, "openxbl", Some(&metadata))
}

#[cfg(test)]
mod tests {
  use super::*;
  use serde_json::json;

  #[test]
  fn upgrades_trusted_image_and_only_uses_account_playtime() {
    assert_eq!(cover_url(&json!({ "displayImage": "http://store-images.s-microsoft.com/image/test" })).as_deref(),
      Some("https://store-images.s-microsoft.com/image/test"));
    assert_eq!(cover_url(&json!({ "displayImage": "http://example.com/image" })), None);
    let stats = json!({ "content": { "statlistscollection": [{ "stats": [
      { "xuid": "321", "name": "MinutesPlayed", "titleid": "101", "value": "15" },
      { "xuid": "321", "name": "MinutesPlayed", "titleid": "102", "value": "0" },
      { "xuid": "999", "name": "MinutesPlayed", "titleid": "103", "value": "25" },
      { "xuid": "321", "name": "Gamerscore", "titleid": "104", "value": "40" }
    ] }] } });
    assert_eq!(playtime_stats(&stats, "321"), [("101".into(), 900), ("102".into(), 0)].into());
  }

  #[test]
  fn sync_updates_legacy_entry_and_cover_without_erasing_known_time() {
    let dir = std::env::temp_dir().join(format!("personal-hub-xbox-test-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    let repo = GamingRepository::open(dir.join("gaming-life.sqlite3")).unwrap();
    let mut metadata = XboxSyncMetadata {
      account_external_id: "openxbl:321".into(),
      covers_by_title_id: Default::default(),
    };
    let profile = normalize_profile_id(Some("xbox-test"));
    let legacy = json!({ "titles": [{ "titleId": "123", "name": "Test game" }] });
    repo.import_library_entries_from(&profile, parse_history(&legacy, &mut metadata).unwrap(), "openxbl", None).unwrap();
    let before = repo.get_overview(&profile).unwrap();
    let initial_id = &before.entries[0].id;
    let image = "https://store-images.s-microsoft.com/image/test";
    let update = json!({ "content": { "titles": [{
      "titleId": "123", "name": "Test game", "type": "Game",
      "displayImage": image, "minutesPlayed": "45",
    }] } });
    let items = parse_history(&update, &mut metadata).unwrap();
    let result = repo.import_library_entries_from(&profile, items, "openxbl", Some(&metadata)).unwrap();
    assert_eq!((result.inserted_count, result.duplicate_count), (0, 1));
    metadata.covers_by_title_id.clear();
    let items = parse_history(&legacy, &mut metadata).unwrap();
    repo.import_library_entries_from(&profile, items.clone(), "openxbl", Some(&metadata)).unwrap();
    metadata.account_external_id = "openxbl:999".into();
    assert!(repo.import_library_entries_from(&profile, items, "openxbl", Some(&metadata)).is_err());
    let overview = repo.get_overview(&profile).unwrap();
    assert_eq!(overview.entries.len(), 1);
    assert_eq!(&overview.entries[0].id, initial_id);
    assert_eq!(overview.entries[0].cover_url.as_deref(), Some(image));
    assert_eq!(overview.snapshots[0].lifetime_seconds, 2700);
    assert!(overview.sessions.is_empty());
    assert!(repo.get_overview("guest").unwrap().entries.is_empty());
    std::fs::remove_dir_all(dir).unwrap();
  }
}
