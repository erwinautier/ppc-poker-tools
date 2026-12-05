/**
 * « Sur nos réseaux » : les dernières publications Facebook et Instagram du club,
 * lues dans la base (018_club_social.sql). Aucun appel à Meta depuis le navigateur.
 * Tant que rien n'est installé ni relié, la section n'apparaît pas (sauf pour l'équipe).
 * Sur l'accueil pour les adhérents, et sur l'Agenda public pour les visiteurs.
 */
import type { CSSProperties } from 'react';
import { MissingRpc } from '../lib/api';
import { api, useClub, useLoad } from '../lib/club';
import { ago, NETWORK, type SocialFeed as Feed, type SocialPost } from '../lib/social';
import { Icon, useAction } from './ui';

export function SocialFeed({ style }: { style?: CSSProperties }) {
  const { isStaff, isAdmin, me } = useClub();
  const [run, busy] = useAction();
  const q = useLoad(() => api.rpc<Feed | null>('club_social_feed', { p_limit: 8 })
    .catch(e => { if (e instanceof MissingRpc) return null; throw e; }), [me?.id]);
  const d = q.data;
  if (!d || (d.posts.length === 0 && !isStaff)) return null;

  const now = api.now();
  const broken = (d.health?.accounts ?? []).filter(a => a.error);
  const refresh = isAdmin && (
    <button className="btn sm" disabled={busy} onClick={() => void run(async () => {
      await api.rpc('club_social_refresh');
      // La fonction lit Meta et copie les photos : quelques secondes.
      setTimeout(() => void q.reload(), 8000);
    }, 'Mise à jour demandée : les publications arrivent dans quelques secondes.')}><Icon name="undo" size={14} />Mettre à jour maintenant</button>
  );

  return (
    <section className="sec socialsec" style={style}>
      <div className="sechead" style={{ flexWrap: 'wrap' }}>
        <h2>Sur nos réseaux</h2>
        <span className="row" style={{ gap: 14 }}>
          {d.accounts.map(a => (
            <a key={a.network} className="netlink" href={a.url} target="_blank" rel="noopener noreferrer"><Icon name={a.network} size={15} />{NETWORK[a.network]}</a>
          ))}
        </span>
      </div>
      {isStaff && broken.length > 0 && (
        <div className="card warn stack" style={{ gap: 6, marginBottom: 12 }}>
          {broken.map(a => <p key={a.network}><b>{NETWORK[a.network]}</b> ne se met plus à jour : {a.error}</p>)}
          <p className="muted">Les publications déjà là restent affichées. Souvent, un jeton Meta à renouveler (SETUP.md, « Publications Facebook et Instagram »).</p>
          {refresh && <div>{refresh}</div>}
        </div>
      )}
      {d.posts.length === 0 ? (
        <div className="card note stack" style={{ gap: 8 }}>
          <p>Les dernières publications Facebook et Instagram du club apparaîtront ici une fois la liaison avec Meta faite (SETUP.md, « Publications Facebook et Instagram »). Seule l'équipe voit ce message.</p>
          {refresh && <div>{refresh}</div>}
        </div>
      ) : (
        <div className="social">{d.posts.map(p => <Post key={p.id} p={p} now={now} />)}</div>
      )}
    </section>
  );
}

function Post({ p, now }: { p: SocialPost; now: number }) {
  const net = NETWORK[p.network];
  const when = ago(p.posted_at, now);
  return (
    <a className={`spost ${p.image ? '' : 'textonly'}`} href={p.url} target="_blank" rel="noopener noreferrer" title={`Voir sur ${net}`}>
      {p.image && (
        <span className="sphoto">
          <img src={p.image} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer" />
          {p.kind === 'video' && <span className="spill"><Icon name="play" size={12} />Vidéo</span>}
          {p.kind === 'album' && <span className="spill"><Icon name="copy" size={12} />Album</span>}
        </span>
      )}
      <span className="smeta"><Icon name={p.network} size={14} />{net}{when && ` · ${when}`}</span>
      {p.caption && <span className="stext">{p.caption}</span>}
    </a>
  );
}
