/** Une main notée : contexte, places, actions, board ; et sa lecture en phrases. */
import { cardsText, isCard, type Card } from './cards';
import { chips } from './format';
import {
  BOARD_AT, MAX_PLAYERS, MIN_PLAYERS, positions, potOf, replay, tell,
  type Action, type AnteMode, type Blinds, type Kind, type Replay, type Seat, type State, type Street,
} from './engine';

/** Le tournoi où la main a été jouée. */
export interface Ctx {
  /** club : un tournoi du Club, blindes lues sur son horloge ; other : saisi à la main. */
  kind: 'club' | 'other';
  name: string;
  /** Numéro du niveau, s'il est connu. */
  level: number | null;
  blinds: Blinds;
  /** Joueurs à la table, pour la prochaine main. */
  table: number;
  tournamentId?: string;
  /** Blindes changées à la main : l'horloge du club ne les remplace plus. */
  manual?: boolean;
}

/** Ce qui se partage : jamais la note personnelle. */
export interface HandData {
  v: 1;
  date: number;
  ctx: Ctx;
  /** Dans l'ordre de parole préflop (voir engine.ts). */
  seats: Seat[];
  hero: number;
  actions: Action[];
  board: Card[];
  /** Indices des actions du héros soumises à « Et toi, tu fais quoi ? », dans l'ordre de la main. */
  decisions: number[];
  /** Gagnants à l'abattage (vide si inconnu, ou main gagnée sans abattage). */
  winners: number[];
  tags: string[];
  /** Déroulé saisi en entier (sinon : note express). */
  complete: boolean;
}

export interface Hand extends HandData {
  id: string;
  updated: number;
  /**
   * Note libre, privée : jamais partagée ni soumise au vote. Si l'on est connecté, elle est
   * sauvegardée avec la main dans son propre compte (personne d'autre ne la voit).
   */
  note: string;
  /** Identifiant de la main publiée au club. */
  published?: string;
  /** Valeur de « updated » au dernier envoi dans le compte (absent : jamais sauvegardée). */
  synced?: number;
}

export const TAGS = ['Hésitation', 'À revoir', 'Erreur ?', 'Bad beat', 'Cooler', 'Belle main'] as const;
/** Questions « Et toi ? » par main, au plus (une par tour, en gros). */
export const MAX_QUESTIONS = 4;

export const heroCards = (h: HandData): Card[] => h.seats[h.hero]?.cards ?? [];
export const replayOf = (h: HandData): Replay => replay(h.ctx.blinds, h.seats, h.actions);
export const seatName = (h: HandData, i: number) => positions(h.seats.length)[i] + (i === h.hero ? ' (héros)' : '');

export function blindsText(b: Blinds): string {
  const ante = b.ante > 0 ? `, ante ${chips(b.ante)}${b.anteMode === 'each' ? ' par joueur' : ''}` : '';
  return `${chips(b.sb)}/${chips(b.bb)}${ante}`;
}
export function ctxText(c: Ctx): string {
  return [c.name.trim() || (c.kind === 'club' ? 'Tournoi du club' : 'Tournoi'), c.level ? `niveau ${c.level}` : '', blindsText(c.blinds)].filter(Boolean).join(' · ');
}

export function actionText(told: { k: Kind; to: number; allin: boolean }): string {
  switch (told.k) {
    case 'fold': return 'passe';
    case 'check': return 'parole';
    case 'call': return told.allin ? `suit ${chips(told.to)} (tapis)` : `suit ${chips(told.to)}`;
    case 'bet': return told.allin ? `tapis ${chips(told.to)}` : `mise ${chips(told.to)}`;
    case 'raise': return told.allin ? `tapis ${chips(told.to)}` : `relance à ${chips(told.to)}`;
  }
}

export interface StreetLine {
  street: Street;
  /** Board au début du tour. */
  board: Card[];
  /** Pot au début du tour. */
  pot: number;
  items: { index: number; p: number; k: Kind; text: string }[];
}

/** Le déroulé, tour par tour, jusqu'à l'action « upto » exclue. */
export function story(h: HandData, r: Replay = replayOf(h), upto = h.actions.length): StreetLine[] {
  const lines: StreetLine[] = [];
  const last = Math.min(upto, r.states.length - 1);
  for (let i = 0; i < last; i++) {
    const s = r.states[i];
    let line = lines.at(-1);
    if (!line || line.street !== s.street) {
      line = { street: s.street, board: h.board.slice(0, BOARD_AT[s.street]), pot: potOf(s), items: [] };
      lines.push(line);
    }
    const a = h.actions[i];
    line.items.push({ index: i, p: a.p, k: a.k, text: actionText(tell(s, a)) });
  }
  return lines;
}

/** « UTG relance à 1 500, UTG+1, MP et HJ passent, … » : les abandons d'affilée sont regroupés. */
export function lineText(h: HandData, line: StreetLine): string {
  const parts: string[] = [];
  let folds: string[] = [];
  const flush = () => {
    if (folds.length === 1) parts.push(`${folds[0]} passe`);
    else if (folds.length > 1) parts.push(`${folds.slice(0, -1).join(', ')} et ${folds.at(-1)} passent`);
    folds = [];
  };
  for (const it of line.items) {
    if (it.k === 'fold') { folds.push(seatName(h, it.p)); continue; }
    flush();
    parts.push(`${seatName(h, it.p)} ${it.text}`);
  }
  flush();
  return parts.join(', ');
}

/** Joueurs qui ont mis un jeton de leur plein gré : on montre leur tapis. */
export function involved(h: HandData): number[] {
  const set = new Set<number>();
  for (const a of h.actions) if (a.k !== 'fold') set.add(a.p);
  set.add(h.hero);
  return [...set].sort((a, b) => a - b);
}

export interface DecisionPoint {
  /** Indice de l'action du héros. */
  index: number;
  /** La table juste avant qu'il parle. */
  state: State;
}

/** Les décisions du héros où la main s'arrête pour demander « Et toi ? ». */
export function decisionPoints(h: HandData, r: Replay = replayOf(h)): DecisionPoint[] {
  return h.decisions.flatMap(index => {
    const state = r.states[index];
    return state && state.toAct === h.hero && h.actions[index]?.p === h.hero ? [{ index, state }] : [];
  });
}

/** Ajoute ou retire une question ; renvoie la liste triée, sans dépasser MAX_QUESTIONS. */
export function toggleDecision(list: number[], index: number): number[] {
  if (list.includes(index)) return list.filter(x => x !== index);
  return list.length >= MAX_QUESTIONS ? list : [...list, index].sort((a, b) => a - b);
}

/** Les mains d'avant les questions multiples n'avaient qu'une « decision ». */
export function upgrade<T extends Partial<HandData>>(h: T & { decision?: unknown }): T & { decisions: number[] } {
  if (Array.isArray(h.decisions)) return h as T & { decisions: number[] };
  const { decision, ...rest } = h;
  return { ...(rest as T), decisions: typeof decision === 'number' ? [decision] : [] };
}

// ── Données reçues (lien, base) : on vérifie tout ────────────────────────────

const num = (x: unknown, min: number, max: number): number | null =>
  typeof x === 'number' && Number.isFinite(x) && x >= min && x <= max ? Math.round(x) : null;
const str = (x: unknown, max: number) => (typeof x === 'string' ? x.slice(0, max) : '');
const KINDS: Kind[] = ['fold', 'check', 'call', 'bet', 'raise'];
const BIG = 1e12;

function cards(x: unknown, max: number, used: Set<number>): Card[] {
  if (!Array.isArray(x)) return [];
  const out: Card[] = [];
  for (const c of x.slice(0, max)) if (isCard(c) && !used.has(c)) { used.add(c); out.push(c); }
  return out;
}

export function sanitize(x: unknown): HandData | null {
  if (!x || typeof x !== 'object') return null;
  const o = x as Record<string, unknown>;
  const c = (o.ctx ?? {}) as Record<string, unknown>;
  const b = (c.blinds ?? {}) as Record<string, unknown>;
  const bb = num(b.bb, 1, BIG);
  if (!bb || !Array.isArray(o.seats)) return null;
  const n = o.seats.length;
  if (n < MIN_PLAYERS || n > MAX_PLAYERS) return null;
  const blinds: Blinds = {
    sb: num(b.sb, 0, BIG) ?? Math.round(bb / 2), bb, ante: num(b.ante, 0, BIG) ?? 0,
    anteMode: (b.anteMode === 'each' ? 'each' : 'bb') as AnteMode,
  };
  const used = new Set<number>();
  const seats: Seat[] = [];
  for (const s of o.seats as unknown[]) {
    const so = (s ?? {}) as Record<string, unknown>;
    const stack = num(so.stack, 1, BIG);
    if (!stack) return null;
    const cs = cards(so.cards, 2, used);
    seats.push(cs.length ? { stack, cards: cs } : { stack });
  }
  const hero = num(o.hero, 0, n - 1);
  if (hero === null) return null;
  const actions: Action[] = [];
  if (Array.isArray(o.actions)) {
    for (const a of o.actions.slice(0, 200) as unknown[]) {
      const ao = (a ?? {}) as Record<string, unknown>;
      const p = num(ao.p, 0, n - 1);
      const k = KINDS.find(z => z === ao.k);
      if (p === null || !k) break;
      const to = num(ao.to, 1, BIG);
      actions.push(k === 'bet' || k === 'raise' ? { p, k, to: to ?? 1 } : { p, k });
    }
  }
  const board = cards(o.board, 5, used);
  const asked = Array.isArray(o.decisions) ? o.decisions : [o.decision];
  const decisions = [...new Set(asked.map(d => num(d, 0, actions.length - 1)).filter((d): d is number => d !== null))]
    .sort((a, b) => a - b).slice(0, MAX_QUESTIONS);
  const winners = Array.isArray(o.winners) ? [...new Set(o.winners.map(w => num(w, 0, n - 1)).filter((w): w is number => w !== null))] : [];
  const tags = Array.isArray(o.tags) ? o.tags.filter((t): t is string => typeof t === 'string').slice(0, 8).map(t => t.slice(0, 30)) : [];
  const h: HandData = {
    v: 1,
    date: num(o.date, 0, 9e15) ?? Date.now(),
    ctx: {
      kind: c.kind === 'club' ? 'club' : 'other',
      name: str(c.name, 80),
      level: num(c.level, 1, 999),
      blinds,
      table: n,
    },
    seats, hero, actions, board, decisions, winners, tags,
    complete: o.complete === true,
  };
  // Les actions refusées par le moteur ne sont pas gardées.
  const r = replayOf(h);
  if (r.error) h.actions = h.actions.slice(0, r.error.index);
  h.decisions = decisionPoints(h, r).map(d => d.index);
  return h;
}

/** Une main lue dans la sauvegarde du compte : vérifiée comme une main reçue, plus ce qui est à soi. */
export function readBackup(id: unknown, x: unknown, updated: unknown): Hand | null {
  const data = sanitize(x);
  const at = num(updated, 0, 9e15);
  if (!data || typeof id !== 'string' || !id || id.length > 64 || at === null) return null;
  const o = x as Record<string, unknown>;
  const c = (o.ctx ?? {}) as Record<string, unknown>;
  if (typeof c.tournamentId === 'string' && c.tournamentId) data.ctx.tournamentId = c.tournamentId.slice(0, 64);
  if (c.manual === true) data.ctx.manual = true;
  const published = typeof o.published === 'string' && o.published ? o.published.slice(0, 64) : undefined;
  return { ...data, id, updated: at, synced: at, note: str(o.note, 4000), ...(published ? { published } : {}) };
}

/** La part partageable d'une main du carnet. */
export function shareable(h: Hand): HandData {
  const { v, date, ctx, seats, hero, actions, board, decisions, winners, tags, complete } = h;
  return { v, date, ctx: { kind: ctx.kind, name: ctx.name, level: ctx.level, blinds: ctx.blinds, table: ctx.table }, seats, hero, actions, board, decisions, winners, tags, complete };
}

export const heroLine = (h: HandData) => `${positions(h.seats.length)[h.hero]} · ${cardsText(heroCards(h)) || 'cartes non notées'}`;
