-- ════════════════════════════════════════════════════════════════════════════
--  PPC · Le Club : le statut premium, avec sa date de fin
--
--  À exécuter UNE FOIS dans l'éditeur SQL, après 011_club_bar_tarifs.sql. Relançable
--  sans risque. Relancer 011 oblige à relancer celui-ci ensuite.
--
--  Jusqu'ici, « premium » voulait dire « fiche reliée à un compte de l'application ».
--  Désormais, c'est un statut de la fiche, avec une date de fin :
--   · coché d'office quand un compte est validé, jusqu'au 1er septembre suivant
--     (la fin de la saison) ;
--   · à la première exécution, les comptes déjà validés deviennent premium jusqu'à la
--     fin de la saison : rien ne change pour eux ;
--   · modifiable dans la fiche (Adhérents) par les gestionnaires et administrateurs.
--  Il décide, à la buvette, du tarif (double tarification) et de la règle d'ardoise des
--  non-premium. L'accès à l'application, lui, dépend toujours du compte validé.
-- ════════════════════════════════════════════════════════════════════════════

begin;

-- ── Dates ───────────────────────────────────────────────────────────────────

create or replace function public.club_today() returns date
language sql stable set search_path = '' as $$ select (now() at time zone 'Europe/Paris')::date $$;

-- La fin de la saison : le 1er septembre qui suit ce jour.
create or replace function public.club_season_end(d date) returns date
language sql immutable set search_path = '' as $$
  select make_date(extract(year from d)::int + case when extract(month from d) >= 9 then 1 else 0 end, 9, 1)
$$;

-- ── La fiche ────────────────────────────────────────────────────────────────

-- Première exécution seulement : les comptes déjà validés étaient premium, ils le restent.
-- (Relancé, le script ne redonne pas le statut à qui l'a perdu entre-temps.)
do $$
begin
  if not exists (select 1 from information_schema.columns
                 where table_schema = 'public' and table_name = 'club_members' and column_name = 'premium_until') then
    alter table public.club_members add column premium_until date;
    update public.club_members set premium_until = public.club_season_end(public.club_today()) where user_id is not null;
  end if;
end $$;

-- Premium aujourd'hui : jusqu'à la veille de sa date de fin.
create or replace function public.club_is_premium(p_member uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((select m.premium_until > public.club_today() from public.club_members m where m.id = p_member), false)
$$;

-- Un compte validé (fiche reliée) : premium jusqu'à la fin de la saison, sauf s'il l'est déjà plus longtemps.
create or replace function public.club_members_premium() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.user_id is not null and (tg_op = 'INSERT' or old.user_id is null)
     and (new.premium_until is null or new.premium_until < public.club_season_end(public.club_today())) then
    new.premium_until := public.club_season_end(public.club_today());
  end if;
  return new;
end $$;

drop trigger if exists club_members_premium on public.club_members;
create trigger club_members_premium before insert or update of user_id on public.club_members
  for each row execute function public.club_members_premium();

-- ── La buvette : premium au lieu de « compte relié » ────────────────────────

create or replace function public.club_bar_price(i public.club_bar_items, p_member uuid) returns int
language sql stable security definer set search_path = '' as $$
  select case when s.dual_price and not public.club_is_premium(p_member)
    then coalesce(i.price_std, least(i.price + s.std_extra, 10000)) else i.price end
  from public.club_bar_settings s where s.id
$$;

create or replace function public.club_bar_credit_ok(p_member uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce(
    (select c.allowed from public.club_bar_credit c where c.member_id = p_member order by c.id desc limit 1),
    (select case when public.club_is_premium(m.id) then true else s.credit_std end
     from public.club_members m cross join public.club_bar_settings s where m.id = p_member and s.id),
    true)
$$;

create or replace function public.club_bar_counter(p_key text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  if p_key is null then perform public.club_bar_need_manager(); else perform public.club_bar_kiosk(p_key); end if;
  return jsonb_build_object(
    'items', public.club_bar_items_json(),
    'dual', (select s.dual_price from public.club_bar_settings s where s.id),
    'extra', (select s.std_extra from public.club_bar_settings s where s.id),
    'people', (select coalesce(jsonb_agg(jsonb_build_object('id', m.id, 'name', m.name, 'premium', public.club_is_premium(m.id))), '[]'::jsonb) from public.club_members m where m.active),
    'tally', (select coalesce(jsonb_agg(jsonb_build_object('member_id', x.member_id, 'item_id', x.item_id, 'n', x.n)), '[]'::jsonb) from (
      select l.member_id, l.item_id, count(*) as n from public.club_bar_lines l
      where l.cancelled_at is null and l.item_id is not null and l.member_id is not null and l.created_at >= public.club_bar_evening()
      group by l.member_id, l.item_id) x)
  );
end $$;

-- Comme 011, plus : le statut premium de la personne connectée, et pour l'équipe les non-premium.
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
    'premium', public.club_is_premium(me.id), 'premiumUntil', me.premium_until,
    'credit', public.club_bar_credit_ok(me.id),
    'refund', (select jsonb_build_object('id', r.id, 'member_id', r.member_id, 'name', me.name, 'amount', r.amount, 'asked_at', r.asked_at)
               from public.club_bar_refunds r where r.member_id = me.id and r.status = 'asked'),
    'team', case when public.club_bar_manager(me) then jsonb_build_object(
      'nonPremium', (select coalesce(jsonb_agg(m.id), '[]'::jsonb) from public.club_members m where m.active and not public.club_is_premium(m.id)),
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

-- ── Droits d'exécution ──────────────────────────────────────────────────────
do $$
declare f record;
begin
  for f in select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where n.nspname = 'public' and p.proname in ('club_today', 'club_season_end', 'club_is_premium', 'club_members_premium') loop
    execute format('revoke all on function %s from public, anon, authenticated', f.sig);
  end loop;
end $$;

commit;

notify pgrst, 'reload schema';

-- Bilan affiché à la fin.
select
  public.club_season_end(public.club_today()) as fin_de_saison,
  (select count(*) from public.club_members m where m.active and coalesce(m.premium_until > public.club_today(), false)) as premium,
  (select count(*) from public.club_members m where m.active and m.user_id is not null) as comptes_valides,
  (select count(*) from public.club_members m where m.active and not coalesce(m.premium_until > public.club_today(), false)) as non_premium;
