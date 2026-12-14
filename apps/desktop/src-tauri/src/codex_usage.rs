//! Reads Codex account usage via the installed CLI's documented app-server protocol.
use super::*;
use serde_json::{Value, json};
use std::io::Write;
use std::sync::mpsc;
use std::time::{Duration, Instant};

fn read_response(
  incoming: &mpsc::Receiver<Value>,
  id: i64,
  deadline: Instant,
) -> Result<Value, String> {
  loop {
    let value = incoming
      .recv_timeout(deadline.saturating_duration_since(Instant::now()))
      .map_err(|error| {
        match error {
          mpsc::RecvTimeoutError::Timeout => "Codex 账号接口响应超时",
          mpsc::RecvTimeoutError::Disconnected => "Codex 账号接口已退出",
        }
        .to_string()
      })?;
    if value.get("id").and_then(Value::as_i64) != Some(id) {
      continue;
    }
    if let Some(result) = value.get("result") {
      return Ok(result.clone());
    }
    return Err(
      match value.pointer("/error/code").and_then(Value::as_i64) {
        Some(-32601) => "当前 Codex 版本未提供账号用量接口",
        _ => "Codex 账号用量暂不可读，请检查原客户端登录与网络",
      }
      .into(),
    );
  }
}

pub fn fetch() -> Result<usage::AccountUsage, String> {
  let binary = find_codex_executable().ok_or("未找到 Codex 命令行程序")?;
  let mut cmd = Command::new(binary);
  cmd
    .args(["app-server", "--stdio"])
    .stdin(Stdio::piped())
    .stdout(Stdio::piped())
    .stderr(Stdio::null());
  crate::process_support::hide_console(&mut cmd);
  crate::agent_installation::strip_app_secret_env(&mut cmd);
  let mut child = cmd.spawn().map_err(|_| "无法启动 Codex 用量接口")?;
  let result = (|| {
    let output = child.stdout.take().ok_or("Codex 用量接口缺少输出管道")?;
    let mut input = child.stdin.take().ok_or("Codex 用量接口缺少输入管道")?;
    let (tx, rx) = mpsc::channel();
    std::thread::spawn(move || {
      for line in BufReader::new(output).lines().map_while(Result::ok) {
        if let Ok(response) = serde_json::from_str::<Value>(&line)
          && response.get("id").is_some() && tx.send(response).is_err() {
            break;
          }
      }
    });
    let mut send = |message: Value| {
      writeln!(input, "{message}")
        .and_then(|_| input.flush())
        .map_err(|_| "Codex 用量接口连接已关闭".to_string())
    };
    let deadline = Instant::now() + Duration::from_secs(12);
    send(json!({
      "method": "initialize", "id": 1,
      "params": { "clientInfo": { "name": "personal_hub", "version": env!("CARGO_PKG_VERSION") } }
    }))?;
    read_response(&rx, 1, deadline)?;
    send(json!({"method": "initialized"}))?;
    send(json!({"method": "account/usage/read", "id": 2}))?;
    let value = read_response(&rx, 2, deadline)?;
    parse_usage(value, now_ms())
  })();
  // The process is dedicated to this probe. No shell or running Codex app is stopped.
  if child.try_wait().ok().flatten().is_none() {
    let _ = child.kill();
  }
  let _ = child.wait();
  result
}

fn parse_usage(value: Value, observed_at: i64) -> Result<usage::AccountUsage, String> {
  let lifetime_tokens = value
    .pointer("/summary/lifetimeTokens")
    .and_then(Value::as_i64)
    .filter(|value| *value >= 0)
    .ok_or("Codex 账号未返回历史累计 Token")?;
  let mut daily_buckets = std::collections::BTreeMap::new();
  if let Some(days) = value.get("dailyUsageBuckets").and_then(Value::as_array) {
    for day in days {
      let Some(date) = day.get("startDate").and_then(Value::as_str) else {
        continue;
      };
      let Ok(parsed) = chrono::NaiveDate::parse_from_str(date, "%Y-%m-%d") else {
        continue;
      };
      let Some(tokens) = day
        .get("tokens")
        .and_then(Value::as_i64)
        .filter(|value| *value >= 0)
      else {
        continue;
      };
      daily_buckets.insert(parsed.to_string(), tokens);
    }
  }
  Ok(usage::AccountUsage {
    agent_id: "codex".into(),
    lifetime_tokens,
    daily_buckets,
    observed_at,
  })
}
