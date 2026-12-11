/**
 * Buvette : l'ardoise de chacun. Types, calculs et contrat commun à la vraie base
 * (cloudBar) et à la démo (demoBar). Montants en centimes : jamais d'arrondi sur de l'argent.
 */
export interface BarItem {
  id: string; name: string; emoji: string; price: number; active: boolean; sort: number;
  /** Boisson alcoolisée : jamais sur l'ardoise si la règle est activée (010). Absent avant le script 010. */
  alcohol?: boolean;
  /** Prix non premium (011) ; nul : le prix premium plus le supplément. */
  price_std?: number | null;
}

/** Une consommation, ou une correction (item_id nul). Le prix est celui du moment. */
export interface BarLine {
  id: string;
  item_id: string | null;
  label: string;
  price: number;
  /** Pour un invité, sur l'ardoise de l'adhérent. */
  guest: boolean;
  /** Qui l'a notée, si ce n'est pas la personne elle-même. */
  by: string | null;
  created_at: string;
  cancelled_at: string | null;
  /** Gardée sur l'appareil, pas encore envoyée. */
  queued?: boolean;
  /** Payée tout de suite, en espèces (019 ; absent avant). */
  paid?: boolean;
  /** Offerte à cet adhérent : elle est sur l'ardoise de celui qui l'a offerte (019). */
  for?: string | null;
  /** Offerte par cet adhérent : elle n'est plus sur l'ardoise de celui qui l'a bue (019). */
  offered_by?: string | null;
}

/** « online » : payé par carte sur HelloAsso, jamais déclaré à la main (008_club_bar_online.sql). */
export type PayMethod = 'cash' | 'transfer' | 'other' | 'online';
export type PayStatus = 'pending' | 'validated' | 'refused';
export interface BarPayment {
  id: string;
  member_id: string;
  name: string;
  amount: number;
  method: PayMethod;
  status: PayStatus;
  created_at: string;
  decided_at: string | null;
  decided_by: string | null;
}

export interface BarSettings {
  /** À partir de ce montant, l'ardoise est signalée. */
  alert: number;
  /** Une ardoise plus ancienne est signalée aussi. */
  days: number;
  /** Comment payer, affiché aux adhérents et dans les rappels. */
  payInfo: string;
}
export const DEFAULT_BAR: BarSettings = { alert: 2000, days: 30, payInfo: 'Espèces dans la caisse, ou virement au club.' };

/** Ce que la base renvoie pour une ardoise. */
export interface RawSlate {
  member_id: string;
  name: string;
  active: boolean;
  /** A un compte : peut recevoir un rappel dans l'application. */
  account: boolean;
  taken: number;
  paid: number;
  /** Déclaré, pas encore validé. */
  pending: number;
  /** Date de la plus ancienne conso ni payée, ni couverte par un paiement déclaré. */
  since: string | null;
  last: string | null;
  /** Dernier rappel, tant qu'il reste quelque chose à payer. */
  reminder: { created_at: string; seen_at: string | null } | null;
}
export interface Slate extends RawSlate {
  /** Négatif : avance. */
  due: number;
  /** Ce qui reste à déclarer. */
  open: number;
}
export const totals = (r: RawSlate): Slate => ({ ...r, due: r.taken - r.paid, open: Math.max(0, r.taken - r.paid - r.pending) });
export const bySize = (a: Slate, b: Slate) => b.due - a.due || a.name.localeCompare(b.name, 'fr');

/** Ce que la personne connectée a le droit de voir. */
export interface BarData {
  items: BarItem[];
  settings: BarSettings;
  /** Voit toutes les ardoises : gestionnaires, administrateurs, trésorerie. */
  manage: boolean;
  /** Valide les paiements : trésorerie et administrateurs. */
  validate: boolean;
  slate: Slate;
  lines: BarLine[];
  payments: BarPayment[];
  team: { slates: Slate[]; pending: BarPayment[] } | null;
  /** Consos gardées sur l'appareil faute de réseau. */
  queued: number;
  /** Paiement en ligne ; nul tant que le script 008 n'est pas exécuté. */
  online: Online | null;
  /** Compte buvette (prépayé, ardoise fermée, remboursement, effacement) ; nul avant le script 010. */
  account: Account | null;
  /** Se faire offrir une conso ; nul avant le script 019. */
  offers?: Offers | null;
  /** Régler l'ardoise de quelqu'un ; nul avant le script 019. */
  gifts?: Gifts | null;
}

// ── Se faire offrir une conso (019_club_bar_offer.sql) ───────────────────────

/** « cancelled » : demande annulée, ou conso annulée entre-temps. */
export type OfferStatus = 'pending' | 'accepted' | 'refused' | 'cancelled' | 'expired';
/** Une demande : « from » a bu et demande, « to » offre. */
export interface Offer {
  id: string;
  line_id: string;
  label: string;
  emoji: string;
  /** Le prix noté pour celui qui a bu : il ne change pas. */
  price: number;
  guest: boolean;
  taken_at: string;
  from_id: string; from: string;
  to_id: string; to: string;
  status: OfferStatus;
  created_at: string;
  decided_at: string | null;
  /** La fenêtre a été vue par celui qui offre. */
  seen: boolean;
  expires_at: string;
}
export interface Offers {
  /** Mes demandes de la semaine, les plus récentes d'abord. */
  asked: Offer[];
  /** Ce qu'on me demande d'offrir, en attente. */
  received: Offer[];
  /** À qui je peux demander : les adhérents qui ont l'application. */
  people: { id: string; name: string }[];
}
/** Une conso s'offre dans les trois jours ; la demande expire après 48 heures. */
export const OFFER_DAYS = 3;
export const OFFER_HOURS = 48;
/** Peut-on demander à quelqu'un d'offrir cette conso (les mêmes règles que la base) ? */
export function canOffer(l: BarLine, now: number): boolean {
  return l.cancelled_at === null && l.item_id !== null && l.price > 0 && !l.paid && !l.queued && !l.for && !l.offered_by
    && now - Date.parse(l.created_at) < OFFER_DAYS * 86_400_000;
}
/** La dernière demande faite pour chaque conso. */
export function lastOffers(o: Offers | null | undefined): Map<string, Offer> {
  const m = new Map<string, Offer>();
  for (const x of o?.asked ?? []) if (!m.has(x.line_id)) m.set(x.line_id, x);
  return m;
}
/** Ce que la fenêtre « on te demande d'offrir » montre : les demandes pas encore vues. */
export const offersToShow = (d: BarData | null | undefined) => d?.offers?.received.filter(o => !o.seen) ?? [];

// ── Régler l'ardoise de quelqu'un (019) ──────────────────────────────────────

/** Une proposition faite : le montant n'est connu qu'une fois acceptée. */
export interface GiftAsked {
  id: string; to_id: string; to: string;
  /** Discrète : l'autre voit « quelqu'un du club ». */
  anonymous: boolean;
  /** Au plus ce montant ; nul : toute l'ardoise. */
  cap: number | null;
  note: string;
  status: OfferStatus;
  amount: number | null;
  created_at: string; decided_at: string | null; expires_at: string;
}
/** Une proposition reçue. from nul : discrète. amount : ce qui serait réglé maintenant ; due : son ardoise. */
export interface GiftReceived {
  id: string; from: string | null; anonymous: boolean; cap: number | null; note: string;
  amount: number; due: number; status: 'pending'; created_at: string; seen: boolean; expires_at: string;
}
export interface Gifts { asked: GiftAsked[]; received: GiftReceived[] }
export const giftFrom = (g: Pick<GiftReceived, 'from'>) => g.from ?? 'Quelqu\'un du club';
/** Ce que la fenêtre câline montre : les propositions pas encore vues. */
export const giftsToShow = (d: BarData | null | undefined) => d?.gifts?.received.filter(g => !g.seen) ?? [];
/** Plafonds proposés ; nul : toute l'ardoise. */
export const GIFT_CAPS = [null, 1000, 2000, 5000] as const;

// ── Compte buvette (010_club_bar_account.sql) ────────────────────────────────

/** Demande de remboursement de l'avance. « current » : l'avance du moment (pour l'équipe). */
export interface Refund { id: string; member_id: string; name: string; amount: number; asked_at: string | null; current?: number }
/** Impayé depuis plus de N jours, proposé à l'effacement. */
export interface WriteOff { member_id: string; name: string; amount: number; since: string }
export interface Account {
  /** Recharge du compte ouverte (prépaiement). */
  prepaid: boolean;
  /** Une boisson alcoolisée est payée tout de suite ou couverte par le solde. */
  alcoholCash: boolean;
  /** Effacement proposé au-delà de ce nombre de jours d'impayé ; 0 : jamais. */
  writeoffDays: number;
  /** Double tarification (011) : les non-premium paient le prix non premium. */
  dualPrice?: boolean;
  /** Supplément des produits sans prix non premium, en centimes. */
  stdExtra?: number;
  /** Règle générale : ardoise permise aux non-premium. */
  creditStd?: boolean;
  /** Statut premium de la personne connectée (012), et sa date de fin. */
  premium?: boolean;
  premiumUntil?: string | null;
  /** L'ardoise de la personne connectée est permise. */
  credit: boolean;
  /** Sa demande de remboursement en cours. */
  refund: Refund | null;
  team: {
    /** Ardoise fermée, par un choix pour la fiche (by, at) ou par la règle générale (nuls). */
    closed: { member_id: string; by: string | null; at: string | null }[];
    /** Les adhérents actifs sans statut premium (012). */
    nonPremium?: string[];
    /** Les choix faits au cas par cas (011). */
    overrides?: { member_id: string; allowed: boolean; by: string | null; at: string }[];
    /** Les QR codes de paiement en service (011). */
    links?: PayLink[];
    refunds: Refund[]; writeoffs: WriteOff[];
  } | null;
}
export interface PayLink { member_id: string; name: string; created_at: string; used_at: string | null }
/** Ce que montre la page d'un QR code de paiement : son ardoise, rien d'autre. */
export interface PayLinkInfo { name: string; slate: RawSlate; lines: BarLine[]; online: boolean; prepaid: boolean; payInfo: string; credit: boolean }
/** Supplément par défaut des non-premium (011) : 1 €. */
export const STD_EXTRA = 100;
/** Le prix d'un produit pour un adhérent : le même calcul que la base. */
export function priceFor(item: BarItem, premium: boolean, dual: boolean, extra = STD_EXTRA): number {
  return dual && !premium ? item.price_std ?? Math.min(item.price + extra, 10_000) : item.price;
}
/** Le lien d'un QR code de paiement : l'ancre n'est jamais envoyée au serveur. */
export const payLinkUrl = (key: string) => `${location.origin}${location.pathname}${location.search}#/payer/${key}`;
/** Le solde validé : positif, une avance ; négatif, une ardoise. */
export const balanceOf = (s: RawSlate) => s.paid - s.taken;
/** Ce que l'on peut consommer sans ardoise : les paiements déclarés comptent. */
export const coverOf = (s: RawSlate) => s.paid + s.pending - s.taken;
export type Block = 'closed' | 'alcohol' | null;
/** Pourquoi cette conso ne peut pas aller sur l'ardoise (les mêmes règles que la base). */
export function blocked(s: RawSlate, a: Account | null, item: BarItem): Block {
  if (!a || item.price <= 0 || coverOf(s) >= item.price) return null;
  if (!a.credit) return 'closed';
  if (item.alcohol && a.alcoholCash) return 'alcohol';
  return null;
}
export const BLOCKED: Record<Exclude<Block, null>, string> = {
  closed: 'Ardoise fermée : paie tout de suite, ou recharge le compte.',
  alcohol: 'Pas d\'alcool sur l\'ardoise : paie tout de suite, ou recharge le compte.',
};
/** Le refus de la base pour une conso qui devait être payée tout de suite. */
export const needsPayNow = (message: string) => /paie tout de suite/.test(message);
/** Recharge par carte : de 1 € à 200 €, comme la base. */
export const TOPUP_MAX = 20_000;
export const TOPUPS = [1000, 2000, 3000, 5000];
export type RefundMethod = 'cash' | 'transfer';

/** Une ligne du journal de la trésorerie : son effet sur le solde, et le solde après. */
export type EntryKind = 'conso' | 'correction' | 'refund' | 'writeoff' | 'payment' | 'credit';
export interface Entry {
  at: string;
  member_id: string | null;
  name: string;
  kind: EntryKind;
  label: string;
  method: PayMethod | null;
  /** + crédite le solde, − le débite. */
  amount: number;
  status: 'ok' | 'cancelled' | PayStatus;
  /** Solde de l'adhérent après l'opération (paiements validés seulement). */
  balance: number | null;
  by: string | null;
  decided_by: string | null;
}
export interface Ledger {
  entries: Entry[];
  truncated: boolean;
  /** Le moment présent : avances détenues et ardoises en cours. */
  balances: { advances: number; advanceCount: number; debts: number; debtCount: number; pending: number };
  /** Sur la période, par moyen de paiement. */
  payments: { method: PayMethod; validated: number; pending: number; count: number }[];
  refunds: { method: RefundMethod; amount: number; count: number }[];
  sales: number;
  writeoffs: number;
  corrections: number;
}
export const KIND: Record<EntryKind, string> = { conso: 'Conso', correction: 'Correction', refund: 'Remboursement', writeoff: 'Ardoise effacée', payment: 'Paiement', credit: 'Ardoise' };
const ENTRY_STATUS: Record<Entry['status'], string> = { ok: '', cancelled: 'Annulé', pending: 'À valider', validated: 'Validé', refused: 'Refusé' };
export const entryStatus = (e: Entry) => ENTRY_STATUS[e.status];

export function ledgerCsv(l: Ledger): string {
  const cell = (x: string) => `"${x.replace(/"/g, '""')}"`;
  const n = (c: number | null) => c === null ? '' : (c / 100).toFixed(2).replace('.', ',');
  const at = (iso: string) => new Date(iso).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' });
  return '\ufeff' + [['Date', 'Adhérent', 'Opération', 'Détail', 'Moyen', 'Montant', 'Statut', 'Solde après', 'Par', 'Validé par'].map(cell).join(';'),
    ...l.entries.map(e => [cell(at(e.at)), cell(e.name), cell(KIND[e.kind]), cell(e.label), cell(e.method ? METHOD[e.method] : ''), n(e.amount), cell(entryStatus(e)),
      n(e.balance), cell(e.by ?? ''), cell(e.decided_by ?? '')].join(';'))].join('\r\n');
}

/** Un paiement en ligne, vu par l'équipe : la trésorerie le marque comme vu. */
export interface OnlinePayment extends BarPayment { seen: boolean; seen_by: string | null }
export interface Online {
  /** Activé dans les réglages par la trésorerie ou un administrateur. */
  on: boolean;
  /** Pour l'équipe : les paiements en ligne des 60 derniers jours. */
  recent: OnlinePayment[] | null;
}
/** Retour de HelloAsso : payé, ou pas encore confirmé (l'avis de HelloAsso suivra). */
export type OnlineStatus = 'paid' | 'open';
/** À partir de 1 €, comme la base. */
export const ONLINE_MIN = 100;
/**
 * Retour de HelloAsso dans l'adresse : ?checkoutIntentId=…&code=succeeded (payé), ?ha=retour
 * (abandon), ?ha=erreur (échec). Lu à la main : HelloAsso ajoute ses paramètres à notre adresse.
 */
export function haReturn(search: string): { id: string | null; kind: 'paid' | 'back' | 'error'; link?: true } | null {
  const id = /[?&]checkoutIntentId=(\d+)/.exec(search)?.[1] ?? null;
  const ha = /[?&]ha=([a-z]+)/.exec(search)?.[1];
  if (ha === 'retour') return { id, kind: 'back' };
  if (ha === 'erreur' || /[?&]error=/.test(search)) return { id, kind: 'error' };
  // Payé depuis le QR code d'un non-premium (011) : pas de compte, l'avis de HelloAsso fait foi.
  const link = ha === 'lien' ? { link: true as const } : {};
  // Sur l'adresse de retour, HelloAsso dit « succeeded » ; tout autre code est un échec.
  const code = /[?&]code=([A-Za-z]+)/.exec(search)?.[1];
  if (id && code && code.toLowerCase() !== 'succeeded') return { id, kind: 'error', ...link };
  return id ? { id, kind: 'paid', ...link } : null;
}
/** Retour « échec » de HelloAsso : pas sûr, la banque peut encore valider (appli bancaire lente). */
export const NOT_CONFIRMED = 'HelloAsso n\'a pas confirmé le paiement. Si ta banque l\'a validé malgré tout (validation tardive dans ton appli bancaire), l\'ardoise sera soldée toute seule : vérifie dans quelques minutes avant de repayer.';
/** Les paiements en ligne que la trésorerie n'a pas encore vus. */
export const unseen = (d: BarData | null | undefined) => d?.validate ? d.online?.recent?.filter(p => !p.seen).length ?? 0 : 0;
/** Ce qui attend : consos qu'on me demande d'offrir ; pour l'équipe, paiements à valider, cartes à voir, remboursements, ardoises à effacer. */
export function todo(d: BarData | null | undefined): number {
  if (!d) return 0;
  const team = d.account?.team;
  // Ce qu'on me demande d'offrir, les propositions de régler mon ardoise, puis le travail de l'équipe.
  return (d.offers?.received.length ?? 0) + (d.gifts?.received.length ?? 0) + (d.validate ? (d.team?.pending.length ?? 0) + (team?.refunds.length ?? 0) : 0) + unseen(d) + (d.manage ? team?.writeoffs.length ?? 0 : 0);
}

/** Le comptoir : les noms, les produits, les traits de la soirée, et rien d'autre. */
export interface Counter {
  items: BarItem[];
  /** premium : sa fiche est reliée à un compte de l'application (011). */
  people: { id: string; name: string; premium?: boolean }[];
  tally: { member_id: string; item_id: string; n: number }[];
  queued: number;
  /** « Payé en espèces » possible (script 010). */
  payNow: boolean;
  /** Double tarification en service (011), et le supplément par défaut. */
  dual?: boolean;
  extra?: number;
}
export interface Kiosk { id: string; name: string; created_at: string; used_at: string | null }
export interface ItemStat { label: string; count: number; amount: number; guests: number }

export const METHOD: Record<PayMethod, string> = { cash: 'Espèces', transfer: 'Virement', other: 'Autre', online: 'Carte, en ligne' };
/** Une conso notée par erreur s'annule soi-même pendant ce délai. */
export const UNDO_MINUTES = 10;

const nf = new Intl.NumberFormat('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const money = (cents: number) => `${nf.format(cents / 100).replace(/ /g, ' ')} €`;
/** Un solde affiché : « + » pour une avance, « − » pour une dette (« due » positif = ce qui est dû). */
export const signedDue = (due: number) => due > 0 ? `−${money(due)}` : due < 0 ? `+${money(-due)}` : money(0);
/** Sa couleur : vert pour une avance, rouge pour une dette (classes .credit et .debt). */
export const dueClass = (due: number) => due > 0 ? 'debt' : due < 0 ? 'credit' : '';
/** Saisie en euros vers des centimes exacts. */
export const cents = (euros: number) => Math.round(euros * 100);

const DAY = 86_400_000;
export const daysSince = (iso: string | null, now: number) => iso ? Math.floor((now - Date.parse(iso)) / DAY) : 0;

/** En retard : trop lourde ou trop ancienne, une fois retiré ce qui attend la validation. */
export function isLate(s: Slate, set: BarSettings, now: number): boolean {
  return s.open > 0 && (s.open >= set.alert || daysSince(s.since, now) >= set.days);
}

export function canUndo(l: BarLine, now: number): boolean {
  // Une conso offerte ne s'annule plus d'ici : ni par celui qui l'a bue, ni par celui qui l'a offerte.
  return l.cancelled_at === null && l.item_id !== null && !l.for && !l.offered_by && now - Date.parse(l.created_at) < UNDO_MINUTES * 60_000;
}

export function reminderText(s: Slate, set: BarSettings): string {
  const since = s.since ? `, depuis le ${new Date(s.since).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long' })}` : '';
  return `Bonjour ${s.name.split(' ')[0]}, petit rappel de la buvette : ton ardoise est de ${money(s.open)}${since}. ${set.payInfo} Merci !`.replace(/\s{2,}/g, ' ');
}

export function csv(list: Slate[]): string {
  const cell = (x: string) => `"${x.replace(/"/g, '""')}"`;
  const n = (c: number) => (c / 100).toFixed(2).replace('.', ',');
  const day = (iso: string | null) => iso ? new Date(iso).toLocaleDateString('fr-FR') : '';
  // Avances et ardoises en colonnes séparées : la comptabilité les suit à part.
  return '﻿' + [['Adhérent', 'Consommé', 'Payé', 'En attente', 'Avance', 'Ardoise', 'Impayé depuis'].map(cell).join(';'),
    ...list.map(s => [cell(s.name), n(s.taken), n(s.paid), n(s.pending), n(Math.max(0, -s.due)), n(Math.max(0, s.due)), cell(day(s.since))].join(';'))].join('\r\n');
}

/** Opérations de la buvette. Les règles sont celles de 003_club_bar.sql. */
export interface BarApi {
  /** Nul tant que le script 003 n'est pas exécuté. */
  load(): Promise<BarData | null>;
  detail(memberId: string): Promise<{ lines: BarLine[]; payments: BarPayment[] }>;
  report(from: number): Promise<ItemStat[]>;
  counter(): Promise<Counter>;
  /** Rend l'identifiant de la conso, et si elle attend le réseau. paid : payée tout de suite, en espèces. */
  take(memberId: string, item: BarItem, guest?: boolean, paid?: boolean): Promise<{ id: string; queued: boolean }>;
  undo(lineId: string): Promise<void>;
  declare(amount: number, method: PayMethod): Promise<void>;
  withdraw(paymentId: string): Promise<void>;
  decide(paymentId: string, ok: boolean): Promise<void>;
  /** Paiement reçu en main propre : validé d'emblée. */
  receive(memberId: string, amount: number, method: PayMethod): Promise<void>;
  /** Reprise du tableau papier, erreur, geste : + ajoute à l'ardoise, - en retire. */
  adjust(memberId: string, amount: number, label: string): Promise<void>;
  remind(memberIds: string[]): Promise<number>;
  seen(): Promise<void>;
  saveItem(item: Pick<BarItem, 'name' | 'emoji' | 'price' | 'active' | 'alcohol' | 'price_std'> & { id?: string }): Promise<void>;
  moveItem(id: string, by: -1 | 1): Promise<void>;
  saveSettings(s: BarSettings): Promise<void>;
  /**
   * Ouvre un paiement par carte : sans montant, celui de l'ardoise ; avec, une recharge du compte.
   * Rend l'adresse de la page HelloAsso, ou rien si c'est déjà payé (démo).
   */
  payOnline(amount?: number): Promise<string | null>;
  /** Au retour de HelloAsso. */
  confirmOnline(checkoutIntentId: string): Promise<{ status: OnlineStatus; amount: number }>;
  setOnline(on: boolean): Promise<void>;
  /** La trésorerie a vu les paiements en ligne. */
  onlineSeen(): Promise<void>;
  /** Recharge et règle de l'alcool : trésorerie et administrateurs. */
  setAccount(s: { prepaid?: boolean; alcoholCash?: boolean }): Promise<void>;
  /** Effacement des ardoises : 0, jamais. */
  setWriteoff(days: number): Promise<void>;
  /** Fermer ou rouvrir l'ardoise de quelqu'un ; nul : revenir à la règle générale (011). */
  setCredit(memberId: string, allowed: boolean | null): Promise<void>;
  /** Double tarification, supplément, ardoise des non-premium (011). */
  setTarifs(s: { dual?: boolean; extra?: number; creditStd?: boolean }): Promise<void>;
  /** Crée le QR code de paiement d'un non-premium : rend la clé, montrée une seule fois. */
  paylinkCreate(memberId: string): Promise<string>;
  paylinkRevoke(memberId: string): Promise<void>;
  /** La page du QR code (sans compte). */
  paylinkInfo(key: string): Promise<PayLinkInfo>;
  /** Payer par carte depuis le QR code : l'adresse HelloAsso, ou rien si c'est déjà payé (démo). */
  payByLink(key: string, amount?: number): Promise<string | null>;
  /** Demander le remboursement de son avance : rend le montant. */
  refundAsk(): Promise<number>;
  refundCancel(): Promise<void>;
  /** La trésorerie a rendu l'avance : rend le montant remboursé. */
  refund(memberId: string, method: RefundMethod): Promise<number>;
  /** Effacer l'impayé trop ancien (rend le montant), ou garder l'ardoise. */
  writeoff(memberId: string, keep?: boolean): Promise<number>;
  ledger(from: number, to: number): Promise<Ledger>;
  kiosks(): Promise<Kiosk[]>;
  /** Rend la clé, montrée une seule fois. */
  createKiosk(name: string): Promise<string>;
  revokeKiosk(id: string): Promise<void>;
  /** Demander à un adhérent d'offrir cette conso (019) : rend l'identifiant de la demande. */
  offerAsk(lineId: string, to: string): Promise<string>;
  offerCancel(offerId: string): Promise<void>;
  /** Accepter (la conso passe sur son ardoise ; paid : payée tout de suite, en espèces) ou refuser. */
  offerAnswer(offerId: string, ok: boolean, paid?: boolean): Promise<void>;
  /** La fenêtre « on te demande d'offrir » a été vue : elle ne revient plus d'elle-même. */
  offerSeen(): Promise<void>;
  /** Proposer de régler l'ardoise de quelqu'un (019) : rend l'identifiant. */
  giftAsk(to: string, o?: { cap?: number | null; anonymous?: boolean; note?: string }): Promise<string>;
  giftCancel(giftId: string): Promise<void>;
  /** Accepter (rend le montant réglé, passé sur le compte de celui qui paie) ou refuser (0). */
  giftAnswer(giftId: string, ok: boolean): Promise<number>;
  giftSeen(): Promise<void>;
  /** Prévient quand il faut relire. */
  watch(cb: () => void): () => void;
}
