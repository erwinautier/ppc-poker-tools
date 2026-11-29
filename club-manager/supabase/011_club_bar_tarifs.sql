-- ════════════════════════════════════════════════════════════════════════════
--  PPC · Le Club : deux tarifs, l'ardoise des non-premium, le QR code de paiement
--
--  À exécuter UNE FOIS dans l'éditeur SQL, après 003, 008 et 010. Relançable sans
--  risque. Relancer 003, 008 ou 010 oblige à relancer celui-ci ensuite.
--
--  « Premium » : l'adhérent dont la fiche est reliée à un compte de l'application.
--  « Non premium » : une fiche sans compte (il n'a pas l'appli).
--
--   · double tarification (case à cocher, désactivée au départ) : les non-premium
--     paient le prix non premium de chaque produit, ou à défaut le prix premium plus
--     un supplément (1 € au départ) ;
--   · ardoise des non-premium : une règle générale (permise au départ), et au cas par
--     cas dans la fiche de chacun (fermer, rouvrir, revenir à la règle générale) ;
--   · QR code de paiement : l'équipe le crée pour un non-premium ; il ouvre une page
--     qui ne montre que son ardoise et lui permet de la payer par carte (HelloAsso).
--     Seule son empreinte est gardée, comme pour la tablette du comptoir.
--
--  Ces réglages : gestionnaires, administrateurs et trésorerie.
-- ════════════════════════════════════════════════════════════════════════════

begin;

-- ── Tables ──────────────────────────────────────────────────────────────────

alter table public.club_bar_items add column if not exists price_std int;
alter table public.club_bar_items drop constraint if exists club_bar_items_price_std_check;
alter table public.club_bar_items add constraint club_bar_items_price_std_check check (price_std is null or price_std between 0 and 10000);

alter table public.club_bar_settings add column if not exists dual_price boolean not null default false;
alter table public.club_bar_settings add column if not exists std_extra int not null default 100;
alter table public.club_bar_settings add column if not exists credit_std boolean not null default true;
alter table public.club_bar_settings drop constraint if exists club_bar_settings_std_extra_check;
alter table public.club_bar_settings add constraint club_bar_settings_std_extra_check check (std_extra between 0 and 10000);

-- Ardoise réglée au cas par cas : « allowed » nul, c'est le retour à la règle générale.
alter table public.club_bar_credit alter column allowed drop not null;

create table if not exists public.club_bar_paylinks (
  id         uuid primary key default gen_random_uuid(),
  member_id  uuid not null references public.club_members (id) on delete cascade,
  key_hash   text not null unique,
  created_by uuid references public.club_members (id) on delete set null,
  created_at timestamptz not null default now(),
  used_at    timestamptz,
  revoked_at timestamptz
);
create unique index if not exists club_bar_paylinks_one on public.club_bar_paylinks (member_id) where revoked_at is null;

alter table public.club_bar_paylinks enable row level security;
revoke all on public.club_bar_paylinks from anon, authenticated;
drop trigger if exists club_bar_touch on public.club_bar_paylinks;
create trigger club_bar_touch after insert or update of revoked_at or delete on public.club_bar_paylinks
  for each statement execute function public.club_bar_touch();

-- ── Règles ──────────────────────────────────────────────────────────────────

-- Le prix d'un produit pour cet adhérent.
create or replace function public.club_bar_price(i public.club_bar_items, p_member uuid) returns int
language sql stable security definer set search_path = '' as $$
  select case when s.dual_price and exists (select 1 from public.club_members m where m.id = p_member and m.user_id is null)
    then coalesce(i.price_std, least(i.price + s.std_extra, 10000)) else i.price end
  from public.club_bar_settings s where s.id
$$;

-- Ardoise permise : le choix fait pour cette fiche, sinon la règle générale
-- (toujours permise pour un premium ; « credit_std » pour un non-premium).
create or replace function public.club_bar_credit_ok(p_member uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce(
    (select c.allowed from public.club_bar_credit c where c.member_id = p_member order by c.id desc limit 1),
    (select case when m.user_id is null then s.credit_std else true end
     from public.club_members m cross join public.club_bar_settings s where m.id = p_member and s.id),
    true)
$$;

-- ── Produits : le prix non premium ──────────────────────────────────────────

create or replace function public.club_bar_items_json() returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', i.id, 'name', i.name, 'emoji', i.emoji, 'price', i.price, 'price_std', i.price_std,
    'active', i.active, 'sort', i.sort, 'alcohol', i.alcohol) order by i.sort, i.created_at), '[]'::jsonb)
  from public.club_bar_items i
$$;

drop function if exists public.club_bar_save_item(uuid, text, text, int, boolean, boolean);
-- p_alcohol nul : inchangé. p_price_std nul : pas de prix à part (prix premium + supplément).
create or replace function public.club_bar_save_item(p_id uuid, p_name text, p_emoji text, p_price int, p_active boolean,
  p_alcohol boolean default null, p_price_std int default null) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform public.club_bar_need_manager();
  if coalesce(btrim(p_name), '') = '' then raise exception 'Indique le nom du produit.'; end if;
  if p_price is null or p_price not between 0 and 10000 then raise exception 'Prix invalide.'; end if;
  if p_price_std is not null and p_price_std not between 0 and 10000 then raise exception 'Prix non premium invalide.'; end if;
  if p_id is null then
    insert into public.club_bar_items (name, emoji, price, active, sort, alcohol, price_std)
    select left(btrim(p_name), 30), left(btrim(coalesce(p_emoji, '')), 8), p_price, coalesce(p_active, true), coalesce(max(i.sort), 0) + 1,
      coalesce(p_alcohol, false), p_price_std
    from public.club_bar_items i;
  else
    update public.club_bar_items set name = left(btrim(p_name), 30), emoji = left(btrim(coalesce(p_emoji, '')), 8), price = p_price,
      active = coalesce(p_active, true), alcohol = coalesce(p_alcohol, alcohol), price_std = p_price_std
    where id = p_id;
    if not found then raise exception 'Introuvable : recharge la page.'; end if;
  end if;
end $$;

-- ── Le comptoir : qui est premium, et les deux prix ─────────────────────────

create or replace function public.club_bar_counter(p_key text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  if p_key is null then perform public.club_bar_need_manager(); else perform public.club_bar_kiosk(p_key); end if;
  return jsonb_build_object(
    'items', public.club_bar_items_json(),
    'dual', (select s.dual_price from public.club_bar_settings s where s.id),
    'extra', (select s.std_extra from public.club_bar_settings s where s.id),
    'people', (select coalesce(jsonb_agg(jsonb_build_object('id', m.id, 'name', m.name, 'premium', m.user_id is not null)), '[]'::jsonb) from public.club_members m where m.active),
    'tally', (select coalesce(jsonb_agg(jsonb_build_object('member_id', x.member_id, 'item_id', x.item_id, 'n', x.n)), '[]'::jsonb) from (
      select l.member_id, l.item_id, count(*) as n from public.club_bar_lines l
      where l.cancelled_at is null and l.item_id is not null and l.member_id is not null and l.created_at >= public.club_bar_evening()
      group by l.member_id, l.item_id) x)
  );
end $$;

-- ── Consommer : au prix de l'adhérent ───────────────────────────────────────

-- Comme 010, au prix de l'adhérent (double tarification).
create or replace function public.club_bar_take(
  p_id uuid, p_member uuid, p_item uuid, p_guest boolean default false, p_at timestamptz default null, p_key text default null, p_paid text default null
) returns void
language plpgsql security definer set search_path = '' as $$
declare
  me public.club_members;
  k uuid;
  i public.club_bar_items;
  v_price int;
  v_at timestamptz := least(greatest(coalesce(p_at, now()), now() - interval '3 days'), now());
begin
  if p_key is not null then k := public.club_bar_kiosk(p_key);
  else
    me := public.club_bar_me();
    if me.id <> p_member and not public.club_bar_manager(me) then raise exception 'Tu ne peux noter que tes propres consommations.'; end if;
  end if;
  if exists (select 1 from public.club_bar_lines l where l.id = p_id) then return; end if;
  if not exists (select 1 from public.club_members m where m.id = p_member and m.active) then raise exception 'Cet adhérent n''existe plus.'; end if;
  select * into i from public.club_bar_items x where x.id = p_item;
  if not found then raise exception 'Introuvable : recharge la page.'; end if;
  if not i.active then raise exception 'Ce produit n''est plus proposé.'; end if;
  if p_paid is not null and p_paid <> 'cash' then raise exception 'Paiement tout de suite : en espèces.'; end if;
  v_price := public.club_bar_price(i, p_member);
  if p_paid is null and v_price > 0 and public.club_bar_cover(p_member) < v_price then
    if not public.club_bar_credit_ok(p_member) then
      raise exception 'Ardoise fermée : paie tout de suite, ou recharge le compte.';
    end if;
    if i.alcohol and (select s.alcohol_cash from public.club_bar_settings s) then
      raise exception 'Pas d''alcool sur l''ardoise : paie tout de suite, ou recharge le compte.';
    end if;
  end if;
  insert into public.club_bar_lines (id, member_id, item_id, label, price, guest, by_member, by_kiosk, created_at)
  values (p_id, p_member, i.id, i.name, v_price, coalesce(p_guest, false), me.id, k, v_at)
  on conflict (id) do nothing;
  if p_paid is not null and v_price > 0 then
    insert into public.club_bar_payments (member_id, amount, method, declared_by, by_kiosk, line_id, created_at)
    values (p_member, v_price, 'cash', me.id, k, p_id, v_at);
  end if;
end $$;

-- ── Payer par carte : l'adhérent connecté, ou le QR code d'un non-premium ───

-- Le paiement HelloAsso à ouvrir pour cet adhérent : l'ardoise, ou une recharge.
create or replace function public.club_bar_checkout_for(p_member uuid, p_amount int) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_amount int;
  c public.club_bar_checkouts;
begin
  if not (select s.online from public.club_bar_settings s) then raise exception 'Le paiement en ligne n''est pas activé.'; end if;
  if p_amount is null then
    select s.taken - s.paid - s.pending into v_amount from public.club_bar_slates(p_member) s;
    if coalesce(v_amount, 0) <= 0 then raise exception 'Rien à payer : ton ardoise est à jour.'; end if;
    if v_amount < 100 then raise exception 'Le paiement en ligne commence à 1 €.'; end if;
    if v_amount > 100000 then raise exception 'Montant trop élevé pour un paiement en ligne : vois la trésorerie.'; end if;
  else
    if not (select s.prepaid from public.club_bar_settings s) then raise exception 'La recharge du compte n''est pas ouverte.'; end if;
    if p_amount < 100 then raise exception 'La recharge commence à 1 €.'; end if;
    if p_amount > 20000 then raise exception 'Recharge limitée à 200 € : au-delà, vois la trésorerie.'; end if;
    v_amount := p_amount;
  end if;
  if (select count(*) from public.club_bar_checkouts x where x.member_id = p_member and x.created_at > now() - interval '1 hour') >= 6 then
    raise exception 'Trop de tentatives : réessaie dans une heure, ou paie autrement.';
  end if;
  delete from public.club_bar_checkouts x where x.status = 'open' and x.created_at < now() - interval '7 days';
  insert into public.club_bar_checkouts (member_id, amount) values (p_member, v_amount) returning * into c;
  return jsonb_build_object('id', c.id, 'amount', c.amount, 'kind', case when p_amount is null then 'slate' else 'topup' end);
end $$;

-- Comme 010 (même signature), pour l'adhérent connecté.
create or replace function public.club_bar_checkout_open(p_amount int default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare me public.club_members := public.club_bar_me();
begin
  return public.club_bar_checkout_for(me.id, p_amount);
end $$;

-- La fiche d'un QR code de paiement encore valable.
create or replace function public.club_bar_paylink(p_key text) returns public.club_members
language plpgsql security definer set search_path = '' as $$
declare
  m public.club_members;
  l uuid;
begin
  select x.id into l from public.club_bar_paylinks x
  where x.revoked_at is null and x.key_hash = encode(sha256(convert_to(coalesce(p_key, ''), 'UTF8')), 'hex');
  if l is not null then
    select m2.* into m from public.club_bar_paylinks x join public.club_members m2 on m2.id = x.member_id where x.id = l and m2.active;
  end if;
  if m.id is null then raise exception 'Ce QR code n''est plus valable : demande-en un nouveau à l''équipe.'; end if;
  update public.club_bar_paylinks set used_at = now() where id = l and (used_at is null or used_at < now() - interval '5 minutes');
  return m;
end $$;

-- La page du QR code : son nom, son ardoise, ses dernières consos, et rien d'autre.
create or replace function public.club_bar_paylink_info(p_key text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  m public.club_members := public.club_bar_paylink(p_key);
  s public.club_bar_settings;
begin
  select * into s from public.club_bar_settings x where x.id;
  return jsonb_build_object(
    'name', m.name,
    'slate', (select to_jsonb(t) from public.club_bar_slates(m.id) t),
    'lines', public.club_bar_lines_json(m.id, 15),
    'online', s.online, 'prepaid', s.prepaid, 'payInfo', s.pay_info,
    'credit', public.club_bar_credit_ok(m.id)
  );
end $$;

-- Pour la fonction serveur seulement (clé de service) : le paiement du QR code.
create or replace function public.club_bar_checkout_open_key(p_key text, p_amount int default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare m public.club_members := public.club_bar_paylink(p_key);
begin
  return public.club_bar_checkout_for(m.id, p_amount);
end $$;

-- L'équipe crée le QR code d'un non-premium (l'ancien ne marche plus) ; la clé n'est montrée qu'ici.
create or replace function public.club_bar_paylink_create(p_member uuid) returns text
language plpgsql security definer set search_path = '' as $$
declare
  me public.club_members := public.club_bar_need_manager();
  m public.club_members;
  k text := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
begin
  select * into m from public.club_members x where x.id = p_member;
  if not found or not m.active then raise exception 'Cet adhérent n''existe plus.'; end if;
  if m.user_id is not null then raise exception '% a l''application : il paie depuis son compte.', m.name; end if;
  update public.club_bar_paylinks set revoked_at = now() where member_id = p_member and revoked_at is null;
  insert into public.club_bar_paylinks (member_id, key_hash, created_by) values (p_member, encode(sha256(convert_to(k, 'UTF8')), 'hex'), me.id);
  return k;
end $$;

create or replace function public.club_bar_paylink_revoke(p_member uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform public.club_bar_need_manager();
  update public.club_bar_paylinks set revoked_at = now() where member_id = p_member and revoked_at is null;
end $$;

-- ── Réglages ────────────────────────────────────────────────────────────────

-- Double tarification, supplément, ardoise des non-premium. Nul : inchangé.
create or replace function public.club_bar_set_tarifs(p_dual boolean, p_extra int, p_credit_std boolean) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform public.club_bar_need_manager();
  if p_extra is not null and p_extra not between 0 and 10000 then raise exception 'Supplément invalide.'; end if;
  update public.club_bar_settings set dual_price = coalesce(p_dual, dual_price), std_extra = coalesce(p_extra, std_extra),
    credit_std = coalesce(p_credit_std, credit_std), rev = rev + 1 where id;
end $$;

-- Comme 010, plus p_allowed nul : revenir à la règle générale.
create or replace function public.club_bar_set_credit(p_member uuid, p_allowed boolean) returns void
language plpgsql security definer set search_path = '' as $$
declare
  me public.club_members := public.club_bar_need_manager();
  v_last boolean;
  v_has boolean;
begin
  if p_member = me.id then raise exception 'Quelqu''un d''autre de l''équipe doit s''en occuper.'; end if;
  if not exists (select 1 from public.club_members m where m.id = p_member) then raise exception 'Cet adhérent n''existe plus.'; end if;
  select c.allowed, true into v_last, v_has from public.club_bar_credit c where c.member_id = p_member order by c.id desc limit 1;
  -- Rien ne change : pas de ligne de plus dans le journal.
  if p_allowed is null then
    if v_has is null or v_last is null then return; end if;
  elsif v_has and v_last is not null then
    if v_last = p_allowed then return; end if;
  elsif public.club_bar_credit_ok(p_member) = p_allowed then
    return;
  end if;
  insert into public.club_bar_credit (member_id, allowed, by_member) values (p_member, p_allowed, me.id);
end $$;

-- ── Pour les écrans ─────────────────────────────────────────────────────────

-- Comme 010, plus : les tarifs, la règle des non-premium, les choix au cas par cas, les QR codes.
create or replace function public.club_bar_account() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  me public.club_members := public.club_bar_me();
  s public.club_bar_settings;
begin
  select * into s from public.club_bar_settings x where x.id;
  return jsonb_build_object(
    'prepaid', s.prepaid, 'alcoholCash', s.alcohol_cash, 'writeoffDays', s.writeoff_days,
    'dualPrice', s.dual_price, 'stdExtra', s.std_extra, 'creditStd', s.credit_std,
    'credit', public.club_bar_credit_ok(me.id),
    'refund', (select jsonb_build_object('id', r.id, 'member_id', r.member_id, 'name', me.name, 'amount', r.amount, 'asked_at', r.asked_at)
               from public.club_bar_refunds r where r.member_id = me.id and r.status = 'asked'),
    'team', case when public.club_bar_manager(me) then jsonb_build_object(
      -- Ardoise fermée, que ce soit par un choix pour la fiche ou par la règle générale.
      'closed', (select coalesce(jsonb_agg(jsonb_build_object('member_id', m.id, 'by', b.name, 'at', case when c.allowed is not null then c.created_at end)), '[]'::jsonb)
                 from public.club_members m
                 left join lateral (select x.* from public.club_bar_credit x where x.member_id = m.id order by x.id desc limit 1) c on true
                 left join public.club_members b on b.id = c.by_member and c.allowed is not null
                 where m.active and not public.club_bar_credit_ok(m.id)),
      'overrides', (select coalesce(jsonb_agg(jsonb_build_object('member_id', c.member_id, 'allowed', c.allowed, 'by', b.name, 'at', c.created_at)), '[]'::jsonb)
                    from (select distinct on (x.member_id) x.* from public.club_bar_credit x order by x.member_id, x.id desc) c
                    left join public.club_members b on b.id = c.by_member
                    where c.allowed is not null),
      'links', (select coalesce(jsonb_agg(jsonb_build_object('member_id', l.member_id, 'name', m.name, 'created_at', l.created_at, 'used_at', l.used_at) order by m.name), '[]'::jsonb)
                from public.club_bar_paylinks l join public.club_members m on m.id = l.member_id where l.revoked_at is null),
      'refunds', (select coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'member_id', r.member_id, 'name', m.name, 'amount', r.amount, 'asked_at', r.asked_at,
                    'current', (select t.paid - t.taken from public.club_bar_slates(r.member_id) t)) order by r.asked_at), '[]'::jsonb)
                  from public.club_bar_refunds r join public.club_members m on m.id = r.member_id
                  where r.status = 'asked'),
      'writeoffs', case when s.writeoff_days > 0 then (
        select coalesce(jsonb_agg(jsonb_build_object('member_id', x.member_id, 'name', x.name, 'amount', x.amount, 'since', x.since) order by x.since), '[]'::jsonb)
        from (
          select t.member_id, t.name, t.since, public.club_bar_overdue(t.member_id, s.writeoff_days) as amount
          from public.club_bar_slates() t
          where t.since is not null and t.since < now() - s.writeoff_days * interval '1 day'
        ) x
        where x.amount > 0 and not exists (
          select 1 from (select w.kept, w.amount from public.club_bar_writeoffs w where w.member_id = x.member_id order by w.created_at desc limit 1) k
          where k.kept and k.amount >= x.amount)
      ) else '[]'::jsonb end
    ) end
  );
end $$;

-- Le journal (010) montre aussi le retour à la règle générale.
create or replace function public.club_bar_credit_label(p_allowed boolean) returns text
language sql immutable set search_path = '' as $$
  select case when p_allowed is null then 'Ardoise : règle générale' when p_allowed then 'Ardoise rouverte' else 'Ardoise fermée' end
$$;

do $$
declare src text;
begin
  -- Une seule retouche dans le journal de 010 : le libellé d'un choix d'ardoise.
  select pg_get_functiondef('public.club_bar_ledger(timestamptz, timestamptz)'::regprocedure) into src;
  if position('case when c.allowed then ''Ardoise rouverte'' else ''Ardoise fermée'' end' in src) > 0 then
    execute replace(src, 'case when c.allowed then ''Ardoise rouverte'' else ''Ardoise fermée'' end', 'public.club_bar_credit_label(c.allowed)');
  end if;
end $$;

-- ── Droits d'exécution ──────────────────────────────────────────────────────
do $$
declare f record;
begin
  for f in select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where n.nspname = 'public' and p.proname in ('club_bar_price', 'club_bar_credit_ok', 'club_bar_credit_label', 'club_bar_save_item', 'club_bar_take',
             'club_bar_checkout_for', 'club_bar_checkout_open', 'club_bar_paylink', 'club_bar_paylink_info', 'club_bar_checkout_open_key',
             'club_bar_paylink_create', 'club_bar_paylink_revoke', 'club_bar_set_tarifs', 'club_bar_set_credit', 'club_bar_account') loop
    execute format('revoke all on function %s from public, anon, authenticated', f.sig);
  end loop;
end $$;

grant execute on function public.club_bar_save_item(uuid, text, text, int, boolean, boolean, int), public.club_bar_checkout_open(int),
  public.club_bar_paylink_create(uuid), public.club_bar_paylink_revoke(uuid), public.club_bar_set_tarifs(boolean, int, boolean),
  public.club_bar_set_credit(uuid, boolean), public.club_bar_account() to authenticated;
-- Le comptoir et la page du QR code n'ont pas de compte : leur clé est vérifiée à chaque appel.
grant execute on function public.club_bar_take(uuid, uuid, uuid, boolean, timestamptz, text, text), public.club_bar_paylink_info(text) to anon, authenticated;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.club_bar_checkout_open_key(text, int) to service_role;
  end if;
end $$;

commit;

notify pgrst, 'reload schema';

-- Bilan affiché à la fin.
select
  (select dual_price from public.club_bar_settings) as double_tarification,
  (select std_extra from public.club_bar_settings) as supplement_centimes,
  (select credit_std from public.club_bar_settings) as ardoise_non_premium,
  (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname in ('club_bar_price', 'club_bar_paylink_info', 'club_bar_paylink_create', 'club_bar_set_tarifs', 'club_bar_checkout_open_key')) as fonctions,
  (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname in ('club_bar_take', 'club_bar_checkout_open', 'club_bar_save_item', 'club_bar_set_credit')) as versions_uniques;
