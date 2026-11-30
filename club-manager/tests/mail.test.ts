/**
 * E-mails du club : 014_club_mails.sql dans un vrai PostgreSQL, puis la fonction serveur
 * « club-mail » branchée dessus. Brevo est simulé : aucun e-mail ne part.
 */
import { readFileSync } from 'node:fs';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import type { CreateClient } from '../supabase/functions/_shared/app';
import { render, sendMails, type Outgoing } from '../supabase/functions/_shared/mail';

const SQL = Object.fromEntries(['001_club.sql', '002_club_accounts.sql', '014_club_mails.sql']
  .map(f => [f.slice(0, 3), readFileSync(new URL(`../supabase/${f}`, import.meta.url), 'utf8')]));
const U = { admin: 'e1', director: 'e2', alice: 'e3', bob: 'e4', carol: 'e5' } as const;
type Who = keyof typeof U | 'anon' | 'service';
const uid = (w: keyof typeof U) => `00000000-0000-0000-0000-0000000000${U[w]}`;

const SETUP = `
  create role anon nologin; create role authenticated nologin; create role service_role nologin;
  create schema auth; grant usage on schema auth, public to anon, authenticated, service_role;
  create table auth.users (id uuid primary key, email text, email_confirmed_at timestamptz,
    raw_user_meta_data jsonb default '{}'::jsonb, created_at timestamptz default now(), note text);
  create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  grant execute on function auth.uid() to anon, authenticated, service_role;
  create publication supabase_realtime;
  alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
  alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
  create table public.profiles (id uuid primary key references auth.users (id) on delete cascade, username text);
`;
/** pg_net imité : on garde trace des réveils. */
const FAKE_NET = `
  create schema net;
  create table net.calls (url text, body jsonb, at timestamptz default now());
  create function net.http_post(url text, body jsonb default '{}', params jsonb default '{}', headers jsonb default '{}', timeout_milliseconds int default 5000)
  returns bigint language sql as $$ insert into net.calls (url, body) values (url, body); select 1::bigint $$;
`;

let db: PGlite;
async function as<T = Record<string, unknown>>(who: Who, sql: string, params: unknown[] = []): Promise<T[]> {
  return db.transaction(async tx => {
    await tx.exec(`set local role ${who === 'anon' ? 'anon' : who === 'service' ? 'service_role' : 'authenticated'}`);
    await tx.query(`select set_config('request.jwt.claim.sub', $1, true)`, [who === 'anon' || who === 'service' ? '' : uid(who)]);
    return (await tx.query<T>(sql, params)).rows;
  });
}
const root = async <T = Record<string, unknown>>(sql: string, p: unknown[] = []) => (await db.query<T>(sql, p)).rows;
async function call<T = unknown>(who: Who, fn: string, args: Record<string, unknown> = {}): Promise<T> {
  const e = Object.entries(args);
  return (await as<{ r: T }>(who, `select ${fn}(${e.map(([k], i) => `${k} => $${i + 1}`).join(', ')}) as r`, e.map(([, v]) => v)))[0].r;
}
interface Row { kind: string; to_email: string; payload: Record<string, unknown>; attempts: number; sent_at: string | null; last_error: string | null }
const outbox = () => root<Row>('select kind, to_email, payload, attempts, sent_at, last_error from club_mail_outbox order by created_at, kind');
const wakes = async () => (await root<{ n: number }>('select count(*)::int as n from net.calls'))[0].n;
let n = 0;
const fresh = () => `00000000-0000-0000-0000-0000000001${String(++n).padStart(2, '0')}`;
async function signUp(username: string | null, confirmed = false, id = fresh()) {
  await root(`insert into auth.users (id, email, email_confirmed_at, raw_user_meta_data) values ($1, $2, $3, $4)`,
    [id, `${id.slice(-3)}@exemple.test`, confirmed ? new Date().toISOString() : null, username === null ? {} : { username }]);
  return id;
}
const confirm = (id: string) => root('update auth.users set email_confirmed_at = now() where id = $1', [id]);

const ids: Record<string, string> = {};
beforeAll(async () => {
  db = new PGlite();
  await db.exec(SETUP);
  await db.exec(FAKE_NET);
  await db.exec(SQL['001']); await db.exec(SQL['002']);
  for (const k of Object.keys(U) as (keyof typeof U)[]) await root('insert into auth.users (id, email, email_confirmed_at) values ($1, $2, now())', [uid(k), `${k}@exemple.test`]);
  await db.exec(SQL['014']); await db.exec(SQL['014']);
});
beforeEach(async () => {
  await db.exec(`delete from club_mail_outbox; delete from net.calls; update club_mail_settings set enabled = true, admin_to = 'contact@penthievre-poker-club.fr';
    delete from club_join_requests; delete from club_members; delete from auth.users where email like '1%@exemple.test';`);
  const one = async (sql: string, p: unknown[]) => (await root<{ id: string }>(sql, p))[0].id;
  ids.admin = await one(`insert into club_members (user_id, name, role) values ($1, 'Admin', 'admin') returning id`, [uid('admin')]);
  ids.director = await one(`insert into club_members (user_id, name, role) values ($1, 'Dir', 'director') returning id`, [uid('director')]);
  ids.paper = await one(`insert into club_members (name) values ('Claire Martin') returning id`, []);
});

describe('le club est prévenu', () => {
  it('quand le compte est confirmé, une seule fois', async () => {
    const id = await signUp('Zoé');
    expect(await outbox()).toEqual([]);
    await confirm(id);
    expect(await outbox()).toMatchObject([{ kind: 'new_account', to_email: 'contact@penthievre-poker-club.fr', attempts: 0, sent_at: null, payload: { user_id: id, username: 'Zoé', email: `${id.slice(-3)}@exemple.test` } }]);
    expect(await root('select url from net.calls')).toEqual([{ url: 'https://kbkxzvsgusakjgmnbbmx.supabase.co/functions/v1/club-mail' }]);
    await root(`update auth.users set email_confirmed_at = now() + interval '1 minute', note = 'x' where id = $1`, [id]);
    await root(`update auth.users set note = 'y' where id = $1`, [id]);
    expect(await outbox()).toHaveLength(1);
  });
  it('aussi quand le compte naît confirmé', async () => {
    await signUp('Yann', true);
    expect((await outbox()).map(r => r.payload.username)).toEqual(['Yann']);
  });
  it('le pseudo du profil passe avant celui de l\'inscription ; vide, il manque ; long, il est coupé', async () => {
    const a = await signUp('inscrit');
    await root('insert into profiles values ($1, $2)', [a, 'du profil']);
    await confirm(a);
    await confirm(await signUp('   '));
    await confirm(await signUp(null));
    await confirm(await signUp('x'.repeat(200)));
    expect((await outbox()).map(r => r.payload.username === undefined ? 'absent' : r.payload.username === null ? null : String(r.payload.username).length > 20 ? String(r.payload.username).length : r.payload.username))
      .toEqual(['du profil', null, null, 60]);
  });
  it('pas pour un compte déjà relié à une fiche, ni quand c\'est éteint', async () => {
    const a = await signUp('Déjà');
    await root('update club_members set user_id = $1 where id = $2', [a, ids.paper]);
    await confirm(a);
    await root('update club_mail_settings set enabled = false');
    await confirm(await signUp('Éteint'));
    expect([await outbox(), await wakes()]).toEqual([[], 0]);
  });
  it('à l\'adresse choisie', async () => {
    await root(`update club_mail_settings set admin_to = 'bureau@exemple.test'`);
    await confirm(await signUp('Ana'));
    expect((await outbox())[0].to_email).toBe('bureau@exemple.test');
    await expect(root(`update club_mail_settings set admin_to = 'pas une adresse'`)).rejects.toThrow(/check/);
  });
});

describe('l\'adhérent est accueilli', () => {
  it('quand l\'équipe valide son compte, à l\'adresse du compte', async () => {
    const a = await signUp('zozo', true);
    await root('delete from club_mail_outbox');
    await call('director', 'club_validate_account', { p_user: a, p_name: 'Zoé Riou' });
    expect(await outbox()).toMatchObject([{ kind: 'welcome', to_email: `${a.slice(-3)}@exemple.test`, payload: { name: 'Zoé Riou' } }]);
    expect(await wakes()).toBe(2);
  });
  it('aussi en reliant une fiche existante, ou par une demande de rattachement', async () => {
    const a = await signUp('a', true), b = await signUp('b', true);
    await root('delete from club_mail_outbox');
    await call('admin', 'club_validate_account', { p_user: a, p_member: ids.paper });
    await as('bob', `select club_request_join('Bob')`).catch(() => {});
    await root(`insert into club_join_requests (user_id, name) values ($1, 'Bébert')`, [b]);
    await call('director', 'club_approve_request', { p_user: b });
    expect((await outbox()).map(r => [r.kind, r.payload.name])).toEqual([['welcome', 'Claire Martin'], ['welcome', 'Bébert']]);
  });
  it('pas pour un rattachement fait dans l\'éditeur SQL, ni pour un simple changement de nom', async () => {
    const a = await signUp('a', true);
    await root('delete from club_mail_outbox');
    await root('update club_members set user_id = $1 where id = $2', [a, ids.paper]);
    await as('director', `update club_members set name = 'Claire M.' where id = $1`, [ids.paper]);
    await as('director', `insert into club_members (name) values ('Sans compte')`);
    // Réécrire le même compte n'est pas une validation.
    await as('admin', 'update club_members set user_id = user_id, active = true where id = $1', [ids.paper]);
    expect(await outbox()).toEqual([]);
  });
  it('de nouveau après un compte détaché puis revalidé', async () => {
    const a = await signUp('a', true);
    await call('admin', 'club_validate_account', { p_user: a, p_member: ids.paper });
    await as('admin', 'update club_members set user_id = null where id = $1', [ids.paper]);
    await call('admin', 'club_validate_account', { p_user: a, p_member: ids.paper });
    expect((await outbox()).filter(r => r.kind === 'welcome')).toHaveLength(2);
  });
});

describe('sûreté', () => {
  it('une panne de la file n\'empêche ni de s\'inscrire, ni de valider', async () => {
    await root('alter table club_mail_outbox rename to club_mail_outbox_hs');
    try {
      const a = await signUp('a');
      await confirm(a);
      await call('director', 'club_validate_account', { p_user: a, p_name: 'Arrivée' });
      expect(await root('select name from club_members where user_id = $1', [a])).toEqual([{ name: 'Arrivée' }]);
    } finally {
      await root('alter table club_mail_outbox_hs rename to club_mail_outbox');
    }
  });
  it('personne d\'autre que la fonction serveur n\'y touche', async () => {
    await confirm(await signUp('a'));
    for (const who of ['anon', 'alice', 'admin'] as const) {
      for (const q of ['select * from club_mail_outbox', 'select * from club_mail_settings', 'delete from club_mail_outbox', `update club_mail_settings set admin_to = 'pirate@exemple.test'`]) {
        await expect(as(who, q)).rejects.toThrow(/permission denied/);
      }
      for (const f of ['club_mail_take()', `club_mail_done('${fresh()}')`, `club_mail_queue('welcome', 'x@exemple.test', '{}')`, 'club_mail_wake()']) {
        await expect(as(who, `select ${f}`)).rejects.toThrow(/permission denied/);
      }
    }
    for (const f of [`club_mail_queue('welcome', 'x@exemple.test', '{}')`, 'club_mail_wake()']) await expect(as('service', `select ${f}`)).rejects.toThrow(/permission denied/);
    expect(await call<unknown[]>('service', 'club_mail_take')).toHaveLength(1);
  });
  it('la file : réservé, retenté, abandonné après 5 essais ou 7 jours, jamais deux fois', async () => {
    await confirm(await signUp('a'));
    const take = () => call<Outgoing[]>('service', 'club_mail_take', { p_limit: 20 });
    const [m] = await take();
    expect(m).toMatchObject({ kind: 'new_account', attempts: 1 });
    expect(await take()).toEqual([]);
    await call('service', 'club_mail_done', { p_id: m.id, p_error: 'Brevo 500' });
    expect((await take())[0].attempts).toBe(2);
    await root(`update club_mail_outbox set attempts = 5, locked_until = null`);
    expect(await take()).toEqual([]);
    await root(`update club_mail_outbox set attempts = 1, created_at = now() - interval '8 days', locked_until = null`);
    expect(await take()).toEqual([]);
    await root(`update club_mail_outbox set created_at = now(), locked_until = null`);
    const done = (await take())[0].id;
    await call('service', 'club_mail_done', { p_id: done });
    expect((await outbox())[0]).toMatchObject({ last_error: null, sent_at: expect.anything() });
    // Un compte rendu tardif ne fait pas repartir un e-mail déjà envoyé.
    await call('service', 'club_mail_done', { p_id: done, p_error: 'retard' });
    expect((await outbox())[0]).toMatchObject({ last_error: null, sent_at: expect.anything() });
    await root('update club_mail_outbox set locked_until = null');
    expect(await take()).toEqual([]);
  });
  it('sans pg_net : l\'e-mail est noté, la base ne plante pas', async () => {
    const other = new PGlite();
    await other.exec(SETUP);
    for (const k of ['001', '002', '014']) await other.exec(SQL[k]);
    await other.query(`insert into auth.users (id, email, email_confirmed_at) values ('00000000-0000-0000-0000-0000000009aa', 'z@exemple.test', now())`);
    expect((await other.query('select kind from club_mail_outbox')).rows).toEqual([{ kind: 'new_account' }]);
    const [bilan] = (await other.query<Record<string, unknown>>(SQL['014'].slice(SQL['014'].lastIndexOf('select\n')))).rows;
    expect(bilan).toEqual({ prevenir: 'contact@penthievre-poker-club.fr', envoi_immediat: false, relance_auto: false, en_attente: 1 });
  });
});

// ── La fonction serveur ─────────────────────────────────────────────────────

interface Sent { to: string; replyTo: string; subject: string; html: string; text: string; sender: { name: string; email: string }; tags: string[] }
const ENV: Record<string, string> = { SUPABASE_URL: 'https://kbkxzvsgusakjgmnbbmx.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'cle-de-service', BREVO_API_KEY: 'xkeysib-test' };
function brevo(status = 201) {
  const sent: Sent[] = [];
  const f = (async (url: string, init: RequestInit) => {
    expect(url).toBe('https://api.brevo.com/v3/smtp/email');
    expect(init.headers).toMatchObject({ 'api-key': 'xkeysib-test', 'content-type': 'application/json' });
    const b = JSON.parse(String(init.body));
    sent.push({ to: b.to[0].email, replyTo: b.replyTo.email, subject: b.subject, html: b.htmlContent, text: b.textContent, sender: b.sender, tags: b.tags });
    return new Response(status < 300 ? '{"messageId":"m"}' : '{"code":"unauthorized","message":"Key not found"}', { status });
  }) as unknown as typeof fetch;
  return { sent, f };
}
/** Le client Supabase de la fonction : ses appels passent par la base, en service_role. */
const client: CreateClient = (url, key) => {
  expect([url, key]).toEqual([ENV.SUPABASE_URL, ENV.SUPABASE_SERVICE_ROLE_KEY]);
  return {
    rpc: (fn: string, args: object = {}) => call('service', fn, args as Record<string, unknown>).then(data => ({ data, error: null }), (e: Error) => ({ data: null, error: { message: e.message } })),
    auth: { getUser: async () => ({ data: { user: null } }) },
  };
};
const run = (f: typeof fetch, env: Record<string, string> = ENV, method = 'POST') =>
  sendMails(new Request('https://x/functions/v1/club-mail', { method, body: method === 'POST' ? '{}' : undefined }), { env: k => env[k], createClient: client, fetch: f });

describe('la fonction « club-mail »', () => {
  it('envoie les deux e-mails par Brevo, puis les marque', async () => {
    const a = await signUp('<b>Zoé</b> & Cie');
    await confirm(a);
    await call('director', 'club_validate_account', { p_user: a, p_name: 'Zoé "Z" Riou' });
    const b = brevo();
    expect(await (await run(b.f)).json()).toEqual({ sent: 2, failed: 0 });
    const [club, member] = b.sent;
    expect(club).toMatchObject({ to: 'contact@penthievre-poker-club.fr', replyTo: `${a.slice(-3)}@exemple.test`, subject: 'Nouveau compte à valider : <b>Zoé</b> & Cie', sender: { name: 'Penthièvre Poker Club', email: 'contact@penthievre-poker-club.fr' }, tags: ['club-new_account'] });
    expect(club.html).toContain('&lt;b&gt;Zoé&lt;/b&gt; &amp; Cie');
    expect(club.html).not.toContain('<b>Zoé</b>');
    expect(club.html).toContain('href="https://www.penthievre-poker-club.fr/club/#/adherents"');
    expect(club.text).toContain('https://www.penthievre-poker-club.fr/club/#/adherents');
    expect(member).toMatchObject({ to: `${a.slice(-3)}@exemple.test`, replyTo: 'contact@penthievre-poker-club.fr', subject: 'Bienvenue au Penthièvre Poker Club : ton compte est validé', tags: ['club-welcome'] });
    expect(member.html).toContain('Bienvenue, Zoé !');
    expect((await outbox()).every(r => r.sent_at && !r.last_error)).toBe(true);
    expect(await (await run(brevo().f)).json()).toEqual({ sent: 0, failed: 0 });
  });
  it('Brevo refuse : l\'erreur est gardée, l\'e-mail repart au réveil suivant', async () => {
    await confirm(await signUp('a'));
    expect(await (await run(brevo(401).f)).json()).toEqual({ sent: 0, failed: 1 });
    expect((await outbox())[0]).toMatchObject({ sent_at: null, attempts: 1, last_error: expect.stringMatching(/^Brevo 401 : .*Key not found/) });
    const b = brevo();
    expect(await (await run(b.f)).json()).toEqual({ sent: 1, failed: 0 });
    expect((await outbox())[0]).toMatchObject({ attempts: 2, last_error: null });
  });
  it('Brevo injoignable : idem', async () => {
    await confirm(await signUp('a'));
    const down = (async () => { throw new TypeError('fetch failed'); }) as unknown as typeof fetch;
    expect(await (await run(down)).json()).toEqual({ sent: 0, failed: 1 });
    expect((await outbox())[0].last_error).toBe('fetch failed');
  });
  it('sans clé Brevo : la file n\'est pas touchée', async () => {
    await confirm(await signUp('a'));
    const r = await run(brevo().f, { ...ENV, BREVO_API_KEY: '' });
    expect([r.status, (await outbox())[0].attempts]).toEqual([500, 0]);
  });
  it('deux réveils en même temps : chaque e-mail ne part qu\'une fois', async () => {
    for (let i = 0; i < 5; i++) await confirm(await signUp(`p${i}`));
    const b = brevo();
    const r = await Promise.all([run(b.f), run(b.f), run(b.f)]);
    expect((await Promise.all(r.map(x => x.json()))).reduce((s, x) => s + x.sent, 0)).toBe(5);
    expect(b.sent.map(s => s.subject).sort()).toEqual(['p0', 'p1', 'p2', 'p3', 'p4'].map(p => `Nouveau compte à valider : ${p}`));
  });
  it('adresse d\'expédition et site réglables ; adresse de destination douteuse refusée', async () => {
    await confirm(await signUp('a'));
    await root(`insert into club_mail_outbox (kind, to_email, payload) values ('welcome', 'pas-une-adresse', '{"name":"X"}')`);
    const b = brevo();
    expect(await (await run(b.f, { ...ENV, MAIL_FROM: 'bureau@penthievre-poker-club.fr', SITE_URL: 'https://essai.exemple.test/' })).json()).toEqual({ sent: 1, failed: 1 });
    expect(b.sent[0]).toMatchObject({ sender: { email: 'bureau@penthievre-poker-club.fr' } });
    expect(b.sent[0].html).toContain('https://essai.exemple.test/club/#/adherents');
    expect((await outbox()).find(r => r.to_email === 'pas-une-adresse')!.last_error).toMatch(/Adresse invalide/);
  });
  it('rien d\'autre que vider la file', async () => {
    expect((await run(brevo().f, ENV, 'OPTIONS')).status).toBe(204);
    expect(await (await run(brevo().f, ENV, 'GET')).json()).toEqual({ sent: 0, failed: 0 });
  });
});

describe('les textes', () => {
  const at = '2026-11-30T19:05:00Z';
  it('nouveau compte : pseudo, adresse, date de Paris, lien', () => {
    const m = render({ id: 'x', kind: 'new_account', to_email: 'c@x.fr', created_at: at, attempts: 1, payload: { username: 'Zoé', email: 'zoe@exemple.test', created_at: at } }, 'https://site.test');
    expect(m.subject).toBe('Nouveau compte à valider : Zoé');
    expect(m.replyTo).toBe('zoe@exemple.test');
    expect(m.text).toContain('Zoé (zoe@exemple.test) a créé son compte le lundi 30 novembre 2026 à 20 h 05.');
    expect(render({ id: 'x', kind: 'new_account', to_email: 'c@x.fr', created_at: at, attempts: 1, payload: { username: null, email: 'z\n@x' } }, 'https://s').subject).toBe('Nouveau compte à valider : Sans pseudo');
  });
  it('bienvenue : le prénom, sinon rien ; jamais de saut de ligne dans un sujet', () => {
    const w = (name: unknown) => render({ id: 'x', kind: 'welcome', to_email: 'z@x.fr', created_at: at, attempts: 1, payload: { name } }, 'https://s');
    expect(w('Zoé Riou').html).toContain('Bienvenue, Zoé !');
    expect(w(null).html).toContain('Bienvenue !');
    expect(w('a\nb').text.split('\n')[0]).toBe('Bienvenue, a !');
    const n = render({ id: 'x', kind: 'new_account', to_email: 'c@x.fr', created_at: at, attempts: 1, payload: { username: 'a\r\nBcc: pirate@x.fr' } }, 'https://s');
    expect(n.subject).toBe('Nouveau compte à valider : a Bcc: pirate@x.fr');
    const c = render({ id: 'x', kind: 'new_account', to_email: 'c@x.fr', created_at: at, attempts: 1, payload: { username: 'a\u0000b\u0007c\u001bd' } }, 'https://s');
    expect(c.subject).toBe('Nouveau compte à valider : a b c d');
  });
});
