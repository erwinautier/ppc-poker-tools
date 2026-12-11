/** 019_club_bar_offer.sql dans un vrai PostgreSQL : se faire offrir une conso par un autre adhérent. */
import { readFileSync } from 'node:fs';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import type { BarLine, Gifts, Offer, Offers } from '../src/lib/bar';

const FILES = ['001_club.sql', '002_club_accounts.sql', '003_club_bar.sql', '008_club_bar_online.sql', '010_club_bar_account.sql',
  '011_club_bar_tarifs.sql', '012_club_premium.sql', '014_club_mails.sql', '017_club_merge.sql', '019_club_bar_offer.sql'];
const SQL = Object.fromEntries(FILES.map(f => [f.slice(0, 3), readFileSync(new URL(`../supabase/${f}`, import.meta.url), 'utf8')]));
let db: PGlite;
const U = { admin: 'd1', director: 'd2', treasurer: 'd3', alice: 'd4', bob: 'd5', carol: 'd6', carol2: 'd7', stranger: 'd8', left: 'd9' } as const;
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
async function call<T = unknown>(who: Who, fn: string, args: Record<string, unknown> = {}): Promise<T> {
  const e = Object.entries(args);
  return (await as<{ r: T }>(who, `select ${fn}(${e.map(([k], i) => `${k} => $${i + 1}`).join(', ')}) as r`, e.map(([, v]) => v)))[0].r;
}
const said = (x: Promise<unknown>) => x.then(() => 'accepté', (e: Error) => e.message);
let n = 0;
async function take(who: Who, member: string, item: string, extra: Record<string, unknown> = {}): Promise<string> {
  const p_id = `60000000-0000-0000-0000-${String(++n).padStart(12, '0')}`;
  await call(who, 'club_bar_take', { p_id, p_member: member, p_item: item, ...extra });
  return p_id;
}
const ask = (who: Who, line: string, to: string) => call<string>(who, 'club_bar_offer_ask', { p_line: line, p_to: to });
const answer = (who: Who, offer: string, ok: boolean, paid?: string) => call(who, 'club_bar_offer_answer', { p_offer: offer, p_ok: ok, ...(paid ? { p_paid: paid } : {}) });
const offers = (who: Who) => call<Offers>(who, 'club_bar_offers');
const lines = async (who: Who) => (await call<{ lines: BarLine[] }>(who, 'club_bar_load')).lines;
const taken = (id: string) => one<number>('select taken as v from club_bar_slates($1)', [id]);
const ageLine = (id: string, hours: number) => root(`update club_bar_lines set created_at = now() - $2 * interval '1 hour' where id = $1`, [id, hours]);
const ageOffer = (id: string, hours: number) => root(`update club_bar_offers set created_at = now() - $2 * interval '1 hour' where id = $1`, [id, hours]);

let ids: Record<string, string>;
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
  await db.exec(SQL['001']); await db.exec(SQL['002']);
  for (const k of Object.keys(U) as (keyof typeof U)[]) await root('insert into auth.users (id, email) values ($1, $2)', [uid(k), `${k}@exemple.test`]);
  for (const k of ['003', '008', '010', '011', '012', '014', '017', '019', '019']) await db.exec(SQL[k]);
  // L'ordre de relance documenté : 003 puis 019, 017 puis 019.
  for (const k of ['003', '008', '010', '011', '012', '019', '017', '019']) await db.exec(SQL[k]);
});
beforeEach(async () => {
  await db.exec(`delete from club_bar_gifts; delete from club_bar_offers; delete from club_bar_credit; delete from club_bar_payments; delete from club_bar_lines; delete from club_bar_items;
    delete from club_refused_accounts; delete from club_mail_outbox;
    update club_bar_settings set dual_price = false, std_extra = 100, credit_std = true, alcohol_cash = false;
    alter table club_members disable trigger user; delete from club_members; alter table club_members enable trigger user;`);
  const member = async (name: string, who: keyof typeof U | null, role = 'member', active = true) =>
    (await root<{ id: string }>('insert into club_members (user_id, name, role, active) values ($1, $2, $3, $4) returning id', [who && uid(who), name, role, active]))[0].id;
  ids = {
    admin: await member('Admin', 'admin', 'admin'), director: await member('Dir', 'director', 'director'),
    alice: await member('Alice', 'alice'), bob: await member('Bob', 'bob'), carol: await member('Carole', 'carol'),
    paper: await member('Papier', null), left: await member('Parti', 'left', 'member', false),
  };
  const item = async (name: string, price: number, alcohol = false) =>
    (await root<{ id: string }>('insert into club_bar_items (name, price, alcohol, emoji) values ($1, $2, $3, $4) returning id', [name, price, alcohol, name === 'Bière' ? '🍺' : '']))[0].id;
  ids.beer = await item('Bière', 200, true);
  ids.water = await item('Eau', 0);
});

describe('accès', () => {
  it('la table est fermée, les fonctions internes aussi', async () => {
    for (const who of ['anon', 'alice', 'admin'] as const) {
      for (const q of ['select * from club_bar_offers', 'delete from club_bar_offers', 'update club_bar_offers set id = id']) await expect(as(who, q)).rejects.toThrow(/permission denied/);
      for (const f of [`club_bar_lines_json('${ids.alice}', 10)`, 'club_bar_offer_state(null::club_bar_offers)', 'club_bar_offer_json(null::club_bar_offers)']) {
        await expect(as(who, `select ${f}`)).rejects.toThrow(/permission denied/);
      }
    }
  });
  it('réservé aux adhérents connectés', async () => {
    const fns = ['club_bar_offers()', `club_bar_offer_ask('${ids.alice}', '${ids.bob}')`, `club_bar_offer_cancel('${ids.alice}')`, `club_bar_offer_answer('${ids.alice}', true)`, 'club_bar_offer_seen()'];
    for (const f of fns) {
      await expect(as('anon', `select ${f}`)).rejects.toThrow(/permission denied/);
      for (const who of ['stranger', 'left'] as const) await expect(as(who, `select ${f}`)).rejects.toThrow(/connectés/);
    }
  });
  it('à qui demander : les adhérents actifs qui ont l\'application, sauf soi', async () => {
    expect((await offers('alice')).people.map(p => p.name)).toEqual(['Admin', 'Bob', 'Carole', 'Dir']);
  });
});

describe('demander, accepter', () => {
  it('la conso passe sur l\'ardoise de celui qui offre, et chacun la voit', async () => {
    const line = await take('alice', ids.alice, ids.beer);
    const id = await ask('alice', line, ids.bob);
    expect((await offers('alice')).asked).toMatchObject([{ id, line_id: line, label: 'Bière', emoji: '🍺', price: 200, to: 'Bob', from: 'Alice', status: 'pending' }]);
    const r = (await offers('bob')).received;
    expect(r).toMatchObject([{ id, from: 'Alice', from_id: ids.alice, to_id: ids.bob, label: 'Bière', price: 200, status: 'pending', seen: false }]);
    expect(Date.parse(r[0].expires_at) - Date.parse(r[0].created_at)).toBe(48 * 3_600_000);
    // Tant que Bob n'a pas accepté, c'est l'ardoise d'Alice.
    expect([await taken(ids.alice), await taken(ids.bob)]).toEqual([200, 0]);

    await answer('bob', id, true);
    expect([await taken(ids.alice), await taken(ids.bob)]).toEqual([0, 200]);
    expect((await offers('bob')).received).toEqual([]);
    expect((await offers('alice')).asked).toMatchObject([{ id, status: 'accepted' }]);
    // Alice la voit encore, offerte par Bob ; chez Bob, offerte à Alice (pas « notée par Alice »).
    expect(await lines('alice')).toMatchObject([{ id: line, offered_by: 'Bob', for: null, by: null, paid: false }]);
    expect(await lines('bob')).toMatchObject([{ id: line, for: 'Alice', offered_by: null, by: null }]);
    expect((await call<{ lines: BarLine[] }>('director', 'club_bar_detail', { p_member: ids.bob })).lines).toMatchObject([{ id: line, for: 'Alice' }]);
  });
  it('le prix reste celui de celui qui a bu : le supplément d\'un non-premium reste dû', async () => {
    await db.exec('update club_bar_settings set dual_price = true');
    await root('update club_members set premium_until = null where id = $1', [ids.alice]);
    const line = await take('alice', ids.alice, ids.beer);
    await answer('bob', await ask('alice', line, ids.bob), true);
    expect(await taken(ids.bob)).toBe(300);
  });
  it('payée tout de suite par celui qui offre', async () => {
    const line = await take('alice', ids.alice, ids.beer);
    await answer('bob', await ask('alice', line, ids.bob), true, 'cash');
    expect(await root('select taken, pending from club_bar_slates($1)', [ids.bob])).toEqual([{ taken: 200, pending: 200 }]);
    expect(await one('select line_id as v from club_bar_payments where member_id = $1', [ids.bob])).toBe(line);
    expect(await said(answer('carol', await ask('alice', await take('alice', ids.alice, ids.beer), ids.carol), true, 'card'))).toBe('Paiement tout de suite : en espèces.');
  });
  it('un signal pour le temps réel', async () => {
    const rev = () => one<number>('select rev as v from club_bar_settings');
    const line = await take('alice', ids.alice, ids.beer);
    const before = await rev();
    await ask('alice', line, ids.bob);
    expect(await rev()).toBeGreaterThan(before);
  });
});

describe('refuser, laisser expirer, annuler', () => {
  it('refusée : la conso reste à celui qui a bu, qui peut demander à quelqu\'un d\'autre', async () => {
    const line = await take('alice', ids.alice, ids.beer);
    const id = await ask('alice', line, ids.bob);
    await answer('bob', id, false);
    expect([await taken(ids.alice), await taken(ids.bob)]).toEqual([200, 0]);
    expect((await offers('alice')).asked).toMatchObject([{ id, status: 'refused' }]);
    expect(await said(answer('bob', id, true))).toBe('Tu as déjà répondu à cette demande.');
    await answer('carol', await ask('alice', line, ids.carol), true);
    expect(await taken(ids.carol)).toBe(200);
  });
  it('sans réponse sous 48 heures : expirée, et une nouvelle demande est possible', async () => {
    const line = await take('alice', ids.alice, ids.beer);
    const id = await ask('alice', line, ids.bob);
    await ageOffer(id, 47);
    expect(await said(ask('alice', line, ids.carol))).toBe('Déjà demandé à Bob : annule d\'abord cette demande.');
    await ageOffer(id, 49);
    expect((await offers('bob')).received).toEqual([]);
    expect((await offers('alice')).asked).toMatchObject([{ id, status: 'expired' }]);
    expect(await said(answer('bob', id, true))).toBe('Demande expirée (plus de 48 heures) : la conso reste à Alice.');
    expect(await taken(ids.bob)).toBe(0);
    const again = await ask('alice', line, ids.bob);
    expect((await offers('alice')).asked.map(o => [o.id === again, o.status])).toEqual([[true, 'pending'], [false, 'expired']]);
  });
  it('annulée par celui qui a bu, ou conso annulée : plus rien à accepter', async () => {
    const line = await take('alice', ids.alice, ids.beer);
    const id = await ask('alice', line, ids.bob);
    await expect(call('bob', 'club_bar_offer_cancel', { p_offer: id })).rejects.toThrow(/déjà reçu une réponse/);
    await call('alice', 'club_bar_offer_cancel', { p_offer: id });
    expect(await said(answer('bob', id, true))).toBe('Alice a annulé sa demande.');
    expect(await said(call('alice', 'club_bar_offer_cancel', { p_offer: id }))).toMatch(/déjà reçu une réponse/);

    const other = await take('alice', ids.alice, ids.beer);
    const id2 = await ask('alice', other, ids.bob);
    await call('alice', 'club_bar_undo', { p_line: other });
    expect((await offers('bob')).received).toEqual([]);
    expect((await offers('alice')).asked[0]).toMatchObject({ id: id2, status: 'cancelled' });
    expect(await said(answer('bob', id2, true))).toBe('Alice a annulé sa demande.');
    expect(await taken(ids.bob)).toBe(0);
  });
  it('« plus tard » : la fenêtre est vue, la demande attend toujours', async () => {
    const id = await ask('alice', await take('alice', ids.alice, ids.beer), ids.bob);
    await call('bob', 'club_bar_offer_seen');
    expect((await offers('bob')).received).toMatchObject([{ id, seen: true, status: 'pending' }]);
  });
});

describe('garde-fous', () => {
  it('ce qui peut être demandé', async () => {
    const line = await take('alice', ids.alice, ids.beer);
    expect(await said(ask('bob', line, ids.carol))).toBe('Introuvable : recharge la page.');
    expect(await said(ask('alice', line, ids.alice))).toBe('Choisis quelqu\'un d\'autre que toi.');
    expect(await said(ask('alice', line, ids.paper))).toBe('Papier n\'a pas l\'application : il ne pourrait pas répondre.');
    expect(await said(ask('alice', line, ids.left))).toBe('Cet adhérent n\'existe plus.');
    expect(await said(ask('alice', await take('alice', ids.alice, ids.water), ids.bob))).toBe('Seule une conso payante peut être offerte.');
    expect(await said(ask('alice', await take('alice', ids.alice, ids.beer, { p_paid: 'cash' }), ids.bob))).toBe('Payée tout de suite : elle ne peut plus être offerte.');
    await ageLine(line, 73);
    expect(await said(ask('alice', line, ids.bob))).toBe('Passé 3 jours, une conso ne peut plus être offerte.');
    await call('admin', 'club_bar_adjust', { p_member: ids.alice, p_amount: 500, p_label: 'Reprise' });
    const fix = await one<string>(`select id as v from club_bar_lines where item_id is null`);
    expect(await said(ask('alice', fix, ids.bob))).toBe('Seule une conso payante peut être offerte.');
  });
  it('une conso offerte ne repart pas ; une demande ne se répond que par son destinataire', async () => {
    const line = await take('alice', ids.alice, ids.beer);
    const id = await ask('alice', line, ids.bob);
    expect(await said(answer('carol', id, true))).toBe('Introuvable : recharge la page.');
    expect(await said(answer('alice', id, true))).toBe('Introuvable : recharge la page.');
    await answer('bob', id, true);
    expect(await said(ask('bob', line, ids.carol))).toBe('Cette conso a déjà été offerte.');
    expect(await said(ask('alice', line, ids.carol))).toBe('Introuvable : recharge la page.');
  });
  it('celui qui offre suit les règles de son ardoise', async () => {
    await root(`insert into club_bar_credit (member_id, allowed) values ($1, false)`, [ids.bob]);
    const line = await take('alice', ids.alice, ids.beer);
    const id = await ask('alice', line, ids.bob);
    expect(await said(answer('bob', id, true))).toBe('Ardoise fermée : paie tout de suite, ou recharge le compte.');
    await db.exec('delete from club_bar_credit; update club_bar_settings set alcohol_cash = true');
    expect(await said(answer('bob', id, true))).toBe('Pas d\'alcool sur l\'ardoise : paie tout de suite, ou recharge le compte.');
    // Une avance qui couvre la conso suffit.
    await root(`insert into club_bar_payments (member_id, amount, method, status) values ($1, 500, 'cash', 'validated')`, [ids.bob]);
    await answer('bob', id, true);
    expect(await root('select taken, paid from club_bar_slates($1)', [ids.bob])).toEqual([{ taken: 200, paid: 500 }]);
  });
});

describe('fusion des fiches', () => {
  it('les demandes suivent la fiche qui reste', async () => {
    expect(await one<boolean>(`select pg_get_functiondef('public.club_merge_members(uuid, uuid, text, boolean)'::regprocedure) like '%club_bar_offers%' as v`)).toBe(true);
    const carol2 = (await root<{ id: string }>(`insert into club_members (user_id, name) values ($1, 'Carole bis') returning id`, [uid('carol2')]))[0].id;
    const id = await ask('alice', await take('alice', ids.alice, ids.beer), carol2);
    await call('admin', 'club_merge_members', { p_keep: ids.carol, p_drop: carol2 });
    expect((await offers('carol')).received).toMatchObject([{ id, from: 'Alice', to: 'Carole' }]);
    await answer('carol', id, true);
    expect(await taken(ids.carol)).toBe(200);
  });
});

// ════════════════════════════════════════════════════════════════════════════
//  Régler l'ardoise de quelqu'un d'autre
// ════════════════════════════════════════════════════════════════════════════

const gift = (who: Who, to: string, extra: Record<string, unknown> = {}) => call<string>(who, 'club_bar_gift_ask', { p_to: to, ...extra });
const reply = (who: Who, id: string, ok: boolean) => call<number>(who, 'club_bar_gift_answer', { p_gift: id, p_ok: ok });
const gifts = (who: Who) => call<Gifts>(who, 'club_bar_gifts');
const open = (id: string) => one<number>('select taken - paid - pending as v from club_bar_slates($1)', [id]);
const ageGift = (id: string, hours: number) => root(`update club_bar_gifts set created_at = now() - $2 * interval '1 hour' where id = $1`, [id, hours]);
/** Alice doit 300 : deux bières et une déclaration de 100 en attente. */
async function aliceOwes() {
  await take('alice', ids.alice, ids.beer); await take('alice', ids.alice, ids.beer);
  await call('alice', 'club_bar_declare', { p_amount: 100, p_method: 'cash' });
}

describe('régler l\'ardoise de quelqu\'un : accès', () => {
  it('la table et les fonctions internes sont fermées', async () => {
    for (const who of ['anon', 'alice', 'admin'] as const) {
      for (const q of ['select * from club_bar_gifts', 'delete from club_bar_gifts']) await expect(as(who, q)).rejects.toThrow(/permission denied/);
      for (const f of ['club_bar_gift_state(null::club_bar_gifts)', 'club_bar_gift_amount(null::club_bar_gifts)']) await expect(as(who, `select ${f}`)).rejects.toThrow(/permission denied/);
    }
    const fns = ['club_bar_gifts()', `club_bar_gift_ask('${ids.alice}')`, `club_bar_gift_cancel('${ids.alice}')`, `club_bar_gift_answer('${ids.alice}', true)`, 'club_bar_gift_seen()'];
    for (const f of fns) {
      await expect(as('anon', `select ${f}`)).rejects.toThrow(/permission denied/);
      for (const who of ['stranger', 'left'] as const) await expect(as(who, `select ${f}`)).rejects.toThrow(/connectés/);
    }
  });
});

describe('régler l\'ardoise de quelqu\'un', () => {
  it('celui qui paie ne voit le montant qu\'après l\'accord ; il passe sur son compte', async () => {
    await aliceOwes();
    const id = await gift('bob', ids.alice, { p_note: '  Pour   ta victoire ! ' });
    expect((await gifts('bob')).asked).toMatchObject([{ id, to: 'Alice', status: 'pending', amount: null, cap: null, anonymous: false, note: 'Pour ta victoire !' }]);
    const r = (await gifts('alice')).received;
    expect(r).toMatchObject([{ id, from: 'Bob', amount: 300, due: 300, seen: false, note: 'Pour ta victoire !' }]);
    expect(r[0]).not.toHaveProperty('from_id');
    await call('alice', 'club_bar_gift_seen');
    expect((await gifts('alice')).received[0].seen).toBe(true);

    expect(await reply('alice', id, true)).toBe(300);
    expect([await open(ids.alice), await open(ids.bob)]).toEqual([0, 300]);
    expect((await gifts('bob')).asked).toMatchObject([{ id, status: 'accepted', amount: 300 }]);
    expect((await gifts('alice')).received).toEqual([]);
    expect((await lines('alice'))[0]).toMatchObject({ label: 'Ardoise réglée par Bob', price: -300, by: null, item_id: null });
    expect((await lines('bob'))[0]).toMatchObject({ label: 'Ardoise d\'Alice réglée', price: 300, by: null });
  });
  it('discrètement : « quelqu\'un du club » pour celui qui reçoit, le nom pour la trésorerie', async () => {
    await aliceOwes();
    const id = await gift('carol', ids.alice, { p_anonymous: true });
    expect((await gifts('alice')).received).toMatchObject([{ id, from: null, anonymous: true }]);
    await reply('alice', id, true);
    expect((await lines('alice'))[0]).toMatchObject({ label: 'Ardoise réglée par quelqu\'un du club', by: null });
    const ledger = await call<{ entries: { label: string; by: string | null }[] }>('admin', 'club_bar_ledger', { p_from: '2000-01-01', p_to: '2100-01-01' });
    expect(ledger.entries.find(e => e.label === 'Ardoise réglée par quelqu\'un du club')?.by).toBe('Carole');
  });
  it('un plafond : au plus ce montant, le reste reste dû', async () => {
    await aliceOwes();
    const id = await gift('bob', ids.alice, { p_cap: 200 });
    expect((await gifts('alice')).received).toMatchObject([{ amount: 200, due: 300, cap: 200 }]);
    expect(await reply('alice', id, true)).toBe(200);
    expect([await open(ids.alice), await open(ids.bob)]).toEqual([100, 200]);
    expect(await said(gift('bob', ids.alice, { p_cap: 50 }))).toBe('Plafond : de 1 € à 1 000 €.');
  });
  it('non merci, sans réponse, ou retirée', async () => {
    await aliceOwes();
    const id = await gift('bob', ids.alice);
    expect(await reply('alice', id, false)).toBe(0);
    expect([await open(ids.alice), await open(ids.bob)]).toEqual([300, 0]);
    expect((await gifts('bob')).asked[0]).toMatchObject({ status: 'refused', amount: null });
    expect(await said(reply('alice', id, true))).toBe('Tu as déjà répondu à cette proposition.');

    const late = await gift('bob', ids.alice);
    expect(await said(gift('bob', ids.alice))).toBe('Tu as déjà fait une proposition à Alice : attends sa réponse, ou retire-la.');
    await ageGift(late, 49);
    expect((await gifts('alice')).received).toEqual([]);
    expect(await said(reply('alice', late, true))).toBe('Proposition expirée (plus de 48 heures).');

    const again = await gift('bob', ids.alice);
    await expect(call('alice', 'club_bar_gift_cancel', { p_gift: again })).rejects.toThrow(/déjà reçu une réponse/);
    await call('bob', 'club_bar_gift_cancel', { p_gift: again });
    expect(await said(reply('alice', again, true))).toBe('Bob a retiré sa proposition.');
    const secret = await gift('carol', ids.alice, { p_anonymous: true });
    await call('carol', 'club_bar_gift_cancel', { p_gift: secret });
    expect(await said(reply('alice', secret, true))).toBe('Quelqu\'un du club a retiré sa proposition.');
    expect([await open(ids.alice), await open(ids.bob), await open(ids.carol)]).toEqual([300, 0, 0]);
  });
  it('à qui, et quand', async () => {
    expect(await said(gift('bob', ids.alice))).toBe('Alice n\'a rien à régler en ce moment.');
    await aliceOwes();
    expect(await said(gift('alice', ids.alice))).toMatch(/^Choisis quelqu'un d'autre que toi/);
    expect(await said(gift('alice', ids.paper))).toBe('Papier n\'a pas l\'application : il ne pourrait pas accepter.');
    expect(await said(gift('alice', ids.left))).toBe('Cet adhérent n\'existe plus.');
    const id = await gift('bob', ids.alice);
    expect(await said(reply('carol', id, true))).toBe('Introuvable : recharge la page.');
    expect(await said(reply('bob', id, true))).toBe('Introuvable : recharge la page.');
  });
  it('deux propositions : la seconde n\'a plus rien à régler', async () => {
    await aliceOwes();
    const a = await gift('bob', ids.alice), b = await gift('carol', ids.alice);
    expect((await gifts('alice')).received.map(g => g.from)).toEqual(['Bob', 'Carole']);
    await reply('alice', a, true);
    expect((await gifts('alice')).received).toEqual([]);
    expect(await said(reply('alice', b, true))).toBe('Ton ardoise est déjà réglée : rien à accepter.');
    expect(await open(ids.carol)).toBe(0);
  });
  it('ardoise fermée de celui qui paie : au plus son avance', async () => {
    await aliceOwes();
    await root(`insert into club_bar_credit (member_id, allowed) values ($1, false)`, [ids.bob]);
    expect(await said(gift('bob', ids.alice))).toBe('Ton ardoise est fermée : recharge ton compte pour régler celle de quelqu\'un d\'autre.');
    await root(`insert into club_bar_payments (member_id, amount, method, status) values ($1, 150, 'cash', 'validated')`, [ids.bob]);
    const id = await gift('bob', ids.alice);
    expect(await reply('alice', id, true)).toBe(150);
    expect(await root('select taken, paid from club_bar_slates($1)', [ids.bob])).toEqual([{ taken: 150, paid: 150 }]);
  });
  it('un règlement fait ne s\'annule pas, même par la trésorerie', async () => {
    await aliceOwes();
    await reply('alice', await gift('bob', ids.alice), true);
    for (const id of await root<{ id: string }>('select id from club_bar_lines where item_id is null')) {
      expect(await said(call('admin', 'club_bar_undo', { p_line: id.id }))).toBe('Un règlement d\'ardoise ne s\'annule pas : ajoute une correction si besoin.');
    }
    expect([await open(ids.alice), await open(ids.bob)]).toEqual([0, 300]);
  });
  it('fusion des fiches : les propositions suivent, sans doublon', async () => {
    await aliceOwes();
    const carol2 = (await root<{ id: string }>(`insert into club_members (user_id, name) values ($1, 'Carole bis') returning id`, [uid('carol2')]))[0].id;
    await gift('carol', ids.alice);
    const twin = await gift('carol2', ids.alice);
    await call('admin', 'club_merge_members', { p_keep: ids.carol, p_drop: carol2 });
    expect((await gifts('alice')).received.map(g => g.from)).toEqual(['Carole']);
    expect(await said(reply('alice', twin, true))).toBe('Carole a retiré sa proposition.');
  });
});

/** Les types du client décrivent bien ce que rend la base. */
const _shape: (o: Offer) => string = o => o.status;
void _shape;
