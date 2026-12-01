/**
 * PPC · Accès réservé aux adhérents (commun à la suite).
 *
 * Sans compte validé par le club, seuls l'Académie (parcours Initiation) et la page
 * « Rejoindre le club » sont ouverts ; tout le reste affiche un cadenas. Exceptions
 * gérées par chaque app : agenda, horloge grand écran et tablette du comptoir (Le Club),
 * page d'un tournoi (liens de « Rejoindre »), main partagée par lien (Carnet).
 *
 * Adhérent = compte dont la fiche existe au club (fonction club_account_status du
 * script 002 : « ok »). La réponse est mémorisée par compte dans ce navigateur
 * (« ppc-acces »), pour les pages sans client Supabase (accueil, calculateur) et
 * quand la session est à rafraîchir. Les apps qui ont un client la tiennent à jour.
 *
 * C'est une porte d'entrée, pas un coffre : les données du club restent protégées
 * par la base (RLS) ; ce verrou empêche d'utiliser les outils sans être adhérent.
 */

const AUTH_KEY = 'ppc-auth';      // session Supabase commune à toute la suite
const KEY = 'ppc-acces';          // { uid, status } : dernière réponse connue pour ce compte
const RETURN_KEY = 'ppc-retour';  // page à rouvrir après la connexion (le temps de l'onglet)

// Projet Supabase de la suite (la clé « anon » est publique).
const SUPABASE_URL = 'https://kbkxzvsgusakjgmnbbmx.supabase.co';
const SUPABASE_ANON_KEY =
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Imtia3h6dnNndXNha2pnbW5iYm14Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODExNzI2ODgsImV4cCI6MjA5Njc0ODY4OH0.Wwp7pgRNQVi1bQ94Fogk_GwYbfNratRpus4pUjzkzAo';

function read(store, key) {
  try { return store.getItem(key); } catch { return null; }
}
function json(store, key) {
  try { return JSON.parse(read(store, key) || 'null'); } catch { return null; }
}

/** La session de cet appareil : compte, jeton, et s'il est encore valable. */
function session() {
  const s = json(localStorage, AUTH_KEY);
  const uid = s?.user?.id;
  if (!uid) return null;
  const fresh = !!s.access_token && (!s.expires_at || s.expires_at * 1000 > Date.now() + 10_000);
  return { uid, email: s.user.email ?? '', token: s.access_token, fresh };
}

let failed = false;   // la dernière vérification n'a pas abouti (hors ligne…)
const subs = new Set();
const emit = () => subs.forEach(f => f());

/**
 * member : adhérent ; pending / refused : compte connecté, pas (ou plus) validé ;
 * visitor : pas connecté ; checking : connecté, réponse en route ;
 * unknown : connecté, mais impossible de vérifier pour l'instant (session à rafraîchir, hors ligne).
 */
export function getAccess() {
  const s = session();
  if (!s) return 'visitor';
  const c = json(localStorage, KEY);
  if (c && c.uid === s.uid) return c.status === 'ok' ? 'member' : c.status === 'refused' ? 'refused' : 'pending';
  return s.fresh && !failed ? 'checking' : 'unknown';
}

/** Adresse du compte connecté (pour le dire sur l'écran du cadenas). */
export const accessEmail = () => session()?.email ?? '';

export function subscribeAccess(fn) {
  subs.add(fn);
  return () => { subs.delete(fn); };
}

/** Réponse connue pour un compte (« ok », « pending », « refused »…), donnée par une app. */
export function rememberAccess(uid, status) {
  if (!uid || typeof status !== 'string') return;
  const before = getAccess();
  try { localStorage.setItem(KEY, JSON.stringify({ uid, status })); } catch { /* stockage bloqué */ }
  failed = false;
  if (getAccess() !== before) emit();
}

/** Demande au serveur si le compte connecté est validé. Sans réponse sûre, garde ce que l'on savait. */
export async function refreshAccess() {
  const s = session();
  if (!s || !s.fresh) return getAccess();
  try {
    const r = await fetch(`${SUPABASE_URL}/rest/v1/rpc/club_account_status`, {
      method: 'POST',
      headers: { apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${s.token}`, 'Content-Type': 'application/json' },
      body: '{}',
    });
    if (!r.ok) throw new Error(String(r.status));
    const status = await r.json();
    if (typeof status !== 'string') throw new Error('réponse inattendue');
    rememberAccess(s.uid, status);
  } catch {
    const before = getAccess();
    failed = true;
    if (getAccess() !== before) emit();
  }
  return getAccess();
}

// Connexion ou déconnexion dans un autre onglet.
window.addEventListener('storage', e => { if (e.key === AUTH_KEY || e.key === KEY) { failed = false; emit(); } });

// ── Connexion, puis retour à la page de départ ──────────────────────────────

/** Mène à la page Connexion du Club ; une fois adhérent connecté, on revient ici (ou à « then »). */
export function goLogin(then = location.href) {
  try { sessionStorage.setItem(RETURN_KEY, then); } catch { /* sans retour */ }
  location.href = '/club/#/compte';
}

/** La page à rouvrir après la connexion (même site seulement), une seule fois. */
export function takeReturn() {
  const url = read(sessionStorage, RETURN_KEY);
  if (!url) return null;
  try { sessionStorage.removeItem(RETURN_KEY); } catch { /* rien */ }
  try {
    const u = new URL(url, location.href);
    return u.origin === location.origin ? u.href : null;
  } catch { return null; }
}

// ── L'écran du cadenas ──────────────────────────────────────────────────────

const STYLE = `
.ppc-lock { min-height: 100dvh; display: grid; place-items: center; padding: 24px 16px; box-sizing: border-box;
  background: var(--bg, #081A2B); color: var(--text, #F4EFE6); font-family: inherit; }
.ppc-lock.inline { min-height: 0; background: transparent; padding: 32px 0; }
.ppc-lock-card { width: 100%; max-width: 440px; text-align: center; display: flex; flex-direction: column; gap: 14px;
  background: var(--surface, #0F2740); border: 1px solid var(--border, rgba(255,255,255,.12)); border-radius: 18px; padding: 28px 22px; }
.ppc-lock-ico { width: 56px; height: 56px; margin: 0 auto; border-radius: 50%; display: grid; place-items: center;
  background: color-mix(in srgb, var(--accent, #C9A961) 16%, transparent); color: var(--accent, #C9A961); }
.ppc-lock h1 { margin: 0; font-size: 1.35rem; line-height: 1.25; }
.ppc-lock p { margin: 0; color: var(--text-muted, #A9B5C3); line-height: 1.5; font-size: .95rem; }
.ppc-lock-actions { display: flex; flex-direction: column; gap: 10px; margin-top: 4px; }
.ppc-lock-btn { display: block; padding: 12px 16px; border-radius: 12px; font-weight: 700; text-decoration: none; cursor: pointer;
  border: 1px solid var(--border, rgba(255,255,255,.18)); background: transparent; color: var(--text, #F4EFE6); font: inherit; font-weight: 700; }
.ppc-lock-btn.primary { background: var(--primary, var(--accent, #C9A961)); border-color: var(--primary, var(--accent, #C9A961)); color: var(--on-primary, #081A2B); }
.ppc-lock-links { font-size: .9rem; color: var(--text-muted, #A9B5C3); }
.ppc-lock-links a { color: var(--accent, #C9A961); }
`;
const PADLOCK = '<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>';

function addStyle() {
  if (document.getElementById('ppc-lock-style')) return;
  const s = document.createElement('style');
  s.id = 'ppc-lock-style';
  s.textContent = STYLE;
  document.head.appendChild(s);
}
const esc = t => String(t).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

/**
 * Écran « Réservé aux adhérents » dans el ; what : ce qui est réservé (« Le calculateur d'équité »…).
 * opts.level : l'état connu de l'app (sinon celui mémorisé) ; opts.inline : dans la page d'une app.
 */
export function mountLock(el, what = 'Cet outil', opts = {}) {
  addStyle();
  const level = opts.level ?? getAccess();
  const email = accessEmail();
  const text = {
    checking: 'Vérification de ton compte…',
    pending: `Ton compte${email ? ` (${esc(email)})` : ''} attend la validation du bureau. Tu auras accès à tous les outils du club dès qu'il sera validé.`,
    refused: `Ton compte${email ? ` (${esc(email)})` : ''} n'est pas validé par le club. Pour toute question, écris au bureau.`,
    unknown: 'Impossible de vérifier ton compte pour l\'instant. Passe par Le Club pour rafraîchir ta connexion.',
    visitor: `${esc(what)} est réservé aux adhérents du Penthièvre Poker Club. Connecte-toi avec ton compte du club.`,
  }[level] ?? '';
  const login = level === 'pending' || level === 'refused'
    ? '<a class="ppc-lock-btn primary" href="/club/#/compte">Voir mon compte</a>'
    : level === 'checking' ? '' : `<button type="button" class="ppc-lock-btn primary" data-ppc-login>${level === 'unknown' ? 'Vérifier mon accès' : 'Se connecter'}</button>`;
  el.innerHTML = `
    <div class="ppc-lock${opts.inline ? ' inline' : ''}"${opts.inline ? '' : ' role="main"'}>
      <div class="ppc-lock-card">
        <div class="ppc-lock-ico">${PADLOCK}</div>
        <h1>${level === 'checking' ? 'Un instant…' : 'Réservé aux adhérents'}</h1>
        <p>${text}</p>
        <div class="ppc-lock-actions">
          ${login}
          ${level === 'visitor' ? '<a class="ppc-lock-btn" href="/rejoindre/">Rejoindre le club</a>' : ''}
        </div>
        <div class="ppc-lock-links"><a href="/">Accueil</a> · <a href="/club/#/agenda">Agenda du club</a> · <a href="/initiation/">Académie (Initiation, ouverte à tous)</a></div>
      </div>
    </div>`;
  el.querySelector('[data-ppc-login]')?.addEventListener('click', () => goLogin());
}

/**
 * Pour une app entièrement réservée : la lance si l'on est adhérent, sinon affiche le cadenas
 * et la lance dès que l'accès est confirmé. Si l'accès se perd (déconnexion), on recharge.
 */
export function gate(el, start, what) {
  let started = false;
  const render = () => {
    const level = getAccess();
    if (level === 'member') {
      if (!started) { started = true; el.innerHTML = ''; start(); }
      return;
    }
    if (started) { location.reload(); return; }
    mountLock(el, what);
  };
  subscribeAccess(render);
  render();
  void refreshAccess();
}
