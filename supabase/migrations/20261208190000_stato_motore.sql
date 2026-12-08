-- Il server del motore scrive qui ogni pochi secondi: l'app mostra se è acceso e con quale versione.
create table public.engine_status (
  worker     text primary key,
  last_seen  timestamptz not null default now(),
  version    text,
  busy_job   uuid references public.jobs (id) on delete set null,
  info       jsonb not null default '{}'::jsonb
);
create index engine_status_busy_job_idx on public.engine_status (busy_job);
alter table public.engine_status enable row level security;
revoke all on public.engine_status from anon, authenticated;
grant select on public.engine_status to authenticated;
create policy team_select on public.engine_status for select to authenticated
  using ((select private.is_team_member()));
alter publication supabase_realtime add table public.engine_status;
