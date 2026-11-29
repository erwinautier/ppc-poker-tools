/**
 * Paiement par carte (HelloAsso) : 008_club_bar_online.sql dans un vrai PostgreSQL, les deux
 * fonctions serveur, le vrai client de l'application, et la démo. Aucun appel ne sort de la
 * machine : Supabase est imité au-dessus de PGlite, HelloAsso par un faux serveur.
 */
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { createClient } from '@supabase/supabase-js';
import { messageOf, type Api } from '../src/lib/api';
import { DEFAULT_BAR, haReturn, unseen, type BarApi } from '../src/lib/bar';
import { createDemoBar, slateOf, type BarActor, type BarDb } from '../src/lib/demoBar';
import type { Member } from '../src/lib/types';
import { notify, pay, siteFor, target, type CreateClient, type Deps } from '../supabase/functions/_shared/app';
import { paidOrder, type CheckoutIntent } from '../supabase/functions/_shared/helloasso';

const SQL = ['001_club.sql', '002_club_accounts.sql', '003_club_bar.sql', '008_club_bar_online.sql'].map(f => readFileSync(new URL(`../supabase/${f}`, import.meta.url), 'utf8'));
const BASE = 'https://kbkxzvsgusakjgmnbbmx.supabase.co';
const USERS = {
  admin: '00000000-0000-0000-0000-0000000000d1', director: '00000000-0000-0000-0000-0000000000d2', treasurer: '00000000-0000-0000-0000-0000000000d3',
  alice: '00000000-0000-0000-0000-0000000000d4', bob: '00000000-0000-0000-0000-0000000000d5',
} as const;
type Who = keyof typeof USERS;
const ENV: Record<string, string> = {
  SUPABASE_URL: BASE, SUPABASE_ANON_KEY: 'cle-publique', SUPABASE_SERVICE_ROLE_KEY: 'cle-de-service',
  HELLOASSO_CLIENT_ID: 'ha-client', HELLOASSO_CLIENT_SECRET: 'ha-secret', HELLOASSO_ORGANIZATION: 'ppc-test', HELLOASSO_SANDBOX: 'true',
  SITE_URLS: 'https://www.penthievre-poker-club.fr, https://ppc-poker-tools.vercel.app/',
};

let db: PGlite;
let api: Api;
let bar: BarApi;
const ids: Record<string, string> = {};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body ?? null), { status, headers: { 'content-type': 'application/json' } });
const quote = (s: string) => `"${s.replace(/"/g, '')}"`;

// ── Faux HelloAsso ──────────────────────────────────────────────────────────
interface Intent { body: { totalAmount: number; metadata: Record<string, string>; payer?: { email: string }; returnUrl: string; backUrl: string; errorUrl: string; itemName: string }; paid: boolean; total?: number; metadata?: unknown }
const HA = { tokens: 0, reads: 0, next: 100, valid: new Set<string>(), intents: new Map<number, Intent>(), refuse: false };
async function helloAsso(req: Request, url: URL): Promise<Response> {
  if (url.pathname === '/oauth2/token') {
    const p = new URLSearchParams(await req.text());
    expect(req.headers.get('content-type')).toBe('application/x-www-form-urlencoded');
    if (p.get('grant_type') !== 'client_credentials' || p.get('client_id') !== 'ha-client' || p.get('client_secret') !== 'ha-secret') return json({ error: 'invalid_client' }, 400);
    const t = `ha-jeton-${++HA.tokens}`;
    HA.valid.add(t);
    return json({ access_token: t, refresh_token: 'r', token_type: 'bearer', expires_in: 1799 });
  }
  if (!HA.valid.has((req.headers.get('authorization') ?? '').replace('Bearer ', ''))) return json({ message: 'Unauthorized' }, 401);
  const m = /^\/v5\/organizations\/ppc-test\/checkout-intents(?:\/(\d+))?$/.exec(url.pathname);
  if (!m) return json({ message: 'Not found' }, 404);
  if (req.method === 'POST') {
    if (HA.refuse) return json({ message: 'Organization cannot receive payments' }, 409);
    const body = await req.json() as Intent['body'] & { initialAmount: number; containsDonation: boolean };
    expect(body).toMatchObject({ initialAmount: body.totalAmount, containsDonation: false });
    expect(Number.isInteger(body.totalAmount)).toBe(true);
    for (const k of ['returnUrl', 'backUrl', 'errorUrl'] as const) expect(body[k]).toMatch(/^https:\/\//);
    const id = HA.next++;
    HA.intents.set(id, { body, paid: false });
    return json({ id, redirectUrl: `https://www.helloasso-sandbox.com/checkout/${id}` });
  }
  HA.reads++;
  const id = Number(m[1]), it = HA.intents.get(id);
  if (!it) return json({ message: 'Not found' }, 404);
  const total = it.total ?? it.body.totalAmount;
  return json({
    id, redirectUrl: `https://www.helloasso-sandbox.com/checkout/${id}`, metadata: it.metadata ?? it.body.metadata,
    // La commande n'existe qu'une fois le paiement autorisé ; la contribution volontaire est à part.
    ...(it.paid ? { order: { id: 9000 + id, formType: 'Checkout', checkoutIntentId: id, amount: { total, vat: 0, discount: 0 }, items: [{ amount: total, type: 'Payment' }], payments: [{ amount: total + 150, amountTip: 150, state: 'Authorized' }] } } : {}),
  });
}

// ── Faux Supabase : PostgREST et Auth au-dessus de PGlite, et les fonctions serveur ──
const deps = (over: Record<string, string | undefined> = {}): Deps => ({ env: k => k in over ? over[k] : ENV[k], createClient: createClient as unknown as CreateClient, fetch: relay });
async function relay(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const req = new Request(input, init);
  const url = new URL(req.url);
  if (url.hostname === 'api.helloasso-sandbox.com') return helloAsso(req, url);
  if (url.origin !== BASE) throw new Error(`appel inattendu : ${url.href}`);
  if (url.pathname === '/functions/v1/bar-pay') return pay(req, deps());
  if (url.pathname === '/functions/v1/bar-helloasso') return notify(req, deps());
  const bearer = (req.headers.get('authorization') ?? '').replace('Bearer ', '');
  const who = bearer in USERS ? bearer as Who : null;
  if (url.pathname.startsWith('/auth/v1/token')) {
    const body = await req.json() as { email: string };
    const w = body.email.split('@')[0] as Who;
    return json({ access_token: w, token_type: 'bearer', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, refresh_token: 'r', user: { id: USERS[w], email: body.email, aud: 'authenticated', app_metadata: {}, user_metadata: {}, created_at: '' } });
  }
  if (url.pathname === '/auth/v1/user') return who ? json({ id: USERS[who], email: `${who}@exemple.test`, aud: 'authenticated', app_metadata: {}, user_metadata: {}, created_at: '' }) : json({ msg: 'invalid' }, 401);
  if (url.pathname.startsWith('/auth/v1/')) return json({});
  if (!url.pathname.startsWith('/rest/v1/rpc/')) throw new Error(`chemin non prévu : ${url.pathname}`);
  const fn = url.pathname.slice('/rest/v1/rpc/'.length);
  const text = await req.text();
  const args = Object.entries(text ? JSON.parse(text) as object : {});
  try {
    return await db.transaction(async tx => {
      await tx.exec(`set local role ${bearer === 'cle-de-service' ? 'service_role' : who ? 'authenticated' : 'anon'}`);
      await tx.query(`select set_config('request.jwt.claim.sub', $1, true)`, [who ? USERS[who] : '']);
      const { rows } = await tx.query<{ r: unknown }>(`select ${quote(fn)}(${args.map(([k], i) => `${quote(k)} => $${i + 1}`).join(', ')}) as r`,
        args.map(([, v]) => typeof v === 'object' && v !== null ? JSON.stringify(v) : v));
      return json(rows[0]?.r ?? null);
    });
  } catch (e) {
    const x = e as { code?: string; message: string };
    return json({ code: x.code, message: x.message, details: null, hint: null }, x.code === '42883' ? 404 : 400);
  }
}

// ── Base ────────────────────────────────────────────────────────────────────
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
const root = async <T = Record<string, unknown>>(sql: string, p: unknown[] = []) => (await db.query<T>(sql, p)).rows;
async function as<T = Record<string, unknown>>(who: Who | 'anon' | 'service', sql: string, p: unknown[] = []): Promise<T[]> {
  return db.transaction(async tx => {
    await tx.exec(`set local role ${who === 'anon' ? 'anon' : who === 'service' ? 'service_role' : 'authenticated'}`);
    await tx.query(`select set_config('request.jwt.claim.sub', $1, true)`, [who === 'anon' || who === 'service' ? '' : USERS[who]]);
    return (await tx.query<T>(sql, p)).rows;
  });
}
const login = async (who: Who) => { await api.signOut(); await api.signIn(`${who}@exemple.test`, 'mot-de-passe'); };
const said = (x: Promise<unknown>) => x.then(() => 'accepté', e => messageOf(e));
const drink = (who: string, price: number) => root(`insert into club_bar_lines (id, member_id, item_id, label, price) values (gen_random_uuid(), $1, $2, 'Soda', $3)`, [ids[who], ids.soda, price]);
const checkoutOf = async (ha: number) => (await root<{ id: string; status: string; amount: number }>('select id, status, amount from club_bar_checkouts where ha_id = $1', [ha]))[0];
const hook = async (body: unknown) => (await (await notify(new Request(`${BASE}/functions/v1/bar-helloasso`, { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body) }), deps())).json()) as { status?: string; error?: string };
const lastIntent = () => Math.max(...HA.intents.keys());
const onlinePayments = async () => (await root<{ n: number }>(`select count(*)::int as n from club_bar_payments where method = 'online'`))[0].n;

beforeAll(async () => {
  db = new PGlite();
  await db.exec(SETUP);
  await db.exec(SQL[0]); await db.exec(SQL[1]);
  for (const [k, v] of Object.entries(USERS)) await root('insert into auth.users (id, email) values ($1, $2)', [v, `${k}@exemple.test`]);
  for (const s of SQL.slice(2)) await db.exec(s);
  // Deux fois, et dans l'ordre de relance documenté : 003 puis 008.
  await db.exec(SQL[3]); await db.exec(SQL[2]); await db.exec(SQL[3]);
  const one = async (sql: string, p: unknown[]) => (await root<{ id: string }>(sql, p))[0].id;
  const member = (name: string, who: Who, role = 'member', treasurer = false) => one('insert into club_members (user_id, name, role, treasurer) values ($1, $2, $3, $4) returning id', [USERS[who], name, role, treasurer]);
  ids.admin = await member('Admin', 'admin', 'admin'); ids.director = await member('Dir', 'director', 'director');
  ids.treasurer = await member('Trés', 'treasurer', 'member', true); ids.alice = await member('Alice', 'alice'); ids.bob = await member('Bob', 'bob');
  ids.soda = (await root<{ id: string }>(`insert into club_bar_items (name, price, sort) values ('Soda', 150, 1) returning id`))[0].id;

  const store = new Map<string, string>();
  vi.stubGlobal('fetch', relay);
  vi.stubGlobal('location', { origin: 'http://localhost', hash: '', search: '', pathname: '/club/' });
  vi.stubGlobal('window', { addEventListener: () => {}, dispatchEvent: () => true });
  vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); }, removeItem: (k: string) => { store.delete(k); } });
  vi.stubGlobal('CustomEvent', class { detail: unknown; constructor(_: string, o: { detail: unknown }) { this.detail = o.detail; } });
  api = (await import('../src/lib/supabaseApi')).createSupabaseApi();
  bar = (await import('../src/lib/cloudBar')).createCloudBar(api);
});
afterAll(() => vi.unstubAllGlobals());
beforeEach(async () => {
  await db.exec(`delete from club_bar_payments; delete from club_bar_checkouts; delete from club_bar_lines; delete from club_bar_ha_token; update club_bar_settings set online = false;`);
  Object.assign(HA, { tokens: 0, reads: 0, refuse: false });
  HA.valid.clear(); HA.intents.clear();
});

// ── Petites règles ──────────────────────────────────────────────────────────
describe('lecture des réponses', () => {
  const ci = (over: Partial<CheckoutIntent> = {}): CheckoutIntent => ({ id: 5, metadata: { checkout: 'c1' }, order: { id: 77, amount: { total: 300 }, items: [{ amount: 300 }], payments: [{ amount: 400, amountTip: 100, state: 'Authorized' }] }, ...over });
  it('payé : commande, paiement accepté, notre paiement, le bon montant', () => {
    expect(paidOrder(ci(), { checkout: 'c1', amount: 300 })).toBe(77);
    expect(paidOrder(ci({ order: null }), { checkout: 'c1', amount: 300 })).toBeNull();
    expect(paidOrder(ci({ order: { id: 77, payments: [{ amount: 300, state: 'Refused' }] } }), { checkout: 'c1', amount: 300 })).toBeNull();
    expect(paidOrder(ci({ metadata: { checkout: 'autre' } }), { checkout: 'c1', amount: 300 })).toBeNull();
    expect(paidOrder(ci(), { checkout: 'c1', amount: 250 })).toBeNull();
    // Sans détail des articles : le total des paiements, contribution retirée.
    expect(paidOrder(ci({ order: { id: 78, payments: [{ amount: 400, amountTip: 100, state: 'Authorized' }] } }), { checkout: 'c1', amount: 300 })).toBe(78);
  });
  it('l\'avis de HelloAsso : seulement de quoi savoir quel paiement relire', () => {
    expect(target({ eventType: 'Payment', metadata: { checkout: 'A1B2C3D4-0000-4000-8000-000000000001' } })).toEqual({ p_id: 'a1b2c3d4-0000-4000-8000-000000000001' });
    expect(target({ eventType: 'Order', data: { order: { checkoutIntentId: 42 } }, metadata: { id: 7 } })).toEqual({ p_ha: 42 });
    expect(target({ data: { checkoutIntentId: '43' } })).toEqual({ p_ha: 43 });
    for (const x of [null, 'texte', {}, { metadata: { checkout: 'pas-un-uuid' } }, { data: { order: { checkoutIntentId: -1 } } }]) expect(target(x)).toBeNull();
  });
  it('retour sur le site : l\'adresse de départ si elle est connue, jamais une autre', () => {
    const sites = ['https://www.penthievre-poker-club.fr', 'https://ppc-poker-tools.vercel.app'];
    expect(siteFor('https://ppc-poker-tools.vercel.app', sites)).toBe('https://ppc-poker-tools.vercel.app');
    expect(siteFor('https://ppc-poker-tools.vercel.app/', sites)).toBe('https://ppc-poker-tools.vercel.app');
    expect(siteFor('https://pirate.example', sites)).toBe(sites[0]);
    expect(siteFor(null, sites)).toBe(sites[0]);
  });
  it('retour de HelloAsso dans l\'adresse', () => {
    expect(haReturn('?checkoutIntentId=12&code=succeeded&orderId=9')).toEqual({ id: '12', kind: 'paid' });
    expect(haReturn('?ha=retour')).toEqual({ id: null, kind: 'back' });
    expect(haReturn('?ha=erreur&checkoutIntentId=12&error=x')).toEqual({ id: '12', kind: 'error' });
    expect(haReturn('?ha=erreur?checkoutIntentId=12')).toEqual({ id: '12', kind: 'error' });
    expect(haReturn('?checkoutIntentId=12&code=refused')).toEqual({ id: '12', kind: 'error' });
    expect(haReturn('?checkoutIntentId=12')).toEqual({ id: '12', kind: 'paid' });
    expect(haReturn('?demo')).toBeNull();
    expect(haReturn('')).toBeNull();
  });
});

// ── Droits ──────────────────────────────────────────────────────────────────
describe('droits', () => {
  it('seules les fonctions prévues sont ouvertes, à qui il faut', async () => {
    const open = async (role: string) => (await root<{ f: string }>(
      `select p.proname as f from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public' and (p.proname like 'club\\_bar\\_online%' or p.proname like 'club\\_bar\\_checkout%' or p.proname like 'club\\_bar\\_ha%' or p.proname = 'club_bar_set_online')
         and has_function_privilege($1, p.oid, 'execute') order by 1`, [role])).map(r => r.f.replace('club_bar_', ''));
    expect(await open('anon')).toEqual([]);
    expect(await open('authenticated')).toEqual(['checkout_mine', 'checkout_open', 'online', 'online_seen', 'set_online']);
    expect(await open('service_role')).toEqual(expect.arrayContaining(['checkout_attach', 'checkout_find', 'checkout_paid', 'ha_token', 'ha_token_save']));
    for (const t of ['club_bar_checkouts', 'club_bar_ha_token']) for (const who of ['anon', 'alice', 'admin'] as const) {
      await expect(as(who, `select * from ${t}`)).rejects.toThrow(/permission denied/);
    }
    await expect(as('alice', `select club_bar_checkout_paid(gen_random_uuid(), 1)`)).rejects.toThrow(/permission denied/);
    await expect(as('admin', `select club_bar_ha_token()`)).rejects.toThrow(/permission denied/);
  });
  it('« en ligne » ne se déclare ni ne s\'encaisse à la main', async () => {
    await expect(as('alice', `select club_bar_declare(300, 'online')`)).rejects.toThrow(/club_bar_payments_online_check/);
    await expect(as('treasurer', `select club_bar_receive($1, 300, 'online')`, [ids.alice])).rejects.toThrow(/club_bar_payments_online_check/);
    await as('alice', `select club_bar_declare(300, 'cash')`);
  });
  it('activer : trésorerie et administrateurs', async () => {
    await login('director');
    expect(await said(bar.setOnline(true))).toMatch(/trésorerie et les administrateurs/);
    await login('alice');
    expect(await said(bar.setOnline(true))).toMatch(/trésorerie et les administrateurs/);
    expect((await bar.load())!.online).toEqual({ on: false, recent: null });
    await login('treasurer');
    await bar.setOnline(true);
    await login('alice');
    expect((await bar.load())!.online!.on).toBe(true);
  });
});

// ── Le parcours ─────────────────────────────────────────────────────────────
describe('payer son ardoise par carte', () => {
  beforeEach(async () => { await root('update club_bar_settings set online = true'); });

  it('de bout en bout : ouvrir, payer chez HelloAsso, l\'avis, le retour, la trésorerie', async () => {
    await drink('alice', 150); await drink('alice', 150);
    await login('alice');
    const url = await bar.payOnline();
    expect(url).toBe(`https://www.helloasso-sandbox.com/checkout/${lastIntent()}`);
    const sent = HA.intents.get(lastIntent())!.body;
    expect(sent).toMatchObject({ totalAmount: 300, payer: { email: 'alice@exemple.test' }, returnUrl: 'https://www.penthievre-poker-club.fr/club/', backUrl: 'https://www.penthievre-poker-club.fr/club/?ha=retour', errorUrl: 'https://www.penthievre-poker-club.fr/club/?ha=erreur' });
    const c = await checkoutOf(lastIntent());
    expect(sent.metadata).toEqual({ checkout: c.id });
    expect(c).toMatchObject({ status: 'open', amount: 300 });

    // Pas encore payé : rien ne bouge, même si on prétend être revenu.
    expect(await bar.confirmOnline(String(lastIntent()))).toEqual({ status: 'open', amount: 300 });
    expect((await bar.load())!.slate).toMatchObject({ due: 300, open: 300 });
    expect(await hook({ eventType: 'Payment', metadata: { checkout: c.id } })).toEqual({ status: 'open' });

    // Payé chez HelloAsso, puis l'avis (Payment, puis Order) : soldé une seule fois.
    HA.intents.get(lastIntent())!.paid = true;
    expect(await hook({ eventType: 'Payment', data: { id: 1, amount: 450, state: 'Authorized' }, metadata: { checkout: c.id } })).toEqual({ status: 'paid' });
    expect(await hook({ eventType: 'Order', data: { order: { checkoutIntentId: lastIntent() } }, metadata: { checkout: c.id } })).toEqual({ status: 'paid' });
    const reads = HA.reads;
    expect(await bar.confirmOnline(String(lastIntent()))).toEqual({ status: 'paid', amount: 300 });
    expect(HA.reads).toBe(reads);
    expect(await onlinePayments()).toBe(1);
    const d = (await bar.load())!;
    expect(d.slate).toMatchObject({ due: 0, open: 0, pending: 0 });
    expect(d.payments[0]).toMatchObject({ amount: 300, method: 'online', status: 'validated', decided_by: null });
    expect(d.online!.recent).toBeNull();

    // La trésorerie le voit, signalé jusqu'à ce qu'elle l'ait vu.
    await login('director');
    let t = (await bar.load())!;
    expect(t.online!.recent).toMatchObject([{ name: 'Alice', amount: 300, method: 'online', seen: false }]);
    expect(unseen(t)).toBe(0); // un gestionnaire voit, ne valide pas
    expect(await said(bar.onlineSeen())).toMatch(/trésorerie et les administrateurs/);
    await login('treasurer');
    t = (await bar.load())!;
    expect(unseen(t)).toBe(1);
    await bar.onlineSeen();
    t = (await bar.load())!;
    expect(t.online!.recent).toMatchObject([{ seen: true, seen_by: 'Trés' }]);
    expect(unseen(t)).toBe(0);
    // Un seul jeton HelloAsso pour tout le parcours.
    expect(HA.tokens).toBe(1);
  });

  it('le retour suffit, même sans avis de HelloAsso', async () => {
    await drink('alice', 150);
    await login('alice');
    await bar.payOnline();
    HA.intents.get(lastIntent())!.paid = true;
    expect(await bar.confirmOnline(String(lastIntent()))).toEqual({ status: 'paid', amount: 150 });
    expect(await hook({ metadata: { checkout: (await checkoutOf(lastIntent())).id } })).toEqual({ status: 'paid' });
    expect(await onlinePayments()).toBe(1);
  });

  it('le montant : l\'ardoise du moment, moins ce qui est déclaré ; jamais celui du navigateur', async () => {
    await drink('alice', 150); await drink('alice', 150);
    await login('alice');
    await bar.declare(100, 'cash');
    const start = (body: object) => relay(`${BASE}/functions/v1/bar-pay`, { method: 'POST', headers: { authorization: 'Bearer alice', 'content-type': 'application/json' }, body: JSON.stringify({ action: 'start', ...body }) }).then(x => x.json()) as Promise<{ amount?: number; error?: string }>;
    const r = await start({ totalAmount: 1, initialAmount: 1 });
    expect(r.amount).toBe(200);
    expect(HA.intents.get(lastIntent())!.body.totalAmount).toBe(200);
    // Un montant choisi, c'est une recharge : la base d'avant le script 010 ne la connaît pas.
    expect(await start({ amount: 1 })).toEqual({ error: expect.stringMatching(/pas encore installé/) });
    expect(await start({ amount: 'beaucoup' })).toEqual({ error: 'Montant invalide.' });
  });

  it('refus clairs : désactivé, rien à payer, moins d\'1 €, trop de tentatives', async () => {
    await login('alice');
    expect(await said(bar.payOnline())).toMatch(/Rien à payer/);
    await drink('alice', 50);
    expect(await said(bar.payOnline())).toMatch(/commence à 1 €/);
    await drink('alice', 150);
    await root('update club_bar_settings set online = false');
    expect(await said(bar.payOnline())).toMatch(/pas activé/);
    await root('update club_bar_settings set online = true');
    for (let i = 0; i < 6; i++) await bar.payOnline();
    expect(await said(bar.payOnline())).toMatch(/Trop de tentatives/);
    expect(HA.intents.size).toBe(6);
  });

  it('le retour d\'un autre : introuvable', async () => {
    await drink('alice', 150);
    await login('alice');
    await bar.payOnline();
    HA.intents.get(lastIntent())!.paid = true;
    await login('bob');
    expect(await said(bar.confirmOnline(String(lastIntent())))).toMatch(/introuvable/i);
    expect(await said(bar.confirmOnline('abc'))).toMatch(/introuvable/i);
    expect(await onlinePayments()).toBe(0);
  });

  it('un faux avis ne fait rien, et ne coûte aucun appel à HelloAsso', async () => {
    await drink('alice', 150);
    await login('alice');
    await bar.payOnline();
    const reads = HA.reads;
    expect(await hook({ metadata: { checkout: '11111111-1111-4111-8111-111111111111' } })).toEqual({ status: 'unknown' });
    expect(await hook({ data: { order: { checkoutIntentId: 999999 } } })).toEqual({ status: 'unknown' });
    expect(await hook('pas du json')).toEqual({ status: 'ignored' });
    expect(await hook({ eventType: 'Form', data: { id: 3 } })).toEqual({ status: 'ignored' });
    expect(HA.reads).toBe(reads);
    // Un paiement réel, mais pas payé, ou pas du bon montant, ou pas le nôtre : rien.
    const c = await checkoutOf(lastIntent());
    expect(await hook({ metadata: { checkout: c.id } })).toEqual({ status: 'open' });
    Object.assign(HA.intents.get(lastIntent())!, { paid: true, total: 100 });
    expect(await hook({ metadata: { checkout: c.id } })).toEqual({ status: 'open' });
    Object.assign(HA.intents.get(lastIntent())!, { total: undefined, metadata: { checkout: '11111111-1111-4111-8111-111111111111' } });
    expect(await hook({ metadata: { checkout: c.id } })).toEqual({ status: 'open' });
    expect(await onlinePayments()).toBe(0);
  });

  it('HelloAsso : association pas encore vérifiée, jeton expiré ou révoqué', async () => {
    await drink('alice', 300);
    await login('alice');
    HA.refuse = true;
    expect(await said(bar.payOnline())).toMatch(/vérification/);
    HA.refuse = false;
    await bar.payOnline();
    expect(HA.tokens).toBe(1);
    await root(`update club_bar_ha_token set expires_at = now()`);
    await bar.payOnline();
    expect(HA.tokens).toBe(2);
    HA.valid.clear();
    await bar.payOnline();
    expect(HA.tokens).toBe(3);
    expect((await root<{ n: number }>('select count(*)::int as n from club_bar_checkouts where ha_id is not null'))[0].n).toBe(3);
  });

  it('la fonction serveur : connexion exigée, configuration exigée, préflight du navigateur', async () => {
    const call = (init: RequestInit, over = {}) => pay(new Request(`${BASE}/functions/v1/bar-pay`, init), deps(over));
    const opts = await call({ method: 'OPTIONS' });
    expect(opts.status).toBe(200);
    expect(opts.headers.get('access-control-allow-headers')).toMatch(/authorization/);
    expect((await call({ method: 'POST', body: '{"action":"start"}' })).status).toBe(401);
    const anon = await call({ method: 'POST', headers: { authorization: 'Bearer cle-publique' }, body: '{"action":"start"}' });
    expect(anon.status).toBe(400);
    expect(await anon.json()).toEqual({ error: 'Réservé aux adhérents connectés.' });
    const off = await call({ method: 'POST', headers: { authorization: 'Bearer alice' }, body: '{"action":"start"}' }, { HELLOASSO_CLIENT_SECRET: undefined });
    expect(off.status).toBe(503);
    expect((await call({ method: 'POST', headers: { authorization: 'Bearer alice' }, body: '{"action":"rembourser"}' })).status).toBe(400);
    expect((await notify(new Request(`${BASE}/functions/v1/bar-helloasso`, { method: 'POST', body: '{}' }), deps({ HELLOASSO_ORGANIZATION: '' }))).status).toBe(503);
  });

  it('fiche supprimée avant l\'avis : l\'argent reste visible pour la trésorerie', async () => {
    await drink('bob', 150);
    await login('bob');
    await bar.payOnline();
    HA.intents.get(lastIntent())!.paid = true;
    const c = await checkoutOf(lastIntent());
    await root('update club_bar_checkouts set member_id = null where id = $1', [c.id]);
    expect(await hook({ metadata: { checkout: c.id } })).toEqual({ status: 'paid' });
    await login('treasurer');
    expect((await bar.load())!.online!.recent).toMatchObject([{ name: 'Fiche supprimée', amount: 150, seen: false }]);
  });
});

// ── La démo ─────────────────────────────────────────────────────────────────
describe('démo', () => {
  const people: Member[] = [
    { id: 'Tres', user_id: 'u1', name: 'Trés', role: 'member', treasurer: true, active: true, created_at: '' },
    { id: 'Alice', user_id: 'u2', name: 'Alice', role: 'member', active: true, created_at: '' },
  ];
  it('paiement fait tout de suite ; les mêmes règles que la base', async () => {
    let actor: BarActor = { me: people[1], kiosk: false }, n = 0;
    const d: BarDb = { items: [], lines: [], payments: [], reminders: [], settings: { ...DEFAULT_BAR }, kiosks: [] };
    const demo = createDemoBar({ db: () => d, members: () => people, actor: () => actor, now: () => Date.now(), uid: () => `x${++n}`, saved: () => {}, watch: () => () => {} });
    expect(await said(demo.payOnline())).toMatch(/Rien à payer/);
    d.lines.push({ id: 'l1', member_id: 'Alice', item_id: 'soda', label: 'Soda', price: 350, guest: false, by_member: 'Alice', by_kiosk: null, created_at: new Date().toISOString(), cancelled_at: null });
    await demo.declare(100, 'cash');
    expect(await demo.payOnline()).toBeNull();
    expect(slateOf(d, people[1])).toMatchObject({ taken: 350, paid: 250, pending: 100 });
    expect(await said(demo.setOnline(false))).toMatch(/trésorerie/);
    actor = { me: people[0], kiosk: false };
    const t = (await demo.load())!;
    expect(t.online!.recent).toMatchObject([{ name: 'Alice', amount: 250, method: 'online', seen: false }]);
    expect(unseen(t)).toBe(1);
    await demo.onlineSeen();
    expect(unseen((await demo.load())!)).toBe(0);
    await demo.setOnline(false);
    actor = { me: people[1], kiosk: false };
    d.lines.push({ ...d.lines[0], id: 'l2' });
    expect((await demo.load())!.online!.on).toBe(false);
    expect(await said(demo.payOnline())).toMatch(/pas activé/);
  });
});

// En dernier : le script 010 installé, la recharge du compte par carte.
describe('recharger son compte par carte (010)', () => {
  beforeAll(async () => { await db.exec(readFileSync(new URL('../supabase/010_club_bar_account.sql', import.meta.url), 'utf8')); });
  beforeEach(async () => { await root('update club_bar_settings set online = true, prepaid = false'); });

  it('le montant choisi, contrôlé par la base, crédité une fois HelloAsso relu', async () => {
    await login('alice');
    expect(await said(bar.payOnline(2000))).toMatch(/recharge du compte n'est pas ouverte/);
    await root('update club_bar_settings set prepaid = true');
    for (const [a, m] of [[50, /commence à 1 €/], [25_000, /limitée à 200 €/]] as const) expect(await said(bar.payOnline(a))).toMatch(m);
    await drink('alice', 150);
    expect(await bar.payOnline(2000)).toBe(`https://www.helloasso-sandbox.com/checkout/${lastIntent()}`);
    expect(HA.intents.get(lastIntent())!.body).toMatchObject({ totalAmount: 2000, itemName: 'Buvette du club : recharge du compte' });
    HA.intents.get(lastIntent())!.paid = true;
    expect(await bar.confirmOnline(String(lastIntent()))).toEqual({ status: 'paid', amount: 2000 });
    // L'ardoise d'abord, le reste en avance.
    const d = (await bar.load())!;
    expect([d.slate.due, d.account?.prepaid]).toEqual([-1850, true]);
    // Sans montant : toujours l'ardoise (ici, rien à payer).
    expect(await said(bar.payOnline())).toMatch(/Rien à payer/);
  });
});

// Enfin : le script 011, le QR code de paiement d'un adhérent sans compte.
describe('payer avec son QR code (011)', () => {
  beforeAll(async () => { await db.exec(readFileSync(new URL('../supabase/011_club_bar_tarifs.sql', import.meta.url), 'utf8')); });
  beforeEach(async () => { await root('update club_bar_settings set online = true, prepaid = false'); });

  it('sans compte : la clé suffit, la fonction serveur ouvre le paiement, l\'avis solde l\'ardoise', async () => {
    const [{ id: paper }] = await root<{ id: string }>(`insert into club_members (name) values ('Papier') returning id`);
    ids.paper = paper;
    await login('director');
    const key = await bar.paylinkCreate(paper);
    await drink('paper', 300);
    await api.signOut();
    // Le navigateur du QR code n'a que la clé publique.
    const link = (body: object) => relay(`${BASE}/functions/v1/bar-pay`, { method: 'POST', headers: { authorization: 'Bearer cle-publique', 'content-type': 'application/json' }, body: JSON.stringify({ action: 'link', ...body }) }).then(r => r.json()) as Promise<{ url?: string; amount?: number; error?: string }>;
    expect(await link({ key: 'pas-une-cle' })).toEqual({ error: 'Ce QR code n\'est pas valable.' });
    expect(await link({ key: 'f'.repeat(64) })).toEqual({ error: expect.stringMatching(/plus valable/) });
    expect(await link({ key })).toEqual({ url: `https://www.helloasso-sandbox.com/checkout/${lastIntent()}`, amount: 300 });
    const sent = HA.intents.get(lastIntent())!.body;
    // Ni e-mail (HelloAsso le demande), ni clé chez HelloAsso.
    expect(sent.payer).toBeUndefined();
    expect(JSON.stringify(sent)).not.toContain(key);
    expect(sent.returnUrl).toBe('https://www.penthievre-poker-club.fr/club/?ha=lien');
    expect(await link({ key, amount: 1000 })).toEqual({ error: expect.stringMatching(/recharge du compte n'est pas ouverte/) });
    HA.intents.get(lastIntent())!.paid = true;
    expect(await hook({ metadata: { checkout: (await checkoutOf(lastIntent())).id } })).toEqual({ status: 'paid' });
    expect((await bar.paylinkInfo(key)).slate).toMatchObject({ taken: 300, paid: 300 });
    expect(haReturn('?ha=lien&checkoutIntentId=12&code=succeeded')).toEqual({ id: '12', kind: 'paid', link: true });
  });
});
