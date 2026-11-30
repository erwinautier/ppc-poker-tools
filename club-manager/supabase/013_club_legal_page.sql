-- ════════════════════════════════════════════════════════════════════════════
--  PPC · Le Club : page publique « Mentions légales »
--
--  À exécuter UNE FOIS dans l'éditeur SQL, après 001_club.sql. Relançable sans
--  risque : il ne supprime aucune donnée. Si tu relances 001_club.sql, relance ce
--  script juste après (001 retire les règles d'accès de toutes les tables club_*).
--
--  Les informations de l'association affichées par /mentions-legales (siège,
--  RNA, téléphone, directeur de la publication, durées de conservation…) tiennent
--  dans une seule ligne (id = 1), lisible par tous, visiteurs compris. Les
--  gestionnaires et les administrateurs les modifient par club_save_legal (Le
--  Club, page Adhérents, « Modifier les mentions légales »). Tant que la ligne
--  n'existe pas, la page affiche ses valeurs d'origine (mentions-legales/defaults.json).
-- ════════════════════════════════════════════════════════════════════════════

begin;

create table if not exists public.club_legal_page (
  id          smallint primary key default 1 check (id = 1),
  data        jsonb not null check (jsonb_typeof(data) = 'object'),
  updated_at  timestamptz not null default now(),
  updated_by  uuid references auth.users (id) on delete set null
);

-- p_data : { siege, rna, siren, telephone, email, directeur, responsable, conservation[] }.
-- Les textes sont débarrassés des espaces en trop, les autres clés ignorées. Mêmes
-- règles que l'écran de Le Club (src/lib/legalPage.ts).
create or replace function public.club_save_legal(p_data jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  clean jsonb := '{}'::jsonb;
  k     text;
  v     text;
  lines jsonb := '[]'::jsonb;
  item  jsonb;
begin
  if not public.club_is_staff() then
    raise exception 'Réservé aux gestionnaires et aux administrateurs du club.';
  end if;
  if p_data is null or jsonb_typeof(p_data) <> 'object' then raise exception 'Informations attendues.'; end if;
  foreach k in array array['siege', 'rna', 'siren', 'telephone', 'email', 'directeur', 'responsable'] loop
    if p_data ? k and jsonb_typeof(p_data -> k) not in ('string', 'null') then raise exception 'Valeur invalide : %.', k; end if;
    v := btrim(coalesce(p_data ->> k, ''), E' \t\r\n');
    if char_length(v) > 200 then raise exception 'Texte trop long (200 caractères au plus) : %.', k; end if;
    clean := clean || jsonb_build_object(k, v);
  end loop;
  if clean ->> 'siege' = '' or clean ->> 'directeur' = '' or clean ->> 'email' = '' then
    raise exception 'Le siège, le courriel et le directeur de la publication sont obligatoires.';
  end if;
  if clean ->> 'email' !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'Adresse de courriel invalide.'; end if;
  if p_data ? 'conservation' then
    if jsonb_typeof(p_data -> 'conservation') <> 'array' then raise exception 'Durées de conservation : une liste attendue.'; end if;
    if jsonb_array_length(p_data -> 'conservation') > 20 then raise exception 'Vingt lignes au plus pour les durées de conservation.'; end if;
    for item in select value from jsonb_array_elements(p_data -> 'conservation') loop
      if jsonb_typeof(item) <> 'string' then raise exception 'Durées de conservation : du texte attendu.'; end if;
      v := btrim(item #>> '{}', E' \t\r\n');
      if char_length(v) > 300 then raise exception 'Durée de conservation trop longue : 300 caractères au plus.'; end if;
      if v <> '' then lines := lines || to_jsonb(v); end if;
    end loop;
  end if;
  clean := clean || jsonb_build_object('conservation', lines);

  insert into public.club_legal_page (id, data, updated_at, updated_by)
  values (1, clean, now(), auth.uid())
  on conflict (id) do update set data = excluded.data, updated_at = excluded.updated_at, updated_by = excluded.updated_by;
  return clean;
end $$;

-- Lecture pour tous (la page est publique) ; aucune écriture directe.
alter table public.club_legal_page enable row level security;
drop policy if exists club_legal_page_read on public.club_legal_page;
create policy club_legal_page_read on public.club_legal_page for select using (true);
revoke all on public.club_legal_page from anon, authenticated;
grant select on public.club_legal_page to anon, authenticated;

revoke all on function public.club_save_legal(jsonb) from public, anon, authenticated;
grant execute on function public.club_save_legal(jsonb) to authenticated;

commit;

notify pgrst, 'reload schema';

-- Bilan affiché à la fin.
select
  (select count(*) from pg_tables where schemaname = 'public' and tablename = 'club_legal_page') as table_mentions_legales,
  (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = 'club_save_legal') as fonction_enregistrement;
