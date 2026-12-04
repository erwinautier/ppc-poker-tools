-- ════════════════════════════════════════════════════════════════════════════
--  PPC · Le Club : fusionner deux fiches d'adhérent
--
--  À exécuter dans l'éditeur SQL, après les scripts 001 à 016. Relançable sans
--  risque : il n'ajoute que des fonctions, ne touche à aucune table ni donnée.
--  Si tu relances 001_club.sql, relance ce script juste après.
--
--  Une même personne peut se retrouver avec deux fiches : un deuxième compte créé
--  puis validé, ou une fiche sans compte (venue en invitée, avec son ardoise)
--  puis une nouvelle fiche à la validation de son compte. Elle peut aussi avoir
--  joué des tournois en invitée, inscrite à son nom, sans fiche.
--
--  club_merge_members(fiche, autre fiche, nom, essai)
--    Tout ce qui est rattaché à l'autre fiche passe sur une seule : tournois
--    (donc points et KO au championnat), consos, paiements, rappels,
--    remboursements, ardoises effacées, paiements par carte, QR code ; puis
--    l'autre fiche est supprimée. La fiche qui reste est celle qui a un compte
--    (sinon la première) : la personne garde sa connexion, rien n'est envoyé.
--    Si les deux ont un compte, le second est mis avec les comptes refusés :
--    l'équipe peut le supprimer depuis la page Adhérents.
--  club_guest_names() et club_claim_guest(fiche, nom, essai)
--    Les inscriptions d'un invité (même nom, casse et espaces ignorés) passent
--    sur une fiche : ses résultats comptent alors pour son classement.
--
--  « essai » : rien n'est modifié, la fonction dit ce qui serait fait, ou refuse.
--  Réservé aux gestionnaires et aux administrateurs ; la fiche d'un gestionnaire,
--  d'un administrateur ou de la trésorerie ne se fusionne que par un administrateur.
-- ════════════════════════════════════════════════════════════════════════════

begin;

-- Un nom d'invité, tel que le classement le reconnaît.
create or replace function public.club_guest_key(p_name text) returns text
language sql immutable set search_path = '' as $$
  select lower(regexp_replace(btrim(coalesce(p_name, '')), '\s+', ' ', 'g'))
$$;

-- Ce qu'une fiche apporte : inscriptions (hors annulées) et solde de la buvette
-- (positif = dû, négatif = avance), en centimes.
create or replace function public.club_merge_count(p_member uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'entries', (select count(*) from public.club_entries e where e.member_id = p_member and e.status <> 'cancelled'),
    'played', (select count(*) from public.club_entries e join public.club_tournaments t on t.id = e.tournament_id
               where e.member_id = p_member and e.status = 'registered' and t.status in ('running', 'finished')),
    'lines', (select count(*) from public.club_bar_lines l where l.member_id = p_member and l.cancelled_at is null),
    'due', coalesce((select s.taken - s.paid from public.club_bar_slates(p_member) s), 0),
    'pending', coalesce((select s.pending from public.club_bar_slates(p_member) s), 0)
  )
$$;

create or replace function public.club_merge_members(
  p_keep uuid, p_drop uuid, p_name text default null, p_dry boolean default false
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  k public.club_members;   -- la fiche qui reste
  d public.club_members;   -- celle qui disparaît
  x public.club_members;
  v_name text;
  v_clash text;
  v_role text;
  v_out jsonb;
begin
  if not public.club_is_staff() then raise exception 'Action réservée aux gestionnaires.'; end if;
  if p_keep is null or p_drop is null or p_keep = p_drop then raise exception 'Choisis deux fiches différentes.'; end if;
  select * into k from public.club_members m where m.id = p_keep for update;
  if not found then raise exception 'Fiche introuvable : recharge la page.'; end if;
  select * into d from public.club_members m where m.id = p_drop for update;
  if not found then raise exception 'Fiche introuvable : recharge la page.'; end if;
  if not public.club_is_admin() and (k.role <> 'member' or d.role <> 'member' or k.treasurer or d.treasurer) then
    raise exception 'Seul un administrateur fusionne la fiche d''un gestionnaire, d''un administrateur ou de la trésorerie.';
  end if;
  v_name := left(coalesce(nullif(regexp_replace(btrim(p_name), '\s+', ' ', 'g'), ''), k.name), 60);

  -- La fiche qui a un compte reste : la connexion de la personne ne change pas.
  if k.user_id is null and d.user_id is not null then x := k; k := d; d := x; end if;
  -- Le compte avec lequel on est connecté ne peut pas être celui qu'on écarte.
  if d.user_id is not null and d.user_id = auth.uid() then
    raise exception 'Ton compte de connexion serait écarté : garde plutôt ta fiche actuelle.';
  end if;

  -- Inscrits tous deux au même tournoi : une seule inscription peut rester.
  select t.name into v_clash
  from public.club_entries a
  join public.club_entries b on b.tournament_id = a.tournament_id and b.member_id = d.id
  join public.club_tournaments t on t.id = a.tournament_id
  where a.member_id = k.id and a.status <> 'cancelled' and b.status <> 'cancelled'
  order by t.starts_at desc limit 1;
  if v_clash is not null then
    raise exception 'Les deux fiches sont inscrites au tournoi « % » : retire l''une des deux inscriptions, puis recommence.', v_clash;
  end if;

  v_out := jsonb_build_object(
    'keep', k.id, 'drop', d.id, 'name', v_name,
    'accounts', (k.user_id is not null)::int + (d.user_id is not null)::int,
    'counts', jsonb_build_object(k.id::text, public.club_merge_count(k.id), d.id::text, public.club_merge_count(d.id))
  );
  if p_dry then return v_out; end if;

  -- Tournois : une inscription annulée en double disparaît, les autres changent de fiche.
  delete from public.club_entries b
  where b.member_id = d.id and b.status = 'cancelled'
    and exists (select 1 from public.club_entries a where a.tournament_id = b.tournament_id and a.member_id = k.id);
  delete from public.club_entries a
  where a.member_id = k.id and a.status = 'cancelled'
    and exists (select 1 from public.club_entries b where b.tournament_id = a.tournament_id and b.member_id = d.id);
  update public.club_entries set member_id = k.id, name = v_name where member_id = d.id;

  -- Buvette : l'ardoise, son historique et qui a fait quoi.
  update public.club_bar_lines    set member_id = k.id    where member_id = d.id;
  update public.club_bar_lines    set by_member = k.id    where by_member = d.id;
  update public.club_bar_lines    set cancelled_by = k.id where cancelled_by = d.id;
  update public.club_bar_payments set member_id = k.id    where member_id = d.id;
  update public.club_bar_payments set declared_by = k.id  where declared_by = d.id;
  update public.club_bar_payments set decided_by = k.id   where decided_by = d.id;
  update public.club_bar_reminders set member_id = k.id   where member_id = d.id;
  update public.club_bar_reminders set by_member = k.id   where by_member = d.id;
  update public.club_bar_kiosks   set created_by = k.id   where created_by = d.id;
  update public.club_bar_checkouts set member_id = k.id   where member_id = d.id;
  update public.club_bar_checkouts set seen_by = k.id     where seen_by = d.id;
  -- Une seule demande de remboursement ouverte par fiche.
  update public.club_bar_refunds set status = 'cancelled'
  where member_id = d.id and status = 'asked'
    and exists (select 1 from public.club_bar_refunds r where r.member_id = k.id and r.status = 'asked');
  update public.club_bar_refunds  set member_id = k.id    where member_id = d.id;
  update public.club_bar_refunds  set done_by = k.id      where done_by = d.id;
  update public.club_bar_writeoffs set member_id = k.id   where member_id = d.id;
  update public.club_bar_writeoffs set by_member = k.id   where by_member = d.id;
  -- Ardoise permise ou fermée : le choix fait pour la fiche qui reste prime ; sans choix, celui de l'autre.
  if exists (select 1 from public.club_bar_credit c where c.member_id = k.id) then
    delete from public.club_bar_credit where member_id = d.id;
  else
    update public.club_bar_credit set member_id = k.id where member_id = d.id;
  end if;
  update public.club_bar_credit   set by_member = k.id    where by_member = d.id;
  -- QR code de paiement : un seul actif par fiche, et inutile à qui a un compte.
  update public.club_bar_paylinks set revoked_at = now()
  where member_id = d.id and revoked_at is null
    and (k.user_id is not null or d.user_id is not null
         or exists (select 1 from public.club_bar_paylinks p where p.member_id = k.id and p.revoked_at is null));
  update public.club_bar_paylinks set member_id = k.id    where member_id = d.id;
  update public.club_bar_paylinks set created_by = k.id   where created_by = d.id;

  -- Le second compte, s'il y en a un, ne doit pas revenir « à valider ».
  if d.user_id is not null then
    insert into public.club_refused_accounts (user_id) values (d.user_id) on conflict do nothing;
  end if;

  -- La fiche qui reste prend le meilleur des deux, puis l'autre disparaît.
  v_role := case when 'admin' in (k.role, d.role) then 'admin' when 'director' in (k.role, d.role) then 'director' else 'member' end;
  update public.club_members m set
    name = v_name,
    role = v_role,
    active = k.active or d.active,
    treasurer = k.treasurer or d.treasurer,
    premium_until = case when k.premium_until is null then d.premium_until
                         when d.premium_until is null then k.premium_until
                         else greatest(k.premium_until, d.premium_until) end,
    created_at = least(k.created_at, d.created_at)
  where m.id = k.id;
  delete from public.club_members m where m.id = d.id;
  return v_out;
end $$;

-- Les invités des tournois : un nom, combien d'inscriptions, la dernière date.
create or replace function public.club_guest_names() returns jsonb
language sql stable security definer set search_path = '' as $$
  select case when public.club_is_staff() then coalesce((
    select jsonb_agg(jsonb_build_object('name', g.name, 'entries', g.n, 'last', g.last) order by g.last desc, g.name)
    from (
      select (array_agg(e.name order by t.starts_at desc))[1] as name, count(*) as n, max(t.starts_at) as last
      from public.club_entries e join public.club_tournaments t on t.id = e.tournament_id
      where e.member_id is null and e.status <> 'cancelled'
      group by public.club_guest_key(e.name)
    ) g
  ), '[]'::jsonb) end
$$;

-- Les inscriptions d'un invité passent sur une fiche.
create or replace function public.club_claim_guest(p_member uuid, p_name text, p_dry boolean default false) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  m public.club_members;
  v_key text := public.club_guest_key(p_name);
  v_clash text;
  v_n int;
begin
  if not public.club_is_staff() then raise exception 'Action réservée aux gestionnaires.'; end if;
  select * into m from public.club_members x where x.id = p_member for update;
  if not found then raise exception 'Fiche introuvable : recharge la page.'; end if;
  if v_key = '' then raise exception 'Indique le nom de l''invité.'; end if;

  -- Même tournoi : la fiche y est déjà, ou deux invités portent ce nom.
  select t.name into v_clash
  from public.club_entries e join public.club_tournaments t on t.id = e.tournament_id
  where e.member_id is null and e.status <> 'cancelled' and public.club_guest_key(e.name) = v_key
    and (exists (select 1 from public.club_entries a where a.tournament_id = e.tournament_id and a.member_id = m.id and a.status <> 'cancelled')
         or exists (select 1 from public.club_entries b where b.tournament_id = e.tournament_id and b.id <> e.id and b.member_id is null
                    and b.status <> 'cancelled' and public.club_guest_key(b.name) = v_key))
  order by t.starts_at desc limit 1;
  if v_clash is not null then
    raise exception 'Au tournoi « % », la fiche et l''invité (ou deux invités de ce nom) sont inscrits ensemble : impossible de les réunir.', v_clash;
  end if;

  select count(*) into v_n from public.club_entries e
  where e.member_id is null and e.status <> 'cancelled' and public.club_guest_key(e.name) = v_key;
  if v_n = 0 then raise exception 'Aucune inscription d''invité à ce nom.'; end if;
  if p_dry then return jsonb_build_object('entries', v_n, 'name', m.name); end if;

  -- Une inscription annulée de la fiche, dans un tournoi joué par l'invité, disparaît.
  delete from public.club_entries a
  where a.member_id = m.id and a.status = 'cancelled'
    and exists (select 1 from public.club_entries e where e.tournament_id = a.tournament_id and e.member_id is null
                and e.status <> 'cancelled' and public.club_guest_key(e.name) = v_key);
  update public.club_entries e set member_id = m.id, name = m.name
  where e.member_id is null and e.status <> 'cancelled' and public.club_guest_key(e.name) = v_key;
  return jsonb_build_object('entries', v_n, 'name', m.name);
end $$;

revoke all on function public.club_guest_key(text) from public, anon, authenticated;
revoke all on function public.club_merge_count(uuid) from public, anon, authenticated;
revoke all on function public.club_merge_members(uuid, uuid, text, boolean) from public, anon, authenticated;
revoke all on function public.club_guest_names() from public, anon, authenticated;
revoke all on function public.club_claim_guest(uuid, text, boolean) from public, anon, authenticated;
grant execute on function public.club_merge_members(uuid, uuid, text, boolean) to authenticated;
grant execute on function public.club_guest_names() to authenticated;
grant execute on function public.club_claim_guest(uuid, text, boolean) to authenticated;

commit;
