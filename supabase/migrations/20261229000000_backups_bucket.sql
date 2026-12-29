-- A private place for EMMA's backups. No storage policies on purpose: only the
-- server's secret key can read or write it.
insert into storage.buckets (id, name, public) values ('backups', 'backups', false)
on conflict (id) do nothing;
