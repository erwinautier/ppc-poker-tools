-- ════════════════════════════════════════════════════════════════════════════
--  PPC · Le Club : le compte buvette (prépayé, payé tout de suite, ou ardoise)
--
--  À exécuter UNE FOIS dans l'éditeur SQL, après 003_club_bar.sql et
--  008_club_bar_online.sql. Relançable sans risque. Relancer 003 ou 008 oblige à
--  relancer ce script ensuite (il remplace quelques-unes de leurs fonctions).
--
--  Chaque adhérent a un solde : positif, c'est une avance (prépayé) ; négatif, une
--  ardoise. Trois façons de payer, au choix :
--   · prépayé : il recharge son compte (carte, espèces, virement), chaque conso est débitée ;
--   · tout de suite : la conso et son paiement en espèces sont notés ensemble ;
--   · ardoise : il paie plus tard. Permise par défaut ; l'équipe (gestionnaires,
--     administrateurs, trésorerie) peut la fermer à quelqu'un, puis la rouvrir.
--
--  Réglages (tous désactivés au départ) :
--   · « recharge du compte » : la trésorerie ou un administrateur l'ouvre (prépaiement) ;
--   · « alcool jamais sur l'ardoise » : une boisson alcoolisée doit être payée tout de
--     suite ou couverte par le solde ;
--   · « effacer une ardoise impayée après N jours » (0 = jamais) : rien ne s'efface
--     seul, l'effacement est proposé à l'équipe, qui le valide ou garde l'ardoise.
--
--  L'avance se rembourse sur demande, intégralement : la trésorerie l'enregistre.
--  Tout est tracé : le journal de la trésorerie relit chaque opération.
-- ════════════════════════════════════════════════════════════════════════════

begin;

-- ── Tables ──────────────────────────────────────────────────────────────────

alter table public.club_bar_items add column if not exists alcohol boolean not null default false;

alter table public.club_bar_settings add column if not exists prepaid boolean not null default false;
alter table public.club_bar_settings add column if not exists alcohol_cash boolean not null default false;
alter table public.club_bar_settings add column if not exists writeoff_days int not null default 0;
alter table public.club_bar_settings drop constraint if exists club_bar_settings_writeoff_days_check;
alter table public.club_bar_settings add constraint club_bar_settings_writeoff_days_check check (writeoff_days between 0 and 3650);

-- Payée tout de suite : le paiement garde sa conso (l'annuler retire la déclaration).
alter table public.club_bar_payments add column if not exists line_id uuid unique references public.club_bar_lines (id) on delete set null;
alter table public.club_bar_payments add column if not exists by_kiosk uuid references public.club_bar_kiosks (id) on delete set null;

-- Ardoise fermée ou rouverte : la dernière ligne fait foi ; aucune ligne, ardoise permise.
create table if not exists public.club_bar_credit (
  id         bigint generated always as identity primary key,
  member_id  uuid not null references public.club_members (id) on delete cascade,
  allowed    boolean not null,
  by_member  uuid references public.club_members (id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists club_bar_credit_member on public.club_bar_credit (member_id, id desc);

-- Remboursement de l'avance : demandé par l'adhérent, ou fait directement par la trésorerie.
-- Une fois fait, une ligne « Remboursement de l'avance » remet le solde à zéro.
create table if not exists public.club_bar_refunds (
  id         uuid primary key default gen_random_uuid(),
  member_id  uuid references public.club_members (id) on delete set null,
  amount     int  not null check (amount between 1 and 100000),
  status     text not null default 'asked' check (status in ('asked', 'done', 'cancelled')),
  method     text check (method in ('cash', 'transfer')),
  asked_at   timestamptz,
  done_at    timestamptz,
  done_by    uuid references public.club_members (id) on delete set null,
  line_id    uuid unique references public.club_bar_lines (id) on delete set null,
  created_at timestamptz not null default now(),
  check (status <> 'done' or method is not null)
);
create unique index if not exists club_bar_refunds_open on public.club_bar_refunds (member_id) where status = 'asked';

-- Ardoise effacée (une ligne en moins sur l'ardoise), ou gardée par l'équipe.
create table if not exists public.club_bar_writeoffs (
  id         uuid primary key default gen_random_uuid(),
  member_id  uuid references public.club_members (id) on delete set null,
  amount     int  not null check (amount between 1 and 100000),
  days       int  not null,
  kept       boolean not null default false,
  line_id    uuid unique references public.club_bar_lines (id) on delete set null,
  by_member  uuid references public.club_members (id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists club_bar_writeoffs_member on public.club_bar_writeoffs (member_id, created_at);

alter table public.club_bar_credit    enable row level security;
alter table public.club_bar_refunds   enable row level security;
alter table public.club_bar_writeoffs enable row level security;
revoke all on public.club_bar_credit, public.club_bar_refunds, public.club_bar_writeoffs from anon, authenticated;

do $$
declare t text;
begin
  foreach t in array array['club_bar_credit', 'club_bar_refunds', 'club_bar_writeoffs'] loop
    execute format('drop trigger if exists club_bar_touch on public.%I', t);
    execute format('create trigger club_bar_touch after insert or update or delete on public.%I for each statement execute function public.club_bar_touch()', t);
  end loop;
end $$;

-- ── Règles ──────────────────────────────────────────────────────────────────

create or replace function public.club_bar_credit_ok(p_member uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((select c.allowed from public.club_bar_credit c where c.member_id = p_member order by c.id desc limit 1), true)
$$;

-- Ce que le solde couvre sans ardoise : payé (déclaré compris), moins consommé.
create or replace function public.club_bar_cover(p_member uuid) returns int
language sql stable security definer set search_path = '' as $$
  select coalesce((select s.paid + s.pending - s.taken from public.club_bar_slates(p_member) s), 0)
$$;

-- Ce qui est impayé depuis plus de p_days jours : les paiements éteignent les consos les
-- plus anciennes d'abord, donc le reste dû, moins les consos récentes.
create or replace function public.club_bar_overdue(p_member uuid, p_days int) returns int
language sql stable security definer set search_path = '' as $$
  select case when coalesce(p_days, 0) <= 0 then 0 else greatest(0, (s.taken - s.paid - s.pending) - coalesce((
    select sum(l.price) from public.club_bar_lines l
    where l.member_id = p_member and l.cancelled_at is null and l.price > 0 and l.created_at >= now() - p_days * interval '1 day'), 0))::int end
  from public.club_bar_slates(p_member) s
$$;

-- L'équipe ne décide pas pour elle-même, sauf si personne d'autre ne le peut.
create or replace function public.club_bar_not_mine_team(p_member uuid, me public.club_members) returns void
language plpgsql stable security definer set search_path = '' as $$
begin
  if p_member = me.id and exists (
    select 1 from public.club_members m
    where m.id <> me.id and m.active and m.user_id is not null and public.club_bar_manager(m)
  ) then
    raise exception 'Quelqu''un d''autre de l''équipe doit s''en occuper.';
  end if;
end $$;

-- ── Produits : la case « boisson alcoolisée » ───────────────────────────────

create or replace function public.club_bar_items_json() returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', i.id, 'name', i.name, 'emoji', i.emoji, 'price', i.price, 'active', i.active, 'sort', i.sort, 'alcohol', i.alcohol) order by i.sort, i.created_at), '[]'::jsonb)
  from public.club_bar_items i
$$;

drop function if exists public.club_bar_save_item(uuid, text, text, int, boolean);
-- p_alcohol nul : inchangé (pour un écran qui ne connaît pas encore la case).
create or replace function public.club_bar_save_item(p_id uuid, p_name text, p_emoji text, p_price int, p_active boolean, p_alcohol boolean default null) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform public.club_bar_need_manager();
  if coalesce(btrim(p_name), '') = '' then raise exception 'Indique le nom du produit.'; end if;
  if p_price is null or p_price not between 0 and 10000 then raise exception 'Prix invalide.'; end if;
  if p_id is null then
    insert into public.club_bar_items (name, emoji, price, active, sort, alcohol)
    select left(btrim(p_name), 30), left(btrim(coalesce(p_emoji, '')), 8), p_price, coalesce(p_active, true), coalesce(max(i.sort), 0) + 1, coalesce(p_alcohol, false)
    from public.club_bar_items i;
  else
    update public.club_bar_items set name = left(btrim(p_name), 30), emoji = left(btrim(coalesce(p_emoji, '')), 8), price = p_price,
      active = coalesce(p_active, true), alcohol = coalesce(p_alcohol, alcohol)
    where id = p_id;
    if not found then raise exception 'Introuvable : recharge la page.'; end if;
  end if;
end $$;

-- ── Consommer : couvert, payé tout de suite, ou sur l'ardoise ───────────────

drop function if exists public.club_bar_take(uuid, uuid, uuid, boolean, timestamptz, text);
-- p_paid = 'cash' : payée tout de suite, en espèces dans la caisse (à valider au comptage).
create or replace function public.club_bar_take(
  p_id uuid, p_member uuid, p_item uuid, p_guest boolean default false, p_at timestamptz default null, p_key text default null, p_paid text default null
) returns void
language plpgsql security definer set search_path = '' as $$
declare
  me public.club_members;
  k uuid;
  i public.club_bar_items;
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
  -- Ni payée tout de suite, ni couverte par le solde : elle va sur l'ardoise, si c'est permis.
  if p_paid is null and i.price > 0 and public.club_bar_cover(p_member) < i.price then
    if not public.club_bar_credit_ok(p_member) then
      raise exception 'Ardoise fermée : paie tout de suite, ou recharge le compte.';
    end if;
    if i.alcohol and (select s.alcohol_cash from public.club_bar_settings s) then
      raise exception 'Pas d''alcool sur l''ardoise : paie tout de suite, ou recharge le compte.';
    end if;
  end if;
  insert into public.club_bar_lines (id, member_id, item_id, label, price, guest, by_member, by_kiosk, created_at)
  values (p_id, p_member, i.id, i.name, i.price, coalesce(p_guest, false), me.id, k, v_at)
  on conflict (id) do nothing;
  if p_paid is not null and i.price > 0 then
    insert into public.club_bar_payments (member_id, amount, method, declared_by, by_kiosk, line_id, created_at)
    values (p_member, i.price, 'cash', me.id, k, p_id, v_at);
  end if;
end $$;

-- Comme 003, plus : un remboursement ne s'annule pas, et une conso payée tout de suite
-- emporte sa déclaration tant qu'elle n'est pas validée.
create or replace function public.club_bar_undo(p_line uuid, p_key text default null) returns void
language plpgsql security definer set search_path = '' as $$
declare
  me public.club_members;
  k uuid;
  l public.club_bar_lines;
begin
  if p_key is not null then k := public.club_bar_kiosk(p_key); else me := public.club_bar_me(); end if;
  select * into l from public.club_bar_lines x where x.id = p_line for update;
  if not found or (k is not null and l.by_kiosk is distinct from k) then raise exception 'Introuvable : recharge la page.'; end if;
  if k is null and l.member_id is distinct from me.id and not public.club_bar_manager(me) then
    raise exception 'Tu ne peux annuler que tes propres consommations.';
  end if;
  if exists (select 1 from public.club_bar_refunds r where r.line_id = p_line) then
    raise exception 'Un remboursement ne s''annule pas : ajoute une correction si besoin.';
  end if;
  -- Une correction : trésorerie et administrateurs, jamais la sienne.
  if l.item_id is null then
    perform public.club_bar_need_validator();
    perform public.club_bar_not_mine(l.member_id, me);
  -- Sur sa propre ardoise et au comptoir, dix minutes, y compris pour l'équipe.
  elsif (k is not null or l.member_id = me.id) and l.created_at < now() - interval '10 minutes' then
    raise exception 'Passé 10 minutes, demande à quelqu''un d''autre de l''équipe.';
  end if;
  update public.club_bar_lines set cancelled_at = now(), cancelled_by = me.id where id = p_line and cancelled_at is null;
  delete from public.club_bar_payments p where p.line_id = p_line and p.status = 'pending';
end $$;

-- Comme 003, sauf le paiement d'une conso payée tout de suite : c'est la conso qu'on annule.
create or replace function public.club_bar_withdraw(p_payment uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  me public.club_members := public.club_bar_me();
  p public.club_bar_payments;
begin
  select * into p from public.club_bar_payments x where x.id = p_payment and x.member_id = me.id and x.status = 'pending';
  if not found then raise exception 'Ce paiement ne peut plus être retiré.'; end if;
  if p.line_id is not null and exists (select 1 from public.club_bar_lines l where l.id = p.line_id and l.cancelled_at is null) then
    raise exception 'Payé avec une conso : annule plutôt la conso.';
  end if;
  delete from public.club_bar_payments where id = p.id;
end $$;

-- ── Recharger par carte (HelloAsso) ─────────────────────────────────────────

drop function if exists public.club_bar_checkout_open();
-- Sans montant : régler l'ardoise (comme 008). Avec : recharger le compte de ce montant.
create or replace function public.club_bar_checkout_open(p_amount int default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  me public.club_members := public.club_bar_me();
  v_amount int;
  c public.club_bar_checkouts;
begin
  if not (select s.online from public.club_bar_settings s) then raise exception 'Le paiement en ligne n''est pas activé.'; end if;
  if p_amount is null then
    select s.taken - s.paid - s.pending into v_amount from public.club_bar_slates(me.id) s;
    if coalesce(v_amount, 0) <= 0 then raise exception 'Rien à payer : ton ardoise est à jour.'; end if;
    if v_amount < 100 then raise exception 'Le paiement en ligne commence à 1 €.'; end if;
    if v_amount > 100000 then raise exception 'Montant trop élevé pour un paiement en ligne : vois la trésorerie.'; end if;
  else
    if not (select s.prepaid from public.club_bar_settings s) then raise exception 'La recharge du compte n''est pas ouverte.'; end if;
    if p_amount < 100 then raise exception 'La recharge commence à 1 €.'; end if;
    if p_amount > 20000 then raise exception 'Recharge limitée à 200 € : au-delà, vois la trésorerie.'; end if;
    v_amount := p_amount;
  end if;
  if (select count(*) from public.club_bar_checkouts x where x.member_id = me.id and x.created_at > now() - interval '1 hour') >= 6 then
    raise exception 'Trop de tentatives : réessaie dans une heure, ou paie autrement.';
  end if;
  delete from public.club_bar_checkouts x where x.status = 'open' and x.created_at < now() - interval '7 days';
  insert into public.club_bar_checkouts (member_id, amount) values (me.id, v_amount) returning * into c;
  return jsonb_build_object('id', c.id, 'amount', c.amount, 'kind', case when p_amount is null then 'slate' else 'topup' end);
end $$;

-- ── Pour les écrans ─────────────────────────────────────────────────────────

create or replace function public.club_bar_account() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  me public.club_members := public.club_bar_me();
  s public.club_bar_settings;
begin
  select * into s from public.club_bar_settings x where x.id;
  return jsonb_build_object(
    'prepaid', s.prepaid, 'alcoholCash', s.alcohol_cash, 'writeoffDays', s.writeoff_days,
    'credit', public.club_bar_credit_ok(me.id),
    'refund', (select jsonb_build_object('id', r.id, 'member_id', r.member_id, 'name', me.name, 'amount', r.amount, 'asked_at', r.asked_at)
               from public.club_bar_refunds r where r.member_id = me.id and r.status = 'asked'),
    'team', case when public.club_bar_manager(me) then jsonb_build_object(
      'closed', (select coalesce(jsonb_agg(jsonb_build_object('member_id', c.member_id, 'by', b.name, 'at', c.created_at)), '[]'::jsonb)
                 from (select distinct on (x.member_id) x.* from public.club_bar_credit x order by x.member_id, x.id desc) c
                 left join public.club_members b on b.id = c.by_member
                 where not c.allowed),
      'refunds', (select coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'member_id', r.member_id, 'name', m.name, 'amount', r.amount, 'asked_at', r.asked_at,
                    'current', (select t.paid - t.taken from public.club_bar_slates(r.member_id) t)) order by r.asked_at), '[]'::jsonb)
                  from public.club_bar_refunds r join public.club_members m on m.id = r.member_id
                  where r.status = 'asked'),
      -- À effacer : impayé depuis plus de N jours, sauf si l'équipe a déjà gardé ce montant.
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

-- ── Réglages ────────────────────────────────────────────────────────────────

-- Recharge et règle de l'alcool : trésorerie et administrateurs. Nul : inchangé.
create or replace function public.club_bar_set_account(p_prepaid boolean, p_alcohol boolean) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform public.club_bar_need_validator();
  update public.club_bar_settings set prepaid = coalesce(p_prepaid, prepaid), alcohol_cash = coalesce(p_alcohol, alcohol_cash), rev = rev + 1 where id;
end $$;

-- Effacement : toute l'équipe (gestionnaires, administrateurs, trésorerie). 0 = jamais.
create or replace function public.club_bar_set_writeoff(p_days int) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform public.club_bar_need_manager();
  if p_days is null or p_days not between 0 and 3650 then raise exception 'Durée invalide.'; end if;
  update public.club_bar_settings set writeoff_days = p_days, rev = rev + 1 where id;
end $$;

-- Fermer ou rouvrir l'ardoise de quelqu'un : l'équipe, jamais la sienne.
create or replace function public.club_bar_set_credit(p_member uuid, p_allowed boolean) returns void
language plpgsql security definer set search_path = '' as $$
declare me public.club_members := public.club_bar_need_manager();
begin
  if p_allowed is null then raise exception 'Choix invalide.'; end if;
  if p_member = me.id then raise exception 'Quelqu''un d''autre de l''équipe doit s''en occuper.'; end if;
  if not exists (select 1 from public.club_members m where m.id = p_member) then raise exception 'Cet adhérent n''existe plus.'; end if;
  if public.club_bar_credit_ok(p_member) = p_allowed then return; end if;
  insert into public.club_bar_credit (member_id, allowed, by_member) values (p_member, p_allowed, me.id);
end $$;

-- ── Rembourser l'avance ─────────────────────────────────────────────────────

create or replace function public.club_bar_refund_ask() returns int
language plpgsql security definer set search_path = '' as $$
declare
  me public.club_members := public.club_bar_me();
  v int;
begin
  select s.paid - s.taken into v from public.club_bar_slates(me.id) s;
  if coalesce(v, 0) <= 0 then raise exception 'Tu n''as pas d''avance à rembourser.'; end if;
  if exists (select 1 from public.club_bar_refunds r where r.member_id = me.id and r.status = 'asked') then
    raise exception 'Ta demande de remboursement est déjà en cours.';
  end if;
  insert into public.club_bar_refunds (member_id, amount, asked_at) values (me.id, v, now());
  return v;
end $$;

create or replace function public.club_bar_refund_cancel() returns void
language plpgsql security definer set search_path = '' as $$
declare me public.club_members := public.club_bar_me();
begin
  update public.club_bar_refunds set status = 'cancelled' where member_id = me.id and status = 'asked';
  if not found then raise exception 'Aucune demande en cours.'; end if;
end $$;

-- La trésorerie a rendu l'avance (toute l'avance du moment) : le solde revient à zéro.
create or replace function public.club_bar_refund(p_member uuid, p_method text) returns int
language plpgsql security definer set search_path = '' as $$
declare
  me public.club_members := public.club_bar_need_validator();
  v int;
  v_line uuid := gen_random_uuid();
begin
  perform public.club_bar_not_mine(p_member, me);
  if p_method is null or p_method not in ('cash', 'transfer') then raise exception 'Remboursement en espèces ou par virement.'; end if;
  if not exists (select 1 from public.club_members m where m.id = p_member) then raise exception 'Cet adhérent n''existe plus.'; end if;
  select s.paid - s.taken into v from public.club_bar_slates(p_member) s;
  if coalesce(v, 0) <= 0 then raise exception 'Pas d''avance à rembourser.'; end if;
  insert into public.club_bar_lines (id, member_id, label, price, by_member)
  values (v_line, p_member, case when p_method = 'cash' then 'Remboursement de l''avance (espèces)' else 'Remboursement de l''avance (virement)' end, v, me.id);
  update public.club_bar_refunds set status = 'done', amount = v, method = p_method, done_at = now(), done_by = me.id, line_id = v_line
  where member_id = p_member and status = 'asked';
  if not found then
    insert into public.club_bar_refunds (member_id, amount, status, method, done_at, done_by, line_id)
    values (p_member, v, 'done', p_method, now(), me.id, v_line);
  end if;
  return v;
end $$;

-- ── Effacer une ardoise impayée depuis trop longtemps ───────────────────────

-- p_keep : l'équipe garde l'ardoise (la proposition revient si l'impayé grossit).
create or replace function public.club_bar_writeoff(p_member uuid, p_keep boolean default false) returns int
language plpgsql security definer set search_path = '' as $$
declare
  me public.club_members := public.club_bar_need_manager();
  v_days int := (select s.writeoff_days from public.club_bar_settings s);
  v int;
  v_line uuid := gen_random_uuid();
begin
  if coalesce(v_days, 0) = 0 then raise exception 'L''effacement des ardoises n''est pas activé.'; end if;
  perform public.club_bar_not_mine_team(p_member, me);
  if not exists (select 1 from public.club_members m where m.id = p_member) then raise exception 'Cet adhérent n''existe plus.'; end if;
  v := public.club_bar_overdue(p_member, v_days);
  if coalesce(v, 0) <= 0 then raise exception 'Rien d''impayé depuis plus de % jours.', v_days; end if;
  if coalesce(p_keep, false) then
    insert into public.club_bar_writeoffs (member_id, amount, days, kept, by_member) values (p_member, v, v_days, true, me.id);
    return 0;
  end if;
  insert into public.club_bar_lines (id, member_id, label, price, by_member)
  values (v_line, p_member, format('Ardoise effacée (impayé depuis plus de %s jours)', v_days), -v, me.id);
  insert into public.club_bar_writeoffs (member_id, amount, days, line_id, by_member) values (p_member, v, v_days, v_line, me.id);
  return v;
end $$;

-- ── Le journal de la trésorerie ─────────────────────────────────────────────

-- Toutes les opérations de la période, avec leur effet sur le solde et le solde après ;
-- les avances et les ardoises du moment ; les encaissements par moyen de paiement.
create or replace function public.club_bar_ledger(p_from timestamptz, p_to timestamptz) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare r jsonb;
begin
  perform public.club_bar_need_manager();
  with ev as (
    select l.created_at as at, 1 as ord, l.id, l.member_id,
      case when f.id is not null then 'refund' when w.id is not null then 'writeoff' when l.item_id is null then 'correction' else 'conso' end as kind,
      l.label || case when l.guest then ' (invité)' else '' end as label,
      f.method, -l.price as amount,
      case when l.cancelled_at is null then 'ok' else 'cancelled' end as status,
      l.cancelled_at is null as counts,
      coalesce(k.name, b.name) as by_name, null::text as decided_by
    from public.club_bar_lines l
    left join public.club_bar_refunds f on f.line_id = l.id
    left join public.club_bar_writeoffs w on w.line_id = l.id
    left join public.club_bar_kiosks k on k.id = l.by_kiosk
    left join public.club_members b on b.id = l.by_member
    union all
    select p.created_at, 2, p.id, p.member_id, 'payment',
      case when p.line_id is not null then 'Payé avec la conso' when p.method = 'online' then 'Paiement HelloAsso' else 'Paiement' end,
      p.method, p.amount, p.status, p.status = 'validated', coalesce(k.name, b.name), d.name
    from public.club_bar_payments p
    left join public.club_bar_kiosks k on k.id = p.by_kiosk
    left join public.club_members b on b.id = p.declared_by
    left join public.club_members d on d.id = p.decided_by
    union all
    select c.created_at, 3, null, c.member_id, 'credit', case when c.allowed then 'Ardoise rouverte' else 'Ardoise fermée' end,
      null, 0, 'ok', false, b.name, null
    from public.club_bar_credit c left join public.club_members b on b.id = c.by_member
  ), run as (
    select ev.*, case when ev.member_id is not null then
      sum(case when ev.counts then ev.amount else 0 end) over (partition by ev.member_id order by ev.at, ev.ord, ev.id rows unbounded preceding) end as balance
    from ev
  ), shown as (
    select run.*, coalesce(m.name, 'Fiche supprimée') as name
    from run left join public.club_members m on m.id = run.member_id
    where run.at >= p_from and run.at < p_to
  )
  select jsonb_build_object(
    'entries', (select coalesce(jsonb_agg(jsonb_build_object('at', x.at, 'member_id', x.member_id, 'name', x.name, 'kind', x.kind, 'label', x.label,
                  'method', x.method, 'amount', x.amount, 'status', x.status, 'balance', x.balance, 'by', x.by_name, 'decided_by', x.decided_by)
                  order by x.at desc, x.ord desc), '[]'::jsonb)
                from (select * from shown order by shown.at desc, shown.ord desc limit 3000) x),
    'truncated', (select count(*) > 3000 from shown),
    'balances', (select jsonb_build_object(
                   'advances', coalesce(sum(greatest(s.paid - s.taken, 0)), 0), 'advanceCount', count(*) filter (where s.paid > s.taken),
                   'debts', coalesce(sum(greatest(s.taken - s.paid, 0)), 0), 'debtCount', count(*) filter (where s.taken > s.paid),
                   'pending', coalesce(sum(s.pending), 0))
                 from public.club_bar_slates() s),
    'payments', (select coalesce(jsonb_agg(jsonb_build_object('method', x.method, 'validated', x.v, 'pending', x.p, 'count', x.n) order by x.method), '[]'::jsonb)
                 from (select p.method, coalesce(sum(p.amount) filter (where p.status = 'validated'), 0) as v,
                         coalesce(sum(p.amount) filter (where p.status = 'pending'), 0) as p, count(*) filter (where p.status <> 'refused') as n
                       from public.club_bar_payments p where p.created_at >= p_from and p.created_at < p_to group by p.method) x),
    'refunds', (select coalesce(jsonb_agg(jsonb_build_object('method', x.method, 'amount', x.a, 'count', x.n) order by x.method), '[]'::jsonb)
                from (select f.method, sum(f.amount) as a, count(*) as n from public.club_bar_refunds f
                      where f.status = 'done' and f.done_at >= p_from and f.done_at < p_to group by f.method) x),
    'sales', (select coalesce(sum(l.price), 0) from public.club_bar_lines l
              where l.item_id is not null and l.cancelled_at is null and l.created_at >= p_from and l.created_at < p_to),
    'writeoffs', (select coalesce(sum(-l.price), 0) from public.club_bar_writeoffs w join public.club_bar_lines l on l.id = w.line_id
                  where l.cancelled_at is null and l.created_at >= p_from and l.created_at < p_to),
    'corrections', (select coalesce(sum(l.price), 0) from public.club_bar_lines l
                    where l.item_id is null and l.cancelled_at is null and l.created_at >= p_from and l.created_at < p_to
                      and not exists (select 1 from public.club_bar_refunds f where f.line_id = l.id)
                      and not exists (select 1 from public.club_bar_writeoffs w where w.line_id = l.id))
  ) into r;
  return r;
end $$;

-- ── Droits d'exécution ──────────────────────────────────────────────────────
do $$
declare f record;
begin
  for f in select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where n.nspname = 'public' and p.proname in ('club_bar_credit_ok', 'club_bar_cover', 'club_bar_overdue', 'club_bar_not_mine_team',
             'club_bar_save_item', 'club_bar_take', 'club_bar_checkout_open', 'club_bar_account', 'club_bar_set_account', 'club_bar_set_writeoff',
             'club_bar_set_credit', 'club_bar_refund_ask', 'club_bar_refund_cancel', 'club_bar_refund', 'club_bar_writeoff', 'club_bar_ledger') loop
    execute format('revoke all on function %s from public, anon, authenticated', f.sig);
  end loop;
end $$;

grant execute on function public.club_bar_save_item(uuid, text, text, int, boolean, boolean), public.club_bar_checkout_open(int),
  public.club_bar_account(), public.club_bar_set_account(boolean, boolean), public.club_bar_set_writeoff(int),
  public.club_bar_set_credit(uuid, boolean), public.club_bar_refund_ask(), public.club_bar_refund_cancel(),
  public.club_bar_refund(uuid, text), public.club_bar_writeoff(uuid, boolean), public.club_bar_ledger(timestamptz, timestamptz) to authenticated;
-- La tablette n'a pas de compte : sa clé est vérifiée à chaque appel.
grant execute on function public.club_bar_take(uuid, uuid, uuid, boolean, timestamptz, text, text) to anon, authenticated;

commit;

notify pgrst, 'reload schema';

-- Bilan affiché à la fin.
select
  (select prepaid from public.club_bar_settings) as recharge_ouverte,
  (select alcohol_cash from public.club_bar_settings) as alcool_jamais_sur_ardoise,
  (select writeoff_days from public.club_bar_settings) as effacement_jours,
  (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname in ('club_bar_account', 'club_bar_ledger', 'club_bar_refund', 'club_bar_writeoff', 'club_bar_set_credit')) as fonctions,
  (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname in ('club_bar_take', 'club_bar_checkout_open', 'club_bar_save_item')) as versions_uniques;
