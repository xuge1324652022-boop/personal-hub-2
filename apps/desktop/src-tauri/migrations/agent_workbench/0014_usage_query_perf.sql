-- 为用量对账视图与按账号统计补充覆盖索引，避免每次查询全表扫描 agent_token_records。

CREATE INDEX IF NOT EXISTS idx_agent_token_records_agent_source_session
  ON agent_token_records(agent_id, source, profile_id, session_id, total_tokens);

CREATE INDEX IF NOT EXISTS idx_agent_token_records_profile_recorded
  ON agent_token_records(profile_id, agent_id, recorded_at);

ANALYZE agent_token_records;
