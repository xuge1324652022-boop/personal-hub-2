//! Read-only usage collectors. Credentials and conversation text are never imported.
//! ccusage 20.0.51 supplies upstream database adapters; native transcript fallbacks keep
//! unsupported/local formats visible instead of interpreting an empty report as zero usage.
use super::*;
use std::collections::BTreeMap;
use std::fs::{self, Metadata};
use std::io::Read;
use std::time::{Duration, Instant};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Coverage {
  pub agent_id: String,
  pub status: String,
  pub detail: String,
  pub records: i64,
  pub synced_at: i64,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncResult {
  pub imported_count: i64,
  pub updated_count: i64,
  pub coverage: Vec<Coverage>,
  pub account_usage: Vec<AccountUsage>,
  pub local_daily_usage: BTreeMap<String, BTreeMap<String, i64>>,
  pub synced_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountUsage {
  pub agent_id: String,
  pub lifetime_tokens: i64,
  pub daily_buckets: BTreeMap<String, i64>,
  pub observed_at: i64,
}

pub fn account_usage(conn: &Connection, profile: &str) -> Result<Vec<AccountUsage>, String> {
  let mut statement = conn
    .prepare(
      "SELECT agent_id, lifetime_tokens, daily_buckets, observed_at
     FROM agent_usage_account_totals WHERE profile_id = ?1",
    )
    .map_err(|error| error.to_string())?;
  let rows = statement
    .query_map([profile], |row| {
      let dates: String = row.get(2)?;
      let daily_buckets = serde_json::from_str(&dates).map_err(|error| {
        rusqlite::Error::FromSqlConversionFailure(2, rusqlite::types::Type::Text, Box::new(error))
      })?;
      Ok(AccountUsage {
        agent_id: row.get(0)?,
        lifetime_tokens: row.get(1)?,
        daily_buckets,
        observed_at: row.get(3)?,
      })
    })
    .map_err(|error| error.to_string())?;
  rows
    .collect::<Result<Vec<_>, _>>()
    .map_err(|error| error.to_string())
}

fn save_account_usage(
  conn: &Connection,
  profile: &str,
  usage: &AccountUsage,
) -> Result<(), String> {
  let dates = serde_json::to_string(&usage.daily_buckets).map_err(|error| error.to_string())?;
  conn.execute(
    "INSERT INTO agent_usage_account_totals(profile_id, agent_id, lifetime_tokens, daily_buckets, observed_at)
     VALUES (?1, ?2, ?3, ?4, ?5)
     ON CONFLICT(profile_id, agent_id) DO UPDATE SET
       lifetime_tokens = excluded.lifetime_tokens,
       daily_buckets = excluded.daily_buckets,
       observed_at = excluded.observed_at
     WHERE excluded.observed_at >= agent_usage_account_totals.observed_at",
    params![profile, usage.agent_id, usage.lifetime_tokens, dates, usage.observed_at],
  ).map_err(|error| error.to_string())?;
  Ok(())
}

#[derive(Default)]
struct AccountPoll {
  attempt: Option<Instant>,
  error: Option<String>,
}
static CODEX_ACCOUNT_POLLS: OnceLock<Mutex<HashMap<String, AccountPoll>>> = OnceLock::new();

#[derive(Default)]
struct CcusagePoll {
  attempt: Option<Instant>,
  succeeded: bool,
  warning: bool,
  error: Option<&'static str>,
}
static CCUSAGE_POLLS: OnceLock<Mutex<HashMap<(String, String), CcusagePoll>>> = OnceLock::new();

const CCUSAGE_SUCCESS_COOLDOWN: Duration = Duration::from_secs(180);
const CCUSAGE_FAILURE_COOLDOWN: Duration = Duration::from_secs(60);

fn should_poll_codex(profile: &str, refresh: bool) -> (bool, Option<String>) {
  let polls = crate::lock_unpoisoned(CODEX_ACCOUNT_POLLS.get_or_init(Default::default));
  let wait = if refresh {
    Duration::from_secs(20)
  } else {
    Duration::from_secs(300)
  };
  match polls.get(profile) {
    Some(poll) if poll.attempt.is_some_and(|attempt| attempt.elapsed() < wait) => {
      (false, poll.error.clone())
    }
    _ => (true, None),
  }
}

fn record_codex_poll_result(profile: &str, error: Option<String>) {
  let mut polls = crate::lock_unpoisoned(CODEX_ACCOUNT_POLLS.get_or_init(Default::default));
  let poll = polls.entry(profile.into()).or_default();
  poll.attempt = Some(Instant::now());
  poll.error = error;
}

fn cached_ccusage_poll(profile: &str, agent: &str, refresh: bool) -> Option<(bool, bool, Option<&'static str>)> {
  if refresh {
    return None;
  }
  let polls = crate::lock_unpoisoned(CCUSAGE_POLLS.get_or_init(Default::default));
  let poll = polls.get(&(profile.to_string(), agent.to_string()))?;
  let cooldown = if poll.succeeded {
    CCUSAGE_SUCCESS_COOLDOWN
  } else {
    CCUSAGE_FAILURE_COOLDOWN
  };
  poll
    .attempt
    .filter(|attempt| attempt.elapsed() < cooldown)
    .map(|_| (poll.succeeded, poll.warning, poll.error))
}

fn record_ccusage_poll_result(
  profile: &str,
  agent: &str,
  succeeded: bool,
  warning: bool,
  error: Option<&'static str>,
) {
  let mut polls = crate::lock_unpoisoned(CCUSAGE_POLLS.get_or_init(Default::default));
  polls.insert(
    (profile.to_string(), agent.to_string()),
    CcusagePoll {
      attempt: Some(Instant::now()),
      succeeded,
      warning,
      error,
    },
  );
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DailyUsage {
  pub agent_id: String,
  pub day: String,
  pub total_tokens: i64,
}

pub fn daily_activity(
  repo: &AgentWorkbenchRepository,
  profile: &str,
) -> Result<Vec<DailyUsage>, String> {
  let conn = repo.open_connection()?;
  let mut stmt = conn.prepare(
    "SELECT agent_id, coalesce(billed_day, CASE WHEN agent_id = 'deepseek-harness'
       THEN date(recorded_at/1000, 'unixepoch', '+8 hours')
       ELSE date(recorded_at/1000, 'unixepoch', 'localtime') END) AS day, sum(total_tokens)
     FROM agent_token_usage_summary
     WHERE profile_id = ?1 AND source <> 'ccusage_snapshot' AND is_estimated = 0 AND total_tokens > 0
     GROUP BY agent_id, day
     HAVING day IS NOT NULL"
  ).map_err(|error| error.to_string())?;
  let rows = stmt
    .query_map([profile], |row| {
      Ok(DailyUsage {
        agent_id: row.get(0)?,
        day: row.get(1)?,
        total_tokens: row.get(2)?,
      })
    })
    .map_err(|error| error.to_string())?;
  rows
    .collect::<Result<Vec<_>, _>>()
    .map_err(|error| error.to_string())
}

fn timestamp(v: &serde_json::Value) -> Option<i64> {
  if let Some(n) = v.as_i64() {
    return if n < 100000000000 { n.checked_mul(1000) } else { Some(n) };
  }
  v.as_str()
    .and_then(|s| chrono::DateTime::parse_from_rfc3339(s).ok())
    .map(|d| d.timestamp_millis())
}

pub fn upsert(repo: &AgentWorkbenchRepository, r: &AgentTokenRecord) -> Result<(i64, i64), String> {
  let conn = repo.open_connection()?;
  upsert_on(&conn, r)
}
fn upsert_on(conn: &Connection, r: &AgentTokenRecord) -> Result<(i64, i64), String> {
  // 每条记录共用同一组 SQL，复用连接上的预编译语句，减少全量对账开销。
  let old: Option<(i64, i64, i64, i64, i64, String, i64)> = conn
    .prepare_cached("SELECT input_tokens,cached_tokens,output_tokens,reasoning_tokens,total_tokens,model,recorded_at FROM agent_token_records WHERE profile_id=?1 AND run_id=?2")
    .and_then(|mut stmt| stmt.query_row(params![r.profile_id, r.run_id], |v| {
      Ok((v.get(0)?, v.get(1)?, v.get(2)?, v.get(3)?, v.get(4)?, v.get(5)?, v.get(6)?))
    }).optional())
    .map_err(|e| e.to_string())?;
  let Some(old) = old else {
    let inserted = conn.prepare_cached("INSERT OR IGNORE INTO agent_token_records(id,profile_id,agent_id,session_id,turn_id,response_id,run_id,model,input_tokens,cached_tokens,output_tokens,reasoning_tokens,total_tokens,is_estimated,source,recorded_at) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,0,?14,?15)")
      .and_then(|mut stmt| stmt.execute(params![r.id,r.profile_id,r.agent_id,r.session_id,r.turn_id,r.response_id,r.run_id,r.model,r.input_tokens,r.cached_tokens,r.output_tokens,r.reasoning_tokens,r.total_tokens,r.source,r.recorded_at]))
      .map_err(|e| e.to_string())?;
    return Ok((inserted as i64, 0));
  };
  let model = if r.model == "unknown" {
    old.5.clone()
  } else {
    r.model.clone()
  };
  if old
    == (
      r.input_tokens,
      r.cached_tokens,
      r.output_tokens,
      r.reasoning_tokens,
      r.total_tokens,
      model.clone(),
      r.recorded_at,
    )
  {
    return Ok((0, 0));
  }
  conn.prepare_cached("UPDATE agent_token_records SET input_tokens=?3,cached_tokens=?4,output_tokens=?5,reasoning_tokens=?6,total_tokens=?7,model=?8,recorded_at=?9 WHERE profile_id=?1 AND run_id=?2")
      .and_then(|mut stmt| stmt.execute(params![r.profile_id,r.run_id,r.input_tokens,r.cached_tokens,r.output_tokens,r.reasoning_tokens,r.total_tokens,model,r.recorded_at]))
      .map_err(|e| e.to_string())?;
  Ok((0, 1))
}

pub fn mark_managed_session(
  repo: &AgentWorkbenchRepository,
  profile: &str,
  agent: &str,
  external: &str,
) -> Result<(), String> {
  let conn = repo.open_connection()?;
  conn.execute_batch("CREATE TABLE IF NOT EXISTS agent_usage_managed_sessions(profile_id TEXT NOT NULL,agent_id TEXT NOT NULL,external_id TEXT NOT NULL,PRIMARY KEY(profile_id,agent_id,external_id))").map_err(|e|e.to_string())?;
  conn.execute("INSERT OR IGNORE INTO agent_usage_managed_sessions(profile_id,agent_id,external_id) VALUES(?1,?2,?3)",params![profile,agent,external]).map_err(|e|e.to_string())?;
  Ok(())
}
fn managed_sessions_all(
  conn: &Connection,
  profile: &str,
) -> Result<HashMap<String, HashSet<String>>, String> {
  conn
    .execute_batch("CREATE TABLE IF NOT EXISTS agent_usage_managed_sessions(profile_id TEXT NOT NULL,agent_id TEXT NOT NULL,external_id TEXT NOT NULL,PRIMARY KEY(profile_id,agent_id,external_id))")
    .map_err(|e| e.to_string())?;
  let mut query = conn
    .prepare(
      "SELECT agent_id, external_id FROM agent_usage_managed_sessions WHERE profile_id=?1",
    )
    .map_err(|e| e.to_string())?;
  let mut map: HashMap<String, HashSet<String>> = HashMap::new();
  let rows = query
    .query_map(params![profile], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
    .map_err(|e| e.to_string())?;
  for row in rows {
    let (agent, external) = row.map_err(|e| e.to_string())?;
    map.entry(agent).or_default().insert(external);
  }
  Ok(map)
}

struct TokenCounts {
  input: i64,
  cached: i64,
  output: i64,
  reasoning: i64,
  total: i64,
}

fn record(
  profile: &str,
  agent: &str,
  session: &str,
  key: String,
  model: String,
  at: i64,
  counts: TokenCounts,
) -> AgentTokenRecord {
  AgentTokenRecord {
    id: Uuid::new_v4().to_string(),
    profile_id: profile.into(),
    agent_id: agent.into(),
    session_id: session.into(),
    turn_id: None,
    response_id: None,
    run_id: key,
    model,
    input_tokens: counts.input,
    cached_tokens: counts.cached,
    output_tokens: counts.output,
    reasoning_tokens: counts.reasoning,
    total_tokens: counts.total,
    is_estimated: false,
    source: "local_log_import".into(),
    recorded_at: at,
  }
}

pub fn antigravity_record(
  profile: &str,
  session: &str,
  v: &serde_json::Value,
) -> Option<AgentTokenRecord> {
  if !matches!(
    v.get("source").and_then(|x| x.as_str()),
    Some("MODEL" | "SYSTEM")
  ) || v.get("status").and_then(|x| x.as_str()) != Some("DONE")
  {
    return None;
  }
  let input = v.get("input_tokens")?.as_i64()?.max(0);
  let cached = v
    .get("cache_read_tokens")
    .and_then(|x| x.as_i64())
    .unwrap_or(0)
    .max(0);
  let output = v.get("output_tokens")?.as_i64()?.max(0);
  let step = v.get("step_index")?.as_i64()?;
  let at = timestamp(v.get("created_at")?)?;
  // Antigravity transcript columns are disjoint: incremental input + cache read + output.
  let mut r = record(
    profile,
    "antigravity",
    session,
    format!("antigravity:{session}:step:{step}"),
    v.get("model")
      .and_then(|x| x.as_str())
      .unwrap_or("unknown")
      .into(),
    at,
    TokenCounts {
      input: input + cached,
      cached,
      output,
      reasoning: 0,
      total: input + cached + output,
    },
  );
  r.turn_id = Some(step.to_string());
  Some(r)
}

fn antigravity_session(path: &Path) -> Option<&str> {
  path.ancestors().skip(1).find_map(|parent| {
    let name = parent.file_name()?.to_str()?;
    Uuid::parse_str(name).ok().map(|_| name)
  })
}

fn deepseek_record(
  profile: &str,
  session: &str,
  v: &serde_json::Value,
) -> Option<AgentTokenRecord> {
  match v.get("type")?.as_str()? {
    "assistant/message" | "compaction/summary" => {}
    _ => return None,
  }
  let usage = v.pointer("/data/usage")?;
  let input = usage.get("inputTokens")?.as_i64()?.max(0);
  let output = usage.get("outputTokens")?.as_i64()?.max(0);
  let optional = |key: &str| usage.get(key).and_then(|n| n.as_i64()).unwrap_or(0).max(0);
  let cached = optional("cacheReadTokens");
  let total = usage.get("totalTokens")?.as_i64()?;
  if total <= 0 {
    return None;
  }
  let seq = v.get("seq")?.as_i64()?;
  let at = timestamp(v.get("time")?)?;
  let model = v
    .pointer("/data/model")
    .and_then(|m| m.as_str())
    .unwrap_or("unknown");
  Some(record(
    profile,
    "deepseek-harness",
    session,
    format!("deepseek-harness:{session}:{seq}"),
    model.into(),
    at,
    TokenCounts {
      input: input + cached + optional("cacheWriteTokens"),
      cached,
      output,
      reasoning: 0,
      total,
    },
  ))
}

fn buddy_record(profile: &str, agent: &str, v: &serde_json::Value) -> Option<AgentTokenRecord> {
  let kind = v.get("type")?.as_str()?;
  if kind != "message" && (agent != "workbuddy" || kind != "function_call") {
    return None;
  }
  let usage = v.pointer("/message/usage")?;
  let input = usage.get("input_tokens")?.as_i64()?.max(0);
  let output = usage.get("output_tokens")?.as_i64()?.max(0);
  let total = usage.get("total_tokens")?.as_i64()?;
  if total <= 0 {
    return None;
  }
  let id = v.get("id")?.as_str()?;
  let session = v.get("sessionId")?.as_str()?;
  let at = timestamp(v.get("timestamp")?)?;
  let model = v
    .pointer("/message/model")
    .or_else(|| v.pointer("/providerData/requestModelName"))
    .or_else(|| v.pointer("/providerData/model"))
    .and_then(|model| model.as_str())
    .unwrap_or("unknown");
  // Recorded prompt and completion already include cache hits and reasoning.
  // A provider messageId can recur across separate calls; the event id identifies the usage row.
  let cached = usage
    .get("cache_read_input_tokens")
    .or_else(|| v.pointer("/providerData/rawUsage/prompt_cache_hit_tokens"))
    .and_then(|value| value.as_i64())
    .unwrap_or_default()
    .clamp(0, input);
  let reasoning = v
    .pointer("/providerData/rawUsage/completion_thinking_tokens")
    .and_then(|value| value.as_i64())
    .unwrap_or_default()
    .clamp(0, output);
  Some(record(
    profile,
    agent,
    session,
    format!("{agent}:{session}:{id}"),
    model.into(),
    at,
    TokenCounts {
      input,
      cached,
      output,
      reasoning,
      total,
    },
  ))
}

fn qoder_record(profile: &str, v: &serde_json::Value) -> Option<AgentTokenRecord> {
  if v.get("type")?.as_str()? != "assistant" {
    return None;
  }
  let session = v.get("sessionId")?.as_str()?;
  let response = v.pointer("/message/id")?.as_str()?;
  let at = timestamp(v.get("timestamp")?)?;
  let (input, cached, output, reasoning, total) = channels::parse_usage(v, "qoder")?;
  let model = v
    .pointer("/message/model")
    .and_then(|m| m.as_str())
    .unwrap_or("unknown");
  let mut record = record(
    profile,
    "qoder",
    session,
    format!("qoder:{session}:{response}"),
    model.into(),
    at,
    TokenCounts {
      input,
      cached,
      output,
      reasoning,
      total,
    },
  );
  record.response_id = Some(response.into());
  Some(record)
}

fn kimi_wire_identity(path: &Path) -> Option<(&str, &str)> {
  let agent = path.parent()?;
  let agents = agent.parent()?;
  if path.file_name()? != "wire.jsonl" || agents.file_name()? != "agents" {
    return None;
  }
  Some((agents.parent()?.file_name()?.to_str()?, agent.file_name()?.to_str()?))
}

fn kimi_code_record(
  profile: &str,
  (session, agent): (&str, &str),
  v: &serde_json::Value,
  occurrences: &mut HashMap<i64, u64>,
) -> Option<AgentTokenRecord> {
  if v.get("type")?.as_str()? != "usage.record" {
    return None;
  }
  let at = timestamp(v.get("time")?)?;
  let index = occurrences.entry(at).or_default();
  let key = format!("kimi-code:{session}:{agent}:{at}:{index}");
  *index += 1;
  let usage = v.get("usage")?;
  let read = |field: &str| usage.get(field)?.as_i64().filter(|&tokens| tokens >= 0);
  let cached = if usage.get("inputCacheRead").is_some() { read("inputCacheRead")? } else { 0 };
  let input = read("inputOther")?.checked_add(read("inputCacheCreation")?)?.checked_add(cached)?;
  let output = read("output")?;
  let total = input.checked_add(output)?;
  if total == 0 {
    return None;
  }
  let model = v.get("model").and_then(|value| value.as_str()).unwrap_or("unknown");
  Some(record(
    profile,
    "kimi-code",
    session,
    key,
    model.into(),
    at,
    TokenCounts {
      input,
      cached,
      output,
      reasoning: 0,
      total,
    },
  ))
}

fn decode_dsh_log(file: std::fs::File) -> Result<std::io::Cursor<Vec<u8>>, String> {
  const MAX_BYTES: usize = 128 * 1024 * 1024;
  let mut source = BufReader::new(file);
  let mut decoded = Vec::new();
  // Harness appends independently compressed frames to one session.
  while !source.fill_buf().map_err(|e| e.to_string())?.is_empty() {
    let frame = ruzstd::decoding::StreamingDecoder::new(&mut source).map_err(|e| e.to_string())?;
    frame
      .take((MAX_BYTES + 1 - decoded.len()) as u64)
      .read_to_end(&mut decoded)
      .map_err(|e| e.to_string())?;
    if decoded.len() > MAX_BYTES {
      return Err("DeepSeek Harness 会话超出单次读取上限".into());
    }
  }
  Ok(std::io::Cursor::new(decoded))
}

fn usage_file_stamp(meta: &Metadata) -> String {
  meta.modified()
    .ok()
    .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
    .map(|time| time.as_nanos().to_string())
    .unwrap_or_default()
}

fn prepare_scan_state(conn: &Connection) -> Result<(), String> {
  conn.execute_batch("CREATE TABLE IF NOT EXISTS agent_usage_scan_state(
    profile_id TEXT NOT NULL, path TEXT NOT NULL, stamp TEXT NOT NULL, length INTEGER NOT NULL,
    PRIMARY KEY(profile_id,path))").map_err(|e| e.to_string())
}

type ScanStateMap = HashMap<String, (String, u64)>;

fn load_scan_state(conn: &Connection, profile: &str) -> Result<ScanStateMap, String> {
  prepare_scan_state(conn)?;
  let mut stmt = conn
    .prepare("SELECT path, stamp, length FROM agent_usage_scan_state WHERE profile_id=?1")
    .map_err(|e| e.to_string())?;
  let rows = stmt
    .query_map([profile], |row| {
      Ok((
        row.get::<_, String>(0)?,
        row.get::<_, String>(1)?,
        row.get::<_, i64>(2)?.max(0) as u64,
      ))
    })
    .map_err(|e| e.to_string())?;
  let mut state = HashMap::new();
  for row in rows {
    let (path, stamp, length) = row.map_err(|e| e.to_string())?;
    state.insert(path, (stamp, length));
  }
  Ok(state)
}

fn save_file_scan(
  conn: &Connection, profile: &str, key: &str, stamp: &str, length: u64,
) -> Result<(), String> {
  conn.execute(
    "INSERT INTO agent_usage_scan_state(profile_id,path,stamp,length) VALUES(?1,?2,?3,?4)
     ON CONFLICT(profile_id,path) DO UPDATE SET stamp=excluded.stamp,length=excluded.length",
    params![profile, key, stamp, length],
  ).map(|_| ()).map_err(|e| e.to_string())
}

/// 精准定位 Antigravity 会话日志，避免盲目遍历 brain 目录下数万个非日志附件与触发 20,000 遍历上限截断。
fn collect_antigravity_transcripts(brain_dir: &Path) -> Vec<PathBuf> {
  const MAX_TRANSCRIPT_BYTES: u64 = 64 * 1024 * 1024;
  let Ok(entries) = fs::read_dir(brain_dir) else {
    return Vec::new();
  };
  let mut out = Vec::new();
  for entry in entries.flatten() {
    let path = entry.path();
    let Ok(meta) = fs::symlink_metadata(&path) else {
      continue;
    };
    if meta.file_type().is_symlink() || !meta.is_dir() {
      continue;
    }
    #[cfg(windows)]
    if std::os::windows::fs::MetadataExt::file_attributes(&meta) & 0x400 != 0 {
      continue;
    }
    let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
      continue;
    };
    if Uuid::parse_str(name).is_err() {
      continue;
    }
    for candidate in [
      path.join(".system_generated").join("logs").join("transcript.jsonl"),
      path.join("transcript.jsonl"),
    ] {
      if super::is_non_reparse_file(&candidate)
        && candidate.metadata().is_ok_and(|m| m.len() <= MAX_TRANSCRIPT_BYTES)
      {
        out.push(candidate);
        break;
      }
    }
  }
  out
}

const CODEBUDDY_IDE: &str = "codebuddy-ide";

fn codebuddy_ide_record(
  profile: &str, session: &str, request: &serde_json::Value,
) -> Option<AgentTokenRecord> {
  let request_id = request.get("id")?.as_str().filter(|id| !id.is_empty())?;
  let at = timestamp(request.get("startedAt")?).filter(|&at| at > 0)?;
  let usage = request.get("usage")?;
  let input = usage.get("inputTokens")?.as_i64().filter(|&value| value >= 0)?;
  let output = usage.get("outputTokens")?.as_i64().filter(|&value| value >= 0)?;
  let total = usage.get("totalTokens")?.as_i64().filter(|&value| value > 0)?;
  if input.checked_add(output)? != total {
    return None;
  }
  // The IDE input total already includes cache reads. lastTokens and credit are separate metrics.
  let cached = usage.get("cacheTokens").and_then(|value| value.as_i64())
    .unwrap_or_default().clamp(0, input);
  let mut usage_record = record(
    profile, CODEBUDDY_IDE, session, format!("{CODEBUDDY_IDE}:{session}:{request_id}"),
    "unknown".into(), at,
    TokenCounts {
      input,
      cached,
      output,
      reasoning: 0,
      total,
    },
  );
  usage_record.turn_id = Some(request_id.into());
  Some(usage_record)
}

fn scan_codebuddy_ide_file(
  conn: &mut Connection,
  profile: &str,
  index: &Path,
  scan_state: &mut ScanStateMap,
) -> Result<(i64, i64), String> {
  const MAX_INDEX_BYTES: u64 = 32 * 1024 * 1024;
  let meta = fs::symlink_metadata(index).map_err(|e| e.to_string())?;
  if !meta.file_type().is_file() || meta.len() > MAX_INDEX_BYTES {
    return Err("CodeBuddy IDE 会话索引无法安全读取".into());
  }
  let stamp = usage_file_stamp(&meta);
  let key = format!("{CODEBUDDY_IDE}:{}", index.display());
  if scan_state
    .get(&key)
    .is_some_and(|(saved_stamp, saved_len)| saved_stamp == &stamp && *saved_len == meta.len())
  {
    return Ok((0, 0));
  }
  let session = index.parent().and_then(Path::file_name).and_then(|name| name.to_str())
    .ok_or("CodeBuddy IDE 会话标识无法读取")?;
  #[derive(Deserialize)]
  struct History {
    requests: Vec<serde_json::Value>,
  }
  let file = fs::File::open(index).map_err(|e| e.to_string())?;
  let mut bytes = Vec::with_capacity(meta.len() as usize);
  file.take(MAX_INDEX_BYTES + 1).read_to_end(&mut bytes).map_err(|e| e.to_string())?;
  let current = index.metadata().map_err(|e| e.to_string())?;
  if bytes.len() as u64 != meta.len() || current.len() != meta.len()
    || usage_file_stamp(&current) != stamp
  {
    return Err("CodeBuddy IDE 正在更新会话索引".into());
  }
  let history: History = serde_json::from_slice(bytes.strip_prefix(b"\xef\xbb\xbf").unwrap_or(&bytes))
    .map_err(|e| e.to_string())?;
  let tx = conn.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
    .map_err(|e| e.to_string())?;
  let mut changes = (0, 0);
  for request in history.requests {
    if let Some(usage) = codebuddy_ide_record(profile, session, &request) {
      let (inserted, updated) = upsert_on(&tx, &usage)?;
      changes.0 += inserted;
      changes.1 += updated;
    }
  }
  save_file_scan(&tx, profile, &key, &stamp, meta.len())?;
  tx.commit().map_err(|e| e.to_string())?;
  scan_state.insert(key, (stamp, meta.len()));
  Ok(changes)
}

fn history_directories(root: &Path, failures: &mut usize) -> Vec<PathBuf> {
  let entries = match fs::read_dir(root) {
    Ok(entries) => entries,
    Err(error) => {
      *failures += usize::from(error.kind() != std::io::ErrorKind::NotFound);
      return Vec::new();
    }
  };
  entries.filter_map(|entry| match entry.and_then(|entry| Ok((entry.path(), entry.file_type()?))) {
    Ok((path, kind)) if kind.is_dir() => Some(path),
    Ok(_) => None,
    Err(_) => {
      *failures += 1;
      None
    }
  }).collect()
}

fn scan_codebuddy_ide_on(
  conn: &mut Connection,
  profile: &str,
  root: &Path,
  scan_state: &mut ScanStateMap,
  result: &mut SyncResult,
) -> (usize, usize) {
  let mut failures = 0;
  let mut indexes = Vec::new();
  for account in history_directories(root, &mut failures) {
    for user in history_directories(&account.join("CodeBuddyIDE"), &mut failures) {
      for workspace in history_directories(&user.join("history"), &mut failures) {
        indexes.extend(history_directories(&workspace, &mut failures).into_iter()
          .map(|session| session.join("index.json")).filter(|path| path.is_file()));
      }
    }
  }
  for index in &indexes {
    match scan_codebuddy_ide_file(conn, profile, index, scan_state) {
      Ok((added, updated)) => {
        result.imported_count += added;
        result.updated_count += updated;
      }
      Err(_) => failures += 1,
    }
  }
  (indexes.len(), failures)
}

#[cfg(test)]
fn sync_codebuddy_ide(
  repo: &AgentWorkbenchRepository, profile: &str, root: &Path, result: &mut SyncResult,
) -> Result<(), String> {
  let mut conn = repo.open_connection()?;
  let mut scan_state = load_scan_state(&conn, profile)?;
  let (index_count, failures) = scan_codebuddy_ide_on(&mut conn, profile, root, &mut scan_state, result);
  let records = counted_records(repo, profile, CODEBUDDY_IDE)?;
  let status = match (records > 0, failures > 0, index_count == 0) {
    (_, true, _) | (true, false, true) => "partial",
    (true, false, false) => "synced",
    _ => "unavailable",
  };
  result.coverage.push(Coverage {
    agent_id: CODEBUDDY_IDE.into(), status: status.into(), records, synced_at: result.synced_at,
    detail: format!("IDE 会话 {index_count} 个 · 已计入 {records} 条请求 · 读取失败 {failures} 个"),
  });
  Ok(())
}

#[cfg(test)]
fn scan_jsonl(
  repo: &AgentWorkbenchRepository,
  profile: &str,
  path: &Path,
  agent: &str,
  managed: &HashSet<String>,
) -> Result<(i64, i64), String> {
  let mut conn = repo.open_connection()?;
  let mut scan_state = load_scan_state(&conn, profile)?;
  scan_jsonl_on(&mut conn, profile, path, agent, managed, &mut scan_state)
}

fn scan_jsonl_on(
  conn: &mut Connection,
  profile: &str,
  path: &Path,
  agent: &str,
  managed: &HashSet<String>,
  scan_state: &mut ScanStateMap,
) -> Result<(i64, i64), String> {
  let meta = path.metadata().map_err(|e| e.to_string())?;
  let stamp = usage_file_stamp(&meta);
  let key = match agent {
    "antigravity" => format!("antigravity-session-v3:{}", path.display()),
    "workbuddy" => format!("workbuddy-usage-v2:{}", path.display()),
    _ => path.to_string_lossy().into_owned(),
  };
  if scan_state
    .get(&key)
    .is_some_and(|(saved_stamp, saved_len)| saved_stamp == &stamp && *saved_len == meta.len())
  {
    return Ok((0, 0));
  }
  let file = std::fs::File::open(path).map_err(|e| e.to_string())?;
  let input: Box<dyn Read> = if agent == "deepseek-harness" {
    Box::new(decode_dsh_log(file)?)
  } else {
    Box::new(file)
  };
  let mut session = antigravity_session(path).unwrap_or_default().to_string();
  let mut imported = 0;
  let mut updated = 0;
  let mut model = "unknown".to_string();
  let mut latest = HashMap::new();
  let kimi_identity = kimi_wire_identity(path).filter(|_| agent == "kimi-code");
  let mut kimi_occurrences = HashMap::new();
  let mut complete = true;
  for line in BufReader::new(input).lines() {
    let line = line.map_err(|e| e.to_string())?;
    if line.trim().is_empty() {
      continue;
    }
    let Ok(v) = serde_json::from_str::<serde_json::Value>(&line) else {
      complete = false;
      continue;
    };
    let r = match agent {
      "antigravity" => antigravity_record(profile, &session, &v),
      "qoder" => qoder_record(profile, &v),
      "kimi-code" => kimi_identity.and_then(|id| kimi_code_record(profile, id, &v, &mut kimi_occurrences)),
      "codebuddy" | "workbuddy" => buddy_record(profile, agent, &v),
      "deepseek-harness" => {
        if v.get("type").and_then(|x| x.as_str()) == Some("session")
          && let Some(id) = v.get("id").and_then(|x| x.as_str()) {
            session = id.into();
          }
        if session.is_empty() {
          None
        } else {
          deepseek_record(profile, &session, &v)
        }
      }
      "codex" => {
        if let Some(m) = v.pointer("/payload/model").and_then(|x| x.as_str()) {
          model = m.into();
        }
        if v.get("type").and_then(|x| x.as_str()) != Some("token_usage_record") {
          continue;
        }
        let Some(p) = v.get("payload") else {
          continue;
        };
        let Some(session) = p.get("session_id").and_then(|x| x.as_str()) else {
          continue;
        };
        let Some(turn) = p.get("turn_id").and_then(|x| x.as_str()) else {
          continue;
        };
        // Do not treat a cumulative session counter as a per-turn delta.
        let Some(u) = p.get("turn_token_usage") else {
          continue;
        };
        let n = |k: &str| u.get(k).and_then(|x| x.as_i64()).unwrap_or(0).max(0);
        let input = n("input_tokens");
        let output = n("output_tokens");
        let Some(at) = v.get("timestamp").and_then(timestamp) else {
          continue;
        };
        let mut r = record(
          profile,
          "codex",
          session,
          format!("{session}:{turn}"),
          model.clone(),
          at,
          TokenCounts {
            input,
            cached: n("cached_input_tokens"),
            output,
            reasoning: n("reasoning_output_tokens"),
            total: u.get("total_tokens")
            .and_then(|x| x.as_i64())
            .unwrap_or(input + output),
          },
        );
        r.turn_id = Some(turn.into());
        r.response_id = p
          .get("response_id")
          .and_then(|x| x.as_str())
          .map(str::to_string);
        Some(r)
      }
      _ => None,
    };
    if let Some(r) = r.filter(|r| r.total_tokens > 0 && !managed.contains(&r.session_id)) {
      latest.insert(r.run_id.clone(), r);
    }
  }
  let tx = conn
    .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
    .map_err(|e| e.to_string())?;
  for r in latest.values() {
    let (a, b) = upsert_on(&tx, r)?;
    imported += a;
    updated += b;
  }
  // A writer may be appending a partial JSON record: retry that file on the next poll.
  if complete {
    save_file_scan(&tx, profile, &key, &stamp, meta.len())?;
  }
  tx.commit().map_err(|e| e.to_string())?;
  if complete {
    scan_state.insert(key, (stamp, meta.len()));
  }
  Ok((imported, updated))
}

pub(super) fn ccusage_binary(app: &AppHandle) -> Option<PathBuf> {
  let bundled = app
    .path()
    .resource_dir()
    .ok()?
    .join("agent-tools/ccusage.exe");
  if bundled.is_file() {
    return Some(bundled);
  }
  #[cfg(debug_assertions)]
  {
    let dev = Path::new(env!("CARGO_MANIFEST_DIR"))
      .join("../../../node_modules/@ccusage/ccusage-win32-x64/bin/ccusage.exe");
    if dev.is_file() {
      return Some(dev);
    }
  }
  None
}

fn ccusage_report(
  binary: &Path,
  agent: &str,
  period: &str,
) -> Result<(serde_json::Value, bool), &'static str> {
  let mut cmd = Command::new(binary);
  cmd.args([agent, period, "--offline", "--json", "--no-color"]);
  crate::process_support::hide_console(&mut cmd);
  crate::agent_installation::strip_app_secret_env(&mut cmd);
  let out = cmd.output().map_err(|_| "采集器启动失败")?;
  if !out.status.success() {
    return Err("采集器未能读取本地数据");
  }
  let report = serde_json::from_slice(&out.stdout).map_err(|_| "采集器返回的报告格式无法识别")?;
  Ok((report, !out.stderr.is_empty()))
}

fn sync_local_calendar(
  conn: &Connection,
  binary: &Path,
  profile: &str,
  agent: &str,
  total: i64,
  changed: bool,
) -> Result<BTreeMap<String, i64>, String> {
  let cached: Option<(i64, String)> = conn.query_row(
    "SELECT report_total, daily_buckets FROM agent_usage_local_calendars WHERE profile_id=?1 AND agent_id=?2",
    params![profile, agent], |row| Ok((row.get(0)?, row.get(1)?)),
  ).optional().map_err(|error| error.to_string())?;
  let previous = cached
    .as_ref()
    .and_then(|(_, raw)| serde_json::from_str(raw).ok())
    .unwrap_or_default();
  if !changed && cached.is_some_and(|(saved, _)| saved == total) {
    return Ok(previous);
  }
  let Ok((report, false)) = ccusage_report(binary, agent, "daily") else {
    return Ok(previous);
  };
  let Some(days) = report.get("daily").and_then(|rows| rows.as_array()) else {
    return Ok(previous);
  };
  let mut buckets = BTreeMap::new();
  for day in days {
    let Some(date) = day.get("date").and_then(|value| value.as_str()) else {
      continue;
    };
    let Ok(date) = chrono::NaiveDate::parse_from_str(date, "%Y-%m-%d") else {
      continue;
    };
    let Some(tokens) = day
      .get("totalTokens")
      .and_then(|value| value.as_i64())
      .filter(|value| *value >= 0)
    else {
      continue;
    };
    buckets.insert(date.to_string(), tokens);
  }
  // The chart replaces dated rows from the same collector only when the
  // daily and session reports agree. Neither report adds to the other's total.
  if buckets.is_empty() || buckets.values().sum::<i64>() != total {
    return Ok(previous);
  }
  let json = serde_json::to_string(&buckets).map_err(|error| error.to_string())?;
  conn
    .execute(
      "INSERT INTO agent_usage_local_calendars(profile_id, agent_id, report_total, daily_buckets)
     VALUES (?1, ?2, ?3, ?4)
     ON CONFLICT(profile_id, agent_id) DO UPDATE SET
       report_total=excluded.report_total, daily_buckets=excluded.daily_buckets",
      params![profile, agent, total, json],
    )
    .map_err(|error| error.to_string())?;
  Ok(buckets)
}

fn read_cached_local_calendar(
  conn: &Connection,
  profile: &str,
  agent: &str,
) -> Result<BTreeMap<String, i64>, String> {
  let cached: Option<String> = conn
    .query_row(
      "SELECT daily_buckets FROM agent_usage_local_calendars WHERE profile_id=?1 AND agent_id=?2",
      params![profile, agent],
      |row| row.get(0),
    )
    .optional()
    .map_err(|error| error.to_string())?;
  Ok(
    cached
      .and_then(|raw| serde_json::from_str(&raw).ok())
      .unwrap_or_default(),
  )
}

fn import_ccusage_report_on(
  conn: &mut Connection,
  profile: &str,
  agent: &str,
  v: &serde_json::Value,
  skip_sessions: &HashSet<String>,
) -> Result<(i64, i64), String> {
  let rows = v
    .get("sessions")
    .or_else(|| v.get("session"))
    .and_then(|x| x.as_array())
    .ok_or("ccusage 返回了不支持的报告格式")?;
  let tx = conn
    .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
    .map_err(|e| e.to_string())?;
  let mut a = 0;
  let mut b = 0;
  for row in rows {
    let Some(session) = row
      .get("sessionId")
      .or_else(|| row.get("period"))
      .and_then(|x| x.as_str())
    else {
      continue;
    };
    if skip_sessions.contains(session) {
      continue;
    }
    let n = |k: &str| row.get(k).and_then(|x| x.as_i64()).unwrap_or(0).max(0);
    let Some(at) = row
      .pointer("/metadata/lastActivity")
      .or_else(|| row.get("lastActivity"))
      .and_then(timestamp)
    else {
      continue;
    };
    let total = n("totalTokens");
    if total == 0 {
      continue;
    }
    let model = row
      .get("modelsUsed")
      .and_then(|x| x.as_array())
      .map(|xs| {
        xs.iter()
          .filter_map(|x| x.as_str())
          .collect::<Vec<_>>()
          .join(", ")
      })
      .filter(|s| !s.is_empty())
      .unwrap_or("unknown".into());
    let input = n("inputTokens") + n("cacheReadTokens") + n("cacheCreationTokens");
    let reasoning = if agent == "antigravity" {
      // This ccusage report keeps thinking in the total and omits it
      // from visible output. Antigravity's remaining bucket is thinking.
      (total - input - n("outputTokens")).max(0)
    } else {
      n("reasoningOutputTokens")
    };
    let output = n("outputTokens") + if agent == "antigravity" { reasoning } else { 0 };
    let mut r = record(
      profile,
      agent,
      session,
      format!("ccusage:{agent}:session:{session}"),
      model,
      at,
      TokenCounts {
        input,
        cached: n("cacheReadTokens"),
        output,
        reasoning,
        total,
      },
    );
    r.source = "ccusage_snapshot".into();
    let (x, y) = upsert_on(&tx, &r)?;
    a += x;
    b += y;
  }
  tx.commit().map_err(|e| e.to_string())?;
  Ok((a, b))
}

pub fn import_ccusage_report(
  repo: &AgentWorkbenchRepository,
  profile: &str,
  agent: &str,
  v: &serde_json::Value,
  skip_sessions: &HashSet<String>,
) -> Result<(i64, i64), String> {
  let mut conn = repo.open_connection()?;
  import_ccusage_report_on(&mut conn, profile, agent, v, skip_sessions)
}

#[cfg(test)]
fn counted_records(
  repo: &AgentWorkbenchRepository,
  profile: &str,
  agent: &str,
) -> Result<i64, String> {
  let conn = repo.open_connection()?;
  conn.query_row(
    "SELECT count(*) FROM agent_token_accounting WHERE profile_id=?1 AND agent_id=?2 AND total_tokens > 0 AND is_estimated=0",
    params![profile, agent],
    |row| row.get(0),
  ).map_err(|e| e.to_string())
}

fn counted_records_by_agent(
  conn: &Connection,
  profile: &str,
) -> Result<HashMap<String, i64>, String> {
  let mut stmt = conn
    .prepare(
      "SELECT agent_id, count(*)
       FROM agent_token_accounting
       WHERE profile_id=?1 AND total_tokens > 0 AND is_estimated=0
       GROUP BY agent_id",
    )
    .map_err(|e| e.to_string())?;
  let rows = stmt
    .query_map([profile], |row| Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?)))
    .map_err(|e| e.to_string())?;
  let mut counts = HashMap::new();
  for row in rows {
    let (agent, count) = row.map_err(|e| e.to_string())?;
    counts.insert(agent, count);
  }
  Ok(counts)
}

fn minimax_runtime_fingerprint(path: &Path) -> Option<(String, u64)> {
  let main_meta = fs::metadata(path).ok()?;
  if !main_meta.is_file() {
    return None;
  }
  let main_stamp = usage_file_stamp(&main_meta);
  let main_len = main_meta.len();
  let mut wal_os = path.as_os_str().to_os_string();
  wal_os.push("-wal");
  let (wal_stamp, wal_len) = fs::metadata(PathBuf::from(wal_os))
    .ok()
    .filter(|m| m.is_file())
    .map(|m| (usage_file_stamp(&m), m.len()))
    .unwrap_or_default();
  Some((
    format!("{main_stamp}:{main_len}|{wal_stamp}:{wal_len}"),
    main_len.saturating_add(wal_len),
  ))
}

fn import_minimax_on(
  conn: &mut Connection,
  profile: &str,
  path: &Path,
  scan_state: &mut ScanStateMap,
  manual: bool,
  today: chrono::NaiveDate,
) -> Result<(i64, i64), String> {
  let Some((fingerprint, length)) = minimax_runtime_fingerprint(path) else {
    return Err("未找到 MiniMax 本机调用库".into());
  };
  let key = format!("minimax-sqlite-v1:{}", path.display());
  // 日期与指纹随明细原子提交。旧格式没有日期，升级后首次自动补账。
  let day_prefix = format!("{today}/");
  let stamp = format!("{day_prefix}{fingerprint}");
  let previous = scan_state.get(&key);
  let full_scan = manual || !previous.is_some_and(|(saved, _)| saved.starts_with(&day_prefix));
  let since_ts = if full_scan {
    1
  } else {
    if previous.is_some_and(|(saved, len)| saved == &stamp && *len == length) {
      return Ok((0, 0));
    }
    // 同日仅回看最近 60 秒。更早的补录和修正由每日或手动全量对账处理。
    let last_ts: Option<i64> = conn
      .query_row(
        "SELECT MAX(recorded_at) FROM agent_token_records WHERE profile_id=?1 AND agent_id='minimax-code'",
        [profile],
        |row| row.get(0),
      )
      .map_err(|e| e.to_string())?;
    last_ts.map(|ts| ts.saturating_sub(60_000).max(1)).unwrap_or(1)
  };

  let src = Connection::open_with_flags(path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)
    .map_err(|e| e.to_string())?;
  let mut stmt = src
    .prepare(
      "SELECT session_id,turn_id,model,ts,input_tokens,cache_read_tokens,cache_write_tokens,output_tokens,reasoning_tokens,json_extract(raw,'$.totalTokens')
       FROM local_runtime_token_usage WHERE ts>=?1 AND json_valid(raw)",
    )
    .map_err(|e| e.to_string())?;
  let mut rows = stmt.query([since_ts]).map_err(|e| e.to_string())?;
  let tx = conn
    .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
    .map_err(|e| e.to_string())?;
  let mut counts = (0, 0);
  while let Some(row) = rows.next().map_err(|e| e.to_string())? {
    let session: String = row.get(0).map_err(|e| e.to_string())?;
    let turn: String = row.get(1).map_err(|e| e.to_string())?;
    let at: i64 = row.get(3).map_err(|e| e.to_string())?;
    let total = row
      .get::<_, Option<i64>>(9)
      .map_err(|e| e.to_string())?
      .unwrap_or_default();
    if total <= 0 {
      continue;
    }
    let mut r = record(
      profile,
      "minimax-code",
      &session,
      format!("minimax:{session}:{turn}:{at}"),
      row.get(2).map_err(|e| e.to_string())?,
      at,
      TokenCounts {
        input: row.get::<_, i64>(4).map_err(|e| e.to_string())?
          + row.get::<_, i64>(6).map_err(|e| e.to_string())?,
        cached: row.get(5).map_err(|e| e.to_string())?,
        output: row.get(7).map_err(|e| e.to_string())?,
        reasoning: row.get(8).map_err(|e| e.to_string())?,
        total,
      },
    );
    r.turn_id = Some(turn);
    let (a, b) = upsert_on(&tx, &r)?;
    counts.0 += a;
    counts.1 += b;
  }
  save_file_scan(&tx, profile, &key, &stamp, length)?;
  tx.commit().map_err(|e| e.to_string())?;
  scan_state.insert(key, (stamp, length));
  Ok(counts)
}

#[cfg(test)]
fn import_minimax(conn: &mut Connection, profile: &str, path: &Path) -> Result<(i64, i64), String> {
  let mut scan_state = load_scan_state(conn, profile)?;
  import_minimax_on(conn, profile, path, &mut scan_state, false, chrono::Local::now().date_naive())
}

pub fn sync(
  app: &AppHandle,
  repo: &AgentWorkbenchRepository,
  profile: &str,
  refresh_account: bool,
) -> Result<SyncResult, String> {
  let home = installation::env_dir("USERPROFILE").ok_or("无法定位用户数据目录")?;
  let codex_home = installation::codex_home().unwrap_or_else(|| home.join(".codex"));
  let qoder_home = installation::qoder_home().unwrap_or_else(|| home.join(".qoder"));
  let binary = ccusage_binary(app);
  let mut result = SyncResult {
    imported_count: 0,
    updated_count: 0,
    coverage: vec![],
    account_usage: vec![],
    local_daily_usage: BTreeMap::new(),
    synced_at: now_ms(),
  };

  let (need_codex, cached_codex_error) = should_poll_codex(profile, refresh_account);
  let ccusage_agents = ["antigravity", "zcode"];
  let ccusage_cached: Vec<Option<(bool, bool, Option<&'static str>)>> = ccusage_agents
    .iter()
    .map(|agent| cached_ccusage_poll(profile, agent, refresh_account))
    .collect();

  let mut conn = repo.open_connection()?;
  let mut scan_state = load_scan_state(&conn, profile)?;
  let managed_all = managed_sessions_all(&conn, profile)?;
  let empty_managed = HashSet::new();

  let minimax_path = home.join(".minimax/v2/sqlite/runtime-state.sqlite");
  let local_app_data = installation::env_dir("LOCALAPPDATA");

  struct LocalScanSummary {
    agent: &'static str,
    file_count: usize,
    failures: usize,
  }

  let (
    minimax_ok,
    local_summaries,
    partial_logs,
    codebuddy_ide_summary,
    codex_fetch_result,
    ccusage_fetch_results,
  ) = std::thread::scope(|scope| -> Result<_, String> {
    // 外部子进程（Codex app-server、ccusage）与本机日志扫描完全并行执行。
    let codex_handle = need_codex.then(|| scope.spawn(codex_usage::fetch));
    let ccusage_handles: Vec<_> = ccusage_agents
      .iter()
      .enumerate()
      .map(|(idx, &agent)| {
        if ccusage_cached[idx].is_some() {
          return None;
        }
        let bin = binary.as_deref()?;
        Some(scope.spawn(move || ccusage_report(bin, agent, "session")))
      })
      .collect();

    let minimax_ok = match import_minimax_on(
      &mut conn, profile, &minimax_path, &mut scan_state, refresh_account, chrono::Local::now().date_naive(),
    ) {
      Ok((a, b)) => {
        result.imported_count += a;
        result.updated_count += b;
        true
      }
      Err(_) => false,
    };

    let mut partial_logs = HashSet::new();
    let mut local_summaries = Vec::new();
    for (agent, extension, dirs) in [
      (
        "codex",
        "jsonl",
        vec![
          codex_home.join("sessions"),
          codex_home.join("archived_sessions"),
        ],
      ),
      (
        "antigravity",
        "jsonl",
        vec![home.join(".gemini/antigravity/brain")],
      ),
      ("deepseek-harness", "zstd", vec![home.join(".dsh/sessions")]),
      ("qoder", "jsonl", vec![qoder_home.join("projects")]),
      (
        "kimi-code",
        "jsonl",
        installation::kimi_code_home()
          .into_iter()
          .map(|p| p.join("sessions"))
          .collect(),
      ),
      ("codebuddy", "jsonl", vec![home.join(".codebuddy/projects")]),
      (
        "workbuddy",
        "jsonl",
        vec![
          home.join(".workbuddy/projects"),
          home.join(".workbuddy-ai/projects"),
        ],
      ),
    ] {
      let mut files = vec![];
      if agent == "antigravity" {
        for dir in dirs {
          files.extend(collect_antigravity_transcripts(&dir));
        }
      } else {
        for dir in dirs {
          collect_files_recursive(&dir, extension, &mut files);
        }
        if agent == "kimi-code" {
          files.retain(|path| kimi_wire_identity(path).is_some());
        }
      }
      let mut failures = 0;
      let managed = managed_all.get(agent).unwrap_or(&empty_managed);
      for path in &files {
        match scan_jsonl_on(&mut conn, profile, path, agent, managed, &mut scan_state) {
          Ok((a, b)) => {
            result.imported_count += a;
            result.updated_count += b;
          }
          Err(_) => failures += 1,
        }
      }
      if failures > 0 {
        partial_logs.insert(agent);
      }
      local_summaries.push(LocalScanSummary {
        agent,
        file_count: files.len(),
        failures,
      });
    }

    let codebuddy_ide_summary = local_app_data.as_ref().map(|dir| {
      scan_codebuddy_ide_on(
        &mut conn,
        profile,
        &dir.join("CodeBuddyExtension/Data"),
        &mut scan_state,
        &mut result,
      )
    });

    let codex_fetch_result = codex_handle.map(|handle| {
      handle
        .join()
        .unwrap_or_else(|_| Err("Codex 账号采集线程异常中断".into()))
    });
    let ccusage_fetch_results: Vec<_> = ccusage_handles
      .into_iter()
      .map(|handle| {
        handle.map(|h| {
          h.join()
            .unwrap_or_else(|_| Err("本地采集器线程异常中断"))
        })
      })
      .collect();

    Ok((
      minimax_ok,
      local_summaries,
      partial_logs,
      codebuddy_ide_summary,
      codex_fetch_result,
      ccusage_fetch_results,
    ))
  })?;

  // 合并 ccusage 采集结果或冷却期内的本地按日缓存。
  struct CcusageSummary {
    agent: &'static str,
    readable: bool,
    warning: bool,
    detail: &'static str,
  }
  let mut ccusage_summaries = Vec::with_capacity(ccusage_agents.len());
  for (idx, (&agent, fetched)) in ccusage_agents
    .iter()
    .zip(ccusage_fetch_results.into_iter())
    .enumerate()
  {
    let managed = managed_all.get(agent).unwrap_or(&empty_managed);
    if let Some((succeeded, warning, error)) = ccusage_cached[idx] {
      if succeeded && !warning && managed.is_empty() {
        let buckets = read_cached_local_calendar(&conn, profile, agent)?;
        if !buckets.is_empty() {
          result.local_daily_usage.insert(agent.into(), buckets);
        }
      }
      ccusage_summaries.push(CcusageSummary {
        agent,
        readable: succeeded,
        warning,
        detail: if succeeded {
          if warning {
            "部分会话快照无法读取"
          } else {
            "已沿用近期本地会话快照"
          }
        } else {
          error.unwrap_or("采集器未能读取本地数据")
        },
      });
      continue;
    }

    let report = (|| -> Result<(i64, i64, bool), &'static str> {
      let executable = binary.as_deref().ok_or("未找到本地采集器")?;
      let (report, warning) = fetched.ok_or("未找到本地采集器")??;
      let (added, updated) = import_ccusage_report_on(&mut conn, profile, agent, &report, managed)
        .map_err(|_| "用量报告导入失败")?;
      if !warning && managed.is_empty() {
        let total = report
          .pointer("/totals/totalTokens")
          .and_then(|value| value.as_i64())
          .unwrap_or_default();
        if total > 0 {
          let buckets = sync_local_calendar(
            &conn,
            executable,
            profile,
            agent,
            total,
            added + updated > 0,
          )
          .map_err(|_| "本机按日历史保存失败")?;
          if !buckets.is_empty() {
            result.local_daily_usage.insert(agent.into(), buckets);
          }
        }
      }
      Ok((added, updated, warning))
    })();

    let (readable, warning, detail) = match report {
      Ok((added, updated, warning)) => {
        result.imported_count += added;
        result.updated_count += updated;
        record_ccusage_poll_result(profile, agent, true, warning, None);
        (
          true,
          warning,
          if warning {
            "部分会话快照无法读取"
          } else {
            "已检查本地会话快照"
          },
        )
      }
      Err(reason) => {
        record_ccusage_poll_result(profile, agent, false, true, Some(reason));
        (false, true, reason)
      }
    };
    ccusage_summaries.push(CcusageSummary {
      agent,
      readable,
      warning,
      detail,
    });
  }

  let account_error = match codex_fetch_result {
    Some(Ok(snapshot)) => {
      save_account_usage(&conn, profile, &snapshot)?;
      record_codex_poll_result(profile, None);
      None
    }
    Some(Err(error)) => {
      record_codex_poll_result(profile, Some(error.clone()));
      Some(error)
    }
    None => cached_codex_error,
  };

  // 所有写入完成后，单次分组查询一次性获取各工具已计入记录数（替代 11+ 次重复视图全扫）。
  let counts = counted_records_by_agent(&conn, profile)?;
  let count_for = |agent: &str| counts.get(agent).copied().unwrap_or(0);

  let minimax_records = count_for("minimax-code");
  let minimax_status = if minimax_ok {
    "synced"
  } else if minimax_records == 0 && !minimax_path.exists() {
    "unavailable"
  } else {
    "partial"
  };
  result.coverage.push(Coverage {
    agent_id: "minimax-code".into(),
    status: minimax_status.into(),
    records: minimax_records,
    synced_at: now_ms(),
    detail: format!(
      "{} · 已计入 {minimax_records} 条",
      if minimax_status == "synced" {
        "本机调用明细"
      } else {
        "未读取到本机调用库"
      }
    ),
  });

  for summary in local_summaries {
    let records = count_for(summary.agent);
    result.coverage.push(Coverage {
      agent_id: summary.agent.into(),
      status: if summary.failures > 0 {
        "partial"
      } else if records > 0 && summary.file_count > 0 {
        "synced"
      } else if records > 0 {
        "partial"
      } else {
        "unavailable"
      }
      .into(),
      detail: format!(
        "本地日志 {} 个，读取失败 {} 个 · 已计入 {} 条{}",
        summary.file_count,
        summary.failures,
        records,
        match summary.agent {
          "qoder" if records == 0 => " · 未找到有效的原始 Token，积分和上下文占用不计入",
          "kimi-code" if records == 0 => " · 等待原工具记录实际用量事件",
          "kimi-code" => " · 来自原工具的模型用量事件",
          _ => "",
        }
      ),
      records,
      synced_at: result.synced_at,
    });
  }

  if let Some((index_count, failures)) = codebuddy_ide_summary {
    let records = count_for(CODEBUDDY_IDE);
    let status = match (records > 0, failures > 0, index_count == 0) {
      (_, true, _) | (true, false, true) => "partial",
      (true, false, false) => "synced",
      _ => "unavailable",
    };
    result.coverage.push(Coverage {
      agent_id: CODEBUDDY_IDE.into(),
      status: status.into(),
      records,
      synced_at: result.synced_at,
      detail: format!("IDE 会话 {index_count} 个 · 已计入 {records} 条请求 · 读取失败 {failures} 个"),
    });
  }

  for summary in ccusage_summaries {
    let records = count_for(summary.agent);
    let item = result.coverage.iter_mut().find(|c| c.agent_id == summary.agent);
    let status = if summary.warning {
      if records > 0 { "partial" } else { "error" }
    } else if partial_logs.contains(summary.agent) {
      "partial"
    } else if records > 0 {
      "synced"
    } else {
      "unavailable"
    };
    let detail = if summary.readable {
      if result.local_daily_usage.contains_key(summary.agent) {
        format!("{} · 已计入 {records} 条，历史图使用本机按日报表", summary.detail)
      } else {
        format!("{} · 已计入 {records} 条，快照计入累计总量", summary.detail)
      }
    } else {
      format!("{} · 保留 {records} 条已计入记录", summary.detail)
    };
    if let Some(item) = item {
      item.status = status.into();
      item.records = records;
      item.detail.push_str(&format!("；{detail}"));
    } else {
      result.coverage.push(Coverage {
        agent_id: summary.agent.into(),
        status: status.into(),
        detail,
        records,
        synced_at: result.synced_at,
      });
    }
  }

  for &agent_id in AGENT_IDS {
    if result.coverage.iter().any(|c| c.agent_id == agent_id) {
      continue;
    }
    let records = count_for(agent_id);
    result.coverage.push(Coverage {
      agent_id: agent_id.into(),
      status: if records > 0 {
        "partial"
      } else {
        "unavailable"
      }
      .into(),
      detail: if records > 0 {
        format!("已计入 {records} 条已报告用量；原工具历史暂不可读")
      } else {
        match agent_id {
          "trae-work-cn" => "原工具用量管理按积分显示，目前缺少可读取的原始 Token",
          "doubao" => "桌面账户的次数或时长额度缺少可读取的原始 Token",
          _ => "尚无可验证的用量来源",
        }
        .into()
      },
      records,
      synced_at: result.synced_at,
    });
  }

  result.account_usage = account_usage(&conn, profile)?;
  if let Some(codex) = result
    .coverage
    .iter_mut()
    .find(|entry| entry.agent_id == "codex")
  {
    let account = result
      .account_usage
      .iter()
      .find(|entry| entry.agent_id == "codex");
    if let Some(error) = account_error {
      codex.status = if codex.records > 0 || account.is_some() {
        "partial"
      } else {
        "error"
      }
      .into();
      codex.detail.push_str(&format!("；{error}"));
      if account.is_some() {
        codex.detail.push_str("，沿用上次成功读取的账号累计");
      }
    } else if account.is_some() {
      codex
        .detail
        .push_str("；累计采用官方账号数据，本机日志提供独立明细");
    }
  }
  Ok(result)
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn minimax_repeated_turns_are_distinct_and_rescans_are_idempotent() {
    let dir = std::env::temp_dir().join(format!("ph_minimax_{}", Uuid::new_v4()));
    fs::create_dir_all(&dir).unwrap();
    let path = dir.join("source.sqlite");
    Connection::open(&path).unwrap().execute_batch(r#"CREATE TABLE local_runtime_token_usage(
      session_id,turn_id,model,ts,input_tokens,cache_read_tokens,cache_write_tokens,output_tokens,reasoning_tokens,raw);
      INSERT INTO local_runtime_token_usage VALUES
      ('s','t','M4',1,1,2,0,3,0,'{"totalTokens":6}'),
      ('s','t','M4',2,1,2,0,3,0,'{"totalTokens":6}');"#).unwrap();
    let repo = AgentWorkbenchRepository::open(dir.join("test.sqlite")).unwrap();
    let mut conn = repo.open_connection().unwrap();
    assert_eq!(import_minimax(&mut conn,"p",&path).unwrap(), (2,0));
    assert_eq!(import_minimax(&mut conn,"p",&path).unwrap(), (0,0));
    assert_eq!(repo.get_token_stats("p",&Default::default()).unwrap().total_tokens,12);
    assert_eq!(counted_records(&repo,"other","minimax-code").unwrap(),0);
    drop(conn);
    fs::remove_dir_all(dir).unwrap();
  }

  #[test]
  fn codebuddy_ide_imports_requests_once_and_keeps_them_separate_from_cli() {
    let dir = std::env::temp_dir().join(format!("ph_codebuddy_ide_usage_{}", Uuid::new_v4()));
    let root = dir.join("Data");
    let history = root.join("account/CodeBuddyIDE/profile/history");
    let primary = history.join("workspace/session/index.json");
    let copied = history.join("moved-workspace/session/index.json");
    let extension = root.join("account/VSCode/profile/history/workspace/other/index.json");
    let index = serde_json::json!({"requests": [
      {"id":"request-a","startedAt":1796181859433_i64,"usage":{
        "inputTokens":100,"outputTokens":20,"totalTokens":120,"cacheTokens":70,
        "lastTokens":1000,"credit":99,
      }},
      {"id":"request-zero","startedAt":1796181859434_i64,"usage":{
        "inputTokens":0,"outputTokens":0,"totalTokens":0,"lastTokens":900,
      }},
      {"id":"request-invalid","startedAt":1796181859435_i64,"usage":{
        "inputTokens":3,"outputTokens":2,"totalTokens":1000,
      }},
      {"id":"request-b","startedAt":1796543376050_i64,"usage":{
        "inputTokens":17,"outputTokens":3,"totalTokens":20,"cacheTokens":14,
      }},
    ]});
    for path in [&primary, &copied, &extension] {
      fs::create_dir_all(path.parent().unwrap()).unwrap();
      fs::write(path, index.to_string()).unwrap();
    }
    let unreadable = history.join("workspace/unreadable/index.json");
    fs::create_dir_all(unreadable.parent().unwrap()).unwrap();
    fs::write(&unreadable, "{").unwrap();

    let repo = AgentWorkbenchRepository::open(dir.join("test.sqlite3")).unwrap();
    let filter = AgentTokenFilter { agent_id: Some(CODEBUDDY_IDE.into()), ..Default::default() };
    let new_sync = || SyncResult {
      imported_count: 0, updated_count: 0, coverage: vec![], account_usage: vec![],
      local_daily_usage: BTreeMap::new(), synced_at: now_ms(),
    };
    let mut result = new_sync();
    sync_codebuddy_ide(&repo, "p", &root, &mut result).unwrap();
    assert_eq!((result.imported_count, result.updated_count), (2, 0));
    assert_eq!((result.coverage[0].records, result.coverage[0].status.as_str()), (2, "partial"));
    let stats = repo.get_token_stats("p", &filter).unwrap();
    assert_eq!((stats.total_tokens, stats.total_cached_tokens), (140, 84));
    assert_eq!(daily_activity(&repo, "p").unwrap().len(), 2);
    assert_eq!(counted_records(&repo, "p", "codebuddy").unwrap(), 0);
    assert_eq!(counted_records(&repo, "other", CODEBUDDY_IDE).unwrap(), 0);
    assert_eq!(repo.get_token_records("p", &filter, 10, 0).unwrap().len(), 2);

    fs::remove_file(&copied).unwrap();
    fs::write(&unreadable, r#"{"requests":[]}"#).unwrap();
    let mut updated = index;
    updated["requests"][0]["usage"]["inputTokens"] = 111.into();
    updated["requests"][0]["usage"]["totalTokens"] = 131.into();
    fs::write(&primary, updated.to_string()).unwrap();
    let mut result = new_sync();
    sync_codebuddy_ide(&repo, "p", &root, &mut result).unwrap();
    assert_eq!((result.imported_count, result.updated_count), (0, 1));
    assert_eq!(result.coverage[0].status, "synced");
    assert_eq!(repo.get_token_stats("p", &filter).unwrap().total_tokens, 151);

    let mut unchanged = new_sync();
    sync_codebuddy_ide(&repo, "p", &root, &mut unchanged).unwrap();
    assert_eq!((unchanged.imported_count, unchanged.updated_count), (0, 0));
  }

  #[test]
  fn kimi_usage_excludes_context_sizes_and_deduplicates_copied_logs() {
    let dir = std::env::temp_dir().join(format!("ph_kimi_usage_{}", Uuid::new_v4()));
    let repo = AgentWorkbenchRepository::open(dir.join("test.sqlite3")).unwrap();
    let original = dir.join("workspace/session_1/agents/main/wire.jsonl");
    let relocated = dir.join("workspace-moved/session_1/agents/main/wire.jsonl");
    let mut events = [
      serde_json::json!({"type":"token_counting.turn_recorded","time":1795346627343_i64,"tokens":99999}),
      serde_json::json!({"type":"usage.record","time":1795346627343_i64,"model":"kimi","usage":{
        "inputOther":100,"inputCacheRead":40,"inputCacheCreation":20,"output":10,
      }}),
      serde_json::json!({"type":"usage.record","time":1795346627343_i64,"model":"kimi","usage":{
        "inputOther":3,"inputCacheCreation":0,"output":2,
      }}),
    ].map(|event| event.to_string()).join("\n");
    events.push('\n');
    for log in [&original, &relocated] {
      std::fs::create_dir_all(log.parent().unwrap()).unwrap();
      std::fs::write(log, &events).unwrap();
    }
    let scan = |file: &Path| scan_jsonl(&repo, "p", file, "kimi-code", &HashSet::new()).unwrap();
    assert_eq!(scan(&original), (2, 0));
    assert_eq!(scan(&relocated), (0, 0));
    assert_eq!(repo.get_token_stats("p", &Default::default()).unwrap().total_tokens, 175);
  }
  #[test]
  fn agent_workbench_workbuddy_counts_usage_after_moving_the_log() {
    let dir = std::env::temp_dir().join(format!("ph_buddy_usage_{}", Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    let repo = AgentWorkbenchRepository::open(dir.join("test.sqlite3")).unwrap();
    let transcript = dir.join("session.jsonl");
    let first = serde_json::json!({
      "type": "function_call", "sessionId": "session", "id": "event-a", "timestamp": 1795000000000_i64,
      "providerData": {"messageId":"shared", "requestModelName":"Model", "rawUsage":{"completion_thinking_tokens":4}},
      "message":{"usage":{"input_tokens":100,"output_tokens":20,"total_tokens":120,"cache_read_input_tokens":70}}
    });
    let mut second = first.clone();
    second["id"] = "event-b".into();
    second["type"] = "message".into();
    second["message"]["usage"]["total_tokens"] = 130.into();
    second["message"]["usage"]["output_tokens"] = 30.into();
    assert!(buddy_record("p", "codebuddy", &first).is_none());
    std::fs::write(&transcript, format!("{first}\n{first}\n{second}\n")).unwrap();
    assert_eq!(
      scan_jsonl(&repo, "p", &transcript, "workbuddy", &HashSet::new()).unwrap(),
      (2, 0)
    );
    assert_eq!(
      scan_jsonl(&repo, "p", &transcript, "workbuddy", &HashSet::new()).unwrap(),
      (0, 0)
    );
    let moved_log = dir.join("另一台设备的会话.jsonl");
    std::fs::copy(&transcript, &moved_log).unwrap();
    assert_eq!(
      scan_jsonl(&repo, "p", &moved_log, "workbuddy", &HashSet::new()).unwrap(),
      (0, 0)
    );
    let stats = repo.get_token_stats("p", &Default::default()).unwrap();
    assert_eq!(
      (
        stats.total_tokens,
        stats.total_input_tokens,
        stats.total_cached_tokens,
        stats.total_reasoning_tokens
      ),
      (250, 200, 140, 8)
    );
    let activity = daily_activity(&repo, "p").unwrap();
    assert_eq!(activity.len(), 1);
    assert_eq!(activity[0].agent_id, "workbuddy");
    assert_eq!(activity[0].total_tokens, 250);
    let _ = std::fs::remove_dir_all(dir);
  }

  #[test]
  fn account_lifetime_replaces_overlapping_local_usage_and_updates_idempotently() {
    let dir = std::env::temp_dir().join(format!("ph_account_usage_test_{}", Uuid::new_v4()));
    let repo = AgentWorkbenchRepository::open(dir.join("test.sqlite3")).unwrap();
    for (agent, total) in [("codex", 500), ("workbuddy", 80)] {
      let row = record(
        "p",
        agent,
        "session",
        format!("{agent}:turn"),
        "model".into(),
        1,
        TokenCounts {
          input: total - 10,
          cached: 10,
          output: 10,
          reasoning: 0,
          total,
        },
      );
      assert!(repo.insert_token_record(&row).unwrap());
    }
    let filter = AgentTokenFilter::default();
    assert_eq!(
      repo.get_usage_stats("p", &filter).unwrap().total_tokens,
      580
    );
    let conn = repo.open_connection().unwrap();
    let mut snapshot = AccountUsage {
      agent_id: "codex".into(),
      lifetime_tokens: 3040,
      daily_buckets: [("2026-11-21".into(), 50)].into(),
      observed_at: 10,
    };
    save_account_usage(&conn, "p", &snapshot).unwrap();
    save_account_usage(&conn, "p", &snapshot).unwrap();
    assert_eq!(
      repo.get_usage_stats("p", &filter).unwrap().total_tokens,
      3120
    );
    assert_eq!(
      repo
        .get_usage_stats("p", &filter)
        .unwrap()
        .account_source_count,
      1
    );
    assert_eq!(
      repo.get_token_stats("p", &filter).unwrap().total_tokens,
      580
    );
    assert_eq!(
      repo.get_platform_token_stats("p").unwrap()[0].total_tokens,
      3040
    );
    assert_eq!(
      account_usage(&conn, "p").unwrap()[0]
        .daily_buckets
        .values()
        .sum::<i64>(),
      50
    );
    assert!(account_usage(&conn, "another-profile").unwrap().is_empty());

    snapshot.lifetime_tokens = 3075;
    snapshot.observed_at = 11;
    save_account_usage(&conn, "p", &snapshot).unwrap();
    snapshot.lifetime_tokens = 3040;
    snapshot.observed_at = 10;
    save_account_usage(&conn, "p", &snapshot).unwrap();
    assert_eq!(
      repo.get_usage_stats("p", &filter).unwrap().total_tokens,
      3155
    );
    assert_eq!(
      repo.get_token_records("p", &filter, 100, 0).unwrap().len(),
      2
    );
    drop(conn);
    let _ = std::fs::remove_dir_all(dir);
  }

  #[test]
  fn transcript_tokens_are_disjoint_and_timestamped() {
    let r=antigravity_record("p","s",&serde_json::json!({"source":"MODEL","status":"DONE","step_index":7,"created_at":"2026-11-01T00:00:00Z","input_tokens":10,"cache_read_tokens":90,"output_tokens":20})).unwrap();
    assert_eq!(
      (r.input_tokens, r.cached_tokens, r.total_tokens),
      (100, 90, 120)
    );
    assert_eq!(r.recorded_at, 1793491200000);
  }
  #[test]
  fn reconciles_overlapping_sources_and_keeps_unmatched_usage() {
    let dir = std::env::temp_dir().join(format!("ph_usage_test_{}", Uuid::new_v4()));
    let repo = AgentWorkbenchRepository::open(dir.join("test.sqlite3")).unwrap();
    let mut turn = record(
      "p",
      "codex",
      "codex-session",
      "codex-session:turn".into(),
      "model".into(),
      42,
      TokenCounts {
        input: 100,
        cached: 60,
        output: 20,
        reasoning: 0,
        total: 120,
      },
    );
    turn.turn_id = Some("turn".into());
    assert!(repo.insert_token_record(&turn).unwrap());
    for (run_id, turn_id, total) in [
      ("response-in-turn", "turn", 120),
      ("other-response", "older", 50),
    ] {
      let mut entry = turn.clone();
      entry.id = Uuid::new_v4().to_string();
      entry.run_id = run_id.into();
      entry.turn_id = Some(turn_id.into());
      entry.source = "official_export".into();
      entry.total_tokens = total;
      assert!(repo.insert_token_record(&entry).unwrap());
    }
    let mut malformed = record(
      "p",
      "antigravity",
      "logs",
      "antigravity:logs:step:1".into(),
      "model".into(),
      43,
      TokenCounts {
        input: 200,
        cached: 40,
        output: 20,
        reasoning: 0,
        total: 220,
      },
    );
    assert!(repo.insert_token_record(&malformed).unwrap());
    malformed.id = Uuid::new_v4().to_string();
    malformed.run_id = "ccusage:antigravity:session:valid".into();
    malformed.session_id = "valid".into();
    malformed.source = "ccusage_snapshot".into();
    assert!(repo.insert_token_record(&malformed).unwrap());
    let mut incomplete = malformed.clone();
    incomplete.id = Uuid::new_v4().to_string();
    incomplete.run_id = "antigravity:valid:step:1".into();
    incomplete.source = "local_log_import".into();
    incomplete.total_tokens = 100;
    assert!(repo.insert_token_record(&incomplete).unwrap());

    assert_eq!(
      repo
        .get_token_stats("p", &Default::default())
        .unwrap()
        .total_tokens,
      390
    );
    assert_eq!(
      repo
        .get_token_records("p", &Default::default(), 20, 0)
        .unwrap()
        .len(),
      3
    );
    assert_eq!(
      repo
        .get_platform_token_stats("p")
        .unwrap()
        .iter()
        .map(|entry| entry.total_tokens)
        .sum::<i64>(),
      390
    );
    let _ = std::fs::remove_dir_all(dir);
  }

  #[test]
  fn deepseek_uses_the_final_step_usage_once() {
    let event = serde_json::json!({
      "type": "assistant/message", "seq": 8, "time": 1793491200000_i64,
      "data": { "usage": {
        "inputTokens": 10, "cacheReadTokens": 70, "cacheWriteTokens": 20,
        "outputTokens": 5, "totalTokens": 105
      } }
    });
    let entry = deepseek_record("p", "session", &event).unwrap();
    assert_eq!(entry.run_id, "deepseek-harness:session:8");
    assert_eq!(
      (
        entry.input_tokens,
        entry.cached_tokens,
        entry.output_tokens,
        entry.total_tokens
      ),
      (100, 70, 5, 105)
    );
    let mut unrelated = event;
    unrelated["type"] = "request/context".into();
    assert!(deepseek_record("p", "session", &unrelated).is_none());
  }

  #[test]
  fn repeated_snapshot_updates_instead_of_adding() {
    let dir = std::env::temp_dir().join(format!("ph_usage_test_{}", Uuid::new_v4()));
    let repo = AgentWorkbenchRepository::open(dir.join("test.sqlite3")).unwrap();
    let mut r = record(
      "p",
      "zcode",
      "s",
      "ccusage:zcode:s".into(),
      "unknown".into(),
      1,
      TokenCounts {
        input: 100,
        cached: 50,
        output: 20,
        reasoning: 0,
        total: 120,
      },
    );
    assert_eq!(upsert(&repo, &r).unwrap(), (1, 0));
    assert_eq!(upsert(&repo, &r).unwrap(), (0, 0));
    r.total_tokens = 150;
    assert_eq!(upsert(&repo, &r).unwrap(), (0, 1));
    assert_eq!(
      repo
        .get_token_stats("p", &Default::default())
        .unwrap()
        .total_tokens,
      150
    );
    drop(repo);
    let _ = std::fs::remove_dir_all(dir);
  }

  #[test]
  fn antigravity_direct_scanner_finds_all_sessions_and_ignores_non_uuid_dirs() {
    let dir = std::env::temp_dir().join(format!("ph_ag_direct_{}", Uuid::new_v4()));
    let s1 = Uuid::new_v4().to_string();
    let s2 = Uuid::new_v4().to_string();
    let t1 = dir.join(&s1).join(".system_generated/logs/transcript.jsonl");
    let t2 = dir.join(&s2).join("transcript.jsonl");
    let decoy = dir.join("not-a-uuid").join(".system_generated/logs/transcript.jsonl");
    let extra = dir.join(&s1).join("scratch/artifact.jsonl");
    for file in [&t1, &t2, &decoy, &extra] {
      fs::create_dir_all(file.parent().unwrap()).unwrap();
      fs::write(file, "{}\n").unwrap();
    }
    let mut found = collect_antigravity_transcripts(&dir);
    found.sort();
    let mut expected = vec![t1, t2];
    expected.sort();
    assert_eq!(found, expected);
    let _ = fs::remove_dir_all(dir);
  }

  #[test]
  fn minimax_incremental_import_skips_unchanged_and_picks_up_new_rows() {
    let dir = std::env::temp_dir().join(format!("ph_mm_inc_{}", Uuid::new_v4()));
    fs::create_dir_all(&dir).unwrap();
    let src_path = dir.join("runtime-state.sqlite");
    let src = Connection::open(&src_path).unwrap();
    src.execute_batch(
      r#"PRAGMA journal_mode = WAL;
         CREATE TABLE local_runtime_token_usage(
           session_id,turn_id,model,ts,input_tokens,cache_read_tokens,cache_write_tokens,output_tokens,reasoning_tokens,raw
         );
         INSERT INTO local_runtime_token_usage VALUES
           ('s1','t1','M4',100000,10,5,0,15,0,'{"totalTokens":25}');"#,
    ).unwrap();
    let repo = AgentWorkbenchRepository::open(dir.join("test.sqlite3")).unwrap();
    let mut conn = repo.open_connection().unwrap();
    let mut scan_state = load_scan_state(&conn, "p").unwrap();
    let today = chrono::NaiveDate::from_ymd_opt(2026, 12, 25).unwrap();
    assert_eq!(import_minimax_on(&mut conn, "p", &src_path, &mut scan_state, false, today).unwrap(), (1, 0));
    // 文件与 WAL 均未变化时直接命中指纹跳过
    assert_eq!(import_minimax_on(&mut conn, "p", &src_path, &mut scan_state, false, today).unwrap(), (0, 0));
    // 向 WAL 写入新行后，WAL 指纹变化触发增量拉取
    src.execute(
      "INSERT INTO local_runtime_token_usage VALUES ('s1','t2','M4',200000,20,0,0,30,0,'{\"totalTokens\":50}')",
      [],
    ).unwrap();
    assert_eq!(import_minimax_on(&mut conn, "p", &src_path, &mut scan_state, false, today).unwrap(), (1, 0));
    // 超过回看窗口的补录和修正：同日跳过，跨日即使指纹不变也要补齐。
    src.execute_batch(r#"INSERT INTO local_runtime_token_usage VALUES
        ('s1','late','M4',2000,2,0,0,3,0,'{"totalTokens":5}');
      UPDATE local_runtime_token_usage SET output_tokens=16,raw='{"totalTokens":26}' WHERE turn_id='t1';"#).unwrap();
    let scan = |manual, day| {
      let mut conn = repo.open_connection().unwrap();
      let mut state = load_scan_state(&conn, "p").unwrap();
      import_minimax_on(&mut conn, "p", &src_path, &mut state, manual, day).unwrap()
    };
    let next = today.succ_opt().unwrap();
    assert_eq!(scan(false, today), (0, 0));
    assert_eq!(scan(false, next), (1, 1));
    assert_eq!(scan(false, next), (0, 0));
    src.execute_batch(r#"UPDATE local_runtime_token_usage SET output_tokens=17,raw='{"totalTokens":27}' WHERE turn_id='t1';"#).unwrap();
    assert_eq!(scan(false, next), (0, 0));
    assert_eq!(scan(true, next), (0, 1));
    assert_eq!(scan(true, next), (0, 0));
    assert_eq!(repo.get_token_stats("p", &Default::default()).unwrap().total_tokens, 82);
    drop(conn);
    drop(src);
    let _ = fs::remove_dir_all(dir);
  }

  #[test]
  fn grouped_record_counts_match_per_agent_queries() {
    let dir = std::env::temp_dir().join(format!("ph_grouped_cnt_{}", Uuid::new_v4()));
    let repo = AgentWorkbenchRepository::open(dir.join("test.sqlite3")).unwrap();
    for (agent, run_id, total) in [
      ("workbuddy", "wb:1", 100),
      ("workbuddy", "wb:2", 200),
      ("zcode", "ccusage:zcode:session:s1", 300),
      ("codex", "c:1", 0), // total == 0 不计入
    ] {
      let mut r = record(
        "p",
        agent,
        "s1",
        run_id.into(),
        "m".into(),
        10,
        TokenCounts { input: total, cached: 0, output: 0, reasoning: 0, total },
      );
      if agent == "zcode" {
        r.source = "ccusage_snapshot".into();
      }
      assert!(repo.insert_token_record(&r).unwrap());
    }
    let conn = repo.open_connection().unwrap();
    let grouped = counted_records_by_agent(&conn, "p").unwrap();
    for agent in ["workbuddy", "zcode", "codex", "antigravity"] {
      assert_eq!(
        grouped.get(agent).copied().unwrap_or(0),
        counted_records(&repo, "p", agent).unwrap()
      );
    }
    drop(conn);
    let _ = fs::remove_dir_all(dir);
  }

  #[test]
  fn ccusage_cooldown_respects_manual_refresh() {
    let profile = format!("cooldown-test-{}", Uuid::new_v4());
    assert!(cached_ccusage_poll(&profile, "antigravity", false).is_none());
    record_ccusage_poll_result(&profile, "antigravity", true, false, None);
    assert_eq!(
      cached_ccusage_poll(&profile, "antigravity", false),
      Some((true, false, None))
    );
    // 手动刷新必须穿透冷却
    assert!(cached_ccusage_poll(&profile, "antigravity", true).is_none());
  }
}
