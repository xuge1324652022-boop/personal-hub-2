-- 游戏生涯迁移 0005: 崩溃可恢复的活跃进程追踪心跳记录表
CREATE TABLE IF NOT EXISTS game_process_active_sessions (
    entry_id TEXT PRIMARY KEY REFERENCES game_platform_entries(id) ON DELETE CASCADE,
    profile_id TEXT NOT NULL,
    started_at INTEGER NOT NULL,
    last_heartbeat_at INTEGER NOT NULL,
    executable_path TEXT NOT NULL,
    process_name TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_game_process_active_profile
    ON game_process_active_sessions(profile_id);
