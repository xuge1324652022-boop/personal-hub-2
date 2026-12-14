-- Version mismatches are application conflicts. PostgREST 14 retries SQLSTATE
-- 40001 as a transaction serialization failure, even after the version is stale.
-- Keep the existing function signature, access checks and grants.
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
        USING ERRCODE = 'PT409';
    END IF;
    v_next := 1;
  ELSE
    IF v_current <> p_expected_version THEN
      RAISE EXCEPTION 'stale version: expected %, found %', p_expected_version, v_current
        USING ERRCODE = 'PT409';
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
    RAISE EXCEPTION 'stale version: concurrent write won' USING ERRCODE = 'PT409';
  END IF;

  RETURN v_next;
END
$upsert_daily_activity_versioned$;

COMMENT ON FUNCTION public.upsert_daily_activity_versioned(UUID, TEXT, DATE, JSONB, INTEGER, TEXT) IS
  '每日活动版本化 upsert：仅在云端版本等于 expected_version 时写入并 +1，否则返回 HTTP 409。';
