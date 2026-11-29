/**
 * Compte buvette (010) : les règles de la démo, puis le même scénario joué sur la démo et sur
 * le vrai PostgreSQL : mêmes refus, mêmes soldes, même journal.
 */
import { readFileSync } from 'node:fs';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { BLOCKED, DEFAULT_BAR, blocked, ledgerCsv, todo, totals, type BarApi, type BarData, type BarItem, type Entry, type Ledger } from '../src/lib/bar';
import { createDemoBar, slateOf, type BarActor, type BarDb } from '../src/lib/demoBar';
import type { Member, Role } from '../src/lib/types';

const DAY = 86_400_000;
const T0 = Date.parse('2026-11-29T21:00:00');
const NAMES = ['Admin', 'Dir', 'Trés', 'Alice', 'Bob'] as const;
type Name = typeof NAMES[number];
const ROLE: Record<Name, [Role, boolean]> = { Admin: ['admin', false], Dir: ['director', false], Trés: ['member', true], Alice: ['member', false], Bob: ['member', false] };
const said = (x: Promise<unknown>) => x.then(r => typeof r === 'number' ? r : 'accepté', (e: Error) => e.message);

// ── La démo ─────────────────────────────────────────────────────────────────
let db: BarDb, people: Member[], actor: BarActor, now: number, n: number, bar: BarApi;
const as = (who: Name | 'kiosk') => { actor = who === 'kiosk' ? { me: null, kiosk: true } : { me: people.find(m => m.name === who)!, kiosk: false }; };
const id = (who: Name | 'Papier') => people.find(m => m.name === who)!.id;
const item = (x: string) => db.items.find(i => i.id === x)!;
const bal = (who: Name) => { const s = slateOf(db, people.find(m => m.name === who)!); return s.paid - s.taken; };
function demo() {
  people = NAMES.map((name, i) => ({ id: `m${i}`, user_id: `u${i}`, name, role: ROLE[name][0], treasurer: ROLE[name][1], active: true, created_at: '' }));
  // Une fiche sans compte : un non-premium (011).
  people.push({ id: 'm9', user_id: null, name: 'Papier', role: 'member', active: true, created_at: '' });
  db = {
    items: [{ id: 'cafe', name: 'Café', emoji: '', price: 50, active: true, sort: 1, alcohol: false }, { id: 'beer', name: 'Bière', emoji: '', price: 200, active: true, sort: 2, alcohol: true, price_std: 350 }],
    lines: [], payments: [], reminders: [], settings: { ...DEFAULT_BAR }, kiosks: [{ id: 'demo-kiosk', name: 'Bar', created_at: '', used_at: null }],
    account: { prepaid: false, alcoholCash: false, writeoffDays: 0, dualPrice: false, stdExtra: 100, creditStd: true },
  };
  // Une seconde par opération : l'ordre du journal ne dépend pas du hasard.
  now = T0; n = 0;
  bar = createDemoBar({ db: () => db, members: () => people, actor: () => actor, now: () => (now += 1000), uid: () => `x${String(++n).padStart(4, '0')}`, saved: () => {}, watch: () => () => {} });
}

describe('règles de la démo', () => {
  beforeEach(() => { demo(); as('Alice'); });

  it('la conso que l\'ardoise ne peut pas prendre : bloquée avant même d\'être envoyée', async () => {
    const d = await bar.load() as BarData;
    expect(blocked(d.slate, d.account, item('beer'))).toBeNull();
    db.account!.alcoholCash = true;
    const e = await bar.load() as BarData;
    expect([blocked(e.slate, e.account, item('beer')), blocked(e.slate, e.account, item('cafe')), blocked(e.slate, null, item('beer'))]).toEqual(['alcohol', null, null]);
    e.account!.credit = false;
    expect(blocked(e.slate, e.account, item('cafe'))).toBe('closed');
    // Couverte par l'avance : rien ne bloque.
    expect(blocked({ ...e.slate, paid: 500 }, e.account, item('beer'))).toBeNull();
  });
  it('payée tout de suite : la déclaration suit la conso, s\'annule avec elle, ne se retire pas seule', async () => {
    db.account!.alcoholCash = true;
    await expect(bar.take(id('Alice'), item('beer'))).rejects.toThrow(BLOCKED.alcohol);
    const { id: l } = await bar.take(id('Alice'), item('beer'), false, true);
    const p = db.payments.find(x => x.line_id === l)!;
    expect([p.amount, p.status, p.method]).toEqual([200, 'pending', 'cash']);
    await expect(bar.withdraw(p.id)).rejects.toThrow(/annule plutôt la conso/);
    await bar.undo(l);
    expect(db.payments).toEqual([]);
    // Au comptoir aussi.
    as('kiosk');
    await bar.take(id('Bob'), item('cafe'), false, true);
    expect(db.payments[0]).toMatchObject({ declared_by: null, by_kiosk: 'demo-kiosk', status: 'pending' });
  });
  it('ardoise fermée et rouverte par l\'équipe, jamais la sienne', async () => {
    await expect(bar.setCredit(id('Bob'), false)).rejects.toThrow(/réservée/);
    as('Trés');
    await expect(bar.setCredit(id('Trés'), false)).rejects.toThrow(/Quelqu'un d'autre/);
    await bar.setCredit(id('Alice'), false);
    as('Alice');
    await expect(bar.take(id('Alice'), item('cafe'))).rejects.toThrow(BLOCKED.closed);
    const d = await bar.load() as BarData;
    expect(d.account!.credit).toBe(false);
    as('Dir');
    expect((await bar.load() as BarData).account!.team!.closed).toEqual([{ member_id: id('Alice'), by: 'Trés', at: expect.any(String) }]);
  });
  it('recharger par carte : seulement si la recharge est ouverte, de 1 à 200 €', async () => {
    await expect(bar.payOnline(2000)).rejects.toThrow(/pas ouverte/);
    as('Trés'); await bar.setAccount({ prepaid: true }); as('Alice');
    await expect(bar.payOnline(25_000)).rejects.toThrow(/200 €/);
    expect(await bar.payOnline(2000)).toBeNull();
    expect(bal('Alice')).toBe(2000);
  });
  it('effacer une ardoise : proposé au-delà du délai, validé par l\'équipe', async () => {
    as('Dir');
    await bar.setWriteoff(30);
    db.lines.push({ id: 'old', member_id: id('Alice'), item_id: 'beer', label: 'Bière', price: 200, guest: false, by_member: id('Alice'), by_kiosk: null, created_at: new Date(T0 - 40 * DAY).toISOString(), cancelled_at: null });
    as('Alice'); await bar.take(id('Alice'), item('cafe')); as('Dir');
    const team = (await bar.load() as BarData).account!.team!;
    expect(team.writeoffs).toEqual([expect.objectContaining({ member_id: id('Alice'), amount: 200 })]);
    expect(todo(await bar.load())).toBe(1);
    expect(await bar.writeoff(id('Alice'), true)).toBe(0);
    expect((await bar.load() as BarData).account!.team!.writeoffs).toEqual([]);
    expect(await bar.writeoff(id('Alice'))).toBe(200);
    expect(bal('Alice')).toBe(-50);
  });
  it('le journal s\'exporte, avances et ardoises à part', async () => {
    await bar.take(id('Alice'), item('cafe'));
    as('Trés');
    const l = await bar.ledger(0, T0 + DAY);
    const rows = ledgerCsv(l).split('\r\n');
    expect(rows[0]).toBe('﻿"Date";"Adhérent";"Opération";"Détail";"Moyen";"Montant";"Statut";"Solde après";"Par";"Validé par"');
    expect(rows[1]).toMatch(/;"Alice";"Conso";"Café";"";-0,50;"";-0,50;"Alice";""$/);
  });
});

// ── Le même scénario, démo et PostgreSQL ────────────────────────────────────
type Step = [Name | 'kiosk', string, ...unknown[]];
const SCENARIO: Step[] = [
  ['Admin', 'setAccount', { alcoholCash: true }],
  ['Alice', 'take', 'Alice', 'beer'],
  ['Alice', 'take', 'Alice', 'beer', true],
  ['Alice', 'take', 'Alice', 'cafe'],
  ['Trés', 'setCredit', 'Alice', false],
  ['Alice', 'take', 'Alice', 'cafe'],
  ['Alice', 'declare', 1000, 'cash'],
  ['Alice', 'take', 'Alice', 'beer'],
  ['Trés', 'validateAll'],
  ['Alice', 'refundAsk'],
  ['Alice', 'take', 'Alice', 'cafe'],
  ['Bob', 'take', 'Bob', 'cafe'],
  ['Dir', 'setCredit', 'Bob', false],
  ['Dir', 'setCredit', 'Bob', true],
  ['Bob', 'refundAsk'],
  ['Trés', 'refund', 'Alice', 'transfer'],
  ['Trés', 'refund', 'Alice', 'cash'],
  ['Admin', 'receive', 'Bob', 300, 'cash'],
  ['Bob', 'take', 'Bob', 'beer'],
  ['Admin', 'setAccount', { prepaid: true }],
  ['Bob', 'payOnline', 50],
  ['Bob', 'payOnline', 2500],
  ['Bob', 'take', 'Bob', 'beer'],
  // 011 : deux tarifs et l'ardoise des non-premium.
  ['Dir', 'take', 'Papier', 'beer', true],
  ['Trés', 'setTarifs', { dual: true }],
  ['Dir', 'take', 'Papier', 'beer', true],
  ['Dir', 'take', 'Papier', 'cafe'],
  ['Alice', 'setTarifs', { creditStd: false }],
  ['Trés', 'setTarifs', { creditStd: false, extra: 70 }],
  ['Dir', 'take', 'Papier', 'cafe'],
  ['Dir', 'setCredit', 'Papier', true],
  ['Dir', 'take', 'Papier', 'cafe'],
  ['Dir', 'setCredit', 'Papier', null],
  ['Dir', 'take', 'Papier', 'cafe'],
  ['Dir', 'take', 'Papier', 'cafe', true],
  ['Alice', 'take', 'Alice', 'cafe', true],
  // 012 : le statut premium, pas le compte. Alice le perd : prix non premium, règle des non-premium.
  ['Admin', 'expire', 'Alice'],
  ['Alice', 'take', 'Alice', 'cafe'],
  ['Alice', 'take', 'Alice', 'cafe', true],
];

async function playDemo(): Promise<unknown[]> {
  const out: unknown[] = [];
  for (const [who, op, ...a] of SCENARIO) {
    as(who);
    const m = (x: unknown) => id(x as Name);
    const run: Record<string, () => Promise<unknown>> = {
      setAccount: () => bar.setAccount(a[0] as { prepaid?: boolean; alcoholCash?: boolean }),
      setTarifs: () => bar.setTarifs(a[0] as { dual?: boolean; extra?: number; creditStd?: boolean }),
      expire: async () => { people.find(p => p.name === a[0])!.premium_until = '2020-09-01'; },
      take: () => bar.take(m(a[0]), item(a[1] as string), false, !!a[2]),
      setCredit: () => bar.setCredit(m(a[0]), a[1] as boolean),
      declare: () => bar.declare(a[0] as number, a[1] as 'cash'),
      validateAll: async () => { for (const p of db.payments.filter(x => x.status === 'pending')) await bar.decide(p.id, true); },
      refundAsk: () => bar.refundAsk(),
      refund: () => bar.refund(m(a[0]), a[1] as 'cash'),
      receive: () => bar.receive(m(a[0]), a[1] as number, a[2] as 'cash'),
      payOnline: () => bar.payOnline(a[0] as number),
    };
    out.push(await said(run[op]()));
  }
  return out;
}

let pg: PGlite;
const ids: Record<string, string> = {};
const uid = (i: number) => `00000000-0000-0000-0000-0000000000e${i}`;
async function sql<T = unknown>(who: Name | 'kiosk', q: string, p: unknown[] = []): Promise<T> {
  return pg.transaction(async tx => {
    await tx.exec(`set local role ${who === 'kiosk' ? 'anon' : 'authenticated'}`);
    await tx.query(`select set_config('request.jwt.claim.sub', $1, true)`, [who === 'kiosk' ? '' : uid(NAMES.indexOf(who))]);
    return (await tx.query<{ r: T }>(q, p)).rows[0]?.r as T;
  });
}
const fn = <T = unknown>(who: Name, name: string, args: Record<string, unknown> = {}) => {
  const e = Object.entries(args);
  return sql<T>(who, `select public.${name}(${e.map(([k], i) => `${k} => $${i + 1}`).join(', ')}) as r`, e.map(([, v]) => v));
};
let lineN = 0;
async function playSql(): Promise<unknown[]> {
  const out: unknown[] = [];
  for (const [who, op, ...a] of SCENARIO) {
    const w = who as Name, m = (x: unknown) => ids[x as string];
    const run: Record<string, () => Promise<unknown>> = {
      setAccount: () => { const s = a[0] as { prepaid?: boolean; alcoholCash?: boolean }; return fn(w, 'club_bar_set_account', { p_prepaid: s.prepaid ?? null, p_alcohol: s.alcoholCash ?? null }); },
      setTarifs: () => { const s = a[0] as { dual?: boolean; extra?: number; creditStd?: boolean }; return fn(w, 'club_bar_set_tarifs', { p_dual: s.dual ?? null, p_extra: s.extra ?? null, p_credit_std: s.creditStd ?? null }); },
      expire: () => pg.query(`update club_members set premium_until = '2020-09-01' where id = $1`, [m(a[0])]).then(() => undefined),
      take: () => fn(w, 'club_bar_take', { p_id: `30000000-0000-0000-0000-${String(++lineN).padStart(12, '0')}`, p_member: m(a[0]), p_item: ids[a[1] as string], ...(a[2] ? { p_paid: 'cash' } : {}) }),
      setCredit: () => fn(w, 'club_bar_set_credit', { p_member: m(a[0]), p_allowed: a[1] }),
      declare: () => fn(w, 'club_bar_declare', { p_amount: a[0], p_method: a[1] }),
      validateAll: async () => {
        const list = (await pg.query<{ id: string }>(`select id from club_bar_payments where status = 'pending' order by created_at`)).rows;
        for (const p of list) await fn(w, 'club_bar_decide', { p_payment: p.id, p_ok: true });
      },
      refundAsk: () => fn(w, 'club_bar_refund_ask'),
      refund: () => fn(w, 'club_bar_refund', { p_member: m(a[0]), p_method: a[1] }),
      receive: () => fn(w, 'club_bar_receive', { p_member: m(a[0]), p_amount: a[1], p_method: a[2] }),
      // La démo crédite tout de suite ; la base ouvre le paiement chez HelloAsso.
      payOnline: () => fn<{ amount: number }>(w, 'club_bar_checkout_open', { p_amount: a[0] }).then(async c => {
        const [{ id: checkout }] = (await pg.query<{ id: string }>('select id from club_bar_checkouts order by created_at desc limit 1')).rows;
        await pg.query('update club_bar_checkouts set ha_id = 42 where id = $1', [checkout]);
        await pg.query('select public.club_bar_checkout_paid($1, 7)', [checkout]);
        return c;
      }).then(() => undefined),
    };
    out.push(await said(run[op]()));
  }
  return out;
}

describe('la démo et la base appliquent les mêmes règles', () => {
  beforeAll(async () => {
    pg = new PGlite();
    await pg.exec(`
      create role anon nologin; create role authenticated nologin; create role service_role nologin;
      create schema auth; grant usage on schema auth, public to anon, authenticated, service_role;
      create table auth.users (id uuid primary key, email text, email_confirmed_at timestamptz default now(), created_at timestamptz default now());
      create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
      grant execute on function auth.uid() to anon, authenticated, service_role;
      create publication supabase_realtime;
      alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
      alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
      create table public.profiles (id uuid primary key references auth.users (id) on delete cascade, username text);`);
    const file = (f: string) => readFileSync(new URL(`../supabase/${f}`, import.meta.url), 'utf8');
    for (const f of ['001_club.sql', '002_club_accounts.sql', '003_club_bar.sql']) await pg.exec(file(f));
    for (const [i, name] of NAMES.entries()) {
      await pg.query('insert into auth.users (id, email) values ($1, $2)', [uid(i), `${i}@exemple.test`]);
      ids[name] = (await pg.query<{ id: string }>('insert into club_members (user_id, name, role, treasurer) values ($1, $2, $3, $4) returning id', [uid(i), name, ...ROLE[name]])).rows[0].id;
    }
    ids.Papier = (await pg.query<{ id: string }>(`insert into club_members (name) values ('Papier') returning id`)).rows[0].id;
    for (const f of ['008_club_bar_online.sql', '010_club_bar_account.sql', '011_club_bar_tarifs.sql', '012_club_premium.sql']) await pg.exec(file(f));
    ids.cafe = (await pg.query<{ id: string }>(`insert into club_bar_items (name, price, sort) values ('Café', 50, 1) returning id`)).rows[0].id;
    ids.beer = (await pg.query<{ id: string }>(`insert into club_bar_items (name, price, sort, alcohol, price_std) values ('Bière', 200, 2, true, 350) returning id`)).rows[0].id;
    await pg.query('update club_bar_settings set online = true');
  });

  it('mêmes réponses, mêmes soldes, même journal', async () => {
    demo();
    const fromDemo = await playDemo();
    const fromSql = await playSql();
    expect(fromSql).toEqual(fromDemo);
    expect(fromDemo).toEqual([
      'accepté', BLOCKED.alcohol, 'accepté', 'accepté', 'accepté', BLOCKED.closed, 'accepté', 'accepté', 'accepté', 750, 'accepté',
      'accepté', 'accepté', 'accepté', 'Tu n\'as pas d\'avance à rembourser.', 700, 'Pas d\'avance à rembourser.', 'accepté', 'accepté', 'accepté', 'La recharge commence à 1 €.', 'accepté', 'accepté',
      'accepté', 'accepté', 'accepté', 'accepté', 'Action réservée aux gestionnaires et à la trésorerie.', 'accepté', BLOCKED.closed, 'accepté', 'accepté', 'accepté', BLOCKED.closed, 'accepté', 'accepté',
      'accepté', BLOCKED.closed, 'accepté',
    ]);
    expect(fromDemo).toContain(BLOCKED.alcohol);
    expect(fromDemo).toContain(BLOCKED.closed);

    // Les prix notés pour Papier : 200 (un seul tarif), 350 (prix à part), 150 puis 120 (supplément de 1 € puis de 0,70 €).
    expect(db.lines.filter(l => l.member_id === 'm9').map(l => l.price)).toEqual([200, 350, 150, 120, 120]);
    // Alice, premium expiré : son café au prix non premium (0,50 € + 0,70 €).
    expect(db.lines.filter(l => l.member_id === id('Alice')).at(-1)!.price).toBe(120);
    for (const who of ['Alice', 'Bob'] as const) {
      const [{ b }] = (await pg.query<{ b: number }>('select paid - taken as b from club_bar_slates($1)', [ids[who]])).rows;
      expect(b).toBe(bal(who));
    }
    as('Trés');
    const a = await bar.ledger(0, Date.parse('2100-01-01'));
    const b = await fn<Ledger>('Trés', 'club_bar_ledger', { p_from: '2000-01-01', p_to: '2100-01-01' });
    const shape = (e: Entry) => [e.name, e.kind, e.label, e.method, e.amount, e.status, e.balance, e.by, e.decided_by];
    expect(b.entries.map(shape)).toEqual(a.entries.map(shape));
    const { entries: _x, ...restA } = a, { entries: _y, ...restB } = b;
    expect(restB).toEqual(restA);
    expect(totals(slateOf(db, people.find(m => m.name === 'Alice')!)).due + bal('Alice')).toBe(0);
  });
});

// Pour l'œil : le type BarItem accepte la case, même absente (avant 010).
const _check: BarItem = { id: '', name: '', emoji: '', price: 0, active: true, sort: 0 };
void _check;
