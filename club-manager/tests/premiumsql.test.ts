/** 012_club_premium.sql dans un vrai PostgreSQL : le statut premium, sa date de fin, et ses effets à la buvette. */
import { readFileSync } from 'node:fs';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';

const FILES = ['001_club.sql', '002_club_accounts.sql', '003_club_bar.sql', '008_club_bar_online.sql', '010_club_bar_account.sql', '011_club_bar_tarifs.sql', '012_club_premium.sql'];
const SQL = Object.fromEntries(FILES.map(f => [f.slice(0, 3), readFileSync(new URL(`../supabase/${f}`, import.meta.url), 'utf8')]));
let db: PGlite;
const U = { admin: 'a1', director: 'a2', alice: 'a4', newbie: 'a6' } as const;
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
async function call<T = unknown>(who: Who, fn: string, args: Record<string, unknown> = {}): Promise<T> {
  const e = Object.entries(args);
  return (await as<{ r: T }>(who, `select ${fn}(${e.map(([k], i) => `${k} => $${i + 1}`).join(', ')}) as r`, e.map(([, v]) => v)))[0].r;
}
const said = (x: Promise<unknown>) => x.then(() => 'accepté', (e: Error) => e.message);
const one = async <T>(sql: string, p: unknown[] = []) => (await root<{ v: T }>(sql, p))[0].v;
const until = (id: string) => one<string | null>(`select premium_until::text as v from club_members where id = $1`, [id]);
let seasonEnd: string;
let n = 0;
const take = (who: Who, member: string, item: string, extra: Record<string, unknown> = {}) =>
  call(who, 'club_bar_take', { p_id: `50000000-0000-0000-0000-${String(++n).padStart(12, '0')}`, p_member: member, p_item: item, ...extra });
const lastPrice = (member: string) => one<number>('select price as v from club_bar_lines where member_id = $1 order by created_at desc limit 1', [member]);

let ids: Record<string, string>;
beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    create role anon nologin; create role authenticated nologin; create role service_role nologin;
    create schema auth; grant usage on schema auth, public to anon, authenticated, service_role;
    create table auth.users (id uuid primary key, email text, email_confirmed_at timestamptz default now(), created_at timestamptz default now());
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    grant execute on function auth.uid() to anon, authenticated, service_role;
    create publication supabase_realtime;
    alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
    alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
    create table public.profiles (id uuid primary key references auth.users (id) on delete cascade, username text);`);
  await db.exec(SQL['001']); await db.exec(SQL['002']);
  for (const k of Object.keys(U) as (keyof typeof U)[]) await root('insert into auth.users (id, email) values ($1, $2)', [uid(k), `${k}@exemple.test`]);
  for (const k of ['003', '008', '010', '011']) await db.exec(SQL[k]);
  // Des fiches d'avant 012 : deux comptes validés, une fiche sans compte.
  const member = async (name: string, who: keyof typeof U | null, role = 'member') => (await root<{ id: string }>('insert into club_members (user_id, name, role) values ($1, $2, $3) returning id', [who && uid(who), name, role]))[0].id;
  ids = { admin: await member('Admin', 'admin', 'admin'), director: await member('Dir', 'director', 'director'), alice: await member('Alice', 'alice'), paper: await member('Papier', null) };
  await db.exec(SQL['012']); await db.exec(SQL['012']);
  // L'ordre de relance documenté.
  for (const k of ['003', '008', '010', '011', '012']) await db.exec(SQL[k]);
  seasonEnd = await one<string>('select public.club_season_end(public.club_today())::text as v');
  ids.cafe = (await root<{ id: string }>(`insert into club_bar_items (name, price, sort) values ('Café', 50, 1) returning id`))[0].id;
});
beforeEach(async () => {
  await db.exec(`delete from club_bar_credit; delete from club_bar_payments; delete from club_bar_lines;
    update club_bar_settings set dual_price = false, std_extra = 100, credit_std = true;`);
});

describe('la saison et le statut', () => {
  it('la fin de la saison : le 1er septembre qui suit', async () => {
    for (const [d, end] of [['2026-11-29', '2027-09-01'], ['2027-08-31', '2027-09-01'], ['2027-09-01', '2028-09-01'], ['2027-01-01', '2027-09-01']]) {
      expect(await one('select public.club_season_end($1::date)::text as v', [d])).toBe(end);
    }
  });
  it('à la première exécution, les comptes déjà validés deviennent premium jusqu\'à la fin de la saison', async () => {
    expect(await until(ids.alice)).toBe(seasonEnd);
    expect(await until(ids.paper)).toBeNull();
  });
  it('un compte validé devient premium d\'office, sans raccourcir un statut plus long', async () => {
    await root('insert into auth.users (id, email) values ($1, $2) on conflict do nothing', [uid('newbie'), 'newbie@exemple.test']);
    const fresh = await call<string>('director', 'club_validate_account', { p_user: uid('newbie'), p_name: 'Nouveau' });
    expect(await until(fresh)).toBe(seasonEnd);
    await root('delete from club_members where id = $1', [fresh]);
    // Relié à une fiche existante qui avait un statut expiré, puis un statut plus long que la saison.
    await root(`update club_members set premium_until = '2020-09-01' where id = $1`, [ids.paper]);
    await call('director', 'club_validate_account', { p_user: uid('newbie'), p_member: ids.paper });
    expect(await until(ids.paper)).toBe(seasonEnd);
    await root(`update club_members set user_id = null, premium_until = '2031-09-01' where id = $1`, [ids.paper]);
    await call('director', 'club_validate_account', { p_user: uid('newbie'), p_member: ids.paper });
    expect(await until(ids.paper)).toBe('2031-09-01');
    // Détacher le compte ne retire pas le statut.
    await root(`update club_members set user_id = null, premium_until = null where id = $1`, [ids.paper]);
  });
  it('relancer le script ne redonne pas le statut à qui l\'a perdu', async () => {
    await root('update club_members set premium_until = null where id = $1', [ids.alice]);
    await db.exec(SQL['012']);
    expect(await until(ids.alice)).toBeNull();
    await root('update club_members set premium_until = public.club_season_end(public.club_today()) where id = $1', [ids.alice]);
  });
  it('l\'équipe le modifie dans la fiche ; un adhérent, non', async () => {
    await as('director', `update club_members set premium_until = '2030-09-01' where id = $1`, [ids.paper]);
    expect(await until(ids.paper)).toBe('2030-09-01');
    await as('alice', `update club_members set premium_until = '2040-09-01' where id = $1`, [ids.alice]);
    expect(await until(ids.alice)).toBe(seasonEnd);
    await root('update club_members set premium_until = null where id = $1', [ids.paper]);
    for (const fn of ['club_is_premium', 'club_season_end']) expect(await said(call('alice', fn, fn === 'club_is_premium' ? { p_member: ids.alice } : { d: '2026-01-01' }))).toMatch(/permission denied/);
  });
});

describe('à la buvette', () => {
  it('le tarif et l\'ardoise suivent le statut, pas le compte', async () => {
    await call('admin', 'club_bar_set_tarifs', { p_dual: true, p_extra: null, p_credit_std: false });
    // Premium, avec un compte.
    await take('alice', ids.alice, ids.cafe);
    expect(await lastPrice(ids.alice)).toBe(50);
    // Statut expiré, toujours avec un compte : prix non premium, et la règle des non-premium.
    await root(`update club_members set premium_until = public.club_today() where id = $1`, [ids.alice]);
    expect(await said(take('alice', ids.alice, ids.cafe))).toMatch(/Ardoise fermée/);
    await take('alice', ids.alice, ids.cafe, { p_paid: 'cash' });
    expect(await lastPrice(ids.alice)).toBe(150);
    const a = await call<{ premium: boolean; premiumUntil: string; team: unknown }>('alice', 'club_bar_account');
    expect([a.premium, a.premiumUntil, a.team]).toEqual([false, expect.any(String), null]);
    // Premium sans compte (décidé par le bureau) : prix premium.
    await root(`update club_members set premium_until = '2030-09-01' where id = $1`, [ids.paper]);
    await take('director', ids.paper, ids.cafe);
    expect(await lastPrice(ids.paper)).toBe(50);
    const team = (await call<{ team: { nonPremium: string[] } }>('director', 'club_bar_account')).team;
    expect(team.nonPremium).toEqual([ids.alice]);
    const key = await call<string>('director', 'club_bar_create_kiosk', { p_name: 'Bar' });
    const c = await call<{ people: { name: string; premium: boolean }[] }>('anon', 'club_bar_counter', { p_key: key });
    expect(Object.fromEntries(c.people.map(p => [p.name, p.premium]))).toEqual({ Admin: true, Dir: true, Alice: false, Papier: true });
    await root(`update club_members set premium_until = public.club_season_end(public.club_today()) where id = $1`, [ids.alice]);
    await root('update club_members set premium_until = null where id = $1', [ids.paper]);
  });
});
