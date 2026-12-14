-- 为每个账号记录独立的代理用量。

CREATE TABLE agent_usage_account_totals (
  profile_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  lifetime_tokens INTEGER NOT NULL CHECK (lifetime_tokens >= 0),
  daily_buckets TEXT NOT NULL,
  observed_at INTEGER NOT NULL,
  PRIMARY KEY (profile_id, agent_id)
);

CREATE TABLE agent_usage_local_calendars (
  profile_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  report_total INTEGER NOT NULL CHECK (report_total >= 0),
  daily_buckets TEXT NOT NULL,
  PRIMARY KEY (profile_id, agent_id)
);
