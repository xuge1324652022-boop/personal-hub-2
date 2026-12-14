-- 更新用量对账视图，定义 Antigravity 会话日志与全量快照的覆盖顺序。

DROP VIEW agent_token_accounting;

CREATE VIEW agent_token_accounting AS
WITH antigravity_logs AS (
  SELECT profile_id, session_id, sum(total_tokens) AS total
  FROM agent_token_records
  WHERE agent_id = 'antigravity' AND source = 'local_log_import' AND session_id <> 'logs'
  GROUP BY profile_id, session_id
), antigravity_snapshots AS (
  SELECT snapshot.profile_id, snapshot.session_id
  FROM agent_token_records AS snapshot
  LEFT JOIN antigravity_logs AS logs USING (profile_id, session_id)
  WHERE snapshot.agent_id = 'antigravity' AND snapshot.source = 'ccusage_snapshot'
    AND snapshot.total_tokens > coalesce(logs.total, 0)
)
SELECT usage.*
FROM agent_token_records AS usage
LEFT JOIN antigravity_snapshots AS snapshot
  ON usage.agent_id = 'antigravity'
  AND usage.profile_id = snapshot.profile_id AND usage.session_id = snapshot.session_id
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
-- Use the session snapshot if the transcript misses billed events. Prefer the
-- dated transcript when it covers the same usage or has newer records.
AND NOT (
  usage.agent_id = 'antigravity' AND (
    (usage.source = 'local_log_import' AND snapshot.session_id IS NOT NULL)
    OR (usage.source = 'ccusage_snapshot' AND snapshot.session_id IS NULL)
  )
);
