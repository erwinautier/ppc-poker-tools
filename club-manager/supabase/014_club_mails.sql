-- ════════════════════════════════════════════════════════════════════════════
--  PPC · Le Club : deux e-mails automatiques
--
--   · au club (contact@…), quand quelqu'un a créé son compte (et confirmé son
--     adresse, si Supabase le demande) : il attend la validation du bureau ;
--   · à l'adhérent, quand un gestionnaire ou un administrateur valide son compte.
--
--  À exécuter UNE FOIS dans l'éditeur SQL, après 002_club_accounts.sql. Relançable
--  sans risque : il ne supprime aucune donnée et n'envoie rien aux comptes existants.
--
--  La base ne fait que noter les e-mails à envoyer (club_mail_outbox) et réveiller la
--  fonction serveur « club-mail », qui les envoie par Brevo. Si Brevo ou la fonction
--  manquent, l'e-mail attend (sept jours au plus) au lieu de se perdre ; un incident
--  ici n'empêche jamais de créer un compte ni de le valider.
-- ════════════════════════════════════════════════════════════════════════════

-- Réveil de la fonction (pg_net) et nouvel essai toutes les 10 minutes (pg_cron) :
-- deux extensions de Supabase. Sans elles, les e-mails restent en attente.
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

create table if not exists public.club_mail_settings (
  id           boolean primary key default true check (id),
  enabled      boolean not null default true,
  -- Qui est prévenu des nouveaux comptes.
  admin_to     text not null default 'contact@penthievre-poker-club.fr' check (admin_to ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  -- La fonction serveur à réveiller.
  function_url text not null default 'https://kbkxzvsgusakjgmnbbmx.supabase.co/functions/v1/club-mail'
);
insert into public.club_mail_settings (id) values (true) on conflict do nothing;

-- ── La file d'attente ───────────────────────────────────────────────────────

create table if not exists public.club_mail_outbox (
  id           uuid primary key default gen_random_uuid(),
  kind         text not null check (kind in ('new_account', 'welcome')),
  to_email     text not null,
  payload      jsonb not null default '{}'::jsonb,
  created_at   timestamptz not null default now(),
  attempts     int not null default 0,
  locked_until timestamptz,
  sent_at      timestamptz,
  last_error   text
);
create index if not exists club_mail_outbox_waiting on public.club_mail_outbox (created_at) where sent_at is null;

alter table public.club_mail_settings enable row level security;
alter table public.club_mail_outbox enable row level security;
revoke all on public.club_mail_settings, public.club_mail_outbox from anon, authenticated;

-- ── Noter un e-mail, réveiller la fonction ──────────────────────────────────

create or replace function public.club_mail_wake() returns void
language plpgsql security definer set search_path = '' as $$
declare v_url text;
begin
  select s.function_url into v_url from public.club_mail_settings s where s.enabled;
  if v_url is null or to_regprocedure('net.http_post(text, jsonb, jsonb, jsonb, integer)') is null then return; end if;
  -- Envoyé après la fin de la transaction : rien ne part si elle est annulée.
  execute 'select net.http_post(url := $1, body := $2, params := $3, headers := $4, timeout_milliseconds := $5)'
    using v_url, '{}'::jsonb, '{}'::jsonb, '{"Content-Type": "application/json"}'::jsonb, 10000;
end $$;

create or replace function public.club_mail_queue(p_kind text, p_to text, p_payload jsonb) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not exists (select 1 from public.club_mail_settings s where s.enabled) or coalesce(btrim(p_to), '') = '' then return; end if;
  insert into public.club_mail_outbox (kind, to_email, payload) values (p_kind, btrim(p_to), p_payload);
  perform public.club_mail_wake();
end $$;

-- Un compte confirmé (adresse vérifiée), sans fiche d'adhérent : il attend le bureau.
create or replace function public.club_mail_new_account() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.email_confirmed_at is not null and (tg_op = 'INSERT' or old.email_confirmed_at is null)
     and not exists (select 1 from public.club_members m where m.user_id = new.id) then
    begin
      perform public.club_mail_queue('new_account',
        (select s.admin_to from public.club_mail_settings s where s.id),
        jsonb_build_object('user_id', new.id, 'email', new.email, 'created_at', coalesce(new.created_at, now()),
          'username', nullif(left(btrim(coalesce(
            (select p.username from public.profiles p where p.id = new.id),
            new.raw_user_meta_data ->> 'username', '')), 60), '')));
    exception when others then
      -- Jamais au prix d'une inscription.
      raise warning 'club_mail_new_account : %', sqlerrm;
    end;
  end if;
  return null;
end $$;

-- Une fiche reliée à un compte par l'équipe (validation dans l'application) : bienvenue.
-- Les rattachements faits dans l'éditeur SQL (reprise des comptes, essais) n'écrivent pas.
create or replace function public.club_mail_welcome() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.user_id is not null and (tg_op = 'INSERT' or old.user_id is distinct from new.user_id)
     and auth.uid() is not null and auth.uid() <> new.user_id then
    begin
      perform public.club_mail_queue('welcome',
        (select u.email from auth.users u where u.id = new.user_id),
        jsonb_build_object('name', new.name, 'member_id', new.id));
    exception when others then
      raise warning 'club_mail_welcome : %', sqlerrm;
    end;
  end if;
  return null;
end $$;

drop trigger if exists club_mail_welcome on public.club_members;
create trigger club_mail_welcome after insert or update of user_id on public.club_members
  for each row execute function public.club_mail_welcome();

-- Le déclencheur sur les comptes ne doit jamais bloquer : une erreur ici empêcherait de
-- s'inscrire. D'où l'exception attrapée plus haut, et cette garde à la création.
do $$
begin
  execute 'drop trigger if exists club_mail_new_account on auth.users';
  execute 'create trigger club_mail_new_account after insert or update of email_confirmed_at on auth.users
    for each row execute function public.club_mail_new_account()';
end $$;

-- ── Pour la fonction serveur seulement (rôle service_role) ──────────────────

-- Les e-mails à envoyer, réservés deux minutes pour qu'un second réveil ne les double pas.
-- Au-delà de 5 essais ou de 7 jours, on n'insiste plus.
create or replace function public.club_mail_take(p_limit int default 20) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare r jsonb;
begin
    with picked as (
      select o.id from public.club_mail_outbox o
      where o.sent_at is null and o.attempts < 5 and o.created_at > now() - interval '7 days'
        and (o.locked_until is null or o.locked_until < now())
      order by o.created_at
      limit greatest(1, least(coalesce(p_limit, 20), 50))
      for update skip locked
    ), taken as (
      update public.club_mail_outbox o set attempts = o.attempts + 1, locked_until = now() + interval '2 minutes'
      from picked where o.id = picked.id
      returning o.id, o.kind, o.to_email, o.payload, o.created_at, o.attempts
    )
    select jsonb_agg(to_jsonb(t) order by t.created_at) into r from taken t;
  return coalesce(r, '[]'::jsonb);
end $$;

-- p_error nul : envoyé. Sinon l'e-mail repassera au prochain réveil.
create or replace function public.club_mail_done(p_id uuid, p_error text default null) returns void
language plpgsql security definer set search_path = '' as $$
begin
  update public.club_mail_outbox set
    sent_at = case when p_error is null then now() end,
    last_error = left(p_error, 500),
    locked_until = null
  where id = p_id and sent_at is null;
end $$;

-- ── Droits ──────────────────────────────────────────────────────────────────
do $$
declare f record;
begin
  for f in select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where n.nspname = 'public' and p.proname like 'club\_mail\_%' loop
    execute format('revoke all on function %s from public, anon, authenticated', f.sig);
    if exists (select 1 from pg_roles where rolname = 'service_role') then
      execute format('revoke all on function %s from service_role', f.sig);
    end if;
  end loop;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.club_mail_take(int), public.club_mail_done(uuid, text) to service_role;
  end if;
end $$;

commit;

-- Nouvel essai toutes les 10 minutes, s'il reste quelque chose à envoyer.
do $$
begin
  if to_regnamespace('cron') is not null and to_regprocedure('net.http_post(text, jsonb, jsonb, jsonb, integer)') is not null then
    execute $q$select cron.schedule('club-mail', '*/10 * * * *', $c$
      select public.club_mail_wake() where exists (
        select 1 from public.club_mail_outbox o
        where o.sent_at is null and o.attempts < 5 and o.created_at > now() - interval '7 days')
    $c$)$q$;
  end if;
exception when others then raise notice 'Relance automatique non programmée : %', sqlerrm;
end $$;

notify pgrst, 'reload schema';

-- Bilan affiché à la fin.
select
  (select admin_to from public.club_mail_settings) as prevenir,
  to_regprocedure('net.http_post(text, jsonb, jsonb, jsonb, integer)') is not null as envoi_immediat,
  (to_regnamespace('cron') is not null and exists (select 1 from pg_tables where schemaname = 'cron' and tablename = 'job')) as relance_auto,
  (select count(*) from public.club_mail_outbox where sent_at is null) as en_attente;
