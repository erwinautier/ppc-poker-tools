import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { getDA, logoFile, subscribeDA, toggleDA } from '../../../shared/ppc-da.js';
import { PARCOURS, PARCOURS_ORDER, type ParcoursDef, lessonById, lessonLabel, moduleLabel, moduleOf } from '../content';
import type { Lesson, ParcoursId } from '../content/types';
import { TERMS, altOf, termsOfLesson } from '../content/lexique';
import { labelForId } from '../content/labels';
import { PHASE_LABEL, getStore, isValidated, lessonProgress, resetAll, setLastParcours, setName, useStore } from '../lib/progress';
import { go } from '../lib/router';
import { signIn, signOut, useAccess, useUser, messageOf } from '../lib/account';
import { flushCloud, retryCloud, useCloud } from '../lib/cloud';
import { NIVEAUX } from '../content/reglement';
import { ReglementCard, downloadMemo, memoUnlocked } from './Reglement';
const pdf = () => import('../lib/pdf');

const BASE = import.meta.env.BASE_URL;
const ORDER = PARCOURS_ORDER;

export function Header({ title, sub }: { title: string; sub: string }) {
  const da = useSyncExternalStore(subscribeDA, getDA);
  return (
    <div className="header">
      <a href="/" title="Toutes les applications du club"><img src={`${BASE}${logoFile(da)}`} alt="PPC" /></a>
      <div className="grow">
        <h1>{title}</h1>
        <div className="sub">{sub}</div>
      </div>
      <button type="button" className="ppc-da-switch" onClick={toggleDA} title="Changer de direction artistique" aria-label="Changer de direction artistique" />
    </div>
  );
}

// ── Accueil de l'Académie : choix du parcours ─────────────────────────────

/** Le parcours Exploration est réservé aux adhérents (compte validé par le club). */
export const membersOnly = (id: ParcoursId) => id === 'exploration';

export function Academie() {
  const store = useStore();
  const access = useAccess();
  return (
    <div className="stack">
      <Header title="Académie PPC" sub="Les cours interactifs du club" />
      <p className="muted small">Choisis ton parcours. Chacun a sa progression, ses fiches et son attestation.</p>
      {ORDER.map(id => {
        const def = PARCOURS[id];
        const validated = def.core.filter(l => isValidated(store.lessons[l.id])).length;
        const started = def.lessons.some(l => store.lessons[l.id]?.defiDone);
        const next = def.core.find(l => !isValidated(store.lessons[l.id]));
        const locked = membersOnly(id) && access !== 'member' && access !== 'checking';
        const cta = locked ? 'Réservé aux adhérents du club' : !started ? 'Commencer' : next ? `Reprendre · leçon ${lessonLabel(next)} : ${next.title}` : 'Parcours terminé · revoir';
        return (
          <button key={id} className={`card parcours-card${locked ? ' locked' : ''}`} onClick={() => { if (!locked) setLastParcours(id); go({ name: 'parcours', p: id }); }}>
            <div className="row">
              <span className="pc-ico" aria-hidden="true">{def.icon}</span>
              <div className="grow">
                <div className="row between"><strong className="pc-title">{def.title}</strong><span className="pill">{locked ? '🔒 Adhérents' : def.level}</span></div>
                <div className="muted small">{def.lessons.length} leçons · {def.modules.length} modules</div>
              </div>
            </div>
            <p className="small">{def.blurb}</p>
            {started && (
              <div>
                <div className="row between"><span className="muted small">Ta progression</span><span className="muted small">{validated} / {def.core.length} leçons validées</span></div>
                <div className="bar" style={{ marginTop: 6 }}><div style={{ width: `${(validated / def.core.length) * 100}%` }} /></div>
              </div>
            )}
            <span className="pc-cta">{cta} →</span>
          </button>
        );
      })}
      <ReglementCard />

      {/* Seul accès interne à la page publique « Rejoindre le club » (rejoindre/), volontairement discret. */}
      <p className="muted center small">Envie de jouer en vrai ? <a href="/rejoindre/">Rejoindre le club</a></p>

      <AccountBox />
      <ResetButton />
    </div>
  );
}

// ── Parcours ───────────────────────────────────────────────────────────────

export function Parcours({ p }: { p?: ParcoursId }) {
  const store = useStore();
  const id: ParcoursId = p ?? store.lastParcours ?? 'initiation';
  useEffect(() => { if (p) setLastParcours(p); }, [p]);
  return <ParcoursView key={id} def={PARCOURS[id]} />;
}

function ParcoursView({ def }: { def: ParcoursDef }) {
  const store = useStore();
  const { core, lessons, modules } = def;
  const validated = core.filter(l => isValidated(store.lessons[l.id])).length;
  const resume = core.find(l => !isValidated(store.lessons[l.id])) ?? lessons.find(l => !isValidated(store.lessons[l.id]));
  const resumeP = resume ? lessonProgress(resume.id) : null;
  const [openMods, setOpenMods] = useState<number[]>(() => [resume?.module ?? modules[0].id]);
  const toggle = (m: number) => setOpenMods(o => (o.includes(m) ? o.filter(x => x !== m) : [...o, m]));
  const done = validated === core.length;
  const initDone = PARCOURS.initiation.core.every(l => isValidated(store.lessons[l.id]));

  return (
    <div className="stack">
      <Header title={def.title} sub={def.sub} />
      <button className="btn ghost sm" style={{ alignSelf: 'flex-start' }} onClick={() => go({ name: 'academie' })}>← Tous les parcours</button>
      <div>
        <div className="row between"><span className="muted small">Ta progression</span><span className="muted small">{validated} / {core.length} leçons validées</span></div>
        <div className="bar" style={{ marginTop: 6 }}><div style={{ width: `${(validated / core.length) * 100}%` }} /></div>
      </div>

      {def.id === 'exploration' && validated === 0 && !lessons.some(l => store.lessons[l.id]?.defiDone) && (
        <p className="muted small">Pour les joueurs qui connaissent déjà les règles : le vocabulaire de la table en VO, les chiffres qui comptent, la pensée en ranges et les maths du sizing.</p>
      )}

      {resume && (
        <button className="resume" onClick={() => go({ name: 'lecon', id: resume.id })}>
          <div className="k">{resumeP?.defiDone ? `Reprendre · ${PHASE_LABEL[resumeP.lastPhase]}` : validated === 0 ? 'Commencer le parcours' : 'Leçon suivante'}</div>
          <div className="t">{lessonLabel(resume)} · {resume.title}</div>
        </button>
      )}

      {modules.map(m => {
        const ls = lessons.filter(l => l.module === m.id);
        const coreM = ls.filter(l => !l.bonus);
        const v = coreM.filter(l => isValidated(store.lessons[l.id])).length;
        const open = openMods.includes(m.id);
        const allBonus = coreM.length === 0;
        const vb = ls.filter(l => isValidated(store.lessons[l.id])).length;
        const allDone = allBonus ? vb === ls.length : v === coreM.length;
        const started = ls.some(l => store.lessons[l.id]?.defiDone);
        return (
          <div key={m.id} className="module">
            <button className="module-head" onClick={() => toggle(m.id)} aria-expanded={open}>
              <span className={`status-ico ${allDone ? 'ok' : started ? 'on' : ''}`}>{allDone ? '✓' : started ? '◐' : '○'}</span>
              <div className="grow">
                <div className="n">{moduleLabel(m)}</div>
                <div className="t">{m.title}</div>
              </div>
              {allBonus ? <span className="pill">bonus</span> : <span className="muted small">{v}/{coreM.length}</span>}
              <span className="muted">{open ? '▾' : '▸'}</span>
            </button>
            {open && ls.map(l => {
              const pr = store.lessons[l.id];
              const ok = isValidated(pr);
              const inProg = !ok && !!pr?.defiDone;
              return (
                <button key={l.id} className="lesson-row" onClick={() => go({ name: 'lecon', id: l.id })}>
                  <span className={`num ${ok ? 'ok' : inProg ? 'on' : ''}`}>{lessonLabel(l)}</span>
                  <div className="grow">
                    <div className="title">{l.title}{l.bonus && !allBonus && <span className="pill" style={{ marginLeft: 6 }}>bonus</span>}</div>
                    <div className="obj">{l.objective}</div>
                  </div>
                  {ok && <span className="pill ok">{Math.round((pr!.best ?? 0) * 100)} %</span>}
                  {inProg && <span className="pill on">{pr!.best !== null ? `${Math.round(pr!.best * 100)} %` : PHASE_LABEL[pr!.lastPhase]}</span>}
                </button>
              );
            })}
          </div>
        );
      })}

      <Attestation def={def} done={done} validated={validated} />

      {def.id === 'initiation' && initDone && (
        <button className="card tight row" style={{ textAlign: 'left', cursor: 'pointer' }} onClick={() => { setLastParcours('exploration'); go({ name: 'parcours', p: 'exploration' }); }}>
          <span style={{ fontSize: '1.6rem' }}>🧭</span>
          <span className="small"><strong>Prêt pour la suite ?</strong> Le parcours Exploration t’attend : vocabulaire en VO, chiffres clés, ranges et sizing.</span>
        </button>
      )}

      <SavedLine />
    </div>
  );
}

// ── Compte : sauvegarder sa progression ───────────────────────────────────

const Padlock = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="4" y="11" width="16" height="10" rx="2" /><path d="M8 11V7a4 4 0 0 1 8 0v4" />
  </svg>
);

const RESERVED = {
  exploration: { title: 'Exploration', name: 'l’Exploration', what: 'L’Exploration (vocabulaire en VO, chiffres clés, ranges, sizing) est réservée' },
  reglement: { title: 'Connaître le règlement', name: 'le parcours règlement', what: '« Connaître le règlement » (le règlement des tournois en situations) est réservé' },
};

/** À la place d'un parcours (ou d'une leçon, d'une série) réservé aux adhérents. */
export function MembersOnly({ what = 'exploration' }: { what?: keyof typeof RESERVED }) {
  const access = useAccess();
  const r = RESERVED[what];
  if (access === 'checking') return <p className="muted center">Vérification de ton compte…</p>;
  const pending = access === 'pending' || access === 'refused';
  return (
    <div className="stack">
      <Header title={r.title} sub="Parcours réservé aux adhérents" />
      <div className="card stack center" style={{ alignItems: 'center' }}>
        <span className="pc-lock static" aria-hidden="true"><Padlock /></span>
        <h3>Réservé aux adhérents du club</h3>
        <p className="muted">{pending
          ? access === 'refused' ? 'Ton compte n’est pas validé par le club. Pour toute question, écris au bureau.' : `Ton compte attend la validation du bureau : ${r.name} s’ouvrira dès qu’il sera validé.`
          : access === 'unknown' ? 'Impossible de vérifier ton compte pour l’instant. Réessaie dans un moment.'
          : `${r.what} aux adhérents du Penthièvre Poker Club. Connecte-toi avec ton compte du club.`}</p>
      </div>
      {!pending && access !== 'unknown' && <AccountBox start />}
      <p className="muted center small">Pas encore adhérent ? <a href="/rejoindre/">Rejoindre le club</a> · L’Initiation reste ouverte à tous : <a href="#/" onClick={e => { e.preventDefault(); go({ name: 'academie' }); }}>retour à l’Académie</a></p>
    </div>
  );
}

/** Une ligne en bas d'un parcours : où est gardée la progression. */
export function SavedLine() {
  const user = useUser();
  const c = useCloud();
  if (user === undefined) return null;
  if (!user) return <p className="muted center small">Ta progression est enregistrée sur cet appareil uniquement. <a href="#/" onClick={e => { e.preventDefault(); go({ name: 'academie' }); }}>Connecte-toi</a> pour la retrouver partout.</p>;
  return <p className="muted center small">{c.status === 'error' || c.status === 'missing' ? 'Sauvegarde en attente : voir l’accueil de l’Académie.' : 'Progression sauvegardée dans ton compte.'}</p>;
}

/** Accueil de l'Académie : se connecter pour sauvegarder, ou voir où en est la sauvegarde. */
function AccountBox({ start = false }: { start?: boolean }) {
  const user = useUser();
  const c = useCloud();
  const [open, setOpen] = useState(start);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  if (user === undefined) return null;
  if (user) {
    return (
      <div className="card tight stack" style={{ gap: 8 }}>
        <p className="small">Progression sauvegardée dans ton compte (<strong>{user.email}</strong>) : tu la retrouves sur tous tes appareils.</p>
        {(c.status === 'error' || c.status === 'missing') && (
          <div className="row wrap between">
            <span className="small" style={{ color: 'var(--danger)' }}>Sauvegarde impossible pour l’instant. {c.message} Ta progression reste sur cet appareil en attendant.</span>
            <button className="btn sm" onClick={retryCloud}>Réessayer</button>
          </div>
        )}
        <button className="btn ghost sm" style={{ alignSelf: 'flex-start' }} disabled={busy} onClick={async () => {
          if (!confirm('Te déconnecter de cet appareil ? Ta progression le quitte, mais reste dans ton compte : elle revient à ta prochaine connexion.')) return;
          setBusy(true);
          try { await flushCloud(); await signOut(); } catch (e) { alert(messageOf(e)); } finally { setBusy(false); }
        }}>Se déconnecter de cet appareil</button>
      </div>
    );
  }
  return (
    <div className="card tight stack" style={{ gap: 8 }}>
      <p className="muted small">Ta progression est enregistrée sur cet appareil uniquement.</p>
      {!open ? (
        <button className="btn sm" style={{ alignSelf: 'flex-start' }} onClick={() => setOpen(true)}>Tu as un compte du club ? Connecte-toi pour la sauvegarder</button>
      ) : (
        <form className="stack" style={{ gap: 8 }} onSubmit={async e => {
          e.preventDefault();
          setBusy(true); setError('');
          try { await signIn(email.trim(), password); setPassword(''); } catch (err) { setError(messageOf(err)); } finally { setBusy(false); }
        }}>
          <input className="search" type="email" autoComplete="email" required placeholder="Adresse e-mail" aria-label="Adresse e-mail" value={email} onChange={e => setEmail(e.target.value)} />
          <input className="search" type="password" autoComplete="current-password" required placeholder="Mot de passe" aria-label="Mot de passe" value={password} onChange={e => setPassword(e.target.value)} />
          {error && <p className="small" style={{ color: 'var(--danger)' }}>{error}</p>}
          <button className="btn primary" disabled={busy}>Se connecter</button>
          <p className="muted small">Le même compte que dans Le Club et le Carnet. Ta progression actuelle y sera ajoutée. Pas de compte ou mot de passe oublié ? <a href="/club/#/compte">Le Club</a> s’en occupe.</p>
        </form>
      )}
    </div>
  );
}

function ResetButton() {
  const user = useUser();
  return (
    <button className="btn ghost sm" style={{ alignSelf: 'center' }} onClick={() => {
      const where = user ? 'sur tous tes appareils (elle est aussi effacée de ton compte)' : 'sur cet appareil';
      if (confirm(`Effacer toute ta progression (tous les parcours : défis, scores, fiches débloquées) ${where} ? Cette action est définitive.`)) resetAll();
    }}>Remettre ma progression à zéro</button>
  );
}

function Attestation({ def, done, validated }: { def: ParcoursDef; done: boolean; validated: number }) {
  const [name, setN] = useState(getStore().name ?? '');
  const [busy, setBusy] = useState(false);
  const n = def.core.length;
  const what = def.id === 'exploration' ? 'attestation Exploration PPC' : 'attestation d’initiation PPC';
  if (!done) {
    return (
      <div className="card tight row">
        <span style={{ fontSize: '1.6rem' }}>🎓</span>
        <p className="muted small">Valide les {n} leçons{def.id === 'exploration' ? ' des modules A à D' : ''} pour obtenir ton <strong>{what}</strong> ({validated}/{n}).</p>
      </div>
    );
  }
  const avg = def.core.reduce((a, l) => a + (lessonProgress(l.id).best ?? 0), 0) / n;
  return (
    <div className="card stack">
      <h3>🎓 Bravo, parcours terminé !</h3>
      <p className="muted">Tu as validé les {n} leçons, avec un score moyen de {Math.round(avg * 100)} %. Télécharge ton {what}.</p>
      <input className="search" placeholder="Prénom et nom à inscrire" value={name} onChange={e => setN(e.target.value)} aria-label="Nom sur l’attestation" />
      <button className="btn primary" disabled={busy} onClick={async () => {
        setBusy(true); setName(name.trim());
        try { await (await pdf()).downloadAttestation(name.trim(), avg, def.id); } finally { setBusy(false); }
      }}>⬇ Télécharger mon attestation (PDF)</button>
    </div>
  );
}

// ── Lexique ────────────────────────────────────────────────────────────────

type LexFilter = 'tous' | ParcoursId;

export function Lexique() {
  const store = useStore();
  const access = useAccess();
  const open = access === 'member' || access === 'checking';   // sinon : Initiation seulement
  const [q, setQ] = useState('');
  const [all, setAll] = useState(false);
  const [chosen, setWhich] = useState<LexFilter>(() => (store.lastParcours === 'exploration' ? 'exploration' : 'tous'));
  const which: LexFilter = open ? chosen : 'initiation';
  const unlocked = (lesson: number) => !!store.lessons[lesson]?.bilanSeen;
  const inParcours = (lesson: number) => which === 'tous' || (which === 'exploration' ? lesson > 100 : lesson <= 100);
  const scope = TERMS.filter(t => inParcours(t.lesson));
  const nUnlocked = scope.filter(t => unlocked(t.lesson)).length;
  const norm = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  const list = useMemo(() => scope
    .filter(t => all || unlocked(t.lesson))
    .filter(t => !q || norm(`${t.term} ${t.en ?? ''} ${t.fr ?? ''} ${t.def}`).includes(norm(q)))
    .sort((a, b) => a.term.localeCompare(b.term, 'fr')), [q, all, which, store]);

  return (
    <div className="stack">
      <Header title="Lexique" sub={`${nUnlocked} mot${nUnlocked > 1 ? 's' : ''} découvert${nUnlocked > 1 ? 's' : ''} sur ${scope.length}`} />
      {open && <div className="seg three" role="tablist" aria-label="Filtrer par parcours">
        {(['tous', 'initiation', 'exploration'] as LexFilter[]).map(f => (
          <button key={f} role="tab" aria-selected={which === f} className={which === f ? 'on' : ''} onClick={() => setWhich(f)}>
            {f === 'tous' ? 'Tous' : PARCOURS[f].title}
          </button>
        ))}
      </div>}
      <input className="search" placeholder="Chercher un mot (français ou anglais)" value={q} onChange={e => setQ(e.target.value)} aria-label="Chercher dans le lexique" />
      <div className="row">
        <button className={`btn sm ${!all ? 'primary' : ''}`} onClick={() => setAll(false)}>Mes mots ({nUnlocked})</button>
        <button className={`btn sm ${all ? 'primary' : ''}`} onClick={() => setAll(true)}>Tous les mots ({scope.length})</button>
      </div>
      {list.length === 0 && (
        <p className="muted center">{nUnlocked === 0 && !all ? 'Les mots apparaissent ici au fil des bilans.' : 'Aucun mot ne correspond.'}</p>
      )}
      <div>
        {list.map(t => {
          const alt = altOf(t);
          return (
            <div key={t.key} className={`lex-item ${unlocked(t.lesson) ? '' : 'locked'}`}>
              <div><span className="tt">{t.term}</span>{alt && <span className="en">{alt}</span>}</div>
              <div className="small">{t.def}</div>
              <button className="btn ghost sm" style={{ padding: '2px 0', border: 'none', color: 'var(--accent)' }} onClick={() => go({ name: 'lecon', id: t.lesson })}>
                Leçon {labelForId(t.lesson)} · {lessonById(t.lesson)?.title}{unlocked(t.lesson) ? '' : ' (pas encore vue)'}
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ── Mes fiches ─────────────────────────────────────────────────────────────

export function Fiches() {
  const store = useStore();
  const [busy, setBusy] = useState<number | string | null>(null);
  const memos = NIVEAUX.filter(n => memoUnlocked(store, n.id));
  const total = ORDER.reduce((a, id) => a + PARCOURS[id].lessons.length, 0) + NIVEAUX.length;
  const nAvail = ORDER.reduce((a, id) => a + PARCOURS[id].lessons.filter(l => store.lessons[l.id]?.bilanSeen).length, 0) + memos.length;
  const item = (l: Lesson) => ({ lesson: l, moduleTitle: moduleOf(l).title, terms: termsOfLesson(l.id) });
  return (
    <div className="stack">
      <Header title="Mes fiches" sub={`${nAvail} fiche${nAvail > 1 ? 's' : ''} disponible${nAvail > 1 ? 's' : ''} sur ${total}`} />
      <p className="muted small">Une fiche se débloque dès que tu as vu le bilan de sa leçon. Pour le règlement, le mémo d’un niveau se débloque quand ses trois séries ont été jouées.</p>
      {ORDER.map(id => {
        const def = PARCOURS[id];
        const avail = def.lessons.filter(l => store.lessons[l.id]?.bilanSeen);
        return (
          <div key={id} className="stack" style={{ gap: 8 }}>
            <h2 style={{ marginTop: 8 }}>{def.title}</h2>
            {avail.length > 1 && (
              <button className="btn primary" disabled={busy !== null} onClick={async () => {
                setBusy(id);
                try { await (await pdf()).downloadAllFiches(avail.map(item), def.id); } finally { setBusy(null); }
              }}>⬇ {busy === id ? 'Préparation…' : `Toutes les fiches ${def.title} en un PDF (${avail.length})`}</button>
            )}
            <div className="module">
              {def.lessons.map(l => {
                const ok = !!store.lessons[l.id]?.bilanSeen;
                return (
                  <div key={l.id} className="lesson-row" style={{ cursor: 'default', opacity: ok ? 1 : 0.5 }}>
                    <span className={`num ${isValidated(store.lessons[l.id]) ? 'ok' : ''}`}>{lessonLabel(l)}</span>
                    <div className="grow">
                      <div className="title">{l.title}</div>
                      <div className="obj">{ok ? `${moduleLabel(moduleOf(l))} · ${moduleOf(l).title}` : 'Disponible après le bilan de la leçon'}</div>
                    </div>
                    {ok
                      ? <button className="btn sm" disabled={busy !== null} onClick={async () => { setBusy(l.id); try { const it = item(l); await (await pdf()).downloadFiche(it.lesson, it.moduleTitle, it.terms); } finally { setBusy(null); } }}>{busy === l.id ? '…' : '⬇ PDF'}</button>
                      : <button className="btn sm ghost" onClick={() => go({ name: 'lecon', id: l.id })}>Ouvrir</button>}
                  </div>
                );
              })}
            </div>
          </div>
        );
      })}
      <div className="stack" style={{ gap: 8 }}>
        <h2 style={{ marginTop: 8 }}>Connaître le règlement</h2>
        <div className="module">
          {NIVEAUX.map(n => {
            const ok = memoUnlocked(store, n.id);
            return (
              <div key={n.id} className="lesson-row" style={{ cursor: 'default', opacity: ok ? 1 : 0.5 }}>
                <span className="num">{n.id}</span>
                <div className="grow">
                  <div className="title">Mémo du niveau {n.id} · {n.title}</div>
                  <div className="obj">{ok ? 'Toutes les règles du niveau, avec leurs articles' : 'Disponible quand les trois séries du niveau ont été jouées'}</div>
                </div>
                {ok
                  ? <button className="btn sm" disabled={busy !== null} onClick={async () => { setBusy(`memo-${n.id}`); try { await downloadMemo(n.id); } finally { setBusy(null); } }}>{busy === `memo-${n.id}` ? '…' : '⬇ PDF'}</button>
                  : <button className="btn sm ghost" onClick={() => go({ name: 'reglement' })}>Ouvrir</button>}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
