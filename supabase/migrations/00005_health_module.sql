-- Personal Hub Database Schema (Supabase PostgreSQL)
-- 00005_health_module.sql
-- M4 个人健康与运动模块：运动记录、睡眠记录、恢复指标、体重记录、习惯打卡与自动化健康摘要开关

-- 1. 运动记录表 (兼容 Suunto MCP 同步与手动补录)
CREATE TABLE IF NOT EXISTS public.workout_records (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  source TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('suunto_mcp', 'manual')),
  external_id TEXT,
  sport_type TEXT NOT NULL DEFAULT 'running' CHECK (
    sport_type IN ('running', 'trail_running', 'treadmill', 'cycling', 'swimming', 'walking', 'strength', 'other')
  ),
  raw_sport_name TEXT,
  title TEXT NOT NULL,
  started_at TIMESTAMPTZ NOT NULL,
  local_date DATE NOT NULL,
  duration_sec NUMERIC(10, 2) NOT NULL CHECK (duration_sec >= 0),
  distance_meters NUMERIC(12, 2) CHECK (distance_meters IS NULL OR distance_meters >= 0),
  avg_pace_sec_per_km NUMERIC(8, 2) CHECK (avg_pace_sec_per_km IS NULL OR avg_pace_sec_per_km > 0),
  avg_hr_bpm INT CHECK (avg_hr_bpm IS NULL OR (avg_hr_bpm BETWEEN 20 AND 260)),
  max_hr_bpm INT CHECK (max_hr_bpm IS NULL OR (max_hr_bpm BETWEEN 20 AND 260)),
  calories_kcal NUMERIC(10, 2) CHECK (calories_kcal IS NULL OR calories_kcal >= 0),
  ascent_meters NUMERIC(10, 2) CHECK (ascent_meters IS NULL OR ascent_meters >= 0),
  training_load NUMERIC(10, 2),
  notes TEXT,
  raw_metrics JSONB,
  synced_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS workout_records_external_dedup_idx
  ON public.workout_records(user_id, source, external_id);

CREATE INDEX IF NOT EXISTS workout_records_user_date_idx
  ON public.workout_records(user_id, local_date DESC);

-- 2. 睡眠记录表 (兼容 Suunto MCP 真实可读睡眠字段与手动补录)
CREATE TABLE IF NOT EXISTS public.sleep_records (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  source TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('suunto_mcp', 'manual')),
  external_id TEXT,
  record_date DATE NOT NULL,
  bedtime TIMESTAMPTZ,
  wake_time TIMESTAMPTZ,
  duration_minutes INT CHECK (duration_minutes IS NULL OR (duration_minutes BETWEEN 0 AND 1440)),
  deep_sleep_minutes INT CHECK (deep_sleep_minutes IS NULL OR (deep_sleep_minutes BETWEEN 0 AND 1440)),
  rem_sleep_minutes INT CHECK (rem_sleep_minutes IS NULL OR (rem_sleep_minutes BETWEEN 0 AND 1440)),
  light_sleep_minutes INT CHECK (light_sleep_minutes IS NULL OR (light_sleep_minutes BETWEEN 0 AND 1440)),
  awake_minutes INT CHECK (awake_minutes IS NULL OR (awake_minutes BETWEEN 0 AND 1440)),
  sleep_score NUMERIC(5, 2) CHECK (sleep_score IS NULL OR (sleep_score BETWEEN 0 AND 100)),
  avg_hr_bpm NUMERIC(5, 2) CHECK (avg_hr_bpm IS NULL OR (avg_hr_bpm BETWEEN 20 AND 240)),
  hrv_ms NUMERIC(6, 2) CHECK (hrv_ms IS NULL OR (hrv_ms BETWEEN 0 AND 400)),
  recovery_score NUMERIC(5, 2) CHECK (recovery_score IS NULL OR (recovery_score BETWEEN 0 AND 100)),
  quality INT CHECK (quality IS NULL OR (quality BETWEEN 1 AND 5)),
  notes TEXT,
  raw_metrics JSONB,
  synced_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS sleep_records_external_dedup_idx
  ON public.sleep_records(user_id, source, external_id);

CREATE INDEX IF NOT EXISTS sleep_records_user_date_idx
  ON public.sleep_records(user_id, record_date DESC);

-- 3. 恢复与日常状态快照表 (Suunto MCP 恢复/资源/HRV/步数)
CREATE TABLE IF NOT EXISTS public.recovery_records (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  source TEXT NOT NULL DEFAULT 'suunto_mcp' CHECK (source IN ('suunto_mcp', 'manual')),
  external_id TEXT,
  record_date DATE NOT NULL,
  recovery_score NUMERIC(5, 2) CHECK (recovery_score IS NULL OR (recovery_score BETWEEN 0 AND 100)),
  resources_percent NUMERIC(5, 2) CHECK (resources_percent IS NULL OR (resources_percent BETWEEN 0 AND 100)),
  resting_hr_bpm NUMERIC(5, 2) CHECK (resting_hr_bpm IS NULL OR (resting_hr_bpm BETWEEN 20 AND 220)),
  hrv_ms NUMERIC(6, 2) CHECK (hrv_ms IS NULL OR (hrv_ms BETWEEN 0 AND 400)),
  steps INT CHECK (steps IS NULL OR steps >= 0),
  atl NUMERIC(8, 2),
  ctl NUMERIC(8, 2),
  tsb NUMERIC(8, 2),
  readiness_label TEXT,
  raw_metrics JSONB,
  synced_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS recovery_records_user_source_date_idx
  ON public.recovery_records(user_id, source, record_date);

-- 4. 体重记录表 (手动录入)
CREATE TABLE IF NOT EXISTS public.weight_records (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  measured_at TIMESTAMPTZ NOT NULL,
  local_date DATE NOT NULL,
  weight_kg NUMERIC(5, 2) NOT NULL CHECK (weight_kg BETWEEN 20 AND 300),
  body_fat_percent NUMERIC(5, 2) CHECK (body_fat_percent IS NULL OR (body_fat_percent BETWEEN 1 AND 80)),
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS weight_records_user_date_idx
  ON public.weight_records(user_id, measured_at DESC);

-- 5. 习惯定义与每日打卡日志表
CREATE TABLE IF NOT EXISTS public.habit_definitions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'custom' CHECK (
    category IN ('sleep', 'exercise', 'nutrition', 'mindfulness', 'study', 'custom')
  ),
  target_per_week INT NOT NULL DEFAULT 7 CHECK (target_per_week BETWEEN 1 AND 7),
  unit_label TEXT,
  archived BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.habit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  habit_id UUID NOT NULL REFERENCES public.habit_definitions(id) ON DELETE CASCADE,
  log_date DATE NOT NULL,
  completed BOOLEAN NOT NULL DEFAULT TRUE,
  value NUMERIC(10, 2) CHECK (value IS NULL OR value >= 0),
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS habit_logs_unique_day_idx
  ON public.habit_logs(user_id, habit_id, log_date);

-- 6. 自动化每日摘要隐私选入开关（默认严格关闭）
ALTER TABLE public.automation_rules
  ADD COLUMN IF NOT EXISTS include_health_summary BOOLEAN NOT NULL DEFAULT FALSE;

-- 7. 启用严格行级安全策略 (RLS)
ALTER TABLE public.workout_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sleep_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.recovery_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.weight_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.habit_definitions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.habit_logs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users can manage own workout records" ON public.workout_records;
CREATE POLICY "Users can manage own workout records"
  ON public.workout_records FOR ALL
  USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can manage own sleep records" ON public.sleep_records;
CREATE POLICY "Users can manage own sleep records"
  ON public.sleep_records FOR ALL
  USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can manage own recovery records" ON public.recovery_records;
CREATE POLICY "Users can manage own recovery records"
  ON public.recovery_records FOR ALL
  USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can manage own weight records" ON public.weight_records;
CREATE POLICY "Users can manage own weight records"
  ON public.weight_records FOR ALL
  USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can manage own habit definitions" ON public.habit_definitions;
CREATE POLICY "Users can manage own habit definitions"
  ON public.habit_definitions FOR ALL
  USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can manage own habit logs" ON public.habit_logs;
CREATE POLICY "Users can manage own habit logs"
  ON public.habit_logs FOR ALL
  USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);
