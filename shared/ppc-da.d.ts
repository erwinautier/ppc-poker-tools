/** Types de ppc-da.js (logo du club et repère administrateur, communs à la suite). */

/** Nom du fichier logo (jeton rond bleu nuit et or), dans le dossier public de chaque app. */
export function logoFile(): string;
/** Un administrateur du club est connecté sur cet appareil (rôle « admin » d'une fiche du Club). */
export function isDAAdmin(): boolean;
/** Réponse connue : id du compte connecté s'il est administrateur du club, sinon null. */
export function setDAAdmin(userId: string | null): void;
/** Demande au serveur si le compte connecté est administrateur ; sans réponse sûre, ne change rien. */
export function checkDAAdmin(): Promise<void>;
