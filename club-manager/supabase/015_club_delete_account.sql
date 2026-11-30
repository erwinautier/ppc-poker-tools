-- ════════════════════════════════════════════════════════════════════════════
--  PPC · Le Club : supprimer un compte refusé
--
--  À exécuter UNE FOIS dans l'éditeur SQL, après 002_club_accounts.sql. Relançable
--  sans risque.
--
--  Refuser un compte le bloque, mais le garde : la même adresse ne peut pas servir à
--  une nouvelle inscription. Un gestionnaire ou un administrateur peut donc ensuite le
--  supprimer pour de bon (Adhérents, « Refusés »). L'adresse redevient libre, et rien
--  de ce compte ne reste dans la base (profil, demande, votes, sauvegardes). Seul un
--  compte refusé, jamais relié à une fiche d'adhérent, peut être supprimé.
-- ════════════════════════════════════════════════════════════════════════════

begin;

create or replace function public.club_delete_account(p_user uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not public.club_is_staff() then raise exception 'Action réservée aux gestionnaires.'; end if;
  if not exists (select 1 from public.club_refused_accounts r where r.user_id = p_user) then
    raise exception 'Seul un compte refusé peut être supprimé : refuse-le d''abord.';
  end if;
  if exists (select 1 from public.club_members m where m.user_id = p_user) then
    raise exception 'Ce compte est rattaché à un adhérent.';
  end if;
  -- Profil, demande, refus, sauvegardes : tout part avec le compte (clés « on delete cascade »).
  delete from auth.users u where u.id = p_user;
end $$;

revoke all on function public.club_delete_account(uuid) from public, anon, authenticated;
grant execute on function public.club_delete_account(uuid) to authenticated;

commit;

notify pgrst, 'reload schema';

-- Bilan affiché à la fin.
select
  to_regprocedure('public.club_delete_account(uuid)') is not null as suppression_disponible,
  (select count(*) from public.club_refused_accounts) as comptes_refuses;
