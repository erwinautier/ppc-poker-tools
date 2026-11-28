/** Compte PPC Poker Tools : sauvegarde du carnet, vote du club et horloge des tournois. */
import { useState } from 'react';
import { Field, Icon, useAction, useConfirm } from '../components/ui';
import { club } from '../lib/club';
import { useAccess, useUser } from '../lib/session';
import { MAX_HANDS, counted, useCarnet } from '../lib/store';
import { flushBackup, retryBackup, unsaved, useBackup } from '../lib/sync';

export function Account() {
  const user = useUser();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [run, busy] = useAction();
  const confirm = useConfirm();
  return (
    <div className="stack">
      <div className="pagehead">
        <div>
          <h1>Compte</h1>
          <p>Le carnet marche sans compte. Avec un compte, il est sauvegardé et tu le retrouves sur tous tes appareils ; il en faut un aussi pour voter au club et lire l'horloge des tournois.</p>
        </div>
      </div>
      {user === undefined ? <p className="muted">Chargement…</p> : user ? (
        <section className="card stack sm">
          <p>Connecté avec <b>{user.email}</b>.</p>
          <p className="muted">C'est le même compte que dans Le Club, l'Académie, le Range Editor et le Trainer.</p>
          <AccessNote />
          <button className="btn" disabled={busy} onClick={async () => {
            if (!(await confirm({ title: 'Se déconnecter ?', text: 'Les mains sauvegardées quittent cet appareil. Elles restent dans ton compte et reviennent à ta prochaine connexion.', ok: 'Se déconnecter' }))) return;
            await run(async () => { await flushBackup(); await club.signOut(); }, 'Déconnecté');
          }}>Se déconnecter de cet appareil</button>
        </section>
      ) : (
        <form className="card stack sm" onSubmit={e => { e.preventDefault(); void run(() => club.signIn(email.trim(), password), 'Connecté'); }}>
          <Field label="Adresse e-mail"><input type="email" autoComplete="email" required value={email} onChange={e => setEmail(e.target.value)} /></Field>
          <Field label="Mot de passe"><input type="password" autoComplete="current-password" required value={password} onChange={e => setPassword(e.target.value)} /></Field>
          <button className="btn primary block" disabled={busy}><Icon name="user" />Se connecter</button>
          <p className="muted">Pas encore de compte, ou mot de passe oublié ? Tout se fait dans <a href="/club/#/compte">Le Club</a>, avec le même compte.</p>
        </form>
      )}
      <MyHands signedIn={!!user} />
    </div>
  );
}

/** Compte connecté mais pas (encore) validé : le Carnet reste sous cadenas. */
function AccessNote() {
  const access = useAccess();
  if (access === 'pending') return <p className="danger-text">Ton compte attend la validation du bureau : le Carnet s'ouvrira dès qu'il sera validé.</p>;
  if (access === 'refused') return <p className="danger-text">Ton compte n'est pas validé par le club : le Carnet est réservé aux adhérents.</p>;
  return null;
}

function MyHands({ signedIn }: { signedIn: boolean }) {
  const carnet = useCarnet();
  const b = useBackup();
  const left = unsaved(carnet);
  const n = counted(carnet.hands);
  return (
    <section className="card stack sm">
      <h2>Tes mains</h2>
      <p>{n} / {MAX_HANDS} mains dans ton carnet (celles soumises au vote du club ne comptent pas).</p>
      {!signedIn ? (
        <p className="muted">Sans compte, elles sont gardées dans ce navigateur, sur cet appareil seulement. Connecte-toi pour les sauvegarder : elles iront dans ton compte, et tu les retrouveras sur tous tes appareils.</p>
      ) : (
        <>
          <p className="muted">Ton carnet est sauvegardé dans ton compte, avec tes notes personnelles. Personne d'autre ne les voit : une main ne part que si tu l'envoies, ou si tu la soumets au vote du club (sans ta note).</p>
          {b.status === 'missing' || b.status === 'error' ? (
            <div className="stack sm">
              <p className="danger-text">Sauvegarde impossible pour l'instant. {b.message}</p>
              <p className="muted">Tes mains restent sur cet appareil en attendant.</p>
              <button className="btn" onClick={retryBackup}>Réessayer</button>
            </div>
          ) : b.refused > 0 ? (
            <p className="danger-text">{b.refused} main{b.refused > 1 ? 's' : ''} de cet appareil n'{b.refused > 1 ? 'ont' : 'a'} pas pu être sauvegardée{b.refused > 1 ? 's' : ''} : ton carnet en ligne est plein ({MAX_HANDS} mains). Supprime des mains dont tu n'as plus besoin, et elles partiront d'elles-mêmes.</p>
          ) : (
            <p className="muted"><Icon name="check" size={15} /> {left > 0 || b.status === 'busy' ? 'Sauvegarde en cours…' : 'Tout est sauvegardé.'}</p>
          )}
        </>
      )}
    </section>
  );
}
