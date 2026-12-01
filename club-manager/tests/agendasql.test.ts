/** 016_club_agenda.sql dans un vrai PostgreSQL : l'agenda se lit sans compte, sans rien dévoiler d'autre. */
import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';

const SQL = ['001_club.sql', '016_club_agenda.sql'].map(f => readFileSync(new URL(`../supabase/${f}`, import.meta.url), 'utf8'));
let db: PGlite;
const U = { admin: 'c1', alice: 'c4' } as const;
type Who = keyof typeof U | 'anon';
const uid = (w: keyof typeof U) => `00000000-0000-0000-0000-0000000000${U[w]}`;

async function as<T = Record<string, unknown>>(who: Who, sql: string, params: unknown[] = []): Promise<T[]> {
  return db.transaction(async tx => {
    await tx.exec(`set local role ${who === 'anon' ? 'anon' : 'authenticated'}`);
    await tx.query(`select set_config('request.jwt.claim.sub', $1, true)`, [who === 'anon' ? '' : uid(who)]);
    return (await tx.query<T>(sql, params)).rows;
  });
}
const agenda = (who: Who) => as<Record<string, unknown>>(who, 'select * from public.club_agenda()');

const DAY = 86_400_000;
const at = (days: number, h = 20) => {
  const d = new Date(Date.now() + days * DAY);
  d.setUTCHours(h, 0, 0, 0);
  return d.toISOString();
};

async function tournament(name: string, over: Record<string, unknown> = {}): Promise<string> {
  const t = { starts_at: at(7), status: 'open', visibility: 'members', venue: '', description: '', max_players: null, settings: {}, ...over };
  const { rows } = await db.query<{ id: string }>(
    `insert into club_tournaments (name, starts_at, status, visibility, venue, description, max_players, settings)
     values ($1, $2, $3, $4, $5, $6, $7, $8::jsonb) returning id`,
    [name, t.starts_at, t.status, t.visibility, t.venue, t.description, t.max_players, JSON.stringify(t.settings)]);
  return rows[0].id;
}
async function entries(tournamentId: string, list: [name: string, status: string][]) {
  for (const [name, status] of list) {
    await db.query('insert into club_entries (tournament_id, name, status) values ($1, $2, $3)', [tournamentId, name, status]);
  }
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

  const manche = await tournament('Manche 5', { starts_at: at(10), max_players: 12, venue: 'Chez un adhérent', description: 'Code de la porte : 1234' });
  await entries(manche, [['Joueur Un', 'registered'], ['Joueur Deux', 'registered'], ['Joueur Trois', 'waitlist'], ['Joueur Quatre', 'cancelled']]);
  const turbo = await tournament('Soirée Turbo', { starts_at: at(20), visibility: 'public', venue: 'Salle des associations', settings: { format: 'sng' } });
  await entries(turbo, [['Joueur Un', 'registered']]);
  await tournament('Heads-up d\'hiver', { starts_at: at(3), status: 'closed', settings: { format: 'hu' } });
  await tournament('Manche 4', { starts_at: at(-1), status: 'running', settings: { format: 'inconnu' } });
  await tournament('Brouillon', { starts_at: at(5), status: 'draft', visibility: 'public' });
  await tournament('Annulé', { starts_at: at(6), status: 'cancelled', visibility: 'public' });
  await tournament('Oublié', { starts_at: at(-2), status: 'open' });
  await tournament('Manche 3', { starts_at: at(-30), status: 'finished', visibility: 'public' });
});

describe('agenda public', () => {
  it('un visiteur voit tous les tournois à venir et en cours, publics ou réservés, dans l\'ordre', async () => {
    const rows = await agenda('anon');
    expect(rows.map(r => r.name)).toEqual(['Manche 4', 'Heads-up d\'hiver', 'Manche 5', 'Soirée Turbo']);
    // Brouillon, annulé, terminé, et un tournoi « ouvert » oublié d'hier : absents.
  });

  it('seulement les champs de l\'agenda : pas de noms de joueurs, ni de description', async () => {
    const rows = await agenda('anon');
    for (const r of rows) {
      expect(Object.keys(r).sort()).toEqual(['format', 'id', 'is_public', 'max_players', 'name', 'registered', 'starts_at', 'status', 'venue', 'waitlist']);
    }
    expect(JSON.stringify(rows)).not.toMatch(/Joueur|1234/);
    const manche = rows.find(r => r.name === 'Manche 5')!;
    // Inscrits et attente comptés, désinscriptions ignorées ; le lieu d'un tournoi réservé reste caché.
    expect(manche).toMatchObject({ status: 'open', format: 'mtt', registered: 2, waitlist: 1, max_players: 12, venue: '', is_public: false });
    expect(rows.find(r => r.name === 'Soirée Turbo')).toMatchObject({ format: 'sng', registered: 1, waitlist: 0, max_players: null, venue: 'Salle des associations', is_public: true });
    expect(rows.find(r => r.name === 'Heads-up d\'hiver')).toMatchObject({ status: 'closed', format: 'hu' });
    expect(rows.find(r => r.name === 'Manche 4')).toMatchObject({ status: 'running', format: 'mtt' });
  });

  it('les règles des tables ne changent pas : un visiteur ne lit en direct que les tournois publics', async () => {
    const names = (await as<{ name: string }>('anon', 'select name from club_tournaments order by name')).map(r => r.name);
    expect(names).toEqual(['Annulé', 'Manche 3', 'Soirée Turbo']);
    expect(await as('anon', `select e.name from club_entries e join club_tournaments t on t.id = e.tournament_id where t.name = 'Manche 5'`)).toEqual([]);
  });

  it('même agenda pour un adhérent et pour l\'équipe', async () => {
    const anon = await agenda('anon');
    expect(await agenda('alice')).toEqual(anon);
    expect(await agenda('admin')).toEqual(anon);
  });

  it('fonction en lecture seule, au chemin de recherche vide', async () => {
    const [f] = (await db.query<{ secdef: boolean; volatile: string; config: string[] }>(
      `select prosecdef as secdef, provolatile as volatile, proconfig as config from pg_proc where proname = 'club_agenda'`)).rows;
    expect(f).toEqual({ secdef: true, volatile: 's', config: ['search_path=""'] });
  });
});
