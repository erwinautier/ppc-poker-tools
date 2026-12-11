/**
 * Se faire offrir une conso (019) : choisir qui invite, et répondre à une demande.
 * La conso reste sur l'ardoise de celui qui a bu tant que l'autre n'a pas accepté.
 */
import { useEffect, useState } from 'react';
import { bar } from '../lib/club';
import { useBar } from '../lib/barContext';
import { key } from '../lib/accounts';
import { messageOf } from '../lib/api';
import * as b from '../lib/bar';
import type { BarData, Offer } from '../lib/bar';
import * as f from '../lib/format';
import { Empty, Modal, useAction, useToast } from './ui';

/** « aujourd'hui à 21 h 30 », « hier à… », « demain à… », « le 12 déc. à… ». */
export function takenAt(iso: string): string {
  const day = (ms: number) => new Date(ms).toDateString();
  const t = Date.parse(iso), now = Date.now(), D = 86_400_000;
  const when = day(t) === day(now) ? 'aujourd\'hui' : day(t) === day(now - D) ? 'hier' : day(t) === day(now + D) ? 'demain' : `le ${f.shortDate(iso)}`;
  return `${when} à ${f.time(iso)}`;
}

/** Choisir l'adhérent qui invite : ceux qui ont l'application, et une recherche. */
export function OfferPicker({ d, title, text, onPick, onClose }: { d: BarData; title: string; text: React.ReactNode; onPick: (p: { id: string; name: string }) => void | Promise<void>; onClose: () => void }) {
  const [search, setSearch] = useState('');
  const people = (d.offers?.people ?? []).filter(p => key(p.name).includes(key(search))).sort((x, y) => x.name.localeCompare(y.name, 'fr'));
  return (
    <Modal title={title} onClose={onClose}>
      <div className="stack">
        <p className="muted">{text}</p>
        <input placeholder="Chercher un nom" aria-label="Chercher un nom" value={search} onChange={e => setSearch(e.target.value)} />
        {people.length === 0 ? <Empty title={search ? 'Personne à ce nom' : 'Personne d\'autre n\'a l\'application'} /> : (
          <div className="picks" style={{ maxHeight: '42dvh' }}>
            {people.map(p => <button key={p.id} type="button" className="pick" onClick={() => void onPick(p)}>{p.name}</button>)}
          </div>
        )}
        <p className="muted" style={{ fontSize: '.8rem' }}>Seuls les adhérents qui ont l'application peuvent recevoir la demande.</p>
      </div>
    </Modal>
  );
}

/** Demander à quelqu'un d'offrir une conso déjà notée. */
export function AskOffer({ d, line, reload, onClose }: { d: BarData; line: b.BarLine; reload: () => Promise<void>; onClose: () => void }) {
  const [run] = useAction();
  return (
    <OfferPicker d={d} title="Qui t'invite ?" onClose={onClose}
      text={<>{line.label}{line.guest && ' (invité)'}, {b.money(line.price)}, prise {takenAt(line.created_at)}. La personne choisie reçoit la demande : si elle accepte, la conso passe sur son ardoise. D'ici là, elle reste sur la tienne.</>}
      onPick={p => void run(async () => { await bar.offerAsk(line.id, p.id); await reload(); onClose(); }, `Demande envoyée à ${p.name}.`)} />
  );
}

/** Accepter ou refuser ; si l'ardoise ne le permet pas, proposer de payer tout de suite. */
function useAnswer(reload: () => Promise<void>) {
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const [payNow, setPayNow] = useState<{ id: string; why: string } | null>(null);
  const answer = async (o: Offer, ok: boolean, paid = false) => {
    if (busy) return;
    setBusy(o.id);
    try {
      await bar.offerAnswer(o.id, ok, paid);
      setPayNow(null);
      await reload();
      toast(ok ? `Tu offres ${o.label} à ${o.from}${paid ? ', payée en espèces' : ', sur ton ardoise'}.` : `Demande refusée : la conso reste à ${o.from}.`);
    } catch (e) {
      const m = messageOf(e);
      if (ok && !paid && b.needsPayNow(m)) setPayNow({ id: o.id, why: m });
      else { toast(m, 'error'); await reload(); }
    } finally {
      setBusy(null);
    }
  };
  return { answer, busy, payNow };
}

/** Les demandes reçues, avec Refuser et Offrir. */
export function Received({ list, reload }: { list: Offer[]; reload: () => Promise<void> }) {
  const { answer, busy, payNow } = useAnswer(reload);
  return (
    <div className="plist">
      {list.map(o => (
        <div key={o.id} className="prow">
          <span className="pname">
            <span aria-hidden="true">{o.emoji ? `${o.emoji} ` : ''}</span>{o.label}{o.guest && ' (invité)'} pour {o.from}
            <small>Prise {takenAt(o.taken_at)}</small>
            {payNow?.id === o.id && <small className="debt">{payNow.why}</small>}
          </span>
          <span className="acts">
            <b className="tnum">{b.money(o.price)}</b>
            <button className="btn sm" disabled={!!busy} onClick={() => void answer(o, false)}>Refuser</button>
            {payNow?.id === o.id
              ? <button className="btn primary sm" disabled={!!busy} onClick={() => void answer(o, true, true)}>Payé en espèces</button>
              : <button className="btn primary sm" disabled={!!busy} onClick={() => void answer(o, true)}>Offrir</button>}
          </span>
        </div>
      ))}
    </div>
  );
}

/** La demande d'offrir une conso : s'affiche dès que l'application est ouverte, une fois. */
export function OfferPrompt() {
  const { data: d, reload } = useBar();
  // Les demandes montrées dans la fenêtre (elles y restent pendant qu'on répond), et celles déjà fermées.
  const [open, setOpen] = useState<string[] | null>(null);
  const [closed, setClosed] = useState<string[]>([]);
  // Une proposition de régler l'ardoise, puis le rappel d'ardoise passent d'abord : une fenêtre à la fois.
  const reminder = !!d && ((d.slate.reminder?.seen_at === null && d.slate.open > 0) || b.giftsToShow(d).length > 0);
  const fresh = b.offersToShow(d).map(o => o.id).filter(id => !closed.includes(id)).join(',');
  useEffect(() => {
    if (!open && fresh && !reminder) setOpen(fresh.split(','));
  }, [open, fresh, reminder]);
  if (!d || !open) return null;
  const list = d.offers?.received.filter(o => open.includes(o.id)) ?? [];
  const close = async () => {
    setClosed(x => [...x, ...open]);
    setOpen(null);
    try { await bar.offerSeen(); } catch { /* hors ligne : elle reviendra à la prochaine ouverture */ }
    await reload();
  };
  const names = [...new Set(list.map(o => o.from))];
  const who = names.length > 1 ? `${names.slice(0, -1).join(', ')} et ${names.at(-1)} aimeraient que tu leur offres` : `${names[0]} aimerait que tu lui offres`;
  return (
    <Modal title={open.length > 1 ? 'Des consos à offrir ?' : 'Une conso à offrir ?'} small onClose={() => void close()}>
      <div className="stack">
        {list.length > 0 ? <>
          <p>{who} {list.length > 1 ? 'ces consos' : 'cette conso'}. Si tu acceptes, {list.length > 1 ? 'elles passent' : 'elle passe'} sur ton ardoise.</p>
          <Received list={list} reload={reload} />
          <p className="muted" style={{ fontSize: '.8rem' }}>Sans réponse sous {b.OFFER_HOURS} heures, la demande expire et la conso reste à celui qui l'a prise. Tu la retrouves dans la Buvette.</p>
        </> : <p>C'est réglé, merci !</p>}
        <div className="row end"><button className="btn" onClick={() => void close()}>{list.length ? 'Plus tard' : 'Fermer'}</button></div>
      </div>
    </Modal>
  );
}
