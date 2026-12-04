/**
 * Fusion de deux fiches de la même personne (017_club_merge.sql) : un deuxième
 * compte, ou une fiche d'invité puis celle de son compte validé. Tournois, points,
 * ardoise et paiements passent sur une seule fiche. Ou bien : les tournois joués
 * en invité (inscription sans fiche) passent sur la fiche.
 */
import { useState } from 'react';
import { accountName, key, nameScore } from '../lib/accounts';
import { MissingRpc, messageOf } from '../lib/api';
import { dueClass, money, signedDue } from '../lib/bar';
import { api, useLoad } from '../lib/club';
import * as f from '../lib/format';
import type { Account, Member } from '../lib/types';
import { Choice, Empty, Icon, Modal, useAction } from './ui';

interface Counts { entries: number; played: number; lines: number; due: number; pending: number }
export interface MergePlan { keep: string; drop: string; name: string; accounts: number; counts: Record<string, Counts> }
export interface Guest { name: string; entries: number; last: string }

const SCRIPT = 'Pour fusionner des fiches, un administrateur doit exécuter club-manager/supabase/017_club_merge.sql dans Supabase (SETUP.md).';

export function MergeMember({ m, members, accounts, done, onClose }: {
  m: Member; members: Member[]; accounts: Map<string, Account>; done: () => Promise<void>; onClose: () => void;
}) {
  const [mode, setMode] = useState<'member' | 'guest'>('member');
  const [search, setSearch] = useState('');
  const [other, setOther] = useState<Member | null>(null);
  const [guest, setGuest] = useState<Guest | null>(null);
  const [plan, setPlan] = useState<MergePlan | null>(null);
  const [claim, setClaim] = useState<number | null>(null);
  const [nameOf, setNameOf] = useState<'mine' | 'other'>('mine');
  const [problem, setProblem] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [run, busy] = useAction();
  const guests = useLoad(() => api.rpc<Guest[] | null>('club_guest_names').then(x => x ?? []), []);
  const missing = guests.error !== null && /dernier script SQL/.test(guests.error);

  const back = () => { setOther(null); setGuest(null); setPlan(null); setClaim(null); setProblem(null); };
  const ask = async (fn: () => Promise<void>) => {
    setChecking(true);
    setProblem(null);
    try { await fn(); } catch (e) { setProblem(e instanceof MissingRpc ? SCRIPT : messageOf(e)); } finally { setChecking(false); }
  };
  const pickMember = (x: Member) => {
    setOther(x);
    setNameOf('mine');
    void ask(async () => setPlan(await api.rpc<MergePlan>('club_merge_members', { p_keep: m.id, p_drop: x.id, p_dry: true })));
  };
  const pickGuest = (g: Guest) => {
    setGuest(g);
    void ask(async () => setClaim((await api.rpc<{ entries: number }>('club_claim_guest', { p_member: m.id, p_name: g.name, p_dry: true })).entries));
  };

  const finalName = nameOf === 'other' && other ? other.name : m.name;
  const merge = () => run(async () => {
    await api.rpc('club_merge_members', { p_keep: m.id, p_drop: other!.id, p_name: finalName });
    await done();
    onClose();
  }, `Fiches fusionnées : ${finalName}.`);
  const attach = () => run(async () => {
    await api.rpc('club_claim_guest', { p_member: m.id, p_name: guest!.name });
    await done();
    onClose();
  }, `${f.plural(claim ?? 0, 'tournoi')} rattaché${(claim ?? 0) > 1 ? 's' : ''} à ${m.name}.`);

  const q = key(search);
  const candidates = members.filter(x => x.id !== m.id && (!q || key(x.name).includes(q)))
    .sort((a, b) => nameScore(m.name, b.name) - nameScore(m.name, a.name) || a.name.localeCompare(b.name, 'fr'));
  const guestList = (guests.data ?? []).filter(g => !q || key(g.name).includes(q))
    .sort((a, b) => nameScore(m.name, b.name) - nameScore(m.name, a.name));
  const who = (x: Member) => {
    const a = accounts.get(x.id);
    return x.user_id ? `compte ${a ? accountName(a) : 'relié'}${a?.email ? `, ${a.email}` : ''}` : 'sans compte';
  };

  return (
    <Modal title={`Fusionner avec ${m.name}`} onClose={onClose} wide>
      <div className="stack">
        {!other && !guest && <>
          <p className="muted">Une même personne a deux fiches (un deuxième compte, ou une fiche d'invité puis celle de son compte), ou elle a joué des tournois comme invitée ? Tout est réuni sur une seule fiche : tournois et points au championnat, ardoise et paiements de la buvette.</p>
          <Choice label="À réunir" value={mode} onChange={x => { setMode(x); setSearch(''); }} options={[
            { value: 'member', label: 'Une autre fiche', hint: 'deuxième compte, fiche d\'invité' },
            { value: 'guest', label: 'Un invité des tournois', hint: 'inscrit à son nom, sans fiche' },
          ]} />
          <input placeholder={mode === 'member' ? 'Rechercher une fiche' : 'Rechercher un invité'} aria-label="Rechercher" value={search} onChange={e => setSearch(e.target.value)} />
          {mode === 'member' && (candidates.length === 0 ? <Empty title="Personne à ce nom" /> : (
            <div className="picks" style={{ maxHeight: '36dvh' }}>
              {candidates.map(x => (
                <button key={x.id} type="button" className={`pick ${nameScore(m.name, x.name) > 0 ? 'on' : ''}`} onClick={() => pickMember(x)}>
                  {x.name}<small>{[x.user_id ? 'Compte relié' : 'Sans compte', !x.active && 'ancien adhérent', nameScore(m.name, x.name) > 0 && 'nom proche'].filter(Boolean).join(', ')}</small>
                </button>
              ))}
            </div>
          ))}
          {mode === 'guest' && (missing ? <p className="muted">{SCRIPT}</p> : guests.loading && !guests.data ? <p className="muted">Chargement des invités…</p> : guestList.length === 0 ? <Empty title={search ? 'Aucun invité à ce nom' : 'Aucun invité dans les tournois'} /> : (
            <div className="picks" style={{ maxHeight: '36dvh' }}>
              {guestList.map(g => (
                <button key={g.name} type="button" className={`pick ${nameScore(m.name, g.name) > 0 ? 'on' : ''}`} onClick={() => pickGuest(g)}>
                  {g.name.trim()}<small>{f.plural(g.entries, 'tournoi')}, dernier le {f.shortDate(g.last)}</small>
                </button>
              ))}
            </div>
          ))}
        </>}

        {checking && <p className="muted">Vérification…</p>}
        {problem && <div className="card warn"><p>{problem}</p></div>}

        {other && plan && (() => {
          const keep = plan.keep === m.id ? m : other;
          const drop = keep === m ? other : m;
          const c = (x: Member) => plan.counts[x.id];
          const total = { entries: c(m).entries + c(other).entries, due: c(m).due + c(other).due, pending: c(m).pending + c(other).pending };
          return <>
            <div className="mergecols">
              {[m, other].map(x => (
                <div key={x.id} className="mergecol">
                  <b>{x.name}</b>
                  <small>{who(x)}{!x.active && ', ancien adhérent'}</small>
                  <dl className="deflist">
                    <div><dt>Tournois</dt><dd>{c(x).entries}</dd></div>
                    <div><dt>Buvette</dt><dd className={dueClass(c(x).due)}>{c(x).lines === 0 && c(x).due === 0 ? 'aucune conso' : signedDue(c(x).due)}</dd></div>
                  </dl>
                </div>
              ))}
            </div>
            {other.name !== m.name && <Choice label="Nom gardé" value={nameOf} onChange={setNameOf} options={[
              { value: 'mine', label: m.name, hint: 'garder ce nom' }, { value: 'other', label: other.name, hint: 'garder ce nom' },
            ]} />}
            <div className="card note stack" style={{ gap: 6 }}>
              <p>Après la fusion, <b>{finalName}</b> : {f.plural(total.entries, 'tournoi')}, solde de la buvette <b className={dueClass(total.due)}>{signedDue(total.due)}</b>{total.pending > 0 ? `, avant ${money(total.pending)} de paiements déclarés à valider` : ''}.</p>
              {plan.accounts === 1 && <p className="muted">La fiche reliée au compte reste : la personne se connecte comme avant. L'autre fiche disparaît.</p>}
              {plan.accounts === 2 && <p className="muted">Les deux fiches ont un compte : celui de la fiche « {drop.name} » ({who(drop)}) n'ouvrira plus le club. Il passe avec les comptes refusés, d'où tu peux le supprimer.</p>}
              {plan.accounts === 0 && <p className="muted">Aucune des deux fiches n'a de compte : la personne pourra en relier un plus tard.</p>}
              <p className="muted">C'est définitif : on ne pourra plus séparer les deux fiches.</p>
            </div>
            <div className="row end">
              <button type="button" className="btn" onClick={back}>Retour</button>
              <button type="button" className="btn primary" disabled={busy} onClick={() => void merge()}><Icon name="check" />Fusionner les fiches</button>
            </div>
          </>;
        })()}
        {other && !plan && !checking && <div className="row end"><button type="button" className="btn" onClick={back}>Retour</button></div>}

        {guest && claim !== null && <>
          <div className="card note"><p>{f.plural(claim, 'tournoi')} de l'invité « {guest.name.trim()} » {claim > 1 ? 'passent' : 'passe'} sur la fiche de <b>{m.name}</b>, à son nom : ses résultats comptent alors pour son classement.</p></div>
          <div className="row end">
            <button type="button" className="btn" onClick={back}>Retour</button>
            <button type="button" className="btn primary" disabled={busy} onClick={() => void attach()}><Icon name="check" />Rattacher à {m.name}</button>
          </div>
        </>}
        {guest && claim === null && !checking && <div className="row end"><button type="button" className="btn" onClick={back}>Retour</button></div>}
      </div>
    </Modal>
  );
}
