/**
 * PPC · Logo du club et repère « administrateur », communs à toute la suite Poker Tools.
 *
 * La charte graphique est unique (« Bleu nuit & or », voir ppc-da.css) : il n'y a
 * plus de choix de direction artistique. Ce module donne :
 *
 *   - logoFile() : le fichier du jeton rond du club, présent dans le dossier
 *     public de chaque app ;
 *   - le repère « administrateur du club sur cet appareil » (localStorage
 *     « ppc-da-admin », nom historique conservé). La page Rejoindre s'en sert pour
 *     afficher « Modifier la page ». Les apps où l'on se connecte (Club, Range
 *     Editor, Trainer) le mettent à jour (setDAAdmin) ; chaque page qui charge ce
 *     module le revérifie auprès du serveur (checkDAAdmin).
 *     C'est un confort d'affichage, pas une protection : seule la base décide.
 *
 * Fichier en JavaScript pour que les pages sans build (accueil) l'utilisent
 * tel quel ; ses types sont dans ppc-da.d.ts.
 */

const LOGO = 'logo-ppc-nuit.png';
const ADMIN_KEY = 'ppc-da-admin';   // compte administrateur de cet appareil, posé par Le Club
const AUTH_KEY = 'ppc-auth';        // session Supabase commune à toute la suite

/** Nom du fichier logo (jeton rond), à préfixer par le dossier public de l'app. */
export function logoFile() {
  return LOGO;
}

function read(key) {
  try { return localStorage.getItem(key); } catch { return null; }
}
function write(key, value) {
  try {
    if (value) localStorage.setItem(key, value); else localStorage.removeItem(key);
  } catch { /* navigation privée : le réglage vaut pour la page */ }
}

/** Un administrateur du club est connecté sur cet appareil (d'après Le Club). */
export function isDAAdmin() {
  const id = read(ADMIN_KEY), session = read(AUTH_KEY);
  return !!id && !!session && session.includes(id);
}

/** Réponse connue : id du compte connecté s'il est administrateur du club, sinon null. */
export function setDAAdmin(userId) {
  if (read(ADMIN_KEY) !== (userId || null)) write(ADMIN_KEY, userId);
}

// Projet Supabase de la suite : mêmes valeurs que les clients des apps (la clé « anon » est publique).
const SUPABASE_URL = 'https://kbkxzvsgusakjgmnbbmx.supabase.co';
const SUPABASE_ANON_KEY =
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Imtia3h6dnNndXNha2pnbW5iYm14Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODExNzI2ODgsImV4cCI6MjA5Njc0ODY4OH0.Wwp7pgRNQVi1bQ94Fogk_GwYbfNratRpus4pUjzkzAo';

/**
 * Demande au serveur si le compte connecté est administrateur du club (fonction
 * club_is_admin du Club). Sans session : plus d'administrateur. Session expirée,
 * hors ligne, réponse inattendue : on garde ce que l'on savait.
 */
export async function checkDAAdmin() {
  let session = null;
  try { session = JSON.parse(read(AUTH_KEY) || 'null'); } catch { /* session illisible */ }
  const id = session?.user?.id, token = session?.access_token;
  if (!id || !token) { if (read(ADMIN_KEY)) setDAAdmin(null); return; }
  if (session.expires_at && session.expires_at * 1000 < Date.now() + 10_000) return;
  try {
    const r = await fetch(`${SUPABASE_URL}/rest/v1/rpc/club_is_admin`, {
      method: 'POST',
      headers: { apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: '{}',
    });
    if (!r.ok) return;
    const admin = await r.json();
    if (typeof admin === 'boolean') setDAAdmin(admin ? id : null);
  } catch { /* hors ligne */ }
}

// Ancien choix de DA (Vice City / Bleu nuit) : plus utilisé, on fait le ménage.
write('ppc-da', null);

// Démarrage : on revérifie le repère administrateur.
void checkDAAdmin();
