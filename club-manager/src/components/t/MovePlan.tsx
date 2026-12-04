/**
 * Rééquilibrage de deux tables : un joueur tiré au sort change de table, pour une
 * place libre tirée au sort. « Modifier » laisse choisir le joueur et la place
 * (souvent celui qui doit payer la prochaine grosse blinde).
 */
import { useState, type ReactNode } from 'react';
import { drawMove, freeSeats, seeded, tablesOf, type Layout, type Seat } from '../../lib/seating';
import * as f from '../../lib/format';
import type { Entry } from '../../lib/types';
import { Icon } from '../ui';

export function MovePlan({ tournament, alive, move, layout, busy, onSave, onLater, extra }: {
  tournament: string; alive: Entry[]; move: { from: number; to: number }; layout: Layout; busy: boolean;
  onSave: (seat: Seat) => void; onLater?: () => void; extra?: ReactNode;
}) {
  const [editing, setEditing] = useState(false);
  const [who, setWho] = useState<string | null>(null);
  const [place, setPlace] = useState<number | null>(null);

  const tables = tablesOf(alive);
  const from = tables.find(x => x.no === move.from)?.players ?? [];
  const to = tables.find(x => x.no === move.to);
  const seats = to ? freeSeats(to, layout.size) : [];
  // Même tirage sur tous les écrans de l'équipe, tant que ces deux tables ne changent pas.
  const seed = [tournament, move.from, move.to, ...from.map(p => p.id), ...(to?.players ?? []).map(p => p.id)].join(':');
  const drawn = drawMove(alive, move, layout, seeded(seed));
  if (!drawn) return null;

  const id = who && from.some(p => p.id === who) ? who : drawn.entry_id;
  const seat = place && seats.includes(place) ? place : drawn.seat_no!;
  const p = from.find(x => x.id === id)!;
  const changed = id !== drawn.entry_id || seat !== drawn.seat_no;
  const reset = () => { setWho(null); setPlace(null); setEditing(false); };

  return (
    <div className="stack">
      <div className="card warn rebal">
        <Icon name="swap" />
        <p>La table {move.from} a <b>{f.plural(from.length, 'joueur')}</b>, la table {move.to} en a <b>{to?.players.length ?? 0}</b> : un joueur de la table {move.from} change de table.</p>
      </div>
      <div className="moveplan" aria-live="polite">
        <small>{changed ? 'Ton choix' : 'Tiré au sort'}</small>
        <b className="who">{p.name}</b>
        <span className="route">
          <span>Table {move.from}, place {p.seat_no}</span>
          <Icon name="arrow" size={15} />
          <b>Table {move.to}, place {seat}</b>
        </span>
      </div>
      {editing && <>
        <p className="card note">Il peut être pertinent de déplacer le joueur qui doit payer la prochaine grosse blinde.</p>
        <p className="muted" style={{ fontWeight: 700 }}>Qui quitte la table {move.from} ?</p>
        <div className="picks">
          {from.map(x => (
            <button key={x.id} type="button" className={`pick ${x.id === id ? 'on' : ''}`} aria-pressed={x.id === id} onClick={() => setWho(x.id)}>
              {x.name}<small>place {x.seat_no}{x.id === drawn.entry_id ? ', tiré au sort' : ''}</small>
            </button>
          ))}
        </div>
        {seats.length > 1 && <>
          <p className="muted" style={{ fontWeight: 700 }}>Quelle place à la table {move.to} ?</p>
          <div className="row">
            {seats.map(s => (
              <button key={s} type="button" className={`btn sm ${s === seat ? 'primary' : ''}`} aria-pressed={s === seat} onClick={() => setPlace(s)}>Place {s}</button>
            ))}
          </div>
        </>}
      </>}
      <div className="row between">
        <span className="row">{extra}</span>
        <div className="row end">
          {editing ? <button type="button" className="btn" onClick={reset}><Icon name="dice" />Revenir au tirage</button>
            : <button type="button" className="btn" onClick={() => setEditing(true)}><Icon name="edit" />Modifier</button>}
          {onLater && <button type="button" className="btn" onClick={onLater}>Plus tard</button>}
          <button type="button" className="btn primary" disabled={busy} onClick={() => onSave({ entry_id: id, table_no: move.to, seat_no: seat })}><Icon name="check" />Valider</button>
        </div>
      </div>
    </div>
  );
}
