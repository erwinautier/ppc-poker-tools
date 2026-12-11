-- ════════════════════════════════════════════════════════════════════════════
--  PPC · Le Club : les gestes entre adhérents, à la buvette
--   1. se faire offrir une conso par un autre adhérent ;
--   2. régler l'ardoise de quelqu'un d'autre.
--
--  À exécuter UNE FOIS dans l'éditeur SQL, après 010_club_bar_account.sql (et 011,
--  012, 017 s'ils sont passés). Relançable sans risque : il ne supprime aucune donnée.
--  Relancer 003 ou 017 oblige à relancer ce script ensuite (il remplace la liste des
--  consos de 003 et complète la fusion des fiches de 017).
--
--  Alice a pris une bière ; Bob l'invite. Alice demande à Bob, depuis sa conso (sur le
--  coup ou après), de la lui offrir. Bob reçoit la demande dans l'application :
--   · il accepte : la conso passe sur son ardoise, au prix noté pour Alice (le
--     supplément d'un non-premium reste dû), avec les règles de SON ardoise (fermée,
--     alcool) ; il peut aussi la payer tout de suite en espèces ;
--   · il refuse, ou ne répond pas sous 48 heures : la conso reste à Alice.
--  Tant que Bob n'a pas accepté, la conso est sur l'ardoise d'Alice : le club ne perd
--  rien. Alice peut annuler sa demande, ou la conso dans les dix minutes.
--
--  Une conso s'offre une fois, dans les trois jours, si elle est payante, n'est pas
--  déjà payée tout de suite, et seulement à un adhérent qui a l'application.
--
--  Régler l'ardoise de quelqu'un : Alice propose à Bob de régler toute son ardoise
--  (avec un plafond, si elle veut), en signant ou en restant discrète (« quelqu'un du
--  club » ; la trésorerie, elle, voit toujours qui), avec un petit mot si elle veut.
--  Alice ne voit jamais l'ardoise de Bob : Bob reçoit la proposition et l'accepte ou
--  non. S'il accepte, le montant de son ardoise à cet instant (au plus le plafond)
--  passe de son compte à celui d'Alice, qui le règle ensuite comme d'habitude ; Alice
--  découvre le montant à ce moment-là. Sans réponse sous 48 heures, la proposition
--  expire. Un règlement fait ne s'annule pas : la trésorerie ajoute une correction.
-- ════════════════════════════════════════════════════════════════════════════

begin;

-- ════════════════════════════════════════════════════════════════════════════
--  1. Se faire offrir une conso
-- ════════════════════════════════════════════════════════════════════════════

-- ── La table ────────────────────────────────────────────────────────────────

-- Une demande : « from » a bu et demande, « to » offre. L'état « en attente » d'une
-- demande trop vieille, ou dont la conso a été annulée, se lit avec club_bar_offer_state.
create table if not exists public.club_bar_offers (
  id          uuid primary key default gen_random_uuid(),
  line_id     uuid not null references public.club_bar_lines (id) on delete cascade,
  from_member uuid not null references public.club_members (id) on delete cascade,
  to_member   uuid not null references public.club_members (id) on delete cascade,
  status      text not null default 'pending' check (status in ('pending', 'accepted', 'refused', 'cancelled', 'expired')),
  created_at  timestamptz not null default now(),
  -- La fenêtre « on te demande d'offrir » a été vue (elle ne revient plus d'elle-même).
  seen_at     timestamptz,
  decided_at  timestamptz
);
-- Une demande en cours par conso, et une conso n'est offerte qu'une fois.
create unique index if not exists club_bar_offers_open on public.club_bar_offers (line_id) where status = 'pending';
create unique index if not exists club_bar_offers_done on public.club_bar_offers (line_id) where status = 'accepted';
create index if not exists club_bar_offers_to on public.club_bar_offers (to_member, status);
create index if not exists club_bar_offers_from on public.club_bar_offers (from_member, created_at);

alter table public.club_bar_offers enable row level security;
revoke all on public.club_bar_offers from anon, authenticated;

-- Le signal du temps réel : celui qui offre voit la demande arriver.
drop trigger if exists club_bar_touch on public.club_bar_offers;
create trigger club_bar_touch after insert or update or delete on public.club_bar_offers
  for each statement execute function public.club_bar_touch();

-- ── Règles ──────────────────────────────────────────────────────────────────

-- L'état réel : sans réponse sous 48 heures, expirée ; conso annulée entre-temps, caduque.
create or replace function public.club_bar_offer_state(o public.club_bar_offers) returns text
language sql stable security definer set search_path = '' as $$
  select case
    when o.status <> 'pending' then o.status
    when o.created_at < now() - interval '48 hours' then 'expired'
    when not exists (select 1 from public.club_bar_lines l
                     where l.id = o.line_id and l.cancelled_at is null and l.member_id = o.from_member) then 'cancelled'
    else 'pending' end
$$;

create or replace function public.club_bar_offer_json(o public.club_bar_offers) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('id', o.id, 'line_id', o.line_id, 'label', l.label, 'emoji', coalesce(i.emoji, ''), 'price', l.price,
    'guest', l.guest, 'taken_at', l.created_at, 'from_id', o.from_member, 'from', f.name, 'to_id', o.to_member, 'to', t.name,
    'status', public.club_bar_offer_state(o), 'created_at', o.created_at, 'decided_at', o.decided_at,
    'seen', o.seen_at is not null, 'expires_at', o.created_at + interval '48 hours')
  from public.club_bar_lines l
  left join public.club_bar_items i on i.id = l.item_id
  left join public.club_members f on f.id = o.from_member
  left join public.club_members t on t.id = o.to_member
  where l.id = o.line_id
$$;

-- ── Ce que voit la personne connectée ───────────────────────────────────────

-- Ses demandes de la semaine, celles qui l'attendent, et à qui elle peut demander.
create or replace function public.club_bar_offers() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare me public.club_members := public.club_bar_me();
begin
  return jsonb_build_object(
    'asked', (select coalesce(jsonb_agg(public.club_bar_offer_json(s.o) order by (s.o).created_at desc), '[]'::jsonb) from (
      select x as o from public.club_bar_offers x
      where x.from_member = me.id and x.created_at > now() - interval '7 days' order by x.created_at desc limit 50) s),
    'received', (select coalesce(jsonb_agg(public.club_bar_offer_json(s.o) order by (s.o).created_at), '[]'::jsonb) from (
      select x as o from public.club_bar_offers x
      where x.to_member = me.id and x.status = 'pending' and public.club_bar_offer_state(x) = 'pending') s),
    'people', (select coalesce(jsonb_agg(jsonb_build_object('id', m.id, 'name', m.name) order by m.name), '[]'::jsonb)
      from public.club_members m where m.active and m.user_id is not null and m.id <> me.id)
  );
end $$;

-- ── Demander, annuler, répondre ─────────────────────────────────────────────

-- Celui qui a bu demande à un autre adhérent de lui offrir sa conso. Rend l'identifiant.
create or replace function public.club_bar_offer_ask(p_line uuid, p_to uuid) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  me public.club_members := public.club_bar_me();
  l public.club_bar_lines;
  t public.club_members;
  o public.club_bar_offers;
  v_id uuid;
begin
  select * into l from public.club_bar_lines x where x.id = p_line for update;
  if not found or l.member_id is distinct from me.id then raise exception 'Introuvable : recharge la page.'; end if;
  if l.cancelled_at is not null then raise exception 'Cette conso est annulée.'; end if;
  if l.item_id is null or l.price <= 0 then raise exception 'Seule une conso payante peut être offerte.'; end if;
  if exists (select 1 from public.club_bar_offers x where x.line_id = l.id and x.status = 'accepted') then
    raise exception 'Cette conso a déjà été offerte.';
  end if;
  if exists (select 1 from public.club_bar_payments p where p.line_id = l.id) then
    raise exception 'Payée tout de suite : elle ne peut plus être offerte.';
  end if;
  if l.created_at < now() - interval '3 days' then raise exception 'Passé 3 jours, une conso ne peut plus être offerte.'; end if;
  -- Une demande à la fois ; une demande restée sans réponse laisse la place.
  select * into o from public.club_bar_offers x where x.line_id = l.id and x.status = 'pending';
  if found then
    if public.club_bar_offer_state(o) = 'pending' then
      raise exception 'Déjà demandé à % : annule d''abord cette demande.', (select m.name from public.club_members m where m.id = o.to_member);
    end if;
    update public.club_bar_offers set status = 'expired' where id = o.id;
  end if;
  if p_to = me.id then raise exception 'Choisis quelqu''un d''autre que toi.'; end if;
  select * into t from public.club_members m where m.id = p_to;
  if not found or not t.active then raise exception 'Cet adhérent n''existe plus.'; end if;
  if t.user_id is null then raise exception '% n''a pas l''application : il ne pourrait pas répondre.', t.name; end if;
  insert into public.club_bar_offers (line_id, from_member, to_member) values (l.id, me.id, t.id) returning id into v_id;
  return v_id;
end $$;

create or replace function public.club_bar_offer_cancel(p_offer uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare me public.club_members := public.club_bar_me();
begin
  update public.club_bar_offers set status = 'cancelled', decided_at = now()
  where id = p_offer and from_member = me.id and status = 'pending';
  if not found then raise exception 'Cette demande a déjà reçu une réponse : recharge la page.'; end if;
end $$;

-- Celui qui offre accepte (la conso passe sur son ardoise, ou payée tout de suite en
-- espèces) ou refuse (elle reste à celui qui a bu).
create or replace function public.club_bar_offer_answer(p_offer uuid, p_ok boolean, p_paid text default null) returns void
language plpgsql security definer set search_path = '' as $$
declare
  me public.club_members := public.club_bar_me();
  o public.club_bar_offers;
  l public.club_bar_lines;
  v_from text;
  v_alcohol boolean;
begin
  select * into o from public.club_bar_offers x where x.id = p_offer and x.to_member = me.id for update;
  if not found then raise exception 'Introuvable : recharge la page.'; end if;
  select m.name into v_from from public.club_members m where m.id = o.from_member;
  -- La conso ne doit pas changer pendant la réponse (annulée, payée).
  select * into l from public.club_bar_lines x where x.id = o.line_id for update;
  case public.club_bar_offer_state(o)
    when 'pending' then null;
    when 'expired' then raise exception 'Demande expirée (plus de 48 heures) : la conso reste à %.', v_from;
    when 'cancelled' then raise exception '% a annulé sa demande.', v_from;
    else raise exception 'Tu as déjà répondu à cette demande.';
  end case;
  if not coalesce(p_ok, false) then
    update public.club_bar_offers set status = 'refused', decided_at = now(), seen_at = coalesce(seen_at, now()) where id = o.id;
    return;
  end if;
  if p_paid is not null and p_paid <> 'cash' then raise exception 'Paiement tout de suite : en espèces.'; end if;
  if exists (select 1 from public.club_bar_payments p where p.line_id = l.id) then raise exception 'Cette conso a déjà été payée.'; end if;
  -- Les règles de l'ardoise de celui qui offre, comme s'il prenait la conso lui-même.
  if p_paid is null and public.club_bar_cover(me.id) < l.price then
    if not public.club_bar_credit_ok(me.id) then
      raise exception 'Ardoise fermée : paie tout de suite, ou recharge le compte.';
    end if;
    select i.alcohol into v_alcohol from public.club_bar_items i where i.id = l.item_id;
    if coalesce(v_alcohol, false) and (select s.alcohol_cash from public.club_bar_settings s where s.id) then
      raise exception 'Pas d''alcool sur l''ardoise : paie tout de suite, ou recharge le compte.';
    end if;
  end if;
  update public.club_bar_lines set member_id = me.id where id = l.id;
  update public.club_bar_offers set status = 'accepted', decided_at = now(), seen_at = coalesce(seen_at, now()) where id = o.id;
  if p_paid is not null then
    insert into public.club_bar_payments (member_id, amount, method, declared_by, line_id)
    values (me.id, l.price, 'cash', me.id, l.id);
  end if;
end $$;

-- « Plus tard » : la fenêtre ne revient plus ; les demandes restent dans la buvette.
create or replace function public.club_bar_offer_seen() returns void
language plpgsql security definer set search_path = '' as $$
declare me public.club_members := public.club_bar_me();
begin
  update public.club_bar_offers set seen_at = now() where to_member = me.id and status = 'pending' and seen_at is null;
end $$;

-- ════════════════════════════════════════════════════════════════════════════
--  2. Régler l'ardoise de quelqu'un d'autre
-- ════════════════════════════════════════════════════════════════════════════

-- « from » propose de régler l'ardoise de « to ». Le montant n'est fixé qu'à l'acceptation :
-- deux lignes le font passer d'un compte à l'autre (from_line chez celui qui paie, to_line
-- chez celui dont l'ardoise est réglée).
create table if not exists public.club_bar_gifts (
  id          uuid primary key default gen_random_uuid(),
  from_member uuid not null references public.club_members (id) on delete cascade,
  to_member   uuid not null references public.club_members (id) on delete cascade,
  -- Signé ou « quelqu'un du club » (pour celui qui reçoit ; la trésorerie voit qui).
  anonymous   boolean not null default false,
  -- Au plus ce montant ; nul : toute l'ardoise.
  cap         int check (cap is null or cap between 100 and 100000),
  note        text not null default '' check (char_length(note) <= 140),
  status      text not null default 'pending' check (status in ('pending', 'accepted', 'refused', 'cancelled', 'expired')),
  amount      int check (amount is null or amount between 1 and 100000),
  from_line   uuid unique references public.club_bar_lines (id) on delete set null,
  to_line     uuid unique references public.club_bar_lines (id) on delete set null,
  created_at  timestamptz not null default now(),
  seen_at     timestamptz,
  decided_at  timestamptz
);
-- Une proposition en cours à la fois, de l'un à l'autre.
create unique index if not exists club_bar_gifts_open on public.club_bar_gifts (from_member, to_member) where status = 'pending';
create index if not exists club_bar_gifts_to on public.club_bar_gifts (to_member, status);
create index if not exists club_bar_gifts_from on public.club_bar_gifts (from_member, created_at);

alter table public.club_bar_gifts enable row level security;
revoke all on public.club_bar_gifts from anon, authenticated;

drop trigger if exists club_bar_touch on public.club_bar_gifts;
create trigger club_bar_touch after insert or update or delete on public.club_bar_gifts
  for each statement execute function public.club_bar_touch();

-- Un règlement fait ne s'annule pas (ni par « Annuler », ni par l'équipe) : ses deux
-- lignes vont ensemble. Comme un remboursement, il se corrige par une correction.
create or replace function public.club_bar_gift_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.cancelled_at is not null and old.cancelled_at is null
     and exists (select 1 from public.club_bar_gifts g where g.from_line = old.id or g.to_line = old.id) then
    raise exception 'Un règlement d''ardoise ne s''annule pas : ajoute une correction si besoin.';
  end if;
  return new;
end $$;
drop trigger if exists club_bar_gift_guard on public.club_bar_lines;
create trigger club_bar_gift_guard before update of cancelled_at on public.club_bar_lines
  for each row execute function public.club_bar_gift_guard();

create or replace function public.club_bar_gift_state(g public.club_bar_gifts) returns text
language sql stable security definer set search_path = '' as $$
  select case when g.status = 'pending' and g.created_at < now() - interval '48 hours' then 'expired' else g.status end
$$;

-- Ce qui serait réglé maintenant : l'ardoise (déclarations en attente déduites), au plus
-- le plafond ; si l'ardoise de celui qui paie est fermée, au plus son avance.
create or replace function public.club_bar_gift_amount(g public.club_bar_gifts) returns int
language sql stable security definer set search_path = '' as $$
  select greatest(0, least(
    coalesce((select s.taken - s.paid - s.pending from public.club_bar_slates(g.to_member) s), 0),
    coalesce(g.cap, 100000),
    case when public.club_bar_credit_ok(g.from_member) then 100000 else greatest(0, public.club_bar_cover(g.from_member)) end
  ))::int
$$;

-- Ses propositions des 30 derniers jours (le montant, seulement une fois acceptée), et
-- celles qu'on lui fait (celui qui propose discrètement n'y est pas nommé).
create or replace function public.club_bar_gifts() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  me public.club_members := public.club_bar_me();
  v_due int := coalesce((select s.taken - s.paid - s.pending from public.club_bar_slates(me.id) s), 0);
begin
  return jsonb_build_object(
    'asked', (select coalesce(jsonb_agg(jsonb_build_object('id', g.id, 'to_id', g.to_member, 'to', t.name, 'anonymous', g.anonymous,
        'cap', g.cap, 'note', g.note, 'status', g.state, 'amount', g.amount,
        'created_at', g.created_at, 'decided_at', g.decided_at, 'expires_at', g.created_at + interval '48 hours') order by g.created_at desc), '[]'::jsonb)
      from (select x.*, public.club_bar_gift_state(x) as state from public.club_bar_gifts x where x.from_member = me.id and x.created_at > now() - interval '30 days'
            order by x.created_at desc limit 30) g
      left join public.club_members t on t.id = g.to_member),
    'received', (select coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'from', case when r.anonymous then null else f.name end,
        'anonymous', r.anonymous, 'cap', r.cap, 'note', r.note, 'amount', r.amount_now, 'due', v_due, 'status', 'pending',
        'created_at', r.created_at, 'seen', r.seen_at is not null, 'expires_at', r.created_at + interval '48 hours') order by r.created_at), '[]'::jsonb)
      from (select x.*, public.club_bar_gift_amount(x) as amount_now from public.club_bar_gifts x
            where x.to_member = me.id and x.status = 'pending' and public.club_bar_gift_state(x) = 'pending') r
      left join public.club_members f on f.id = r.from_member
      where r.amount_now > 0)
  );
end $$;

-- Proposer de régler l'ardoise de quelqu'un. Rend l'identifiant.
create or replace function public.club_bar_gift_ask(p_to uuid, p_cap int default null, p_anonymous boolean default false, p_note text default '')
returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  me public.club_members := public.club_bar_me();
  t public.club_members;
  g public.club_bar_gifts;
  v_note text := left(btrim(regexp_replace(coalesce(p_note, ''), '\s+', ' ', 'g')), 140);
  v_id uuid;
begin
  if p_to = me.id then raise exception 'Choisis quelqu''un d''autre que toi : ton ardoise, tu la règles depuis ton solde.'; end if;
  select * into t from public.club_members m where m.id = p_to;
  if not found or not t.active then raise exception 'Cet adhérent n''existe plus.'; end if;
  if t.user_id is null then raise exception '% n''a pas l''application : il ne pourrait pas accepter.', t.name; end if;
  if p_cap is not null and (p_cap < 100 or p_cap > 100000) then raise exception 'Plafond : de 1 € à 1 000 €.'; end if;
  if not public.club_bar_credit_ok(me.id) and public.club_bar_cover(me.id) <= 0 then
    raise exception 'Ton ardoise est fermée : recharge ton compte pour régler celle de quelqu''un d''autre.';
  end if;
  if coalesce((select s.taken - s.paid - s.pending from public.club_bar_slates(t.id) s), 0) <= 0 then
    raise exception '% n''a rien à régler en ce moment.', t.name;
  end if;
  select * into g from public.club_bar_gifts x where x.from_member = me.id and x.to_member = t.id and x.status = 'pending';
  if found then
    if public.club_bar_gift_state(g) = 'pending' then
      raise exception 'Tu as déjà fait une proposition à % : attends sa réponse, ou retire-la.', t.name;
    end if;
    update public.club_bar_gifts set status = 'expired' where id = g.id;
  end if;
  insert into public.club_bar_gifts (from_member, to_member, anonymous, cap, note)
  values (me.id, t.id, coalesce(p_anonymous, false), p_cap, v_note) returning id into v_id;
  return v_id;
end $$;

create or replace function public.club_bar_gift_cancel(p_gift uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare me public.club_members := public.club_bar_me();
begin
  update public.club_bar_gifts set status = 'cancelled', decided_at = now()
  where id = p_gift and from_member = me.id and status = 'pending';
  if not found then raise exception 'Cette proposition a déjà reçu une réponse : recharge la page.'; end if;
end $$;

-- Accepter (le montant de l'ardoise, au plus le plafond, passe sur le compte de celui qui
-- paie ; rend ce montant) ou refuser (rend 0).
create or replace function public.club_bar_gift_answer(p_gift uuid, p_ok boolean) returns int
language plpgsql security definer set search_path = '' as $$
declare
  me public.club_members := public.club_bar_me();
  g public.club_bar_gifts;
  f public.club_members;
  v int;
  v_from text;
  v_to uuid := gen_random_uuid();
  v_back uuid := gen_random_uuid();
begin
  -- Une réponse à la fois pour cette ardoise : deux propositions acceptées ensemble ne la règlent pas deux fois.
  perform 1 from public.club_members m where m.id = me.id for update;
  select * into g from public.club_bar_gifts x where x.id = p_gift and x.to_member = me.id for update;
  if not found then raise exception 'Introuvable : recharge la page.'; end if;
  select * into f from public.club_members m where m.id = g.from_member;
  v_from := case when g.anonymous then 'Quelqu''un du club' else f.name end;
  case public.club_bar_gift_state(g)
    when 'pending' then null;
    when 'expired' then raise exception 'Proposition expirée (plus de 48 heures).';
    when 'cancelled' then raise exception '% a retiré sa proposition.', v_from;
    else raise exception 'Tu as déjà répondu à cette proposition.';
  end case;
  if not coalesce(p_ok, false) then
    update public.club_bar_gifts set status = 'refused', decided_at = now(), seen_at = coalesce(seen_at, now()) where id = g.id;
    return 0;
  end if;
  if not f.active then raise exception 'Cette proposition ne peut plus aboutir.'; end if;
  v := public.club_bar_gift_amount(g);
  if v <= 0 then
    if coalesce((select s.taken - s.paid - s.pending from public.club_bar_slates(me.id) s), 0) <= 0 then
      raise exception 'Ton ardoise est déjà réglée : rien à accepter.';
    end if;
    raise exception 'Cette proposition ne peut plus aboutir.';
  end if;
  insert into public.club_bar_lines (id, member_id, item_id, label, price, by_member)
  values (v_to, me.id, null, 'Ardoise réglée par ' || case when g.anonymous then 'quelqu''un du club' else f.name end, -v, f.id),
         (v_back, f.id, null, 'Ardoise ' || case when me.name ~* '^[aeiouyhàâäéèêëîïôöùûü]' then 'd''' else 'de ' end || me.name || ' réglée', v, f.id);
  update public.club_bar_gifts set status = 'accepted', amount = v, to_line = v_to, from_line = v_back,
    decided_at = now(), seen_at = coalesce(seen_at, now()) where id = g.id;
  return v;
end $$;

create or replace function public.club_bar_gift_seen() returns void
language plpgsql security definer set search_path = '' as $$
declare me public.club_members := public.club_bar_me();
begin
  update public.club_bar_gifts set seen_at = now() where to_member = me.id and status = 'pending' and seen_at is null;
end $$;

-- ════════════════════════════════════════════════════════════════════════════
--  Commun : la liste des consos
-- ════════════════════════════════════════════════════════════════════════════

-- Comme 003, plus : une conso payée tout de suite (« paid »), offerte à quelqu'un (« for »,
-- sur l'ardoise de celui qui offre) ou par quelqu'un (« offered_by », chez celui qui a bu :
-- elle n'est plus sur son ardoise, mais il la voit).
create or replace function public.club_bar_lines_json(p_member uuid, p_limit int) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(x.j order by x.created_at desc), '[]'::jsonb) from (
    select l.created_at, jsonb_build_object('id', l.id, 'item_id', l.item_id, 'label', l.label, 'price', l.price, 'guest', l.guest,
      'created_at', l.created_at, 'cancelled_at', l.cancelled_at,
      'by', case when exists (select 1 from public.club_bar_gifts g where g.from_line = l.id or g.to_line = l.id) then null
                 when l.by_kiosk is not null then 'le comptoir'
                 when l.by_member is distinct from l.member_id and l.by_member is distinct from o.from_member then coalesce(m.name, 'le comptoir') end,
      'paid', exists (select 1 from public.club_bar_payments p where p.line_id = l.id),
      'for', case when l.member_id = p_member then f.name end,
      'offered_by', case when l.member_id is distinct from p_member then t.name end) as j
    from public.club_bar_lines l
    left join public.club_members m on m.id = l.by_member
    left join public.club_bar_offers o on o.line_id = l.id and o.status = 'accepted'
    left join public.club_members f on f.id = o.from_member
    left join public.club_members t on t.id = l.member_id
    where l.id in (select y.id from public.club_bar_lines y where y.member_id = p_member
                   union all
                   select z.line_id from public.club_bar_offers z where z.from_member = p_member and z.status = 'accepted')
    order by l.created_at desc limit p_limit
  ) x
$$;
-- Un règlement d'ardoise n'a pas de « noté par » : son libellé dit qui, ou reste discret.

-- ── Fusion des fiches (017) : demandes et propositions suivent la fiche ─────
do $$
declare
  f regprocedure := to_regprocedure('public.club_merge_members(uuid, uuid, text, boolean)');
  src text;
  anchor text := E'  update public.club_bar_paylinks set created_by = k.id   where created_by = d.id;\n';
begin
  if f is null then return; end if;
  select pg_get_functiondef(f) into src;
  if position('club_bar_gifts' in src) = 0 and position(anchor in src) > 0 then
    execute replace(src, anchor, anchor
      || E'  -- Les gestes entre adhérents (019) : demandes et propositions suivent la fiche.\n'
      || E'  update public.club_bar_offers set from_member = k.id where from_member = d.id;\n'
      || E'  update public.club_bar_offers set to_member = k.id   where to_member = d.id;\n'
      || E'  update public.club_bar_gifts  set status = ''cancelled'' where status = ''pending'' and ((from_member = d.id and to_member = k.id) or (from_member = k.id and to_member = d.id));\n'
      || E'  update public.club_bar_gifts  set status = ''cancelled'' where status = ''pending'' and from_member = d.id\n'
      || E'    and exists (select 1 from public.club_bar_gifts o where o.status = ''pending'' and o.from_member = k.id and o.to_member = club_bar_gifts.to_member);\n'
      || E'  update public.club_bar_gifts  set status = ''cancelled'' where status = ''pending'' and to_member = d.id\n'
      || E'    and exists (select 1 from public.club_bar_gifts o where o.status = ''pending'' and o.to_member = k.id and o.from_member = club_bar_gifts.from_member);\n'
      || E'  update public.club_bar_gifts  set from_member = k.id where from_member = d.id;\n'
      || E'  update public.club_bar_gifts  set to_member = k.id   where to_member = d.id;\n');
  end if;
end $$;

-- ── Droits d'exécution ──────────────────────────────────────────────────────
do $$
declare f record;
begin
  for f in select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where n.nspname = 'public' and p.proname in ('club_bar_offer_state', 'club_bar_offer_json', 'club_bar_offers', 'club_bar_lines_json',
             'club_bar_offer_ask', 'club_bar_offer_cancel', 'club_bar_offer_answer', 'club_bar_offer_seen',
             'club_bar_gift_guard', 'club_bar_gift_state', 'club_bar_gift_amount', 'club_bar_gifts',
             'club_bar_gift_ask', 'club_bar_gift_cancel', 'club_bar_gift_answer', 'club_bar_gift_seen') loop
    execute format('revoke all on function %s from public, anon, authenticated', f.sig);
  end loop;
end $$;

grant execute on function public.club_bar_offers(), public.club_bar_offer_ask(uuid, uuid), public.club_bar_offer_cancel(uuid),
  public.club_bar_offer_answer(uuid, boolean, text), public.club_bar_offer_seen(),
  public.club_bar_gifts(), public.club_bar_gift_ask(uuid, int, boolean, text), public.club_bar_gift_cancel(uuid),
  public.club_bar_gift_answer(uuid, boolean), public.club_bar_gift_seen() to authenticated;

commit;

notify pgrst, 'reload schema';

-- Bilan affiché à la fin.
select
  (select count(*) from pg_tables where schemaname = 'public' and tablename in ('club_bar_offers', 'club_bar_gifts')) as tables_gestes,
  (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname in ('club_bar_offers', 'club_bar_offer_ask', 'club_bar_offer_cancel', 'club_bar_offer_answer', 'club_bar_offer_seen',
     'club_bar_gifts', 'club_bar_gift_ask', 'club_bar_gift_cancel', 'club_bar_gift_answer', 'club_bar_gift_seen')) as fonctions,
  (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname = 'club_merge_members' and pg_get_functiondef(p.oid) like '%club_bar_gifts%') as fusion_completee;
