import { useEffect, useRef, useSyncExternalStore } from 'react';
import { getDA, logoFile, subscribeDA, toggleDA } from '../../shared/ppc-da.js';
import { mountLock, rememberAccess, takeReturn, type Access } from '../../shared/ppc-acces.js';
import { ClubProvider, api, demo, isDemo, useClub } from './lib/club';
import { BarProvider, useBar } from './lib/barContext';
import { NOT_CONFIRMED, haReturn, todo } from './lib/bar';
import { BarReminder } from './components/BarReminder';
import { BarPage } from './pages/Bar';
import { BarCounter } from './pages/BarCounter';
import { PayLinkPage } from './pages/PayLink';
import type { DemoRole } from './lib/demoApi';
import { useRoute } from './lib/router';
import { Empty, Icon, Loading, UiProvider, useConfirm, type IconName } from './components/ui';
import { Home } from './pages/Home';
import { Tournaments } from './pages/Tournaments';
import { TournamentPage } from './pages/Tournament';
import { TournamentEdit } from './pages/TournamentEdit';
import { ClockScreen } from './pages/ClockScreen';
import { Championships } from './pages/Championships';
import { ChampionshipPage } from './pages/Championship';
import { ChampionshipEdit } from './pages/ChampionshipEdit';
import { Structures } from './pages/Structures';
import { StructureEdit } from './pages/StructureEdit';
import { Members } from './pages/Members';
import { PlayerPage } from './pages/Player';
import { Account, NewPassword } from './pages/Account';
import { JoinPageEdit } from './pages/JoinPage';
import { LegalPageEdit } from './pages/LegalPageEdit';
import { Agenda } from './pages/Agenda';

export default function App() {
  return (
    <UiProvider>
      <ClubProvider>
        <BarProvider>
          <Shell />
        </BarProvider>
      </ClubProvider>
    </UiProvider>
  );
}

function Shell() {
  const club = useClub();
  const route = useRoute();
  const [a = '', b = '', c = ''] = route.parts;

  const agendaTitle = a === 'agenda' || (a === '' && club.ready && club.account !== 'ok');
  useEffect(() => { document.title = agendaTitle ? 'Agenda du club · PPC' : 'Championnats et tournois · PPC'; }, [a, b, agendaTitle]);

  // Le reste de la suite apprend d'ici si le compte est validé ; un adhérent qui vient de se
  // connecter retourne à la page qui l'avait envoyé ici (outil sous cadenas).
  const { ready, user, account } = club;
  useEffect(() => {
    if (isDemo || !ready || !user || !account) return;
    rememberAccess(user.id, account);
    const back = takeReturn();
    if (back && account === 'ok' && back !== location.href) location.replace(back);
  }, [ready, user, account]);

  if (!club.ready) return <Loading />;
  if (!club.installed) return <NotInstalledPage />;
  if (a === 't' && b && c === 'horloge') return <ClockScreen key={b} id={b} />;
  if (club.kiosk || (a === 'buvette' && b === 'comptoir' && club.me)) return <div className="counterpage">{isDemo && <DemoBar />}<BarCounter /></div>;

  return (
    <>
      <div className="ppc-stripe" aria-hidden="true" />
      {isDemo && <DemoBar />}
      <TopBar section={a} />
      <main className="main">{club.recovering ? <NewPassword /> : page()}</main>
      <BarReminder />
    </>
  );

  function page() {
    // Sans compte validé : seules la connexion, l'agenda et la page d'un tournoi (liens de
    // « Rejoindre ») restent ouvertes ; l'horloge grand écran et la tablette du comptoir passent
    // plus haut. Le QR code de paiement d'un non-premium : sa clé suffit, sans compte (011).
    if (a === 'payer' && b) return <PayLinkPage key={b} k={b} />;
    // L'agenda : dates, formats et places des tournois à venir, sans nom de joueur (016).
    if (a === 'agenda') return <Agenda />;
    if (club.account !== 'ok' && a !== 'compte' && !(a === 't' && b && c !== 'modifier')) {
      // Retour de HelloAsso sans session : la fenêtre que l'appli installée (iPhone surtout)
      // ouvre pour le paiement. Le paiement est confirmé au serveur par HelloAsso lui-même.
      const back = haReturn(location.search);
      // L'accueil du Club (carte de l'accueil de la suite, appli installée) : l'agenda, ouvert à tous.
      return back ? <HaBack kind={back.kind} link={!!back.link} /> : a === '' ? <Agenda /> : <MembersOnly />;
    }
    const staffOnly = (node: React.ReactNode) => club.isStaff ? node : <Forbidden />;
    const adminOnly = (node: React.ReactNode) => club.isAdmin ? node : <Forbidden who="administrateurs" />;
    switch (a) {
      case '': return <Home />;
      case 'tournois': return b === 'nouveau' ? staffOnly(<TournamentEdit key="new" />) : <Tournaments />;
      case 't': return c === 'modifier' ? staffOnly(<TournamentEdit key={b} id={b} />) : <TournamentPage key={b} id={b} tab={c} />;
      case 'championnats': return b === 'nouveau' ? staffOnly(<ChampionshipEdit key="new" />) : <Championships />;
      case 'c': return c === 'modifier' ? staffOnly(<ChampionshipEdit key={b} id={b} />) : <ChampionshipPage key={b} id={b} tab={c} />;
      case 'structures': return b ? staffOnly(<StructureEdit key={b} id={b === 'nouveau' ? undefined : b} />) : staffOnly(<Structures />);
      case 'adherents': return staffOnly(<Members />);
      // Ouverte depuis Adhérents (« Gestion du club ») ou le lien « Modifier la page » de /rejoindre.
      case 'rejoindre': return adminOnly(<JoinPageEdit />);
      // Ouverte depuis Adhérents ou le lien « Modifier » de /mentions-legales.
      case 'mentions': return staffOnly(<LegalPageEdit />);
      case 'buvette': return <BarPage tab={b} />;
      case 'j': return <PlayerPage key={b} id={b} />;
      case 'compte': return <Account />;
      default: return <Home />;
    }
  }
}

const HA_BACK = {
  paid: ['Paiement transmis à HelloAsso', 'HelloAsso le confirme au club, et ton solde se met à jour tout seul dans l\'appli, en général en quelques secondes.'],
  back: ['Paiement abandonné', 'Rien n\'a été payé.'],
  error: ['Paiement non confirmé', NOT_CONFIRMED],
} as const;

/** Retour de HelloAsso là où l'on n'est pas connecté : on dit quoi faire, sans cadenas. */
function HaBack({ kind, link }: { kind: keyof typeof HA_BACK; link: boolean }) {
  const [title, text] = HA_BACK[kind];
  return (
    <Empty title={title}>
      <div className="stack" style={{ gap: 10, justifyItems: 'center', maxWidth: 460 }}>
        {/* Payé avec un QR code (sans compte) : il n'y a pas d'appli où revenir. */}
        {link ? <p>{kind === 'paid' ? 'HelloAsso le confirme au club, et ton ardoise est soldée, en général en quelques secondes. Pour vérifier, rouvre ton QR code.' : text}</p> : <>
          <p>{text}</p>
          <p className="muted">Tu viens de l'appli installée sur ton téléphone ? Ferme cette fenêtre (« OK » ou « Terminé », en haut) pour y revenir.</p>
          <a className="btn" href="#/compte">Me connecter ici</a>
        </>}
      </div>
    </Empty>
  );
}

/** Cadenas commun à la suite (shared/ppc-acces.js), dans la page du Club. */
function MembersOnly() {
  const { user, account } = useClub();
  const ref = useRef<HTMLDivElement>(null);
  const level: Access = !user ? 'visitor' : account === 'pending' || account === 'refused' ? account : 'unknown';
  useEffect(() => { if (ref.current) mountLock(ref.current, 'Le Club', { level, inline: true }); }, [level]);
  return <div ref={ref} />;
}

function Forbidden({ who = 'gestionnaires' }: { who?: string }) {
  return (
    <div className="empty">
      <b>Page réservée aux {who}</b>
      <a className="btn" href="#/">Retour à l'accueil</a>
    </div>
  );
}

const Badge = ({ n = 0, what = '', tail = 'à valider' }: { n?: number; what?: string; tail?: string }) => n > 0 ? <span className="badge"><span aria-hidden="true">{n}</span><span className="sr-only">, {n} {what}{n > 1 ? 's' : ''} {tail}</span></span> : null;

function TopBar({ section }: { section: string }) {
  const da = useSyncExternalStore(subscribeDA, getDA);
  const { isStaff, me, user, pending } = useClub();
  const { data: d } = useBar();
  const showBar = !!d && !!me;
  const barCount = todo(d);
  const member = useClub().account === 'ok';
  const items: { href: string; label: string; short?: string; icon: IconName; on: boolean; count?: number; what?: string; tail?: string; desktop?: boolean }[] = !member ? [
    // Sans compte validé : le Club est sous cadenas, il ne reste que l'agenda et la connexion.
    { href: '#/agenda', label: 'Agenda', icon: 'calendar', on: section === 'agenda' || section === '' },
    { href: '#/compte', label: user ? 'Mon compte' : 'Connexion', short: user ? 'Compte' : 'Connexion', icon: 'user', on: section === 'compte' },
  ] : [
    { href: '#/', label: 'Accueil', icon: 'home', on: section === '' },
    { href: '#/tournois', label: 'Tournois', icon: 'calendar', on: section === 'tournois' || section === 't' },
    { href: '#/championnats', label: 'Championnats', short: 'Classement', icon: 'trophy', on: section === 'championnats' || section === 'c' },
    ...(showBar ? [{ href: '#/buvette', label: 'Buvette', icon: 'cup' as const, on: section === 'buvette', count: barCount, what: 'paiement', tail: 'à traiter' }] : []),
    ...(isStaff ? [
      // Sept entrées ne tiennent pas sur un téléphone : les structures passent par la page Tournois.
      { href: '#/structures', label: 'Structures', short: 'Blindes', icon: 'layers' as const, on: section === 'structures', desktop: showBar },
      { href: '#/adherents', label: 'Adhérents', icon: 'users' as const, on: section === 'adherents', count: pending, what: 'compte' },
    ] : []),
    { href: '#/compte', label: me ? me.name.split(' ')[0] : user ? 'Mon compte' : 'Connexion', short: user ? 'Compte' : 'Connexion', icon: 'user', on: section === 'compte' },
  ];
  return (
    <>
      <header className="topbar">
        <div className="topbar-in">
          <a className="brand" href="/" title="Retour à PPC Poker Tools">
            <img src={`${import.meta.env.BASE_URL}${logoFile(da)}`} alt="" />
            <div><span>Penthièvre Poker Club</span><b>Le Club</b></div>
          </a>
          <span className="spacer" />
          <nav className="nav" aria-label="Navigation principale">
            {items.map(i => <a key={i.href} href={i.href} className={i.on ? 'on' : ''} aria-current={i.on ? 'page' : undefined}><Icon name={i.icon} size={17} />{i.label}<Badge n={i.count} what={i.what} tail={i.tail} /></a>)}
          </nav>
          <button type="button" className="ppc-da-switch" onClick={toggleDA} title="Changer de direction artistique" aria-label="Changer de direction artistique" />
        </div>
      </header>
      <nav className="bottomnav" aria-label="Navigation principale">
        {items.filter(i => !i.desktop).map(i => <a key={i.href} href={i.href} className={i.on ? 'on' : ''} aria-current={i.on ? 'page' : undefined}><Icon name={i.icon} size={21} />{i.short ?? i.label}<Badge n={i.count} what={i.what} tail={i.tail} /></a>)}
      </nav>
    </>
  );
}

function DemoBar() {
  const confirm = useConfirm();
  const { refresh } = useClub();
  return (
    <div className="demobar">
      <div className="demobar-in">
        <span>Démo : club fictif, rien n'est publié.</span>
        <label>Voir en tant que{' '}
          <select className="demorole" value={demo!.role()} onChange={e => { demo!.setRole(e.target.value as DemoRole); void refresh(); }}>
            <option value="admin">administrateur</option>
            <option value="director">gestionnaire</option>
            <option value="treasurer">trésorerie</option>
            <option value="member">adhérent</option>
            <option value="pending">nouveau compte</option>
            <option value="kiosk">tablette du comptoir</option>
            <option value="anon">visiteur</option>
          </select>
        </label>
        <button onClick={async () => { if (await confirm({ title: 'Réinitialiser la démo ?', text: 'Toutes tes modifications d\'essai seront perdues.', ok: 'Réinitialiser' })) { demo!.reset(); location.hash = '#/'; } }}>Réinitialiser</button>
        <a href={import.meta.env.BASE_URL} style={{ color: 'inherit' }}>Quitter la démo</a>
      </div>
    </div>
  );
}

function NotInstalledPage() {
  return (
    <>
      <div className="ppc-stripe" aria-hidden="true" />
      <main className="main" style={{ maxWidth: 640 }}>
        <div className="pagehead"><div>
          <h1>Bientôt ouvert</h1>
          <p>L'espace championnats et tournois du club n'est pas encore activé.</p>
        </div></div>
        <div className="card">
          <p style={{ marginBottom: 14 }}>Tu peux déjà découvrir toutes les fonctions avec un club fictif.</p>
          <div className="row">
            <a className="btn primary" href={`${import.meta.env.BASE_URL}?demo`}>Essayer la démo</a>
            <a className="btn" href="/">Retour à PPC Poker Tools</a>
          </div>
        </div>
        <p className="muted" style={{ marginTop: 16 }}>
          Pour l'administrateur : exécuter <code>club-manager/supabase/001_club.sql</code> dans Supabase (voir SETUP.md).
          {api.kind === 'cloud' && <> <button className="btn sm" onClick={() => location.reload()}>Vérifier à nouveau</button></>}
        </p>
      </main>
    </>
  );
}
