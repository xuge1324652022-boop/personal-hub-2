-- 仅初始化外部 Agent 的本地用量记录。
CREATE TABLE IF NOT EXISTS agent_token_records (
  id TEXT PRIMARY KEY NOT NULL,
  profile_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  turn_id TEXT,
  response_id TEXT,
  run_id TEXT NOT NULL,
  model TEXT NOT NULL DEFAULT 'unknown',
  input_tokens INTEGER NOT NULL DEFAULT 0,
  cached_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  reasoning_tokens INTEGER NOT NULL DEFAULT 0,
  total_tokens INTEGER NOT NULL DEFAULT 0,
  is_estimated INTEGER NOT NULL DEFAULT 0,
  source TEXT NOT NULL DEFAULT 'actual_tool_output',
  recorded_at INTEGER NOT NULL
);

-- 权威去重唯一键：跨来源唯一约束，同一 Profile 与权威 run_id 绝对不重复入库
CREATE UNIQUE INDEX IF NOT EXISTS uq_agent_token_records_canonical
  ON agent_token_records(profile_id, run_id);

CREATE INDEX IF NOT EXISTS idx_agent_token_records_filter
  ON agent_token_records(profile_id, agent_id, model, recorded_at DESC);
