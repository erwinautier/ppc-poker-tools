-- ════════════════════════════════════════════════════════════════════════════
--  PPC · Le Club : agenda public (les tournois à venir, visibles sans compte)
--
--  À exécuter UNE FOIS dans l'éditeur SQL, après 001_club.sql. Relançable sans
--  risque : il ne touche à aucune table ni à aucune donnée, il ajoute une fonction.
--  Si tu relances 001_club.sql, relance ce script juste après (001 retire le droit
--  d'exécuter toutes les fonctions club_*).
--
--  La page Agenda de Le Club (/club/#/agenda) est ouverte à tous, visiteurs
--  compris. Elle lit club_agenda(), qui ne renvoie QUE ces champs, pour les
--  tournois programmés (inscriptions ouvertes ou fermées, à partir d'aujourd'hui)
--  et ceux en cours, qu'ils soient réservés aux adhérents ou publics :
--    nom, date et heure, état, format (MTT, Sit'N Go, heads-up),
--    nombre d'inscrits et de personnes en attente, nombre de places,
--    lieu (seulement pour un tournoi public : il est déjà visible de tous).
--  Jamais le nom d'un joueur, la description, la structure ni les règlements.
--  Les règles d'accès des tables ne changent pas : un visiteur ne lit toujours,
--  en direct, que les tournois publics.
-- ════════════════════════════════════════════════════════════════════════════

begin;

create or replace function public.club_agenda()
returns table (
  id          uuid,
  name        text,
  starts_at   timestamptz,
  status      text,
  format      text,
  venue       text,
  registered  int,
  waitlist    int,
  max_players int,
  is_public   boolean
)
language sql stable security definer set search_path = '' as $$
  select
    t.id,
    t.name,
    t.starts_at,
    t.status,
    case when t.settings ->> 'format' in ('mtt', 'sng', 'hu') then t.settings ->> 'format' else 'mtt' end,
    case when t.visibility = 'public' then t.venue else '' end,
    (select count(*)::int from public.club_entries e where e.tournament_id = t.id and e.status = 'registered'),
    (select count(*)::int from public.club_entries e where e.tournament_id = t.id and e.status = 'waitlist'),
    t.max_players,
    t.visibility = 'public'
  from public.club_tournaments t
  where t.status = 'running'
     or (t.status in ('open', 'closed')
         -- À partir de minuit, heure de Paris : le tournoi du soir reste affiché toute la journée.
         and t.starts_at >= (date_trunc('day', now() at time zone 'Europe/Paris') at time zone 'Europe/Paris'))
  order by t.starts_at, t.id
  limit 50
$$;

revoke all on function public.club_agenda() from public, anon, authenticated;
grant execute on function public.club_agenda() to anon, authenticated;

commit;

notify pgrst, 'reload schema';

-- Bilan affiché à la fin : la fonction existe, et le nombre de tournois à l'agenda.
select
  (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = 'club_agenda') as fonction_agenda,
  (select count(*) from public.club_agenda()) as tournois_a_l_agenda;
