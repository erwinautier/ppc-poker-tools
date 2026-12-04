/** 017_club_merge.sql dans un vrai PostgreSQL : fusionner deux fiches, ou rattacher un invité à une fiche. */
import { readFileSync } from 'node:fs';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';

const FILES = ['001_club.sql', '002_club_accounts.sql', '003_club_bar.sql', '008_club_bar_online.sql', '010_club_bar_account.sql', '011_club_bar_tarifs.sql', '012_club_premium.sql', '014_club_mails.sql', '017_club_merge.sql'];
const SQL = FILES.map(f => readFileSync(new URL(`../supabase/${f}`, import.meta.url), 'utf8'));
let db: PGlite;
const U = { admin: 'b1', director: 'b2', treasurer: 'b3', jean: 'b4', jean2: 'b5', alice: 'b6' } as const;
type Who = keyof typeof U | 'anon';
const uid = (w: keyof typeof U) => `00000000-0000-0000-0000-0000000000${U[w]}`;

async function as<T = Record<string, unknown>>(who: Who, sql: string, params: unknown[] = []): Promise<T[]> {
  return db.transaction(async tx => {
    await tx.exec(`set local role ${who === 'anon' ? 'anon' : 'authenticated'}`);
    await tx.query(`select set_config('request.jwt.claim.sub', $1, true)`, [who === 'anon' ? '' : uid(who)]);
    return (await tx.query<T>(sql, params)).rows;
  });
}
const root = async <T = Record<string, unknown>>(sql: string, p: unknown[] = []) => (await db.query<T>(sql, p)).rows;
const one = async <T>(sql: string, p: unknown[] = []) => (await root<{ v: T }>(sql, p))[0]?.v;
async function call<T = Record<string, unknown>>(who: Who, fn: string, args: Record<string, unknown> = {}): Promise<T> {
  const e = Object.entries(args);
  return (await as<{ r: T }>(who, `select ${fn}(${e.map(([k], i) => `${k} => $${i + 1}`).join(', ')}) as r`, e.map(([, v]) => v)))[0].r;
}
const said = (x: Promise<unknown>) => x.then(() => 'accepté', (e: Error) => e.message);
const merge = (who: Who, keep: string, drop: string, extra: Record<string, unknown> = {}) =>
  call(who, 'club_merge_members', { p_keep: keep, p_drop: drop, ...extra });

let ids: Record<string, string>;
let tour: Record<string, string>;
let n = 0;
const line = (member: string, price: number, extra = '') =>
  root(`insert into club_bar_lines (id, member_id, label, price${extra ? ', guest' : ''}) values ($1, $2, 'Bière', $3${extra ? ', true' : ''})`, [`50000000-0000-0000-0000-${String(++n).padStart(12, '0')}`, member, price]);
const pay = (member: string, amount: number, status = 'validated') =>
  root(`insert into club_bar_payments (member_id, amount, method, status) values ($1, $2, 'cash', $3)`, [member, amount, status]);
const entry = (t: string, member: string | null, name: string, extra: Record<string, unknown> = {}) =>
  root(`insert into club_entries (tournament_id, member_id, name, status, final_position) values ($1, $2, $3, $4, $5)`,
    [t, member, name, extra.status ?? 'registered', extra.pos ?? null]);
const fiche = (id: string) => root<{ name: string; user_id: string | null; role: string; treasurer: boolean; premium_until: string | null; active: boolean }>(
  'select name, user_id, role, treasurer, premium_until::text, active from club_members where id = $1', [id]).then(r => r[0]);
const slate = (id: string) => root<{ taken: number; paid: number; pending: number }>('select taken, paid, pending from club_bar_slates($1)', [id]).then(r => r[0]);

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    create role anon nologin; create role authenticated nologin; create role service_role nologin;
    create schema auth; grant usage on schema auth, public to anon, authenticated, service_role;
    create table auth.users (id uuid primary key, email text, email_confirmed_at timestamptz default now(), raw_user_meta_data jsonb default '{}', created_at timestamptz default now());
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    grant execute on function auth.uid() to anon, authenticated, service_role;
    create publication supabase_realtime;
    alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
    alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
    create table public.profiles (id uuid primary key references auth.users (id) on delete cascade, username text);`);
  for (const s of SQL) await db.exec(s);
  // Relançable.
  await db.exec(SQL.at(-1)!);
  for (const k of Object.keys(U) as (keyof typeof U)[]) await root('insert into auth.users (id, email) values ($1, $2)', [uid(k), `${k}@exemple.test`]);
});

beforeEach(async () => {
  await db.exec(`delete from club_bar_paylinks; delete from club_bar_refunds; delete from club_bar_writeoffs; delete from club_bar_credit;
    delete from club_bar_reminders; delete from club_bar_payments; delete from club_bar_lines; delete from club_entries; delete from club_tournaments;
    delete from club_refused_accounts; delete from club_mail_outbox;
    alter table club_members disable trigger user; delete from club_members; alter table club_members enable trigger user;`);
  const member = async (name: string, who: keyof typeof U | null, role = 'member', treasurer = false) =>
    (await root<{ id: string }>('insert into club_members (user_id, name, role, treasurer) values ($1, $2, $3, $4) returning id', [who && uid(who), name, role, treasurer]))[0].id;
  ids = {
    admin: await member('Admin', 'admin', 'admin'), director: await member('Dir', 'director', 'director'),
    treasurer: await member('Trésorerie', 'treasurer', 'member', true), alice: await member('Alice', 'alice'),
    // La même personne : fiche sans compte (venue en invitée), puis fiche de son compte validé.
    paper: await member('Jean D.', null), jean: await member('Jean Dupont', 'jean'),
  };
  await root(`update club_members set premium_until = null where id = $1`, [ids.paper]);
  const t = async (name: string, days: number, status = 'finished') =>
    (await root<{ id: string }>(`insert into club_tournaments (name, starts_at, status) values ($1, now() - make_interval(days => $2), $3) returning id`, [name, days, status]))[0].id;
  tour = { m1: await t('Manche 1', 30), m2: await t('Manche 2', 15), m3: await t('Manche 3', 1, 'open') };
  await entry(tour.m1, ids.paper, 'Jean D.', { pos: 2 });
  await entry(tour.m2, ids.jean, 'Jean Dupont', { pos: 1 });
  await line(ids.paper, 450); await line(ids.paper, 250); await pay(ids.paper, 300);
  await line(ids.jean, 200); await pay(ids.jean, 500, 'pending');
  await root('delete from club_mail_outbox');
});

describe('fusionner deux fiches', () => {
  it('à l\'essai, rien ne bouge : la fonction dit ce qui serait fait', async () => {
    const r = await merge('director', ids.paper, ids.jean, { p_dry: true }) as { keep: string; drop: string; name: string; accounts: number; counts: Record<string, { entries: number; due: number; lines: number; pending: number }> };
    // La fiche du compte reste, même choisie en second ; le nom de la première est gardé.
    expect([r.keep, r.drop, r.name, r.accounts]).toEqual([ids.jean, ids.paper, 'Jean D.', 1]);
    expect(r.counts[ids.paper]).toMatchObject({ entries: 1, due: 400, lines: 2 });
    expect(r.counts[ids.jean]).toMatchObject({ entries: 1, due: 200, pending: 500 });
    expect(await one('select count(*)::int as v from club_members')).toBe(6);
    expect(await one('select count(*)::int as v from club_bar_lines where member_id = $1', [ids.paper])).toBe(2);
  });

  it('tout passe sur la fiche du compte : tournois, ardoise, paiements ; la connexion ne change pas, aucun e-mail', async () => {
    const before = await fiche(ids.jean);
    await merge('director', ids.paper, ids.jean, { p_name: 'Jean Dupont' });
    expect(await fiche(ids.paper)).toBeUndefined();
    const f = await fiche(ids.jean);
    expect(f).toMatchObject({ name: 'Jean Dupont', user_id: uid('jean'), role: 'member', active: true, premium_until: before.premium_until });
    // Les deux manches comptent pour la même fiche, sous son nom.
    expect(await root('select e.name, e.final_position from club_entries e join club_tournaments t on t.id = e.tournament_id where e.member_id = $1 order by t.starts_at', [ids.jean]))
      .toEqual([{ name: 'Jean Dupont', final_position: 2 }, { name: 'Jean Dupont', final_position: 1 }]);
    // Une seule ardoise : 450 + 250 + 200 consommés, 300 payés, 500 déclarés.
    expect(await slate(ids.jean)).toEqual({ taken: 900, paid: 300, pending: 500 });
    expect(await call('jean', 'club_account_status')).toBe('ok');
    expect(await root('select kind from club_mail_outbox')).toEqual([]);
    expect(await one('select count(*)::int as v from club_refused_accounts')).toBe(0);
  });

  it('deux comptes : celui de la fiche écartée passe avec les comptes refusés', async () => {
    const second = (await root<{ id: string }>('insert into club_members (user_id, name) values ($1, $2) returning id', [uid('jean2'), 'Jean bis']))[0].id;
    await line(second, 100);
    expect(await merge('director', ids.jean, second, { p_dry: true })).toMatchObject({ keep: ids.jean, accounts: 2 });
    await merge('director', ids.jean, second);
    expect(await fiche(ids.jean)).toMatchObject({ user_id: uid('jean'), name: 'Jean Dupont' });
    expect(await call('jean2', 'club_account_status')).toBe('refused');
    expect(await call('jean', 'club_account_status')).toBe('ok');
    expect((await slate(ids.jean)).taken).toBe(300);
  });

  it('jamais le compte avec lequel on est connecté ; le rôle le plus haut est gardé', async () => {
    expect(await said(merge('admin', ids.alice, ids.admin))).toMatch(/Ton compte de connexion/);
    // La fiche d'un gestionnaire : un administrateur seulement.
    expect(await said(merge('director', ids.director, ids.alice))).toMatch(/Seul un administrateur/);
    expect(await said(merge('admin', ids.alice, ids.director))).toBe('accepté');
    expect(await fiche(ids.alice)).toMatchObject({ role: 'director', name: 'Alice', user_id: uid('alice') });
    expect(await call('director', 'club_account_status')).toBe('refused');
  });

  it('même tournoi : refus clair, sauf une inscription annulée qui disparaît', async () => {
    await entry(tour.m3, ids.paper, 'Jean D.');
    await entry(tour.m3, ids.jean, 'Jean Dupont');
    expect(await said(merge('director', ids.paper, ids.jean))).toMatch(/inscrites au tournoi « Manche 3 »/);
    expect(await one('select count(*)::int as v from club_members')).toBe(6);
    await root(`update club_entries set status = 'cancelled' where member_id = $1 and tournament_id = $2`, [ids.jean, tour.m3]);
    await merge('director', ids.paper, ids.jean);
    expect(await root('select status, name from club_entries where tournament_id = $1', [tour.m3])).toEqual([{ status: 'registered', name: 'Jean D.' }]);
  });

  it('qui fusionne : l\'équipe ; un administrateur seulement pour un organisateur ou la trésorerie', async () => {
    expect(await said(merge('alice', ids.paper, ids.jean))).toMatch(/gestionnaires/);
    expect(await said(merge('treasurer', ids.paper, ids.jean))).toMatch(/gestionnaires/);
    expect(await said(merge('anon', ids.paper, ids.jean))).toMatch(/permission denied/);
    expect(await said(merge('director', ids.treasurer, ids.paper))).toMatch(/Seul un administrateur/);
    expect(await said(merge('director', ids.paper, ids.paper))).toMatch(/deux fiches différentes/);
    // Un administrateur, si : la fiche garde la trésorerie.
    await merge('admin', ids.paper, ids.treasurer);
    expect(await fiche(ids.treasurer)).toMatchObject({ name: 'Jean D.', treasurer: true, user_id: uid('treasurer') });
  });

  it('buvette : un seul QR code, une seule demande de remboursement, la règle d\'ardoise de la fiche qui reste', async () => {
    await root(`insert into club_bar_paylinks (member_id, key_hash) values ($1, 'h1')`, [ids.paper]);
    await root(`insert into club_bar_refunds (member_id, amount, status, asked_at) values ($1, 100, 'asked', now()), ($2, 200, 'asked', now())`, [ids.paper, ids.jean]);
    await root(`insert into club_bar_credit (member_id, allowed) values ($1, false)`, [ids.paper]);
    await merge('director', ids.paper, ids.jean);
    // La personne a un compte : son QR code (de non-premium) ne sert plus.
    expect(await root('select member_id, revoked_at is not null as revoked from club_bar_paylinks')).toEqual([{ member_id: ids.jean, revoked: true }]);
    expect(await root(`select amount, status from club_bar_refunds order by amount`)).toEqual([{ amount: 100, status: 'cancelled' }, { amount: 200, status: 'asked' }]);
    // Aucun choix pour la fiche qui reste : celui de l'autre (ardoise fermée) la suit.
    expect(await root('select member_id, allowed from club_bar_credit')).toEqual([{ member_id: ids.jean, allowed: false }]);
  });

  it('la règle d\'ardoise déjà choisie pour la fiche qui reste prime', async () => {
    await root(`insert into club_bar_credit (member_id, allowed) values ($1, false), ($2, true)`, [ids.paper, ids.jean]);
    await merge('director', ids.paper, ids.jean);
    expect(await root('select member_id, allowed from club_bar_credit')).toEqual([{ member_id: ids.jean, allowed: true }]);
  });

  it('les actions faites par la fiche écartée restent signées', async () => {
    await root(`insert into club_bar_payments (member_id, amount, method, status, decided_by) values ($1, 100, 'cash', 'validated', $2)`, [ids.alice, ids.paper]);
    await merge('director', ids.jean, ids.paper);
    expect(await one('select decided_by as v from club_bar_payments where member_id = $1', [ids.alice])).toBe(ids.jean);
  });
});

describe('rattacher un invité', () => {
  beforeEach(async () => {
    await entry(tour.m1, null, 'Paul Martin', { pos: 1 });
    await entry(tour.m2, null, '  paul   MARTIN ', { pos: 3 });
    await entry(tour.m3, null, 'Paul Martin', { status: 'cancelled' });
  });

  it('les invités sont listés par nom pour l\'équipe, rien pour les autres', async () => {
    const list = await call<{ name: string; entries: number }[]>('director', 'club_guest_names');
    expect(list).toEqual([expect.objectContaining({ name: '  paul   MARTIN ', entries: 2 })]);
    expect(await call('alice', 'club_guest_names')).toBeNull();
  });

  it('ses inscriptions passent sur la fiche, à son nom', async () => {
    expect(await call('director', 'club_claim_guest', { p_member: ids.alice, p_name: 'PAUL martin', p_dry: true })).toEqual({ entries: 2, name: 'Alice' });
    expect(await one('select count(*)::int as v from club_entries where member_id = $1', [ids.alice])).toBe(0);
    await call('director', 'club_claim_guest', { p_member: ids.alice, p_name: 'PAUL martin' });
    expect(await root('select name, final_position from club_entries where member_id = $1 order by final_position', [ids.alice]))
      .toEqual([{ name: 'Alice', final_position: 1 }, { name: 'Alice', final_position: 3 }]);
    // L'inscription annulée de l'invité reste un invité.
    expect(await one(`select count(*)::int as v from club_entries where member_id is null`)).toBe(1);
    expect(await call('director', 'club_guest_names')).toEqual([]);
  });

  it('refus : nom inconnu, même tournoi que la fiche, ou réservé à l\'équipe', async () => {
    expect(await said(call('director', 'club_claim_guest', { p_member: ids.alice, p_name: 'Inconnu' }))).toMatch(/Aucune inscription/);
    await entry(tour.m1, ids.alice, 'Alice');
    expect(await said(call('director', 'club_claim_guest', { p_member: ids.alice, p_name: 'Paul Martin' }))).toMatch(/« Manche 1 »/);
    expect(await said(call('alice', 'club_claim_guest', { p_member: ids.alice, p_name: 'Paul Martin' }))).toMatch(/gestionnaires/);
    expect(await one('select count(*)::int as v from club_entries where member_id is null')).toBe(3);
  });
});
