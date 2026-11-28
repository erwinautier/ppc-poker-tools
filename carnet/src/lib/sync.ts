/**
 * Sauvegarde du carnet dans le compte (script club-manager/supabase/009_sauvegarde_compte.sql).
 *
 * Sans compte, rien ne part : le carnet reste sur l'appareil. Connecté, chaque main va
 * dans le compte, et l'on retrouve son carnet sur tous ses appareils :
 *  - au chargement (et au retour sur l'onglet), on fusionne appareil et compte, main par main :
 *    la version modifiée le plus récemment gagne ; une main déjà sauvegardée mais absente
 *    du compte a été supprimée ailleurs ; une main jamais sauvegardée part dans le compte ;
 *  - ensuite, chaque modification part quelques instants après ;
 *  - en se déconnectant, les mains sauvegardées quittent l'appareil (elles restent dans le
 *    compte) ; celles notées sans compte restent, et iront dans le prochain compte connecté.
 * En démo (« ?demo »), rien de tout ça.
 */
import { useSyncExternalStore } from 'react';
import { CarnetFull, NotInstalled, club, isDemo, messageOf, type User } from './club';
import type { Hand } from './hand';
import { applySync, getCarnet, subscribeCarnet, type Carnet } from './store';

export interface BackupState {
  /** off : pas de compte (ou démo) ; missing : script 009 pas encore exécuté. */
  status: 'off' | 'busy' | 'ok' | 'error' | 'missing';
  message?: string;
  /** Mains refusées par la base au dernier envoi (carnet du compte plein). */
  refused: number;
}

let backup: BackupState = { status: 'off', refused: 0 };
const subs = new Set<() => void>();
function set(next: Partial<BackupState>) {
  backup = { ...backup, ...next };
  subs.forEach(f => f());
}
export function useBackup(): BackupState {
  return useSyncExternalStore(f => { subs.add(f); return () => { subs.delete(f); }; }, () => backup);
}

/** Mains de l'appareil pas encore (ou plus) à jour dans le compte. */
export const unsaved = (c: Carnet) => c.hands.filter(h => h.synced !== h.updated).length;

let user: User | null = null;
let full = true;          // prochaine passe : fusion complète, ou seulement l'envoi
let running = false;
let again = false;
let timer: ReturnType<typeof setTimeout> | null = null;
let lastFull = 0;

/** Les mains déjà sauvegardées quittent l'appareil : elles appartiennent au compte. */
export const forgetHands = (c: Carnet): Carnet => ({ ...c, hands: c.hands.filter(h => h.synced == null), owner: undefined, gone: [] });
const forget = () => applySync(forgetHands);

/**
 * Fusion main par main de l'appareil et du compte : la version modifiée le plus récemment
 * gagne ; une main déjà sauvegardée mais absente du compte a été supprimée ailleurs ;
 * une main jamais sauvegardée reste (elle partira dans le compte).
 */
export function mergeHands(c: Carnet, remote: Hand[], uid: string): Carnet {
  const cloud = new Map(remote.map(h => [h.id, h]));
  const hands: Hand[] = [];
  for (const h of c.hands) {
    const r = cloud.get(h.id);
    if (r) {
      cloud.delete(h.id);
      hands.push(r.updated > h.updated ? r : h.updated === r.updated ? { ...h, synced: r.updated } : h);
    } else if (h.synced == null) {
      hands.push(h);
    }
  }
  hands.push(...cloud.values());
  return { ...c, hands: hands.sort((a, b) => b.date - a.date), owner: uid };
}

const mark = (h: Hand) => applySync(c => ({
  ...c, hands: c.hands.map(x => (x.id === h.id && x.updated === h.updated ? { ...x, synced: h.updated } : x)),
}));

async function sendDeletes() {
  const gone = getCarnet().gone ?? [];
  if (!gone.length) return;
  await club.backupDelete(gone);
  applySync(c => ({ ...c, gone: (c.gone ?? []).filter(id => !gone.includes(id)) }));
}

/** Fusion complète : suppressions en attente, lecture du compte, puis mélange. */
async function merge(u: User) {
  if (getCarnet().owner && getCarnet().owner !== u.id) forget();   // un autre compte avant celui-ci
  await sendDeletes();
  const remote = await club.backupLoad();
  applySync(c => mergeHands(c, remote, u.id));   // sur l'état du moment : une main a pu changer pendant la lecture
  lastFull = Date.now();
}

/** Envoi de ce qui a changé ici. Au-delà de la limite, les plus récentes passent d'abord. */
async function send(u: User) {
  if (getCarnet().owner !== u.id) return;
  await sendDeletes();
  const todo = getCarnet().hands.filter(h => h.synced !== h.updated)
    .sort((a, b) => Number(b.synced != null) - Number(a.synced != null) || b.date - a.date);
  let refused = 0;
  for (const h of todo) {
    try { await club.backupPut(h); mark(h); } catch (e) {
      if (e instanceof CarnetFull) refused++; else throw e;
    }
  }
  set({ refused });
}

async function run() {
  if (running) { again = true; return; }
  running = true;
  try {
    do {
      again = false;
      const u = user;
      if (!u) break;
      set({ status: 'busy' });
      if (full) { full = false; await merge(u); }
      await send(u);
      set({ status: 'ok', message: undefined });
    } while (again);
  } catch (e) {
    full = true;   // on refera une fusion complète au prochain essai
    if (e instanceof NotInstalled) set({ status: 'missing', message: 'La sauvegarde dans le compte n\'est pas encore installée : un administrateur doit exécuter le script 009_sauvegarde_compte.sql.' });
    else set({ status: 'error', message: messageOf(e) });
  } finally {
    running = false;
  }
}

function schedule(ms: number) {
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => { timer = null; void run(); }, ms);
}

function onUser(u: User | null) {
  if (u?.id === user?.id && u) return;
  user = u;
  if (!u) {
    if (getCarnet().owner) forget();
    set({ status: 'off', message: undefined, refused: 0 });
    return;
  }
  full = true;
  schedule(0);
}

/** Avant de se déconnecter : on envoie ce qui reste (sans bloquer si ça échoue). */
export async function flushBackup() {
  if (!user || backup.status === 'missing') return;
  if (timer) { clearTimeout(timer); timer = null; }
  await run().catch(() => undefined);
}

/** Réessayer tout de suite (bouton « Réessayer »). */
export function retryBackup() { full = true; schedule(0); }

let started = false;
export function startBackup() {
  if (started || isDemo) return;
  started = true;
  void club.user().then(onUser).catch(() => onUser(null));
  club.onAuth(onUser);
  // Chaque changement du carnet part quelques instants après.
  subscribeCarnet(() => {
    const c = getCarnet();
    if (user && c.owner === user.id && (unsaved(c) > backup.refused || (c.gone ?? []).length)) schedule(1500);
  });
  // De retour sur l'onglet : on relit le compte (une main notée sur un autre appareil).
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && user && Date.now() - lastFull > 30_000) { full = true; schedule(0); }
  });
}
