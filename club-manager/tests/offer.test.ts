/** Se faire offrir une conso, dans la démo : les mêmes règles que 019_club_bar_offer.sql (comparées dans offersql.test.ts). */
import { beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_BAR, canOffer, canUndo, giftsToShow, lastOffers, offersToShow, todo, totals, type BarApi, type BarData } from '../src/lib/bar';
import { createDemoBar, slateOf, type BarActor, type BarDb } from '../src/lib/demoBar';
import type { Member } from '../src/lib/types';

const HOUR = 3_600_000;
const T0 = Date.parse('2026-12-10T21:00:00');
const person = (id: string, over: Partial<Member> = {}): Member => ({ id, user_id: `u-${id}`, name: id, role: 'member', active: true, created_at: '', premium_until: '2099-09-01', ...over });

let db: BarDb, people: Member[], actor: BarActor, now: number, n: number, bar: BarApi;
const as = (id: string) => { actor = { me: people.find(m => m.id === id) ?? null, kiosk: false }; };
const taken = (id: string) => totals(slateOf(db, people.find(m => m.id === id)!)).taken;
const item = (id: string) => db.items.find(i => i.id === id)!;
const said = (x: Promise<unknown>) => x.then(() => 'accepté', (e: Error) => e.message);
async function take(who: string, what = 'biere', paid = false) { as(who); return (await bar.take(who, item(what), false, paid)).id; }
async function ask(who: string, line: string, to: string) { as(who); return bar.offerAsk(line, to); }
async function answer(who: string, offer: string, ok: boolean, paid = false) { as(who); return bar.offerAnswer(offer, ok, paid); }
async function load(who: string): Promise<BarData> { as(who); return (await bar.load())!; }

beforeEach(() => {
  people = [person('Admin', { role: 'admin' }), person('Alice'), person('Bob'), person('Carole'), person('Papier', { user_id: null }), person('Parti', { active: false })];
  db = {
    items: [{ id: 'biere', name: 'Bière', emoji: '🍺', price: 200, active: true, sort: 1, alcohol: true }, { id: 'eau', name: 'Eau', emoji: '', price: 0, active: true, sort: 2 }],
    lines: [], payments: [], reminders: [], settings: { ...DEFAULT_BAR }, kiosks: [],
    account: { prepaid: false, alcoholCash: false, writeoffDays: 0, dualPrice: false, creditStd: true },
  };
  now = T0; n = 0;
  bar = createDemoBar({ db: () => db, members: () => people, actor: () => actor, now: () => now, uid: () => `x${++n}`, saved: () => {}, watch: () => () => {} });
});

describe('demander, accepter', () => {
  it('la conso passe sur l\'ardoise de celui qui offre, et chacun la voit', async () => {
    const line = await take('Alice');
    const id = await ask('Alice', line, 'Bob');
    expect((await load('Alice')).offers!.people.map(p => p.name)).toEqual(['Admin', 'Bob', 'Carole']);
    const bob = await load('Bob');
    expect(bob.offers!.received).toMatchObject([{ id, from: 'Alice', label: 'Bière', emoji: '🍺', price: 200, status: 'pending', seen: false }]);
    expect([offersToShow(bob).length, todo(bob)]).toEqual([1, 1]);
    expect([taken('Alice'), taken('Bob')]).toEqual([200, 0]);

    await answer('Bob', id, true);
    expect([taken('Alice'), taken('Bob')]).toEqual([0, 200]);
    const a = await load('Alice'), b = await load('Bob');
    expect(a.lines).toMatchObject([{ id: line, offered_by: 'Bob', for: null, by: null }]);
    expect(b.lines).toMatchObject([{ id: line, for: 'Alice', offered_by: null, by: null }]);
    expect(lastOffers(a.offers).get(line)).toMatchObject({ status: 'accepted', to: 'Bob' });
    expect([todo(b), b.offers!.received]).toEqual([0, []]);
    // Ni l'un ni l'autre ne l'annule, ni ne la refait offrir.
    expect([canUndo(a.lines[0], now), canUndo(b.lines[0], now), canOffer(a.lines[0], now), canOffer(b.lines[0], now)]).toEqual([false, false, false, false]);
    expect(await said(ask('Bob', line, 'Carole'))).toBe('Cette conso a déjà été offerte.');
  });
  it('le prix reste celui de celui qui a bu', async () => {
    db.account!.dualPrice = true;
    people[1].premium_until = null;
    const line = await take('Alice');
    await answer('Bob', await ask('Alice', line, 'Bob'), true);
    expect(taken('Bob')).toBe(300);
  });
  it('les règles de l\'ardoise de celui qui offre, et le paiement tout de suite', async () => {
    const id = await ask('Alice', await take('Alice'), 'Bob');
    db.account!.alcoholCash = true;
    expect(await said(answer('Bob', id, true))).toBe('Pas d\'alcool sur l\'ardoise : paie tout de suite, ou recharge le compte.');
    await answer('Bob', id, true, true);
    expect(totals(slateOf(db, people[2]))).toMatchObject({ taken: 200, pending: 200, open: 0 });
  });
});

describe('refuser, expirer, annuler', () => {
  it('refusée, puis redemandée à quelqu\'un d\'autre', async () => {
    const line = await take('Alice');
    const id = await ask('Alice', line, 'Bob');
    await answer('Bob', id, false);
    expect(taken('Alice')).toBe(200);
    expect(lastOffers((await load('Alice')).offers).get(line)?.status).toBe('refused');
    await answer('Carole', await ask('Alice', line, 'Carole'), true);
    expect(taken('Carole')).toBe(200);
  });
  it('sans réponse sous 48 heures', async () => {
    const line = await take('Alice');
    const id = await ask('Alice', line, 'Bob');
    now += 47 * HOUR;
    expect(await said(ask('Alice', line, 'Carole'))).toBe('Déjà demandé à Bob : annule d\'abord cette demande.');
    now += 2 * HOUR;
    expect((await load('Bob')).offers!.received).toEqual([]);
    expect(await said(answer('Bob', id, true))).toBe('Demande expirée (plus de 48 heures) : la conso reste à Alice.');
    await ask('Alice', line, 'Carole');
    expect((await load('Alice')).offers!.asked.map(o => [o.to, o.status])).toEqual([['Carole', 'pending'], ['Bob', 'expired']]);
  });
  it('annulée par celui qui a bu, ou conso annulée', async () => {
    const id = await ask('Alice', await take('Alice'), 'Bob');
    as('Bob');
    expect(await said(bar.offerCancel(id))).toMatch(/déjà reçu une réponse/);
    as('Alice');
    await bar.offerCancel(id);
    expect(await said(answer('Bob', id, true))).toBe('Alice a annulé sa demande.');
    const other = await take('Alice');
    const id2 = await ask('Alice', other, 'Bob');
    as('Alice');
    await bar.undo(other);
    expect(await said(answer('Bob', id2, true))).toBe('Alice a annulé sa demande.');
    expect(taken('Bob')).toBe(0);
  });
  it('« plus tard »', async () => {
    await ask('Alice', await take('Alice'), 'Bob');
    as('Bob');
    await bar.offerSeen();
    const b = await load('Bob');
    expect([offersToShow(b).length, b.offers!.received.length, todo(b)]).toEqual([0, 1, 1]);
  });
});

describe('garde-fous', () => {
  it('ce qui peut être demandé', async () => {
    const line = await take('Alice');
    expect(await said(ask('Bob', line, 'Carole'))).toBe('Introuvable : recharge la page.');
    expect(await said(ask('Alice', line, 'Alice'))).toBe('Choisis quelqu\'un d\'autre que toi.');
    expect(await said(ask('Alice', line, 'Papier'))).toBe('Papier n\'a pas l\'application : il ne pourrait pas répondre.');
    expect(await said(ask('Alice', line, 'Parti'))).toBe('Cet adhérent n\'existe plus.');
    expect(await said(ask('Alice', await take('Alice', 'eau'), 'Bob'))).toBe('Seule une conso payante peut être offerte.');
    const paid = await take('Alice', 'biere', true);
    expect(await said(ask('Alice', paid, 'Bob'))).toBe('Payée tout de suite : elle ne peut plus être offerte.');
    expect(canOffer((await load('Alice')).lines.find(l => l.id === paid)!, now)).toBe(false);
    now += 73 * HOUR;
    expect(await said(ask('Alice', line, 'Bob'))).toBe('Passé 3 jours, une conso ne peut plus être offerte.');
    expect(canOffer((await load('Alice')).lines.find(l => l.id === line)!, now)).toBe(false);
  });
  it('seul le destinataire répond', async () => {
    const id = await ask('Alice', await take('Alice'), 'Bob');
    expect(await said(answer('Carole', id, true))).toBe('Introuvable : recharge la page.');
    expect(await said(answer('Alice', id, true))).toBe('Introuvable : recharge la page.');
  });
});

// ════════════════════════════════════════════════════════════════════════════
//  Régler l'ardoise de quelqu'un, dans la démo (les mêmes règles qu'offersql.test.ts)
// ════════════════════════════════════════════════════════════════════════════

const owed = (id: string) => { const s = totals(slateOf(db, people.find(m => m.id === id)!)); return s.taken - s.paid - s.pending; };
async function gift(who: string, to: string, o: { cap?: number | null; anonymous?: boolean; note?: string } = {}) { as(who); return bar.giftAsk(to, o); }
// Une minute plus tard : les lignes du règlement passent après les consos.
async function reply(who: string, id: string, ok: boolean) { now += 60_000; as(who); return bar.giftAnswer(id, ok); }
/** Alice doit 300 : deux cafés à 200 et une déclaration de 100 en attente. */
async function aliceOwes() {
  db.items.push({ id: 'cafe', name: 'Café', emoji: '', price: 200, active: true, sort: 3 });
  await take('Alice', 'cafe'); await take('Alice', 'cafe');
  as('Alice'); await bar.declare(100, 'cash');
}

describe('régler l\'ardoise de quelqu\'un', () => {
  it('le montant n\'est connu qu\'à l\'accord ; il passe sur le compte de celui qui paie', async () => {
    await aliceOwes();
    const id = await gift('Bob', 'Alice', { note: '  Pour   ta victoire ! ' });
    expect((await load('Bob')).gifts!.asked).toMatchObject([{ id, to: 'Alice', status: 'pending', amount: null, note: 'Pour ta victoire !' }]);
    const a = await load('Alice');
    expect(a.gifts!.received).toMatchObject([{ id, from: 'Bob', amount: 300, due: 300, seen: false }]);
    expect([todo(a), giftsToShow(a).length]).toEqual([1, 1]);
    as('Alice'); await bar.giftSeen();
    expect([giftsToShow(await load('Alice')).length, todo(await load('Alice'))]).toEqual([0, 1]);

    expect(await reply('Alice', id, true)).toBe(300);
    expect([owed('Alice'), owed('Bob')]).toEqual([0, 300]);
    expect((await load('Bob')).gifts!.asked[0]).toMatchObject({ status: 'accepted', amount: 300 });
    expect((await load('Alice')).lines[0]).toMatchObject({ label: 'Ardoise réglée par Bob', price: -300, by: null });
    expect((await load('Bob')).lines[0]).toMatchObject({ label: 'Ardoise d\'Alice réglée', price: 300, by: null });
    // Un règlement fait ne s'annule pas, même par l'administrateur.
    as('Admin');
    for (const l of db.lines.filter(x => x.item_id === null)) expect(await said(bar.undo(l.id))).toBe('Un règlement d\'ardoise ne s\'annule pas : ajoute une correction si besoin.');
  });
  it('discret, plafonné', async () => {
    await aliceOwes();
    const id = await gift('Carole', 'Alice', { anonymous: true, cap: 200 });
    expect((await load('Alice')).gifts!.received).toMatchObject([{ from: null, anonymous: true, amount: 200, due: 300 }]);
    expect(await reply('Alice', id, true)).toBe(200);
    expect((await load('Alice')).lines[0].label).toBe('Ardoise réglée par quelqu\'un du club');
    expect([owed('Alice'), owed('Carole')]).toEqual([100, 200]);
  });
  it('non merci, sans réponse, retirée, déjà réglée', async () => {
    await aliceOwes();
    const id = await gift('Bob', 'Alice');
    expect(await reply('Alice', id, false)).toBe(0);
    expect(await said(reply('Alice', id, true))).toBe('Tu as déjà répondu à cette proposition.');
    const late = await gift('Bob', 'Alice');
    expect(await said(gift('Bob', 'Alice'))).toBe('Tu as déjà fait une proposition à Alice : attends sa réponse, ou retire-la.');
    now += 49 * HOUR;
    expect((await load('Alice')).gifts!.received).toEqual([]);
    expect(await said(reply('Alice', late, true))).toBe('Proposition expirée (plus de 48 heures).');
    const again = await gift('Bob', 'Alice'), other = await gift('Carole', 'Alice', { anonymous: true });
    as('Bob'); await bar.giftCancel(again);
    expect(await said(reply('Alice', again, true))).toBe('Bob a retiré sa proposition.');
    const third = await gift('Admin', 'Alice');
    await reply('Alice', other, true);
    expect(await said(reply('Alice', third, true))).toBe('Ton ardoise est déjà réglée : rien à accepter.');
    expect([owed('Alice'), owed('Bob'), owed('Carole'), owed('Admin')]).toEqual([0, 0, 300, 0]);
  });
  it('à qui, et l\'ardoise fermée de celui qui paie', async () => {
    expect(await said(gift('Bob', 'Alice'))).toBe('Alice n\'a rien à régler en ce moment.');
    await aliceOwes();
    expect(await said(gift('Alice', 'Alice'))).toMatch(/^Choisis quelqu'un d'autre que toi/);
    expect(await said(gift('Bob', 'Papier'))).toBe('Papier n\'a pas l\'application : il ne pourrait pas accepter.');
    expect(await said(gift('Bob', 'Parti'))).toBe('Cet adhérent n\'existe plus.');
    expect(await said(gift('Bob', 'Alice', { cap: 50 }))).toBe('Plafond : de 1 € à 1 000 €.');
    db.credit = [{ id: 1, member_id: 'Bob', allowed: false, by_member: 'Admin', created_at: new Date(now).toISOString() }];
    expect(await said(gift('Bob', 'Alice'))).toBe('Ton ardoise est fermée : recharge ton compte pour régler celle de quelqu\'un d\'autre.');
    db.payments.push({ id: 'avance', member_id: 'Bob', amount: 150, method: 'cash', status: 'validated', declared_by: 'Bob', decided_by: 'Admin', created_at: '', decided_at: '' });
    expect(await reply('Alice', await gift('Bob', 'Alice'), true)).toBe(150);
    expect(await said(reply('Carole', 'x', true))).toBe('Introuvable : recharge la page.');
  });
});
