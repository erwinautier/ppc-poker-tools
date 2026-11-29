/** 011_club_bar_tarifs.sql dans un vrai PostgreSQL : deux tarifs, ardoise des non-premium, QR code de paiement. */
import { readFileSync } from 'node:fs';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';

const FILES = ['001_club.sql', '002_club_accounts.sql', '003_club_bar.sql', '008_club_bar_online.sql', '010_club_bar_account.sql', '011_club_bar_tarifs.sql'];
const SQL = Object.fromEntries(FILES.map(f => [f.slice(0, 3), readFileSync(new URL(`../supabase/${f}`, import.meta.url), 'utf8')]));
let db: PGlite;
const U = { admin: 'f1', director: 'f2', treasurer: 'f3', alice: 'f4' } as const;
type Who = keyof typeof U | 'anon' | 'service';
const uid = (w: keyof typeof U) => `00000000-0000-0000-0000-0000000000${U[w]}`;

async function as<T = Record<string, unknown>>(who: Who, sql: string, params: unknown[] = []): Promise<T[]> {
  return db.transaction(async tx => {
    await tx.exec(`set local role ${who === 'anon' ? 'anon' : who === 'service' ? 'service_role' : 'authenticated'}`);
    await tx.query(`select set_config('request.jwt.claim.sub', $1, true)`, [who === 'anon' || who === 'service' ? '' : uid(who)]);
    return (await tx.query<T>(sql, params)).rows;
  });
}
const root = async <T = Record<string, unknown>>(sql: string, p: unknown[] = []) => (await db.query<T>(sql, p)).rows;
async function call<T = unknown>(who: Who, fn: string, args: Record<string, unknown> = {}): Promise<T> {
  const e = Object.entries(args);
  return (await as<{ r: T }>(who, `select ${fn}(${e.map(([k], i) => `${k} => $${i + 1}`).join(', ')}) as r`, e.map(([, v]) => v)))[0].r;
}
const said = (x: Promise<unknown>) => x.then(() => 'accepté', (e: Error) => e.message);
let n = 0;
const lineId = () => `40000000-0000-0000-0000-${String(++n).padStart(12, '0')}`;
const take = (who: Who, member: string, item: string, extra: Record<string, unknown> = {}) => call(who, 'club_bar_take', { p_id: lineId(), p_member: member, p_item: item, ...extra });
const lastPrice = async (member: string) => (await root<{ price: number }>('select price from club_bar_lines where member_id = $1 order by created_at desc limit 1', [member]))[0].price;
const tarifs = (who: Who, dual: boolean | null, extra: number | null = null, credit: boolean | null = null) => call(who, 'club_bar_set_tarifs', { p_dual: dual, p_extra: extra, p_credit_std: credit });
interface Account { dualPrice: boolean; stdExtra: number; creditStd: boolean; credit: boolean; team: { closed: { member_id: string; by: string | null; at: string | null }[]; overrides: { member_id: string; allowed: boolean }[]; links: { member_id: string; name: string }[] } | null }
const account = (who: Who) => call<Account>(who, 'club_bar_account');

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
  for (const k of ['003', '008', '010', '011', '011']) await db.exec(SQL[k]);
  // L'ordre de relance documenté : 003, 008, 010, puis 011.
  for (const k of ['003', '008', '010', '011']) await db.exec(SQL[k]);
});
beforeEach(async () => {
  await db.exec(`delete from club_bar_paylinks; delete from club_bar_writeoffs; delete from club_bar_refunds; delete from club_bar_credit; delete from club_bar_payments;
    delete from club_bar_checkouts; delete from club_bar_lines; delete from club_bar_kiosks; delete from club_bar_items; delete from club_members;
    update club_bar_settings set dual_price = false, std_extra = 100, credit_std = true, online = false, prepaid = false;`);
  const one = async (sql: string, p: unknown[] = []) => (await root<{ id: string }>(sql, p))[0].id;
  const member = (name: string, who: keyof typeof U | null, role = 'member', treasurer = false) => one('insert into club_members (user_id, name, role, treasurer) values ($1, $2, $3, $4) returning id', [who && uid(who), name, role, treasurer]);
  ids = { admin: await member('Admin', 'admin', 'admin'), director: await member('Dir', 'director', 'director'), treasurer: await member('Trés', 'treasurer', 'member', true), alice: await member('Alice', 'alice'), paper: await member('Papier', null) };
  ids.cafe = await one(`insert into club_bar_items (name, price, sort) values ('Café', 50, 1) returning id`);
  ids.beer = await one(`insert into club_bar_items (name, price, price_std, sort, alcohol) values ('Bière', 200, 350, 2, true) returning id`);
});

describe('installation', () => {
  it('une seule version des fonctions remplacées, et les droits du strict nécessaire', async () => {
    const [v] = await root<{ n: number }>(`select count(*)::int as n from pg_proc where proname in ('club_bar_take', 'club_bar_checkout_open', 'club_bar_save_item', 'club_bar_set_credit')`);
    expect(v.n).toBe(4);
    for (const who of ['anon', 'alice'] as const) expect(await said(call(who, 'club_bar_checkout_open_key', { p_key: 'x' }))).toMatch(/permission denied/);
    expect(await said(call('anon', 'club_bar_set_tarifs', { p_dual: true, p_extra: null, p_credit_std: null }))).toMatch(/permission denied/);
    expect(await said(call('anon', 'club_bar_paylink_info', { p_key: 'mauvaise' }))).toMatch(/plus valable/);
    expect(await said(as('admin', 'select * from club_bar_paylinks'))).toMatch(/permission denied/);
  });
  it('les écrans d\'avant marchent encore (produit sans prix non premium)', async () => {
    await call('admin', 'club_bar_save_item', { p_id: ids.cafe, p_name: 'Café', p_emoji: '', p_price: 60, p_active: true, p_alcohol: null });
    expect((await root<{ price: number }>('select price from club_bar_items where id = $1', [ids.cafe]))[0].price).toBe(60);
  });
});

describe('deux tarifs', () => {
  it('désactivés : un seul prix ; activés : le prix non premium pour une fiche sans compte', async () => {
    await take('director', ids.paper, ids.beer);
    expect(await lastPrice(ids.paper)).toBe(200);
    expect(await said(tarifs('alice', true))).toMatch(/réservée/);
    await tarifs('treasurer', true);
    expect((await account('alice')).dualPrice).toBe(true);
    await take('director', ids.paper, ids.beer);
    expect(await lastPrice(ids.paper)).toBe(350);
    // Sans prix à part : le prix premium plus le supplément.
    await take('director', ids.paper, ids.cafe);
    expect(await lastPrice(ids.paper)).toBe(150);
    await tarifs('director', null, 50);
    await take('director', ids.paper, ids.cafe);
    expect(await lastPrice(ids.paper)).toBe(100);
    // Un premium paie toujours le prix premium.
    await take('alice', ids.alice, ids.beer);
    expect(await lastPrice(ids.alice)).toBe(200);
  });
  it('au comptoir aussi, payé tout de suite compris ; la tablette sait qui est premium', async () => {
    await tarifs('admin', true);
    const key = await call<string>('director', 'club_bar_create_kiosk', { p_name: 'Bar' });
    await take('anon', ids.paper, ids.beer, { p_key: key, p_paid: 'cash' });
    expect(await root('select amount from club_bar_payments where member_id = $1', [ids.paper])).toEqual([{ amount: 350 }]);
    const c = await call<{ dual: boolean; extra: number; people: { name: string; premium: boolean }[]; items: { name: string; price_std: number | null }[] }>('anon', 'club_bar_counter', { p_key: key });
    expect([c.dual, c.extra]).toEqual([true, 100]);
    expect(c.people.find(p => p.name === 'Papier')!.premium).toBe(false);
    expect(c.people.find(p => p.name === 'Alice')!.premium).toBe(true);
    expect(c.items.map(i => i.price_std)).toEqual([null, 350]);
  });
  it('le prix non premium se règle par produit', async () => {
    await call('director', 'club_bar_save_item', { p_id: ids.cafe, p_name: 'Café', p_emoji: '', p_price: 50, p_active: true, p_alcohol: false, p_price_std: 120 });
    expect((await root<{ price_std: number }>('select price_std from club_bar_items where id = $1', [ids.cafe]))[0].price_std).toBe(120);
    expect(await said(call('director', 'club_bar_save_item', { p_id: ids.cafe, p_name: 'Café', p_emoji: '', p_price: 50, p_active: true, p_alcohol: false, p_price_std: 20000 }))).toMatch(/non premium invalide/);
  });
});

describe('l\'ardoise des non-premium', () => {
  it('une règle générale, et le cas par cas dans la fiche', async () => {
    await tarifs('director', null, null, false);
    expect(await said(take('director', ids.paper, ids.cafe))).toMatch(/Ardoise fermée/);
    // Un premium n'est pas concerné par la règle des non-premium.
    expect(await said(take('alice', ids.alice, ids.cafe))).toBe('accepté');
    expect((await account('treasurer')).team!.closed).toEqual([{ member_id: ids.paper, by: null, at: null }]);
    // Permise pour cette fiche, malgré la règle.
    await call('treasurer', 'club_bar_set_credit', { p_member: ids.paper, p_allowed: true });
    expect(await said(take('director', ids.paper, ids.cafe))).toBe('accepté');
    expect((await account('treasurer')).team!.overrides).toEqual([expect.objectContaining({ member_id: ids.paper, allowed: true })]);
    // Retour à la règle générale.
    await call('treasurer', 'club_bar_set_credit', { p_member: ids.paper, p_allowed: null });
    expect(await said(take('director', ids.paper, ids.cafe))).toMatch(/Ardoise fermée/);
    expect((await account('treasurer')).team!.overrides).toEqual([]);
    // Sans choix pour la fiche, rien n'est écrit si rien ne change.
    await call('treasurer', 'club_bar_set_credit', { p_member: ids.alice, p_allowed: true });
    await call('treasurer', 'club_bar_set_credit', { p_member: ids.alice, p_allowed: null });
    expect(await root(`select count(*)::int as n from club_bar_credit where member_id = $1`, [ids.alice])).toEqual([{ n: 0 }]);
    // Le journal dit le retour à la règle générale.
    const j = await call<{ entries: { kind: string; label: string }[] }>('director', 'club_bar_ledger', { p_from: '2000-01-01', p_to: '2100-01-01' });
    expect(j.entries.filter(e => e.kind === 'credit').map(e => e.label)).toEqual(['Ardoise : règle générale', 'Ardoise rouverte']);
  });
});

describe('le QR code de paiement', () => {
  it('créé par l\'équipe pour un non-premium, il ne montre que son ardoise', async () => {
    expect(await said(call('alice', 'club_bar_paylink_create', { p_member: ids.paper }))).toMatch(/réservée/);
    expect(await said(call('director', 'club_bar_paylink_create', { p_member: ids.alice }))).toMatch(/Alice a l'application/);
    const key = await call<string>('director', 'club_bar_paylink_create', { p_member: ids.paper });
    expect(key).toMatch(/^[0-9a-f]{64}$/);
    expect((await account('treasurer')).team!.links).toEqual([expect.objectContaining({ member_id: ids.paper, name: 'Papier' })]);
    await tarifs('admin', true);
    await take('director', ids.paper, ids.beer);
    const info = await call<{ name: string; slate: { taken: number; paid: number }; lines: { label: string; price: number }[]; online: boolean; credit: boolean }>('anon', 'club_bar_paylink_info', { p_key: key });
    expect(info).toMatchObject({ name: 'Papier', slate: { taken: 350, paid: 0 }, online: false, credit: true });
    expect(info.lines.map(l => [l.label, l.price])).toEqual([['Bière', 350]]);
    expect(Object.keys(info).sort()).toEqual(['credit', 'lines', 'name', 'online', 'payInfo', 'prepaid', 'slate']);
    // Un nouveau QR code remplace l'ancien ; retiré, plus rien.
    const again = await call<string>('treasurer', 'club_bar_paylink_create', { p_member: ids.paper });
    expect(await said(call('anon', 'club_bar_paylink_info', { p_key: key }))).toMatch(/plus valable/);
    await call('director', 'club_bar_paylink_revoke', { p_member: ids.paper });
    expect(await said(call('anon', 'club_bar_paylink_info', { p_key: again }))).toMatch(/plus valable/);
  });
  it('le paiement par carte du QR code : son ardoise, par la fonction serveur seulement', async () => {
    const key = await call<string>('director', 'club_bar_paylink_create', { p_member: ids.paper });
    await take('director', ids.paper, ids.beer);
    expect(await said(call('service', 'club_bar_checkout_open_key', { p_key: key }))).toMatch(/pas activé/);
    await root('update club_bar_settings set online = true');
    expect(await call('service', 'club_bar_checkout_open_key', { p_key: key })).toMatchObject({ amount: 200, kind: 'slate' });
    expect(await said(call('service', 'club_bar_checkout_open_key', { p_key: key, p_amount: 1000 }))).toMatch(/recharge du compte n'est pas ouverte/);
    expect(await said(call('service', 'club_bar_checkout_open_key', { p_key: 'faux' }))).toMatch(/plus valable/);
    expect(await root('select member_id from club_bar_checkouts')).toEqual([{ member_id: ids.paper }]);
  });
});
