/** Types de ppc-acces.js (accès réservé aux adhérents, commun à la suite). */

/**
 * member : adhérent ; pending / refused : compte connecté, pas (ou plus) validé ;
 * visitor : pas connecté ; checking : connecté, réponse en route ;
 * unknown : connecté, mais impossible de vérifier pour l'instant.
 */
export type Access = 'member' | 'pending' | 'refused' | 'visitor' | 'checking' | 'unknown';

export function getAccess(): Access;
export function accessEmail(): string;
export function subscribeAccess(fn: () => void): () => void;
/** Réponse connue pour un compte (« ok », « pending », « refused »…), donnée par une app. */
export function rememberAccess(uid: string, status: string): void;
/** Demande au serveur si le compte connecté est validé ; sans réponse sûre, garde ce que l'on savait. */
export function refreshAccess(): Promise<Access>;
/** Mène à la page Connexion du Club, puis revient ici (ou à « then ») une fois connecté. */
export function goLogin(then?: string): void;
/** La page à rouvrir après la connexion (même site seulement), une seule fois. */
export function takeReturn(): string | null;
/** Écran « Réservé aux adhérents » dans el ; level : l'état connu de l'app ; inline : dans la page d'une app. */
export function mountLock(el: HTMLElement, what?: string, opts?: { level?: Access; inline?: boolean }): void;
/** Lance l'app si l'on est adhérent ; sinon cadenas, puis lancement dès que l'accès est confirmé. */
export function gate(el: HTMLElement, start: () => void, what?: string): void;
