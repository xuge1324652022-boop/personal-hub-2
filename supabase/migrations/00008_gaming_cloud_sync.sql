-- Personal Hub Database Schema (Supabase PostgreSQL)
-- 00008_gaming_cloud_sync.sql
-- 游戏生涯模块：游戏库跨设备云同步、累计时长恢复、分类保留与平台绑定状态
-- 安全准则：平台 API Key (如 Steam Web API Key, OpenXBL Key) 严禁上传云端，仅留存本机安全存储！

-- 1. 游戏生涯云同步用户配置表
CREATE TABLE IF NOT EXISTS public.gaming_cloud_sync_settings (
  user_id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  enabled BOOLEAN NOT NULL DEFAULT FALSE,
  last_synced_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.gaming_cloud_sync_settings ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Users can manage their own gaming cloud sync settings"
  ON public.gaming_cloud_sync_settings
  FOR ALL
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

-- 2. 平台公开账号绑定记录 (仅同步公开外部 ID 如 SteamID，严禁存储任何 API Key 密钥)
CREATE TABLE IF NOT EXISTS public.gaming_connected_accounts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  platform_id TEXT NOT NULL,
  external_id TEXT NOT NULL,
  disconnected_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_gaming_connected_accounts UNIQUE (user_id, platform_id, external_id)
);

ALTER TABLE public.gaming_connected_accounts ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Users can manage their own gaming connected accounts"
  ON public.gaming_connected_accounts
  FOR ALL
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

-- 3. 游戏库条目与累计时长快照云端表 (跨设备恢复核心表)
CREATE TABLE IF NOT EXISTS public.gaming_library_entries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  platform_id TEXT NOT NULL,
  external_game_id TEXT NOT NULL,
  game_title TEXT NOT NULL,
  ownership_status TEXT NOT NULL DEFAULT 'manual_added' CHECK (
    ownership_status IN ('owned', 'subscription', 'installed_only', 'played_only', 'manual_added')
  ),
  library_source TEXT NOT NULL DEFAULT 'manual',
  cover_url TEXT,
  playtime_known BOOLEAN NOT NULL DEFAULT TRUE,
  lifetime_seconds BIGINT NOT NULL DEFAULT 0 CHECK (lifetime_seconds >= 0),
  recent_14d_seconds BIGINT CHECK (recent_14d_seconds IS NULL OR recent_14d_seconds >= 0),
  last_played_at BIGINT CHECK (last_played_at IS NULL OR last_played_at > 0),
  category TEXT NOT NULL DEFAULT 'game' CHECK (category IN ('game', 'software', 'unclassified')),
  excluded BOOLEAN NOT NULL DEFAULT FALSE,
  install_dir TEXT,
  executable_path TEXT,
  last_synced_at BIGINT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_gaming_library_entry UNIQUE (user_id, platform_id, external_game_id)
);

ALTER TABLE public.gaming_library_entries ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Users can manage their own gaming library entries"
  ON public.gaming_library_entries
  FOR ALL
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

CREATE INDEX IF NOT EXISTS idx_gaming_library_entries_user_platform
  ON public.gaming_library_entries (user_id, platform_id);

CREATE INDEX IF NOT EXISTS idx_gaming_library_entries_user_category
  ON public.gaming_library_entries (user_id, category, excluded);

-- 4. 游玩会话记录云端表 (用于多端跨设备同步游玩会话历史)
CREATE TABLE IF NOT EXISTS public.gaming_play_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  platform_id TEXT NOT NULL,
  external_game_id TEXT NOT NULL,
  source TEXT NOT NULL,
  source_session_id TEXT NOT NULL,
  started_at BIGINT NOT NULL CHECK (started_at > 0),
  ended_at BIGINT NOT NULL CHECK (ended_at > started_at),
  duration_seconds BIGINT NOT NULL CHECK (duration_seconds > 0 AND duration_seconds <= ended_at - started_at),
  precision TEXT NOT NULL DEFAULT 'confirmed_play' CHECK (
    precision IN ('process_runtime', 'confirmed_play', 'user_reported')
  ),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_gaming_play_sessions UNIQUE (user_id, platform_id, external_game_id, source, source_session_id)
);

ALTER TABLE public.gaming_play_sessions ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Users can manage their own gaming play sessions"
  ON public.gaming_play_sessions
  FOR ALL
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

CREATE INDEX IF NOT EXISTS idx_gaming_play_sessions_user_entry
  ON public.gaming_play_sessions (user_id, platform_id, external_game_id);
