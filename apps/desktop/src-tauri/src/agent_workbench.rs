//! 本机 Agent 发现、路径设置、应用启动与用量统计。

use crate::agent_installation as installation;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Manager};
use uuid::Uuid;



#[path = "agent_channels.rs"]
pub mod channels;
#[path = "agent_usage.rs"]
pub mod usage;
#[path = "codex_usage.rs"]
mod codex_usage;
#[path = "deepseek_usage.rs"]
pub mod deepseek_usage;
#[path = "agent_credit_runner.rs"]
mod credit_runner;
#[path = "agent_credits.rs"]
pub mod credits;
const AGENT_DB_FILENAME: &str = "agent-workbench.sqlite3";

const MIGRATIONS: &[(i64, &str, &str)] = &[
  (
    1,
    "0001_initial.sql",
    include_str!("../migrations/agent_workbench/0001_initial.sql"),
  ),
  // 旧版 2、3 仅处理协作消息。保留编号空位，避免旧库重复应用用量迁移。
  (
    4,
    "0004_reconcile_usage.sql",
    include_str!("../migrations/agent_workbench/0004_reconcile_usage.sql"),
  ),
  (
    5,
    "0005_antigravity_usage_precedence.sql",
    include_str!("../migrations/agent_workbench/0005_antigravity_usage_precedence.sql"),
  ),
  (
    6,
    "0006_account_usage.sql",
    include_str!("../migrations/agent_workbench/0006_account_usage.sql"),
  ),
  (
    7,
    "0007_deepseek_billed_days.sql",
    include_str!("../migrations/agent_workbench/0007_deepseek_billed_days.sql"),
  ),
  (8, "0008_agent_credits.sql", include_str!("../migrations/agent_workbench/0008_agent_credits.sql")),
  (9, "0009_trae_credit_exports.sql", include_str!("../migrations/agent_workbench/0009_trae_credit_exports.sql")),
  (10, "0010_credit_balance.sql", include_str!("../migrations/agent_workbench/0010_credit_balance.sql")),
  (11, "0011_minimax.sql", include_str!("../migrations/agent_workbench/0011_minimax.sql")),
  (12, "0012_minimax_balance.sql", include_str!("../migrations/agent_workbench/0012_minimax_balance.sql")),
  (13, "0013_credit_source_time.sql", include_str!("../migrations/agent_workbench/0013_credit_source_time.sql")),
  (14, "0014_usage_query_perf.sql", include_str!("../migrations/agent_workbench/0014_usage_query_perf.sql")),
];

static USAGE_SYNC_LOCK: OnceLock<tokio::sync::Mutex<()>> = OnceLock::new();

type RecordedTurnUsage = (String, Option<String>, i64, i64, i64, i64, i64);

fn now_ms() -> i64 {
  SystemTime::now()
    .duration_since(UNIX_EPOCH)
    .unwrap_or_default()
    .as_millis() as i64
}

// ==========================================
// 数据结构定义
// ==========================================

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AgentInfo {
  pub id: String,
  pub name: String,
  pub description: String,
  pub capability_type: String, // "local_cli" | "launch_shortcut" | "plain_model_api"
  pub connection_status: String, // "installed" | "launch_only" | "not_connected"
  pub executable_path: Option<String>,
  pub icon: Option<String>,
  pub can_chat_directly: bool,
  pub can_launch_app: bool,
  pub can_import_history: bool,
  pub history_source: Option<String>,
  pub status_badge: String,
  pub capability_badge: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AgentTokenRecord {
  pub id: String,
  #[serde(default)]
  pub profile_id: String,
  pub agent_id: String,
  pub session_id: String,
  pub turn_id: Option<String>,
  pub response_id: Option<String>,
  pub run_id: String,
  pub model: String,
  pub input_tokens: i64,
  pub cached_tokens: i64,
  pub output_tokens: i64,
  pub reasoning_tokens: i64,
  pub total_tokens: i64,
  pub is_estimated: bool,
  pub source: String,
  pub recorded_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub struct AgentTokenStats {
  pub total_input_tokens: i64,
  pub total_cached_tokens: i64,
  pub total_output_tokens: i64,
  pub total_reasoning_tokens: i64,
  pub total_tokens: i64,
  pub records_count: i64,
  pub estimated_count: i64,
  pub unknown_usage_count: i64,
  pub account_source_count: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub struct AgentPlatformTokenStats {
  pub agent_id: String,
  pub total_tokens: i64,
  pub input_tokens: i64,
  pub cached_tokens: i64,
  pub output_tokens: i64,
  pub reasoning_tokens: i64,
  pub records_count: i64,
  pub last_recorded_at: Option<i64>,
  pub account_observed_at: Option<i64>,
  pub official_billed_days: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct AgentTokenFilter {
  pub agent_id: Option<String>,
  pub model: Option<String>,
  pub start_date: Option<String>,
  pub end_date: Option<String>,
  pub session_id: Option<String>,
  pub source: Option<String>,
}
// ==========================================
// 辅助定位各 Agent 可执行文件与状态
// ==========================================

pub fn find_codex_executable() -> Option<String> {
  let desktop_bin = installation::env_dir("LOCALAPPDATA")
    .map(|local| local.join("OpenAI/Codex/bin"));
  let path = agent_path_override("codex")
    .or_else(|| installation::env_dir("CODEX_BIN_PATH").filter(|path| path.is_file()))
    .or_else(|| {
      let bin = desktop_bin?;
      let direct = bin.join("codex.exe");
      if direct.is_file() {
        return Some(direct);
      }
      std::fs::read_dir(bin).ok()?.flatten()
        .map(|entry| entry.path().join("codex.exe"))
        .filter(|candidate| candidate.is_file())
        .max_by_key(|candidate| candidate.metadata().and_then(|info| info.modified()).ok())
    })
    .or_else(|| installation::in_path("codex.exe"))
    .or_else(installation::codex_desktop_cli)?;
  Some(path.to_string_lossy().into_owned())
}

pub(crate) const AGENT_IDS: &[&str] = &[
  "codex", "antigravity", "deepseek-harness", "workbuddy", "zcode", "qoder",
  "trae-work-cn", "traecode", "kimi-code", "doubao", "codebuddy",
];

fn overrides_file() -> Option<PathBuf> {
  installation::env_dir("LOCALAPPDATA").map(|p| p.join("Personal Hub").join("agent-paths.json"))
}

fn load_overrides() -> std::collections::HashMap<String, String> {
  let Some(file) = overrides_file() else {
    return Default::default();
  };
  std::fs::read_to_string(file)
    .ok()
    .and_then(|raw| serde_json::from_str::<std::collections::HashMap<String, String>>(&raw).ok())
    .unwrap_or_default()
}

pub fn set_agent_path_override(agent_id: &str, path: Option<&str>) -> Result<(), String> {
  if !AGENT_IDS.contains(&agent_id) {
    return Err("未知的 Agent 工具".into());
  }
  static PATH_WRITE_LOCK: Mutex<()> = Mutex::new(());
  let _guard = PATH_WRITE_LOCK.lock().map_err(|_| "无法保存 Agent 路径")?;
  let file = overrides_file().ok_or("无法定位本地应用目录")?;
  let mut map = load_overrides();
  match path.map(str::trim).filter(|p| !p.is_empty()) {
    Some(p) => {
      if !trusted_agent(agent_id, Path::new(p)) {
        return Err("请选择默认安装目录或系统已注册官方安装路径中与该应用匹配的程序".into());
      }
      map.insert(agent_id.to_string(), p.to_string());
    }
    None => {
      map.remove(agent_id);
    }
  }
  if let Some(dir) = file.parent() {
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
  }
  std::fs::write(
    &file,
    serde_json::to_string_pretty(&map).map_err(|e| e.to_string())?,
  )
  .map_err(|e| e.to_string())
}

type AgentExecutableSpec = (&'static str, &'static [&'static str], &'static [&'static str], Option<&'static str>);

fn agent_executable_spec(id: &str) -> Option<AgentExecutableSpec> {
  match id {
    "codex" => Some(("codex.exe", &[], &[], None)),
    "codebuddy" => Some(("codebuddy.exe", &[], &[], None)),
    "antigravity" => Some(("Antigravity.exe", &[r"antigravity/Antigravity.exe", r"Antigravity/Antigravity.exe"], &["Antigravity"], None)),
    "deepseek-harness" => Some(("DeepSeek Harness.exe", &[r"DeepSeek Harness/DeepSeek Harness.exe"], &["DeepSeek Harness"], None)),
    "workbuddy" => Some(("WorkBuddyAI.exe", &[r"WorkBuddyAI/WorkBuddyAI.exe"], &["WorkBuddy AI", "WorkBuddyAI"], None)),
    "zcode" => Some(("ZCode.exe", &[r"ZCode/ZCode.exe"], &["ZCode"], None)),
    "qoder" => Some(("Qoder.exe", &[r"Qoder/Qoder.exe"], &["Qoder"], None)),
    "trae-work-cn" => Some(("TRAE SOLO CN.exe", &[r"TRAE SOLO CN/TRAE SOLO CN.exe"], &["TraeWork CN", "TRAE SOLO CN", "TRAE Work CN"], None)),
    "traecode" => Some(("Trae.exe", &[r"Trae/Trae.exe"], &["Trae", "TraeCode"], None)),
    "kimi-code" => Some(("Kimi Code.exe", &["Kimi Code/Kimi Code.exe"], &["Kimi Code"], None)),
    "doubao" => Some(("Doubao.exe", &[r"Doubao/Doubao.exe"], &["豆包", "Doubao"], None)),
    "minimax-code" => Some(("MiniMax Code.exe", &[r"MiniMax Code/MiniMax Code.exe"], &["MiniMax Code"], Some("minimax-cn"))),
    _ => None,
  }
}

fn is_non_reparse_file(path: &Path) -> bool {
  let Ok(meta) = std::fs::symlink_metadata(path) else {
    return false;
  };
  if meta.file_type().is_symlink() || !meta.is_file() {
    return false;
  }
  #[cfg(windows)]
  {
    use std::os::windows::fs::MetadataExt;
    if meta.file_attributes() & 0x400 != 0 {
      return false;
    }
  }
  true
}

fn path_in_allowed_roots_or_registered(real: &Path, roots: &[PathBuf], registered: &[PathBuf]) -> bool {
  roots.iter().any(|root| real.starts_with(root))
    || registered.iter().any(|candidate| {
      #[cfg(windows)]
      {
        real.as_os_str().eq_ignore_ascii_case(candidate.as_os_str())
      }
      #[cfg(not(windows))]
      {
        real == candidate
      }
    })
}

fn trusted_agent(id: &str, path: &Path) -> bool {
  let Some((expected, _, names, scheme)) = agent_executable_spec(id) else {
    return false;
  };
  if !path.is_absolute() || path.to_string_lossy().starts_with(['\\', '/']) || !is_non_reparse_file(path) {
    return false;
  }
  let Ok(real) = path.canonicalize() else { return false; };
  if !real.is_file() || !real.file_name().is_some_and(|n| n.eq_ignore_ascii_case(expected)) {
    return false;
  }
  let roots: Vec<PathBuf> = ["ProgramFiles", "ProgramFiles(x86)", "LOCALAPPDATA"]
    .iter()
    .filter_map(|key| installation::env_dir(key).map(|dir| if *key == "LOCALAPPDATA" { dir.join("Programs") } else { dir }))
    .filter_map(|root| root.canonicalize().ok())
    .collect();
  let mut registered: Vec<PathBuf> = installation::registered_executables(expected, names)
    .into_iter()
    .filter(|candidate| is_non_reparse_file(candidate))
    .filter_map(|candidate| candidate.canonicalize().ok())
    .collect();
  if let Some(proto_path) = scheme
    .and_then(|s| installation::protocol_executable(s, expected))
    .filter(|candidate| is_non_reparse_file(candidate))
    .and_then(|candidate| candidate.canonicalize().ok())
  {
    registered.push(proto_path);
  }
  path_in_allowed_roots_or_registered(&real, &roots, &registered)
}

pub(crate) fn resolve_signed_agent_executable(id: &str) -> Result<PathBuf, String> {
  let Some((expected, rels, names, scheme)) = agent_executable_spec(id) else {
    return Err(format!("未知的 Agent 标识：{id}"));
  };
  let candidate = agent_path_override(id)
    .or_else(|| scheme.and_then(|s| installation::protocol_executable(s, expected)))
    .or_else(|| installation::installed(expected, rels, names))
    .ok_or_else(|| format!("未检测到已安装的 {expected}"))?;
  if !trusted_agent(id, &candidate) {
    return Err(format!("应用路径未在受信任安装目录或系统注册表中：{}", candidate.display()));
  }
  #[cfg(windows)]
  if !signed_application(&candidate) {
    return Err("无法验证应用数字签名，请安装官方签名版本".into());
  }
  Ok(candidate)
}

fn agent_path_override(id: &str) -> Option<PathBuf> {
  load_overrides().get(id).map(PathBuf::from).filter(|path| trusted_agent(id, path))
}

fn resolve_agent(id: &str, exe: &str, rels: &[&str], names: &[&str]) -> Option<String> {
  agent_path_override(id)
    .or_else(|| installation::installed(exe, rels, names))
    .map(|path| path.to_string_lossy().into_owned())
}

fn history_dir(path: Option<PathBuf>) -> Option<String> {
  path.filter(|path| path.is_dir()).map(|path| path.to_string_lossy().into_owned())
}

pub fn get_available_agents() -> Vec<AgentInfo> {
  let codex_exe = find_codex_executable();
  let codex_installed = codex_exe.is_some();

  let mut agents = vec![
    AgentInfo {
      id: "codex".to_string(),
      name: "Codex".to_string(),
      description: "OpenAI Codex 代码智能体，支持工作区与完整工具链交互".to_string(),
      capability_type: "local_cli".to_string(),
      connection_status: if codex_installed { "installed".to_string() } else { "not_connected".to_string() },
      executable_path: codex_exe,
      icon: Some("Sparkles".to_string()),
      can_chat_directly: false,
      can_launch_app: installation::codex_desktop_cli().is_some(),
      can_import_history: true,
      history_source: history_dir(installation::codex_home().map(|path| path.join("sessions"))),
      status_badge: if codex_installed { "已检测到 Codex CLI".to_string() } else { "暂未接入".to_string() },
      capability_badge: "本机 CLI".to_string(),
    },
    AgentInfo {
      id: "antigravity".to_string(),
      name: "Antigravity".to_string(),
      description: "Google DeepMind 智能体工作台".to_string(),
      capability_type: "launch_shortcut".to_string(),
      connection_status: "launch_only".to_string(),
      executable_path: resolve_agent("antigravity", "Antigravity.exe", &[r"antigravity/Antigravity.exe", r"Antigravity/Antigravity.exe"], &["Antigravity"]),
      icon: Some("Bot".to_string()),
      can_chat_directly: false,
      can_launch_app: true,
      can_import_history: true,
      history_source: history_dir(installation::env_dir("USERPROFILE").map(|path| path.join(".gemini/antigravity"))),
      status_badge: "仅可启动原应用".to_string(),
      capability_badge: "启动快捷方式".to_string(),
    },
    AgentInfo {
      id: "deepseek-harness".to_string(),
      name: "DeepSeek Harness".to_string(),
      description: "DeepSeek 代码工程与环境套件".to_string(),
      capability_type: "launch_shortcut".to_string(),
      connection_status: "launch_only".to_string(),
      executable_path: resolve_agent("deepseek-harness", "DeepSeek Harness.exe", &[r"DeepSeek Harness/DeepSeek Harness.exe"], &["DeepSeek Harness"]),
      icon: Some("Cpu".to_string()),
      can_chat_directly: false,
      can_launch_app: true,
      can_import_history: false,
      history_source: None,
      status_badge: "仅可启动原应用".to_string(),
      capability_badge: "启动快捷方式".to_string(),
    },
    AgentInfo {
      id: "workbuddy".to_string(),
      name: "WorkBuddy AI".to_string(),
      description: "WorkBuddy 团队协同与开发助手".to_string(),
      capability_type: "launch_shortcut".to_string(),
      connection_status: "launch_only".to_string(),
      executable_path: resolve_agent("workbuddy", "WorkBuddyAI.exe", &[r"WorkBuddyAI/WorkBuddyAI.exe"], &["WorkBuddy AI", "WorkBuddyAI"]),
      icon: Some("Workflow".to_string()),
      can_chat_directly: false,
      can_launch_app: true,
      can_import_history: false,
      history_source: None,
      status_badge: "仅可启动原应用".to_string(),
      capability_badge: "启动快捷方式".to_string(),
    },
    AgentInfo {
      id: "zcode".to_string(),
      name: "ZCode".to_string(),
      description: "智谱 AI 代码工程套件与自主执行环境".to_string(),
      capability_type: "launch_shortcut".to_string(),
      connection_status: "launch_only".to_string(),
      executable_path: resolve_agent("zcode", "ZCode.exe", &[r"ZCode/ZCode.exe"], &["ZCode"]),
      icon: Some("Terminal".to_string()),
      can_chat_directly: false,
      can_launch_app: true,
      can_import_history: true,
      history_source: history_dir(installation::user_data("ZCODE_HOME", ".zcode")),
      status_badge: "仅可启动原应用".to_string(),
      capability_badge: "启动快捷方式".to_string(),
    },
    AgentInfo {
      id: "qoder".to_string(),
      name: "Qoder".to_string(),
      description: "Qoder 智能研发 IDE".to_string(),
      capability_type: "launch_shortcut".to_string(),
      connection_status: "launch_only".to_string(),
      executable_path: resolve_agent("qoder", "Qoder.exe", &[r"Qoder/Qoder.exe"], &["Qoder"]),
      icon: Some("Boxes".to_string()),
      can_chat_directly: false,
      can_launch_app: true,
      can_import_history: false,
      history_source: None,
      status_badge: "仅可启动原应用".to_string(),
      capability_badge: "启动快捷方式".to_string(),
    },
    AgentInfo {
      id: "trae-work-cn".to_string(),
      name: "TRAE Work CN".to_string(),
      description: "字节跳动 TRAE 独立工作区".to_string(),
      capability_type: "launch_shortcut".to_string(),
      connection_status: "launch_only".to_string(),
      executable_path: resolve_agent("trae-work-cn", "TRAE SOLO CN.exe", &[r"TRAE SOLO CN/TRAE SOLO CN.exe"], &["TraeWork CN", "TRAE SOLO CN", "TRAE Work CN"]),
      icon: Some("LayoutDashboard".to_string()),
      can_chat_directly: false,
      can_launch_app: true,
      can_import_history: false,
      history_source: None,
      status_badge: "仅可启动原应用".to_string(),
      capability_badge: "启动快捷方式".to_string(),
    },
    AgentInfo {
      id: "traecode".to_string(),
      name: "TraeCode".to_string(),
      description: "字节跳动 Trae AI 编程环境".to_string(),
      capability_type: "launch_shortcut".to_string(),
      connection_status: "launch_only".to_string(),
      executable_path: resolve_agent("traecode", "Trae.exe", &[r"Trae/Trae.exe"], &["Trae", "TraeCode"]),
      icon: Some("Code2".to_string()),
      can_chat_directly: false,
      can_launch_app: true,
      can_import_history: false,
      history_source: None,
      status_badge: "仅可启动原应用".to_string(),
      capability_badge: "启动快捷方式".to_string(),
    },
    AgentInfo {
      id: "kimi-code".into(),
      name: "Kimi Code".into(),
      description: "月之暗面 Kimi Code 桌面端与本地用量".into(),
      capability_type: "launch_shortcut".into(),
      connection_status: "launch_only".into(),
      executable_path: resolve_agent("kimi-code", "Kimi Code.exe", &["Kimi Code/Kimi Code.exe"], &["Kimi Code"]),
      icon: Some("Terminal".into()),
      can_chat_directly: false,
      can_launch_app: true,
      can_import_history: false,
      history_source: history_dir(installation::kimi_code_home().map(|home| home.join("sessions"))),
      status_badge: "仅可启动原应用".into(),
      capability_badge: "启动快捷方式".into(),
    },
    AgentInfo {
      id: "doubao".to_string(),
      name: "豆包".to_string(),
      description: "字节跳动豆包桌面智能体".to_string(),
      capability_type: "launch_shortcut".to_string(),
      connection_status: "launch_only".to_string(),
      executable_path: resolve_agent("doubao", "Doubao.exe", &[r"Doubao/Doubao.exe"], &["豆包", "Doubao"]),
      icon: Some("MessageSquare".to_string()),
      can_chat_directly: false,
      can_launch_app: true,
      can_import_history: false,
      history_source: None,
      status_badge: "仅可启动原应用".to_string(),
      capability_badge: "启动快捷方式".to_string(),
    },
  ];
  for agent in agents.iter_mut() {
    if agent.capability_type == "launch_shortcut" {
      let installed = agent
        .executable_path
        .as_deref()
        .is_some_and(|path| Path::new(path).is_file());
      agent.executable_path = agent
        .executable_path
        .as_ref()
        .map(|path| path.replace('/', "\\"));
      agent.can_launch_app = installed;
      agent.connection_status = if installed { "launch_only" } else { "not_connected" }.to_string();
      agent.status_badge = if installed {
        "仅可启动原应用"
      } else {
        "未检测到本地程序，可在「路径设置」中指定"
      }
      .to_string();
    }
  }
  channels::decorate_agents(&mut agents);
  agents
}

// ==========================================
// 仓储数据库管理 (AgentWorkbenchRepository)
// ==========================================

#[derive(Clone)]
pub struct AgentWorkbenchRepository {
  db_path: PathBuf,
}

impl AgentWorkbenchRepository {
  pub fn open(db_path: PathBuf) -> Result<Self, String> {
    let repo = Self { db_path };
    let mut conn = repo.open_connection()?;
    Self::run_migrations(&mut conn)?;
    Ok(repo)
  }

  pub fn open_for_app(app: &AppHandle) -> Result<Self, String> {
    Self::open(crate::db_support::workbench_database_path(app, "PH_AGENT_DB_DIR", AGENT_DB_FILENAME)?)
  }

  pub fn open_connection(&self) -> Result<Connection, String> {
    crate::db_support::open_database_connection(&self.db_path, "Agent 工作台", true)
  }

  fn run_migrations(conn: &mut Connection) -> Result<(), String> {
    crate::db_support::apply_recorded_migrations(conn, "_agent_migrations", MIGRATIONS, now_ms)?;

    // 容错补齐字段与索引（向后兼容已有本地库）
    let _ = conn.execute("DROP INDEX IF EXISTS uq_agent_token_records_dedup", []);
    let _ = conn.execute(
      "CREATE UNIQUE INDEX IF NOT EXISTS uq_agent_token_records_canonical ON agent_token_records(profile_id, run_id)",
      [],
    );

    Ok(())
  }

  // --- Token 统计与防重记录 ---

  pub fn insert_token_record(&self, record: &AgentTokenRecord) -> Result<bool, String> {
    let conn = self.open_connection()?;
    let affected = conn.execute(
      "INSERT OR IGNORE INTO agent_token_records (
        id, profile_id, agent_id, session_id, turn_id, response_id, run_id, model,
        input_tokens, cached_tokens, output_tokens, reasoning_tokens, total_tokens,
        is_estimated, source, recorded_at
       ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16)",
      params![
        record.id,
        record.profile_id,
        record.agent_id,
        record.session_id,
        record.turn_id,
        record.response_id,
        record.run_id,
        record.model,
        record.input_tokens,
        record.cached_tokens,
        record.output_tokens,
        record.reasoning_tokens,
        record.total_tokens,
        if record.is_estimated { 1 } else { 0 },
        record.source,
        record.recorded_at
      ],
    ).map_err(|e| format!("记录 Token 失败：{e}"))?;

    Ok(affected > 0)
  }

  pub fn get_token_stats(
    &self,
    profile_id: &str,
    filter: &AgentTokenFilter,
  ) -> Result<AgentTokenStats, String> {
    let conn = self.open_connection()?;
    let relation = if [&filter.model, &filter.session_id, &filter.source]
      .iter().any(|field| field.as_deref().is_some_and(|value| !value.is_empty()))
    {
      "agent_token_accounting"
    } else {
      "agent_token_usage_summary"
    };
    let mut sql = format!("SELECT 
                     coalesce(sum(input_tokens), 0),
                     coalesce(sum(cached_tokens), 0),
                     coalesce(sum(output_tokens), 0),
                     coalesce(sum(reasoning_tokens), 0),
                     coalesce(sum(total_tokens), 0),
                     count(*),
                     coalesce(sum(CASE WHEN is_estimated = 1 THEN 1 ELSE 0 END), 0),
                     coalesce(sum(CASE WHEN total_tokens = 0 THEN 1 ELSE 0 END), 0)
                   FROM {relation} WHERE profile_id = ?1");

    let mut query_params: Vec<rusqlite::types::Value> = vec![profile_id.to_string().into()];

    if let Some(aid) = &filter.agent_id
      && !aid.is_empty() {
        query_params.push(aid.clone().into());
        sql.push_str(&format!(" AND agent_id = ?{}", query_params.len()));
      }
    if let Some(m) = &filter.model
      && !m.is_empty() {
        query_params.push(m.clone().into());
        sql.push_str(&format!(" AND model = ?{}", query_params.len()));
      }
    if let Some(sid) = &filter.session_id
      && !sid.is_empty() {
        query_params.push(sid.clone().into());
        sql.push_str(&format!(" AND session_id = ?{}", query_params.len()));
      }

    let stats = conn
      .query_row(&sql, rusqlite::params_from_iter(query_params), |row| {
        Ok(AgentTokenStats {
          total_input_tokens: row.get(0)?,
          total_cached_tokens: row.get(1)?,
          total_output_tokens: row.get(2)?,
          total_reasoning_tokens: row.get(3)?,
          total_tokens: row.get(4)?,
          records_count: row.get(5)?,
          estimated_count: row.get(6)?,
          unknown_usage_count: row.get(7)?,
          account_source_count: 0,
        })
      })
      .map_err(|e| format!("查询 Token 统计失败：{e}"))?;

    Ok(stats)
  }

  pub fn get_usage_stats(
    &self,
    profile_id: &str,
    filter: &AgentTokenFilter,
  ) -> Result<AgentTokenStats, String> {
    let mut stats = self.get_token_stats(profile_id, filter)?;
    if [&filter.model, &filter.session_id, &filter.start_date, &filter.end_date, &filter.source]
      .iter().any(|field| field.as_deref().is_some_and(|value| !value.is_empty()))
    {
      return Ok(stats);
    }
    let agent = filter.agent_id.as_deref().filter(|id| !id.is_empty());
    let platforms = self.get_platform_token_stats(profile_id)?;
    let mut selected = platforms.iter().filter(|row| agent.is_none_or(|id| id == row.agent_id));
    if selected.clone().any(|row| row.account_observed_at.is_some()) {
      stats.total_tokens = selected.clone().map(|row| row.total_tokens).sum();
      stats.account_source_count = selected.by_ref().filter(|row| row.account_observed_at.is_some()).count() as i64;
    }
    Ok(stats)
  }

  pub fn get_platform_token_stats(
    &self,
    profile_id: &str,
  ) -> Result<Vec<AgentPlatformTokenStats>, String> {
    let conn = self.open_connection()?;
    let mut stmt = conn
      .prepare(
        "SELECT agent_id,
                coalesce(sum(input_tokens), 0),
                coalesce(sum(cached_tokens), 0),
                coalesce(sum(output_tokens), 0),
                coalesce(sum(reasoning_tokens), 0),
                coalesce(sum(total_tokens), 0),
                count(*),
                max(recorded_at),
                count(billed_day)
         FROM agent_token_usage_summary
         WHERE profile_id = ?1
         GROUP BY agent_id
         ORDER BY sum(total_tokens) DESC",
      )
      .map_err(|e| format!("查询各平台 Token 统计失败：{e}"))?;

    let rows = stmt
      .query_map(params![profile_id], |row| {
        Ok(AgentPlatformTokenStats {
          agent_id: row.get(0)?,
          input_tokens: row.get(1)?,
          cached_tokens: row.get(2)?,
          output_tokens: row.get(3)?,
          reasoning_tokens: row.get(4)?,
          total_tokens: row.get(5)?,
          records_count: row.get(6)?,
          last_recorded_at: row.get(7)?,
          account_observed_at: None,
          official_billed_days: row.get(8)?,
        })
      })
      .map_err(|e| format!("解析各平台 Token 统计行失败：{e}"))?;

    let mut result = Vec::new();
    for row in rows {
      result.push(row.map_err(|e| e.to_string())?);
    }
    for account in usage::account_usage(&conn, profile_id)? {
      if let Some(row) = result.iter_mut().find(|row| row.agent_id == account.agent_id) {
        row.total_tokens = account.lifetime_tokens;
        row.account_observed_at = Some(account.observed_at);
      } else {
        result.push(AgentPlatformTokenStats {
          agent_id: account.agent_id,
          total_tokens: account.lifetime_tokens,
          account_observed_at: Some(account.observed_at),
          ..Default::default()
        });
      }
    }
    result.sort_by(|a, b| b.total_tokens.cmp(&a.total_tokens).then_with(|| a.agent_id.cmp(&b.agent_id)));
    Ok(result)
  }

  pub fn get_token_records(
    &self,
    profile_id: &str,
    filter: &AgentTokenFilter,
    limit: i64,
    offset: i64,
  ) -> Result<Vec<AgentTokenRecord>, String> {
    let conn = self.open_connection()?;
    let mut sql = "SELECT id, profile_id, agent_id, session_id, turn_id, response_id, run_id, model,
                          input_tokens, cached_tokens, output_tokens, reasoning_tokens, total_tokens,
                          is_estimated, source, recorded_at
                   FROM agent_token_accounting WHERE profile_id = ?1".to_string();

    let mut query_params: Vec<rusqlite::types::Value> = vec![profile_id.to_string().into()];

    if let Some(aid) = &filter.agent_id
      && !aid.is_empty() {
        query_params.push(aid.clone().into());
        sql.push_str(&format!(" AND agent_id = ?{}", query_params.len()));
      }
    if let Some(m) = &filter.model
      && !m.is_empty() {
        query_params.push(m.clone().into());
        sql.push_str(&format!(" AND model = ?{}", query_params.len()));
      }

    query_params.push(limit.into());
    let limit_idx = query_params.len();
    query_params.push(offset.into());
    let offset_idx = query_params.len();

    sql.push_str(&format!(
      " ORDER BY recorded_at DESC, run_id LIMIT ?{limit_idx} OFFSET ?{offset_idx}"
    ));

    let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
    let rows = stmt
      .query_map(rusqlite::params_from_iter(query_params), |row| {
        Ok(AgentTokenRecord {
          id: row.get(0)?,
          profile_id: row.get(1)?,
          agent_id: row.get(2)?,
          session_id: row.get(3)?,
          turn_id: row.get(4)?,
          response_id: row.get(5)?,
          run_id: row.get(6)?,
          model: row.get(7)?,
          input_tokens: row.get(8)?,
          cached_tokens: row.get(9)?,
          output_tokens: row.get(10)?,
          reasoning_tokens: row.get(11)?,
          total_tokens: row.get(12)?,
          is_estimated: row.get::<_, i64>(13)? == 1,
          source: row.get(14)?,
          recorded_at: row.get(15)?,
        })
      })
      .map_err(|e| e.to_string())?;

    let mut result = Vec::new();
    for row in rows {
      result.push(row.map_err(|e| e.to_string())?);
    }
    Ok(result)
  }

  // --- Codex 历史用量导入 ---

  pub fn import_codex_history(
    &self,
    profile_id: &str,
    custom_dir: Option<&str>,
  ) -> Result<serde_json::Value, String> {
    let root = installation::codex_home().ok_or("无法定位 Codex 会话目录")?.join("sessions");
    let sessions_dir = if let Some(dir) = custom_dir.filter(|d| !d.trim().is_empty()) {
      if dir.starts_with(['\\','/']) { return Err("只允许本地会话目录".into()); }
      let real = Path::new(dir).canonicalize().map_err(|_| "无效目录")?;
      if !real.starts_with(root.canonicalize().map_err(|_| "无效会话目录")?) {
        return Err("只能导入 Codex 会话目录内的文件".into());
      }
      real
    } else { root };

    if !sessions_dir.exists() {
      return Ok(serde_json::json!({
        "importedCount": 0,
        "skippedCount": 0,
        "totalFilesScanned": 0,
        "totalTokens": 0
      }));
    }

    let mut jsonl_files = Vec::new();
    collect_files_recursive(&sessions_dir, "jsonl", &mut jsonl_files);

    let mut imported = 0i64;
    let mut skipped = 0i64;

    for file_path in &jsonl_files {
      if let Ok(file) = std::fs::File::open(file_path) {
        let reader = BufReader::new(file);
        let mut model_name = "gpt-6.1-sol".to_string();
        // 按 turn_id 聚合该文件内所有轮次的最终增量用量
        let mut turns: HashMap<String, RecordedTurnUsage> = HashMap::new();

        let mut read_failed = false;
        for line in reader.lines() {
          let line = match line {
            Ok(line) => line,
            Err(_) => {
              read_failed = true;
              break;
            }
          };
          let trimmed = line.trim();
          if trimmed.is_empty() {
            continue;
          }

          if let Ok(val) = serde_json::from_str::<serde_json::Value>(trimmed) {
            let event_type = val.get("type").and_then(|v| v.as_str()).unwrap_or_default();

            if event_type == "session_meta" {
              if let Some(m) = val
                .get("payload")
                .and_then(|p| p.get("base_instructions"))
                .and_then(|b| b.get("provenance"))
                .and_then(|pr| pr.get("model"))
                .and_then(|m| m.as_str())
              {
                model_name = m.to_string();
              }
            } else if event_type == "token_usage_record"
              && let Some(payload) = val.get("payload") {
                let session_id = payload
                  .get("session_id")
                  .and_then(|v| v.as_str())
                  .unwrap_or("unknown")
                  .to_string();
                let turn_id = payload
                  .get("turn_id")
                  .and_then(|v| v.as_str())
                  .unwrap_or("t0")
                  .to_string();
                let response_id = payload.get("response_id").and_then(|v| v.as_str()).map(|s| s.to_string());

                // 优先取该 turn 的增量用量 turn_token_usage，其次回退使用 usage
                let usage = payload.get("turn_token_usage").or_else(|| payload.get("usage"));
                if let Some(u) = usage {
                  let input_tokens = u.get("input_tokens").and_then(|v| v.as_i64()).unwrap_or(0);
                  let cached_tokens = u.get("cached_input_tokens").and_then(|v| v.as_i64()).unwrap_or(0);
                  let output_tokens = u.get("output_tokens").and_then(|v| v.as_i64()).unwrap_or(0);
                  let reasoning_tokens = u.get("reasoning_output_tokens").and_then(|v| v.as_i64()).unwrap_or(0);
                  let total_tokens = u.get("total_tokens").and_then(|v| v.as_i64()).unwrap_or(input_tokens + output_tokens);

                  turns.insert(
                    turn_id,
                    (session_id, response_id, input_tokens, cached_tokens, output_tokens, reasoning_tokens, total_tokens),
                  );
                }
              }
          }
        }

        if read_failed {
          skipped += 1;
          continue;
        }
        for (turn_id, (session_id, response_id, input_tokens, cached_tokens, output_tokens, reasoning_tokens, total_tokens)) in turns {
          let run_id = format!("{session_id}:{turn_id}");
          let record = AgentTokenRecord {
            id: Uuid::new_v4().to_string(),
            profile_id: profile_id.to_string(),
            agent_id: "codex".to_string(),
            session_id,
            turn_id: Some(turn_id),
            response_id,
            run_id,
            model: model_name.clone(),
            input_tokens,
            cached_tokens,
            output_tokens,
            reasoning_tokens,
            total_tokens,
            is_estimated: false,
            source: "official_export".to_string(),
            recorded_at: now_ms(),
          };

          match self.insert_token_record(&record) {
            Ok(true) => imported += 1,
            Ok(false) => skipped += 1,
            Err(_) => skipped += 1,
          }
        }
      }
    }

    let stats = self.get_token_stats(profile_id, &AgentTokenFilter::default())?;

    Ok(serde_json::json!({
      "importedCount": imported,
      "skippedCount": skipped,
      "totalFilesScanned": jsonl_files.len(),
      "totalTokens": stats.total_tokens
    }))
  }

}
fn collect_files_recursive(dir: &Path, ext: &str, out: &mut Vec<PathBuf>) {
  let mut stack = vec![(dir.to_path_buf(), 0)];
  let mut remaining = 512_u64 * 1024 * 1024;
  let mut visited = 0;
  while let Some((folder, depth)) = stack.pop() {
    let Ok(entries) = std::fs::read_dir(folder) else { continue; };
    for entry in entries.flatten() {
      visited += 1;
      if visited > 20000 { return; }
      let Ok(meta) = entry.metadata() else { continue; };
      if meta.is_symlink() { continue; }
      #[cfg(windows)]
      if std::os::windows::fs::MetadataExt::file_attributes(&meta) & 0x400 != 0 { continue; }
      let path = entry.path();
      if meta.is_dir() && depth < 8 {
        stack.push((path, depth + 1));
      } else if meta.is_file() && path.extension().and_then(|s| s.to_str()) == Some(ext)
        && meta.len() <= remaining.min(64 * 1024 * 1024) {
        remaining -= meta.len();
        out.push(path);
      }
    }
  }
}

#[cfg(windows)]
fn signed_application(path: &Path) -> bool {
  use std::os::windows::ffi::OsStrExt;
  use windows::{core::PCWSTR, Win32::{Foundation::HWND, Security::WinTrust::*}};
  let name: Vec<_> = path.as_os_str().encode_wide().chain(Some(0)).collect();
  let mut file = WINTRUST_FILE_INFO {
    cbStruct: std::mem::size_of::<WINTRUST_FILE_INFO>() as u32,
    pcwszFilePath: PCWSTR(name.as_ptr()), ..Default::default()
  };
  let mut data = WINTRUST_DATA {
    cbStruct: std::mem::size_of::<WINTRUST_DATA>() as u32,
    dwUIChoice: WTD_UI_NONE, dwUnionChoice: WTD_CHOICE_FILE,
    dwProvFlags: WTD_CACHE_ONLY_URL_RETRIEVAL,
    Anonymous: WINTRUST_DATA_0 { pFile: &mut file }, ..Default::default()
  };
  let mut action = WINTRUST_ACTION_GENERIC_VERIFY_V2;
  // Synchronous verification. Both the path buffer and the file descriptor outlive this call.
  unsafe { WinVerifyTrust(HWND::default(), &mut action, (&mut data as *mut WINTRUST_DATA).cast()) == 0 }
}

fn launch_agent_application(agent_id: &str) -> Result<String, String> {
  let (display_name, can_launch) = if agent_id == "minimax-code" {
    ("MiniMax Code".to_string(), true)
  } else {
    let agents = get_available_agents();
    let agent = agents
      .iter()
      .find(|a| a.id == agent_id)
      .ok_or_else(|| format!("未知的 Agent 标识：{agent_id}"))?;
    (agent.name.clone(), agent.can_launch_app)
  };

  #[cfg(target_os = "windows")]
  {
    if !can_launch {
      return Err(format!("该 Agent 暂无可启动的本地应用：{display_name}"));
    }
    if agent_id == "codex" {
      let mut cmd = Command::new("explorer.exe");
      installation::strip_app_secret_env(&mut cmd);
      cmd
        .arg(format!("shell:AppsFolder\\{}!App", installation::CODEX_PACKAGE))
        .spawn()
        .map_err(|e| format!("启动 Codex 应用失败：{e}"))?;
      return Ok("已成功拉起 Codex 应用".to_string());
    }

    let exe_path = resolve_signed_agent_executable(agent_id)?;
    let mut cmd = Command::new(&exe_path);
    installation::strip_app_secret_env(&mut cmd);
    cmd
      .spawn()
      .map_err(|e| format!("启动 {display_name} 失败：{e}"))?;
    return Ok(format!("已启动 {display_name}"));
  }

  #[cfg(not(target_os = "windows"))]
  {
    let _ = (display_name, can_launch);
    Err(format!("该 Agent 暂无可启动的本地路径：{agent_id}"))
  }
}

// ==========================================
// Tauri Commands 暴露
// ==========================================

#[tauri::command]
pub fn agent_workbench_get_agents() -> Vec<AgentInfo> {
  get_available_agents()
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentEnvironment {
  agents: Vec<AgentInfo>,
  collector_path: Option<PathBuf>,
  node_path: Option<PathBuf>,
}

#[tauri::command]
pub async fn agent_workbench_get_environment(app: AppHandle) -> AgentEnvironment {
  AgentEnvironment {
    agents: get_available_agents(),
    collector_path: usage::ccusage_binary(&app),
    node_path: installation::node(),
  }
}

#[tauri::command]
pub fn agent_workbench_set_agent_path(
  agent_id: String,
  path: Option<String>,
) -> Result<Vec<AgentInfo>, String> {
  set_agent_path_override(&agent_id, path.as_deref())?;
  Ok(get_available_agents())
}

#[tauri::command]
pub fn agent_workbench_launch_app(agent_id: String) -> Result<String, String> {
  launch_agent_application(&agent_id)
}

#[tauri::command]
pub async fn agent_workbench_get_token_stats(
  app: AppHandle,
  profile_id: String,
  filter: AgentTokenFilter,
  state: tauri::State<'_, crate::travel_db::TravelSessionState>,
) -> Result<AgentTokenStats, String> {
  let authorized = state
    .require_authorized_profile(&profile_id)
    .await
    .map_err(|reason| format!("账号归属校验失败：{reason}"))?;
  let repo = AgentWorkbenchRepository::open_for_app(&app)?;
  repo.get_usage_stats(&authorized, &filter)
}

#[tauri::command]
pub async fn agent_workbench_get_platform_token_stats(
  app: AppHandle,
  profile_id: String,
  state: tauri::State<'_, crate::travel_db::TravelSessionState>,
) -> Result<Vec<AgentPlatformTokenStats>, String> {
  let authorized = state
    .require_authorized_profile(&profile_id)
    .await
    .map_err(|reason| format!("账号归属校验失败：{reason}"))?;
  let repo = AgentWorkbenchRepository::open_for_app(&app)?;
  repo.get_platform_token_stats(&authorized)
}

#[tauri::command]
pub async fn agent_workbench_get_daily_usage(
  app: AppHandle,
  profile_id: String,
  state: tauri::State<'_, crate::travel_db::TravelSessionState>,
) -> Result<Vec<usage::DailyUsage>, String> {
  let authorized = state
    .require_authorized_profile(&profile_id)
    .await
    .map_err(|reason| format!("账号归属校验失败：{reason}"))?;
  let repo = AgentWorkbenchRepository::open_for_app(&app)?;
  usage::daily_activity(&repo, &authorized)
}

#[tauri::command]
pub async fn agent_workbench_get_token_records(
  app: AppHandle,
  profile_id: String,
  filter: AgentTokenFilter,
  limit: Option<i64>,
  offset: Option<i64>,
  state: tauri::State<'_, crate::travel_db::TravelSessionState>,
) -> Result<Vec<AgentTokenRecord>, String> {
  let authorized = state
    .require_authorized_profile(&profile_id)
    .await
    .map_err(|reason| format!("账号归属校验失败：{reason}"))?;
  let repo = AgentWorkbenchRepository::open_for_app(&app)?;
  repo.get_token_records(
    &authorized,
    &filter,
    limit.unwrap_or(50).clamp(1, 500),
    offset.unwrap_or(0).max(0),
  )
}

#[tauri::command]
pub async fn agent_workbench_import_codex_history(
  app: AppHandle,
  profile_id: String,
  custom_dir: Option<String>,
  state: tauri::State<'_, crate::travel_db::TravelSessionState>,
) -> Result<serde_json::Value, String> {
  let authorized = state
    .require_authorized_profile(&profile_id)
    .await
    .map_err(|reason| format!("账号归属校验失败：{reason}"))?;
  let repo = AgentWorkbenchRepository::open_for_app(&app)?;
  repo.import_codex_history(&authorized, custom_dir.as_deref())
}

#[tauri::command]
pub async fn agent_workbench_sync_usage(
  app: AppHandle,
  profile_id: String,
  refresh_account: Option<bool>,
  state: tauri::State<'_, crate::travel_db::TravelSessionState>,
) -> Result<usage::SyncResult, String> {
  let authorized = state
    .require_authorized_profile(&profile_id)
    .await
    .map_err(|reason| format!("账号归属校验失败：{reason}"))?;
  // 串行化本机用量同步，防止并发扫描争夺 SQLite 写锁或重复拉起外部采集器。
  let lock = USAGE_SYNC_LOCK.get_or_init(|| tokio::sync::Mutex::new(()));
  let _guard = lock.lock().await;
  let refresh = refresh_account.unwrap_or(false);
  let result = tauri::async_runtime::spawn_blocking(move || {
    let repo = AgentWorkbenchRepository::open_for_app(&app)?;
    usage::sync(&app, &repo, &authorized, refresh)
  })
  .await
  .map_err(|e| e.to_string())??;
  Ok(result)
}

#[cfg(test)]
mod tests {
  use super::*;

  fn temp_repo(test_name: &str) -> (AgentWorkbenchRepository, PathBuf) {
    let dir = std::env::temp_dir().join(format!("ph_test_agent_{}_{}", test_name, now_ms()));
    let _ = std::fs::create_dir_all(&dir);
    let db_path = dir.join("test-agent.sqlite3");
    let repo = AgentWorkbenchRepository::open(db_path.clone()).expect("open repo");
    (repo, dir)
  }

  #[test]
  fn usage_migrations_leave_legacy_messages_alone() {
    let mut conn = Connection::open_in_memory().unwrap();
    AgentWorkbenchRepository::run_migrations(&mut conn).unwrap();
    let count = conn.query_row("SELECT count(*) FROM sqlite_master WHERE name IN ('agent_messages','agent_sessions','agent_cloud_sync_settings')", [], |row| row.get::<_, i64>(0)).unwrap();
    assert_eq!(count, 0);
    conn.execute_batch("CREATE TABLE agent_messages(body TEXT); INSERT INTO agent_messages VALUES ('legacy');
      INSERT INTO _agent_migrations VALUES (2,'old',1),(3,'old',1);").unwrap();
    AgentWorkbenchRepository::run_migrations(&mut conn).unwrap();
    let body: String = conn.query_row("SELECT body FROM agent_messages", [], |row| row.get(0)).unwrap();
    assert_eq!(body, "legacy");
  }

  #[test]
  fn test_agents_catalog() {
    let agents = get_available_agents();
    assert_eq!(agents.len(), AGENT_IDS.len());
    let ids: HashSet<_> = agents.iter().map(|a|a.id.as_str()).collect();
    assert_eq!(ids.len(), agents.len(), "每个运行时必须有独立身份");
    assert!(AGENT_IDS.iter().all(|id| ids.contains(id)));

    assert!(agents.iter().all(|agent| !agent.can_chat_directly));
    let trae = agents.iter().find(|a| a.id == "traecode").expect("traecode");
    assert_eq!(trae.capability_type, "launch_shortcut");
    assert_eq!(trae.capability_badge, "启动快捷方式");
    assert!(!trae.can_chat_directly);
    assert_eq!(trae.can_launch_app, trae.executable_path.is_some());
    assert_eq!(
      trae.connection_status,
      if trae.can_launch_app { "launch_only" } else { "not_connected" },
    );
  }

  #[test]
  fn test_token_accounting_and_deduplication() {
    let (repo, dir) = temp_repo("tokens_dedup");
    let profile = "user:test-2";

    let rec = AgentTokenRecord {
      id: "rec-1".to_string(),
      profile_id: profile.to_string(),
      agent_id: "codex".to_string(),
      session_id: "sess-1".to_string(),
      turn_id: Some("turn-1".to_string()),
      response_id: Some("resp-1".to_string()),
      run_id: "run-alpha".to_string(),
      model: "gpt-6.1-sol".to_string(),
      input_tokens: 1000,
      cached_tokens: 500,
      output_tokens: 200,
      reasoning_tokens: 50,
      total_tokens: 1200,
      is_estimated: false,
      source: "actual_tool_output".to_string(),
      recorded_at: now_ms(),
    };

    // 第一次插入：返回 true
    let first = repo.insert_token_record(&rec).expect("insert 1");
    assert!(first);

    // 统计核对
    let stats1 = repo.get_token_stats(profile, &AgentTokenFilter::default()).expect("stats");
    assert_eq!(stats1.total_tokens, 1200);
    assert_eq!(stats1.records_count, 1);

    // 第二次插入同一条：应被权威去重键忽略，返回 false，总量绝不翻倍！
    let second = repo.insert_token_record(&rec).expect("insert 2");
    assert!(!second);

    let stats2 = repo.get_token_stats(profile, &AgentTokenFilter::default()).expect("stats");
    assert_eq!(stats2.total_tokens, 1200, "重复插入绝对不能使总量翻倍");
    assert_eq!(stats2.records_count, 1);

    let _ = std::fs::remove_dir_all(&dir);
  }

  #[test]
  fn test_cross_source_token_deduplication() {
    let (repo, dir) = temp_repo("cross_source_dedup");
    let profile = "user:test-cross-source";

    // 1. 实时产生的用量记录（在工作台对话实际产生）
    let live_rec = AgentTokenRecord {
      id: "live-rec-1".to_string(),
      profile_id: profile.to_string(),
      agent_id: "codex".to_string(),
      session_id: "sess-thread-alpha".to_string(),
      turn_id: Some("turn-1".to_string()),
      response_id: Some("resp_021e873359ea2208016afef820f9b887d0836d7b4c8f438bbe".to_string()),
      run_id: "resp_021e873359ea2208016afef820f9b887d0836d7b4c8f438bbe".to_string(),
      model: "gpt-6.1-sol".to_string(),
      input_tokens: 5000,
      cached_tokens: 2000,
      output_tokens: 400,
      reasoning_tokens: 100,
      total_tokens: 5400,
      is_estimated: false,
      source: "actual_tool_output".to_string(),
      recorded_at: now_ms(),
    };
    let inserted = repo.insert_token_record(&live_rec).expect("insert live");
    assert!(inserted);

    let stats_after_live = repo.get_token_stats(profile, &AgentTokenFilter::default()).expect("stats");
    assert_eq!(stats_after_live.total_tokens, 5400);
    assert_eq!(stats_after_live.records_count, 1);

    // 2. 后续从本地文件或官方导出进行历史导入（包含同一轮对话）
    // 历史导入会带有 source = 'official_export'，但相同 run_id
    let history_rec_same_run = AgentTokenRecord {
      id: "hist-rec-1".to_string(),
      profile_id: profile.to_string(),
      agent_id: "codex".to_string(),
      session_id: "sess-thread-alpha".to_string(),
      turn_id: Some("turn-1".to_string()),
      response_id: Some("resp_021e873359ea2208016afef820f9b887d0836d7b4c8f438bbe".to_string()),
      run_id: "resp_021e873359ea2208016afef820f9b887d0836d7b4c8f438bbe".to_string(),
      model: "gpt-6.1-sol".to_string(),
      input_tokens: 5000,
      cached_tokens: 2000,
      output_tokens: 400,
      reasoning_tokens: 100,
      total_tokens: 5400,
      is_estimated: false,
      source: "official_export".to_string(),
      recorded_at: now_ms(),
    };

    let cross_source_inserted = repo.insert_token_record(&history_rec_same_run).expect("insert history same run");
    assert!(!cross_source_inserted, "跨来源相同 run_id 必须被唯一键拦截，严禁新增！");

    let stats_after_import = repo.get_token_stats(profile, &AgentTokenFilter::default()).expect("stats");
    assert_eq!(stats_after_import.total_tokens, 5400, "跨来源导入后总量必须保持 5400，严禁翻倍！");
    assert_eq!(stats_after_import.records_count, 1, "记录数严格为 1 条");

    let _ = std::fs::remove_dir_all(&dir);
  }

  #[test]
  fn trusted_agent_allows_registered_custom_drive_and_rejects_unregistered() {
    let dir = std::env::temp_dir().join(format!("ph_trust_{}", Uuid::new_v4()));
    let default_root = dir.join("Programs");
    let custom_dir = dir.join("CustomDrive").join("Qoder");
    std::fs::create_dir_all(&default_root).unwrap();
    std::fs::create_dir_all(&custom_dir).unwrap();
    let custom_exe = custom_dir.join("Qoder.exe");
    let decoy_exe = dir.join("Other").join("Qoder.exe");
    std::fs::create_dir_all(decoy_exe.parent().unwrap()).unwrap();
    std::fs::write(&custom_exe, []).unwrap();
    std::fs::write(&decoy_exe, []).unwrap();

    let roots = vec![default_root.canonicalize().unwrap()];
    let registered = vec![custom_exe.canonicalize().unwrap()];
    assert!(path_in_allowed_roots_or_registered(&custom_exe.canonicalize().unwrap(), &roots, &registered));
    assert!(!path_in_allowed_roots_or_registered(&decoy_exe.canonicalize().unwrap(), &roots, &registered));
    assert!(!trusted_agent("qoder", Path::new(r"\\server\share\Qoder.exe")));
    assert!(!trusted_agent("qoder", &decoy_exe));
    assert!(agent_executable_spec("minimax-code").is_some());

    let _ = std::fs::remove_dir_all(&dir);
  }
}
