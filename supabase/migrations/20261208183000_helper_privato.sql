-- is_team_member() serve solo alle regole RLS: la sposto in uno schema che l'API non espone
-- (avviso 0029 del controllo di sicurezza di Supabase).
create schema if not exists private;
revoke all on schema private from public, anon;
grant usage on schema private to authenticated;

create function private.is_team_member() returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.team_members
    where email = lower(coalesce(auth.jwt() ->> 'email', ''))
  );
$$;
revoke execute on function private.is_team_member() from public, anon;
grant execute on function private.is_team_member() to authenticated;

alter policy team_select on public.team_members using (private.is_team_member());

alter policy team_select on public.clients using (private.is_team_member());
alter policy team_insert on public.clients with check (private.is_team_member() and created_by = auth.uid());
alter policy team_update on public.clients using (private.is_team_member()) with check (private.is_team_member());
alter policy team_delete on public.clients using (private.is_team_member());

alter policy team_select on public.videos using (private.is_team_member());
alter policy team_insert on public.videos
  with check (private.is_team_member() and created_by = auth.uid() and status = 'caricato');
alter policy team_update on public.videos using (private.is_team_member()) with check (private.is_team_member());

alter policy team_select on public.jobs using (private.is_team_member());
alter policy team_insert on public.jobs
  with check (private.is_team_member() and created_by = auth.uid() and status = 'in_coda' and attempts = 0);

alter policy team_select on public.messages using (private.is_team_member());
alter policy team_insert on public.messages
  with check (private.is_team_member() and created_by = auth.uid() and role = 'utente');

alter policy team_select on public.assets using (private.is_team_member());
alter policy team_insert on public.assets with check (private.is_team_member() and created_by = auth.uid());
alter policy team_update on public.assets using (private.is_team_member()) with check (private.is_team_member());
alter policy team_delete on public.assets using (private.is_team_member());

drop function public.is_team_member();
