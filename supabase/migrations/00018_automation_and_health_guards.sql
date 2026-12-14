-- Apply before deploying the new dispatcher. Existing rows are retained.
CREATE OR REPLACE FUNCTION public.limit_automation_rows() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE n bigint;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.user_id = OLD.user_id THEN RETURN NEW; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(TG_TABLE_NAME || NEW.user_id::text, 0));
  IF TG_TABLE_NAME = 'automation_rules' THEN
    SELECT count(*) INTO n FROM public.automation_rules WHERE user_id = NEW.user_id;
    IF n > 20 THEN RAISE EXCEPTION 'automation rule quota exceeded'; END IF;
  ELSE
    SELECT count(*) INTO n FROM public.automation_recipients WHERE user_id = NEW.user_id;
    IF n > 5 THEN RAISE EXCEPTION 'recipient quota exceeded'; END IF;
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.limit_automation_rows() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER limit_rules AFTER INSERT OR UPDATE OF user_id ON public.automation_rules
FOR EACH ROW EXECUTE FUNCTION public.limit_automation_rows();
CREATE TRIGGER limit_recipients AFTER INSERT OR UPDATE OF user_id ON public.automation_recipients
FOR EACH ROW EXECUTE FUNCTION public.limit_automation_rows();

CREATE OR REPLACE FUNCTION public.claim_automation_delivery(
  p_worker_id TEXT DEFAULT 'default-worker',
  p_include_additional BOOLEAN DEFAULT true
)
RETURNS TABLE (
  id UUID,
  user_id UUID,
  rule_id UUID,
  local_date DATE,
  kind TEXT,
  status TEXT,
  attempt_count INT,
  lease_token UUID,
  lease_expires_at TIMESTAMPTZ,
  additional_recipient_email TEXT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_target_id UUID;
BEGIN
  SELECT r.id INTO v_target_id
  FROM public.automation_runs r
  JOIN public.automation_rules ar ON ar.id = r.rule_id AND ar.user_id = r.user_id
  WHERE ar.enabled IS TRUE AND (p_include_additional OR r.additional_recipient_email IS NULL)
    AND r.attempt_count < 3
    AND (
      r.status = 'scheduled'
      OR (r.status = 'retryable_failed' AND (r.next_attempt_at IS NULL OR now() >= r.next_attempt_at))
      OR (r.status IN ('claimed', 'rendering') AND r.lease_expires_at < now())
    )
  ORDER BY r.created_at ASC, (r.additional_recipient_email IS NOT NULL) ASC
  LIMIT 1 FOR UPDATE OF r SKIP LOCKED;

  IF v_target_id IS NULL THEN
    RETURN;
  END IF;

  RETURN QUERY
  UPDATE public.automation_runs ar
  SET status = 'claimed',
      claimed_at = now(),
      lease_token = gen_random_uuid(),
      lease_expires_at = now() + INTERVAL '5 minutes',
      attempt_count = ar.attempt_count + 1,
      error_message = NULL,
      updated_at = now()
  WHERE ar.id = v_target_id
  RETURNING ar.id, ar.user_id, ar.rule_id, ar.local_date, ar.kind, ar.status,
    ar.attempt_count, ar.lease_token, ar.lease_expires_at, ar.additional_recipient_email;
END;
$$;


ALTER FUNCTION public.upsert_daily_activity_versioned(UUID,TEXT,DATE,JSONB,INTEGER,TEXT) SET search_path = public, pg_temp;
REVOKE EXECUTE ON FUNCTION public.upsert_daily_activity_versioned(UUID,TEXT,DATE,JSONB,INTEGER,TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.upsert_daily_activity_versioned(UUID,TEXT,DATE,JSONB,INTEGER,TEXT) TO authenticated;

CREATE OR REPLACE FUNCTION public.clear_activity_tombstone() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  DELETE FROM public.deleted_daily_activities
  WHERE user_id = NEW.user_id AND source = NEW.source AND record_date = NEW.record_date;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.clear_activity_tombstone() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER clear_activity_tombstone AFTER INSERT OR UPDATE ON public.daily_activities
FOR EACH ROW EXECUTE FUNCTION public.clear_activity_tombstone();
