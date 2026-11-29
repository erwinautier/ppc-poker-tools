/**
 * Parcours « Connaître le règlement » : une situation de tournoi, « que dit le règlement ? »,
 * quatre choix, puis la correction avec l'article du ROPTA. Pas de leçon : uniquement des séries.
 */
import { useMemo, useRef, useState } from 'react';
import { NIVEAUX, ROPTA_VERSION, SERIES, type Serie, articleLabel, niveauOf, seriesOf } from '../content/reglement';
import { useAccess } from '../lib/account';
import { type ItemResult, PASS_THRESHOLD, type Store, getStore, isValidated, lessonProgress, setName, updateLesson, useStore } from '../lib/progress';
import { go } from '../lib/router';
import { PokerTable } from './PokerTable';
import { Header, SavedLine } from './Screens';
const pdf = () => import('../lib/pdf');

const N_QUESTIONS = SERIES.reduce((a, s) => a + s.questions.length, 0);
const BLURB = 'Des situations de tournoi et une seule question : que dit le règlement ? Quatre niveaux, du joueur au directeur de tournoi, d’après le règlement officiel de la FFPA (ROPTA).';

/** Bonnes réponses nécessaires pour valider une série (6 sur 8). */
const needed = (s: Serie) => Math.ceil(PASS_THRESHOLD * s.questions.length);
const played = (store: Store, s: Serie) => (store.lessons[s.id]?.attempts ?? 0) > 0;
const scoreOf = (store: Store, s: Serie) => Math.round((store.lessons[s.id]?.best ?? 0) * s.questions.length);

/** Le mémo PDF d'un niveau se débloque quand ses trois séries ont été jouées (il donne toutes les réponses). */
export function memoUnlocked(store: Store, niveau: number): boolean {
  return seriesOf(niveau).every(s => played(store, s));
}
export async function downloadMemo(niveau: number) {
  const n = NIVEAUX.find(x => x.id === niveau)!;
  await (await pdf()).downloadMemoReglement(n, seriesOf(niveau));
}

function shuffle<T>(a: T[]): T[] {
  const b = [...a];
  for (let i = b.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [b[i], b[j]] = [b[j], b[i]]; }
  return b;
}

// ── Carte sur l'accueil de l'Académie ──────────────────────────────────────

export function ReglementCard() {
  const store = useStore();
  const access = useAccess();
  // Réservé aux adhérents, comme l'Exploration.
  const locked = access !== 'member' && access !== 'checking';
  const validated = SERIES.filter(s => isValidated(store.lessons[s.id])).length;
  const started = SERIES.some(s => played(store, s));
  const next = SERIES.find(s => !isValidated(store.lessons[s.id]));
  const cta = locked ? 'Réservé aux adhérents du club' : !started ? 'Commencer' : next ? `Reprendre · série ${next.code} : ${next.title}` : 'Parcours terminé · revoir';
  return (
    <button className={`card parcours-card${locked ? ' locked' : ''}`} onClick={() => go({ name: 'reglement' })}>
      <div className="row">
        <span className="pc-ico" aria-hidden="true">⚖️</span>
        <div className="grow">
          <div className="row between"><strong className="pc-title">Connaître le règlement</strong><span className="pill">{locked ? '🔒 Adhérents' : 'Tous niveaux'}</span></div>
          <div className="muted small">{N_QUESTIONS} situations · {SERIES.length} séries · {NIVEAUX.length} niveaux</div>
        </div>
      </div>
      <p className="small">{BLURB}</p>
      {started && (
        <div>
          <div className="row between"><span className="muted small">Ta progression</span><span className="muted small">{validated} / {SERIES.length} séries validées</span></div>
          <div className="bar" style={{ marginTop: 6 }}><div style={{ width: `${(validated / SERIES.length) * 100}%` }} /></div>
        </div>
      )}
      <span className="pc-cta">{cta} →</span>
    </button>
  );
}

// ── Page du parcours ───────────────────────────────────────────────────────

export function ReglementHome() {
  const store = useStore();
  const validated = SERIES.filter(s => isValidated(store.lessons[s.id])).length;
  const started = SERIES.some(s => played(store, s));
  const resume = SERIES.find(s => !isValidated(store.lessons[s.id]));
  const [open, setOpen] = useState<number[]>(() => [resume?.niveau ?? 1]);
  const [busy, setBusy] = useState<number | null>(null);
  const toggle = (n: number) => setOpen(o => (o.includes(n) ? o.filter(x => x !== n) : [...o, n]));

  return (
    <div className="stack">
      <Header title="Connaître le règlement" sub="Que dit le règlement ? Des situations de tournoi" />
      <button className="btn ghost sm" style={{ alignSelf: 'flex-start' }} onClick={() => go({ name: 'academie' })}>← Tous les parcours</button>
      <div>
        <div className="row between"><span className="muted small">Ta progression</span><span className="muted small">{validated} / {SERIES.length} séries validées</span></div>
        <div className="bar" style={{ marginTop: 6 }}><div style={{ width: `${(validated / SERIES.length) * 100}%` }} /></div>
      </div>
      {!started && <p className="muted small">Chaque série raconte {SERIES[0].questions.length} situations, de la plus simple à la plus pointue. À chaque fois : que dit le règlement ? La correction donne la règle et l’article du ROPTA. Une série est validée à {needed(SERIES[0])} bonnes réponses sur {SERIES[0].questions.length}.</p>}

      {resume && (
        <button className="resume" onClick={() => go({ name: 'serie', id: resume.id })}>
          <div className="k">{!started ? 'Commencer le parcours' : played(store, resume) ? 'Retenter la série' : 'Série suivante'}</div>
          <div className="t">Série {resume.code} · {resume.title}</div>
        </button>
      )}

      {NIVEAUX.map(n => {
        const ss = seriesOf(n.id);
        const v = ss.filter(s => isValidated(store.lessons[s.id])).length;
        const on = ss.some(s => played(store, s));
        const isOpen = open.includes(n.id);
        const memo = memoUnlocked(store, n.id);
        return (
          <div key={n.id} className="module">
            <button className="module-head" onClick={() => toggle(n.id)} aria-expanded={isOpen}>
              <span className={`status-ico ${v === ss.length ? 'ok' : on ? 'on' : ''}`}>{v === ss.length ? '✓' : on ? '◐' : '○'}</span>
              <div className="grow">
                <div className="n">Niveau {n.id}</div>
                <div className="t">{n.title}</div>
              </div>
              <span className="muted small">{v}/{ss.length}</span>
              <span className="muted">{isOpen ? '▾' : '▸'}</span>
            </button>
            {isOpen && (
              <>
                <div className="rg-niveau-sub muted small">{n.sub}</div>
                {ss.map(s => {
                  const pr = store.lessons[s.id];
                  const ok = isValidated(pr);
                  const tried = played(store, s);
                  return (
                    <button key={s.id} className="lesson-row" onClick={() => go({ name: 'serie', id: s.id })}>
                      <span className={`num ${ok ? 'ok' : tried ? 'on' : ''}`}>{s.code}</span>
                      <div className="grow">
                        <div className="title">{s.title}</div>
                        <div className="obj">{tried ? `Meilleur score : ${scoreOf(store, s)}/${s.questions.length}` : `${s.questions.length} situations`}</div>
                      </div>
                      {tried && <span className={`pill ${ok ? 'ok' : 'on'}`}>{ok ? '✓ ' : ''}{scoreOf(store, s)}/{s.questions.length}</span>}
                    </button>
                  );
                })}
                <div className="lesson-row" style={{ cursor: 'default' }}>
                  <span className="num">📄</span>
                  <div className="grow">
                    <div className="title">Mémo du niveau {n.id}</div>
                    <div className="obj">{memo ? 'Toutes les règles du niveau, avec leurs articles' : 'Se débloque quand les trois séries ont été jouées'}</div>
                  </div>
                  {memo && <button className="btn sm" disabled={busy !== null} onClick={async () => { setBusy(n.id); try { await downloadMemo(n.id); } finally { setBusy(null); } }}>{busy === n.id ? '…' : '⬇ PDF'}</button>}
                </div>
              </>
            )}
          </div>
        );
      })}

      <AttestationReglement validated={validated} />

      <p className="muted small">Les réponses suivent le {ROPTA_VERSION}, le règlement officiel du poker de tournoi en association, écrit pour les tournois sans croupier. Un directeur de tournoi peut l’adapter dans un règlement maison, à condition de l’annoncer aux joueurs.</p>
      <SavedLine />
    </div>
  );
}

function AttestationReglement({ validated }: { validated: number }) {
  const [name, setN] = useState(getStore().name ?? '');
  const [busy, setBusy] = useState(false);
  const n = SERIES.length;
  if (validated < n) {
    return (
      <div className="card tight row">
        <span style={{ fontSize: '1.6rem' }}>🎓</span>
        <p className="muted small">Valide les {n} séries pour obtenir ton <strong>attestation « Connaît le règlement »</strong> ({validated}/{n}).</p>
      </div>
    );
  }
  const avg = SERIES.reduce((a, s) => a + (lessonProgress(s.id).best ?? 0), 0) / n;
  return (
    <div className="card stack">
      <h3>🎓 Bravo, parcours terminé !</h3>
      <p className="muted">Tu as validé les {n} séries, avec un score moyen de {Math.round(avg * 100)} %. Télécharge ton attestation « Connaît le règlement ».</p>
      <input className="search" placeholder="Prénom et nom à inscrire" value={name} onChange={e => setN(e.target.value)} aria-label="Nom sur l’attestation" />
      <button className="btn primary" disabled={busy} onClick={async () => {
        setBusy(true); setName(name.trim());
        try { await (await pdf()).downloadAttestation(name.trim(), avg, 'reglement'); } finally { setBusy(false); }
      }}>⬇ Télécharger mon attestation (PDF)</button>
    </div>
  );
}

// ── Une série ──────────────────────────────────────────────────────────────

export function SerieView({ serie }: { serie: Serie }) {
  const niveau = niveauOf(serie);
  const qs = serie.questions;
  const [run, setRun] = useState(0);
  const [i, setI] = useState(0);
  const [answers, setAnswers] = useState<(string | null)[]>(() => qs.map(() => null));
  const [done, setDone] = useState(false);
  const [before, setBefore] = useState<number | null>(null);
  const topRef = useRef<HTMLDivElement>(null);
  // Les choix sont mélangés à chaque essai ; les situations gardent leur ordre (de la plus simple à la plus pointue).
  const options = useMemo(() => qs.map(q => shuffle([q.ok, ...q.ko])), [qs, run]);

  const q = qs[i];
  const ans = answers[i];
  const last = i === qs.length - 1;
  const correct = answers.filter((a, k) => a === qs[k].ok).length;
  const nextSerie = SERIES[SERIES.findIndex(s => s.id === serie.id) + 1];
  const top = () => topRef.current?.scrollIntoView({ block: 'start', behavior: 'smooth' });

  const choose = (o: string) => { if (!ans) setAnswers(a => a.map((x, k) => (k === i ? o : x))); };
  const next = () => {
    if (!last) { setI(i + 1); top(); return; }
    const prev = lessonProgress(serie.id);
    const score = correct / qs.length;
    const results: ItemResult[] = qs.map((x, k) => ({ id: `q${k + 1}`, correct: answers[k] === x.ok, answer: answers[k] ?? '', expected: x.ok }));
    setBefore(prev.best);
    updateLesson(serie.id, {
      defiDone: true,
      defiResults: results,
      best: prev.best === null ? score : Math.max(prev.best, score),
      attempts: prev.attempts + 1,
    });
    setDone(true);
    window.scrollTo(0, 0);
  };
  const restart = () => {
    setRun(r => r + 1); setI(0); setAnswers(qs.map(() => null)); setDone(false); setBefore(null);
    window.scrollTo(0, 0);
  };

  const head = (
    <div className="header">
      <button className="icon-btn" onClick={() => go({ name: 'reglement' })} aria-label="Retour au parcours">←</button>
      <div className="grow">
        <div className="lesson-kicker">Règlement · Niveau {niveau.id} · {niveau.title}</div>
        <h1 className="lesson-title">Série {serie.code} · {serie.title}</h1>
      </div>
    </div>
  );

  if (done) {
    const passed = correct >= needed(serie);
    const improved = before !== null && correct / qs.length > before;
    return (
      <div className="stack">
        {head}
        <div className={`card stack rg-score ${passed ? 'ok' : 'ko'}`}>
          <div className="rg-score-n">{correct}<span>/{qs.length}</span></div>
          <p><strong>{passed ? 'Série validée.' : `Pas encore : il faut ${needed(serie)} bonnes réponses sur ${qs.length}.`}</strong>{' '}
            {passed ? (correct === qs.length ? 'Un sans-faute !' : 'Relis quand même les règles que tu as manquées.') : 'Relis les règles ci-dessous, puis retente ta chance : les choix seront mélangés.'}
            {improved && ' Nouveau meilleur score.'}
          </p>
        </div>
        <h3>Les règles à retenir</h3>
        <div className="module">
          {qs.map((x, k) => {
            const good = answers[k] === x.ok;
            return (
              <div key={k} className="lesson-row" style={{ cursor: 'default' }}>
                <span className={`num ${good ? 'ok' : 'ko'}`} aria-label={good ? 'Réussie' : 'Manquée'}>{good ? '✓' : '✗'}</span>
                <div className="grow">
                  <div className="title">{x.rule}</div>
                  <div className="obj">ROPTA {x.refs.map(articleLabel).join(' ; ')}</div>
                </div>
              </div>
            );
          })}
        </div>
        <div className="row wrap">
          <button className="btn primary" onClick={restart}>↻ Refaire la série</button>
          {nextSerie && <button className="btn" onClick={() => go({ name: 'serie', id: nextSerie.id })}>Série {nextSerie.code} →</button>}
          <button className="btn ghost" onClick={() => go({ name: 'reglement' })}>Retour au parcours</button>
        </div>
      </div>
    );
  }

  return (
    <div className="stack">
      {head}
      <div ref={topRef} style={{ scrollMarginTop: 12 }}>
        <div className="runner-top">
          <span className="muted small" style={{ whiteSpace: 'nowrap' }}>Situation {i + 1} / {qs.length}</span>
          <div className="dots" aria-hidden="true">
            {qs.map((x, k) => <span key={k} className={answers[k] ? (answers[k] === x.ok ? 'ok' : 'ko') : k === i ? 'cur' : ''} />)}
          </div>
        </div>
        <div className="card stack" key={`${run}-${i}`}>
          <div className="rg-label">La situation</div>
          <p className="rg-situation">{q.situation}</p>
          {q.scene && (
            <figure className="rg-scene">
              <PokerTable spec={q.scene.table} />
              {q.scene.note && <figcaption className="muted small center">{q.scene.note}</figcaption>}
            </figure>
          )}
          <div className="prompt">Que dit le règlement ?</div>
          <div className="options">
            {options[i].map(o => {
              let cls = 'opt';
              if (ans) { if (o === q.ok) cls += ' right'; else if (o === ans) cls += ' wrong'; }
              return <button key={o} className={cls} disabled={!!ans} onClick={() => choose(o)}>{o}</button>;
            })}
          </div>
          {ans && (
            <div className={`feedback ${ans === q.ok ? 'ok' : 'ko'}`}>
              <div className="verdict">{ans === q.ok ? 'Bonne réponse' : 'Ce n’est pas ça'}</div>
              <div><strong>Pourquoi.</strong> {q.why}</div>
              <div className="rg-refs">{q.refs.map(r => <span key={r} className="rg-ref">ROPTA {articleLabel(r)}</span>)}</div>
            </div>
          )}
          {ans && (
            <div className="row" style={{ justifyContent: 'flex-end' }}>
              <button className="btn primary" onClick={next}>{last ? 'Voir mon score' : 'Question suivante →'}</button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
