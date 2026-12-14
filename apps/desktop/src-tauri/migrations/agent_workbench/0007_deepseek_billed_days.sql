-- 记录 DeepSeek 已计费日期，用于按日对账。

CREATE TABLE agent_usage_deepseek_billed_days (
  profile_id TEXT NOT NULL,
  day TEXT NOT NULL,
  account_fingerprint TEXT NOT NULL,
  cached_tokens INTEGER NOT NULL CHECK (cached_tokens >= 0),
  fresh_tokens INTEGER NOT NULL CHECK (fresh_tokens >= 0),
  output_tokens INTEGER NOT NULL CHECK (output_tokens >= 0),
  total_tokens INTEGER NOT NULL CHECK (total_tokens = cached_tokens + fresh_tokens + output_tokens),
  PRIMARY KEY (profile_id, day)
);

CREATE VIEW agent_token_usage_summary AS
WITH deepseek_local AS (
  SELECT profile_id, date(recorded_at / 1000, 'unixepoch', '+8 hours') AS day,
         sum(total_tokens) AS total_tokens
  FROM agent_token_accounting
  WHERE agent_id = 'deepseek-harness' AND is_estimated = 0
  GROUP BY profile_id, day
), reconciled AS (
  SELECT official.*
  FROM agent_usage_deepseek_billed_days AS official
  LEFT JOIN deepseek_local AS local USING (profile_id, day)
  WHERE official.total_tokens >= coalesce(local.total_tokens, 0)
)
SELECT a.profile_id, a.agent_id, a.session_id, a.model, a.input_tokens, a.cached_tokens,
       a.output_tokens, a.reasoning_tokens, a.total_tokens, a.is_estimated, a.source,
       a.recorded_at, NULL AS billed_day
FROM agent_token_accounting AS a
WHERE a.agent_id <> 'deepseek-harness' OR NOT EXISTS (
  SELECT 1 FROM reconciled AS bill
  WHERE bill.profile_id = a.profile_id
    AND bill.day = date(a.recorded_at / 1000, 'unixepoch', '+8 hours')
)
UNION ALL
SELECT profile_id, 'deepseek-harness', NULL, 'unknown', cached_tokens + fresh_tokens,
       cached_tokens, output_tokens, 0, total_tokens, 0, 'official_billed_day',
       unixepoch(day || 'T12:00:00+08:00') * 1000, day
FROM reconciled;
