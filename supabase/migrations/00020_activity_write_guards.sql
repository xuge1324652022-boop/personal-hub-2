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
SET search_path = public, pg_temp
AS $upsert_daily_activity_versioned$
DECLARE
  v_current INTEGER;
  v_next INTEGER;
  v_updated INTEGER;
BEGIN
  IF auth.uid() IS NULL OR auth.uid() IS DISTINCT FROM p_user_id THEN
    RAISE EXCEPTION 'daily activity write is not authorized for this account'
      USING ERRCODE = '42501';
  END IF;

  IF p_source NOT IN ('manual', 'suunto_mcp') THEN
    RAISE EXCEPTION 'unsupported daily activity source: %', p_source USING ERRCODE = '22023';
  END IF;

  IF p_expected_version IS NULL OR p_expected_version < 0 THEN
    RAISE EXCEPTION 'invalid expected version' USING ERRCODE = '22023';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(p_user_id::text || p_source || (p_record_date - DATE '2000-01-01')::text, 0));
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

-- Route all writes through version-checked, account-bound transactions.
CREATE OR REPLACE FUNCTION public.delete_daily_activity_versioned(
  p_user_id uuid, p_source text, p_record_date date, p_expected_version int, p_device_id text
) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE actual int;
BEGIN
  IF auth.uid() IS NULL OR auth.uid() IS DISTINCT FROM p_user_id THEN
    RAISE EXCEPTION 'account mismatch' USING ERRCODE='42501';
  END IF;
  IF p_source NOT IN ('manual','suunto_mcp') OR p_expected_version IS NULL OR p_expected_version < 0 THEN
    RAISE EXCEPTION 'invalid deletion' USING ERRCODE='22023';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(p_user_id::text || p_source || (p_record_date - DATE '2000-01-01')::text, 0));
  SELECT version INTO actual FROM public.daily_activities
    WHERE user_id=p_user_id AND source=p_source AND record_date=p_record_date FOR UPDATE;
  IF FOUND AND actual IS DISTINCT FROM p_expected_version THEN
    RAISE EXCEPTION 'stale version' USING ERRCODE='PT409';
  END IF;
  IF actual IS NOT NULL THEN
    DELETE FROM public.daily_activities WHERE user_id=p_user_id AND source=p_source AND record_date=p_record_date;
  END IF;
  INSERT INTO public.deleted_daily_activities(user_id,source,record_date,deleted_at,device_id)
    VALUES(p_user_id,p_source,p_record_date,now(),p_device_id)
    ON CONFLICT(user_id,source,record_date) DO UPDATE SET deleted_at=now(),device_id=excluded.device_id;
  RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.delete_daily_activity_versioned(uuid,text,date,int,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.delete_daily_activity_versioned(uuid,text,date,int,text) TO authenticated;
REVOKE INSERT,UPDATE,DELETE,TRUNCATE ON public.daily_activities, public.deleted_daily_activities FROM PUBLIC,anon,authenticated;
