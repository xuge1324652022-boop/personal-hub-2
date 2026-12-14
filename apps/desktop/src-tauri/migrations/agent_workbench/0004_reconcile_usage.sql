-- 建立会话来源索引和对账视图，避免 Codex 官方导出与本地用量重复计入。

CREATE INDEX IF NOT EXISTS idx_agent_token_records_session_source
  ON agent_token_records(profile_id, agent_id, session_id, source, turn_id);

CREATE VIEW agent_token_accounting AS
SELECT usage.*
FROM agent_token_records AS usage
WHERE NOT (
  usage.agent_id = 'codex' AND usage.source = 'official_export' AND usage.turn_id IS NOT NULL
  AND EXISTS (
    SELECT 1 FROM agent_token_records AS turn
    WHERE turn.profile_id = usage.profile_id AND turn.agent_id = usage.agent_id
      AND turn.session_id = usage.session_id AND turn.turn_id = usage.turn_id
      AND turn.source IN ('local_log_import', 'actual_tool_output')
      AND turn.total_tokens > 0 AND turn.is_estimated = 0
  )
)
-- Older Antigravity imports used the literal parent directory "logs" as the
-- session ID. Those colliding step keys cannot be attributed to any session.
AND NOT (
  usage.agent_id = 'antigravity' AND usage.source = 'local_log_import'
  AND usage.session_id = 'logs'
)
AND NOT (
  usage.source = 'ccusage_snapshot'
  AND EXISTS (
    SELECT 1 FROM agent_token_records AS entry
    WHERE entry.profile_id = usage.profile_id AND entry.agent_id = usage.agent_id
      AND entry.session_id = usage.session_id AND entry.source = 'local_log_import'
      AND entry.total_tokens > 0
  )
);
