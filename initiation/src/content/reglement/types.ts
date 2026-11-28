/** Parcours « Connaître le règlement » : une situation, « que dit le règlement ? », la règle du ROPTA. */
import type { TableSpec } from '../types';

export interface RuleQuestion {
  /** La situation, racontée en une à trois phrases. */
  situation: string;
  /** La bonne réponse. */
  ok: string;
  /** Les mauvaises réponses (trois). Les choix sont mélangés à l'affichage. */
  ko: string[];
  /** La justification, affichée après la réponse. */
  why: string;
  /** La règle à retenir, en une ligne (fin de série, mémo PDF). */
  rule: string;
  /** Articles du ROPTA, par exemple « 9.6 ». */
  refs: string[];
  /** Table illustrée (qui est où), avec une légende facultative. */
  scene?: { table: TableSpec; note?: string };
}

export interface Niveau {
  id: number;
  title: string;
  sub: string;
}

export interface Serie {
  /** Identifiant de progression (201 à 212), rangé avec les leçons. */
  id: number;
  niveau: number;
  /** Numéro affiché : « 1.2 » (niveau 1, série 2). */
  code: string;
  title: string;
  questions: RuleQuestion[];
}
