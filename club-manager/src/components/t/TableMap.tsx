/**
 * Plan d'une table, vu de dessus : les places tournent dans le sens des aiguilles
 * d'une montre à partir de la gauche du croupier (le rack, en bas au milieu).
 * Montré au tirage des places, avant le lancement du tournoi.
 */
import type { Entry } from '../../lib/types';

const W = 520, H = 250, CX = W / 2, CY = H / 2;
/** Anneau des places, autour du tapis. */
const RX = 150, RY = 85, R = 15;

/** « Maël Kervran » → « Maël K. », 10 signes au plus. */
export function shortName(name: string): string {
  const [first, ...rest] = name.trim().split(/\s+/);
  const initial = rest.length ? ` ${rest[rest.length - 1][0]}.` : '';
  const full = `${first}${initial}`;
  return full.length <= 10 ? full : `${first.slice(0, 9)}…`;
}

/** Position de chaque place : le croupier occupe une place de plus, en bas au milieu. */
export function seatSpots(seats: number) {
  return Array.from({ length: seats }, (_, i) => {
    const a = (Math.PI / 2) + (2 * Math.PI * (i + 1)) / (seats + 1);
    const cos = Math.cos(a), sin = Math.sin(a);
    const x = CX + RX * cos, y = CY + RY * sin;
    // Nom sur le côté aux deux bouts de la table, sinon au-dessus ou en dessous.
    const side = Math.abs(cos) > 0.75;
    return {
      seat: i + 1, x, y,
      lx: side ? x + Math.sign(cos) * (R + 6) : x,
      ly: side ? y + 5 : sin < 0 ? y - R - 7 : y + R + 17,
      anchor: side ? (cos > 0 ? 'start' : 'end') : 'middle',
    } as const;
  });
}

export function TableMap({ title, seats, players, meId }: { title: string; seats: number; players: Entry[]; meId?: string }) {
  const bySeat = new Map(players.map(p => [p.seat_no, p]));
  const spots = seatSpots(seats);
  const label = `${title} : ${spots.map(s => `place ${s.seat}, ${bySeat.get(s.seat)?.name ?? 'libre'}`).join(' ; ')}`;
  return (
    <figure className="tablemap">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={label}>
        <ellipse className="rail" cx={CX} cy={CY} rx={RX - 22} ry={RY - 20} />
        <ellipse className="cloth" cx={CX} cy={CY} rx={RX - 32} ry={RY - 30} />
        <rect className="rack" x={CX - 22} y={CY + RY - 38} width={44} height={10} rx={3} />
        <text className="tabletitle ppc-title" x={CX} y={CY + 6} textAnchor="middle">{title}</text>
        {spots.map(s => {
          const p = bySeat.get(s.seat);
          const mine = !!p && !!meId && p.member_id === meId;
          return (
            <g key={s.seat} className={`spot ${p ? 'taken' : 'free'} ${mine ? 'me' : ''}`}>
              <circle cx={s.x} cy={s.y} r={R} />
              <text className="num" x={s.x} y={s.y + 5} textAnchor="middle">{s.seat}</text>
              {p && <text className="who" x={s.lx} y={s.ly} textAnchor={s.anchor}>{shortName(p.name)}</text>}
            </g>
          );
        })}
      </svg>
    </figure>
  );
}
