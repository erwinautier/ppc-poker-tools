/**
 * Rééquilibrage des tables, proposé d'office aux gestionnaires pendant un MTT :
 * dès qu'une table est à fermer, que la table finale peut se former ou que deux
 * tables ont deux joueurs d'écart, une fenêtre s'ouvre sur n'importe quel onglet.
 * « Plus tard » la referme jusqu'à la prochaine élimination ; un bandeau la rappelle.
 */
import { useState } from 'react';
import { api, useClub } from '../../lib/club';
import { participants, replay } from '../../lib/engine';
import { advise, breakTable, draw, layoutOf, tablesOf, type Advice, type Seat } from '../../lib/seating';
import * as f from '../../lib/format';
import type { Entry } from '../../lib/types';
import type { TabProps } from '../../pages/Tournament';
import { Icon, Modal, useAction } from '../ui';

type Todo = Exclude<Advice, { kind: 'unseated' }>;
interface Done { title: string; final: boolean; moves: { name: string; table: number; seat: number }[] }

/** Une même proposition, tant que personne d'autre n'est éliminé. */
const signature = (a: Todo, alive: number) => `${alive}:${a.kind}:${a.kind === 'break' ? a.table : a.kind === 'move' ? `${a.from}>${a.to}` : ''}`;

export function Rebalance({ b, reload, tab }: TabProps & { tab: string }) {
  const { t, entries, knockouts } = b;
  const { isStaff } = useClub();
  const [run, busy] = useAction();
  const [done, setDone] = useState<Done | null>(null);
  const store = `ppc-club-reequilibrage-${t.id}`;
  const [later, setLater] = useState<string | null>(() => { try { return sessionStorage.getItem(store); } catch { return null; } });

  const layout = layoutOf(t);
  const { alive, todo } = ((): { alive: Entry[]; todo: Todo | null } => {
    if (!isStaff || t.status !== 'running' || t.settings.format === 'hu' || layout.sng) return { alive: [], todo: null };
    const r = replay(participants(t, entries), knockouts, t.settings);
    const list = r.alive.map(p => p.entry);
    return { alive: list, todo: r.done ? null : advise(list, layout).find((a): a is Todo => a.kind !== 'unseated') ?? null };
  })();
  const id = todo ? signature(todo, alive.length) : null;
  const tables = tablesOf(alive);
  const players = (no: number) => tables.find(x => x.no === no)?.players ?? [];

  const putOff = () => {
    setLater(id);
    try { if (id) sessionStorage.setItem(store, id); } catch { /* navigation privée : le bandeau suffit */ }
  };
  const save = (seats: Seat[], title: string, final = false) => run(async () => {
    await api.rpc('club_save_seats', { p_tournament: t.id, p_seats: seats });
    setDone({
      title, final,
      moves: seats.map(s => ({ name: alive.find(e => e.id === s.entry_id)?.name ?? '', table: s.table_no ?? 0, seat: s.seat_no ?? 0 }))
        .sort((x, y) => x.table - y.table || x.seat - y.seat),
    });
    await reload();
  });

  // Après coup : qui va où, à annoncer à la salle.
  if (done) {
    return (
      <Modal title={done.title} onClose={() => setDone(null)}>
        <div className="stack">
          <p className="muted">{done.final ? 'Les places de la table finale, à annoncer :' : done.moves.length > 1 ? 'Les joueurs changent de table, à annoncer :' : 'À annoncer :'}</p>
          <div className="plist">
            {done.moves.map(m => (
              <div className="prow" key={`${m.table}-${m.seat}-${m.name}`}>
                {done.final && <span className="idx">{m.seat}</span>}
                <span className="pname">{m.name}</span>
                {!done.final && <span className="tag open">Table {m.table}, place {m.seat}</span>}
              </div>
            ))}
          </div>
          <div className="row end"><button className="btn primary" onClick={() => setDone(null)}><Icon name="check" />C'est annoncé</button></div>
        </div>
      </Modal>
    );
  }
  if (!todo || !id) return null;

  const what = todo.kind === 'final' ? `table finale à former (${f.plural(alive.length, 'joueur')})`
    : todo.kind === 'break' ? `table ${todo.table} à fermer`
    : `un joueur de la table ${todo.from} va en table ${todo.to}`;
  if (later === id) {
    // Sur l'onglet Tables, les mêmes propositions sont déjà affichées.
    if (tab === 'tables') return null;
    return (
      <div className="card warn row between no-print" style={{ marginBottom: 14 }}>
        <span><b>Rééquilibrage à faire</b> : {what}.</span>
        <button className="btn primary sm" onClick={() => setLater(null)}>Voir</button>
      </div>
    );
  }

  const title = todo.kind === 'final' ? 'Table finale' : todo.kind === 'break' ? `Fermer la table ${todo.table}` : 'Tables à rééquilibrer';
  return (
    <Modal title={title} onClose={putOff} wide={todo.kind === 'move'}>
      <div className="stack">
        <div className="card warn rebal">
          <Icon name="swap" />
          {todo.kind === 'final' && <p>Il reste <b>{f.plural(alive.length, 'joueur')}</b> : une seule table suffit{layout.final !== layout.size ? ` (table finale à ${layout.final})` : ''}. Le tirage au sort donne à chacun sa place.</p>}
          {todo.kind === 'break' && <p>Il reste <b>{f.plural(alive.length, 'joueur')}</b> : une table de moins suffit. Les {f.plural(players(todo.table).length, 'joueur')} de la table {todo.table} sont répartis au hasard aux places libres des autres tables.</p>}
          {todo.kind === 'move' && <p>La table {todo.from} a <b>{f.plural(players(todo.from).length, 'joueur')}</b>, la table {todo.to} en a <b>{players(todo.to).length}</b>. Un joueur de la table {todo.from} va en <b>table {todo.to}, place {todo.seat}</b>. En général, celui qui prend la prochaine grosse blinde.</p>}
        </div>
        {todo.kind === 'break' && <p className="muted">{players(todo.table).map(p => p.name).join(', ')}.</p>}
        {todo.kind === 'move' && (
          <>
            <p className="muted" style={{ fontWeight: 700 }}>Qui quitte la table {todo.from} ?</p>
            <div className="picks">
              {players(todo.from).map(p => (
                <button key={p.id} className="pick" disabled={busy} onClick={() => void save([{ entry_id: p.id, table_no: todo.to, seat_no: todo.seat }], 'Changement de table')}>
                  {p.name}<small>place {p.seat_no}</small>
                </button>
              ))}
            </div>
          </>
        )}
        <div className="row between">
          <a className="btn ghost" href={`#/t/${t.id}/tables`} onClick={putOff}>Voir les tables</a>
          <div className="row">
            <button className="btn" onClick={putOff}>Plus tard</button>
            {todo.kind === 'final' && <button className="btn primary" disabled={busy} onClick={() => void save(draw(alive.map(e => e.id), layout), 'Table finale', true)}><Icon name="dice" />Tirer la table finale</button>}
            {todo.kind === 'break' && <button className="btn primary" disabled={busy} onClick={() => {
              const moves = breakTable(alive, todo.table, layout);
              if (moves) void save(moves, `Table ${todo.table} fermée`);
            }}>Fermer et répartir</button>}
          </div>
        </div>
      </div>
    </Modal>
  );
}
