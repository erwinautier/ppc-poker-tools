/**
 * La page du QR code de paiement d'un non-premium (011) : sans compte, elle ne montre que
 * son ardoise, ses dernières consos, et le paiement par carte (HelloAsso).
 */
import { useState } from 'react';
import { bar, isDemo, useLoad } from '../lib/club';
import * as b from '../lib/bar';
import { Choice, Empty, Field, Icon, Loading, Modal, NumberInput, useAction } from '../components/ui';
import { LineRow } from './Bar';

export function PayLinkPage({ k }: { k: string }) {
  const q = useLoad(() => bar.paylinkInfo(k), [k]);
  const [run, busy] = useAction();
  const [ahead, setAhead] = useState(false);
  if (!q.data) {
    if (q.loading) return <Loading />;
    return <Empty title="QR code non valable">{q.error ?? 'Demande-en un nouveau à l\'équipe de la buvette.'}</Empty>;
  }
  const d = q.data, s = b.totals(d.slate);
  const pay = (amount?: number) => run(async () => {
    const url = await bar.payByLink(k, amount);
    if (url) { location.assign(url); return; }
    setAhead(false);
    await q.reload();
  }, isDemo ? 'Démo : paiement simulé, comme au retour de HelloAsso.' : undefined);
  return (
    <div className="stack" style={{ maxWidth: 560, margin: '0 auto' }}>
      <div className="pagehead" style={{ marginBottom: 0 }}><div><h1>Buvette</h1><p>{d.name}</p></div></div>
      <section className="card barhero">
        <div className="stack" style={{ gap: 4 }}>
          <p className="muted">{s.due < 0 ? 'Ton avance' : 'Ton ardoise'}</p>
          <p className={`barsum ${b.dueClass(s.due)}`}>{b.signedDue(s.due)}</p>
          {s.pending > 0 && <p className="muted">dont {b.money(s.pending)} en attente de validation</p>}
          {!d.credit && <p className="muted"><span className="tag live">Ardoise fermée</span> Paie tes consos tout de suite, au comptoir.</p>}
        </div>
        {d.online && (s.open >= b.ONLINE_MIN || d.prepaid) && (
          <div className="row">
            {s.open >= b.ONLINE_MIN && <button className="btn primary big" disabled={busy} onClick={() => void pay()}><Icon name="card" />Payer {b.money(s.open)} par carte</button>}
            {d.prepaid && <button className={`btn big ${s.open >= b.ONLINE_MIN ? '' : 'primary'}`} disabled={busy} onClick={() => setAhead(true)}><Icon name="plus" />Payer d'avance</button>}
          </div>
        )}
      </section>
      {!d.online && <p className="muted">Le paiement par carte n'est pas encore ouvert. {d.payInfo}</p>}
      {d.online && s.open <= 0 && !d.prepaid && <p className="muted">Rien à payer pour l'instant.</p>}
      <section className="card">
        <h2>Mes dernières consos</h2>
        {d.lines.length === 0 ? <p className="muted">Aucune.</p> : <div className="plist">{d.lines.map(l => <LineRow key={l.id} l={l} />)}</div>}
      </section>
      <p className="muted">Ce QR code est personnel : ne le partage pas. Le paiement se fait sur HelloAsso, la plateforme des associations : ta carte n'est saisie que chez eux, et leur contribution volontaire est facultative.</p>
      {ahead && <Ahead busy={busy} onPay={a => void pay(a)} onClose={() => setAhead(false)} />}
    </div>
  );
}

function Ahead({ busy, onPay, onClose }: { busy: boolean; onPay: (amount: number) => void; onClose: () => void }) {
  const [amount, setAmount] = useState<number | null>(10);
  const c = b.cents(amount ?? 0), ok = c >= b.ONLINE_MIN && c <= b.TOPUP_MAX;
  return (
    <Modal title="Payer d'avance" small onClose={onClose}>
      <form className="stack" onSubmit={e => { e.preventDefault(); if (ok) onPay(c); }}>
        <Choice label="Montant" value={String(c)} onChange={v => setAmount(Number(v) / 100)} options={b.TOPUPS.map(t => ({ value: String(t), label: b.money(t) }))} />
        <Field label="Ou un autre montant (€)" hint="De 1 € à 200 €"><NumberInput value={amount} step={1} min={1} max={200} onChange={setAmount} /></Field>
        <p className="muted">Tes prochaines consos seront prises sur cette avance. Elle t'est remboursée en totalité, sur simple demande à la trésorerie.</p>
        <div className="row end"><button type="button" className="btn" onClick={onClose}>Annuler</button><button className="btn primary" disabled={busy || !ok}><Icon name="card" />Payer {b.money(c)} sur HelloAsso</button></div>
      </form>
    </Modal>
  );
}
