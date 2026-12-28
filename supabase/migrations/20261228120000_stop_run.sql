-- Stop button: the browser asks to stop, the running reply reads this and ends.
-- A separate column (not finished_at) so the one-run lock holds until the
-- stopped reply has been saved. ai_runs is server-only, so no new grants.
alter table public.ai_runs add column if not exists stop_requested_at timestamptz;
