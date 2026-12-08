-- Schema iniziale di Reel Studio (tappa M2). Specifica: docs/SPEC_WEBAPP.md §3-4.
-- Accesso: solo le persone del team. Chi non è nell'elenco team_members non vede né scrive nulla,
-- anche se riesce a creare un account. Il server del motore usa la chiave service_role (salta le RLS)
-- e prende i lavori con claim_job().

-- ---------------------------------------------------------------- team
create table public.team_members (
  email      text primary key check (email = lower(email) and position('@' in email) > 1),
  name       text,
  created_at timestamptz not null default now()
);
comment on table public.team_members is
  'Persone del team che possono usare l''app. Si gestisce dal pannello di Supabase, non dall''app.';

create function public.is_team_member() returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.team_members
    where email = lower(coalesce(auth.jwt() ->> 'email', ''))
  );
$$;
revoke execute on function public.is_team_member() from public, anon;
grant execute on function public.is_team_member() to authenticated;

create function public.set_updated_at() returns trigger
language plpgsql set search_path = ''
as $$ begin new.updated_at = now(); return new; end $$;

-- ---------------------------------------------------------------- clienti
create table public.clients (
  id         uuid primary key default gen_random_uuid(),
  name       text not null check (length(btrim(name)) between 1 and 120),
  logo_key   text,                                   -- chiave del logo su R2
  colors     jsonb not null default '[]'::jsonb,     -- colori del marchio, es. ["#ff0000"]
  created_at timestamptz not null default now(),
  created_by uuid default auth.uid() references auth.users (id) on delete set null
);
create unique index clients_name_unique on public.clients (lower(btrim(name)));

-- ---------------------------------------------------------------- video
-- Stati dalla specifica §3 (fase 2: programmato, pubblicato, da aggiungere allora).
create type public.video_status as enum (
  'caricato', 'trascritto', 'piano_pronto', 'anteprima_pronta', 'in_revisione',
  'approvato', 'master_in_render', 'pronto'
);

create table public.videos (
  id          uuid primary key default gen_random_uuid(),
  client_id   uuid not null references public.clients (id) on delete restrict,
  title       text not null check (length(btrim(title)) between 1 and 200),
  status      public.video_status not null default 'caricato',
  options     jsonb not null default '{}'::jsonb,   -- caselle scelte (§3.2)
  raw_key     text not null unique check (raw_key like 'grezzi/%'),  -- grezzo su R2
  raw_name    text not null,
  raw_size    bigint not null check (raw_size > 0),
  files       jsonb not null default '{}'::jsonb,   -- file prodotti dal motore (chiavi R2)
  created_at  timestamptz not null default now(),
  created_by  uuid default auth.uid() references auth.users (id) on delete set null,
  updated_at  timestamptz not null default now(),
  approved_at timestamptz,
  approved_by uuid references auth.users (id) on delete set null
);
create index videos_client_idx on public.videos (client_id);
create index videos_created_idx on public.videos (created_at desc);
create trigger videos_updated_at before update on public.videos
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------- lavori (coda del motore)
create type public.job_type as enum (
  'trascrizione', 'editor', 'anteprima', 'revisione', 'scontorno', 'musica', 'master', 'export'
);
create type public.job_status as enum ('in_coda', 'in_corso', 'completato', 'fallito', 'annullato');

create table public.jobs (
  id           uuid primary key default gen_random_uuid(),
  video_id     uuid references public.videos (id) on delete cascade,
  type         public.job_type not null,
  status       public.job_status not null default 'in_coda',
  progress     real not null default 0 check (progress between 0 and 100),
  step         text,                                -- passo in corso, leggibile dal team
  payload      jsonb not null default '{}'::jsonb,
  result       jsonb,
  log          text not null default '',
  error        text,
  attempts     int not null default 0,
  max_attempts int not null default 2 check (max_attempts between 1 and 10),
  worker       text,
  created_at   timestamptz not null default now(),
  created_by   uuid default auth.uid() references auth.users (id) on delete set null,
  started_at   timestamptz,
  heartbeat_at timestamptz,
  finished_at  timestamptz,
  updated_at   timestamptz not null default now()
);
create index jobs_queue_idx on public.jobs (created_at) where status = 'in_coda';
create index jobs_video_idx on public.jobs (video_id, created_at desc);
create trigger jobs_updated_at before update on public.jobs
  for each row execute function public.set_updated_at();

-- Ogni video caricato entra subito in coda per la trascrizione (primo passo del flusso, §3).
create function public.queue_transcription() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  insert into public.jobs (video_id, type, created_by) values (new.id, 'trascrizione', new.created_by);
  return new;
end $$;
revoke execute on function public.queue_transcription() from public, anon, authenticated;
create trigger videos_queue_transcription after insert on public.videos
  for each row execute function public.queue_transcription();

-- Il server prende il lavoro più vecchio in coda. SKIP LOCKED: due processi non prendono lo stesso lavoro.
create function public.claim_job(p_worker text, p_types public.job_type[] default null)
returns setof public.jobs
language plpgsql security definer set search_path = ''
as $$
begin
  return query
  update public.jobs j
     set status = 'in_corso', worker = p_worker, attempts = j.attempts + 1,
         started_at = now(), heartbeat_at = now(), progress = 0, error = null
   where j.id = (
     select q.id from public.jobs q
      where q.status = 'in_coda' and (p_types is null or q.type = any (p_types))
      order by q.created_at
      for update skip locked
      limit 1)
  returning j.*;
end $$;
revoke execute on function public.claim_job(text, public.job_type[]) from public, anon, authenticated;
grant execute on function public.claim_job(text, public.job_type[]) to service_role;

-- Al riavvio il server rimette in coda i lavori che aveva in corso (o li chiude se hanno finito i tentativi).
create function public.requeue_worker_jobs(p_worker text) returns int
language plpgsql security definer set search_path = ''
as $$
declare n int;
begin
  update public.jobs
     set status = case when attempts < max_attempts then 'in_coda'::public.job_status else 'fallito' end,
         error = 'interrotto: il server si è riavviato durante il lavoro',
         finished_at = case when attempts < max_attempts then null else now() end
   where worker = p_worker and status = 'in_corso';
  get diagnostics n = row_count;
  return n;
end $$;
revoke execute on function public.requeue_worker_jobs(text) from public, anon, authenticated;
grant execute on function public.requeue_worker_jobs(text) to service_role;

-- ---------------------------------------------------------------- chat
create table public.messages (
  id          uuid primary key default gen_random_uuid(),
  video_id    uuid not null references public.videos (id) on delete cascade,
  role        text not null check (role in ('utente', 'ai', 'sistema')),
  body        text not null default '',
  attachments jsonb not null default '[]'::jsonb,
  created_at  timestamptz not null default now(),
  created_by  uuid default auth.uid() references auth.users (id) on delete set null
);
create index messages_video_idx on public.messages (video_id, created_at);

-- ---------------------------------------------------------------- risorse (foto, loghi, musica)
create table public.assets (
  id         uuid primary key default gen_random_uuid(),
  kind       text not null check (kind in ('foto', 'logo', 'musica')),
  client_id  uuid references public.clients (id) on delete cascade,
  name       text not null,
  key        text not null unique,   -- file su R2
  license    text,                   -- per la musica: solo tracce con licenza verificata
  credits    text,
  created_at timestamptz not null default now(),
  created_by uuid default auth.uid() references auth.users (id) on delete set null
);

-- ---------------------------------------------------------------- permessi
alter table public.team_members enable row level security;
alter table public.clients      enable row level security;
alter table public.videos       enable row level security;
alter table public.jobs         enable row level security;
alter table public.messages     enable row level security;
alter table public.assets       enable row level security;

revoke all on public.team_members, public.clients, public.videos, public.jobs, public.messages, public.assets
  from anon, authenticated;
grant select                         on public.team_members to authenticated;
grant select, insert, update, delete on public.clients      to authenticated;
grant select, insert, update         on public.videos       to authenticated;
grant select, insert                 on public.jobs         to authenticated;
grant select, insert                 on public.messages     to authenticated;
grant select, insert, update, delete on public.assets       to authenticated;

create policy team_select on public.team_members for select to authenticated using (public.is_team_member());

create policy team_select on public.clients for select to authenticated using (public.is_team_member());
create policy team_insert on public.clients for insert to authenticated
  with check (public.is_team_member() and created_by = auth.uid());
create policy team_update on public.clients for update to authenticated
  using (public.is_team_member()) with check (public.is_team_member());
create policy team_delete on public.clients for delete to authenticated using (public.is_team_member());

create policy team_select on public.videos for select to authenticated using (public.is_team_member());
create policy team_insert on public.videos for insert to authenticated
  with check (public.is_team_member() and created_by = auth.uid() and status = 'caricato');
create policy team_update on public.videos for update to authenticated
  using (public.is_team_member()) with check (public.is_team_member());

create policy team_select on public.jobs for select to authenticated using (public.is_team_member());
create policy team_insert on public.jobs for insert to authenticated
  with check (public.is_team_member() and created_by = auth.uid() and status = 'in_coda' and attempts = 0);

create policy team_select on public.messages for select to authenticated using (public.is_team_member());
create policy team_insert on public.messages for insert to authenticated
  with check (public.is_team_member() and created_by = auth.uid() and role = 'utente');

create policy team_select on public.assets for select to authenticated using (public.is_team_member());
create policy team_insert on public.assets for insert to authenticated
  with check (public.is_team_member() and created_by = auth.uid());
create policy team_update on public.assets for update to authenticated
  using (public.is_team_member()) with check (public.is_team_member());
create policy team_delete on public.assets for delete to authenticated using (public.is_team_member());

-- Aggiornamenti in tempo reale (avanzamento dei lavori e stato dei video). Rispettano le RLS.
alter publication supabase_realtime add table public.jobs, public.videos;
