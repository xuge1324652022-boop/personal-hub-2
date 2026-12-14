-- TRAE 可用余额快照与明细导入时间
ALTER TABLE agent_trae_credit_exports ADD COLUMN imported_at INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS agent_trae_balance_snapshot (
  profile_id TEXT PRIMARY KEY,
  observed_at INTEGER NOT NULL,
  available_minor INTEGER NOT NULL CHECK(available_minor >= 0),
  source TEXT NOT NULL
);
