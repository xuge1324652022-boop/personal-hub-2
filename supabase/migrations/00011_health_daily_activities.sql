-- Personal Hub Database Schema (Supabase PostgreSQL)
-- 00011_health_daily_activities.sql
--
-- M4 健康模块「每日活动」向前迁移：
--   * 00005_health_module.sql 建表时遗漏了 daily_activities，导致每日活动只存本机；
--   * 本迁移只做向前补建，不修改既有运动/睡眠/恢复/体重/习惯表；
--   * 身份规则：手工录入 = (user_id, 'manual', date)；设备导入 = (user_id, source, date)。
--     同一天的不同来源各自独立，互不覆盖；upsert 使用该三元组做幂等写入。
--   * 账户隔离沿用既有 RLS 规范（auth.uid() = user_id）。
--   * 2026-12-03：确认本迁移在隔离/生产项目均未部署，故把跨设备同步所需的
--     version / device_id、删除墓碑表和版本化 RPC 一并合并进本文件；
--     若已有环境部署了旧版 00011，请继续执行 00012_health_daily_activities_sync.sql 演进。
--
-- 同步语义：
--   * (user_id, source, record_date) 是身份；version 是云端乐观锁基线；
--   * deleted_daily_activities 是服务端删除状态，避免 A 设备删除后 B 设备旧缓存复活；
--   * upsert_daily_activity_versioned 只在云端版本等于 expected_version 时写入并 +1。

CREATE TABLE IF NOT EXISTS public.daily_activities (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  source TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('suunto_mcp', 'manual')),
  external_id TEXT,
  record_date DATE NOT NULL,
  steps INT CHECK (steps IS NULL OR (steps >= 0 AND steps <= 200000)),
  calories_kcal NUMERIC(10, 2) CHECK (calories_kcal IS NULL OR calories_kcal >= 0),
  active_energy_joules NUMERIC(14, 2) CHECK (active_energy_joules IS NULL OR active_energy_joules >= 0),
  steps_goal INT CHECK (steps_goal IS NULL OR (steps_goal >= 0 AND steps_goal <= 200000)),
  calories_goal_kcal NUMERIC(10, 2) CHECK (calories_goal_kcal IS NULL OR calories_goal_kcal >= 0),
  commute_minutes NUMERIC(8, 2) CHECK (commute_minutes IS NULL OR (commute_minutes >= 0 AND commute_minutes <= 1440)),
  commute_distance_km NUMERIC(10, 2) CHECK (commute_distance_km IS NULL OR (commute_distance_km >= 0 AND commute_distance_km <= 1000)),
  notes TEXT,
  raw_metrics JSONB,
  synced_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  version INTEGER NOT NULL DEFAULT 1,
  device_id TEXT,
  CONSTRAINT daily_activities_identity_key UNIQUE (user_id, source, record_date),
  CONSTRAINT daily_activities_version_nonnegative CHECK (version >= 0)
);

CREATE INDEX IF NOT EXISTS daily_activities_user_date_idx
  ON public.daily_activities(user_id, record_date DESC);

-- 供客户端 keyset 分页稳定读取超过 400 条记录
CREATE INDEX IF NOT EXISTS daily_activities_user_id_id_idx
  ON public.daily_activities(user_id, id);

ALTER TABLE public.daily_activities ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.daily_activities FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users can manage own daily activities" ON public.daily_activities;
CREATE POLICY "Users can manage own daily activities"
  ON public.daily_activities FOR ALL
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

-- 服务端删除状态：只有成功写入墓碑后，其它设备才能确认该身份键已被删除
CREATE TABLE IF NOT EXISTS public.deleted_daily_activities (
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  source TEXT NOT NULL CHECK (source IN ('suunto_mcp', 'manual')),
  record_date DATE NOT NULL,
  deleted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  device_id TEXT,
  PRIMARY KEY (user_id, source, record_date)
);

ALTER TABLE public.deleted_daily_activities ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.deleted_daily_activities FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users can manage own daily activity deletions" ON public.deleted_daily_activities;
CREATE POLICY "Users can manage own daily activity deletions"
  ON public.deleted_daily_activities FOR ALL
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

COMMENT ON TABLE public.daily_activities IS
  '每日活动（步数/热量/通勤）。身份唯一键 (user_id, source, record_date)，手工与设备来源同日并存。';
COMMENT ON TABLE public.deleted_daily_activities IS
  '每日活动删除墓碑，身份键 (user_id, source, record_date)；重新录入时由版本化 upsert 清除。';
COMMENT ON COLUMN public.daily_activities.version IS
  '乐观锁版本：服务端 RPC 校验 expected_version 后写入 version+1。';
COMMENT ON COLUMN public.daily_activities.device_id IS
  '最后写入设备标识，仅用于冲突排查，不参与身份唯一键。';

-- 原子版本比对 + 写入。客户端拿到回执版本才推进本地基线；冲突时整行保留待同步。
CREATE OR REPLACE FUNCTION public.upsert_daily_activity_versioned(
  p_user_id UUID,
  p_source TEXT,
  p_record_date DATE,
  p_row JSONB,
  p_expected_version INTEGER,
  p_device_id TEXT
) RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $upsert_daily_activity_versioned$
DECLARE
  v_current INTEGER;
  v_next INTEGER;
  v_updated INTEGER;
BEGIN
  IF auth.uid() IS DISTINCT FROM p_user_id THEN
    RAISE EXCEPTION 'daily activity write is not authorized for this account'
      USING ERRCODE = '42501';
  END IF;

  IF p_source NOT IN ('manual', 'suunto_mcp') THEN
    RAISE EXCEPTION 'unsupported daily activity source: %', p_source USING ERRCODE = '22023';
  END IF;

  IF p_expected_version IS NULL OR p_expected_version < 0 THEN
    RAISE EXCEPTION 'invalid expected version' USING ERRCODE = '22023';
  END IF;

  SELECT version INTO v_current
  FROM public.daily_activities
  WHERE user_id = p_user_id
    AND source = p_source
    AND record_date = p_record_date
  FOR UPDATE;

  IF v_current IS NULL THEN
    IF p_expected_version <> 0 THEN
      RAISE EXCEPTION 'stale version: expected %, found no row', p_expected_version
        USING ERRCODE = '40001';
    END IF;
    v_next := 1;
  ELSE
    IF v_current <> p_expected_version THEN
      RAISE EXCEPTION 'stale version: expected %, found %', p_expected_version, v_current
        USING ERRCODE = '40001';
    END IF;
    v_next := v_current + 1;
  END IF;

  INSERT INTO public.daily_activities (
    id, user_id, source, external_id, record_date,
    steps, calories_kcal, active_energy_joules,
    steps_goal, calories_goal_kcal, commute_minutes, commute_distance_km,
    notes, raw_metrics, synced_at, created_at, updated_at,
    version, device_id
  ) VALUES (
    (p_row->>'id')::UUID,
    p_user_id,
    p_source,
    p_row->>'external_id',
    p_record_date,
    (p_row->>'steps')::INTEGER,
    (p_row->>'calories_kcal')::NUMERIC,
    (p_row->>'active_energy_joules')::NUMERIC,
    (p_row->>'steps_goal')::INTEGER,
    (p_row->>'calories_goal_kcal')::NUMERIC,
    (p_row->>'commute_minutes')::NUMERIC,
    (p_row->>'commute_distance_km')::NUMERIC,
    p_row->>'notes',
    NULLIF(p_row->'raw_metrics', 'null'::JSONB),
    (p_row->>'synced_at')::TIMESTAMPTZ,
    COALESCE((p_row->>'created_at')::TIMESTAMPTZ, NOW()),
    NOW(),
    v_next,
    p_device_id
  )
  ON CONFLICT (user_id, source, record_date) DO UPDATE SET
    external_id = EXCLUDED.external_id,
    steps = EXCLUDED.steps,
    calories_kcal = EXCLUDED.calories_kcal,
    active_energy_joules = EXCLUDED.active_energy_joules,
    steps_goal = EXCLUDED.steps_goal,
    calories_goal_kcal = EXCLUDED.calories_goal_kcal,
    commute_minutes = EXCLUDED.commute_minutes,
    commute_distance_km = EXCLUDED.commute_distance_km,
    notes = EXCLUDED.notes,
    raw_metrics = EXCLUDED.raw_metrics,
    synced_at = EXCLUDED.synced_at,
    updated_at = NOW(),
    version = EXCLUDED.version,
    device_id = EXCLUDED.device_id
  WHERE public.daily_activities.version = p_expected_version;

  GET DIAGNOSTICS v_updated = ROW_COUNT;
  IF v_updated = 0 THEN
    RAISE EXCEPTION 'stale version: concurrent write won' USING ERRCODE = '40001';
  END IF;

  RETURN v_next;
END
$upsert_daily_activity_versioned$;

REVOKE ALL ON FUNCTION public.upsert_daily_activity_versioned(UUID, TEXT, DATE, JSONB, INTEGER, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.upsert_daily_activity_versioned(UUID, TEXT, DATE, JSONB, INTEGER, TEXT) TO authenticated;

COMMENT ON FUNCTION public.upsert_daily_activity_versioned(UUID, TEXT, DATE, JSONB, INTEGER, TEXT) IS
  '每日活动版本化 upsert：仅在云端版本等于 expected_version 时写入并 +1，否则返回 40001 冲突。';
