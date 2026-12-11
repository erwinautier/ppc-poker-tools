import { useEffect, useState } from 'react';
import { bar, isDemo, listMembers, useClub, useLoad } from '../lib/club';
import { useBar } from '../lib/barContext';
import { kioskLink } from '../lib/kiosk';
import { useRoute } from '../lib/router';
import * as b from '../lib/bar';
import type { BarData, BarItem, BarLine, BarPayment, Entry, Kiosk, PayMethod, RefundMethod, Slate } from '../lib/bar';
import { key } from '../lib/accounts';
import * as f from '../lib/format';
import { messageOf } from '../lib/api';
import { Choice, Empty, Field, Icon, Modal, NumberInput, Qr, State, Switch, useAction, useConfirm, useToast } from '../components/ui';
import { AskOffer, OfferPicker, Received } from '../components/BarOffers';
import { GiftCard, GiftsReceived } from '../components/BarGifts';

const when = (iso: string) => `${f.shortDate(iso)} à ${f.time(iso)}`;
/** « de Bruno », « d'Alan » : l'élision devant une voyelle. */
const de = (name: string) => /^[aeiouyhàâäéèêëîïôöùûü]/i.test(name) ? `d'${name}` : `de ${name}`;
// « En ligne » ne se déclare pas : HelloAsso le confirme lui-même.
const METHODS = (Object.keys(b.METHOD) as PayMethod[]).filter(m => m !== 'online').map(value => ({ value, label: b.METHOD[value] }));

export function BarPage({ tab }: { tab: string }) {
  const { me, user, isAdmin, isStaff } = useClub();
  const { data: d, loading, error, reload } = useBar();
  if (!me) return <Empty title="Réservé aux adhérents">{!user && <a className="btn primary" href="#/compte">Se connecter</a>}</Empty>;
  if (!d) {
    if (loading || error) return <State loading={loading} error={error} onRetry={reload} />;
    return <Empty title="La buvette n'est pas encore ouverte">{isAdmin && <>Exécute <code>club-manager/supabase/003_club_bar.sql</code> dans Supabase (SETUP.md).</>}</Empty>;
  }
  const toCheck = b.todo(d);
  const tabs = [
    ['', d.account ? 'Mon solde' : 'Mon ardoise'],
    ...(d.manage ? [['suivi', 'Suivi'], ...(d.account ? [['journal', 'Journal']] : []), ['bilan', 'Bilan'], ['tarifs', 'Tarifs et réglages']] : []),
  ];
  const current = tabs.some(([k]) => k === tab) ? tab : '';
  return (
    <>
      <div className="pagehead">
        <div><h1>Buvette</h1></div>
        {d.manage && <a className="btn" href="#/buvette/comptoir"><Icon name="expand" />Ouvrir le comptoir</a>}
      </div>
      {tabs.length > 1 && (
        <div className="tabs">
          {tabs.map(([k, label]) => <a key={k} href={`#/buvette${k ? `/${k}` : ''}`} className={k === current ? 'on' : ''}>{label}{k === 'suivi' && toCheck > 0 && <> <span className="badge">{toCheck}</span></>}</a>)}
        </div>
      )}
      {current === '' && <MySlate d={d} reload={reload} />}
      {current === 'suivi' && d.team && <Follow d={d} team={d.team} reload={reload} />}
      {current === 'journal' && d.team && <Journal d={d} />}
      {current === 'bilan' && d.team && <Report slates={d.team.slates} />}
      {current === 'tarifs' && <Prices d={d} isStaff={isStaff} reload={reload} />}
    </>
  );
}

// ── Mon ardoise ──────────────────────────────────────────────────────────────

/** Consos gardées sur l'appareil, envoyées dès que le réseau revient. */
export function Queued({ n }: { n: number }) {
  return n > 0 ? <span className="tag" title="Gardées sur cet appareil, envoyées dès que le réseau revient">{f.plural(n, 'conso')} en attente de réseau</span> : null;
}

/** Noter une conso, avec un « Annuler » immédiat. */
export function useTake(reload: () => Promise<void>) {
  const toast = useToast();
  const take = async (memberId: string, item: BarItem, guest: boolean, who?: string, paid = false): Promise<void> => {
    try {
      const { id, queued } = await bar.take(memberId, item, guest, paid);
      await reload();
      toast(`${who ? `${who} : ` : ''}${item.name}${guest ? ' (invité)' : ''}, ${b.money(item.price)}${paid ? ', payé en espèces' : ''}.${queued ? ' En attente de réseau.' : ''}`, 'ok', {
        label: 'Annuler',
        run: () => void bar.undo(id).then(reload).catch(e => toast(messageOf(e), 'error')),
      });
    } catch (e) {
      const m = messageOf(e);
      // Ni couverte, ni permise sur l'ardoise : on propose de la noter payée tout de suite.
      if (!paid && b.needsPayNow(m)) toast(`${who ? `${who} : ` : ''}${m}`, 'error', { label: 'Payé en espèces', run: () => void take(memberId, item, guest, who, true) });
      else toast(m, 'error');
    }
  };
  return take;
}

function MySlate({ d, reload }: { d: BarData; reload: () => Promise<void> }) {
  const route = useRoute();
  const [guest, setGuest] = useState(false);
  const [paying, setPaying] = useState(false);
  const [card, setCard] = useState(false);
  const [checking, setChecking] = useState(false);
  const [all, setAll] = useState(false);
  const [paidNow, setPaidNow] = useState(false);
  const [topup, setTopup] = useState(false);
  const [ask, setAsk] = useState<BarItem | null>(null);
  // Se faire offrir une conso (019) : la prochaine (offerTo), ou une conso déjà notée (offering).
  const [offerTo, setOfferTo] = useState<{ id: string; name: string } | null>(null);
  const [choosing, setChoosing] = useState(false);
  const [offering, setOffering] = useState<BarLine | null>(null);
  const take = useTake(reload);
  const toast = useToast();
  const confirm = useConfirm();
  const [run, busy] = useAction();
  const s = d.slate, { lines, payments } = d, a = d.account;
  const online = !!d.online?.on && s.open >= b.ONLINE_MIN;
  const advance = b.balanceOf(s);
  const pick = (i: BarItem, paid = paidNow) => {
    // Pas d'ardoise possible pour celle-ci : on demande comment elle est payée.
    if (!paid && b.blocked(s, a, i)) { setAsk(i); return; }
    if (offerTo && !paid) void takeOffered(i, offerTo, guest);
    else void take(s.member_id, i, guest, undefined, paid);
    setGuest(false); setPaidNow(false); setOfferTo(null);
  };
  // Notée sur son ardoise, puis demandée à celui qui invite : elle y reste tant qu'il n'a pas accepté.
  const takeOffered = async (i: BarItem, to: { id: string; name: string }, forGuest: boolean) => {
    let id: string;
    try {
      const r = await bar.take(s.member_id, i, forGuest, false);
      id = r.id;
      if (r.queued) { await reload(); toast(`${i.name} notée. Pas de réseau : demande à ${to.name} depuis Mes consos quand il reviendra.`); return; }
    } catch (e) { toast(messageOf(e), 'error'); return; }
    try {
      await bar.offerAsk(id, to.id);
      toast(`${i.name}, ${b.money(i.price)} : demandée à ${to.name}. Elle reste sur ton ardoise tant qu'il n'a pas accepté.`, 'ok', {
        label: 'Annuler la conso',
        run: () => void bar.undo(id).then(reload).catch(e => toast(messageOf(e), 'error')),
      });
    } catch (e) {
      toast(`${i.name} notée sur ton ardoise, mais la demande n'est pas partie : ${messageOf(e)}`, 'error');
    }
    await reload();
  };
  const offerOn = !!d.offers;
  const asked = b.lastOffers(d.offers);
  const received = d.offers?.received ?? [];
  const askRefund = async () => {
    if (!await confirm({ title: 'Te faire rembourser ?', text: `La trésorerie te rend ton avance de ${b.money(advance)}, en espèces ou par virement. Ton solde revient à zéro.`, ok: 'Demander le remboursement' })) return;
    void run(async () => { await bar.refundAsk(); await reload(); }, 'Demande envoyée à la trésorerie.');
  };
  // Le rappel mène ici, fenêtre de paiement ouverte, même si la page était déjà affichée.
  useEffect(() => {
    const card = route.query.has('carte');
    if (!route.query.has('payer') && !card) return;
    if (card) setCard(true); else setPaying(true);
    history.replaceState(null, '', location.hash.split('?')[0]);
  }, [route]);
  // Retour de HelloAsso : on demande au serveur si c'est payé (il relit chez HelloAsso).
  // « Échec » n'est jamais sûr : une banque qui valide tard (appli bancaire) fait échouer la page
  // HelloAsso alors que le paiement passe ensuite ; l'avis de HelloAsso solde alors l'ardoise.
  useEffect(() => {
    const back = b.haReturn(location.search);
    if (!back) return;
    history.replaceState(null, '', `${location.pathname}${isDemo ? '?demo' : ''}${location.hash}`);
    if (back.kind === 'back') { toast('Paiement par carte abandonné.'); return; }
    // Payé avec le QR code d'un adhérent sans compte : c'est son ardoise, pas la tienne.
    if (back.link) { toast(back.kind === 'paid' ? 'Paiement par QR code transmis : l\'ardoise est soldée dès que HelloAsso le confirme.' : b.NOT_CONFIRMED, back.kind === 'paid' ? 'ok' : 'error'); return; }
    const id = back.id;
    if (!id) { toast(b.NOT_CONFIRMED, 'error'); return; }
    setChecking(true);
    void (async () => {
      try {
        let r = await bar.confirmOnline(id);
        // HelloAsso peut mettre quelques secondes à confirmer.
        for (let i = 0; r.status !== 'paid' && back.kind === 'paid' && i < 3; i++) {
          await new Promise(ok => setTimeout(ok, 2500));
          r = await bar.confirmOnline(id);
        }
        await reload();
        if (r.status === 'paid') toast(`Paiement de ${b.money(r.amount)} reçu : merci !`);
        else if (back.kind === 'paid') toast('HelloAsso n\'a pas encore confirmé ton paiement : ton ardoise sera soldée dès qu\'il l\'aura fait.');
        else toast(b.NOT_CONFIRMED, 'error');
      } catch (e) {
        toast(messageOf(e), 'error');
      } finally {
        setChecking(false);
      }
    })();
  }, [reload, toast]);
  const shown = all ? lines : lines.slice(0, 8);
  const now = Date.now();
  // Au prix de la personne connectée : premium ou non (double tarification).
  const items = d.items.filter(i => i.active).map(i => a ? { ...i, price: b.priceFor(i, a.premium ?? true, !!a.dualPrice, a.stdExtra) } : i);
  return (
    <div className="two">
      <div className="stack">
        {(d.gifts?.received.length ?? 0) > 0 && (
          <section className="card gift">
            <h2><Icon name="heart" />Un petit geste pour toi</h2>
            <GiftsReceived list={d.gifts!.received} reload={reload} />
          </section>
        )}
        {received.length > 0 && (
          <section className="card note">
            <h2>{received.length > 1 ? `${received.length} consos à offrir` : 'Une conso à offrir'}</h2>
            <p className="muted" style={{ marginBottom: 6 }}>Si tu acceptes, elle passe sur ton ardoise. Sans réponse sous {b.OFFER_HOURS} heures, elle reste à celui qui l'a prise.</p>
            <Received list={received} reload={reload} />
          </section>
        )}
        <section className="card barhero">
          <div className="stack" style={{ gap: 4 }}>
            <p className="muted">{s.due > 0 ? 'Ton ardoise' : a ? 'Ton solde' : s.due < 0 ? 'Ton avance' : 'Ton ardoise'}</p>
            <p className={`barsum ${b.dueClass(s.due)}`}>{b.signedDue(s.due)}</p>
            {a && s.due < 0 && <p className="muted">d'avance, débitée à chaque conso</p>}
            {s.pending > 0 && <p className="muted">dont {b.money(s.pending)} en attente de validation</p>}
            <Queued n={d.queued} />
            {checking && <p className="muted">Vérification du paiement auprès de HelloAsso…</p>}
            {a && !a.credit && <p className="muted"><span className="tag live">Ardoise fermée</span> Paie tes consos tout de suite{a.prepaid ? ', ou recharge ton compte' : ''}.</p>}
            {a?.alcoholCash && d.items.some(i => i.active && i.alcohol) && <p className="muted">Boissons alcoolisées : payées tout de suite ou couvertes par ton solde, jamais sur l'ardoise.</p>}
            {a?.refund && <p className="muted">Remboursement de {b.money(a.refund.amount)} demandé{a.refund.asked_at && ` le ${f.shortDate(a.refund.asked_at)}`}. <button className="linkbtn" disabled={busy} onClick={() => void run(async () => { await bar.refundCancel(); await reload(); }, 'Demande annulée.')}>Annuler la demande</button></p>}
          </div>
          {(s.open > 0 || a?.prepaid || (a && advance > 0 && !a.refund)) && (
            <div className="row">
              {a?.prepaid && <button className={`btn big ${s.open > 0 ? '' : 'primary'}`} disabled={checking} onClick={() => setTopup(true)}><Icon name="plus" />Recharger</button>}
              {s.open > 0 && <>
                {online && <button className="btn primary big" disabled={checking} onClick={() => setCard(true)}><Icon name="card" />Payer par carte</button>}
                <button className={`btn big ${online ? '' : 'primary'}`} onClick={() => setPaying(true)}><Icon name="check" />J'ai payé</button>
              </>}
              {a && advance > 0 && !a.refund && <button className="btn ghost" disabled={busy} onClick={() => void askRefund()}>Me faire rembourser</button>}
            </div>
          )}
        </section>
        <section className="card">
          <div className="sechead" style={{ flexWrap: 'wrap' }}>
            <h2>Je prends</h2>
            {items.length > 0 && (
              <div className="row" style={{ gap: 6 }}>
                {a && <button className={`toggle ${paidNow ? 'on' : ''}`} aria-pressed={paidNow} onClick={() => { setPaidNow(!paidNow); setOfferTo(null); }}>Payé en espèces</button>}
                <button className={`toggle ${guest ? 'on' : ''}`} aria-pressed={guest} onClick={() => setGuest(!guest)}>Pour un invité</button>
                {offerOn && <button className={`toggle ${offerTo ? 'on' : ''}`} aria-pressed={!!offerTo} onClick={() => { if (offerTo) setOfferTo(null); else setChoosing(true); }}>{offerTo ? `Offerte par ${offerTo.name.split(' ')[0]}` : 'Offerte par…'}</button>}
              </div>
            )}
          </div>
          {guest && <p className="muted" style={{ marginBottom: 10 }}>La prochaine conso sera notée pour ton invité, sur ton compte.</p>}
          {paidNow && <p className="muted" style={{ marginBottom: 10 }}>La prochaine conso sera notée payée : mets l'argent dans la caisse, la trésorerie le vérifie au comptage.</p>}
          {offerTo && <p className="muted" style={{ marginBottom: 10 }}>La prochaine conso sera demandée à {offerTo.name} : elle passe sur son ardoise s'il accepte, et reste sur la tienne d'ici là.</p>}
          {items.length === 0 ? <Empty title="Aucun produit pour l'instant">{d.manage && <a className="btn" href="#/buvette/tarifs">Ajouter les produits</a>}</Empty> : (
            <div className="baritems">
              {items.map(i => (
                <button key={i.id} className="baritem" onClick={() => pick(i)}>
                  <span className="baremoji" aria-hidden="true">{i.emoji || '•'}</span>
                  <b>{i.name}</b>
                  <span>{b.money(i.price)}</span>
                </button>
              ))}
            </div>
          )}
        </section>
      </div>
      <div className="stack">
        <section className="card">
          <h2>Mes consos</h2>
          {lines.length === 0 ? <Empty title="Rien pour l'instant" /> : (
            <div className="plist">
              {shown.map(l => {
                const o = asked.get(l.id), waiting = o?.status === 'pending';
                // La dernière demande pour cette conso : en attente, refusée ou restée sans réponse.
                const note = !o || l.offered_by || l.cancelled_at ? null : waiting ? `demandée à ${o.to}` : o.status === 'refused' ? `${o.to} a refusé de l'offrir` : o.status === 'expired' ? `pas de réponse de ${o.to}` : null;
                return <LineRow key={l.id} l={l} note={note} action={<>
                  {waiting && <button className="btn ghost sm" disabled={busy} onClick={() => run(async () => { await bar.offerCancel(o.id); await reload(); }, 'Demande annulée.')}>Annuler la demande</button>}
                  {offerOn && !waiting && b.canOffer(l, now) && <button className="btn ghost sm" onClick={() => setOffering(l)}><Icon name="swap" size={14} />Transférer</button>}
                  {b.canUndo(l, now) && <button className="btn ghost sm" disabled={busy} onClick={() => run(async () => { await bar.undo(l.id); await reload(); })}>Annuler</button>}
                </>} />;
              })}
            </div>
          )}
          {lines.length > 8 && <button className="btn ghost sm" style={{ marginTop: 8 }} onClick={() => setAll(!all)}>{all ? 'Réduire' : `Afficher les ${lines.length} dernières`}</button>}
        </section>
        <section className="card">
          <h2>Mes paiements</h2>
          {payments.length === 0 ? <p className="muted">{d.settings.payInfo || 'Aucun paiement.'}</p> : (
            <div className="plist">
              {payments.map(p => <PayRow key={p.id} p={p} action={p.status === 'pending' && <button className="btn ghost sm" disabled={busy} onClick={() => run(async () => { await bar.withdraw(p.id); await reload(); }, 'Déclaration retirée.')}>Retirer</button>} />)}
            </div>
          )}
        </section>
        {/* Bien à part : régler l'ardoise de quelqu'un d'autre. */}
        {d.gifts && d.offers && <GiftCard d={d} reload={reload} />}
      </div>
      {paying && <PayModal title="J'ai payé" ok="Déclarer" open={s.open} info={d.settings.payInfo} note="Ton solde baissera quand la trésorerie aura validé." onClose={() => setPaying(false)}
        onPay={async (amount, method) => { await bar.declare(amount, method); await reload(); }} done="Paiement déclaré, en attente de validation." />}
      {card && <CardModal amount={s.open} reload={reload} onClose={() => setCard(false)} />}
      {topup && <TopUpModal d={d} reload={reload} onClose={() => setTopup(false)} />}
      {choosing && <OfferPicker d={d} title="Qui t'invite ?" onClose={() => setChoosing(false)}
        text="Ta prochaine conso lui sera demandée. Elle passe sur son ardoise s'il accepte ; d'ici là, elle reste sur la tienne."
        onPick={p => { setOfferTo(p); setPaidNow(false); setChoosing(false); }} />}
      {offering && <AskOffer d={d} line={offering} reload={reload} onClose={() => setOffering(null)} />}
      {ask && (
        <Modal title={ask.name} small onClose={() => setAsk(null)}>
          <div className="stack">
            <p>{b.BLOCKED[b.blocked(s, a, ask) ?? 'closed']}</p>
            <p className="muted">{ask.name} : {b.money(ask.price)}. Ton solde en couvre {b.money(Math.max(0, b.coverOf(s)))}.</p>
            {offerTo && <p className="muted">Payée tout de suite, elle ne pourra pas être offerte par {offerTo.name}.</p>}
            <div className="row end">
              <button className="btn" onClick={() => setAsk(null)}>Annuler</button>
              {a?.prepaid && <button className="btn" onClick={() => { setAsk(null); setTopup(true); }}>Recharger</button>}
              <button className="btn primary" onClick={() => { const i = ask; setAsk(null); pick(i, true); }}>Payé en espèces</button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}

type Way = 'card' | 'cash' | 'transfer';
/** Recharger son compte : par carte (HelloAsso) ou en espèces et virement, validés par la trésorerie. */
function TopUpModal({ d, reload, onClose }: { d: BarData; reload: () => Promise<void>; onClose: () => void }) {
  const s = d.slate, cardOk = !!d.online?.on;
  const [amount, setAmount] = useState<number | null>(20);
  const [way, setWay] = useState<Way>(cardOk ? 'card' : 'cash');
  const [run, busy] = useAction();
  const c = b.cents(amount ?? 0), ok = c >= b.ONLINE_MIN && c <= b.TOPUP_MAX;
  const go = () => run(async () => {
    if (way === 'card') {
      const url = await bar.payOnline(c);
      if (url) { location.assign(url); return; }
    } else await bar.declare(c, way);
    await reload();
    onClose();
  }, way === 'card' ? (isDemo ? 'Démo : recharge simulée, comme au retour de HelloAsso.' : undefined) : 'Recharge déclarée : la trésorerie la valide en comptant la caisse.');
  return (
    <Modal title="Recharger mon compte" onClose={onClose}>
      <form className="stack" onSubmit={e => { e.preventDefault(); void go(); }}>
        <div className="row" style={{ gap: 6 }}>
          {b.TOPUPS.map(t => <button type="button" key={t} className={`toggle ${c === t ? 'on' : ''}`} aria-pressed={c === t} onClick={() => setAmount(t / 100)}>{b.money(t)}</button>)}
        </div>
        <Field label="Montant (€)" hint="De 1 € à 200 €"><NumberInput value={amount} step={1} min={1} max={200} onChange={setAmount} /></Field>
        <Choice label="Comment" value={way} onChange={setWay} options={[...(cardOk ? [{ value: 'card' as const, label: 'Carte, sur HelloAsso' }] : []), { value: 'cash', label: 'Espèces dans la caisse' }, { value: 'transfer', label: 'Virement' }]} />
        {s.open > 0 && ok && <p className="muted">Ton ardoise de {b.money(s.open)}{s.pending > 0 ? ' (hors paiements en attente)' : ''} est d'abord soldée{c > s.open ? ` ; il te restera ${b.money(c - s.open)} d'avance` : ''}.</p>}
        <p className="muted">{way === 'card'
          ? 'Ta carte n\'est saisie que chez HelloAsso, et sa contribution volontaire est facultative. Ton compte est crédité dès que HelloAsso confirme.'
          : `${d.settings.payInfo} Ton compte est crédité quand la trésorerie a validé.`} Ton avance t'est remboursée en totalité, sur simple demande.</p>
        <div className="row end">
          <button type="button" className="btn" onClick={onClose}>Annuler</button>
          <button className="btn primary" disabled={busy || !ok}>{way === 'card' ? <><Icon name="card" />Payer {b.money(c)} sur HelloAsso</> : `Déclarer ${b.money(c)}`}</button>
        </div>
      </form>
    </Modal>
  );
}

/** Avant de partir sur HelloAsso : ce qui va se passer, sans surprise. */
function CardModal({ amount, reload, onClose }: { amount: number; reload: () => Promise<void>; onClose: () => void }) {
  const [run, busy] = useAction();
  const go = () => run(async () => {
    const url = await bar.payOnline();
    if (url) { location.assign(url); return; }
    await reload();
    onClose();
  }, isDemo ? 'Démo : paiement simulé, comme au retour de HelloAsso. Ton ardoise est soldée.' : undefined);
  return (
    <Modal title="Payer par carte" onClose={onClose}>
      <div className="stack">
        <p>Tu vas régler ton ardoise de <b>{b.money(amount)}</b> sur <b>HelloAsso</b>, la plateforme de paiement des associations. Ta carte n'est saisie que chez HelloAsso : le club ne la voit jamais.</p>
        <p className="muted">HelloAsso est gratuit pour le club et se finance par une contribution volontaire qu'il te proposera : elle est <b>facultative</b>. Il reçoit ton adresse e-mail pour t'envoyer le reçu.</p>
        <p className="muted">Ton ardoise est soldée dès que HelloAsso confirme le paiement, sans validation de la trésorerie.</p>
        <div className="row end">
          <button type="button" className="btn" onClick={onClose}>Annuler</button>
          <button className="btn primary" disabled={busy} onClick={() => void go()}><Icon name="card" />Continuer vers HelloAsso</button>
        </div>
      </div>
    </Modal>
  );
}

export function LineRow({ l, action, note }: { l: BarLine; action?: React.ReactNode; note?: string | null }) {
  return (
    <div className={`prow ${l.cancelled_at ? 'barcancel' : ''}`}>
      <span className="pname">{l.label}{l.guest && ' (invité)'}{l.for && `, offerte à ${l.for}`}<small>{when(l.created_at)}{l.by && `, noté par ${l.by}`}{l.offered_by && `, offerte par ${l.offered_by}`}{l.cancelled_at && ', annulé'}{l.queued && ', en attente de réseau'}{note && `, ${note}`}</small></span>
      {/* Offerte par quelqu'un : plus sur cette ardoise, le prix est barré. */}
      <span className="acts">{l.offered_by ? <s className="tnum muted" title="Pas sur cette ardoise : offerte">{b.money(l.price)}</s> : <b className="tnum">{b.money(l.price)}</b>}{action}</span>
    </div>
  );
}

const STATUS = { pending: ['À valider', ''], validated: ['Validé', 'open'], refused: ['Refusé', 'live'] } as const;
function PayRow({ p, action, who }: { p: BarPayment; action?: React.ReactNode; who?: string }) {
  const [label, cls] = STATUS[p.status];
  return (
    <div className="prow">
      <span className="pname">{who ?? b.METHOD[p.method]}<small>{who && `${b.METHOD[p.method]}, `}{when(p.created_at)}</small></span>
      <span className="acts"><b className="tnum">{b.money(p.amount)}</b>{(!who || p.status !== 'pending') && <span className={`tag ${cls}`}>{label}</span>}{action}</span>
    </div>
  );
}

function PayModal({ title, ok, open, info, note, done, onPay, onClose }: { title: string; ok: string; open: number; info?: string; note?: string; done: string; onPay: (amount: number, method: PayMethod) => Promise<void>; onClose: () => void }) {
  const [amount, setAmount] = useState<number | null>(open > 0 ? open / 100 : null);
  const [method, setMethod] = useState<PayMethod>('cash');
  const [run, busy] = useAction();
  return (
    <Modal title={title} onClose={onClose}>
      <form className="stack" onSubmit={e => { e.preventDefault(); void run(() => onPay(b.cents(amount ?? 0), method), done).then(x => { if (x) onClose(); }); }}>
        {info && <p className="muted">{info}</p>}
        <Field label="Montant (€)" hint={open > 0 ? `Reste à payer : ${b.money(open)}` : 'Ce sera une avance.'}><NumberInput value={amount} step={0.01} min={0} max={1000} onChange={setAmount} /></Field>
        <Choice label="Moyen de paiement" value={method} onChange={setMethod} options={METHODS} />
        {note && <p className="muted">{note}</p>}
        <div className="row end"><button type="button" className="btn" onClick={onClose}>Annuler</button><button className="btn primary" disabled={busy || !amount}>{ok}{amount ? ` ${b.money(b.cents(amount))}` : ''}</button></div>
      </form>
    </Modal>
  );
}

// ── Suivi ────────────────────────────────────────────────────────────────────

function Follow({ d, team, reload }: { d: BarData; team: NonNullable<BarData['team']>; reload: () => Promise<void> }) {
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<'all' | 'late' | 'advance' | 'closed'>('all');
  const [detail, setDetail] = useState<string | null>(null);
  const [adjusting, setAdjusting] = useState(false);
  const [allCards, setAllCards] = useState(false);
  const [refunding, setRefunding] = useState<string | null>(null);
  // '' : la liste des QR codes ; un identifiant : le QR code de cette fiche.
  const [qrFor, setQrFor] = useState<string | null>(null);
  const [run, busy] = useAction();
  const confirm = useConfirm();
  const toast = useToast();
  const now = Date.now(), meId = d.slate.member_id;
  const cards = d.online?.recent ?? [], fresh = cards.filter(p => !p.seen);
  const list = team.slates, pending = [...team.pending].reverse();
  const late = list.filter(s => b.isLate(s, d.settings, now));
  const canAsk = late.filter(s => s.account && s.active && s.reminder?.seen_at !== null && s.member_id !== meId);
  const total = list.reduce((n, s) => n + Math.max(0, s.due), 0);
  const advances = list.filter(s => s.due < 0), held = advances.reduce((n, s) => n - s.due, 0);
  const waiting = pending.reduce((n, p) => n + p.amount, 0);
  const a = d.account, at = a?.team;
  const closed = new Map((at?.closed ?? []).map(c => [c.member_id, c]));
  const byFilter = { all: list, late, advance: advances, closed: list.filter(s => closed.has(s.member_id)) }[filter];
  const shown = byFilter.filter(s => key(s.name).includes(key(search)));
  const open = list.find(s => s.member_id === detail);
  const toRefund = list.find(s => s.member_id === refunding);

  const remind = (ids: string[]) => run(async () => {
    const n = await bar.remind(ids);
    await reload();
    toast(n === 0 ? 'Aucun rappel à envoyer.' : `${f.plural(n, 'rappel')} envoyé${n > 1 ? 's' : ''}.`);
  });

  return (
    <div className="stack">
      <div className={`barstats ${a ? 'four' : ''}`}>
        <div><span>{a ? 'Ardoises' : 'Reste dû'}</span><b>{b.money(total)}</b></div>
        {a && <div><span>Avances détenues</span><b>{b.money(held)}</b></div>}
        <div><span>À valider</span><b>{b.money(waiting)}</b></div>
        <div><span>En retard</span><b>{late.length}</b></div>
      </div>
      {at && at.refunds.length > 0 && (
        <section className="card note">
          <h2>{at.refunds.length > 1 ? `${at.refunds.length} remboursements demandés` : 'Un remboursement demandé'}</h2>
          {!d.validate && <p className="muted">La trésorerie ou un administrateur rembourse.</p>}
          <div className="plist">
            {at.refunds.map(r => (
              <div className="prow" key={r.id}>
                <span className="pname">{r.name}<small>{r.asked_at && `demandé le ${when(r.asked_at)}`}{r.current !== undefined && r.current !== r.amount && `, ${b.money(r.amount)} au moment de la demande`}</small></span>
                <span className="acts">
                  <b className="tnum">{b.money(Math.max(0, r.current ?? r.amount))}</b>
                  {d.validate && (r.member_id === meId ? <span className="tag">À rembourser par quelqu'un d'autre</span>
                    : <button className="btn primary sm" disabled={busy} onClick={() => setRefunding(r.member_id)}>Rembourser</button>)}
                </span>
              </div>
            ))}
          </div>
        </section>
      )}
      {at && at.writeoffs.length > 0 && (
        <section className="card note">
          <h2>{at.writeoffs.length > 1 ? `${at.writeoffs.length} ardoises à effacer ?` : 'Une ardoise à effacer ?'}</h2>
          <p className="muted">Impayé depuis plus de {f.plural(a!.writeoffDays, 'jour')}. Effacer, c'est renoncer à cette somme ; garder, c'est continuer à la réclamer. La décision est notée dans le journal.</p>
          <div className="plist">
            {at.writeoffs.map(w => (
              <div className="prow" key={w.member_id}>
                <span className="pname">{w.name}<small>impayé depuis le {f.shortDate(w.since)}</small></span>
                <span className="acts">
                  <b className="tnum">{b.money(w.amount)}</b>
                  {w.member_id === meId ? <span className="tag">À décider par quelqu'un d'autre</span> : <>
                    <button className="btn ghost sm" disabled={busy} onClick={() => run(async () => { await bar.writeoff(w.member_id, true); await reload(); }, 'Ardoise gardée.')}>Garder</button>
                    <button className="btn sm" disabled={busy} onClick={async () => {
                      if (await confirm({ title: `Effacer ${b.money(w.amount)} pour ${w.name} ?`, text: 'Le club renonce à cette somme. Les consos plus récentes restent dues.', ok: 'Effacer', danger: true })) void run(async () => { await bar.writeoff(w.member_id); await reload(); }, 'Ardoise effacée.');
                    }}>Effacer</button>
                  </>}
                </span>
              </div>
            ))}
          </div>
        </section>
      )}
      {pending.length > 0 && (
        <section className="card note">
          <h2>{f.plural(pending.length, 'paiement')} à valider</h2>
          {!d.validate && <p className="muted">La trésorerie ou un administrateur les valide.</p>}
          <div className="plist">
            {pending.map(p => (
              <PayRow key={p.id} p={p} who={p.name} action={d.validate && (p.member_id === meId ? <span className="tag">À valider par quelqu'un d'autre</span> : <>
                <button className="btn ghost sm" disabled={busy} aria-label={`Refuser le paiement de ${p.name}`} onClick={async () => { if (await confirm({ title: 'Refuser ce paiement ?', text: `${p.name} devra toujours ${b.money(p.amount)}.`, ok: 'Refuser', danger: true })) void run(async () => { await bar.decide(p.id, false); await reload(); }, 'Paiement refusé.'); }}>Refuser</button>
                <button className="btn primary sm" disabled={busy} aria-label={`Valider le paiement de ${p.name}`} onClick={() => run(async () => { await bar.decide(p.id, true); await reload(); }, `${b.money(p.amount)} reçus de ${p.name}.`)}>Valider</button>
              </>)} />
            ))}
          </div>
        </section>
      )}
      {cards.length > 0 && (
        <section className={`card ${fresh.length > 0 ? 'note' : ''}`}>
          <div className="sechead" style={{ flexWrap: 'wrap' }}>
            <h2>{fresh.length > 0 ? `${f.plural(fresh.length, 'paiement')} par carte reçu${fresh.length > 1 ? 's' : ''}` : 'Paiements par carte'}</h2>
            {d.validate && fresh.length > 0 && <button className="btn sm" disabled={busy} onClick={() => run(async () => { await bar.onlineSeen(); await reload(); }, 'Marqués comme vus.')}><Icon name="check" size={15} />Tout marquer comme vu</button>}
          </div>
          <p className="muted">Payés sur HelloAsso et déjà déduits des ardoises. L'espace HelloAsso du club les détaille, avec les versements sur le compte.</p>
          <div className="plist">
            {(allCards ? cards : cards.slice(0, 6)).map(p => <PayRow key={p.id} p={p} who={p.name} action={!p.seen ? <span className="tag live">Nouveau</span> : p.seen_by ? <span className="muted">vu par {p.seen_by}</span> : undefined} />)}
          </div>
          {cards.length > 6 && <button className="btn ghost sm" style={{ marginTop: 8 }} onClick={() => setAllCards(!allCards)}>{allCards ? 'Réduire' : `Afficher les ${cards.length} paiements des 60 derniers jours`}</button>}
        </section>
      )}
      <div className="row">
        <input style={{ maxWidth: 240 }} placeholder="Rechercher" aria-label="Rechercher un adhérent" value={search} onChange={e => setSearch(e.target.value)} />
        {([['late', `En retard (${late.length})`], ...(a ? [['advance', `Avances (${advances.length})`]] : []), ...(closed.size > 0 ? [['closed', `Ardoises fermées (${closed.size})`]] : [])] as [typeof filter, string][]).map(([k, label]) => (
          <button key={k} className={`toggle ${filter === k ? 'on' : ''}`} aria-pressed={filter === k} onClick={() => setFilter(filter === k ? 'all' : k)}>{label}</button>
        ))}
        <span className="spacer" />
        {at?.links && <button className="btn sm" onClick={() => setQrFor('')}><Icon name="card" size={15} />QR codes de paiement{at.links.length > 0 ? ` (${at.links.length})` : ''}</button>}
        {d.validate && <button className="btn sm" onClick={() => setAdjusting(true)}>Reprise ou correction</button>}
        {canAsk.length > 1 && <button className="btn sm" disabled={busy} onClick={async () => { if (await confirm({ title: `Rappeler ${f.plural(canAsk.length, 'personne')} ?`, text: canAsk.map(s => `${s.name} (${b.money(s.open)})`).join(', ') + '.', ok: 'Envoyer les rappels' })) void remind(canAsk.map(s => s.member_id)); }}>Rappeler les retards ({canAsk.length})</button>}
      </div>
      <div className="card" style={{ paddingBlock: 6 }}>
        {shown.length === 0 ? <Empty title={list.length === 0 ? 'Aucune ardoise pour l\'instant' : 'Personne'} /> : (
          <div className="plist">
            {shown.map(s => (
              <div className="prow" key={s.member_id}>
                <span className="pname"><button className="linkbtn" onClick={() => setDetail(s.member_id)}>{s.name}</button>{s.member_id === meId && ' (toi)'}
                  <small>{[!s.active && 'ancien adhérent', s.since && `impayé depuis ${b.daysSince(s.since, now) === 0 ? 'aujourd\'hui' : f.plural(b.daysSince(s.since, now), 'jour')}`, s.pending > 0 && `${b.money(s.pending)} à valider`, s.reminder && (s.reminder.seen_at ? `rappel vu le ${f.shortDate(s.reminder.seen_at)}` : 'rappel pas encore vu')].filter(Boolean).join(', ') || 'À jour'}</small></span>
                <span className="acts">
                  {closed.has(s.member_id) && <span className="tag">Ardoise fermée</span>}
                  {b.isLate(s, d.settings, now) && <span className="tag live barlate">En retard</span>}
                  <b className={`tnum barcol ${b.dueClass(s.due)}`}>{b.signedDue(s.due)}</b>
                  {s.open > 0 && s.member_id !== meId && <Ask s={s} d={d} busy={busy} remind={remind} />}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
      {open && <Detail s={open} d={d} closedBy={closed.get(open.member_id) ?? null} override={at?.overrides?.find(o => o.member_id === open.member_id) ?? null} reload={reload} remind={remind}
        onRefund={() => setRefunding(open.member_id)} onQr={() => setQrFor(open.member_id)} onClose={() => setDetail(null)} />}
      {qrFor !== null && <PayLinks d={d} member={qrFor || null} reload={reload} onClose={() => setQrFor(null)} />}
      {adjusting && <Adjust reload={reload} onClose={() => setAdjusting(false)} />}
      {toRefund && <RefundModal s={toRefund} reload={reload} onClose={() => setRefunding(null)} />}
    </div>
  );
}

function Ask({ s, d, busy, remind }: { s: Slate; d: BarData; busy: boolean; remind: (ids: string[]) => void }) {
  const toast = useToast();
  const unseen = s.reminder?.seen_at === null;
  return (
    <>
      <button className="iconbtn" title="Copier un message (WhatsApp, SMS)" aria-label={`Copier un message pour ${s.name}`} onClick={async () => {
        try { await navigator.clipboard.writeText(b.reminderText(s, d.settings)); toast('Message copié.'); } catch { toast('Copie impossible dans ce navigateur.', 'error'); }
      }}><Icon name="copy" size={16} /></button>
      {s.account && s.active
        ? <button className="btn sm" disabled={busy || unseen} title={unseen ? 'Le dernier rappel n\'a pas encore été vu' : undefined} aria-label={`Rappeler ${s.name}`} onClick={() => remind([s.member_id])}>{unseen ? 'Rappel envoyé' : 'Rappeler'}</button>
        : <span className="tag" title="Sans accès à l'application : envoie-lui le message">Sans compte</span>}
    </>
  );
}

/** D'où vient l'ardoise permise ou fermée de cette fiche, en une phrase. */
function creditHint(std: boolean, closedBy: { by: string | null; at: string | null } | null, override: { allowed: boolean; by: string | null; at: string } | null, creditStd: boolean): string {
  const who = override ? `${override.by ? ` par ${override.by}` : ''} le ${f.shortDate(override.at)}` : '';
  if (closedBy) return override ? `Fermée${who} : ses consos sont payées tout de suite ou couvertes par son solde.`
    : 'Fermée par la règle générale des non-premium (Tarifs et réglages) : ses consos sont payées tout de suite ou couvertes par son solde.';
  if (override && std && !creditStd) return `Permise pour cette fiche${who}, malgré la règle générale des non-premium.`;
  if (override) return `Rouverte${who}.`;
  return 'Ferme-la si ses consos doivent être payées tout de suite ou couvertes par son solde.';
}

function Detail({ s, d, closedBy, override, reload, remind, onRefund, onQr, onClose }: {
  s: Slate; d: BarData; closedBy: { by: string | null; at: string | null } | null; override: { allowed: boolean; by: string | null; at: string } | null;
  reload: () => Promise<void>; remind: (ids: string[]) => void; onRefund: () => void; onQr: () => void; onClose: () => void;
}) {
  const id = s.member_id, own = id === d.slate.member_id, now = Date.now(), a = d.account;
  // Le solde change : le détail se relit.
  const q = useLoad(() => bar.detail(id), [id, s.taken, s.paid, s.pending]);
  const [paying, setPaying] = useState(false);
  const [run, busy] = useAction();
  // Offerte par quelqu'un : elle est sur l'ardoise de celui qui l'a offerte, c'est là qu'elle s'annule.
  const canCancel = (l: BarLine) => !l.cancelled_at && !l.offered_by && (l.item_id === null ? d.validate && !own : !own || b.canUndo(l, now));
  return (
    <Modal title={s.name} onClose={onClose} wide>
      <div className="stack">
        <div className="barstats">
          <div><span>{a ? 'Débité' : 'Consommé'}</span><b>{b.money(s.taken)}</b></div>
          <div><span>Payé</span><b>{b.money(s.paid)}</b></div>
          <div><span>{s.due < 0 ? 'Avance' : 'Reste dû'}</span><b className={b.dueClass(s.due)}>{b.signedDue(s.due)}</b></div>
        </div>
        <div className="row">
          {d.validate && !own && <button className="btn primary sm" onClick={() => setPaying(true)}>Encaisser</button>}
          {a && d.validate && !own && b.balanceOf(s) > 0 && <button className="btn sm" onClick={onRefund}>Rembourser l'avance</button>}
          {s.open > 0 && !own && <Ask s={s} d={d} busy={busy} remind={remind} />}
          {a?.team?.links && !s.account && s.active && <button className="btn sm" onClick={onQr}><Icon name="card" size={15} />QR code de paiement</button>}
        </div>
        {a && !own && <>
          <Switch label="Ardoise permise" checked={!closedBy} disabled={busy}
            hint={creditHint(a.team?.nonPremium ? a.team.nonPremium.includes(id) : !s.account, closedBy, override, a.creditStd ?? true)}
            onChange={on => void run(async () => { await bar.setCredit(id, on); await reload(); }, on ? 'Ardoise rouverte.' : 'Ardoise fermée.')} />
          {override && a.creditStd !== undefined && (
            <button className="linkbtn" style={{ justifySelf: 'start' }} disabled={busy} onClick={() => void run(async () => { await bar.setCredit(id, null); await reload(); }, 'Règle générale rétablie.')}>Revenir à la règle générale</button>
          )}
        </>}
        {!q.data ? <State loading={q.loading} error={q.error} onRetry={q.reload} /> : <>
          {q.data.payments.length > 0 && <div><h3 className="barh">Paiements</h3><div className="plist">{q.data.payments.map(p => <PayRow key={p.id} p={p} action={p.decided_by && <span className="muted">par {p.decided_by}</span>} />)}</div></div>}
          <div>
            <h3 className="barh">Consos</h3>
            {q.data.lines.length === 0 ? <p className="muted">Aucune.</p> : <div className="plist">{q.data.lines.map(l => <LineRow key={l.id} l={l} action={canCancel(l) && <button className="btn ghost sm" disabled={busy} onClick={() => run(async () => { await bar.undo(l.id); await reload(); await q.reload(); }, 'Annulé.')}>Annuler</button>} />)}</div>}
          </div>
        </>}
      </div>
      {paying && <PayModal title={`Encaisser ${s.name}`} ok="Encaisser" open={s.open} note="Paiement reçu en main propre : il est validé tout de suite." done="Paiement enregistré." onClose={() => setPaying(false)} onPay={async (amount, method) => { await bar.receive(id, amount, method); await reload(); }} />}
    </Modal>
  );
}

function Adjust({ reload, onClose }: { reload: () => Promise<void>; onClose: () => void }) {
  const m = useLoad(listMembers, []);
  const members = (m.data ?? []).filter(x => x.active);
  const [who, setWho] = useState('');
  const [kind, setKind] = useState<'add' | 'less'>('add');
  const [amount, setAmount] = useState<number | null>(null);
  const [label, setLabel] = useState('Reprise du tableau papier');
  const [run, busy] = useAction();
  return (
    <Modal title="Reprise ou correction" onClose={onClose}>
      <form className="stack" onSubmit={e => { e.preventDefault(); void run(async () => { await bar.adjust(who, b.cents(amount ?? 0) * (kind === 'add' ? 1 : -1), label); await reload(); }, 'Ardoise mise à jour.').then(x => { if (x) onClose(); }); }}>
        <Field label="Adhérent"><select value={who} required onChange={e => setWho(e.target.value)}><option value="">Choisir</option>{members.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}</select></Field>
        <Choice label="Sens" value={kind} onChange={setKind} options={[{ value: 'add', label: 'Ajouter à son ardoise' }, { value: 'less', label: 'Retirer de son ardoise' }]} />
        <Field label="Montant (€)"><NumberInput value={amount} step={0.01} min={0} max={1000} onChange={setAmount} /></Field>
        <Field label="Motif"><input value={label} required maxLength={60} onChange={e => setLabel(e.target.value)} /></Field>
        <div className="row end"><button type="button" className="btn" onClick={onClose}>Annuler</button><button className="btn primary" disabled={busy || !who || !amount || !label.trim()}>Enregistrer</button></div>
      </form>
    </Modal>
  );
}

/** Rendre l'avance, en totalité : une fois enregistré, c'est définitif. */
function RefundModal({ s, reload, onClose }: { s: Slate; reload: () => Promise<void>; onClose: () => void }) {
  const [method, setMethod] = useState<RefundMethod>('cash');
  const [run, busy] = useAction();
  const v = b.balanceOf(s);
  return (
    <Modal title={`Rembourser ${s.name}`} small onClose={onClose}>
      <form className="stack" onSubmit={e => { e.preventDefault(); void run(async () => { const n = await bar.refund(s.member_id, method); await reload(); return n; }, 'Remboursement enregistré.').then(x => { if (x) onClose(); }); }}>
        {v > 0 ? <p>Avance à rendre : <b>{b.money(v)}</b>, en totalité. Son solde revient à zéro.</p> : <p>{s.name} n'a plus d'avance.</p>}
        <Choice label="Moyen de remboursement" value={method} onChange={setMethod} options={[{ value: 'cash', label: 'Espèces' }, { value: 'transfer', label: 'Virement' }]} />
        <p className="muted">Enregistre-le une fois l'argent rendu : un remboursement ne s'annule pas.</p>
        <div className="row end"><button type="button" className="btn" onClick={onClose}>Annuler</button><button className="btn primary" disabled={busy || v <= 0}>Enregistrer le remboursement</button></div>
      </form>
    </Modal>
  );
}

// ── Journal de la trésorerie ─────────────────────────────────────────────────

const signed = (c: number) => c > 0 ? `+${b.money(c)}` : c < 0 ? `−${b.money(-c)}` : b.money(0);
const FAR = Date.parse('2100-01-01');
const GROUPS = { all: null, money: ['payment', 'refund'], conso: ['conso'], slate: ['correction', 'writeoff', 'credit'] } as const;

function Journal({ d }: { d: BarData }) {
  const [period, setPeriod] = useState<'month' | 'last' | 'season' | 'all'>('month');
  const [search, setSearch] = useState('');
  const [group, setGroup] = useState<keyof typeof GROUPS>('all');
  const [more, setMore] = useState(false);
  const now = new Date(), y = now.getFullYear(), m = now.getMonth();
  const [from, to] = {
    month: [new Date(y, m, 1).getTime(), FAR],
    last: [new Date(y, m - 1, 1).getTime(), new Date(y, m, 1).getTime()],
    season: [new Date(y - (m < 8 ? 1 : 0), 8, 1).getTime(), FAR],
    all: [0, FAR],
  }[period];
  // Relu à chaque changement de la buvette.
  const q = useLoad(() => bar.ledger(from, to), [period, d]);
  const L = q.data;
  const kinds = GROUPS[group] as readonly string[] | null;
  const list = (L?.entries ?? []).filter(e => (!kinds || kinds.includes(e.kind)) && key(e.name).includes(key(search)));
  const shown = more ? list : list.slice(0, 100);
  const cashIn = (L?.payments ?? []).reduce((n, p) => n + p.validated, 0), cashOut = (L?.refunds ?? []).reduce((n, r) => n + r.amount, 0);
  const download = () => {
    if (!L) return;
    const url = URL.createObjectURL(new Blob([b.ledgerCsv({ ...L, entries: list })], { type: 'text/csv;charset=utf-8' }));
    const el = document.createElement('a');
    el.href = url; el.download = `buvette-journal-${now.toISOString().slice(0, 10)}.csv`; el.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  return (
    <div className="stack">
      <div className="row">
        {([['month', 'Ce mois-ci'], ['last', 'Mois dernier'], ['season', 'Saison'], ['all', 'Tout']] as const).map(([k, l]) => <button key={k} className={`toggle ${period === k ? 'on' : ''}`} aria-pressed={period === k} onClick={() => { setPeriod(k); setMore(false); }}>{l}</button>)}
      </div>
      {!L ? <State loading={q.loading} error={q.error} onRetry={q.reload} /> : <>
        <div className="barstats">
          <div><span>Avances détenues</span><b>{b.money(L.balances.advances)}</b><small>{f.plural(L.balances.advanceCount, 'adhérent')}</small></div>
          <div><span>Ardoises en cours</span><b>{b.money(L.balances.debts)}</b><small>{f.plural(L.balances.debtCount, 'adhérent')}</small></div>
          <div><span>À valider</span><b>{b.money(L.balances.pending)}</b><small>déclaré, pas encore compté</small></div>
        </div>
        <p className="muted">Aujourd'hui : les avances sont dues aux adhérents (remboursables sur demande), les ardoises sont dues au club.</p>
        <div className="two">
          <div className="card flush">
            <table className="table">
              <thead><tr><th>Sur la période</th><th className="num">Validé</th><th className="num">À valider</th></tr></thead>
              <tbody>
                {L.payments.length === 0 && L.refunds.length === 0 && <tr><td colSpan={3} className="muted">Aucun encaissement.</td></tr>}
                {L.payments.map(p => <tr key={p.method}><td>{b.METHOD[p.method]}</td><td className="num">{b.money(p.validated)}</td><td className="num">{p.pending ? b.money(p.pending) : ''}</td></tr>)}
                {L.refunds.map(r => <tr key={`r-${r.method}`}><td>Remboursé, {b.METHOD[r.method].toLowerCase()}</td><td className="num">−{b.money(r.amount)}</td><td /></tr>)}
                <tr><td><b>Net encaissé</b></td><td className="num total">{signed(cashIn - cashOut)}</td><td /></tr>
              </tbody>
            </table>
          </div>
          <div className="card flush">
            <table className="table">
              <thead><tr><th>Sur la période</th><th className="num">Montant</th></tr></thead>
              <tbody>
                <tr><td>Consos</td><td className="num">{b.money(L.sales)}</td></tr>
                <tr><td>Ardoises effacées</td><td className="num">{L.writeoffs ? `−${b.money(L.writeoffs)}` : b.money(0)}</td></tr>
                <tr><td>Reprises et corrections</td><td className="num">{signed(L.corrections)}</td></tr>
              </tbody>
            </table>
          </div>
        </div>
        <div className="row">
          <input style={{ maxWidth: 220 }} placeholder="Rechercher" aria-label="Rechercher un adhérent" value={search} onChange={e => setSearch(e.target.value)} />
          {([['all', 'Tout'], ['money', 'Argent'], ['conso', 'Consos'], ['slate', 'Ardoises']] as const).map(([k, l]) => <button key={k} className={`toggle ${group === k ? 'on' : ''}`} aria-pressed={group === k} onClick={() => setGroup(k)}>{l}</button>)}
          <span className="spacer" />
          <button className="btn sm" disabled={list.length === 0} onClick={download}><Icon name="download" size={15} />Exporter le journal</button>
        </div>
        <div className="card" style={{ paddingBlock: 6 }}>
          {list.length === 0 ? <Empty title="Aucune opération" /> : (
            <div className="plist">
              {shown.map((e, i) => <EntryRow key={`${e.at}-${i}`} e={e} />)}
            </div>
          )}
          {list.length > 100 && <button className="btn ghost sm" style={{ marginTop: 8 }} onClick={() => setMore(!more)}>{more ? 'Réduire' : `Afficher les ${list.length} opérations`}</button>}
        </div>
        {L.truncated && <p className="muted">Seules les 3 000 dernières opérations sont là : choisis une période plus courte.</p>}
        <p className="muted">+ crédite le solde de l'adhérent, − le débite ; à droite, son solde après l'opération. Un paiement à valider, refusé ou annulé ne change pas le solde.</p>
      </>}
    </div>
  );
}

function EntryRow({ e }: { e: Entry }) {
  const off = e.status === 'cancelled' || e.status === 'refused';
  const detail = [when(e.at), e.label !== b.KIND[e.kind] && e.label, e.kind === 'payment' && e.method && b.METHOD[e.method], e.by && `par ${e.by}`, e.decided_by && `validé par ${e.decided_by}`].filter(Boolean).join(' · ');
  return (
    <div className={`prow ${off ? 'barcancel' : ''}`}>
      <span className="pname">{e.name} <span className="muted">· {b.KIND[e.kind]}</span><small>{detail}</small></span>
      <span className="acts">
        {e.status !== 'ok' && e.status !== 'validated' && <span className={`tag ${e.status === 'pending' ? '' : 'live'}`}>{b.entryStatus(e)}</span>}
        <b className="tnum">{e.amount === 0 ? '' : signed(e.amount)}</b>
        <span className={`muted tnum barcol ${e.balance === null ? '' : b.dueClass(-e.balance)}`} title="Solde après l'opération">{e.balance === null ? '' : signed(e.balance)}</span>
      </span>
    </div>
  );
}

// ── Bilan ────────────────────────────────────────────────────────────────────

function Report({ slates }: { slates: Slate[] }) {
  const [period, setPeriod] = useState<'month' | 'season' | 'all'>('season');
  const now = new Date();
  const season = new Date(now.getFullYear() - (now.getMonth() < 8 ? 1 : 0), 8, 1).getTime();
  const from = period === 'month' ? now.getTime() - 30 * 86_400_000 : period === 'season' ? season : 0;
  const q = useLoad(() => bar.report(from), [period]);
  const rows = q.data ?? [];
  const sum = (k: 'count' | 'amount') => rows.reduce((n, x) => n + x[k], 0);
  return (
    <div className="stack">
      <div className="row">
        {([['month', '30 jours'], ['season', 'Saison'], ['all', 'Tout']] as const).map(([k, l]) => <button key={k} className={`toggle ${period === k ? 'on' : ''}`} aria-pressed={period === k} onClick={() => setPeriod(k)}>{l}</button>)}
        <span className="spacer" />
        <button className="btn sm" onClick={() => {
          const url = URL.createObjectURL(new Blob([b.csv(slates)], { type: 'text/csv;charset=utf-8' }));
          const a = document.createElement('a');
          a.href = url; a.download = `buvette-${now.toISOString().slice(0, 10)}.csv`; a.click();
          setTimeout(() => URL.revokeObjectURL(url), 1000);
        }}><Icon name="download" size={15} />Exporter les ardoises</button>
      </div>
      <div className="card flush">
        {!q.data ? <div style={{ padding: 16 }}><State loading={q.loading} error={q.error} onRetry={q.reload} /></div> : rows.length === 0 ? <Empty title="Aucune conso sur cette période" /> : (
          <table className="table">
            <thead><tr><th>Produit</th><th className="num">Vendus</th><th className="num">Invités</th><th className="num">Montant</th></tr></thead>
            <tbody>
              {rows.map(r => <tr key={r.label}><td>{r.label}</td><td className="num">{f.num(r.count)}</td><td className="num">{r.guests || ''}</td><td className="num">{b.money(r.amount)}</td></tr>)}
              <tr><td><b>Total</b></td><td className="num"><b>{f.num(sum('count'))}</b></td><td /><td className="num total">{b.money(sum('amount'))}</td></tr>
            </tbody>
          </table>
        )}
      </div>
      <p className="muted">Compare les quantités vendues à ton stock : l'écart, ce sont les consos oubliées.</p>
    </div>
  );
}

// ── Tarifs et réglages ───────────────────────────────────────────────────────

function Prices({ d, isStaff, reload }: { d: BarData; isStaff: boolean; reload: () => Promise<void> }) {
  const [edit, setEdit] = useState<BarItem | 'new' | null>(null);
  const [set, setSet] = useState(d.settings);
  const [run, busy] = useAction();
  const url = `${location.origin}${location.pathname}${location.search}#/buvette`;
  return (
    <div className="two">
      <section className="card">
        <div className="sechead"><h2>Produits</h2><button className="btn sm" onClick={() => setEdit('new')}><Icon name="plus" size={15} />Ajouter</button></div>
        {d.items.length === 0 && <Empty title="Aucun produit">Ajoute ce que vous vendez, avec les prix du tableau papier.</Empty>}
        <div className="plist">
          {d.items.map((i, n) => (
            <div className={`prow ${i.active ? '' : 'out'}`} key={i.id}>
              <span className="baremoji sm" aria-hidden="true">{i.emoji || '•'}</span>
              <span className="pname">{i.name}{(!i.active || i.alcohol) && <small>{[i.alcohol && 'Boisson alcoolisée', !i.active && 'Plus proposé'].filter(Boolean).join(', ')}</small>}</span>
              <span className="acts">
                <b className="tnum">{b.money(i.price)}{d.account?.dualPrice && <span className="muted"> · {b.money(b.priceFor(i, false, true, d.account.stdExtra))}</span>}</b>
                <button className="iconbtn" disabled={busy || n === 0} aria-label={`Monter ${i.name}`} onClick={() => run(async () => { await bar.moveItem(i.id, -1); await reload(); })}><Icon name="up" size={15} /></button>
                <button className="iconbtn" disabled={busy || n === d.items.length - 1} aria-label={`Descendre ${i.name}`} onClick={() => run(async () => { await bar.moveItem(i.id, 1); await reload(); })}><Icon name="down" size={15} /></button>
                <button className="iconbtn" aria-label={`Modifier ${i.name}`} onClick={() => setEdit(i)}><Icon name="edit" size={15} /></button>
              </span>
            </div>
          ))}
        </div>
        <p className="muted" style={{ marginTop: 10 }}>Changer un prix ne modifie pas les consos déjà notées.</p>
      </section>
      <div className="stack">
        <form className="card stack" onSubmit={e => { e.preventDefault(); void run(async () => { await bar.saveSettings(set); await reload(); }, 'Réglages enregistrés.'); }}>
          <h2>Retards et paiement</h2>
          <Field label="Signaler une ardoise à partir de (€)"><NumberInput value={set.alert / 100} step={1} min={0} max={1000} onChange={x => setSet({ ...set, alert: b.cents(x ?? 0) })} /></Field>
          <Field label="Ou impayée depuis (jours)"><NumberInput value={set.days} step={1} min={1} max={365} onChange={x => setSet({ ...set, days: x ?? 30 })} /></Field>
          <Field label="Comment payer" hint="Affiché aux adhérents et dans les rappels"><textarea rows={2} maxLength={200} value={set.payInfo} onChange={e => setSet({ ...set, payInfo: e.target.value })} /></Field>
          <div className="row end"><button className="btn primary" disabled={busy}>Enregistrer</button></div>
        </form>
        <AccountCard d={d} reload={reload} />
        {d.account?.dualPrice !== undefined && <TarifsCard d={d} reload={reload} />}
        <OnlineCard d={d} reload={reload} />
        <section className="card barqr">
          <div><h2>QR code pour le bar</h2><p className="muted">À imprimer : il ouvre la buvette sur le téléphone de l'adhérent.</p></div>
          <Qr text={url} size={132} />
        </section>
        {isStaff && <Kiosks />}
      </div>
      {edit && <EditItem item={edit === 'new' ? null : edit} alcoholRule={!!d.account} extra={d.account?.stdExtra} reload={reload} onClose={() => setEdit(null)} />}
    </div>
  );
}

/** Prépaiement, règle de l'alcool, effacement des ardoises (010). */
function AccountCard({ d, reload }: { d: BarData; reload: () => Promise<void> }) {
  const a = d.account;
  const [days, setDays] = useState<number | null>(a?.writeoffDays ?? 0);
  const [run, busy] = useAction();
  return (
    <section className="card stack">
      <h2>Compte buvette</h2>
      {!a ? <p className="muted">Pour le prépaiement, la règle de l'alcool et l'effacement des ardoises, exécute <code>club-manager/supabase/010_club_bar_account.sql</code> dans Supabase (SETUP.md).</p> : <>
        <p className="muted">Chacun paie d'avance (recharge), tout de suite (espèces) ou sur l'ardoise. L'équipe ferme ou rouvre l'ardoise de quelqu'un depuis le suivi.</p>
        <Switch label="Recharge du compte (prépaiement)" checked={a.prepaid} disabled={!d.validate || busy}
          hint={d.validate ? 'À ouvrir une fois le dispositif validé par le bureau. L\'avance se rembourse en totalité, sur demande.' : 'La trésorerie ou un administrateur l\'ouvre.'}
          onChange={on => void run(async () => { await bar.setAccount({ prepaid: on }); await reload(); }, on ? 'Recharge ouverte.' : 'Recharge fermée.')} />
        <Switch label="Alcool jamais sur l'ardoise" checked={a.alcoholCash} disabled={!d.validate || busy}
          hint={`Une boisson alcoolisée est payée tout de suite ou couverte par le solde. ${d.items.some(i => i.alcohol) ? '' : 'Coche « Boisson alcoolisée » sur les produits concernés. '}${d.validate ? '' : 'La trésorerie ou un administrateur l\'active.'}`}
          onChange={on => void run(async () => { await bar.setAccount({ alcoholCash: on }); await reload(); }, on ? 'Plus d\'alcool sur l\'ardoise.' : 'Règle de l\'alcool retirée.')} />
        <form className="stack" onSubmit={e => { e.preventDefault(); void run(async () => { await bar.setWriteoff(Math.round(days ?? 0)); await reload(); }, 'Réglage enregistré.'); }}>
          <Field label="Effacer une ardoise impayée après (jours)" hint="0 : jamais. Au-delà, rien ne s'efface seul : l'effacement est proposé dans le suivi, et l'équipe le valide ou garde l'ardoise.">
            <NumberInput value={days} step={1} min={0} max={3650} onChange={setDays} />
          </Field>
          <div className="row end"><button className="btn" disabled={busy || Math.round(days ?? 0) === a.writeoffDays}>Enregistrer</button></div>
        </form>
      </>}
    </section>
  );
}

function OnlineCard({ d, reload }: { d: BarData; reload: () => Promise<void> }) {
  const [run, busy] = useAction();
  return (
    <section className="card stack">
      <h2>Paiement par carte</h2>
      {d.online === null ? (
        <p className="muted">Pour le proposer, exécute <code>club-manager/supabase/008_club_bar_online.sql</code> dans Supabase et installe les fonctions serveur (SETUP.md).</p>
      ) : <>
        <p className="muted">Par HelloAsso, gratuit pour le club. L'adhérent règle son ardoise par carte ; le paiement est déduit dès que HelloAsso le confirme, sans validation, et la trésorerie le voit dans le suivi.</p>
        <Switch label="Proposer le paiement par carte" checked={d.online.on} disabled={!d.validate || busy}
          hint={d.validate ? (isDemo ? undefined : 'Seulement une fois le compte HelloAsso du club vérifié et les fonctions serveur installées.') : 'La trésorerie ou un administrateur l\'active.'}
          onChange={on => void run(async () => { await bar.setOnline(on); await reload(); }, on ? 'Paiement par carte proposé.' : 'Paiement par carte retiré.')} />
      </>}
    </section>
  );
}

/** Deux tarifs et l'ardoise des non-premium (011) : gestionnaires, administrateurs, trésorerie. */
function TarifsCard({ d, reload }: { d: BarData; reload: () => Promise<void> }) {
  const a = d.account!;
  const [extra, setExtra] = useState<number | null>((a.stdExtra ?? b.STD_EXTRA) / 100);
  const [run, busy] = useAction();
  const off = !d.manage || busy;
  return (
    <section className="card stack">
      <h2>Non-premium</h2>
      <p className="muted">Un non-premium est un adhérent sans statut premium en cours (fiche, Adhérents). Le statut est donné d'office quand son compte est validé, jusqu'au 1er septembre suivant. Sans l'application, il paie par carte avec son QR code (Suivi).</p>
      <Switch label="Double tarification" checked={!!a.dualPrice} disabled={off}
        hint="Cochée : les non-premium paient le prix non premium de chaque produit. Décochée : tout le monde paie le prix premium."
        onChange={on => void run(async () => { await bar.setTarifs({ dual: on }); await reload(); }, on ? 'Double tarification appliquée.' : 'Un seul tarif pour tous.')} />
      <form className="stack" onSubmit={e => { e.preventDefault(); void run(async () => { await bar.setTarifs({ extra: b.cents(extra ?? 0) }); await reload(); }, 'Supplément enregistré.'); }}>
        <Field label="Supplément non premium (€)" hint="Pour les produits sans prix non premium à part (Produits, crayon).">
          <NumberInput value={extra} step={0.1} min={0} max={100} onChange={setExtra} />
        </Field>
        <div className="row end"><button className="btn" disabled={off || b.cents(extra ?? 0) === a.stdExtra}>Enregistrer</button></div>
      </form>
      <Switch label="Ardoise pour les non-premium" checked={a.creditStd ?? true} disabled={off}
        hint="La règle générale. Au cas par cas, dans la fiche de chacun (Suivi) : « Ardoise permise »."
        onChange={on => void run(async () => { await bar.setTarifs({ creditStd: on }); await reload(); }, on ? 'Ardoise permise aux non-premium.' : 'Plus d\'ardoise pour les non-premium, sauf exception.')} />
    </section>
  );
}

/** Les QR codes de paiement des non-premium : en créer un, le montrer, le retirer. */
function PayLinks({ d, member, reload, onClose }: { d: BarData; member: string | null; reload: () => Promise<void>; onClose: () => void }) {
  const m = useLoad(listMembers, []);
  const std = (m.data ?? []).filter(x => x.active && !x.user_id).sort((x, y) => x.name.localeCompare(y.name, 'fr'));
  const links = d.account?.team?.links ?? [];
  const [who, setWho] = useState(member ?? '');
  const [made, setMade] = useState<{ name: string; url: string } | null>(null);
  const [run, busy] = useAction();
  const confirm = useConfirm();
  const toast = useToast();
  const nameOf = (id: string) => std.find(x => x.id === id)?.name ?? links.find(l => l.member_id === id)?.name ?? '';
  const create = async (id: string) => {
    if (links.some(l => l.member_id === id) && !await confirm({ title: `Nouveau QR code pour ${nameOf(id)} ?`, text: 'L\'ancien ne marchera plus.', ok: 'Créer' })) return;
    void run(async () => { const k = await bar.paylinkCreate(id); setMade({ name: nameOf(id), url: b.payLinkUrl(k) }); await reload(); });
  };
  if (made) {
    return (
      <Modal title={`QR code ${de(made.name)}`} onClose={onClose}>
        <div className="stack">
          <p>À envoyer à {made.name.split(' ')[0]} (WhatsApp, SMS) ou à imprimer. Il ouvre une page qui ne montre que <b>son ardoise</b>, avec le paiement par carte. <b>Il n'est montré qu'une fois</b> : si besoin, crées-en un nouveau.</p>
          <div style={{ display: 'grid', justifyItems: 'center' }}><Qr text={made.url} size={200} /></div>
          <div className="row end">
            <button className="btn" onClick={async () => { try { await navigator.clipboard.writeText(made.url); toast('Lien copié.'); } catch { toast('Copie impossible dans ce navigateur.', 'error'); } }}><Icon name="copy" />Copier le lien</button>
            <button className="btn primary" onClick={onClose}>C'est fait</button>
          </div>
        </div>
      </Modal>
    );
  }
  return (
    <Modal title="QR codes de paiement" onClose={onClose}>
      <div className="stack">
        <p className="muted">Pour un non-premium (sans compte dans l'application) : son QR code ouvre une page avec son ardoise et le paiement par carte (HelloAsso){d.online?.on ? '' : ', dès que le paiement par carte sera activé'}.</p>
        <form className="row" onSubmit={e => { e.preventDefault(); if (who) void create(who); }}>
          <select value={who} aria-label="Adhérent" onChange={e => setWho(e.target.value)} style={{ maxWidth: 260 }}>
            <option value="">Choisir un adhérent</option>
            {std.map(x => <option key={x.id} value={x.id}>{x.name}</option>)}
          </select>
          <button className="btn primary" disabled={busy || !who}>Créer le QR code</button>
        </form>
        {links.length > 0 && (
          <div className="plist">
            {links.map(l => (
              <div className="prow" key={l.member_id}>
                <span className="pname">{l.name}<small>créé le {f.shortDate(l.created_at)}{l.used_at ? `, ouvert le ${when(l.used_at)}` : ', jamais ouvert'}</small></span>
                <span className="acts">
                  <button className="btn ghost sm" disabled={busy} onClick={async () => {
                    if (await confirm({ title: `Retirer le QR code ${de(l.name)} ?`, text: 'Il ne marchera plus.', ok: 'Retirer', danger: true })) void run(async () => { await bar.paylinkRevoke(l.member_id); await reload(); }, 'QR code retiré.');
                  }}>Retirer</button>
                  <button className="btn sm" disabled={busy} onClick={() => void create(l.member_id)}>Nouveau</button>
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </Modal>
  );
}

function EditItem({ item, alcoholRule, extra, reload, onClose }: { item: BarItem | null; alcoholRule: boolean; extra?: number; reload: () => Promise<void>; onClose: () => void }) {
  const [alcohol, setAlcohol] = useState(item?.alcohol ?? false);
  const [std, setStd] = useState<number | null>(item?.price_std != null ? item.price_std / 100 : null);
  const [name, setName] = useState(item?.name ?? '');
  const [emoji, setEmoji] = useState(item?.emoji ?? '');
  const [price, setPrice] = useState<number | null>(item ? item.price / 100 : null);
  const [active, setActive] = useState(item?.active ?? true);
  const [run, busy] = useAction();
  return (
    <Modal title={item ? item.name : 'Nouveau produit'} onClose={onClose}>
      <form className="stack" onSubmit={e => { e.preventDefault(); void run(async () => { await bar.saveItem({ id: item?.id, name, emoji, price: b.cents(price ?? 0), active, ...(alcoholRule ? { alcohol } : {}), ...(extra !== undefined ? { price_std: std === null ? null : b.cents(std) } : {}) }); await reload(); }, 'Enregistré.').then(x => { if (x) onClose(); }); }}>
        <div className="form">
          <Field label="Nom"><input value={name} required maxLength={30} onChange={e => setName(e.target.value)} /></Field>
          <Field label={extra !== undefined ? 'Prix premium (€)' : 'Prix (€)'}><NumberInput value={price} step={0.01} min={0} max={100} onChange={setPrice} /></Field>
          {extra !== undefined && (
            <Field label="Prix non premium (€)" hint={`Vide : prix premium + ${b.money(extra)}`}>
              <NumberInput value={std} step={0.01} min={0} max={100} placeholder={price === null ? '' : String((b.cents(price) + extra) / 100).replace('.', ',')} onChange={setStd} />
            </Field>
          )}
          <Field label="Symbole" hint="Un émoji, facultatif"><input value={emoji} maxLength={8} onChange={e => setEmoji(e.target.value)} /></Field>
        </div>
        <Switch label="Proposé à la buvette" checked={active} onChange={setActive} />
        {alcoholRule && <Switch label="Boisson alcoolisée" checked={alcohol} onChange={setAlcohol} hint="Jamais sur l'ardoise si la règle de l'alcool est activée." />}
        <div className="row end"><button type="button" className="btn" onClick={onClose}>Annuler</button><button className="btn primary" disabled={busy || !name.trim() || price === null}>Enregistrer</button></div>
      </form>
    </Modal>
  );
}

// ── Tablettes du comptoir ────────────────────────────────────────────────────

function Kiosks() {
  const q = useLoad(() => bar.kiosks(), []);
  const [name, setName] = useState('');
  const [link, setLink] = useState<{ name: string; url: string } | null>(null);
  const [run, busy] = useAction();
  const confirm = useConfirm();
  const toast = useToast();
  return (
    <section className="card">
      <h2>Tablettes du comptoir</h2>
      <p className="muted">Une tablette n'a pas de compte : elle ouvre un lien, note les consos, et ne voit ni les soldes ni les paiements.</p>
      {!q.data ? <State loading={q.loading} error={q.error} onRetry={q.reload} /> : (
        <div className="plist" style={{ marginTop: 8 }}>
          {q.data.map((k: Kiosk) => (
            <div className="prow" key={k.id}>
              <span className="pname">{k.name}<small>{k.used_at ? `utilisée le ${when(k.used_at)}` : 'jamais utilisée'}</small></span>
              <button className="btn ghost sm" disabled={busy} onClick={async () => {
                if (await confirm({ title: `Retirer ${k.name} ?`, text: 'Son lien ne marchera plus. Les consos déjà notées restent.', ok: 'Retirer', danger: true })) void run(async () => { await bar.revokeKiosk(k.id); await q.reload(); }, 'Accès retiré.');
              }}>Retirer</button>
            </div>
          ))}
        </div>
      )}
      <form className="row" style={{ marginTop: 10 }} onSubmit={e => { e.preventDefault(); void run(async () => { const k = await bar.createKiosk(name); setLink({ name: name.trim(), url: kioskLink(k) }); setName(''); await q.reload(); }); }}>
        <input style={{ maxWidth: 220 }} placeholder="Tablette du bar" aria-label="Nom de la tablette" maxLength={40} value={name} onChange={e => setName(e.target.value)} />
        <button className="btn" disabled={busy || !name.trim()}>Créer un accès</button>
      </form>
      {link && (
        <Modal title={link.name} onClose={() => setLink(null)}>
          <div className="stack">
            <p>Sur la tablette, scanne ce QR code ou ouvre ce lien. <b>Il n'est montré qu'une fois</b> : garde-le pour toi, il permet de noter des consos pour tout le monde.</p>
            <div style={{ display: 'grid', justifyItems: 'center' }}><Qr text={link.url} size={200} /></div>
            <div className="row end">
              {isDemo && <span className="muted" style={{ marginRight: 'auto' }}>Démo : choisis plutôt « tablette du comptoir » en haut.</span>}
              <button className="btn" onClick={async () => { try { await navigator.clipboard.writeText(link.url); toast('Lien copié.'); } catch { toast('Copie impossible dans ce navigateur.', 'error'); } }}><Icon name="copy" />Copier le lien</button>
              <button className="btn primary" onClick={() => setLink(null)}>C'est fait</button>
            </div>
          </div>
        </Modal>
      )}
    </section>
  );
}
