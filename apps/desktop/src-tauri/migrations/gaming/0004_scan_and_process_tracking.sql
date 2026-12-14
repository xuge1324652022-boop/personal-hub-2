-- 持久化已安装游戏扫描与进程追踪使用的状态。

ALTER TABLE game_entry_library_meta ADD COLUMN install_dir TEXT;
ALTER TABLE game_entry_library_meta ADD COLUMN executable_path TEXT;

CREATE TABLE game_process_tracking_configs (
  entry_id TEXT PRIMARY KEY NOT NULL REFERENCES game_platform_entries(id) ON DELETE CASCADE,
  enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
  process_name TEXT NOT NULL,
  executable_path TEXT,
  created_at INTEGER NOT NULL CHECK (created_at > 0),
  updated_at INTEGER NOT NULL CHECK (updated_at > 0)
) STRICT;
