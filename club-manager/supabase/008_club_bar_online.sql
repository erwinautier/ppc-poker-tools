-- ════════════════════════════════════════════════════════════════════════════
--  PPC · Le Club : payer son ardoise en ligne (HelloAsso)
--
--  À exécuter UNE FOIS dans l'éditeur SQL, après 003_club_bar.sql. Relançable sans
--  risque. Relancer 003 oblige à relancer ce script ensuite.
--
--  Le paiement en ligne passe par deux fonctions serveur (supabase/functions) :
--   · bar-pay       : l'adhérent connecté ouvre un paiement, puis revient de HelloAsso ;
--   · bar-helloasso : HelloAsso prévient qu'un paiement est fait.
--  Elles seules parlent à HelloAsso, avec la clé du club, et elles relisent chaque
--  paiement chez HelloAsso avant de solder l'ardoise.
--
--   · le montant est l'ardoise du moment, calculée ici : jamais celui du navigateur ;
--   · un paiement en ligne est validé d'office (HelloAsso en est la preuve) ;
--   · personne ne peut déclarer ni encaisser un paiement « en ligne » à la main ;
--   · l'équipe voit les paiements en ligne ; la trésorerie les marque comme vus ;
--   · le paiement en ligne s'active dans les réglages (trésorerie, administrateurs).
-- ════════════════════════════════════════════════════════════════════════════

begin;

-- ── Tables ──────────────────────────────────────────────────────────────────

alter table public.club_bar_settings add column if not exists online boolean not null default false;

-- Un paiement ouvert chez HelloAsso. Il ne devient un paiement de l'ardoise qu'une
-- fois relu chez HelloAsso ; sinon il reste « open », sans effet.
create table if not exists public.club_bar_checkouts (
  id         uuid primary key default gen_random_uuid(),
  member_id  uuid references public.club_members (id) on delete set null,
  amount     int  not null check (amount between 100 and 100000),
  ha_id      bigint unique,
  ha_order   bigint,
  status     text not null default 'open' check (status in ('open', 'paid')),
  created_at timestamptz not null default now(),
  paid_at    timestamptz,
  seen_at    timestamptz,
  seen_by    uuid references public.club_members (id) on delete set null
);
create index if not exists club_bar_checkouts_member on public.club_bar_checkouts (member_id, created_at);
create index if not exists club_bar_checkouts_paid on public.club_bar_checkouts (paid_at) where status = 'paid';

-- Jeton d'accès HelloAsso (30 minutes), gardé pour ne pas en redemander à chaque appel.
create table if not exists public.club_bar_ha_token (
  id         boolean primary key default true check (id),
  token      text not null,
  expires_at timestamptz not null
);

alter table public.club_bar_payments add column if not exists checkout_id uuid unique references public.club_bar_checkouts (id);

-- « En ligne » : seulement avec un paiement HelloAsso derrière. Les fonctions de 003
-- (déclarer, encaisser) n'en donnent jamais : elles ne peuvent donc pas en créer.
alter table public.club_bar_payments drop constraint if exists club_bar_payments_method_check;
alter table public.club_bar_payments add constraint club_bar_payments_method_check
  check (method in ('cash', 'transfer', 'other', 'online'));
alter table public.club_bar_payments drop constraint if exists club_bar_payments_online_check;
alter table public.club_bar_payments add constraint club_bar_payments_online_check
  check ((method = 'online') = (checkout_id is not null));

alter table public.club_bar_checkouts enable row level security;
alter table public.club_bar_ha_token  enable row level security;
revoke all on public.club_bar_checkouts, public.club_bar_ha_token from anon, authenticated;

-- Un paiement qui arrive prévient déjà les écrans (club_bar_payments) ; ici, quand la
-- trésorerie l'a vu, pour que le signal disparaisse partout.
drop trigger if exists club_bar_touch on public.club_bar_checkouts;
create trigger club_bar_touch after update of seen_at on public.club_bar_checkouts
  for each statement execute function public.club_bar_touch();

-- ── Pour les écrans ─────────────────────────────────────────────────────────

-- Activé ou non ; pour l'équipe, les paiements en ligne des 60 derniers jours.
create or replace function public.club_bar_online() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare me public.club_members := public.club_bar_me();
begin
  return jsonb_build_object(
    'on', (select s.online from public.club_bar_settings s),
    'recent', case when public.club_bar_manager(me) then (
      select coalesce(jsonb_agg(x.j order by x.paid_at desc), '[]'::jsonb) from (
        -- Fiche supprimée entre-temps : l'argent est arrivé quand même, on le montre.
        select c.paid_at, jsonb_build_object('id', coalesce(p.id, c.id), 'member_id', c.member_id, 'name', coalesce(m.name, 'Fiche supprimée'),
          'amount', c.amount, 'method', 'online', 'status', 'validated', 'created_at', c.paid_at, 'decided_at', c.paid_at,
          'decided_by', null, 'seen', c.seen_at is not null, 'seen_by', v.name) as j
        from public.club_bar_checkouts c
        left join public.club_bar_payments p on p.checkout_id = c.id
        left join public.club_members m on m.id = c.member_id
        left join public.club_members v on v.id = c.seen_by
        where c.status = 'paid' and c.paid_at > now() - interval '60 days'
        order by c.paid_at desc limit 100
      ) x) end
  );
end $$;

create or replace function public.club_bar_set_online(p_on boolean) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform public.club_bar_need_validator();
  update public.club_bar_settings set online = coalesce(p_on, false), rev = rev + 1 where id;
end $$;

-- La trésorerie a vu les paiements en ligne : ils ne sont plus signalés.
create or replace function public.club_bar_online_seen() returns int
language plpgsql security definer set search_path = '' as $$
declare
  me public.club_members := public.club_bar_need_validator();
  n int;
begin
  update public.club_bar_checkouts set seen_at = now(), seen_by = me.id where status = 'paid' and seen_at is null;
  get diagnostics n = row_count;
  return n;
end $$;

-- ── Pour la fonction serveur, au nom de l'adhérent connecté ─────────────────

-- Ouvre un paiement du montant de l'ardoise : ce qui n'est ni payé, ni déclaré.
create or replace function public.club_bar_checkout_open() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  me public.club_members := public.club_bar_me();
  v_open int;
  c public.club_bar_checkouts;
begin
  if not (select s.online from public.club_bar_settings s) then raise exception 'Le paiement en ligne n''est pas activé.'; end if;
  select s.taken - s.paid - s.pending into v_open from public.club_bar_slates(me.id) s;
  if coalesce(v_open, 0) <= 0 then raise exception 'Rien à payer : ton ardoise est à jour.'; end if;
  if v_open < 100 then raise exception 'Le paiement en ligne commence à 1 €.'; end if;
  if v_open > 100000 then raise exception 'Montant trop élevé pour un paiement en ligne : vois la trésorerie.'; end if;
  if (select count(*) from public.club_bar_checkouts x where x.member_id = me.id and x.created_at > now() - interval '1 hour') >= 6 then
    raise exception 'Trop de tentatives : réessaie dans une heure, ou paie autrement.';
  end if;
  -- Les paiements abandonnés ne servent plus à rien (HelloAsso prévient au plus tard après 27 h).
  delete from public.club_bar_checkouts x where x.status = 'open' and x.created_at < now() - interval '7 days';
  insert into public.club_bar_checkouts (member_id, amount) values (me.id, v_open) returning * into c;
  return jsonb_build_object('id', c.id, 'amount', c.amount);
end $$;

-- Retour de HelloAsso : seulement ses propres paiements.
create or replace function public.club_bar_checkout_mine(p_ha bigint) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  me public.club_members := public.club_bar_me();
  c public.club_bar_checkouts;
begin
  select * into c from public.club_bar_checkouts x where x.ha_id = p_ha and x.member_id = me.id;
  if not found then raise exception 'Paiement introuvable.'; end if;
  return jsonb_build_object('id', c.id, 'amount', c.amount, 'status', c.status);
end $$;

-- ── Pour les fonctions serveur seulement (clé de service) ───────────────────

create or replace function public.club_bar_checkout_attach(p_id uuid, p_ha bigint) returns void
language plpgsql security definer set search_path = '' as $$
begin
  update public.club_bar_checkouts set ha_id = p_ha where id = p_id and ha_id is null and status = 'open';
  if not found then raise exception 'Paiement introuvable.'; end if;
end $$;

create or replace function public.club_bar_checkout_find(p_id uuid default null, p_ha bigint default null) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('id', c.id, 'ha_id', c.ha_id, 'amount', c.amount, 'status', c.status)
  from public.club_bar_checkouts c
  where (p_id is not null and c.id = p_id) or (p_id is null and p_ha is not null and c.ha_id = p_ha)
  limit 1
$$;

-- HelloAsso a confirmé le paiement (relu chez lui par la fonction serveur). Une seule
-- fois, même si HelloAsso prévient plusieurs fois, même si l'adhérent revient aussi.
create or replace function public.club_bar_checkout_paid(p_id uuid, p_order bigint) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare c public.club_bar_checkouts;
begin
  select * into c from public.club_bar_checkouts x where x.id = p_id for update;
  if not found or c.ha_id is null then raise exception 'Paiement introuvable.'; end if;
  if c.status = 'open' then
    -- La fiche a été supprimée entre-temps : l'argent est là quand même, sans ardoise.
    if c.member_id is not null then
      insert into public.club_bar_payments (member_id, amount, method, status, declared_by, decided_at, checkout_id)
      values (c.member_id, c.amount, 'online', 'validated', c.member_id, now(), c.id);
    end if;
    update public.club_bar_checkouts set status = 'paid', paid_at = now(), ha_order = p_order where id = c.id;
  end if;
  return jsonb_build_object('id', c.id, 'amount', c.amount, 'already', c.status = 'paid');
end $$;

create or replace function public.club_bar_ha_token() returns text
language sql stable security definer set search_path = '' as $$
  select t.token from public.club_bar_ha_token t where t.expires_at > now() + interval '1 minute'
$$;

create or replace function public.club_bar_ha_token_save(p_token text, p_expires timestamptz) returns void
language sql security definer set search_path = '' as $$
  insert into public.club_bar_ha_token (id, token, expires_at) values (true, p_token, p_expires)
  on conflict (id) do update set token = excluded.token, expires_at = excluded.expires_at
$$;

-- ── Droits d'exécution ──────────────────────────────────────────────────────
do $$
declare f record;
begin
  for f in select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where n.nspname = 'public' and p.proname in ('club_bar_online', 'club_bar_set_online', 'club_bar_online_seen',
             'club_bar_checkout_open', 'club_bar_checkout_mine', 'club_bar_checkout_attach', 'club_bar_checkout_find',
             'club_bar_checkout_paid', 'club_bar_ha_token', 'club_bar_ha_token_save') loop
    execute format('revoke all on function %s from public, anon, authenticated', f.sig);
  end loop;
end $$;

grant execute on function public.club_bar_online(), public.club_bar_set_online(boolean), public.club_bar_online_seen(),
  public.club_bar_checkout_open(), public.club_bar_checkout_mine(bigint) to authenticated;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.club_bar_checkout_attach(uuid, bigint), public.club_bar_checkout_find(uuid, bigint),
      public.club_bar_checkout_paid(uuid, bigint), public.club_bar_ha_token(), public.club_bar_ha_token_save(text, timestamptz) to service_role;
  end if;
end $$;

commit;

notify pgrst, 'reload schema';

-- Bilan affiché à la fin.
select
  (select online from public.club_bar_settings) as paiement_en_ligne_active,
  (select count(*) from public.club_bar_checkouts where status = 'paid') as paiements_en_ligne,
  (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname in ('club_bar_online', 'club_bar_checkout_open', 'club_bar_checkout_paid')) as fonctions;
