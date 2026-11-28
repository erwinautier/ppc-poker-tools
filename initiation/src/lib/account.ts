/**
 * Compte du club (le même que dans Le Club, le Carnet, le Range Editor et le Trainer :
 * même projet, même session). Il ne sert ici qu'à sauvegarder la progression
 * (script club-manager/supabase/009_sauvegarde_compte.sql).
 */
import { useEffect, useState, useSyncExternalStore } from 'react';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { getAccess, rememberAccess, subscribeAccess, type Access } from '../../../shared/ppc-acces.js';

export interface User { id: string; email: string }

const SUPABASE_URL = 'https://kbkxzvsgusakjgmnbbmx.supabase.co';
const SUPABASE_ANON_KEY =
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Imtia3h6dnNndXNha2pnbW5iYm14Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODExNzI2ODgsImV4cCI6MjA5Njc0ODY4OH0.Wwp7pgRNQVi1bQ94Fogk_GwYbfNratRpus4pUjzkzAo';

let client: SupabaseClient | null = null;
export const sb = () => (client ??= createClient(SUPABASE_URL, SUPABASE_ANON_KEY, { auth: { persistSession: true, storageKey: 'ppc-auth' } }));

const asUser = (u: { id: string; email?: string } | null | undefined): User | null => (u ? { id: u.id, email: u.email ?? '' } : null);

/** Le script 009 n'est pas encore exécuté. */
export class NotInstalled extends Error {}

export function check(error: { code?: string; message: string } | null) {
  if (!error) return;
  if (error.code === 'PGRST205' || error.code === '42P01') throw new NotInstalled(error.message);
  throw new Error(error.message);
}

export function messageOf(e: unknown): string {
  if (e instanceof NotInstalled) return 'La sauvegarde dans le compte n\'est pas encore installée : un administrateur doit exécuter le script 009_sauvegarde_compte.sql.';
  const raw = e instanceof Error ? e.message : String(e);
  if (/failed to fetch|networkerror|load failed/i.test(raw)) return 'Pas de connexion pour l\'instant.';
  if (/invalid login credentials/i.test(raw)) return 'Adresse ou mot de passe incorrect.';
  if (/email not confirmed/i.test(raw)) return 'Adresse non confirmée : ouvre le lien reçu par e-mail.';
  if (/for security purposes|rate limit/i.test(raw)) return 'Trop de demandes : patiente une minute avant de réessayer.';
  return raw;
}

// ── Qui est connecté ────────────────────────────────────────────────────────

let known: User | null | undefined;
const subs = new Set<(u: User | null) => void>();
let started = false;
function tell(u: User | null) {
  if (known !== undefined && (known?.id ?? null) === (u?.id ?? null)) return;
  known = u;
  subs.forEach(f => f(u));
}
function start() {
  if (started) return;
  started = true;
  void sb().auth.getSession().then(({ data }) => tell(asUser(data.session?.user))).catch(() => tell(null));
  sb().auth.onAuthStateChange((_e, session) => tell(asUser(session?.user)));
}

/** Prévenu à chaque changement de compte (connexion, déconnexion, autre onglet). */
export function onUser(f: (u: User | null) => void): () => void {
  start();
  subs.add(f);
  if (known !== undefined) f(known);
  return () => { subs.delete(f); };
}

/** undefined tant qu'on ne sait pas encore. */
export function useUser(): User | null | undefined {
  const [u, setU] = useState<User | null | undefined>(known);
  useEffect(() => onUser(setU), []);
  return u;
}

// ── Adhérent ou non : le parcours Exploration est réservé aux comptes validés ─

let asked: string | null = null;
/** Demande au serveur si le compte est validé (une fois par compte et par chargement). */
function askStatus(u: User) {
  if (asked === u.id) return;
  asked = u.id;
  void (async () => {
    const { data, error } = await sb().rpc('club_account_status');
    if (!error && typeof data === 'string') rememberAccess(u.id, data);
    else asked = null;
  })();
}

/** member, pending, refused, visitor… (voir shared/ppc-acces.js). */
export function useAccess(): Access {
  const user = useUser();
  const level = useSyncExternalStore(subscribeAccess, getAccess);
  useEffect(() => { if (user) askStatus(user); }, [user]);
  if (user === undefined) return 'checking';
  if (!user) return 'visitor';
  return level === 'visitor' ? 'checking' : level;
}

export async function signIn(email: string, password: string) {
  const { error } = await sb().auth.signInWithPassword({ email, password });
  check(error);
}
/** Cet appareil seulement, comme dans Le Club. */
export async function signOut() {
  const { error } = await sb().auth.signOut({ scope: 'local' });
  check(error);
}
