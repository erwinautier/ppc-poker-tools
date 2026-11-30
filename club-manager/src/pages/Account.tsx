import { useState, type FormEvent } from 'react';
import { api, useClub } from '../lib/club';
import { useRoute } from '../lib/router';
import { ROLE_HINT, ROLE_LABEL } from '../lib/types';
import { Field, Icon, useAction, useToast } from '../components/ui';

export function Account() {
  const { user, me, request, account, isAdmin, refresh } = useClub();
  const [run, busy] = useAction();
  if (!user) return <Login />;
  return (
    <div className="stack" style={{ maxWidth: 560 }}>
      <div className="pagehead" style={{ marginBottom: 0 }}><div><h1>Mon compte</h1><p>{user.email}</p></div></div>
      {me ? (
        <div className="card">
          <dl className="deflist" style={{ marginBottom: 16 }}>
            <div><dt>Adhérent</dt><dd>{me.name}</dd></div>
            <div><dt>Rôle</dt><dd>{ROLE_LABEL[me.role]}</dd></div>
          </dl>
          <p className="muted" style={{ marginBottom: 16 }}>{ROLE_HINT[me.role]}.</p>
          <div className="row">
            <a className="btn" href={`#/j/${me.id}`}><Icon name="user" />Mes résultats</a>
            {isAdmin && <a className="btn" href="#/adherents"><Icon name="users" />Nommer un gestionnaire</a>}
          </div>
        </div>
      ) : account === 'ok' || account === 'refused' ? (
        <div className="card">
          <h2>{account === 'ok' ? 'Fiche inactive' : 'Compte non validé'}</h2>
          <p className="muted">{account === 'ok' ? 'Ta fiche d\'adhérent n\'est plus active.' : 'Le club n\'a pas validé ce compte.'} Si c'est une erreur, contacte le bureau du club.</p>
        </div>
      ) : <JoinForm pending={request?.name ?? null} />}
      <div><button className="btn" disabled={busy} onClick={() => run(async () => { await api.signOut(); await refresh(); })}>Se déconnecter</button></div>
    </div>
  );
}

function JoinForm({ pending }: { pending: string | null }) {
  const { refresh } = useClub();
  const [name, setName] = useState(pending ?? '');
  const [run, busy] = useAction();
  return (
    <form className="card" onSubmit={e => { e.preventDefault(); void run(async () => { await api.rpc('club_request_join', { p_name: name }); await refresh(); }, 'Nom transmis au club.'); }}>
      <h2>Compte en attente de validation</h2>
      <p className="muted" style={{ marginBottom: 14 }}>
        Un gestionnaire ou un administrateur du club doit valider ton compte. Tu pourras ensuite t'inscrire aux tournois et utiliser tous les outils.
        {pending ? ' Le club a bien reçu ton nom.' : ' Pour qu\'on te reconnaisse, indique ton nom tel que le club le connaît.'}
      </p>
      <Field label="Prénom et nom (ou pseudo au club)">
        <input value={name} maxLength={60} required onChange={e => setName(e.target.value)} />
      </Field>
      <button className="btn primary" style={{ marginTop: 14 }} disabled={busy || !name.trim()}>{pending ? 'Corriger mon nom' : 'Envoyer mon nom'}</button>
    </form>
  );
}

function Login() {
  const { refresh } = useClub();
  // #/compte?creer : lien « Créer un compte » de la page Rejoindre.
  const [mode, setMode] = useState<'login' | 'signup' | 'reset'>(useRoute().query.has('creer') ? 'signup' : 'login');
  const toast = useToast();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [username, setUsername] = useState('');
  const [info, setInfo] = useState('');
  const [run, busy] = useAction();

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setInfo('');
    void run(async () => {
      if (mode === 'login') {
        await api.signIn(email, password);
        await refresh();
        location.hash = '#/';
      } else if (mode === 'signup') {
        let confirm: boolean;
        try {
          ({ confirm } = await api.signUp(email, password, username.trim()));
        } catch (e) {
          // Une adresse a un seul compte : on propose de s'y connecter plutôt que d'échouer.
          if (!/already registered/i.test(e instanceof Error ? e.message : String(e))) throw e;
          setMode('login');
          setInfo('Un compte existe déjà avec cette adresse. Connecte-toi avec son mot de passe, ou choisis « Mot de passe oublié ».');
          return;
        }
        if (confirm) {
          setInfo('Compte créé. Ouvre le lien reçu par e-mail pour confirmer ton adresse. Le club validera ensuite ton compte.');
          setMode('login');
        } else {
          await refresh();
          toast('Compte créé. Le club va maintenant le valider.');
        }
      } else {
        await api.resetPassword(email);
        setInfo('E-mail envoyé : suis le lien pour choisir un nouveau mot de passe.');
      }
    });
  };

  return (
    <div style={{ maxWidth: 420, margin: '0 auto' }}>
      <div className="pagehead"><div>
        <h1>{mode === 'login' ? 'Connexion' : mode === 'signup' ? 'Créer un compte' : 'Mot de passe oublié'}</h1>
        <p>Le même compte que pour le Range Editor et le Poker Trainer.</p>
      </div></div>
      <form className="card stack" onSubmit={submit}>
        {info && <div className="card note" style={{ padding: 12 }}>{info}</div>}
        {mode === 'signup' && <Field label="Pseudo"><input value={username} onChange={e => setUsername(e.target.value)} required autoComplete="username" /></Field>}
        <Field label="Adresse e-mail"><input type="email" value={email} onChange={e => setEmail(e.target.value)} required autoComplete="email" /></Field>
        {mode !== 'reset' && <Field label="Mot de passe"><input type="password" value={password} onChange={e => setPassword(e.target.value)} required minLength={6} autoComplete={mode === 'login' ? 'current-password' : 'new-password'} /></Field>}
        <button className="btn primary block" disabled={busy}>{mode === 'login' ? 'Se connecter' : mode === 'signup' ? 'Créer mon compte' : 'Envoyer le lien'}</button>
      </form>
      <div className="stack" style={{ gap: 4, marginTop: 12, justifyItems: 'center' }}>
        {mode === 'login' ? (
          <>
            <button className="btn ghost sm" onClick={() => setMode('signup')}>Pas encore de compte ? En créer un</button>
            <button className="btn ghost sm" onClick={() => setMode('reset')}>Mot de passe oublié</button>
          </>
        ) : <button className="btn ghost sm" onClick={() => setMode('login')}>Retour à la connexion</button>}
      </div>
    </div>
  );
}

export function NewPassword() {
  const { doneRecovering } = useClub();
  const [password, setPassword] = useState('');
  const [run, busy] = useAction();
  const toast = useToast();
  return (
    <form className="card stack" style={{ maxWidth: 420, margin: '0 auto' }} onSubmit={e => {
      e.preventDefault();
      void run(() => api.updatePassword(password)).then(ok => { if (ok) { toast('Mot de passe modifié.'); doneRecovering(); location.hash = '#/'; } });
    }}>
      <h2>Nouveau mot de passe</h2>
      <Field label="Mot de passe" hint="Six caractères au minimum"><input type="password" minLength={6} required value={password} onChange={e => setPassword(e.target.value)} autoComplete="new-password" /></Field>
      <button className="btn primary block" disabled={busy}>Enregistrer</button>
    </form>
  );
}
