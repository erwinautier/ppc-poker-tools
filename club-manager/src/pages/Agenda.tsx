import { goLogin } from '../../../shared/ppc-acces.js';
import { api, isDemo, useClub, useLoad } from '../lib/club';
import { FORMAT_LABEL, type GameFormat, type TournamentStatus } from '../lib/types';
import * as f from '../lib/format';
import { Empty, Icon, State } from '../components/ui';
import { StatusTag } from '../components/cards';
import { SocialFeed } from '../components/SocialFeed';

/**
 * Un tournoi de l'agenda public (club_agenda, script 016) : la base ne renvoie rien d'autre,
 * ni noms de joueurs ni description. Lieu : seulement pour un tournoi public.
 */
export interface AgendaItem {
  id: string;
  name: string;
  starts_at: string;
  status: TournamentStatus;
  format: GameFormat;
  venue: string;
  registered: number;
  waitlist: number;
  max_players: number | null;
  is_public: boolean;
}

export async function loadAgenda(): Promise<AgendaItem[]> {
  const rows = await api.rpc<AgendaItem[]>('club_agenda');
  return (rows ?? []).map(r => ({
    ...r,
    format: r.format in FORMAT_LABEL ? r.format : 'mtt',
    venue: r.venue ?? '',
    registered: Number(r.registered) || 0,
    waitlist: Number(r.waitlist) || 0,
  }));
}

/** Les tournois par mois, dans l'ordre. */
function byMonth(list: AgendaItem[]): [string, AgendaItem[]][] {
  const out = new Map<string, AgendaItem[]>();
  for (const t of list) {
    const m = new Date(t.starts_at).toLocaleDateString('fr-FR', { month: 'long', year: 'numeric' });
    out.set(m, [...(out.get(m) ?? []), t]);
  }
  return [...out].map(([m, l]) => [m.charAt(0).toUpperCase() + m.slice(1), l]);
}

/**
 * Agenda du club, ouvert à tous (visiteurs compris) : date, heure, nom, format, places.
 * Tout le reste (inscription, détail d'un tournoi réservé, classements…) demande un compte validé.
 */
export function Agenda() {
  const { account, user } = useClub();
  const member = account === 'ok';
  const q = useLoad(loadAgenda, [], {});

  return (
    <>
      <div className="pagehead">
        <div>
          <h1>Agenda du club</h1>
          <p>Les prochains tournois du Penthièvre Poker Club.</p>
        </div>
        {member && <a className="btn" href="#/tournois"><Icon name="calendar" />Tournois et inscriptions</a>}
      </div>

      {!member && <Welcome pending={!!user} />}

      {!q.data ? <State loading={q.loading} error={q.error} onRetry={q.reload} /> : q.data.length === 0 ? (
        <div className="card"><Empty title="Aucun tournoi programmé pour l'instant">Les prochaines dates arrivent bientôt.</Empty></div>
      ) : (
        <div className="stack">
          {byMonth(q.data).map(([month, list]) => (
            <section key={month} className="card" style={{ paddingBlock: 4 }} aria-label={month}>
              <h2 className="agenda-month">{month}</h2>
              <div className="tlist">
                {list.map(t => <AgendaRow key={t.id} t={t} member={member} visitor={!user} />)}
              </div>
            </section>
          ))}
        </div>
      )}

      {/* Les adhérents la trouvent sur l'accueil. */}
      {!member && <SocialFeed style={{ marginTop: 22 }} />}
    </>
  );
}

function Welcome({ pending }: { pending: boolean }) {
  return (
    <div className="card agenda-welcome">
      {pending ? (
        <p>Ton compte attend la validation du bureau : tu pourras t'inscrire aux tournois dès qu'il sera validé.</p>
      ) : (
        <>
          <p><b>Envie de jouer ?</b> Les inscriptions, l'horloge et les classements sont réservés aux adhérents du club.</p>
          <div className="row">
            <a className="btn primary" href="#/compte">Se connecter</a>
            {!isDemo && <a className="btn" href="/rejoindre/">Rejoindre le club</a>}
          </div>
        </>
      )}
    </div>
  );
}

function AgendaRow({ t, member, visitor }: { t: AgendaItem; member: boolean; visitor: boolean }) {
  const d = new Date(t.starts_at);
  // La page d'un tournoi : pour les adhérents, ou pour tous si le tournoi est public.
  const href = member || t.is_public ? `#/t/${t.id}` : null;
  const title = href ? <a href={href}>{t.name}</a> : t.name;
  const places = t.max_players ? `${t.registered} / ${t.max_players} places` : f.plural(t.registered, 'inscription');
  return (
    <div className="titem">
      <div className="tdate" aria-hidden="true">
        <b>{d.getDate()}</b><span>{d.toLocaleDateString('fr-FR', { month: 'short' }).replace('.', '')}</span>
      </div>
      <div style={{ minWidth: 0 }}>
        <h3>{title}</h3>
        <div className="meta">
          <span>{d.toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' })}, {f.time(t.starts_at)}</span>
          <span>{FORMAT_LABEL[t.format]}</span>
          {t.venue && <span>{t.venue}</span>}
          <span className="tnum">{places}{t.waitlist > 0 && ` + ${t.waitlist} en attente`}</span>
        </div>
      </div>
      <div className="side">
        <StatusTag status={t.status} />
        {visitor && t.status === 'open' && (
          // Après la connexion, retour sur la page du tournoi pour s'inscrire.
          isDemo ? <a className="btn sm" href="#/compte">Se connecter pour s'inscrire</a>
            : <button className="btn sm" onClick={() => goLogin(`${location.origin}${location.pathname}#/t/${t.id}`)}>Se connecter pour s'inscrire</button>
        )}
      </div>
    </div>
  );
}
