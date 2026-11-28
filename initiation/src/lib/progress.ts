/**
 * Progression de l'élève, enregistrée sur l'appareil (localStorage). Connecté, elle est aussi
 * sauvegardée dans le compte (cloud.ts) : on la retrouve sur tous ses appareils.
 */
import { useEffect, useState } from 'react';

export type Phase = 'defi' | 'bilan' | 'entrainement' | 'fiche';
export const PHASES: Phase[] = ['defi', 'bilan', 'entrainement', 'fiche'];
export const PHASE_LABEL: Record<Phase, string> = { defi: 'Défi', bilan: 'Bilan', entrainement: 'Entraînement', fiche: 'Fiche' };

export const PASS_THRESHOLD = 0.7;

export interface ItemResult {
  id: string;
  correct: boolean | null;   // null : pas de bonne réponse (avis, observation)
  answer: string;
  expected?: string;
  insight?: string;
}

export interface LessonProgress {
  defiDone: boolean;
  defiResults: ItemResult[];
  bilanSeen: boolean;
  best: number | null;       // meilleur score d'entraînement (0…1)
  attempts: number;
  lastPhase: Phase;
  /** Dernière modification (ms) : pour fusionner deux appareils. */
  at?: number;
}

export interface Store {
  lessons: Record<number, LessonProgress>;
  name?: string;
  /** Dernier parcours ouvert (initiation par défaut). */
  lastParcours?: 'initiation' | 'exploration';
  /** Compte où cette progression est sauvegardée (voir cloud.ts). */
  owner?: string;
  /** Remise à zéro (ms) : ce qui date d'avant ne revient pas d'un autre appareil. */
  resetAt?: number;
}

const KEY = 'ppc-initiation-v1';

export function emptyLesson(): LessonProgress {
  return { defiDone: false, defiResults: [], bilanSeen: false, best: null, attempts: 0, lastPhase: 'defi' };
}

function load(): Store {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) {
      const s = JSON.parse(raw) as Store;
      if (s && typeof s === 'object' && s.lessons) return s;
    }
  } catch { /* stockage indisponible : on repart de zéro */ }
  return { lessons: {} };
}

let state: Store = load();
const listeners = new Set<() => void>();

function save() {
  try { localStorage.setItem(KEY, JSON.stringify(state)); } catch { /* ignore */ }
  listeners.forEach(l => l());
}

if (typeof window !== 'undefined') {
  // La même progression ouverte dans un autre onglet.
  window.addEventListener('storage', e => { if (e.key === KEY) { state = load(); listeners.forEach(l => l()); } });
}

export function subscribeStore(l: () => void) { listeners.add(l); return () => { listeners.delete(l); }; }
/** Réservé à la sauvegarde (cloud.ts) : remplace toute la progression. */
export function replaceStore(next: Store) { state = next; save(); }

export function getStore(): Store { return state; }
export function lessonProgress(id: number): LessonProgress { return state.lessons[id] ?? emptyLesson(); }

export function updateLesson(id: number, patch: Partial<LessonProgress>) {
  state = { ...state, lessons: { ...state.lessons, [id]: { ...lessonProgress(id), ...patch, at: Date.now() } } };
  save();
}
export function setName(name: string) { state = { ...state, name }; save(); }
export function setLastParcours(p: 'initiation' | 'exploration') { if (state.lastParcours !== p) { state = { ...state, lastParcours: p }; save(); } }
export function resetAll() { state = { lessons: {}, resetAt: Date.now(), ...(state.owner ? { owner: state.owner } : {}) }; save(); }

export function isValidated(p: LessonProgress | undefined): boolean {
  return !!p && p.best !== null && p.best >= PASS_THRESHOLD;
}

// ── Fusion de deux appareils (cloud.ts) ─────────────────────────────────────

/** Leçon par leçon : ce qui est acquis d'un côté l'est des deux (meilleur score, défi fait…). */
function mergeLesson(x: LessonProgress, y: LessonProgress): LessonProgress {
  const [n, o] = (x.at ?? 0) >= (y.at ?? 0) ? [x, y] : [y, x];
  return {
    defiDone: n.defiDone || o.defiDone,
    defiResults: n.defiResults.length ? n.defiResults : o.defiResults,
    bilanSeen: n.bilanSeen || o.bilanSeen,
    best: n.best === null ? o.best : o.best === null ? n.best : Math.max(n.best, o.best),
    attempts: Math.max(n.attempts, o.attempts),
    lastPhase: n.lastPhase,
    ...(n.at || o.at ? { at: Math.max(n.at ?? 0, o.at ?? 0) } : {}),
  };
}

export function mergeStores(a: Store, b: Store): Store {
  const resetAt = Math.max(a.resetAt ?? 0, b.resetAt ?? 0);
  const keep = (p: LessonProgress | undefined) => (p && (p.at ?? 0) >= resetAt ? p : undefined);
  const lessons: Record<number, LessonProgress> = {};
  for (const id of new Set([...Object.keys(a.lessons), ...Object.keys(b.lessons)].map(Number))) {
    const x = keep(a.lessons[id]);
    const y = keep(b.lessons[id]);
    const p = x && y ? mergeLesson(x, y) : x ?? y;
    if (p) lessons[id] = p;
  }
  return {
    lessons,
    ...(a.name || b.name ? { name: a.name || b.name } : {}),
    ...(a.lastParcours ?? b.lastParcours ? { lastParcours: a.lastParcours ?? b.lastParcours } : {}),
    ...(resetAt ? { resetAt } : {}),
  };
}

const PHASE_SET = new Set<string>(PHASES);
const num = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) ? x : null);
const text = (x: unknown, max: number) => (typeof x === 'string' ? x.slice(0, max) : '');

/** Progression lue dans le compte : on vérifie tout, on écarte ce qui est illisible. */
export function readStore(x: unknown): Store | null {
  if (!x || typeof x !== 'object') return null;
  const o = x as Record<string, unknown>;
  if (!o.lessons || typeof o.lessons !== 'object') return null;
  const lessons: Record<number, LessonProgress> = {};
  for (const [k, v] of Object.entries(o.lessons as Record<string, unknown>)) {
    const id = Number(k);
    if (!Number.isInteger(id) || !v || typeof v !== 'object') continue;
    const p = v as Record<string, unknown>;
    const best = num(p.best);
    const at = num(p.at);
    lessons[id] = {
      defiDone: p.defiDone === true,
      defiResults: Array.isArray(p.defiResults) ? p.defiResults.slice(0, 50).flatMap((r): ItemResult[] => {
        if (!r || typeof r !== 'object') return [];
        const q = r as Record<string, unknown>;
        return [{
          id: text(q.id, 80), correct: typeof q.correct === 'boolean' ? q.correct : null, answer: text(q.answer, 300),
          ...(typeof q.expected === 'string' ? { expected: text(q.expected, 300) } : {}),
          ...(typeof q.insight === 'string' ? { insight: text(q.insight, 600) } : {}),
        }];
      }) : [],
      bilanSeen: p.bilanSeen === true,
      best: best === null ? null : Math.min(1, Math.max(0, best)),
      attempts: Math.max(0, Math.round(num(p.attempts) ?? 0)),
      lastPhase: (typeof p.lastPhase === 'string' && PHASE_SET.has(p.lastPhase) ? p.lastPhase : 'defi') as Phase,
      ...(at !== null ? { at } : {}),
    };
  }
  const resetAt = num(o.resetAt);
  return {
    lessons,
    ...(typeof o.name === 'string' && o.name ? { name: o.name.slice(0, 80) } : {}),
    ...(resetAt ? { resetAt } : {}),
  };
}

export function useStore(): Store {
  const [, force] = useState(0);
  useEffect(() => {
    const l = () => force(x => x + 1);
    listeners.add(l);
    return () => { listeners.delete(l); };
  }, []);
  return state;
}
