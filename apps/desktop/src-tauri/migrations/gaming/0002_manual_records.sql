-- 为手动游戏记录补充本机存储结构。

CREATE TABLE manual_playtime_logs (
  id TEXT PRIMARY KEY NOT NULL,
  entry_id TEXT NOT NULL REFERENCES game_platform_entries(id) ON DELETE CASCADE,
  played_date TEXT NOT NULL CHECK (length(played_date) = 10),
  duration_seconds INTEGER NOT NULL CHECK (duration_seconds > 0),
  original_unit TEXT NOT NULL CHECK (original_unit IN ('seconds', 'minutes')),
  has_explicit_time_range INTEGER NOT NULL DEFAULT 0 CHECK (has_explicit_time_range IN (0, 1)),
  source_session_id TEXT,
  note TEXT,
  created_at INTEGER NOT NULL CHECK (created_at > 0)
) STRICT;

CREATE INDEX manual_playtime_logs_by_entry
  ON manual_playtime_logs(entry_id, played_date DESC, created_at DESC);
