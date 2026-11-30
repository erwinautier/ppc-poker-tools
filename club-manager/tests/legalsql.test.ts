/** 013_club_legal_page.sql dans un vrai PostgreSQL : lecture pour tous, écriture par l'équipe, même nettoyage que l'écran. */
import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { DEFAULT_LEGAL, cleanLegal, type LegalData } from '../src/lib/legalPage';

const SQL = ['001_club.sql', '013_club_legal_page.sql'].map(f => readFileSync(new URL(`../supabase/${f}`, import.meta.url), 'utf8'));
let db: PGlite;
const U = { admin: 'b1', director: 'b2', alice: 'b4' } as const;
type Who = keyof typeof U | 'anon';
const uid = (w: keyof typeof U) => `00000000-0000-0000-0000-0000000000${U[w]}`;

async function as<T = Record<string, unknown>>(who: Who, sql: string, params: unknown[] = []): Promise<T[]> {
  return db.transaction(async tx => {
    await tx.exec(`set local role ${who === 'anon' ? 'anon' : 'authenticated'}`);
    await tx.query(`select set_config('request.jwt.claim.sub', $1, true)`, [who === 'anon' ? '' : uid(who)]);
    return (await tx.query<T>(sql, params)).rows;
  });
}
const save = (who: Who, data: unknown) => as<{ r: LegalData }>(who, 'select public.club_save_legal($1::jsonb) as r', [JSON.stringify(data)]).then(r => r[0].r);
const said = (x: Promise<unknown>) => x.then(() => 'accepté', (e: Error) => e.message);
/** Même réponse de l'écran (cleanLegal) et de la base. */
async function both(data: LegalData): Promise<[string | LegalData, string | LegalData]> {
  let screen: string | LegalData;
  try { screen = cleanLegal(data); } catch (e) { screen = (e as Error).message; }
  const base = await save('director', data).catch((e: Error) => e.message);
  return [screen, base];
}

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    create role anon nologin; create role authenticated nologin;
    create schema auth; grant usage on schema auth, public to anon, authenticated;
    create table auth.users (id uuid primary key, email text, email_confirmed_at timestamptz default now(), created_at timestamptz default now());
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    grant execute on function auth.uid() to anon, authenticated;
    create publication supabase_realtime;
    alter default privileges in schema public grant all on tables to anon, authenticated;
    alter default privileges in schema public grant all on functions to anon, authenticated;
    create table public.profiles (id uuid primary key references auth.users (id) on delete cascade, username text);`);
  await db.exec(SQL[0]);
  for (const k of Object.keys(U) as (keyof typeof U)[]) {
    await db.query('insert into auth.users (id, email) values ($1, $2)', [uid(k), `${k}@exemple.test`]);
    await db.query('insert into club_members (user_id, name, role) values ($1, $2, $3)', [uid(k), k, k === 'alice' ? 'member' : k]);
  }
  await db.exec(SQL[1]); await db.exec(SQL[1]);
});

describe('mentions légales', () => {
  it('rien d\'enregistré : la page garde ses valeurs ; personne n\'écrit en direct', async () => {
    expect(await as('anon', 'select * from club_legal_page')).toEqual([]);
    for (const who of ['anon', 'alice', 'admin'] as const) {
      expect(await said(as(who, `insert into club_legal_page (data) values ('{}')`))).toMatch(/permission denied/);
    }
  });
  it('les gestionnaires et les administrateurs enregistrent ; un adhérent ou un visiteur, non', async () => {
    expect(await said(save('alice', DEFAULT_LEGAL))).toMatch(/Réservé aux gestionnaires/);
    expect(await said(save('anon', DEFAULT_LEGAL))).toMatch(/permission denied/);
    expect(await save('director', { ...DEFAULT_LEGAL, telephone: '  02 96 00 00 00 ', autre: 'ignoré' })).toEqual({ ...DEFAULT_LEGAL, telephone: '02 96 00 00 00' });
    expect(await save('admin', DEFAULT_LEGAL)).toEqual(DEFAULT_LEGAL);
    // Lisible par tous, visiteurs compris.
    const [row] = await as<{ data: LegalData }>('anon', 'select data from club_legal_page');
    expect(row.data).toEqual(DEFAULT_LEGAL);
  });
  it('l\'écran et la base nettoient et refusent de la même façon', async () => {
    const cases: LegalData[] = [
      { ...DEFAULT_LEGAL, conservation: ['  une  ', '', '   ', 'deux'] },
      { ...DEFAULT_LEGAL, directeur: '  ' },
      { ...DEFAULT_LEGAL, email: 'pas-un-courriel' },
      { ...DEFAULT_LEGAL, siren: 'x'.repeat(201) },
      { ...DEFAULT_LEGAL, conservation: Array.from({ length: 21 }, (_, i) => `ligne ${i}`) },
      { ...DEFAULT_LEGAL, conservation: ['y'.repeat(301)] },
      { ...DEFAULT_LEGAL, siren: '', responsable: '' },
    ];
    for (const c of cases) {
      const [screen, base] = await both(c);
      expect(base).toEqual(screen);
    }
    expect((await both(cases[0]))[0]).toMatchObject({ conservation: ['une', 'deux'] });
  });
  it('les valeurs d\'origine sont celles de la page', () => {
    const html = readFileSync(new URL('../../hub/mentions-legales/index.html', import.meta.url), 'utf8');
    for (const v of [DEFAULT_LEGAL.siege.replace("'", "'"), DEFAULT_LEGAL.rna, DEFAULT_LEGAL.telephone, DEFAULT_LEGAL.email]) expect(html).toContain(v);
    for (const line of DEFAULT_LEGAL.conservation) expect(html).toContain(line);
  });
});
