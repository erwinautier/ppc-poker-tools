/**
 * Page publique « Mentions légales » (hub/mentions-legales, servie à /mentions-legales) :
 * les informations de l'association, que les gestionnaires et administrateurs modifient dans Le Club.
 * Base : table club_legal_page et fonction club_save_legal (supabase/013_club_legal_page.sql).
 */
import defaults from '../../../hub/mentions-legales/defaults.json';

export interface LegalData {
  siege: string; rna: string; siren: string; telephone: string; email: string;
  directeur: string; responsable: string;
  /** Durées de conservation, une par ligne. */
  conservation: string[];
}
/** Ligne unique de club_legal_page (id = 1) ; absente tant que rien n'a été enregistré. */
export interface LegalPageRow { id: number; data: LegalData; updated_at: string; updated_by: string | null }

export const LEGAL_FIELDS = ['siege', 'rna', 'siren', 'telephone', 'email', 'directeur', 'responsable'] as const;
/** Mêmes limites que club_save_legal. */
export const LEGAL_LIMITS = { field: 200, lines: 20, line: 300 } as const;

/** Valeurs affichées par la page tant que personne n'a rien enregistré. */
export const DEFAULT_LEGAL: LegalData = defaults;

const trim = (s: string) => s.replace(/^[ \t\r\n]+|[ \t\r\n]+$/g, '');
const length = (s: string) => [...s].length;

/** Nettoie comme la base, et lève la même erreur qu'elle. */
export function cleanLegal(d: LegalData): LegalData {
  const out = {} as LegalData;
  for (const k of LEGAL_FIELDS) {
    const v = trim(d[k] ?? '');
    if (length(v) > LEGAL_LIMITS.field) throw new Error(`Texte trop long (200 caractères au plus) : ${k}.`);
    out[k] = v;
  }
  if (!out.siege || !out.directeur || !out.email) throw new Error('Le siège, le courriel et le directeur de la publication sont obligatoires.');
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(out.email)) throw new Error('Adresse de courriel invalide.');
  if (d.conservation.length > LEGAL_LIMITS.lines) throw new Error('Vingt lignes au plus pour les durées de conservation.');
  out.conservation = d.conservation.map(trim).map(l => {
    if (length(l) > LEGAL_LIMITS.line) throw new Error('Durée de conservation trop longue : 300 caractères au plus.');
    return l;
  }).filter(Boolean);
  return out;
}
