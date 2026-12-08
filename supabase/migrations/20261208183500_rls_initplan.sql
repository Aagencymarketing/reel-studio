-- Le funzioni nelle regole RLS racchiuse in (select ...) vengono calcolate una volta per query, non per riga
-- (avviso 0003 del controllo prestazioni di Supabase).
alter policy team_select on public.team_members using ((select private.is_team_member()));

alter policy team_select on public.clients using ((select private.is_team_member()));
alter policy team_insert on public.clients
  with check ((select private.is_team_member()) and created_by = (select auth.uid()));
alter policy team_update on public.clients
  using ((select private.is_team_member())) with check ((select private.is_team_member()));
alter policy team_delete on public.clients using ((select private.is_team_member()));

alter policy team_select on public.videos using ((select private.is_team_member()));
alter policy team_insert on public.videos
  with check ((select private.is_team_member()) and created_by = (select auth.uid()) and status = 'caricato');
alter policy team_update on public.videos
  using ((select private.is_team_member())) with check ((select private.is_team_member()));

alter policy team_select on public.jobs using ((select private.is_team_member()));
alter policy team_insert on public.jobs
  with check ((select private.is_team_member()) and created_by = (select auth.uid())
              and status = 'in_coda' and attempts = 0);

alter policy team_select on public.messages using ((select private.is_team_member()));
alter policy team_insert on public.messages
  with check ((select private.is_team_member()) and created_by = (select auth.uid()) and role = 'utente');

alter policy team_select on public.assets using ((select private.is_team_member()));
alter policy team_insert on public.assets
  with check ((select private.is_team_member()) and created_by = (select auth.uid()));
alter policy team_update on public.assets
  using ((select private.is_team_member())) with check ((select private.is_team_member()));
alter policy team_delete on public.assets using ((select private.is_team_member()));
