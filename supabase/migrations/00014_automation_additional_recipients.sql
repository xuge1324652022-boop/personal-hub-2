-- Verified additional recipients for the account's scheduled morning digest.
CREATE TABLE IF NOT EXISTS public.automation_recipients (
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  email TEXT NOT NULL CHECK (email = lower(email) AND length(email) BETWEEN 3 AND 254),
  verified_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  enabled BOOLEAN NOT NULL DEFAULT true,
  PRIMARY KEY (user_id, email)
);

CREATE TABLE IF NOT EXISTS public.automation_recipient_challenges (
  user_id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  attempts_left INTEGER NOT NULL CHECK (attempts_left BETWEEN 0 AND 5),
  requested_at TIMESTAMPTZ NOT NULL,
  window_started_at TIMESTAMPTZ NOT NULL,
  request_count INTEGER NOT NULL CHECK (request_count BETWEEN 1 AND 5)
);

ALTER TABLE public.automation_recipients ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.automation_recipient_challenges ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.automation_recipients, public.automation_recipient_challenges
  FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.automation_recipients TO service_role;

CREATE OR REPLACE FUNCTION public.begin_automation_recipient_verification(
  p_user_id UUID, p_email TEXT, p_code_hash TEXT
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_now TIMESTAMPTZ := now();
BEGIN
  INSERT INTO public.automation_recipient_challenges AS challenge
    (user_id, email, code_hash, expires_at, attempts_left, requested_at, window_started_at, request_count)
  VALUES (p_user_id, p_email, p_code_hash, v_now + INTERVAL '10 minutes', 5, v_now, v_now, 1)
  ON CONFLICT (user_id) DO UPDATE SET
    email = EXCLUDED.email,
    code_hash = EXCLUDED.code_hash,
    expires_at = EXCLUDED.expires_at,
    attempts_left = 5,
    requested_at = v_now,
    window_started_at = CASE WHEN challenge.window_started_at <= v_now - INTERVAL '1 hour'
      THEN v_now ELSE challenge.window_started_at END,
    request_count = CASE WHEN challenge.window_started_at <= v_now - INTERVAL '1 hour'
      THEN 1 ELSE challenge.request_count + 1 END
  WHERE challenge.requested_at <= v_now - INTERVAL '1 minute'
    AND (challenge.window_started_at <= v_now - INTERVAL '1 hour' OR challenge.request_count < 5);
  RETURN FOUND;
END;
$$;

CREATE OR REPLACE FUNCTION public.confirm_automation_recipient_verification(
  p_user_id UUID, p_email TEXT, p_code_hash TEXT
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_challenge public.automation_recipient_challenges%ROWTYPE;
BEGIN
  SELECT * INTO v_challenge
  FROM public.automation_recipient_challenges
  WHERE user_id = p_user_id AND email = p_email
  FOR UPDATE;

  IF NOT FOUND OR v_challenge.expires_at <= now() OR v_challenge.attempts_left = 0 THEN
    RETURN false;
  END IF;

  IF v_challenge.code_hash IS DISTINCT FROM p_code_hash THEN
    UPDATE public.automation_recipient_challenges
    SET attempts_left = attempts_left - 1
    WHERE user_id = p_user_id;
    RETURN false;
  END IF;

  -- Consume the code while keeping the send limits for this window.
  UPDATE public.automation_recipient_challenges
  SET attempts_left = 0, code_hash = ''
  WHERE user_id = p_user_id;

  INSERT INTO public.automation_recipients (user_id, email)
  VALUES (p_user_id, p_email)
  ON CONFLICT (user_id, email) DO UPDATE SET enabled = true, verified_at = now();
  RETURN true;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.begin_automation_recipient_verification(UUID, TEXT, TEXT)
  FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.confirm_automation_recipient_verification(UUID, TEXT, TEXT)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.begin_automation_recipient_verification(UUID, TEXT, TEXT)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.confirm_automation_recipient_verification(UUID, TEXT, TEXT)
  TO service_role;

-- A NULL address denotes the existing primary delivery. Each additional address
-- gets an independent lease, report, idempotency key and delivery outcome.
ALTER TABLE public.automation_runs ADD COLUMN IF NOT EXISTS additional_recipient_email TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS automation_run_primary_once_idx
  ON public.automation_runs(rule_id, local_date, kind) WHERE additional_recipient_email IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS automation_run_recipient_once_idx
  ON public.automation_runs(rule_id, local_date, kind, additional_recipient_email)
  WHERE additional_recipient_email IS NOT NULL;
DROP INDEX IF EXISTS public.automation_run_once_idx;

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
  WHERE (p_include_additional OR r.additional_recipient_email IS NULL)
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

-- Keep the previous worker RPC compatible during rollout. It only claims primary runs.
CREATE OR REPLACE FUNCTION public.claim_automation_run(p_worker_id TEXT DEFAULT 'default-worker')
RETURNS TABLE (
  id UUID, user_id UUID, rule_id UUID, local_date DATE, kind TEXT, status TEXT,
  attempt_count INT, lease_token UUID, lease_expires_at TIMESTAMPTZ
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT c.id, c.user_id, c.rule_id, c.local_date, c.kind, c.status,
    c.attempt_count, c.lease_token, c.lease_expires_at
  FROM public.claim_automation_delivery(p_worker_id, false) c;
$$;

REVOKE EXECUTE ON FUNCTION public.claim_automation_delivery(TEXT, BOOLEAN),
  public.claim_automation_run(TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_automation_delivery(TEXT, BOOLEAN),
  public.claim_automation_run(TEXT) TO service_role;
