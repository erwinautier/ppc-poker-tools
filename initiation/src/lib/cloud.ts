/**
 * Sauvegarde de la progression dans le compte (script club-manager/supabase/009_sauvegarde_compte.sql).
 *
 * Sans compte : rien ne part, la progression reste sur l'appareil.
 * Connecté : à l'ouverture (et au retour sur l'onglet), on fusionne l'appareil et le compte,
 * leçon par leçon (ce qui est acquis d'un côté l'est des deux) ; puis chaque progrès part
 * quelques instants après. Une progression faite sans compte va dans le premier compte connecté.
 * En se déconnectant, la progression quitte l'appareil : elle reste dans le compte.
 */
import { useSyncExternalStore } from 'react';
import { NotInstalled, messageOf, onUser, sb, check, type User } from './account';
import { getStore, mergeStores, readStore, replaceStore, subscribeStore, type Store } from './progress';

export interface CloudState {
  /** off : pas de compte ; missing : script 009 pas encore exécuté. */
  status: 'off' | 'busy' | 'ok' | 'error' | 'missing';
  message?: string;
}

let cloud: CloudState = { status: 'off' };
const subs = new Set<() => void>();
function set(next: CloudState) { cloud = next; subs.forEach(f => f()); }
export function useCloud(): CloudState {
  return useSyncExternalStore(f => { subs.add(f); return () => { subs.delete(f); }; }, () => cloud);
}

let user: User | null = null;
let pull = true;
let running = false;
let again = false;
let timer: ReturnType<typeof setTimeout> | null = null;
let lastPull = 0;
let lastSent = '';

/** Ce qui part dans le compte : ni le compte lui-même, ni le dernier parcours ouvert (propre à l'appareil). */
const payload = (s: Store) => JSON.stringify({ lessons: s.lessons, ...(s.name ? { name: s.name } : {}), ...(s.resetAt ? { resetAt: s.resetAt } : {}) });

async function run() {
  if (running) { again = true; return; }
  running = true;
  try {
    do {
      again = false;
      const u = user;
      if (!u) break;
      set({ status: 'busy' });
      if (pull) {
        pull = false;
        const local = getStore();
        const mine: Store = local.owner && local.owner !== u.id ? { lessons: {} } : local;   // un autre compte avant celui-ci
        const { data, error } = await sb().from('initiation_progress').select('data').eq('user_id', u.id).maybeSingle();
        check(error);
        const remote = data ? readStore(data.data) : null;
        lastSent = remote ? payload(remote) : '';
        const merged = remote ? mergeStores(mine, remote) : mine;
        replaceStore({ ...merged, ...(local.lastParcours ? { lastParcours: local.lastParcours } : {}), owner: u.id });
        lastPull = Date.now();
      }
      const now = getStore();
      const body = payload(now);
      if (now.owner === u.id && body !== lastSent) {
        const { error } = await sb().from('initiation_progress')
          .upsert({ user_id: u.id, data: JSON.parse(body), updated_at: new Date().toISOString() });
        check(error);
        lastSent = body;
      }
      set({ status: 'ok' });
    } while (again);
  } catch (e) {
    pull = true;   // on refera une fusion complète au prochain essai
    set({ status: e instanceof NotInstalled ? 'missing' : 'error', message: messageOf(e) });
  } finally {
    running = false;
  }
}

function schedule(ms: number) {
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => { timer = null; void run(); }, ms);
}

/** Avant de se déconnecter : on envoie ce qui reste (sans bloquer si ça échoue). */
export async function flushCloud() {
  if (!user || cloud.status === 'missing') return;
  if (timer) { clearTimeout(timer); timer = null; }
  await run().catch(() => undefined);
}

export function retryCloud() { pull = true; schedule(0); }

let started = false;
export function startCloud() {
  if (started) return;
  started = true;
  onUser(u => {
    user = u;
    if (!u) {
      // Déconnecté : la progression appartient au compte, elle quitte l'appareil.
      if (getStore().owner) replaceStore({ lessons: {} });
      lastSent = '';
      set({ status: 'off' });
      return;
    }
    pull = true;
    schedule(0);
  });
  subscribeStore(() => {
    if (user && getStore().owner === user.id && payload(getStore()) !== lastSent) schedule(1500);
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && user && Date.now() - lastPull > 30_000) { pull = true; schedule(0); }
  });
}
