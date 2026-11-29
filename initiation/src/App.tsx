import { lessonById, parcoursOf } from './content';
import { LessonView } from './components/LessonView';
import { Academie, Fiches, Lexique, MembersOnly, Parcours, membersOnly } from './components/Screens';
import { ReglementHome, SerieView } from './components/Reglement';
import { serieById } from './content/reglement';
import { useAccess } from './lib/account';
import { getStore } from './lib/progress';
import { go, useRoute } from './lib/router';

export default function App() {
  const route = useRoute();
  const lesson = route.name === 'lecon' ? lessonById(route.id) : undefined;
  const serie = route.name === 'serie' ? serieById(route.id) : undefined;
  const showNav = route.name !== 'lecon' && route.name !== 'serie';
  const access = useAccess();
  // L'Exploration (parcours et leçons) et le règlement (séries) : réservés aux adhérents.
  const reglement = route.name === 'reglement' || route.name === 'serie';
  const reserved = (route.name === 'parcours' && membersOnly(route.p ?? getStore().lastParcours ?? 'initiation'))
    || (!!lesson && membersOnly(parcoursOf(lesson).id))
    || reglement;
  const locked = reserved && access !== 'member';

  return (
    <>
      <div className="ppc-stripe" aria-hidden="true" />
      <div className="page">
        {locked && <MembersOnly what={reglement ? 'reglement' : 'exploration'} />}
        {route.name === 'academie' && <Academie />}
        {route.name === 'parcours' && !locked && <Parcours p={route.p} />}
        {route.name === 'lexique' && <Lexique />}
        {route.name === 'fiches' && <Fiches />}
        {route.name === 'reglement' && !locked && <ReglementHome />}
        {route.name === 'serie' && !locked && (serie
          ? <SerieView key={serie.id} serie={serie} />
          : <div className="card stack"><p>Cette série n’existe pas.</p><button className="btn" onClick={() => go({ name: 'reglement' })}>← Retour au règlement</button></div>)}
        {route.name === 'lecon' && !locked && (lesson
          ? <LessonView key={lesson.id} lesson={lesson} phase={route.phase} />
          : <div className="card stack"><p>Cette leçon n’existe pas.</p><button className="btn" onClick={() => go({ name: 'academie' })}>← Retour à l’Académie</button></div>)}
      </div>
      {showNav && (
        <nav className="bottom-nav" aria-label="Navigation">
          <div className="inner">
            <button className={route.name === 'academie' || route.name === 'parcours' || route.name === 'reglement' ? 'on' : ''} onClick={() => go({ name: 'academie' })}><span className="ico">🎓</span>Académie</button>
            <button className={route.name === 'lexique' ? 'on' : ''} onClick={() => go({ name: 'lexique' })}><span className="ico">📖</span>Lexique</button>
            <button className={route.name === 'fiches' ? 'on' : ''} onClick={() => go({ name: 'fiches' })}><span className="ico">📄</span>Mes fiches</button>
          </div>
        </nav>
      )}
    </>
  );
}
