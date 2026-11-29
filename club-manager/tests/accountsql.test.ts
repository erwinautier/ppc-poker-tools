/** 010_club_bar_account.sql dans un vrai PostgreSQL : solde, ardoise fermée, alcool, remboursement, effacement, journal. */
import { readFileSync } from 'node:fs';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';

const FILES = ['001_club.sql', '002_club_accounts.sql', '003_club_bar.sql', '008_club_bar_online.sql', '010_club_bar_account.sql'];
const SQL = Object.fromEntries(FILES.map(f => [f.slice(0, 3), readFileSync(new URL(`../supabase/${f}`, import.meta.url), 'utf8')]));
let db: PGlite;
const U = { admin: 'd1', director: 'd2', treasurer: 'd3', alice: 'd4', bob: 'd5' } as const;
type Who = keyof typeof U | 'anon';
const uid = (w: keyof typeof U) => `00000000-0000-0000-0000-0000000000${U[w]}`;

const SETUP = `
  create role anon nologin; create role authenticated nologin; create role service_role nologin;
  create schema auth; grant usage on schema auth, public to anon, authenticated, service_role;
  create table auth.users (id uuid primary key, email text, email_confirmed_at timestamptz default now(), created_at timestamptz default now());
  create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  grant execute on function auth.uid() to anon, authenticated, service_role;
  create publication supabase_realtime;
  alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
  alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
  create table public.profiles (id uuid primary key references auth.users (id) on delete cascade, username text);
`;

async function as<T = Record<string, unknown>>(who: Who, sql: string, params: unknown[] = []): Promise<T[]> {
  return db.transaction(async tx => {
    await tx.exec(`set local role ${who === 'anon' ? 'anon' : 'authenticated'}`);
    await tx.query(`select set_config('request.jwt.claim.sub', $1, true)`, [who === 'anon' ? '' : uid(who)]);
    return (await tx.query<T>(sql, params)).rows;
  });
}
const root = async <T = Record<string, unknown>>(sql: string, p: unknown[] = []) => (await db.query<T>(sql, p)).rows;
/** Appel par noms, comme PostgREST. */
async function call<T = unknown>(who: Who, fn: string, args: Record<string, unknown> = {}): Promise<T> {
  const e = Object.entries(args);
  return (await as<{ r: T }>(who, `select ${fn}(${e.map(([k], i) => `${k} => $${i + 1}`).join(', ')}) as r`, e.map(([, v]) => v)))[0].r;
}
const said = (x: Promise<unknown>) => x.then(() => 'accepté', (e: Error) => e.message);
let n = 0;
const lineId = () => `20000000-0000-0000-0000-${String(++n).padStart(12, '0')}`;
async function take(who: Who, member: string, item: string, extra: Record<string, unknown> = {}): Promise<string> {
  const p_id = lineId();
  await call(who, 'club_bar_take', { p_id, p_member: member, p_item: item, ...extra });
  return p_id;
}
const balance = async (id: string) => (await root<{ b: number }>('select paid - taken as b from club_bar_slates($1)', [id]))[0].b;
const cover = async (id: string) => (await root<{ b: number }>('select public.club_bar_cover($1) as b', [id]))[0].b;
const receive = (who: Who, member: string, amount: number, method = 'cash') => call(who, 'club_bar_receive', { p_member: member, p_amount: amount, p_method: method });
const age = (id: string, days: number) => root(`update club_bar_lines set created_at = now() - $2 * interval '1 day' where id = $1`, [id, days]);
interface Account { prepaid: boolean; alcoholCash: boolean; writeoffDays: number; credit: boolean; refund: { id: string; amount: number } | null; team: { closed: { member_id: string; by: string }[]; refunds: { member_id: string; amount: number; current: number }[]; writeoffs: { member_id: string; amount: number }[] } | null }
const account = (who: Who) => call<Account>(who, 'club_bar_account');

let ids: Record<string, string>;
beforeAll(async () => {
  db = new PGlite();
  await db.exec(SETUP);
  await db.exec(SQL['001']); await db.exec(SQL['002']);
  for (const k of Object.keys(U) as (keyof typeof U)[]) await root('insert into auth.users (id, email) values ($1, $2)', [uid(k), `${k}@exemple.test`]);
  for (const k of ['003', '008', '010', '010']) await db.exec(SQL[k]);
  // L'ordre de relance documenté : 003, puis 008, puis 010.
  for (const k of ['003', '008', '010']) await db.exec(SQL[k]);
});
beforeEach(async () => {
  await db.exec(`delete from club_bar_writeoffs; delete from club_bar_refunds; delete from club_bar_credit; delete from club_bar_payments; delete from club_bar_checkouts;
    delete from club_bar_lines; delete from club_bar_kiosks; delete from club_bar_items; delete from club_members;
    update club_bar_settings set prepaid = false, alcohol_cash = false, writeoff_days = 0, online = false;`);
  const one = async (sql: string, p: unknown[] = []) => (await root<{ id: string }>(sql, p))[0].id;
  const member = (name: string, who: keyof typeof U, role = 'member', treasurer = false) => one('insert into club_members (user_id, name, role, treasurer) values ($1, $2, $3, $4) returning id', [uid(who), name, role, treasurer]);
  ids = { admin: await member('Admin', 'admin', 'admin'), director: await member('Dir', 'director', 'director'), treasurer: await member('Trés', 'treasurer', 'member', true), alice: await member('Alice', 'alice'), bob: await member('Bob', 'bob') };
  ids.cafe = await one(`insert into club_bar_items (name, price, sort) values ('Café', 50, 1) returning id`);
  ids.beer = await one(`insert into club_bar_items (name, price, sort, alcohol) values ('Bière', 200, 2, true) returning id`);
});

describe('installation', () => {
  it('une seule version de chaque fonction remplacée, et les droits du strict nécessaire', async () => {
    const [v] = await root<{ n: number }>(`select count(*)::int as n from pg_proc where proname in ('club_bar_take', 'club_bar_checkout_open', 'club_bar_save_item')`);
    expect(v.n).toBe(3);
    for (const fn of ['club_bar_account', 'club_bar_ledger', 'club_bar_refund_ask']) expect(await said(call('anon', fn, fn === 'club_bar_ledger' ? { p_from: '2000-01-01', p_to: '2100-01-01' } : {}))).toMatch(/permission denied/);
    for (const fn of ['club_bar_cover', 'club_bar_credit_ok']) expect(await said(call('alice', fn, { p_member: ids.alice }))).toMatch(/permission denied/);
    for (const t of ['club_bar_credit', 'club_bar_refunds', 'club_bar_writeoffs']) expect(await said(as('admin', `select * from ${t}`))).toMatch(/permission denied/);
  });
  it('les anciens écrans marchent encore : noter sans « p_paid », produit sans « p_alcohol »', async () => {
    await call('alice', 'club_bar_take', { p_id: lineId(), p_member: ids.alice, p_item: ids.cafe, p_guest: false, p_at: null, p_key: null });
    await call('admin', 'club_bar_save_item', { p_id: ids.beer, p_name: 'Bière', p_emoji: '', p_price: 250, p_active: true });
    expect((await root<{ alcohol: boolean; price: number }>('select alcohol, price from club_bar_items where id = $1', [ids.beer]))[0]).toEqual({ alcohol: true, price: 250 });
    await call('admin', 'club_bar_save_item', { p_id: ids.beer, p_name: 'Bière', p_emoji: '', p_price: 250, p_active: true, p_alcohol: false });
    expect((await root<{ alcohol: boolean }>('select alcohol from club_bar_items where id = $1', [ids.beer]))[0].alcohol).toBe(false);
  });
});

describe('noter une conso', () => {
  it('ardoise permise par défaut ; fermée, seule la conso couverte ou payée tout de suite passe', async () => {
    await take('alice', ids.alice, ids.cafe);
    expect(await balance(ids.alice)).toBe(-50);
    expect(await said(call('alice', 'club_bar_set_credit', { p_member: ids.bob, p_allowed: false }))).toMatch(/réservée/);
    await call('treasurer', 'club_bar_set_credit', { p_member: ids.alice, p_allowed: false });
    expect((await account('alice')).credit).toBe(false);
    expect((await account('director')).team!.closed).toEqual([{ member_id: ids.alice, by: 'Trés', at: expect.any(String) }]);
    expect(await said(take('alice', ids.alice, ids.cafe))).toMatch(/Ardoise fermée/);
    // Payée tout de suite : la conso et sa déclaration, liées.
    const l = await take('alice', ids.alice, ids.cafe, { p_paid: 'cash' });
    expect(await root(`select amount, method, status, declared_by = $2 as mine from club_bar_payments where line_id = $1`, [l, ids.alice])).toEqual([{ amount: 50, method: 'cash', status: 'pending', mine: true }]);
    // Couverte par une avance : rien à payer sur le moment.
    await receive('treasurer', ids.alice, 500);
    expect(await cover(ids.alice)).toBe(450);
    await take('alice', ids.alice, ids.beer);
    expect(await cover(ids.alice)).toBe(250);
    await call('director', 'club_bar_set_credit', { p_member: ids.alice, p_allowed: true });
    expect((await account('alice')).credit).toBe(true);
    expect(await said(call('director', 'club_bar_set_credit', { p_member: ids.director, p_allowed: false }))).toMatch(/Quelqu'un d'autre/);
  });
  it('alcool : jamais sur l\'ardoise une fois la règle activée', async () => {
    await take('bob', ids.bob, ids.beer);
    expect(await said(call('director', 'club_bar_set_account', { p_prepaid: null, p_alcohol: true }))).toMatch(/trésorerie et les administrateurs/);
    await call('admin', 'club_bar_set_account', { p_prepaid: null, p_alcohol: true });
    expect(await said(take('bob', ids.bob, ids.beer))).toMatch(/Pas d'alcool sur l'ardoise/);
    expect(await said(take('bob', ids.bob, ids.cafe))).toBe('accepté');
    expect(await said(take('bob', ids.bob, ids.beer, { p_paid: 'cash' }))).toBe('accepté');
    expect(await said(take('bob', ids.bob, ids.beer, { p_paid: 'card' }))).toMatch(/en espèces/);
    // Bière et café dus (250), bière payée (200, déclarée) : 450 de plus laissent 200 d'avance, la bière est couverte.
    await receive('treasurer', ids.bob, 450);
    expect(await cover(ids.bob)).toBe(200);
    expect(await said(take('bob', ids.bob, ids.beer))).toBe('accepté');
  });
  it('au comptoir : la tablette note une conso payée tout de suite', async () => {
    const key = await call<string>('director', 'club_bar_create_kiosk', { p_name: 'Bar' });
    await call('treasurer', 'club_bar_set_credit', { p_member: ids.bob, p_allowed: false });
    expect(await said(take('anon', ids.bob, ids.cafe, { p_key: key }))).toMatch(/Ardoise fermée/);
    const l = await take('anon', ids.bob, ids.cafe, { p_key: key, p_paid: 'cash' });
    expect(await root(`select declared_by, by_kiosk is not null as kiosk, status from club_bar_payments where line_id = $1`, [l])).toEqual([{ declared_by: null, kiosk: true, status: 'pending' }]);
    // Annulée : sa déclaration part avec elle.
    await call('anon', 'club_bar_undo', { p_line: l, p_key: key });
    expect(await root(`select count(*)::int as n from club_bar_payments`)).toEqual([{ n: 0 }]);
  });
  it('payée tout de suite : on annule la conso, pas la déclaration seule', async () => {
    const l = await take('alice', ids.alice, ids.beer, { p_paid: 'cash' });
    const [{ id }] = await root<{ id: string }>('select id from club_bar_payments where line_id = $1', [l]);
    expect(await said(call('alice', 'club_bar_withdraw', { p_payment: id }))).toMatch(/annule plutôt la conso/);
    // Validée entre-temps : annuler la conso laisse le paiement, qui devient une avance.
    await call('treasurer', 'club_bar_decide', { p_payment: id, p_ok: true });
    await call('alice', 'club_bar_undo', { p_line: l });
    expect(await balance(ids.alice)).toBe(200);
  });
});

describe('rembourser l\'avance', () => {
  it('demandée par l\'adhérent, faite par la trésorerie, tracée et définitive', async () => {
    expect(await said(call('alice', 'club_bar_refund_ask'))).toMatch(/pas d'avance/);
    await receive('treasurer', ids.alice, 1000);
    await take('alice', ids.alice, ids.cafe);
    expect(await call('alice', 'club_bar_refund_ask')).toBe(950);
    expect(await said(call('alice', 'club_bar_refund_ask'))).toMatch(/déjà en cours/);
    expect((await account('alice')).refund).toMatchObject({ amount: 950 });
    await take('alice', ids.alice, ids.cafe);
    expect((await account('director')).team!.refunds).toEqual([expect.objectContaining({ member_id: ids.alice, amount: 950, current: 900 })]);
    expect(await said(call('director', 'club_bar_refund', { p_member: ids.alice, p_method: 'cash' }))).toMatch(/valident/);
    expect(await said(call('treasurer', 'club_bar_refund', { p_member: ids.alice, p_method: 'cheque' }))).toMatch(/espèces ou par virement/);
    expect(await call('treasurer', 'club_bar_refund', { p_member: ids.alice, p_method: 'transfer' })).toBe(900);
    expect(await balance(ids.alice)).toBe(0);
    expect((await account('alice')).refund).toBeNull();
    expect(await root(`select status, amount, method from club_bar_refunds`)).toEqual([{ status: 'done', amount: 900, method: 'transfer' }]);
    const [{ id }] = await root<{ id: string }>(`select line_id as id from club_bar_refunds`);
    expect(await said(call('admin', 'club_bar_undo', { p_line: id }))).toMatch(/ne s'annule pas/);
    // Sans demande : la trésorerie rembourse directement ; jamais sa propre avance.
    await receive('admin', ids.treasurer, 300);
    expect(await said(call('treasurer', 'club_bar_refund', { p_member: ids.treasurer, p_method: 'cash' }))).toMatch(/Quelqu'un d'autre/);
    expect(await call('admin', 'club_bar_refund', { p_member: ids.treasurer, p_method: 'cash' })).toBe(300);
  });
  it('une demande s\'annule', async () => {
    await receive('treasurer', ids.bob, 200);
    await call('bob', 'club_bar_refund_ask');
    await call('bob', 'club_bar_refund_cancel');
    expect((await account('bob')).refund).toBeNull();
    expect(await said(call('bob', 'club_bar_refund_cancel'))).toMatch(/Aucune demande/);
  });
});

describe('effacer une ardoise trop ancienne', () => {
  it('jamais seul : proposé à l\'équipe, qui efface ou garde', async () => {
    const old = await take('alice', ids.alice, ids.beer); await age(old, 40);
    await take('alice', ids.alice, ids.cafe);
    expect((await account('director')).team!.writeoffs).toEqual([]);
    expect(await said(call('director', 'club_bar_writeoff', { p_member: ids.alice }))).toMatch(/pas activé/);
    expect(await said(call('alice', 'club_bar_set_writeoff', { p_days: 30 }))).toMatch(/réservée/);
    await call('director', 'club_bar_set_writeoff', { p_days: 30 });
    expect((await account('alice')).team).toBeNull();
    expect((await account('treasurer')).team!.writeoffs).toEqual([expect.objectContaining({ member_id: ids.alice, amount: 200 })]);
    // Gardée : la proposition disparaît, et revient si l'impayé grossit.
    expect(await call('treasurer', 'club_bar_writeoff', { p_member: ids.alice, p_keep: true })).toBe(0);
    expect((await account('treasurer')).team!.writeoffs).toEqual([]);
    const older = await take('alice', ids.alice, ids.cafe); await age(older, 35);
    expect((await account('treasurer')).team!.writeoffs).toEqual([expect.objectContaining({ amount: 250 })]);
    // Effacée : seulement ce qui dépasse le délai ; la conso récente reste due.
    expect(await call('director', 'club_bar_writeoff', { p_member: ids.alice })).toBe(250);
    expect(await balance(ids.alice)).toBe(-50);
    expect((await account('treasurer')).team!.writeoffs).toEqual([]);
    expect(await said(call('director', 'club_bar_writeoff', { p_member: ids.alice }))).toMatch(/Rien d'impayé/);
    // Un paiement éteint d'abord le plus ancien : rien à effacer.
    const b1 = await take('bob', ids.bob, ids.beer); await age(b1, 60);
    await receive('treasurer', ids.bob, 200);
    expect((await account('treasurer')).team!.writeoffs).toEqual([]);
  });
  it('pas sa propre ardoise, sauf si personne d\'autre ne peut', async () => {
    await call('admin', 'club_bar_set_writeoff', { p_days: 10 });
    const l = await take('director', ids.director, ids.beer); await age(l, 20);
    expect(await said(call('director', 'club_bar_writeoff', { p_member: ids.director }))).toMatch(/Quelqu'un d'autre/);
    expect(await call('admin', 'club_bar_writeoff', { p_member: ids.director })).toBe(200);
  });
});

describe('recharger par carte', () => {
  it('le montant choisi, seulement si la recharge est ouverte', async () => {
    await root('update club_bar_settings set online = true');
    expect(await said(call('alice', 'club_bar_checkout_open', { p_amount: 2000 }))).toMatch(/pas ouverte/);
    await call('treasurer', 'club_bar_set_account', { p_prepaid: true, p_alcohol: null });
    expect(await call('alice', 'club_bar_checkout_open', { p_amount: 2000 })).toMatchObject({ amount: 2000, kind: 'topup' });
    for (const [a, m] of [[50, /commence à 1 €/], [20001, /limitée à 200 €/]] as const) expect(await said(call('alice', 'club_bar_checkout_open', { p_amount: a }))).toMatch(m);
    // Sans montant : l'ardoise, comme avant.
    expect(await said(call('alice', 'club_bar_checkout_open'))).toMatch(/Rien à payer/);
    await take('alice', ids.alice, ids.beer);
    expect(await call('alice', 'club_bar_checkout_open')).toMatchObject({ amount: 200, kind: 'slate' });
  });
});

describe('le journal de la trésorerie', () => {
  it('chaque opération, son effet, le solde après, et les totaux', async () => {
    const t0 = new Date(Date.now() - 60_000).toISOString();
    await take('alice', ids.alice, ids.beer);
    await take('alice', ids.alice, ids.cafe, { p_paid: 'cash' });
    await receive('treasurer', ids.alice, 1000, 'transfer');
    await call('treasurer', 'club_bar_set_credit', { p_member: ids.bob, p_allowed: false });
    await call('alice', 'club_bar_refund_ask');
    await call('treasurer', 'club_bar_refund', { p_member: ids.alice, p_method: 'cash' });
    expect(await said(call('alice', 'club_bar_ledger', { p_from: t0, p_to: '2100-01-01' }))).toMatch(/réservée/);
    const j = await call<{ entries: { kind: string; label: string; amount: number; status: string; balance: number | null; name: string; method: string | null; by: string | null }[]; balances: Record<string, number>; payments: { method: string; validated: number; pending: number }[]; refunds: { method: string; amount: number }[]; sales: number; truncated: boolean }>('director', 'club_bar_ledger', { p_from: t0, p_to: '2100-01-01' });
    const mine = j.entries.filter(e => e.name === 'Alice').reverse();
    expect(mine.map(e => [e.kind, e.amount, e.status, e.balance])).toEqual([
      ['conso', -200, 'ok', -200], ['conso', -50, 'ok', -250], ['payment', 50, 'pending', -250], ['payment', 1000, 'validated', 750], ['refund', -750, 'ok', 0],
    ]);
    expect(mine[2].label).toBe('Payé avec la conso');
    expect(mine[4]).toMatchObject({ method: 'cash', by: 'Trés' });
    expect(j.entries.find(e => e.kind === 'credit')).toMatchObject({ name: 'Bob', label: 'Ardoise fermée', amount: 0, by: 'Trés' });
    expect(j.balances).toEqual({ advances: 0, advanceCount: 0, debts: 0, debtCount: 0, pending: 50 });
    expect(j.payments).toEqual([{ method: 'cash', validated: 0, pending: 50, count: 1 }, { method: 'transfer', validated: 1000, pending: 0, count: 1 }]);
    expect(j.refunds).toEqual([{ method: 'cash', amount: 750, count: 1 }]);
    expect(j).toMatchObject({ sales: 250, truncated: false });
    // Hors période : rien.
    expect((await call<{ entries: unknown[] }>('director', 'club_bar_ledger', { p_from: '2000-01-01', p_to: t0 })).entries).toEqual([]);
  });
});
