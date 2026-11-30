/** « Modifier les mentions légales » : les informations de l'association (gestionnaires, administrateurs). */
import { useState } from 'react';
import { api, useLoad } from '../lib/club';
import { NotInstalled } from '../lib/api';
import { DEFAULT_LEGAL, LEGAL_LIMITS, cleanLegal, type LegalData, type LegalPageRow } from '../lib/legalPage';
import { Field, Icon, State, useAction, useConfirm } from '../components/ui';

interface Loaded { data: LegalData; saved: boolean; installed: boolean; updatedAt: string | null }

export function LegalPageEdit() {
  const q = useLoad(async (): Promise<Loaded> => {
    try {
      const [row] = await api.select<LegalPageRow>('club_legal_page');
      return row
        ? { data: { ...DEFAULT_LEGAL, ...row.data }, saved: true, installed: true, updatedAt: row.updated_at }
        : { data: DEFAULT_LEGAL, saved: false, installed: true, updatedAt: null };
    } catch (e) {
      // Script 013 pas encore exécuté : on montre les valeurs d'origine, sans enregistrer.
      if (e instanceof NotInstalled) return { data: DEFAULT_LEGAL, saved: false, installed: false, updatedAt: null };
      throw e;
    }
  }, []);
  if (!q.data) return <State loading={q.loading} error={q.error} onRetry={q.reload} />;
  return <Form key={q.data.updatedAt ?? 'defaut'} initial={q.data} reload={q.reload} />;
}

const FIELDS: [keyof Omit<LegalData, 'conservation'>, string, string?][] = [
  ['siege', 'Siège social', 'La commune suffit si vous ne souhaitez pas publier l\'adresse complète.'],
  ['rna', 'Numéro RNA', 'Le numéro W… du récépissé de la préfecture.'],
  ['siren', 'SIREN', 'Facultatif : laissé vide, la ligne n\'apparaît pas.'],
  ['telephone', 'Téléphone'],
  ['email', 'Courriel'],
  ['directeur', 'Directeur de la publication', 'Le représentant légal de l\'association : en général le président ou la présidente.'],
  ['responsable', 'Responsable du site', 'Facultatif : laissé vide, la ligne n\'apparaît pas.'],
];

function Form({ initial, reload }: { initial: Loaded; reload: () => Promise<void> }) {
  const [d, setD] = useState<LegalData>(initial.data);
  const [lines, setLines] = useState(initial.data.conservation.join('\n'));
  const [run, busy] = useAction();
  const confirm = useConfirm();
  const current = { ...d, conservation: lines.split('\n') };
  const plain = (x: LegalData) => JSON.stringify({ ...x, conservation: x.conservation.map(l => l.trim()).filter(Boolean) });
  const dirty = plain(current) !== plain(initial.data);

  const save = () => run(async () => {
    await api.rpc('club_save_legal', { p_data: cleanLegal(current) });
    await reload();
  }, 'Mentions légales enregistrées.');

  async function restore() {
    if (await confirm({ title: 'Reprendre les valeurs d\'origine ?', text: 'Les champs ci-dessous seront remplacés. Rien ne change sur la page tant que tu n\'as pas enregistré.', ok: 'Reprendre' })) {
      setD(DEFAULT_LEGAL);
      setLines(DEFAULT_LEGAL.conservation.join('\n'));
    }
  }

  return (
    <form onSubmit={e => { e.preventDefault(); void save(); }}>
      <div className="pagehead">
        <div>
          <h1>Mentions légales</h1>
          <p>Les informations de l'association sur la page publique. Les gestionnaires et les administrateurs peuvent les modifier.</p>
        </div>
        <a className="btn" href="/mentions-legales" target="_blank" rel="noopener"><Icon name="share" size={16} />Voir la page</a>
      </div>
      <div className="stack" style={{ maxWidth: 820 }}>
        {!initial.installed && (
          <div className="card warn"><p className="muted">
            Pour enregistrer, exécute <code>club-manager/supabase/013_club_legal_page.sql</code> dans Supabase (SETUP.md).
            En attendant, la page affiche les valeurs ci-dessous.
          </p></div>
        )}
        {initial.installed && !initial.saved && <p className="muted">La page affiche pour l'instant les valeurs d'origine ci-dessous.</p>}
        <div className="card">
          <h2>L'association</h2>
          <div className="form">
            {FIELDS.map(([k, label, hint]) => (
              <Field key={k} label={label} hint={hint} wide>
                <input value={d[k]} maxLength={LEGAL_LIMITS.field} type={k === 'email' ? 'email' : 'text'} onChange={e => setD({ ...d, [k]: e.target.value })} />
              </Field>
            ))}
          </div>
        </div>
        <div className="card">
          <h2>Durées de conservation des données</h2>
          <Field label="Une durée par ligne" wide hint={`${LEGAL_LIMITS.lines} lignes au plus, ${LEGAL_LIMITS.line} caractères chacune.`}>
            <textarea rows={7} value={lines} onChange={e => setLines(e.target.value)} />
          </Field>
        </div>
        <div className="row between">
          <button type="button" className="btn" disabled={busy} onClick={() => void restore()}><Icon name="undo" size={16} />Valeurs d'origine</button>
          <div className="row">
            <button type="button" className="btn" disabled={busy || !dirty} onClick={() => { setD(initial.data); setLines(initial.data.conservation.join('\n')); }}>Annuler les changements</button>
            <button className="btn primary" disabled={busy || !dirty || !initial.installed}>Enregistrer</button>
          </div>
        </div>
      </div>
    </form>
  );
}
