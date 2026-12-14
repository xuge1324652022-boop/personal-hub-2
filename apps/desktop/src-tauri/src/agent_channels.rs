//! 为外部 Agent 补充本机 CLI 路径，并解析用量记录。
use super::*;
#[derive(Clone, Debug)]
pub struct Runtime {
  pub id: String,
  pub name: String,
  pub executable: PathBuf,
  pub prefix: Vec<String>,
}

pub fn runtime(id: &str) -> Option<Runtime> {
  let tools = installation::env_dir("LOCALAPPDATA")
    .map(|path| path.join("Personal Hub Agent Tools"));
  let (name, path, prefix) = match id {
    "antigravity" => {
      let path = installation::in_path("agy.exe")
        .or_else(|| installation::env_dir("USERPROFILE")
          .map(|home| home.join(".local/bin/agy.exe")).filter(|path| path.is_file()))
        .or_else(|| tools.as_ref().map(|dir| dir.join("Antigravity/agy.exe"))
          .filter(|path| path.is_file()))?;
      ("Antigravity", path, vec![])
    }
    "qoder" => {
      let path = installation::in_path("qodercli.exe")
        .or_else(|| installation::qoder_home()
          .map(|home| home.join("bin/qodercli/qodercli.exe")).filter(|path| path.is_file()))?;
      ("Qoder", path, vec![])
    }
    "codebuddy" => {
      // CodeBuddy has its own login, independent of the WorkBuddy desktop runtime.
      if let Some(path) = agent_path_override(id).or_else(|| installation::in_path("codebuddy.exe")) {
        ("CodeBuddy CLI", path, vec![])
      } else {
        let entry = [
          tools.map(|dir| dir.join("CodeBuddyCLI")),
          installation::env_dir("APPDATA").map(|dir| dir.join("npm")),
        ]
        .into_iter().flatten()
        .map(|dir| dir.join("node_modules/@tencent-ai/codebuddy-code/bin/codebuddy"))
        .find(|path| path.is_file())?;
        ("CodeBuddy CLI", installation::node()?, vec![entry.to_string_lossy().into_owned()])
      }
    }
    _ => return None,
  };
  Some(Runtime {
    id: id.into(),
    name: name.into(),
    executable: path,
    prefix,
  })
}

pub fn decorate_agents(agents: &mut Vec<AgentInfo>) {
  agents.push(AgentInfo {
    id: "codebuddy".into(),
    name: "CodeBuddy CLI".into(),
    description: "腾讯官方 CLI，使用 CodeBuddy 独立通道".into(),
    capability_type: "local_cli".into(),
    connection_status: "not_connected".into(),
    executable_path: None,
    icon: Some("Terminal".into()),
    can_chat_directly: false,
    can_launch_app: false,
    can_import_history: false,
    history_source: None,
    status_badge: "未检测到 CodeBuddy CLI".into(),
    capability_badge: "本机 CLI".into(),
  });

  for agent in agents.iter_mut() {
    if !agent.can_launch_app && let Some(rt) = runtime(&agent.id) {
        agent.executable_path = rt.prefix.first().cloned()
          .or_else(|| Some(rt.executable.to_string_lossy().into_owned()));
        agent.capability_type = "local_cli".into();
        agent.connection_status = "installed".into();
        agent.status_badge = "已检测到本机 CLI".into();
        agent.capability_badge = "本机 CLI".into();
    }
  }
}

pub fn parse_usage(v: &serde_json::Value, agent: &str) -> Option<(i64, i64, i64, i64, i64)> {
  let u = v.get("usage").or_else(|| v.pointer("/message/usage"))?;
  let n = |keys: &[&str]| {
    keys
      .iter()
      .find_map(|k| u.get(k).and_then(|v| v.as_i64()))
      .unwrap_or(0)
      .max(0)
  };
  let raw_input = n(&["input_tokens", "inputTokens", "inputTokenCount"]);
  let cached = n(&[
    "cached_input_tokens",
    "cache_read_input_tokens",
    "cache_read_tokens",
    "cachedTokens",
    "cachedContentTokenCount",
  ]);
  let output = n(&["output_tokens", "outputTokens", "outputTokenCount"]);
  let reasoning = n(&[
    "reasoning_tokens",
    "thinking_tokens",
    "thinkingTokens",
    "thinkingTokenCount",
  ]);
  // Measured agy v1.5.14: input_tokens and total_tokens exclude cache_read_tokens.
  // Store inclusive input / total consistently with the Codex ledger; reasoning is part of output.
  let input = raw_input + cached + n(&["cache_creation_input_tokens"]);
  let total = n(&["total_tokens", "totalTokens", "totalTokenCount"]);
  let total = if total > 0 {
    total
      + if agent == "antigravity" && u.get("cache_read_tokens").is_some() {
        cached
      } else {
        0
      }
  } else {
    input + output
  };
  (total > 0).then_some((input, cached, output, reasoning, total))
}
