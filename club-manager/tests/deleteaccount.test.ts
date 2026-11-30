/** 015_club_delete_account.sql : supprimer un compte refusé, et rien d'autre. */
import { readFileSync } from 'node:fs';
import { beforeAll, beforeEach, expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';

const SQL = ['001_club.sql', '002_club_accounts.sql', '014_club_mails.sql', '015_club_delete_account.sql']
  .map(f => readFileSync(new URL(`../supabase/${f}`, import.meta.url), 'utf8'));
const U = { admin: 'f1', director: 'f2', alice: 'f3', spam: 'f4', pending: 'f5' } as const;
type Who = keyof typeof U | 'anon';
const uid = (w: keyof typeof U) => `00000000-0000-0000-0000-0000000000${U[w]}`;
let db: PGlite;
async function as(who: Who, sql: string, params: unknown[] = []) {
  return db.transaction(async tx => {
    await tx.exec(`set local role ${who === 'anon' ? 'anon' : 'authenticated'}`);
    await tx.query(`select set_config('request.jwt.claim.sub', $1, true)`, [who === 'anon' ? '' : uid(who)]);
    return (await tx.query(sql, params)).rows;
  });
}
const root = async <T = Record<string, unknown>>(sql: string, p: unknown[] = []) => (await db.query<T>(sql, p)).rows;
const del = (who: Who, target: keyof typeof U) => as(who, 'select club_delete_account($1)', [uid(target)]);
const exists = async (w: keyof typeof U) => (await root('select 1 from auth.users where id = $1', [uid(w)])).length === 1;

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    create role anon nologin; create role authenticated nologin; create role service_role nologin;
    create schema auth; grant usage on schema auth, public to anon, authenticated, service_role;
    create table auth.users (id uuid primary key, email text, email_confirmed_at timestamptz default now(), raw_user_meta_data jsonb default '{}', created_at timestamptz default now());
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    grant execute on function auth.uid() to anon, authenticated, service_role;
    create publication supabase_realtime;
    alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
    alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
    create table public.profiles (id uuid primary key references auth.users (id) on delete cascade, username text);
  `);
  for (const s of [...SQL, SQL[3]]) await db.exec(s);
});
beforeEach(async () => {
  await db.exec('delete from club_refused_accounts; delete from club_join_requests; delete from club_members; delete from auth.users; delete from club_mail_outbox;');
  for (const k of Object.keys(U) as (keyof typeof U)[]) {
    await root('insert into auth.users (id, email) values ($1, $2)', [uid(k), `${k}@exemple.test`]);
    await root('insert into profiles values ($1, $2)', [uid(k), k]);
  }
  await root(`insert into club_members (user_id, name, role) values ($1, 'Admin', 'admin'), ($2, 'Dir', 'director'), ($3, 'Alice', 'member')`, [uid('admin'), uid('director'), uid('alice')]);
  await as('spam', `select club_request_join('Spam')`);
  await as('director', 'select club_refuse_account($1, true)', [uid('spam')]);
});

it('un gestionnaire supprime un compte refusé : l\'adresse redevient libre, rien ne reste', async () => {
  await del('director', 'spam');
  expect(await exists('spam')).toBe(false);
  expect(await root('select 1 from profiles where id = $1', [uid('spam')])).toEqual([]);
  expect(await root('select 1 from club_refused_accounts')).toEqual([]);
  expect(await root('select 1 from club_join_requests')).toEqual([]);
  // La même adresse peut resservir : nouvelle inscription, de nouveau à valider, et le club est prévenu.
  await root('delete from club_mail_outbox');
  await root('insert into auth.users (id, email) values ($1, $2)', ['00000000-0000-0000-0000-0000000001f4', 'spam@exemple.test']);
  expect(await root('select kind, payload ->> \'email\' as email from club_mail_outbox')).toEqual([{ kind: 'new_account', email: 'spam@exemple.test' }]);
});
it('un administrateur aussi', async () => {
  await del('admin', 'spam');
  expect(await exists('spam')).toBe(false);
});
it('jamais un compte en attente, ni un adhérent, ni le sien', async () => {
  await expect(del('director', 'pending')).rejects.toThrow(/refusé/);
  await expect(del('admin', 'alice')).rejects.toThrow(/refusé/);
  await root('insert into club_refused_accounts (user_id) values ($1)', [uid('alice')]);
  await expect(del('admin', 'alice')).rejects.toThrow(/adhérent/);
  await expect(del('admin', 'admin')).rejects.toThrow(/refusé/);
  for (const w of ['pending', 'alice', 'admin'] as const) expect(await exists(w)).toBe(true);
});
it('ni un adhérent ordinaire, ni un visiteur, ni le compte refusé lui-même', async () => {
  await expect(del('alice', 'spam')).rejects.toThrow(/gestionnaires/);
  await expect(del('spam', 'spam')).rejects.toThrow(/gestionnaires/);
  await expect(del('anon', 'spam')).rejects.toThrow(/permission denied/);
  expect(await exists('spam')).toBe(true);
});
it('un compte inconnu : refus clair, rien de cassé', async () => {
  await expect(as('admin', 'select club_delete_account($1)', ['00000000-0000-0000-0000-0000000009ff'])).rejects.toThrow(/refusé/);
});
