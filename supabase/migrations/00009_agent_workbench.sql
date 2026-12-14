-- Personal Hub Database Schema (Supabase PostgreSQL)
-- 00009_agent_workbench.sql
-- Agent 工作台模块：统一 Agent 会话索引、跨设备用量同步与防重审计
-- 安全准则：各平台 API Key、访问令牌、本机绝对路径留在本地安全存储，绝对不上云！

-- 1. Agent 工作台云同步配置表（默认关闭）
CREATE TABLE IF NOT EXISTS public.agent_cloud_sync_settings (
  user_id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  enabled BOOLEAN NOT NULL DEFAULT FALSE,
  sync_transcripts BOOLEAN NOT NULL DEFAULT FALSE,
  last_synced_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.agent_cloud_sync_settings ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Users can manage their own agent cloud sync settings"
  ON public.agent_cloud_sync_settings
  FOR ALL
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

-- 2. Agent 会话索引表（脱敏项目路径，仅保留项目名与会话标识）
CREATE TABLE IF NOT EXISTS public.agent_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  client_session_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  title TEXT NOT NULL,
  project_name TEXT NOT NULL,
  model TEXT,
  external_thread_id TEXT,
  status TEXT NOT NULL DEFAULT 'completed',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_agent_sessions_user_client UNIQUE (user_id, client_session_id)
);

CREATE INDEX IF NOT EXISTS idx_agent_sessions_user_agent
  ON public.agent_sessions(user_id, agent_id, updated_at DESC);

ALTER TABLE public.agent_sessions ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Users can manage their own agent sessions"
  ON public.agent_sessions
  FOR ALL
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

-- 3. Agent Token 统计与用量明细表（基于 run_id 唯一约束严格防重）
CREATE TABLE IF NOT EXISTS public.agent_token_records (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  turn_id TEXT,
  response_id TEXT,
  run_id TEXT NOT NULL,
  model TEXT NOT NULL DEFAULT 'unknown',
  input_tokens BIGINT NOT NULL DEFAULT 0 CHECK (input_tokens >= 0),
  cached_tokens BIGINT NOT NULL DEFAULT 0 CHECK (cached_tokens >= 0),
  output_tokens BIGINT NOT NULL DEFAULT 0 CHECK (output_tokens >= 0),
  reasoning_tokens BIGINT NOT NULL DEFAULT 0 CHECK (reasoning_tokens >= 0),
  total_tokens BIGINT NOT NULL DEFAULT 0 CHECK (total_tokens >= 0),
  is_estimated BOOLEAN NOT NULL DEFAULT FALSE,
  source TEXT NOT NULL DEFAULT 'actual_tool_output',
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_agent_token_records_user_run UNIQUE (user_id, run_id)
);

CREATE INDEX IF NOT EXISTS idx_agent_token_records_user_filter
  ON public.agent_token_records(user_id, agent_id, model, recorded_at DESC);

ALTER TABLE public.agent_token_records ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Users can manage their own agent token records"
  ON public.agent_token_records
  FOR ALL
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

-- 4. 对话正文表（仅在 sync_transcripts=true 时同步，可选开启）
CREATE TABLE IF NOT EXISTS public.agent_messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  session_id TEXT NOT NULL,
  client_message_id TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('user', 'assistant', 'system', 'approval_request')),
  content TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'completed',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_agent_messages_user_client UNIQUE (user_id, session_id, client_message_id)
);

ALTER TABLE public.agent_messages ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Users can manage their own agent messages"
  ON public.agent_messages
  FOR ALL
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);
