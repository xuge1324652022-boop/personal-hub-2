//! Imports dated token totals for the DeepSeek Harness-managed key.
use super::*;
use chrono::{DateTime, FixedOffset, NaiveDate};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::io::{Cursor, Read};

const MAX_REPORT_BYTES: usize = 8 * 1024 * 1024;
const HARNESS_KEY: &str = "DeepSeek Harness (App-managed)";

#[derive(Debug, Default)]
struct DayUsage {
  cached: i64,
  fresh: i64,
  output: i64,
}

#[derive(Debug, Deserialize)]
struct ExportRow {
  user_id: String,
  start_time_iso: String,
  end_time_iso: String,
  api_key_name: String,
  #[serde(rename = "type")]
  metric: String,
  amount: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportResult {
  pub days: usize,
  pub changed_days: usize,
  pub tool_total: i64,
}

fn read_amount_file(data: &[u8]) -> Result<Vec<u8>, String> {
  if data.len() > MAX_REPORT_BYTES {
    return Err("DeepSeek 导出文件超出大小上限".into());
  }
  if !data.starts_with(b"PK") {
    return Ok(data.to_vec());
  }
  let mut archive =
    zip::ZipArchive::new(Cursor::new(data)).map_err(|_| "无法读取 DeepSeek 导出 ZIP")?;
  let names: Vec<String> = archive
    .file_names()
    .filter(|name| {
      name.starts_with("amount-") && name.ends_with(".csv") && !name.contains(['/', '\\'])
    })
    .map(str::to_owned)
    .collect();
  if names.len() != 1 {
    return Err("请选择含有一份 amount CSV 的 DeepSeek 官方导出 ZIP".into());
  }
  let file = archive
    .by_name(&names[0])
    .map_err(|_| "无法读取 amount CSV")?;
  let mut result = Vec::new();
  file
    .take(MAX_REPORT_BYTES as u64 + 1)
    .read_to_end(&mut result)
    .map_err(|_| "无法解压 amount CSV")?;
  if result.len() > MAX_REPORT_BYTES {
    return Err("DeepSeek 用量明细超出大小上限".into());
  }
  Ok(result)
}

fn parse_report(
  csv: &[u8],
  today: NaiveDate,
) -> Result<(String, BTreeMap<NaiveDate, DayUsage>), String> {
  let mut reader = csv::Reader::from_reader(csv);
  let mut owner = None;
  let mut days: BTreeMap<NaiveDate, DayUsage> = BTreeMap::new();
  let zone = FixedOffset::east_opt(8 * 3600).unwrap();
  for row in reader.deserialize::<ExportRow>() {
    let row = row.map_err(|_| "无法读取官方 amount CSV 的列或数值")?;
    if !row.api_key_name.trim().eq_ignore_ascii_case(HARNESS_KEY) {
      continue;
    }
    if !matches!(
      row.metric.as_str(),
      "input_cache_hit_tokens" | "input_cache_miss_tokens" | "output_tokens"
    ) {
      continue;
    }
    if row.user_id.is_empty() || owner.as_ref().is_some_and(|id| id != &row.user_id) {
      return Err("导出中的 DeepSeek 账号不一致".into());
    }
    owner = Some(row.user_id);
    let start = DateTime::parse_from_rfc3339(&row.start_time_iso)
      .map_err(|_| "账单开始日期无效")?
      .with_timezone(&zone);
    let end = DateTime::parse_from_rfc3339(&row.end_time_iso)
      .map_err(|_| "账单结束日期无效")?
      .with_timezone(&zone);
    let date = start.date_naive();
    // A partial billing day can overlap newer events logged locally.
    if date >= today {
      continue;
    }
    if start.time() != chrono::NaiveTime::MIN
      || end.time() != chrono::NaiveTime::MIN
      || date.succ_opt() != Some(end.date_naive())
    {
      return Err("请导出按北京时间整天汇总的官方用量".into());
    }
    let amount = row
      .amount
      .parse::<i64>()
      .ok()
      .filter(|amount| *amount >= 0)
      .ok_or("Token 用量必须是非负整数")?;
    let entry = days.entry(date).or_default();
    let bucket = match row.metric.as_str() {
      "input_cache_hit_tokens" => &mut entry.cached,
      "input_cache_miss_tokens" => &mut entry.fresh,
      _ => &mut entry.output,
    };
    *bucket = bucket.checked_add(amount).ok_or("Token 用量超出上限")?;
  }
  let owner = owner.ok_or("用量导出中没有 DeepSeek Harness 托管 Key 的 Token 记录")?;
  if days.is_empty() {
    return Err("用量导出中没有已结束的 DeepSeek Harness 账单日".into());
  }
  Ok((format!("{:x}", Sha256::digest(owner.as_bytes())), days))
}

fn import_report(
  repo: &AgentWorkbenchRepository,
  profile: &str,
  csv: &[u8],
  today: NaiveDate,
) -> Result<ImportResult, String> {
  let (account, days) = parse_report(csv, today)?;
  let mut conn = repo.open_connection()?;
  let tx = conn
    .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
    .map_err(|error| error.to_string())?;
  let same_account: bool = tx.query_row(
    "SELECT NOT EXISTS (SELECT 1 FROM agent_usage_deepseek_billed_days WHERE profile_id=?1 AND account_fingerprint<>?2)",
    params![profile, account], |row| row.get(0),
  ).map_err(|error| error.to_string())?;
  if !same_account {
    return Err("本机已导入另一个 DeepSeek 账号的 Harness 账单".into());
  }
  let mut changed = 0;
  for (day, usage) in &days {
    let total = usage
      .cached
      .checked_add(usage.fresh)
      .and_then(|input| input.checked_add(usage.output))
      .ok_or("Token 用量超出上限")?;
    changed += tx.execute(
      "INSERT INTO agent_usage_deepseek_billed_days(profile_id,day,account_fingerprint,cached_tokens,fresh_tokens,output_tokens,total_tokens)
       VALUES (?1,?2,?3,?4,?5,?6,?7)
       ON CONFLICT(profile_id,day) DO UPDATE SET cached_tokens=excluded.cached_tokens,
         fresh_tokens=excluded.fresh_tokens, output_tokens=excluded.output_tokens, total_tokens=excluded.total_tokens
       WHERE excluded.total_tokens > agent_usage_deepseek_billed_days.total_tokens",
      params![profile, day.to_string(), account, usage.cached, usage.fresh, usage.output, total],
    ).map_err(|error| error.to_string())?;
  }
  tx.commit().map_err(|error| error.to_string())?;
  let tool_total = repo
    .get_usage_stats(
      profile,
      &AgentTokenFilter {
        agent_id: Some("deepseek-harness".into()),
        ..Default::default()
      },
    )?
    .total_tokens;
  Ok(ImportResult {
    days: days.len(),
    changed_days: changed,
    tool_total,
  })
}

#[tauri::command]
pub async fn agent_workbench_import_deepseek_billing(
  app: AppHandle,
  profile_id: String,
  state: tauri::State<'_, crate::travel_db::TravelSessionState>,
  data: Vec<u8>,
) -> Result<ImportResult, String> {
  let profile_id = state.require_authorized_profile(&profile_id).await?;
  tauri::async_runtime::spawn_blocking(move || {
    let repo = AgentWorkbenchRepository::open_for_app(&app)?;
    let zone = FixedOffset::east_opt(8 * 3600).unwrap();
    let today = DateTime::from_timestamp_millis(now_ms())
      .ok_or("系统日期无效")?
      .with_timezone(&zone)
      .date_naive();
    import_report(&repo, &profile_id, &read_amount_file(&data)?, today)
  })
  .await
  .map_err(|error| error.to_string())?
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn official_harness_days_replace_local_only_once_and_ignore_other_keys() {
    let dir = std::env::temp_dir().join(format!("ph_dsh_billing_{}", Uuid::new_v4()));
    let repo = AgentWorkbenchRepository::open(dir.join("test.sqlite3")).unwrap();
    let today = NaiveDate::from_ymd_opt(2026, 11, 23).unwrap();
    let bytes = b"user_id,start_time_iso,end_time_iso,api_key_name,type,amount
account,2026-11-21T00:00:00+08:00,2026-11-22T00:00:00+08:00,DeepSeek Harness (App-managed),input_cache_hit_tokens,120
account,2026-11-21T00:00:00+08:00,2026-11-22T00:00:00+08:00,DeepSeek Harness (App-managed),output_tokens,20
account,2026-11-21T00:00:00+08:00,2026-11-22T00:00:00+08:00,DeepSeek Harness (App-managed),request_count,9
account,2026-11-21T00:00:00+08:00,2026-11-22T00:00:00+08:00,ZCode,input_cache_hit_tokens,500
account,2026-11-23T00:00:00+08:00,2026-11-24T00:00:00+08:00,DeepSeek Harness (App-managed),input_cache_hit_tokens,200";
    for (day, total) in [("2026-11-21", 100), ("2026-11-23", 25)] {
      let at = DateTime::parse_from_rfc3339(&format!("{day}T12:00:00+08:00"))
        .unwrap()
        .timestamp_millis();
      let record = AgentTokenRecord {
        id: Uuid::new_v4().to_string(),
        profile_id: "p".into(),
        agent_id: "deepseek-harness".into(),
        session_id: "session".into(),
        turn_id: None,
        response_id: None,
        run_id: day.into(),
        model: "model".into(),
        input_tokens: total,
        cached_tokens: 0,
        output_tokens: 0,
        reasoning_tokens: 0,
        total_tokens: total,
        is_estimated: false,
        source: "local_log_import".into(),
        recorded_at: at,
      };
      assert!(repo.insert_token_record(&record).unwrap());
    }
    let result = import_report(&repo, "p", bytes, today).unwrap();
    assert_eq!(
      (result.days, result.changed_days, result.tool_total),
      (1, 1, 165)
    );
    let repeat = import_report(&repo, "p", bytes, today).unwrap();
    assert_eq!((repeat.changed_days, repeat.tool_total), (0, 165));
    let stats = repo.get_platform_token_stats("p").unwrap();
    assert_eq!(stats[0].official_billed_days, 1);
    assert_eq!(stats[0].cached_tokens, 120);
    let days = usage::daily_activity(&repo, "p").unwrap();
    assert_eq!(days.iter().map(|day| day.total_tokens).sum::<i64>(), 165);
    let local = repo
      .get_token_records("p", &Default::default(), 10, 0)
      .unwrap();
    assert_eq!(local.iter().map(|row| row.total_tokens).sum::<i64>(), 125);
    let _ = std::fs::remove_dir_all(dir);
  }
}
