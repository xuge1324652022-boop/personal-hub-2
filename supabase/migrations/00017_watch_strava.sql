alter table public.workout_records drop constraint if exists workout_records_source_check;
alter table public.workout_records add constraint workout_records_source_check check (source in ('manual','suunto_mcp','strava'));
create table public.watch_strava_tokens (
 user_id uuid primary key references auth.users(id) on delete cascade,
 access_token text not null, refresh_token text not null, expires_at bigint not null
);
alter table public.watch_strava_tokens enable row level security;
revoke all on public.watch_strava_tokens from public, anon, authenticated;
grant select,insert,update,delete on public.watch_strava_tokens to service_role;
