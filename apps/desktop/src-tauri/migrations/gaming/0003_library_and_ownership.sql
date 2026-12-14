-- 建立游戏库与归属信息的存储关系。

CREATE TABLE game_entry_library_meta (
  entry_id TEXT PRIMARY KEY NOT NULL REFERENCES game_platform_entries(id) ON DELETE CASCADE,
  ownership_status TEXT NOT NULL DEFAULT 'manual_added' CHECK (
    ownership_status IN ('owned', 'subscription', 'installed_only', 'played_only', 'manual_added')
  ),
  library_source TEXT NOT NULL DEFAULT 'manual',
  cover_url TEXT,
  playtime_known INTEGER NOT NULL DEFAULT 1 CHECK (playtime_known IN (0, 1)),
  last_synced_at INTEGER CHECK (last_synced_at > 0)
) STRICT;

INSERT OR IGNORE INTO game_entry_library_meta (
  entry_id,
  ownership_status,
  library_source,
  cover_url,
  playtime_known,
  last_synced_at
)
SELECT
  e.id,
  CASE
    WHEN e.preferred_source = 'manual' THEN 'manual_added'
    ELSE 'played_only'
  END,
  e.preferred_source,
  NULL,
  CASE
    WHEN EXISTS (SELECT 1 FROM playtime_snapshots s WHERE s.entry_id = e.id) THEN 1
    ELSE 0
  END,
  NULL
FROM game_platform_entries e;
