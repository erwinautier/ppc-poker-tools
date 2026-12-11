/**
 * Régler l'ardoise de quelqu'un (019) : un geste, à part du reste de la buvette.
 * Celui qui paie ne voit jamais l'ardoise de l'autre : l'autre accepte, et le montant passe
 * alors sur le compte de celui qui paie, qui le découvre à ce moment-là.
 */
import { useEffect, useState } from 'react';
import { bar } from '../lib/club';
import { useBar } from '../lib/barContext';
import { messageOf } from '../lib/api';
import * as b from '../lib/bar';
import type { BarData, GiftAsked, GiftReceived } from '../lib/bar';
import { Choice, Field, Icon, Modal, Switch, useAction, useToast } from './ui';
import { OfferPicker } from './BarOffers';

const first = (name: string) => name.split(' ')[0];
/** « de Bruno », « d'Enora » : l'élision devant une voyelle. */
const de = (name: string) => /^[aeiouyhàâäéèêëîïôöùûü]/i.test(name) ? `d'${name}` : `de ${name}`;
const CAPS = b.GIFT_CAPS.map(c => ({ value: c === null ? 'all' : String(c), label: c === null ? 'Toute son ardoise' : `${b.money(c)} au plus`, hint: c === null ? 'quel que soit le montant' : undefined }));

/** La carte de celui qui paie : proposer, et suivre ses propositions. */
export function GiftCard({ d, reload }: { d: BarData; reload: () => Promise<void> }) {
  const [open, setOpen] = useState(false);
  const [all, setAll] = useState(false);
  const [run, busy] = useAction();
  const asked = d.gifts?.asked ?? [];
  const shown = all ? asked : asked.slice(0, 4);
  return (
    <section className="card gift">
      <h2><Icon name="heart" />Régler l'ardoise de quelqu'un</h2>
      <p className="muted" style={{ margin: '6px 0 12px' }}>
        Un ami a une ardoise ? Propose-lui de la régler, avec un petit mot si tu veux. C'est lui qui accepte. Tu ne vois le montant
        qu'à ce moment-là : il passe alors sur ton compte, et tu le règles comme d'habitude.
      </p>
      <button className="btn primary" onClick={() => setOpen(true)}><Icon name="heart" />Faire un geste</button>
      {asked.length > 0 && (
        <div className="plist" style={{ marginTop: 12 }}>
          {shown.map(g => (
            <div key={g.id} className="prow">
              <span className="pname">{g.to}<small>{status(g)}{g.anonymous && ', discrètement'}</small></span>
              <span className="acts">
                {g.status === 'accepted' && g.amount !== null && <b className="tnum">{b.money(g.amount)}</b>}
                {g.status === 'pending' && <button className="btn ghost sm" disabled={busy} onClick={() => void run(async () => { await bar.giftCancel(g.id); await reload(); }, 'Proposition retirée.')}>Retirer</button>}
              </span>
            </div>
          ))}
        </div>
      )}
      {asked.length > 4 && <button className="btn ghost sm" style={{ marginTop: 8 }} onClick={() => setAll(!all)}>{all ? 'Réduire' : `Afficher les ${asked.length}`}</button>}
      {open && <GiftModal d={d} reload={reload} onClose={() => setOpen(false)} />}
    </section>
  );
}

function status(g: GiftAsked): string {
  switch (g.status) {
    case 'pending': return 'en attente de sa réponse';
    case 'accepted': return 'a accepté : passé sur ton compte';
    case 'refused': return 'non merci, cette fois';
    case 'expired': return 'sans réponse';
    default: return 'retirée';
  }
}

/** Choisir à qui faire plaisir, puis comment. */
function GiftModal({ d, reload, onClose }: { d: BarData; reload: () => Promise<void>; onClose: () => void }) {
  const [to, setTo] = useState<{ id: string; name: string } | null>(null);
  const [cap, setCap] = useState('all');
  const [anonymous, setAnonymous] = useState(false);
  const [note, setNote] = useState('');
  const [run, busy] = useAction();
  if (!to) {
    return <OfferPicker d={d} title="À qui fais-tu plaisir ?" onClose={onClose} onPick={setTo}
      text="Choisis l'adhérent dont tu veux régler l'ardoise. Il reçoit ta proposition dans l'application." />;
  }
  const send = () => void run(async () => {
    await bar.giftAsk(to.id, { cap: cap === 'all' ? null : Number(cap), anonymous, note });
    await reload();
    onClose();
  }, `Proposition envoyée à ${first(to.name)}. Sa réponse s'affichera ici.`);
  return (
    <Modal title={`L'ardoise ${de(first(to.name))}`} onClose={onClose}>
      <form className="stack" onSubmit={e => { e.preventDefault(); send(); }}>
        <p className="muted">{to.name} reçoit ta proposition et choisit de l'accepter. Tu ne vois le montant qu'à ce moment-là : il passe sur ton compte. Sans réponse sous {b.OFFER_HOURS} heures, elle expire.</p>
        <Choice label="Jusqu'à combien ?" value={cap} onChange={setCap} options={CAPS} />
        <Switch checked={anonymous} onChange={setAnonymous} label="Rester discret" hint={`${first(to.name)} verra « quelqu'un du club ». La trésorerie, elle, sait que c'est toi.`} />
        <Field label="Un petit mot (facultatif)" hint={`${note.length}/140`}>
          <textarea value={note} maxLength={140} placeholder="Pour ta belle soirée de jeudi !" onChange={e => setNote(e.target.value)} />
        </Field>
        <div className="row end">
          <button type="button" className="btn" onClick={() => setTo(null)}>Retour</button>
          <button className="btn primary" disabled={busy}><Icon name="heart" />Proposer</button>
        </div>
      </form>
    </Modal>
  );
}

/** Les propositions reçues : Non merci, ou Accepter. */
export function GiftsReceived({ list, reload, onDone }: { list: GiftReceived[]; reload: () => Promise<void>; onDone?: (ok: boolean) => void }) {
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const answer = async (g: GiftReceived, ok: boolean) => {
    if (busy) return;
    setBusy(g.id);
    try {
      const v = await bar.giftAnswer(g.id, ok);
      onDone?.(ok);
      await reload();
      const who = g.from ?? 'quelqu\'un du club';
      toast(!ok ? 'C\'est noté : rien ne change.' : v >= g.due ? `Ton ardoise est réglée, grâce à ${who} : ${b.money(v)}.` : `${b.money(v)} de ton ardoise réglés, grâce à ${who}.`);
    } catch (e) {
      toast(messageOf(e), 'error');
      await reload();
    } finally {
      setBusy(null);
    }
  };
  return (
    <div>
      {list.map(g => (
        <div key={g.id} className="giftrow">
          <b className="gifthead"><Icon name="heart" />{b.giftFrom(g)} aimerait régler ton ardoise</b>
          {g.note && <p className="giftnote">« {g.note} »</p>}
          <span className="muted">{g.amount < g.due ? <>Montant réglé : <b className="tnum">{b.money(g.amount)}</b> sur tes {b.money(g.due)}.</> : <>Toute ton ardoise : <b className="tnum">{b.money(g.amount)}</b>.</>}</span>
          <div className="row end">
            <button className="btn sm" disabled={!!busy} onClick={() => void answer(g, false)}>Non merci</button>
            <button className="btn primary sm" disabled={!!busy} onClick={() => void answer(g, true)}><Icon name="heart" size={14} />Accepter</button>
          </div>
        </div>
      ))}
    </div>
  );
}

/** La proposition reçue : s'affiche dès que l'application est ouverte, une fois, avant le rappel d'ardoise. */
export function GiftPrompt() {
  const { data: d, reload } = useBar();
  const [open, setOpen] = useState<string[] | null>(null);
  const [closed, setClosed] = useState<string[]>([]);
  const [took, setTook] = useState(false);
  const fresh = b.giftsToShow(d).map(g => g.id).filter(id => !closed.includes(id)).join(',');
  useEffect(() => {
    if (!open && fresh) setOpen(fresh.split(','));
  }, [open, fresh]);
  if (!d || !open) return null;
  const list = d.gifts?.received.filter(g => open.includes(g.id)) ?? [];
  const close = async () => {
    setClosed(x => [...x, ...open]);
    setOpen(null);
    try { await bar.giftSeen(); } catch { /* hors ligne : elle reviendra à la prochaine ouverture */ }
    await reload();
  };
  return (
    <Modal title="Un petit geste pour toi" small onClose={() => void close()}>
      <div className="stack">
        {list.length > 0 ? <>
          <GiftsReceived list={list} reload={reload} onDone={ok => { if (ok) setTook(true); }} />
          <p className="muted" style={{ fontSize: '.8rem' }}>Si tu acceptes, ce montant quitte ton ardoise et passe sur le compte de celui qui te l'offre. Tu retrouves la proposition dans la Buvette pendant {b.OFFER_HOURS} heures.</p>
        </> : <p className="gifthead"><Icon name="heart" />{took ? 'Profite bien !' : 'C\'est noté.'}</p>}
        <div className="row end"><button className="btn" onClick={() => void close()}>{list.length ? 'Plus tard' : 'Fermer'}</button></div>
      </div>
    </Modal>
  );
}
