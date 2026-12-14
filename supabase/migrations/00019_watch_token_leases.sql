ALTER TABLE public.watch_strava_tokens
  ADD COLUMN revision uuid NOT NULL DEFAULT gen_random_uuid(),
  ADD COLUMN lease_until bigint NOT NULL DEFAULT 0;
