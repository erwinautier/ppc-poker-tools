-- ════════════════════════════════════════════════════════════════════════════
--  PPC · Sauvegarde dans le compte : progression de l'Académie et mains du Carnet
--
--  À exécuter UNE FOIS dans l'éditeur SQL, après 001_club.sql.
--  Le script peut être relancé sans risque : il ne supprime aucune donnée.
--  Il ne dépend pas des scripts du carnet (005, 007) ni de la buvette (008).
--
--  Sans compte, rien ne change : l'Académie et le Carnet gardent tout sur l'appareil.
--  Avec un compte (validé ou non), on retrouve sa progression et ses mains sur
--  tous ses appareils. Chacun ne voit et ne touche que ses propres données ;
--  l'équipe du club n'y a pas accès depuis les applications.
--
--  Carnet : 30 mains au plus par compte. Les mains soumises au vote du club ne
--  comptent pas dans ces 30 (garde-fou : 200 mains en tout).
--  Supprimer son compte efface aussi ces données (on delete cascade).
-- ════════════════════════════════════════════════════════════════════════════

begin;

-- ── Tables ──────────────────────────────────────────────────────────────────

-- Une ligne par compte : la progression de l'Académie PPC (tous les parcours).
create table if not exists public.initiation_progress (
  user_id    uuid primary key references auth.users (id) on delete cascade,
  data       jsonb not null,
  updated_at timestamptz not null default now(),
  constraint initiation_progress_data check (jsonb_typeof(data) = 'object' and octet_length(data::text) <= 500000)
);

-- Une ligne par main du carnet. « updated » : l'heure de la dernière modification
-- sur l'appareil (millisecondes), pour garder la version la plus récente.
create table if not exists public.carnet_backup (
  user_id uuid not null references auth.users (id) on delete cascade,
  id      text not null,
  hand    jsonb not null,
  updated bigint not null,
  primary key (user_id, id),
  constraint carnet_backup_id check (char_length(id) between 1 and 64),
  constraint carnet_backup_hand check (jsonb_typeof(hand) = 'object' and octet_length(hand::text) <= 40000)
);

alter table public.initiation_progress enable row level security;
alter table public.carnet_backup enable row level security;
revoke all on public.initiation_progress, public.carnet_backup from anon, authenticated;
grant select, insert, update, delete on public.initiation_progress, public.carnet_backup to authenticated;

-- ── Règles d'accès : chacun ses données ─────────────────────────────────────

drop policy if exists initiation_progress_own on public.initiation_progress;
create policy initiation_progress_own on public.initiation_progress for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

drop policy if exists carnet_backup_own on public.carnet_backup;
create policy carnet_backup_own on public.carnet_backup for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

-- ── Limite du carnet ────────────────────────────────────────────────────────

-- Une main nouvelle au-delà de la limite est refusée (une main déjà sauvegardée
-- se met toujours à jour). L'application prévient avant d'en arriver là.
create or replace function public.carnet_backup_limit() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from public.carnet_backup b where b.user_id = new.user_id and b.id = new.id) then
    return new;
  end if;
  if (select count(*) from public.carnet_backup b where b.user_id = new.user_id) >= 200
     or (not (new.hand ? 'published')
         and (select count(*) from public.carnet_backup b
               where b.user_id = new.user_id and not (b.hand ? 'published')) >= 30) then
    raise exception 'carnet_plein' using hint = 'Ton carnet est plein : supprime une main pour en noter une autre.';
  end if;
  return new;
end $$;
revoke all on function public.carnet_backup_limit() from public, anon, authenticated;

drop trigger if exists carnet_backup_limit on public.carnet_backup;
create trigger carnet_backup_limit before insert on public.carnet_backup
  for each row execute function public.carnet_backup_limit();

commit;

notify pgrst, 'reload schema';

-- Bilan affiché à la fin : 2 tables, 2 règles d'accès, 1 limite.
select
  (select count(*) from information_schema.tables
    where table_schema = 'public' and table_name in ('initiation_progress', 'carnet_backup')) as tables,
  (select count(*) from pg_policies
    where schemaname = 'public' and policyname in ('initiation_progress_own', 'carnet_backup_own')) as regles,
  (select count(*) from pg_trigger where tgname = 'carnet_backup_limit') as limite;
