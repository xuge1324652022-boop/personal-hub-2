-- 创建游戏生涯的基础本机表和索引。

CREATE TABLE game_platforms (
  id TEXT PRIMARY KEY NOT NULL,
  display_name TEXT NOT NULL
) STRICT;

INSERT INTO game_platforms VALUES
  ('steam', 'Steam'), ('playstation', 'PlayStation'), ('xbox', 'Xbox'),
  ('nintendo', 'Nintendo'), ('epic', 'Epic Games'), ('gog', 'GOG'),
  ('ubisoft', 'Ubisoft Connect'), ('ea', 'EA app'), ('battlenet', 'Battle.net'),
  ('riot', 'Riot Games'), ('heybox', '小黑盒'), ('android', 'Android'),
  ('ios', 'iOS / iPadOS'), ('windows', 'Windows PC'), ('other', '其他');

CREATE TABLE game_accounts (
  id TEXT PRIMARY KEY NOT NULL,
  profile_id TEXT NOT NULL,
  platform_id TEXT NOT NULL REFERENCES game_platforms(id),
  external_id TEXT NOT NULL,
  disconnected_at INTEGER,
  UNIQUE (profile_id, platform_id, external_id),
  UNIQUE (id, profile_id)
) STRICT;

CREATE TABLE games (
  id TEXT PRIMARY KEY NOT NULL,
  profile_id TEXT NOT NULL,
  title TEXT NOT NULL CHECK (length(trim(title)) > 0),
  UNIQUE (id, profile_id)
) STRICT;

CREATE TABLE game_categories (
  game_id TEXT PRIMARY KEY NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  category TEXT NOT NULL CHECK (category IN ('game', 'software', 'unclassified')),
  excluded INTEGER NOT NULL DEFAULT 0 CHECK (excluded IN (0, 1))
) STRICT;

CREATE TABLE game_aliases (
  game_id TEXT NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  alias TEXT NOT NULL,
  PRIMARY KEY (game_id, alias)
) STRICT;

CREATE TABLE game_platform_entries (
  id TEXT PRIMARY KEY NOT NULL,
  profile_id TEXT NOT NULL,
  account_id TEXT NOT NULL,
  game_id TEXT NOT NULL,
  external_game_id TEXT NOT NULL,
  preferred_source TEXT NOT NULL,
  FOREIGN KEY (account_id, profile_id) REFERENCES game_accounts(id, profile_id) ON DELETE CASCADE,
  FOREIGN KEY (game_id, profile_id) REFERENCES games(id, profile_id) ON DELETE CASCADE,
  UNIQUE (account_id, external_game_id)
) STRICT;

CREATE TABLE playtime_snapshots (
  entry_id TEXT NOT NULL REFERENCES game_platform_entries(id) ON DELETE CASCADE,
  source TEXT NOT NULL,
  observed_at INTEGER NOT NULL CHECK (observed_at > 0),
  lifetime_seconds INTEGER NOT NULL CHECK (lifetime_seconds >= 0),
  recent_14d_seconds INTEGER CHECK (recent_14d_seconds >= 0),
  last_played_at INTEGER CHECK (last_played_at > 0),
  original_unit TEXT NOT NULL CHECK (original_unit IN ('seconds', 'minutes')),
  precision TEXT NOT NULL CHECK (precision IN ('platform_reported', 'user_reported')),
  PRIMARY KEY (entry_id, source, observed_at)
) STRICT;

CREATE TABLE play_sessions (
  entry_id TEXT NOT NULL REFERENCES game_platform_entries(id) ON DELETE CASCADE,
  source TEXT NOT NULL,
  source_session_id TEXT NOT NULL,
  started_at INTEGER NOT NULL CHECK (started_at > 0),
  ended_at INTEGER NOT NULL CHECK (ended_at > started_at),
  duration_seconds INTEGER NOT NULL CHECK (
    duration_seconds > 0 AND duration_seconds <= ended_at - started_at
  ),
  precision TEXT NOT NULL CHECK (precision IN ('process_runtime', 'confirmed_play', 'user_reported')),
  PRIMARY KEY (entry_id, source, source_session_id)
) STRICT;

CREATE INDEX play_sessions_by_start ON play_sessions(started_at);

CREATE TABLE sync_jobs (
  id TEXT PRIMARY KEY NOT NULL,
  account_id TEXT NOT NULL REFERENCES game_accounts(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL CHECK (created_at > 0),
  status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'succeeded', 'failed')),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  next_attempt_at INTEGER,
  error_code TEXT
) STRICT;
