/** Parcours « Connaître le règlement » : 4 niveaux, 12 séries de 8 situations, d'après le ROPTA. */
import type { Niveau, Serie } from './types';
import { N1 } from './n1';
import { N2 } from './n2';
import { N3 } from './n3';
import { N4 } from './n4';

export type { Niveau, RuleQuestion, Serie } from './types';
export { ARTICLES, ROPTA_VERSION, articleLabel } from './articles';

export const NIVEAUX: Niveau[] = [
  { id: 1, title: 'Le joueur', sub: 'Les règles que tout joueur de tournoi doit connaître' },
  { id: 2, title: 'Le joueur averti', sub: 'Les subtilités des mises, du tour de parole et de la donne' },
  { id: 3, title: 'L’arbitre de table', sub: 'Tapis courts, mises insuffisantes, erreurs de donne' },
  { id: 4, title: 'Le directeur de tournoi', sub: 'Bouton, tables, bulle, jetons et sanctions' },
];

export const SERIES: Serie[] = [...N1, ...N2, ...N3, ...N4];

export function serieById(id: number): Serie | undefined { return SERIES.find(s => s.id === id); }
export function seriesOf(niveau: number): Serie[] { return SERIES.filter(s => s.niveau === niveau); }
export function niveauOf(s: Serie): Niveau { return NIVEAUX.find(n => n.id === s.niveau)!; }
