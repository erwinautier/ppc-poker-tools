/** Buvette de la démo : les règles de 003, 008 et 010_club_bar_account.sql, dans le navigateur. */
import { BLOCKED, OFFER_DAYS, OFFER_HOURS, STD_EXTRA, balanceOf, canUndo, bySize, coverOf, priceFor, totals, ONLINE_MIN, TOPUP_MAX, UNDO_MINUTES, type Account, type BarApi, type BarItem, type BarLine, type BarPayment, type BarSettings, type Entry, type Kiosk, type Ledger, type GiftAsked, type GiftReceived, type Gifts, type Offer, type OfferStatus, type Offers, type PayMethod, type PayStatus, type RawSlate, type RefundMethod } from './bar';
import { isPremium, type Member } from './types';

export interface LineRow {
  id: string; member_id: string; item_id: string | null; label: string; price: number; guest: boolean;
  by_member: string | null; by_kiosk: string | null; created_at: string; cancelled_at: string | null;
}
export interface PaymentRow {
  id: string; member_id: string; amount: number; method: PayMethod; status: PayStatus;
  declared_by: string | null; decided_by: string | null; created_at: string; decided_at: string | null;
  /** Paiement en ligne : vu par la trésorerie. */
  seen_at?: string | null; seen_by?: string | null;
  /** Payée tout de suite avec cette conso (010). */
  line_id?: string | null; by_kiosk?: string | null;
}
/** allowed nul : retour à la règle générale (011). */
export interface CreditRow { id: number; member_id: string; allowed: boolean | null; by_member: string | null; created_at: string }
export interface PayLinkRow { id: string; member_id: string; key: string; created_by: string | null; created_at: string; used_at: string | null; revoked_at: string | null }
export interface RefundRow {
  id: string; member_id: string; amount: number; status: 'asked' | 'done' | 'cancelled'; method: RefundMethod | null;
  asked_at: string | null; done_at: string | null; done_by: string | null; line_id: string | null;
}
export interface WriteOffRow { id: string; member_id: string; amount: number; days: number; kept: boolean; line_id: string | null; by_member: string | null; created_at: string }
export type AccountSettings = Pick<Account, 'prepaid' | 'alcoholCash' | 'writeoffDays'> & { dualPrice?: boolean; stdExtra?: number; creditStd?: boolean };
/** Dans la démo, tout est ouvert pour qu'on le voie ; en vrai, tout part désactivé. */
export const DEMO_ACCOUNT: Required<AccountSettings> = { prepaid: true, alcoholCash: true, writeoffDays: 45, dualPrice: true, stdExtra: STD_EXTRA, creditStd: true };
export interface ReminderRow { id: string; member_id: string; amount: number; by_member: string | null; created_at: string; seen_at: string | null }
/** Une proposition de régler l'ardoise de quelqu'un (019) : « from » paie, « to » reçoit. */
export interface GiftRow {
  id: string; from_member: string; to_member: string; anonymous: boolean; cap: number | null; note: string; status: OfferStatus;
  amount: number | null; from_line: string | null; to_line: string | null; created_at: string; seen_at: string | null; decided_at: string | null;
}
/** Une demande d'offrir une conso (019) : « from » a bu, « to » offre. */
export interface OfferRow {
  id: string; line_id: string; from_member: string; to_member: string; status: OfferStatus;
  created_at: string; seen_at: string | null; decided_at: string | null;
}
export interface BarDb {
  items: BarItem[]; lines: LineRow[]; payments: PaymentRow[]; reminders: ReminderRow[]; settings: BarSettings; kiosks: Kiosk[];
  /** Paiement en ligne activé (008) ; ouvert par défaut dans la démo. */
  online?: boolean;
  /** Compte buvette (010) : absent d'une démo plus ancienne, d'où les valeurs par défaut. */
  account?: AccountSettings; credit?: CreditRow[]; refunds?: RefundRow[]; writeoffs?: WriteOffRow[]; paylinks?: PayLinkRow[];
  /** Consos offertes et ardoises réglées (019) : absents d'une démo plus ancienne. */
  offers?: OfferRow[];
  gifts?: GiftRow[];
}

const alive = (l: LineRow) => l.cancelled_at === null;

export function slateOf(d: BarDb, member: Member): RawSlate {
  const lines = d.lines.filter(l => l.member_id === member.id && alive(l)).sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id));
  const sum = (s: PayStatus) => d.payments.filter(p => p.member_id === member.id && p.status === s).reduce((n, p) => n + p.amount, 0);
  const taken = lines.reduce((n, l) => n + l.price, 0);
  const paid = sum('validated'), pending = sum('pending');
  // Les paiements éteignent les consos les plus anciennes d'abord.
  let rest = paid + pending + lines.filter(l => l.price < 0).reduce((n, l) => n - l.price, 0);
  let since: string | null = null;
  for (const l of lines.filter(x => x.price > 0)) {
    rest -= l.price;
    if (rest < 0) { since = l.created_at; break; }
  }
  const asked = d.reminders.filter(r => r.member_id === member.id).sort((a, b) => b.created_at.localeCompare(a.created_at))[0];
  return {
    member_id: member.id, name: member.name, active: member.active, account: !!member.user_id, taken, paid, pending,
    since: taken - paid - pending > 0 ? since : null,
    last: lines.filter(l => l.item_id).at(-1)?.created_at ?? null,
    reminder: taken > paid && asked ? { created_at: asked.created_at, seen_at: asked.seen_at } : null,
  };
}

/** Les ardoises qui ont vécu. */
export function slates(d: BarDb, members: Member[]): RawSlate[] {
  const seen = new Set([...d.lines.filter(alive).map(l => l.member_id), ...d.payments.map(p => p.member_id)]);
  return members.filter(m => seen.has(m.id)).map(m => slateOf(d, m));
}

/** La « soirée » en cours : le comptoir repart de zéro chaque jour à midi. */
export function eveningStart(now: number): number {
  const d = new Date(now);
  if (d.getHours() < 12) d.setDate(d.getDate() - 1);
  d.setHours(12, 0, 0, 0);
  return d.getTime();
}

export interface BarActor { me: Member | null; kiosk: boolean }
interface Deps { db(): BarDb; members(): Member[]; actor(): BarActor; now(): number; uid(): string; saved(): void; watch(cb: () => void): () => void }

export function createDemoBar({ db, members, actor, now, uid, saved, watch }: Deps): BarApi {
  const iso = () => new Date(now()).toISOString();
  const manager = (m: Member | null) => !!m && (m.role !== 'member' || !!m.treasurer);
  const validator = (m: Member | null) => !!m && (m.role === 'admin' || !!m.treasurer);
  const needMe = () => { const { me } = actor(); if (!me) throw new Error('Réservé aux adhérents connectés.'); return me; };
  const needManager = () => { const m = needMe(); if (!manager(m)) throw new Error('Action réservée aux gestionnaires et à la trésorerie.'); return m; };
  const needValidator = () => { const m = needMe(); if (!validator(m)) throw new Error('Seuls la trésorerie et les administrateurs valident les paiements.'); return m; };
  const needStaff = () => { const m = needMe(); if (m.role === 'member') throw new Error('Action réservée aux gestionnaires.'); return m; };
  const find = <T extends { id: string }>(list: T[], id: string): T => { const x = list.find(y => y.id === id); if (!x) throw new Error('Introuvable : recharge la page.'); return x; };
  const person = (id: string) => { const m = members().find(x => x.id === id); if (!m) throw new Error('Cet adhérent n\'existe plus.'); return m; };
  const name = (id: string | null) => members().find(m => m.id === id)?.name ?? null;
  const amountOk = (n: number) => { if (!Number.isInteger(n) || n <= 0 || n > 100_000) throw new Error('Montant invalide.'); };
  const notMine = (memberId: string, me: Member) => {
    if (memberId === me.id && members().some(m => m.active && m.id !== me.id && m.user_id && validator(m))) {
      throw new Error('Quelqu\'un d\'autre doit valider ton propre paiement.');
    }
  };
  const offers = () => db().offers ?? [];
  const giftRows = () => db().gifts ?? [];
  const giftLine = (lineId: string) => giftRows().some(g => g.from_line === lineId || g.to_line === lineId);
  const accepted = (lineId: string) => offers().find(o => o.line_id === lineId && o.status === 'accepted');
  // viewer : la fiche dont on montre la liste (une conso offerte apparaît chez les deux).
  const line = ({ member_id, by_member, by_kiosk, ...l }: LineRow, viewer?: string): BarLine => {
    const o = accepted(l.id);
    return {
      // Un règlement d'ardoise : son libellé dit qui (ou reste discret).
      ...l, by: giftLine(l.id) ? null : by_kiosk ? 'le comptoir' : by_member === member_id || (o && by_member === o.from_member) ? null : name(by_member) ?? 'le comptoir',
      paid: db().payments.some(p => p.line_id === l.id),
      for: viewer === member_id && o ? name(o.from_member) : null,
      offered_by: viewer !== undefined && viewer !== member_id ? name(member_id) : null,
    };
  };
  const payment = ({ declared_by: _, ...p }: PaymentRow): BarPayment => ({ ...p, name: name(p.member_id) ?? '', decided_by: name(p.decided_by) });
  const recent = <T extends { created_at: string }>(list: T[], n: number) => [...list].sort((a, b) => b.created_at.localeCompare(a.created_at)).slice(0, n);
  const linesOf = (id: string) => recent(db().lines.filter(l => l.member_id === id || accepted(l.id)?.from_member === id), 60).map(l => line(l, id));
  // L'état réel d'une demande : sans réponse sous 48 heures, expirée ; conso annulée, caduque.
  const stateOf = (o: OfferRow): OfferStatus => {
    if (o.status !== 'pending') return o.status;
    if (Date.parse(o.created_at) < now() - OFFER_HOURS * 3_600_000) return 'expired';
    const l = db().lines.find(x => x.id === o.line_id);
    return l && alive(l) && l.member_id === o.from_member ? 'pending' : 'cancelled';
  };
  const offerOf = (o: OfferRow): Offer => {
    const l = db().lines.find(x => x.id === o.line_id)!;
    return {
      id: o.id, line_id: o.line_id, label: l.label, emoji: db().items.find(i => i.id === l.item_id)?.emoji ?? '', price: l.price, guest: l.guest,
      taken_at: l.created_at, from_id: o.from_member, from: name(o.from_member) ?? '', to_id: o.to_member, to: name(o.to_member) ?? '',
      status: stateOf(o), created_at: o.created_at, decided_at: o.decided_at, seen: o.seen_at !== null,
      expires_at: expires(o.created_at),
    };
  };
  // ── Régler l'ardoise de quelqu'un ──
  const owed = (id: string) => { const s = slateFor(id); return s.taken - s.paid - s.pending; };
  const giftState = (g: GiftRow): OfferStatus => g.status === 'pending' && Date.parse(g.created_at) < now() - OFFER_HOURS * 3_600_000 ? 'expired' : g.status;
  const giftAmount = (g: GiftRow) => Math.max(0, Math.min(owed(g.to_member), g.cap ?? 100_000, creditOk(g.from_member) ? 100_000 : Math.max(0, coverOf(slateFor(g.from_member)))));
  const expires = (iso: string) => new Date(Date.parse(iso) + OFFER_HOURS * 3_600_000).toISOString();
  const giftsFor = (me: Member): Gifts => ({
    asked: recent(giftRows().filter(g => g.from_member === me.id && Date.parse(g.created_at) > now() - 30 * 86_400_000), 30).map((g): GiftAsked => ({
      id: g.id, to_id: g.to_member, to: name(g.to_member) ?? '', anonymous: g.anonymous, cap: g.cap, note: g.note, status: giftState(g), amount: g.amount,
      created_at: g.created_at, decided_at: g.decided_at, expires_at: expires(g.created_at),
    })),
    received: giftRows().filter(g => g.to_member === me.id && giftState(g) === 'pending' && giftAmount(g) > 0)
      .sort((a, b) => a.created_at.localeCompare(b.created_at))
      .map((g): GiftReceived => ({
        id: g.id, from: g.anonymous ? null : name(g.from_member), anonymous: g.anonymous, cap: g.cap, note: g.note, amount: giftAmount(g), due: owed(me.id),
        status: 'pending', created_at: g.created_at, seen: g.seen_at !== null, expires_at: expires(g.created_at),
      })),
  });
  const offersFor = (me: Member): Offers => ({
    asked: recent(offers().filter(o => o.from_member === me.id && Date.parse(o.created_at) > now() - 7 * 86_400_000), 50).map(offerOf),
    received: offers().filter(o => o.to_member === me.id && stateOf(o) === 'pending').sort((a, b) => a.created_at.localeCompare(b.created_at)).map(offerOf),
    people: members().filter(m => m.active && m.user_id && m.id !== me.id).map(m => ({ id: m.id, name: m.name })).sort((a, b) => a.name.localeCompare(b.name, 'fr')),
  });
  const paymentsOf = (id: string) => recent(db().payments.filter(p => p.member_id === id), 30).map(payment);
  const items = () => structuredClone(db().items).map(i => ({ ...i, alcohol: !!i.alcohol })).sort((a, b) => a.sort - b.sort);
  const onlineOn = () => db().online ?? true;
  // Une démo enregistrée avant 011 n'a pas les nouveaux réglages : ceux de la démo complètent.
  const acct = (): Required<AccountSettings> => ({ ...DEMO_ACCOUNT, ...db().account });
  const credits = () => db().credit ?? [];
  const links = () => db().paylinks ?? [];
  const premium = (m: Member) => isPremium(m, now());
  const priceOf = (i: BarItem, m: Member) => priceFor(i, premium(m), acct().dualPrice, acct().stdExtra);
  const refunds = () => db().refunds ?? [];
  const writeoffs = () => db().writeoffs ?? [];
  // Le choix fait pour la fiche, sinon la règle générale (toujours permise pour un premium).
  const creditOk = (id: string) => {
    const m = members().find(x => x.id === id);
    return credits().filter(c => c.member_id === id).at(-1)?.allowed ?? (m && !premium(m) ? acct().creditStd : true);
  };
  const slateFor = (id: string) => slateOf(db(), person(id));
  const kioskName = (id: string | null | undefined) => id ? db().kiosks.find(k => k.id === id)?.name ?? 'le comptoir' : null;
  // Impayé depuis plus de « days » jours : le reste dû, moins les consos récentes.
  const overdue = (id: string, days: number) => {
    if (days <= 0) return 0;
    const s = slateFor(id), from = now() - days * 86_400_000;
    const recent = db().lines.filter(l => l.member_id === id && alive(l) && l.price > 0 && Date.parse(l.created_at) >= from).reduce((n, l) => n + l.price, 0);
    return Math.max(0, s.taken - s.paid - s.pending - recent);
  };
  const notMineTeam = (memberId: string, me: Member) => {
    if (memberId === me.id && members().some(m => m.active && m.id !== me.id && m.user_id && manager(m))) throw new Error('Quelqu\'un d\'autre de l\'équipe doit s\'en occuper.');
  };
  const account = (me: Member, manage: boolean): Account => {
    const a = acct(), days = a.writeoffDays;
    const lastCredit = new Map(credits().map(c => [c.member_id, c]));
    const explicit = (id: string) => { const c = lastCredit.get(id); return c && c.allowed !== null ? c : null; };
    const asked = refunds().filter(r => r.status === 'asked');
    const refundOf = (r: RefundRow) => ({ id: r.id, member_id: r.member_id, name: name(r.member_id) ?? '', amount: r.amount, asked_at: r.asked_at });
    return {
      ...a, credit: creditOk(me.id), premium: premium(me), premiumUntil: me.premium_until ?? null,
      refund: asked.filter(r => r.member_id === me.id).map(refundOf)[0] ?? null,
      team: manage ? {
        nonPremium: members().filter(m => m.active && !premium(m)).map(m => m.id),
        closed: members().filter(m => m.active && !creditOk(m.id)).map(m => { const c = explicit(m.id); return { member_id: m.id, by: c ? name(c.by_member) : null, at: c?.created_at ?? null }; }),
        overrides: [...lastCredit.values()].filter(c => c.allowed !== null).map(c => ({ member_id: c.member_id, allowed: c.allowed!, by: name(c.by_member), at: c.created_at })),
        links: links().filter(l => !l.revoked_at).map(l => ({ member_id: l.member_id, name: name(l.member_id) ?? '', created_at: l.created_at, used_at: l.used_at }))
          .sort((x, y) => x.name.localeCompare(y.name, 'fr')),
        refunds: asked.map(r => ({ ...refundOf(r), current: balanceOf(slateFor(r.member_id)) })).sort((x, y) => (x.asked_at ?? '').localeCompare(y.asked_at ?? '')),
        writeoffs: days <= 0 ? [] : slates(db(), members())
          .filter(s => s.since && Date.parse(s.since) < now() - days * 86_400_000)
          .map(s => ({ member_id: s.member_id, name: s.name, since: s.since!, amount: overdue(s.member_id, days) }))
          .filter(x => {
            const k = writeoffs().filter(w => w.member_id === x.member_id).at(-1);
            return x.amount > 0 && !(k?.kept && k.amount >= x.amount);
          })
          .sort((x, y) => x.since.localeCompare(y.since)),
      } : null,
    };
  };
  // La page HelloAsso n'existe pas dans la démo : le paiement est fait tout de suite.
  const checkoutFor = (m: Member, topup?: number): null => {
    if (!onlineOn()) throw new Error('Le paiement en ligne n\'est pas activé.');
    let amount: number;
    if (topup === undefined) {
      const s = slateOf(db(), m);
      amount = s.taken - s.paid - s.pending;
      if (amount <= 0) throw new Error('Rien à payer : ton ardoise est à jour.');
      if (amount < ONLINE_MIN) throw new Error('Le paiement en ligne commence à 1 €.');
      if (amount > 100_000) throw new Error('Montant trop élevé pour un paiement en ligne : vois la trésorerie.');
    } else {
      if (!acct().prepaid) throw new Error('La recharge du compte n\'est pas ouverte.');
      if (!Number.isInteger(topup) || topup < ONLINE_MIN) throw new Error('La recharge commence à 1 €.');
      if (topup > TOPUP_MAX) throw new Error('Recharge limitée à 200 € : au-delà, vois la trésorerie.');
      amount = topup;
    }
    db().payments.push({ id: uid(), member_id: m.id, amount, method: 'online', status: 'validated', declared_by: m.id, decided_by: null, created_at: iso(), decided_at: iso(), seen_at: null, seen_by: null });
    saved();
    return null;
  };
  const linkMember = (key: string): Member => {
    const l = links().find(x => x.key === key && !x.revoked_at), m = l && members().find(x => x.id === l.member_id && x.active);
    if (!l || !m) throw new Error('Ce QR code n\'est plus valable : demande-en un nouveau à l\'équipe.');
    l.used_at = iso();
    return m;
  };
  const onlineRecent = () => recent(db().payments.filter(p => p.method === 'online' && Date.parse(p.created_at) > now() - 60 * 86_400_000), 100)
    .map(p => ({ ...payment(p), seen: !!p.seen_at, seen_by: name(p.seen_by ?? null) }));

  return {
    watch,
    async load() {
      const me = needMe(), manage = manager(me);
      return structuredClone({
        items: items(), settings: db().settings, manage, validate: validator(me), queued: 0,
        online: { on: onlineOn(), recent: manage ? onlineRecent() : null },
        account: account(me, manage),
        slate: totals(slateOf(db(), me)), lines: linesOf(me.id), payments: paymentsOf(me.id), offers: offersFor(me), gifts: giftsFor(me),
        team: manage ? { slates: slates(db(), members()).map(totals).sort(bySize), pending: recent(db().payments.filter(p => p.status === 'pending'), 200).map(payment) } : null,
      });
    },
    async detail(id) { needManager(); return structuredClone({ lines: linesOf(id), payments: paymentsOf(id) }); },
    async report(from) {
      needManager();
      return db().items.map(i => {
        const l = db().lines.filter(x => alive(x) && x.item_id === i.id && Date.parse(x.created_at) >= from);
        return { label: i.name, count: l.length, amount: l.reduce((n, x) => n + x.price, 0), guests: l.filter(x => x.guest).length };
      }).filter(s => s.count > 0).sort((a, b) => b.amount - a.amount || a.label.localeCompare(b.label, 'fr'));
    },
    async counter() {
      if (!actor().kiosk) needManager();
      const from = eveningStart(now()), t = new Map<string, number>();
      for (const l of db().lines) if (alive(l) && l.item_id && Date.parse(l.created_at) >= from) t.set(`${l.member_id}/${l.item_id}`, (t.get(`${l.member_id}/${l.item_id}`) ?? 0) + 1);
      return {
        items: items(), queued: 0, payNow: true, dual: acct().dualPrice, extra: acct().stdExtra,
        people: members().filter(m => m.active).map(m => ({ id: m.id, name: m.name, premium: premium(m) })).sort((a, b) => a.name.localeCompare(b.name, 'fr')),
        tally: [...t].map(([k, n]) => ({ member_id: k.split('/')[0], item_id: k.split('/')[1], n })),
      };
    },
    async take(memberId, item, guest = false, paid = false) {
      const { me, kiosk } = actor();
      if (!kiosk && needMe().id !== memberId && !manager(me)) throw new Error('Tu ne peux noter que tes propres consommations.');
      const m = person(memberId), i = find(db().items, item.id);
      if (!m.active) throw new Error('Cet adhérent n\'existe plus.');
      if (!i.active) throw new Error('Ce produit n\'est plus proposé.');
      // Au prix de l'adhérent ; ni payée tout de suite, ni couverte par le solde : sur l'ardoise, si c'est permis.
      const price = priceOf(i, m);
      if (!paid && price > 0 && coverOf(slateOf(db(), m)) < price) {
        if (!creditOk(m.id)) throw new Error(BLOCKED.closed);
        if (i.alcohol && acct().alcoholCash) throw new Error(BLOCKED.alcohol);
      }
      const id = uid(), at = iso(), by_kiosk = kiosk ? 'demo-kiosk' : null;
      db().lines.push({ id, member_id: m.id, item_id: i.id, label: i.name, price, guest, by_member: kiosk ? null : me!.id, by_kiosk, created_at: at, cancelled_at: null });
      if (paid && price > 0) db().payments.push({ id: uid(), member_id: m.id, amount: price, method: 'cash', status: 'pending', declared_by: kiosk ? null : me!.id, decided_by: null, created_at: at, decided_at: null, line_id: id, by_kiosk });
      saved();
      return { id, queued: false };
    },
    async undo(lineId) {
      const { me, kiosk } = actor();
      const l = db().lines.find(x => x.id === lineId), own = l?.member_id === me?.id;
      if (!kiosk) needMe();
      if (!l || (kiosk && !l.by_kiosk)) throw new Error('Introuvable : recharge la page.');
      if (!kiosk && !own && !manager(me)) throw new Error('Tu ne peux annuler que tes propres consommations.');
      if (refunds().some(r => r.line_id === l.id)) throw new Error('Un remboursement ne s\'annule pas : ajoute une correction si besoin.');
      if (giftLine(l.id)) throw new Error('Un règlement d\'ardoise ne s\'annule pas : ajoute une correction si besoin.');
      if (l.item_id === null) notMine(l.member_id, needValidator());
      // Sur sa propre ardoise et au comptoir, dix minutes, y compris pour l'équipe.
      else if ((kiosk || own) && !canUndo(line(l), now())) throw new Error(`Passé ${UNDO_MINUTES} minutes, demande à quelqu'un d'autre de l'équipe.`);
      l.cancelled_at ??= iso();
      // Payée tout de suite : sa déclaration part avec elle, tant qu'elle n'est pas validée.
      db().payments = db().payments.filter(p => !(p.line_id === l.id && p.status === 'pending'));
      saved();
    },
    async declare(amount, method) {
      const me = needMe();
      amountOk(amount);
      db().payments.push({ id: uid(), member_id: me.id, amount, method, status: 'pending', declared_by: me.id, decided_by: null, created_at: iso(), decided_at: null });
      saved();
    },
    async withdraw(paymentId) {
      const me = needMe(), p = db().payments.find(x => x.id === paymentId);
      if (!p || p.member_id !== me.id || p.status !== 'pending') throw new Error('Ce paiement ne peut plus être retiré.');
      if (p.line_id && db().lines.some(l => l.id === p.line_id && alive(l))) throw new Error('Payé avec une conso : annule plutôt la conso.');
      db().payments = db().payments.filter(x => x !== p);
      saved();
    },
    async decide(paymentId, ok) {
      const me = needValidator(), p = find(db().payments, paymentId);
      if (p.status !== 'pending') throw new Error('Ce paiement est déjà traité.');
      if (ok) notMine(p.member_id, me);
      Object.assign(p, { status: ok ? 'validated' : 'refused', decided_by: me.id, decided_at: iso() });
      saved();
    },
    async receive(memberId, amount, method) {
      const me = needValidator();
      amountOk(amount);
      notMine(memberId, me);
      db().payments.push({ id: uid(), member_id: person(memberId).id, amount, method, status: 'validated', declared_by: me.id, decided_by: me.id, created_at: iso(), decided_at: iso() });
      saved();
    },
    async adjust(memberId, amount, label) {
      const me = needValidator();
      if (!Number.isInteger(amount) || amount === 0 || Math.abs(amount) > 100_000) throw new Error('Montant invalide.');
      if (!label.trim()) throw new Error('Indique le motif.');
      if (amount < 0) notMine(memberId, me);
      db().lines.push({ id: uid(), member_id: person(memberId).id, item_id: null, label: label.trim().slice(0, 60), price: amount, guest: false, by_member: me.id, by_kiosk: null, created_at: iso(), cancelled_at: null });
      saved();
    },
    async remind(memberIds) {
      const me = needManager();
      let sent = 0;
      for (const id of new Set(memberIds)) {
        const m = members().find(x => x.id === id);
        const s = m && totals(slateOf(db(), m));
        if (!s || !s.active || !s.account || s.open <= 0 || s.reminder?.seen_at === null) continue;
        db().reminders.push({ id: uid(), member_id: id, amount: s.open, by_member: me.id, created_at: iso(), seen_at: null });
        sent++;
      }
      saved();
      return sent;
    },
    async seen() {
      const me = needMe();
      const mine = db().reminders.filter(r => r.member_id === me.id && r.seen_at === null);
      if (mine.length === 0) return;
      for (const r of mine) r.seen_at = iso();
      saved();
    },
    async saveItem({ id, name: n, emoji, price, active, alcohol, price_std }) {
      needManager();
      if (price_std !== undefined && price_std !== null && (!Number.isInteger(price_std) || price_std < 0 || price_std > 10_000)) throw new Error('Prix non premium invalide.');
      const clean = { name: n.trim().slice(0, 30), emoji: emoji.trim().slice(0, 8), price, active, ...(alcohol === undefined ? {} : { alcohol }), ...(price_std === undefined ? {} : { price_std }) };
      if (!clean.name) throw new Error('Indique le nom du produit.');
      if (!Number.isInteger(price) || price < 0 || price > 10_000) throw new Error('Prix invalide.');
      if (id) Object.assign(find(db().items, id), clean);
      else db().items.push({ alcohol: false, ...clean, id: uid(), sort: Math.max(0, ...db().items.map(i => i.sort)) + 1 });
      saved();
    },
    async moveItem(id, by) {
      needManager();
      const list = [...db().items].sort((a, b) => a.sort - b.sort);
      const i = list.findIndex(x => x.id === id), j = i + by;
      if (i < 0 || j < 0 || j >= list.length) return;
      [list[i], list[j]] = [list[j], list[i]];
      list.forEach((x, n) => { x.sort = n + 1; });
      saved();
    },
    async saveSettings(s) {
      needManager();
      if (!Number.isInteger(s.alert) || s.alert < 0 || !Number.isInteger(s.days) || s.days < 1) throw new Error('Réglage invalide.');
      db().settings = { ...s, payInfo: s.payInfo.trim().slice(0, 200) };
      saved();
    },
    // La page HelloAsso n'existe pas dans la démo : le paiement est fait tout de suite.
    async payOnline(topup) { return checkoutFor(needMe(), topup); },
    async payByLink(key, topup) { return checkoutFor(linkMember(key), topup); },
    async paylinkInfo(key) {
      const m = linkMember(key);
      return structuredClone({ name: m.name, slate: slateOf(db(), m), lines: linesOf(m.id).slice(0, 15), online: onlineOn(), prepaid: acct().prepaid, payInfo: db().settings.payInfo, credit: creditOk(m.id) });
    },
    async paylinkCreate(memberId) {
      const me = needManager(), m = person(memberId);
      if (!m.active) throw new Error('Cet adhérent n\'existe plus.');
      if (m.user_id) throw new Error(`${m.name} a l'application : il paie depuis son compte.`);
      for (const l of links()) if (l.member_id === memberId && !l.revoked_at) l.revoked_at = iso();
      const key = Array.from({ length: 64 }, () => '0123456789abcdef'[Math.floor(Math.random() * 16)]).join('');
      (db().paylinks ??= []).push({ id: uid(), member_id: memberId, key, created_by: me.id, created_at: iso(), used_at: null, revoked_at: null });
      saved();
      return key;
    },
    async paylinkRevoke(memberId) {
      needManager();
      for (const l of links()) if (l.member_id === memberId && !l.revoked_at) l.revoked_at = iso();
      saved();
    },
    async setTarifs({ dual, extra, creditStd }) {
      needManager();
      if (extra !== undefined && (!Number.isInteger(extra) || extra < 0 || extra > 10_000)) throw new Error('Supplément invalide.');
      db().account = { ...acct(), dualPrice: dual ?? acct().dualPrice, stdExtra: extra ?? acct().stdExtra, creditStd: creditStd ?? acct().creditStd };
      saved();
    },
    async confirmOnline() { throw new Error('Indisponible en mode démo.'); },
    async setOnline(on) { needValidator(); db().online = on; saved(); },
    async onlineSeen() {
      const me = needValidator();
      for (const p of db().payments) if (p.method === 'online' && !p.seen_at) Object.assign(p, { seen_at: iso(), seen_by: me.id });
      saved();
    },
    async setAccount({ prepaid, alcoholCash }) {
      needValidator();
      db().account = { ...acct(), prepaid: prepaid ?? acct().prepaid, alcoholCash: alcoholCash ?? acct().alcoholCash };
      saved();
    },
    async setWriteoff(days) {
      needManager();
      if (!Number.isInteger(days) || days < 0 || days > 3650) throw new Error('Durée invalide.');
      db().account = { ...acct(), writeoffDays: days };
      saved();
    },
    async setCredit(memberId, allowed) {
      const me = needManager();
      if (memberId === me.id) throw new Error('Quelqu\'un d\'autre de l\'équipe doit s\'en occuper.');
      person(memberId);
      // Rien ne change : pas de ligne de plus dans le journal.
      const last = credits().filter(c => c.member_id === memberId).at(-1);
      if (allowed === null) { if (!last || last.allowed === null) return; }
      else if (last && last.allowed !== null) { if (last.allowed === allowed) return; }
      else if (creditOk(memberId) === allowed) return;
      (db().credit ??= []).push({ id: Math.max(0, ...credits().map(c => c.id)) + 1, member_id: memberId, allowed, by_member: me.id, created_at: iso() });
      saved();
    },
    async refundAsk() {
      const me = needMe(), v = balanceOf(slateOf(db(), me));
      if (v <= 0) throw new Error('Tu n\'as pas d\'avance à rembourser.');
      if (refunds().some(r => r.member_id === me.id && r.status === 'asked')) throw new Error('Ta demande de remboursement est déjà en cours.');
      (db().refunds ??= []).push({ id: uid(), member_id: me.id, amount: v, status: 'asked', method: null, asked_at: iso(), done_at: null, done_by: null, line_id: null });
      saved();
      return v;
    },
    async refundCancel() {
      const me = needMe(), r = refunds().find(x => x.member_id === me.id && x.status === 'asked');
      if (!r) throw new Error('Aucune demande en cours.');
      r.status = 'cancelled';
      saved();
    },
    async refund(memberId, method) {
      const me = needValidator();
      notMine(memberId, me);
      if (method !== 'cash' && method !== 'transfer') throw new Error('Remboursement en espèces ou par virement.');
      const v = balanceOf(slateFor(memberId));
      if (v <= 0) throw new Error('Pas d\'avance à rembourser.');
      const line_id = uid(), at = iso();
      db().lines.push({ id: line_id, member_id: memberId, item_id: null, label: `Remboursement de l'avance (${method === 'cash' ? 'espèces' : 'virement'})`, price: v, guest: false, by_member: me.id, by_kiosk: null, created_at: at, cancelled_at: null });
      const done = { amount: v, status: 'done' as const, method, done_at: at, done_by: me.id, line_id };
      const asked = refunds().find(r => r.member_id === memberId && r.status === 'asked');
      if (asked) Object.assign(asked, done);
      else (db().refunds ??= []).push({ id: uid(), member_id: memberId, asked_at: null, ...done });
      saved();
      return v;
    },
    async writeoff(memberId, keep = false) {
      const me = needManager(), days = acct().writeoffDays;
      if (days <= 0) throw new Error('L\'effacement des ardoises n\'est pas activé.');
      notMineTeam(memberId, me);
      person(memberId);
      const v = overdue(memberId, days);
      if (v <= 0) throw new Error(`Rien d'impayé depuis plus de ${days} jours.`);
      const at = iso();
      if (keep) {
        (db().writeoffs ??= []).push({ id: uid(), member_id: memberId, amount: v, days, kept: true, line_id: null, by_member: me.id, created_at: at });
        saved();
        return 0;
      }
      const line_id = uid();
      db().lines.push({ id: line_id, member_id: memberId, item_id: null, label: `Ardoise effacée (impayé depuis plus de ${days} jours)`, price: -v, guest: false, by_member: me.id, by_kiosk: null, created_at: at, cancelled_at: null });
      (db().writeoffs ??= []).push({ id: uid(), member_id: memberId, amount: v, days, kept: false, line_id, by_member: me.id, created_at: at });
      saved();
      return v;
    },
    async ledger(from, to) {
      needManager();
      const inPeriod = (iso: string | null) => !!iso && Date.parse(iso) >= from && Date.parse(iso) < to;
      type Ev = Entry & { ord: number; id: string; counts: boolean };
      const ev: Ev[] = [
        ...db().lines.map((l): Ev => {
          const f = refunds().find(r => r.line_id === l.id), w = writeoffs().find(x => x.line_id === l.id);
          return { at: l.created_at, ord: 1, id: l.id, member_id: l.member_id, name: '', kind: f ? 'refund' : w ? 'writeoff' : l.item_id === null ? 'correction' : 'conso',
            label: l.label + (l.guest ? ' (invité)' : ''), method: f?.method ?? null, amount: -l.price, status: l.cancelled_at ? 'cancelled' : 'ok', counts: alive(l),
            balance: null, by: kioskName(l.by_kiosk) ?? name(l.by_member), decided_by: null };
        }),
        ...db().payments.map((p): Ev => ({ at: p.created_at, ord: 2, id: p.id, member_id: p.member_id, name: '', kind: 'payment',
          label: p.line_id ? 'Payé avec la conso' : p.method === 'online' ? 'Paiement HelloAsso' : 'Paiement', method: p.method, amount: p.amount, status: p.status,
          counts: p.status === 'validated', balance: null, by: kioskName(p.by_kiosk) ?? name(p.declared_by), decided_by: name(p.decided_by) })),
        ...credits().map((c): Ev => ({ at: c.created_at, ord: 3, id: '', member_id: c.member_id, name: '', kind: 'credit', label: c.allowed === null ? 'Ardoise : règle générale' : c.allowed ? 'Ardoise rouverte' : 'Ardoise fermée',
          method: null, amount: 0, status: 'ok', counts: false, balance: null, by: name(c.by_member), decided_by: null })),
      ].sort((a, b) => a.at.localeCompare(b.at) || a.ord - b.ord || a.id.localeCompare(b.id));
      const run = new Map<string, number>();
      for (const e of ev) {
        const b = (run.get(e.member_id!) ?? 0) + (e.counts ? e.amount : 0);
        run.set(e.member_id!, b);
        e.balance = b;
        e.name = name(e.member_id) ?? 'Fiche supprimée';
      }
      const shown = ev.filter(e => inPeriod(e.at)).reverse();
      const all = slates(db(), members());
      const group = <T, K extends string>(list: T[], k: (x: T) => K) => [...new Set(list.map(k))].sort().map(key => [key, list.filter(x => k(x) === key)] as const);
      const pays = db().payments.filter(p => inPeriod(p.created_at));
      const sum = <T>(list: T[], f: (x: T) => number) => list.reduce((n, x) => n + f(x), 0);
      const plain = (l: LineRow) => !refunds().some(r => r.line_id === l.id) && !writeoffs().some(w => w.line_id === l.id);
      const result: Ledger = {
        entries: shown.slice(0, 3000).map(({ ord: _o, id: _i, counts: _c, ...e }) => e),
        truncated: shown.length > 3000,
        balances: {
          advances: sum(all, s => Math.max(0, s.paid - s.taken)), advanceCount: all.filter(s => s.paid > s.taken).length,
          debts: sum(all, s => Math.max(0, s.taken - s.paid)), debtCount: all.filter(s => s.taken > s.paid).length,
          pending: sum(all, s => s.pending),
        },
        payments: group(pays, p => p.method).map(([method, list]) => ({ method, validated: sum(list.filter(p => p.status === 'validated'), p => p.amount), pending: sum(list.filter(p => p.status === 'pending'), p => p.amount), count: list.filter(p => p.status !== 'refused').length })),
        refunds: group(refunds().filter(r => r.status === 'done' && inPeriod(r.done_at)), r => r.method!).map(([method, list]) => ({ method, amount: sum(list, r => r.amount), count: list.length })),
        sales: sum(db().lines.filter(l => l.item_id && alive(l) && inPeriod(l.created_at)), l => l.price),
        writeoffs: sum(db().lines.filter(l => alive(l) && inPeriod(l.created_at) && writeoffs().some(w => w.line_id === l.id)), l => -l.price),
        corrections: sum(db().lines.filter(l => l.item_id === null && alive(l) && inPeriod(l.created_at) && plain(l)), l => l.price),
      };
      return structuredClone(result);
    },
    async offerAsk(lineId, to) {
      const me = needMe(), l = db().lines.find(x => x.id === lineId);
      if (!l || l.member_id !== me.id) throw new Error('Introuvable : recharge la page.');
      if (!alive(l)) throw new Error('Cette conso est annulée.');
      if (l.item_id === null || l.price <= 0) throw new Error('Seule une conso payante peut être offerte.');
      if (accepted(l.id)) throw new Error('Cette conso a déjà été offerte.');
      if (db().payments.some(p => p.line_id === l.id)) throw new Error('Payée tout de suite : elle ne peut plus être offerte.');
      if (Date.parse(l.created_at) < now() - OFFER_DAYS * 86_400_000) throw new Error(`Passé ${OFFER_DAYS} jours, une conso ne peut plus être offerte.`);
      // Une demande à la fois ; une demande restée sans réponse laisse la place.
      const open = offers().find(o => o.line_id === l.id && o.status === 'pending');
      if (open) {
        if (stateOf(open) === 'pending') throw new Error(`Déjà demandé à ${name(open.to_member)} : annule d'abord cette demande.`);
        open.status = 'expired';
      }
      if (to === me.id) throw new Error('Choisis quelqu\'un d\'autre que toi.');
      const t = members().find(m => m.id === to);
      if (!t || !t.active) throw new Error('Cet adhérent n\'existe plus.');
      if (!t.user_id) throw new Error(`${t.name} n'a pas l'application : il ne pourrait pas répondre.`);
      const id = uid();
      (db().offers ??= []).push({ id, line_id: l.id, from_member: me.id, to_member: t.id, status: 'pending', created_at: iso(), seen_at: null, decided_at: null });
      saved();
      return id;
    },
    async offerCancel(offerId) {
      const me = needMe(), o = offers().find(x => x.id === offerId && x.from_member === me.id && x.status === 'pending');
      if (!o) throw new Error('Cette demande a déjà reçu une réponse : recharge la page.');
      Object.assign(o, { status: 'cancelled', decided_at: iso() });
      saved();
    },
    async offerAnswer(offerId, ok, paid = false) {
      const me = needMe(), o = offers().find(x => x.id === offerId && x.to_member === me.id);
      if (!o) throw new Error('Introuvable : recharge la page.');
      const from = name(o.from_member) ?? '';
      const state = stateOf(o);
      if (state === 'expired') throw new Error(`Demande expirée (plus de ${OFFER_HOURS} heures) : la conso reste à ${from}.`);
      if (state === 'cancelled') throw new Error(`${from} a annulé sa demande.`);
      if (state !== 'pending') throw new Error('Tu as déjà répondu à cette demande.');
      if (!ok) {
        Object.assign(o, { status: 'refused', decided_at: iso(), seen_at: o.seen_at ?? iso() });
        saved();
        return;
      }
      const l = find(db().lines, o.line_id);
      if (db().payments.some(p => p.line_id === l.id)) throw new Error('Cette conso a déjà été payée.');
      // Les règles de l'ardoise de celui qui offre, comme s'il prenait la conso lui-même.
      if (!paid && coverOf(slateOf(db(), me)) < l.price) {
        if (!creditOk(me.id)) throw new Error(BLOCKED.closed);
        if (db().items.find(i => i.id === l.item_id)?.alcohol && acct().alcoholCash) throw new Error(BLOCKED.alcohol);
      }
      l.member_id = me.id;
      Object.assign(o, { status: 'accepted', decided_at: iso(), seen_at: o.seen_at ?? iso() });
      if (paid) db().payments.push({ id: uid(), member_id: me.id, amount: l.price, method: 'cash', status: 'pending', declared_by: me.id, decided_by: null, created_at: iso(), decided_at: null, line_id: l.id, by_kiosk: null });
      saved();
    },
    async offerSeen() {
      const me = needMe(), mine = offers().filter(o => o.to_member === me.id && o.status === 'pending' && o.seen_at === null);
      if (mine.length === 0) return;
      for (const o of mine) o.seen_at = iso();
      saved();
    },
    async giftAsk(to, { cap = null, anonymous = false, note = '' } = {}) {
      const me = needMe();
      if (to === me.id) throw new Error('Choisis quelqu\'un d\'autre que toi : ton ardoise, tu la règles depuis ton solde.');
      const t = members().find(m => m.id === to);
      if (!t || !t.active) throw new Error('Cet adhérent n\'existe plus.');
      if (!t.user_id) throw new Error(`${t.name} n'a pas l'application : il ne pourrait pas accepter.`);
      if (cap !== null && (!Number.isInteger(cap) || cap < 100 || cap > 100_000)) throw new Error('Plafond : de 1 € à 1 000 €.');
      if (!creditOk(me.id) && coverOf(slateFor(me.id)) <= 0) throw new Error('Ton ardoise est fermée : recharge ton compte pour régler celle de quelqu\'un d\'autre.');
      if (owed(t.id) <= 0) throw new Error(`${t.name} n'a rien à régler en ce moment.`);
      const open = giftRows().find(g => g.from_member === me.id && g.to_member === t.id && g.status === 'pending');
      if (open) {
        if (giftState(open) === 'pending') throw new Error(`Tu as déjà fait une proposition à ${t.name} : attends sa réponse, ou retire-la.`);
        open.status = 'expired';
      }
      const id = uid();
      (db().gifts ??= []).push({ id, from_member: me.id, to_member: t.id, anonymous, cap, note: note.trim().replace(/\s+/g, ' ').slice(0, 140), status: 'pending',
        amount: null, from_line: null, to_line: null, created_at: iso(), seen_at: null, decided_at: null });
      saved();
      return id;
    },
    async giftCancel(giftId) {
      const me = needMe(), g = giftRows().find(x => x.id === giftId && x.from_member === me.id && x.status === 'pending');
      if (!g) throw new Error('Cette proposition a déjà reçu une réponse : recharge la page.');
      Object.assign(g, { status: 'cancelled', decided_at: iso() });
      saved();
    },
    async giftAnswer(giftId, ok) {
      const me = needMe(), g = giftRows().find(x => x.id === giftId && x.to_member === me.id);
      if (!g) throw new Error('Introuvable : recharge la page.');
      const f = members().find(m => m.id === g.from_member);
      const from = g.anonymous ? 'Quelqu\'un du club' : f?.name ?? '';
      const state = giftState(g);
      if (state === 'expired') throw new Error(`Proposition expirée (plus de ${OFFER_HOURS} heures).`);
      if (state === 'cancelled') throw new Error(`${from} a retiré sa proposition.`);
      if (state !== 'pending') throw new Error('Tu as déjà répondu à cette proposition.');
      if (!ok) {
        Object.assign(g, { status: 'refused', decided_at: iso(), seen_at: g.seen_at ?? iso() });
        saved();
        return 0;
      }
      if (!f?.active) throw new Error('Cette proposition ne peut plus aboutir.');
      const v = giftAmount(g);
      if (v <= 0) throw new Error(owed(me.id) <= 0 ? 'Ton ardoise est déjà réglée : rien à accepter.' : 'Cette proposition ne peut plus aboutir.');
      const at = iso(), to_line = uid(), from_line = uid();
      const of = /^[aeiouyhàâäéèêëîïôöùûü]/i.test(me.name) ? 'd\'' : 'de ';
      db().lines.push(
        { id: to_line, member_id: me.id, item_id: null, label: `Ardoise réglée par ${g.anonymous ? 'quelqu\'un du club' : f.name}`, price: -v, guest: false, by_member: f.id, by_kiosk: null, created_at: at, cancelled_at: null },
        { id: from_line, member_id: f.id, item_id: null, label: `Ardoise ${of}${me.name} réglée`, price: v, guest: false, by_member: f.id, by_kiosk: null, created_at: at, cancelled_at: null },
      );
      Object.assign(g, { status: 'accepted', amount: v, to_line, from_line, decided_at: at, seen_at: g.seen_at ?? at });
      saved();
      return v;
    },
    async giftSeen() {
      const me = needMe(), mine = giftRows().filter(g => g.to_member === me.id && g.status === 'pending' && g.seen_at === null);
      if (mine.length === 0) return;
      for (const g of mine) g.seen_at = iso();
      saved();
    },
    async kiosks() { needStaff(); return structuredClone(db().kiosks); },
    async createKiosk(n) {
      needStaff();
      if (!n.trim()) throw new Error('Donne un nom à cette tablette.');
      db().kiosks.push({ id: uid(), name: n.trim().slice(0, 40), created_at: iso(), used_at: null });
      saved();
      return 'demo';
    },
    async revokeKiosk(id) { needStaff(); db().kiosks = db().kiosks.filter(k => k.id !== id); saved(); },
  };
}
