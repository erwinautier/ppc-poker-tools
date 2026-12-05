-- ════════════════════════════════════════════════════════════════════════════
--  PPC · Le Club : les dernières publications Facebook et Instagram du club
--
--  À exécuter UNE FOIS dans l'éditeur SQL, après 001_club.sql. Relançable sans
--  risque : il ne supprime aucune donnée. Si tu relances 001_club.sql, relance ce
--  script juste après (001 retire le droit d'exécuter toutes les fonctions club_*).
--
--  La fonction serveur « club-social » lit la page Facebook et le compte Instagram
--  du club chez Meta (clés dans les secrets Supabase, jamais dans le dépôt), copie
--  les photos dans le stockage Supabase (dossier public « club-social ») et note les
--  publications ici. L'accueil de Le Club les lit avec club_social_feed() : aucun
--  appel à Meta depuis le navigateur des visiteurs, donc aucun traceur.
--  pg_cron réveille la fonction toutes les heures ; un administrateur peut aussi
--  demander une mise à jour depuis l'accueil.
-- ════════════════════════════════════════════════════════════════════════════

-- Réveil de la fonction (pg_net) et passage toutes les heures (pg_cron), comme 014.
do $$
begin
  if exists (select 1 from pg_available_extensions where name = 'pg_net') then
    create extension if not exists pg_net;
  end if;
exception when others then raise notice 'pg_net indisponible : %', sqlerrm;
end $$;
do $$
begin
  if exists (select 1 from pg_available_extensions where name = 'pg_cron') then
    create extension if not exists pg_cron;
  end if;
exception when others then raise notice 'pg_cron indisponible : %', sqlerrm;
end $$;

begin;

-- ── Réglages : une seule ligne ──────────────────────────────────────────────

create table if not exists public.club_social_settings (
  id           boolean primary key default true check (id),
  enabled      boolean not null default true,
  -- La fonction serveur à réveiller.
  function_url text not null default 'https://kbkxzvsgusakjgmnbbmx.supabase.co/functions/v1/club-social',
  -- Dernier passage de la fonction : elle ne repasse pas avant 10 minutes.
  last_run     timestamptz
);
insert into public.club_social_settings (id) values (true) on conflict do nothing;

-- ── Les comptes du club et leurs publications ───────────────────────────────

create table if not exists public.club_social_accounts (
  network       text primary key check (network in ('facebook', 'instagram')),
  name          text not null default '',
  url           text not null default '' check (url = '' or url ~ '^https://'),
  checked_at    timestamptz,   -- dernière lecture réussie
  tried_at      timestamptz,   -- dernier essai
  error         text,          -- le dernier échec, pour les gestionnaires
  -- Instagram sans page Facebook : jeton renouvelé par la fonction (60 jours).
  token         text,
  token_expires timestamptz,
  token_seed    text           -- empreinte du jeton des secrets dont il descend
);

create table if not exists public.club_social_posts (
  id        text primary key check (id ~ '^(facebook|instagram):[A-Za-z0-9_]+$'),
  network   text not null check (network in ('facebook', 'instagram')),
  url       text not null check (url ~ '^https://'),
  caption   text not null default '',
  image     text check (image is null or image ~ '^https://'),
  kind      text not null default 'image' check (kind in ('image', 'video', 'album', 'text')),
  posted_at timestamptz not null,
  saved_at  timestamptz not null default now(),
  check (split_part(id, ':', 1) = network)
);
create index if not exists club_social_posts_recent on public.club_social_posts (posted_at desc);

alter table public.club_social_settings enable row level security;
alter table public.club_social_accounts enable row level security;
alter table public.club_social_posts enable row level security;
revoke all on public.club_social_settings, public.club_social_accounts, public.club_social_posts from anon, authenticated;

-- ── Lecture : l'accueil, visiteurs compris ──────────────────────────────────

-- Les publications les plus récentes, les adresses des comptes ; pour l'équipe,
-- en plus, l'état de la dernière lecture (un jeton expiré se voit tout de suite).
create or replace function public.club_social_feed(p_limit int default 6) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'accounts', coalesce((
      select jsonb_agg(jsonb_build_object('network', a.network, 'name', a.name, 'url', a.url) order by a.network)
      from public.club_social_accounts a where a.url <> ''), '[]'::jsonb),
    'posts', coalesce((
      select jsonb_agg(jsonb_build_object('id', p.id, 'network', p.network, 'url', p.url, 'caption', p.caption,
        'image', p.image, 'kind', p.kind, 'posted_at', p.posted_at) order by p.posted_at desc)
      from (select * from public.club_social_posts order by posted_at desc
            limit least(greatest(coalesce(p_limit, 6), 1), 24)) p), '[]'::jsonb),
    'health', case when public.club_is_staff() then jsonb_build_object(
      'enabled', (select s.enabled from public.club_social_settings s),
      'last_run', (select s.last_run from public.club_social_settings s),
      'accounts', coalesce((
        select jsonb_agg(jsonb_build_object('network', a.network, 'checked_at', a.checked_at, 'tried_at', a.tried_at, 'error', a.error) order by a.network)
        from public.club_social_accounts a), '[]'::jsonb)) end)
  where exists (select 1 from public.club_social_settings s where s.enabled) or public.club_is_staff()
$$;

-- ── Réveil de la fonction ───────────────────────────────────────────────────

create or replace function public.club_social_wake() returns void
language plpgsql security definer set search_path = '' as $$
declare v_url text;
begin
  select s.function_url into v_url from public.club_social_settings s where s.enabled;
  if v_url is null or to_regprocedure('net.http_post(text, jsonb, jsonb, jsonb, integer)') is null then return; end if;
  execute 'select net.http_post(url := $1, body := $2, params := $3, headers := $4, timeout_milliseconds := $5)'
    using v_url, '{}'::jsonb, '{}'::jsonb, '{"Content-Type": "application/json"}'::jsonb, 30000;
end $$;

-- Un administrateur demande une mise à jour tout de suite (après avoir posé les clés).
create or replace function public.club_social_refresh() returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not public.club_is_admin() then raise exception 'Réservé aux administrateurs.'; end if;
  update public.club_social_settings set last_run = null where id;
  perform public.club_social_wake();
end $$;

-- ── Pour la fonction serveur (clé de service) ───────────────────────────────

-- Début d'un passage : null s'il y en a eu un il y a moins de 10 minutes (un appel
-- de l'extérieur ne fait donc jamais plus qu'une lecture chez Meta par 10 minutes).
-- Rend les photos déjà copiées (inutile de les recopier) et le jeton Instagram gardé.
create or replace function public.club_social_begin() returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  update public.club_social_settings s set last_run = now()
  where s.id and s.enabled and (s.last_run is null or s.last_run < now() - interval '10 minutes');
  if not found then return null; end if;
  return jsonb_build_object(
    'images', coalesce((select jsonb_object_agg(p.id, p.image) from public.club_social_posts p where p.image is not null), '{}'::jsonb),
    'instagram', (select jsonb_build_object('token', a.token, 'expires', a.token_expires, 'seed', a.token_seed)
                  from public.club_social_accounts a where a.network = 'instagram' and a.token is not null));
end $$;

-- Fin de lecture d'un compte : ses publications remplacent les précédentes. Rend les
-- photos qui ne servent plus, à retirer du stockage.
create or replace function public.club_social_save(p_network text, p_name text, p_url text, p_posts jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_ids text[];
  v_gone jsonb;
begin
  if p_network not in ('facebook', 'instagram') then raise exception 'Réseau inconnu : %', p_network; end if;
  if jsonb_typeof(coalesce(p_posts, 'null'::jsonb)) <> 'array' then raise exception 'Publications attendues en liste.'; end if;
  if jsonb_array_length(p_posts) > 24 then raise exception 'Trop de publications.'; end if;

  insert into public.club_social_accounts as a (network, name, url, checked_at, tried_at, error)
  values (p_network, left(btrim(coalesce(p_name, '')), 120), case when coalesce(p_url, '') ~ '^https://' then left(p_url, 300) else '' end, now(), now(), null)
  on conflict (network) do update set name = excluded.name, url = excluded.url, checked_at = now(), tried_at = now(), error = null;

  select coalesce(array_agg(x ->> 'id'), '{}') into v_ids from jsonb_array_elements(p_posts) x;
  if exists (select 1 from unnest(v_ids) i where i is null or split_part(i, ':', 1) <> p_network) then
    raise exception 'Publication d''un autre réseau.';
  end if;

  select coalesce(jsonb_agg(p.image), '[]'::jsonb) into v_gone
  from public.club_social_posts p
  where p.network = p_network and p.image is not null
    and (p.id <> all (v_ids) or p.image is distinct from (select x ->> 'image' from jsonb_array_elements(p_posts) x where x ->> 'id' = p.id limit 1));
  delete from public.club_social_posts p where p.network = p_network and p.id <> all (v_ids);

  insert into public.club_social_posts as p (id, network, url, caption, image, kind, posted_at, saved_at)
  select x ->> 'id', p_network, x ->> 'url', left(coalesce(x ->> 'caption', ''), 1000), nullif(x ->> 'image', ''),
         coalesce(x ->> 'kind', 'image'), (x ->> 'posted_at')::timestamptz, now()
  from jsonb_array_elements(p_posts) x
  on conflict (id) do update set url = excluded.url, caption = excluded.caption, image = excluded.image,
    kind = excluded.kind, posted_at = excluded.posted_at, saved_at = now();
  return v_gone;
end $$;

-- Échec de lecture d'un compte : les publications déjà là restent affichées.
create or replace function public.club_social_failed(p_network text, p_error text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if p_network not in ('facebook', 'instagram') then raise exception 'Réseau inconnu : %', p_network; end if;
  insert into public.club_social_accounts as a (network, tried_at, error) values (p_network, now(), left(coalesce(p_error, 'Erreur'), 300))
  on conflict (network) do update set tried_at = now(), error = excluded.error;
end $$;

-- Jeton Instagram renouvelé (connexion Instagram, sans page Facebook).
create or replace function public.club_social_token_save(p_token text, p_expires timestamptz, p_seed text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if coalesce(btrim(p_token), '') = '' then raise exception 'Jeton vide.'; end if;
  insert into public.club_social_accounts as a (network, token, token_expires, token_seed) values ('instagram', p_token, p_expires, p_seed)
  on conflict (network) do update set token = excluded.token, token_expires = excluded.token_expires, token_seed = excluded.token_seed;
end $$;

-- ── Droits ──────────────────────────────────────────────────────────────────

revoke all on function public.club_social_feed(int), public.club_social_wake(), public.club_social_refresh(),
  public.club_social_begin(), public.club_social_save(text, text, text, jsonb), public.club_social_failed(text, text),
  public.club_social_token_save(text, timestamptz, text) from public, anon, authenticated;
grant execute on function public.club_social_feed(int) to anon, authenticated;
grant execute on function public.club_social_refresh() to authenticated;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.club_social_begin(), public.club_social_save(text, text, text, jsonb),
      public.club_social_failed(text, text), public.club_social_token_save(text, timestamptz, text) to service_role;
  end if;
end $$;

commit;

-- Le dossier public des photos (5 Mo au plus par photo).
do $$
begin
  if to_regclass('storage.buckets') is not null then
    begin
      insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
      values ('club-social', 'club-social', true, 5242880, array['image/jpeg', 'image/png', 'image/webp', 'image/gif'])
      on conflict (id) do update set public = true;
    exception when undefined_column then
      insert into storage.buckets (id, name, public) values ('club-social', 'club-social', true)
      on conflict (id) do update set public = true;
    end;
  end if;
exception when others then raise notice 'Dossier de stockage club-social non créé : %', sqlerrm;
end $$;

-- Une lecture toutes les heures (à la 17e minute), puis une tout de suite.
do $$
begin
  if to_regnamespace('cron') is not null and to_regprocedure('net.http_post(text, jsonb, jsonb, jsonb, integer)') is not null then
    execute $q$select cron.schedule('club-social', '17 * * * *', 'select public.club_social_wake()')$q$;
  end if;
exception when others then raise notice 'Lecture horaire non programmée : %', sqlerrm;
end $$;
select public.club_social_wake();

notify pgrst, 'reload schema';

-- Bilan affiché à la fin.
select
  to_regprocedure('net.http_post(text, jsonb, jsonb, jsonb, integer)') is not null as reveil,
  (to_regnamespace('cron') is not null and exists (select 1 from pg_tables where schemaname = 'cron' and tablename = 'job')) as lecture_horaire,
  exists (select 1 from pg_tables where schemaname = 'storage' and tablename = 'buckets') as stockage,
  (select count(*) from public.club_social_posts) as publications;
