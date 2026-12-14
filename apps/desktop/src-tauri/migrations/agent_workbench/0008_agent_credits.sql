-- 建立平台代理额度和积分统计的本机存储。

CREATE TABLE agent_trae_credit_events (
  profile_id TEXT NOT NULL,
  id TEXT NOT NULL,
  day TEXT NOT NULL,
  amount_minor INTEGER NOT NULL CHECK(amount_minor >= 0),
  PRIMARY KEY(profile_id, id)
);

CREATE TABLE agent_qoder_credit_snapshot (
  profile_id TEXT PRIMARY KEY,
  observed_at INTEGER NOT NULL,
  data TEXT NOT NULL
);
