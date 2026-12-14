CREATE TABLE IF NOT EXISTS agent_minimax_grants (
  profile_id TEXT NOT NULL,
  kind INTEGER NOT NULL,
  granted INTEGER NOT NULL,
  expires INTEGER NOT NULL,
  used INTEGER NOT NULL CHECK (used >= 0),
  PRIMARY KEY(profile_id,kind,granted,expires)
);
