/** Mon carnet : le tournoi en cours, le gros bouton « Noter une main », les mains par soirée. */
import { useState } from 'react';
import { CardRow } from '../components/Cards';
import { ContextEditor, CtxBar } from '../components/ContextEditor';
import { Icon } from '../components/ui';
import { positions } from '../lib/engine';
import { bbs, dayLabel, timeLabel } from '../lib/format';
import { blindsText, heroCards, type Hand } from '../lib/hand';
import { useLiveCtx, useUser } from '../lib/session';
import { MAX_HANDS, counted, isFull, setCtx, useCarnet } from '../lib/store';
import { unsaved, useBackup } from '../lib/sync';
import { CarnetFullCard } from './Express';

export function HandRow({ h }: { h: Hand }) {
  const stack = h.seats[h.hero]?.stack ?? 0;
  return (
    <a className="handrow" href={`#/main/${h.id}`}>
      <CardRow cards={heroCards(h)} size="sm" slots={2} />
      <span className="handrow-main">
        <b>{positions(h.seats.length)[h.hero]} · {bbs(stack, h.ctx.blinds.bb)}</b>
        <small>{timeLabel(h.date)} · {blindsText(h.ctx.blinds)}{h.note ? ` · ${h.note}` : ''}</small>
      </span>
      <span className="handrow-tags">
        {h.published ? <span className="tag gold">Au vote</span> : h.complete ? <span className="tag ok">Rejouable</span> : <span className="tag">À compléter</span>}
        {h.tags.slice(0, 1).map(t => <span key={t} className="tag">{t}</span>)}
      </span>
    </a>
  );
}

/** Où en est la sauvegarde : une ligne sous le gros bouton, seulement si elle a quelque chose à dire. */
function BackupLine({ n }: { n: number }) {
  const user = useUser();
  const b = useBackup();
  const carnet = useCarnet();
  const left = unsaved(carnet);
  const count = <>{n} / {MAX_HANDS} mains</>;
  if (user === undefined) return null;
  if (!user) return <p className="muted backupline">{count} · sur cet appareil. <a href="#/compte">Connecte-toi</a> pour sauvegarder ton carnet.</p>;
  if (b.status === 'missing' || b.status === 'error') return <p className="muted backupline">{count} · <a href="#/compte">sauvegarde en attente</a></p>;
  if (b.refused > 0) return <p className="muted backupline">{count} · {b.refused} main{b.refused > 1 ? 's' : ''} pas sauvegardée{b.refused > 1 ? 's' : ''} : <a href="#/compte">pourquoi ?</a></p>;
  return <p className="muted backupline">{count} · {left > 0 || b.status === 'busy' ? 'sauvegarde…' : 'sauvegardé dans ton compte'}</p>;
}

export function Home() {
  useLiveCtx();
  const { hands, ctx } = useCarnet();
  const user = useUser();
  const [editing, setEditing] = useState(false);
  const full = isFull();

  // Une soirée = un jour et un tournoi.
  const groups: { key: string; title: string; sub: string; hands: Hand[] }[] = [];
  for (const h of hands) {
    const day = new Date(h.date).toDateString();
    const key = `${day}|${h.ctx.name}`;
    let g = groups.find(x => x.key === key);
    if (!g) { g = { key, title: dayLabel(h.date), sub: h.ctx.name || (h.ctx.kind === 'club' ? 'Tournoi du club' : 'Tournoi'), hands: [] }; groups.push(g); }
    g.hands.push(h);
  }

  return (
    <div className="stack">
      <div className="pagehead">
        <div>
          <h1>Mon carnet</h1>
          <p>Note un coup entre deux mains, complète-le au calme, puis partage-le.</p>
        </div>
      </div>
      <CtxBar ctx={ctx} onEdit={() => setEditing(true)} />
      {full ? <CarnetFullCard /> : <a className="btn primary big block" href="#/noter"><Icon name="pen" />Noter une main</a>}
      <BackupLine n={counted(hands)} />

      {hands.length === 0 ? (
        <div className="card empty">
          <b>Ton carnet est vide</b>
          <span>Une main notée reste dans ton carnet{user ? ', sauvegardé dans ton compte' : ', sur cet appareil'}. Tu la rejoues quand tu veux et tu choisis ce que tu partages.</span>
          <a href="#/club">Voir les mains soumises au vote du club</a>
        </div>
      ) : groups.map(g => (
        <section key={g.key} className="sec">
          <div className="sechead"><h2>{g.title}</h2><span className="muted">{g.sub} · {g.hands.length} main{g.hands.length > 1 ? 's' : ''}</span></div>
          <div className="list">{g.hands.map(h => <HandRow key={h.id} h={h} />)}</div>
        </section>
      ))}
      {editing && <ContextEditor ctx={ctx} onSave={setCtx} onClose={() => setEditing(false)} />}
    </div>
  );
}
