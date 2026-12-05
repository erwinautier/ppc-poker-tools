/**
 * Publications Facebook et Instagram : 018_club_social.sql dans un vrai PostgreSQL,
 * puis la fonction serveur « club-social » branchée dessus. Meta, les photos et le
 * stockage Supabase sont simulés : rien ne sort.
 */
import { readFileSync } from 'node:fs';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import type { CreateClient } from '../supabase/functions/_shared/app';
import { facebookPosts, instagramPosts, storedPath, syncSocial } from '../supabase/functions/_shared/social';

const SQL = Object.fromEntries(['001_club.sql', '018_club_social.sql']
  .map(f => [f.slice(0, 3), readFileSync(new URL(`../supabase/${f}`, import.meta.url), 'utf8')]));
const U = { admin: 'e1', director: 'e2', alice: 'e3' } as const;
type Who = keyof typeof U | 'anon' | 'service';
const uid = (w: keyof typeof U) => `00000000-0000-0000-0000-0000000000${U[w]}`;

const SETUP = `
  create role anon nologin; create role authenticated nologin; create role service_role nologin;
  create schema auth; grant usage on schema auth, public to anon, authenticated, service_role;
  create table auth.users (id uuid primary key, email text, email_confirmed_at timestamptz,
    raw_user_meta_data jsonb default '{}'::jsonb, created_at timestamptz default now());
  create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  grant execute on function auth.uid() to anon, authenticated, service_role;
  create publication supabase_realtime;
  alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
  alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
  create table public.profiles (id uuid primary key references auth.users (id) on delete cascade, username text);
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
const wakes = async () => (await root<{ n: number }>('select count(*)::int as n from net.calls'))[0].n;
const again = () => root('update club_social_settings set last_run = null');

interface Feed {
  accounts: { network: string; name: string; url: string }[];
  posts: { id: string; network: string; url: string; caption: string; image: string | null; kind: string; posted_at: string }[];
  health: { enabled: boolean; accounts: { network: string; error: string | null; checked_at: string | null }[] } | null;
}
const feed = (who: Who, limit?: number) => call<Feed | null>(who, 'club_social_feed', limit === undefined ? {} : { p_limit: limit });
const post = (network: string, n: number, image = true) => ({
  id: `${network}:${n}`, url: `https://exemple.test/${network}/${n}`, caption: `Publication ${n}`,
  image: image ? `https://exemple.test/img/${network}-${n}.jpg` : null, kind: image ? 'image' : 'text',
  posted_at: new Date(Date.UTC(2026, 10, n)).toISOString(),
});
const save = (network: string, posts: object[], name = 'Club', url = `https://www.${network}.com/club`) =>
  call<string[]>('service', 'club_social_save', { p_network: network, p_name: name, p_url: url, p_posts: JSON.stringify(posts) });

beforeAll(async () => {
  db = new PGlite();
  await db.exec(SETUP);
  await db.exec(SQL['001']);
  for (const k of Object.keys(U) as (keyof typeof U)[]) await root('insert into auth.users (id, email) values ($1, $2)', [uid(k), `${k}@exemple.test`]);
  await db.exec(SQL['018']);
  await db.exec(SQL['018']);
});
beforeEach(async () => {
  await db.exec(`delete from club_social_posts; delete from club_social_accounts; delete from net.calls;
    update club_social_settings set enabled = true, last_run = null;
    delete from club_members;`);
  await root(`insert into club_members (user_id, name, role) values ($1, 'Admin', 'admin'), ($2, 'Dir', 'director'), ($3, 'Alice', 'member')`, [uid('admin'), uid('director'), uid('alice')]);
});

describe('018 : la base', () => {
  it('le script réveille la fonction une fois, et se relance sans risque', async () => {
    const fresh = new PGlite();
    await fresh.exec(SETUP);
    await fresh.exec(SQL['001']);
    await fresh.exec(SQL['018']);
    expect((await fresh.query<{ url: string }>('select url from net.calls')).rows).toEqual([{ url: 'https://kbkxzvsgusakjgmnbbmx.supabase.co/functions/v1/club-social' }]);
    await fresh.close();
  });

  it('tout le monde lit les dernières publications ; l\'équipe voit en plus l\'état', async () => {
    await save('instagram', [post('instagram', 3), post('instagram', 1)], '@club');
    await save('facebook', [post('facebook', 2, false)], 'Penthièvre Poker Club');
    const f = (await feed('anon'))!;
    expect(f.posts.map(p => p.id)).toEqual(['instagram:3', 'facebook:2', 'instagram:1']);
    expect(f.posts[1]).toMatchObject({ kind: 'text', image: null, caption: 'Publication 2' });
    expect(f.accounts).toEqual([
      { network: 'facebook', name: 'Penthièvre Poker Club', url: 'https://www.facebook.com/club' },
      { network: 'instagram', name: '@club', url: 'https://www.instagram.com/club' },
    ]);
    expect(f.health).toBeNull();
    expect((await feed('alice'))!.health).toBeNull();
    expect((await feed('anon', 2))!.posts).toHaveLength(2);
    expect((await feed('director'))!.health).toMatchObject({ enabled: true, accounts: [{ network: 'facebook', error: null }, { network: 'instagram', error: null }] });
  });

  it('les tables restent fermées : seule la fonction de lecture est ouverte', async () => {
    await save('instagram', [post('instagram', 1)]);
    for (const who of ['anon', 'alice', 'admin'] as const) {
      await expect(as(who, 'select * from club_social_posts')).rejects.toThrow(/permission denied/);
      await expect(as(who, 'select token from club_social_accounts')).rejects.toThrow(/permission denied/);
      await expect(call(who, 'club_social_begin')).rejects.toThrow(/permission denied/);
      await expect(call(who, 'club_social_save', { p_network: 'facebook', p_name: '', p_url: '', p_posts: '[]' })).rejects.toThrow(/permission denied/);
      await expect(call(who, 'club_social_failed', { p_network: 'facebook', p_error: 'x' })).rejects.toThrow(/permission denied/);
      await expect(call(who, 'club_social_token_save', { p_token: 'x', p_expires: null, p_seed: null })).rejects.toThrow(/permission denied/);
      await expect(call(who, 'club_social_wake')).rejects.toThrow(/permission denied/);
    }
  });

  it('un passage au plus toutes les 10 minutes', async () => {
    await save('instagram', [post('instagram', 1), post('instagram', 2, false)]);
    const b = await call<{ images: Record<string, string> }>('service', 'club_social_begin');
    expect(b.images).toEqual({ 'instagram:1': 'https://exemple.test/img/instagram-1.jpg' });
    expect(await call('service', 'club_social_begin')).toBeNull();
    await root(`update club_social_settings set last_run = now() - interval '11 minutes'`);
    expect(await call('service', 'club_social_begin')).not.toBeNull();
  });

  it('une lecture remplace les publications du réseau et rend les photos à retirer', async () => {
    await save('facebook', [post('facebook', 1), post('facebook', 2), post('facebook', 3)]);
    await save('instagram', [post('instagram', 1)]);
    const moved = { ...post('facebook', 2), image: 'https://exemple.test/img/facebook-2.png', caption: 'Corrigée' };
    const gone = await save('facebook', [moved, post('facebook', 3), post('facebook', 4)]);
    expect(gone.sort()).toEqual(['https://exemple.test/img/facebook-1.jpg', 'https://exemple.test/img/facebook-2.jpg']);
    const f = (await feed('anon', 24))!;
    expect(f.posts.map(p => p.id)).toEqual(['facebook:4', 'facebook:3', 'facebook:2', 'instagram:1']);
    expect(f.posts[2]).toMatchObject({ caption: 'Corrigée', image: 'https://exemple.test/img/facebook-2.png' });
    expect(await save('facebook', [])).toHaveLength(3);
    expect((await feed('anon'))!.posts.map(p => p.id)).toEqual(['instagram:1']);
  });

  it('données refusées', async () => {
    await expect(save('twitter', [])).rejects.toThrow(/Réseau inconnu/);
    await expect(save('facebook', [post('instagram', 1)])).rejects.toThrow(/autre réseau/);
    await expect(save('facebook', [{ ...post('facebook', 1), url: 'http://exemple.test' }])).rejects.toThrow(/check/);
    await expect(save('facebook', [{ ...post('facebook', 1), image: 'javascript:alert(1)' }])).rejects.toThrow(/check/);
    await expect(save('facebook', [{ ...post('facebook', 1), id: 'facebook:1;drop' }])).rejects.toThrow(/check/);
    await save('facebook', [], 'Club', 'javascript:alert(1)');
    expect((await feed('anon'))!.accounts).toEqual([]);
  });

  it('un échec est noté pour l\'équipe, les publications restent', async () => {
    await save('instagram', [post('instagram', 1)]);
    await call('service', 'club_social_failed', { p_network: 'instagram', p_error: 'Jeton Meta expiré ou révoqué : …' });
    expect((await feed('anon'))!.posts).toHaveLength(1);
    expect((await feed('admin'))!.health!.accounts[0]).toMatchObject({ network: 'instagram', error: 'Jeton Meta expiré ou révoqué : …' });
    await save('instagram', [post('instagram', 1)]);
    expect((await feed('admin'))!.health!.accounts[0].error).toBeNull();
  });

  it('« Mettre à jour » : un administrateur seulement, et la fonction repart tout de suite', async () => {
    await root(`update club_social_settings set last_run = now()`);
    await expect(call('director', 'club_social_refresh')).rejects.toThrow(/Réservé aux administrateurs/);
    await expect(call('anon', 'club_social_refresh')).rejects.toThrow(/permission denied/);
    await call('admin', 'club_social_refresh');
    expect(await wakes()).toBe(1);
    expect(await call('service', 'club_social_begin')).not.toBeNull();
  });

  it('désactivé : rien pour les visiteurs, aucun passage', async () => {
    await save('instagram', [post('instagram', 1)]);
    await root('update club_social_settings set enabled = false');
    expect(await feed('anon')).toBeNull();
    expect((await feed('director'))!.health!.enabled).toBe(false);
    expect(await call('service', 'club_social_begin')).toBeNull();
    await call('service', 'club_social_wake');
    expect(await wakes()).toBe(0);
  });
});

describe('ce que Meta renvoie', () => {
  it('Facebook : photo ou texte, rien de vide ni d\'invalide', () => {
    expect(facebookPosts({ data: [
      { id: '1_2', message: ' Soirée jeudi ', created_time: '2026-11-30T18:00:00+0000', permalink_url: 'https://www.facebook.com/p/1', full_picture: 'https://cdn.test/a.jpg' },
      { id: '1_3', message: 'Texte seul', created_time: '2026-11-29T18:00:00+0000', permalink_url: 'https://www.facebook.com/p/2' },
      { id: '1_4', created_time: '2026-11-28T18:00:00+0000', permalink_url: 'https://www.facebook.com/p/3' },
      { id: '1_5', message: 'x', created_time: 'hier', permalink_url: 'https://www.facebook.com/p/4' },
      { id: '1_6', message: 'x', created_time: '2026-11-28T18:00:00+0000', permalink_url: 'javascript:alert(1)' },
    ] })).toEqual([
      { id: 'facebook:1_2', network: 'facebook', url: 'https://www.facebook.com/p/1', caption: 'Soirée jeudi', picture: 'https://cdn.test/a.jpg', kind: 'image', posted_at: '2026-11-30T18:00:00.000Z' },
      { id: 'facebook:1_3', network: 'facebook', url: 'https://www.facebook.com/p/2', caption: 'Texte seul', picture: null, kind: 'text', posted_at: '2026-11-29T18:00:00.000Z' },
    ]);
    expect(facebookPosts(null)).toEqual([]);
  });
  it('Instagram : vignette des vidéos, première photo des carrousels', () => {
    const at = '2026-11-30T18:00:00+0000';
    expect(instagramPosts({ data: [
      { id: '10', media_type: 'IMAGE', media_url: 'https://cdn.test/1.jpg', permalink: 'https://www.instagram.com/p/a/', timestamp: at, caption: 'A' },
      { id: '11', media_type: 'VIDEO', media_url: 'https://cdn.test/v.mp4', thumbnail_url: 'https://cdn.test/v.jpg', permalink: 'https://www.instagram.com/reel/b/', timestamp: at },
      { id: '12', media_type: 'CAROUSEL_ALBUM', media_url: 'https://cdn.test/c.jpg', permalink: 'https://www.instagram.com/p/c/', timestamp: at },
    ] }).map(p => [p.id, p.kind, p.picture, p.caption])).toEqual([
      ['instagram:10', 'image', 'https://cdn.test/1.jpg', 'A'],
      ['instagram:11', 'video', 'https://cdn.test/v.jpg', ''],
      ['instagram:12', 'album', 'https://cdn.test/c.jpg', ''],
    ]);
  });
  it('seules nos photos sont retirées du stockage', () => {
    const c = { url: 'https://ref.supabase.co' };
    expect(storedPath(c, 'https://ref.supabase.co/storage/v1/object/public/club-social/instagram/1.jpg')).toBe('instagram/1.jpg');
    expect(storedPath(c, 'https://exemple.test/img/1.jpg')).toBeNull();
  });
});

// ── La fonction serveur ──────────────────────────────────────────────────────

const ENV: Record<string, string> = {
  SUPABASE_URL: 'https://ref.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'service',
  FACEBOOK_PAGE_ID: 'PAGE', FACEBOOK_PAGE_TOKEN: 'PAGETOKEN', INSTAGRAM_TOKEN: 'IGTOKEN',
};
const STORE = 'https://ref.supabase.co/storage/v1/object/public/club-social/';
const at = (d: number) => new Date(Date.UTC(2026, 10, d, 19)).toISOString();

interface MetaState {
  fb: object[]; ig: object[]; igError?: object; refreshed: number;
  calls: string[];
}
function meta(state: MetaState) {
  return (async (input: string | URL | Request) => {
    const u = new URL(String(input));
    state.calls.push(u.toString());
    const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });
    if (u.hostname === 'cdn.test') {
      return u.pathname.endsWith('.txt') ? new Response('pas une image', { headers: { 'content-type': 'text/plain' } })
        : new Response(new Uint8Array([1, 2, 3]), { headers: { 'content-type': 'image/jpeg' } });
    }
    const token = u.searchParams.get('access_token');
    if (u.pathname === '/refresh_access_token') { state.refreshed++; return json({ access_token: `${token}-NEW`, token_type: 'bearer', expires_in: 5184000 }); }
    if (u.hostname === 'graph.facebook.com') {
      if (token !== 'PAGETOKEN') return json({ error: { message: 'Invalid OAuth access token.', code: 190 } }, 400);
      if (u.pathname === '/v26.0/PAGE') return json({ name: 'Penthièvre Poker Club', link: 'https://www.facebook.com/ppc' });
      if (u.pathname === '/v26.0/PAGE/posts') return json({ data: state.fb });
      if (u.pathname === '/v26.0/IGID') return json({ username: 'ppc_club' });
      if (u.pathname === '/v26.0/IGID/media') return json({ data: state.ig });
    }
    if (u.hostname === 'graph.instagram.com') {
      if (state.igError) return json({ error: state.igError }, 400);
      if (u.pathname === '/v26.0/me') return json({ username: 'ppc_club' });
      if (u.pathname === '/v26.0/me/media') return json({ data: state.ig });
    }
    return json({ error: { message: `inconnu : ${u.pathname}` } }, 404);
  }) as unknown as typeof fetch;
}
const storage = { uploads: [] as string[], removed: [] as string[] };
const client: CreateClient = (url, key) => {
  expect([url, key]).toEqual([ENV.SUPABASE_URL, ENV.SUPABASE_SERVICE_ROLE_KEY]);
  return {
    rpc: (fn: string, args: object = {}) => call('service', fn, Object.fromEntries(Object.entries(args).map(([k, v]) => [k, k === 'p_posts' ? JSON.stringify(v) : v])))
      .then(data => ({ data, error: null }), (e: Error) => ({ data: null, error: { message: e.message } })),
    auth: { getUser: async () => ({ data: { user: null } }) },
    storage: {
      from: (bucket: string) => ({
        upload: async (path: string) => { expect(bucket).toBe('club-social'); storage.uploads.push(path); return { error: null }; },
        remove: async (paths: string[]) => { storage.removed.push(...paths); return { error: null }; },
      }),
    },
  } as ReturnType<CreateClient>;
};
const NOW = Date.UTC(2026, 11, 5, 12);
const run = async (state: MetaState, env: Record<string, string> = ENV) =>
  (await syncSocial(new Request('https://x/functions/v1/club-social', { method: 'POST', body: '{}' }), { env: k => env[k], createClient: client, fetch: meta(state), now: () => NOW })).json();
const fbPost = (n: number, picture = true) => ({ id: `1_${n}`, message: `Facebook ${n}`, created_time: at(n), permalink_url: `https://www.facebook.com/p/${n}`, ...(picture ? { full_picture: `https://cdn.test/fb${n}.jpg` } : {}) });
const igPost = (n: number, extra: object = {}) => ({ id: `9${n}`, media_type: 'IMAGE', media_url: `https://cdn.test/ig${n}.jpg`, permalink: `https://www.instagram.com/p/${n}/`, timestamp: at(n), caption: `Insta ${n}`, ...extra });
const tokenRow = async () => (await root<{ token: string | null; token_expires: string | null; token_seed: string | null }>(`select token, token_expires, token_seed from club_social_accounts where network = 'instagram'`))[0];

describe('la fonction « club-social »', () => {
  beforeEach(() => { storage.uploads = []; storage.removed = []; });

  it('lit la page et le compte, copie les photos, note tout', async () => {
    const s: MetaState = { fb: [fbPost(1), fbPost(3, false)], ig: [igPost(2), igPost(4, { media_url: 'https://cdn.test/rien.txt' }), igPost(5, { media_url: 'https://cdn.test/sans.txt', caption: '' })], refreshed: 0, calls: [] };
    expect(await run(s)).toEqual({ facebook: 2, instagram: 2 });
    expect(storage.uploads.sort()).toEqual(['facebook/1_1.jpg', 'instagram/92.jpg']);
    const f = (await feed('anon', 24))!;
    expect(f.posts.map(p => [p.id, p.kind, p.image])).toEqual([
      ['instagram:94', 'text', null],
      ['facebook:1_3', 'text', null],
      ['instagram:92', 'image', `${STORE}instagram/92.jpg`],
      ['facebook:1_1', 'image', `${STORE}facebook/1_1.jpg`],
    ]);
    expect(f.accounts).toEqual([
      { network: 'facebook', name: 'Penthièvre Poker Club', url: 'https://www.facebook.com/ppc' },
      { network: 'instagram', name: '@ppc_club', url: 'https://www.instagram.com/ppc_club/' },
    ]);
    // Jeton Instagram sans date connue : renouvelé, gardé en base pour 60 jours.
    expect(s.refreshed).toBe(1);
    const t = await tokenRow();
    expect(t.token).toBe('IGTOKEN-NEW');
    expect(Date.parse(t.token_expires!)).toBe(NOW + 5184000 * 1000);
    expect(s.calls.some(c => c.includes('graph.instagram.com/v26.0/me/media') && c.includes('access_token=IGTOKEN-NEW'))).toBe(true);
  });

  it('deuxième appel dans les 10 minutes : rien du tout', async () => {
    const s: MetaState = { fb: [fbPost(1)], ig: [], refreshed: 0, calls: [] };
    await run(s);
    const n = s.calls.length;
    expect(await run(s)).toEqual({ status: 'skipped' });
    expect(s.calls.length).toBe(n);
  });

  it('les photos déjà copiées ne repartent pas ; celles qui ne servent plus sont retirées', async () => {
    const s: MetaState = { fb: [fbPost(1), fbPost(2)], ig: [], refreshed: 0, calls: [] };
    await run(s, { ...ENV, INSTAGRAM_TOKEN: '' });
    storage.uploads = [];
    await again();
    s.fb = [fbPost(2), fbPost(3)];
    expect(await run(s, { ...ENV, INSTAGRAM_TOKEN: '' })).toEqual({ facebook: 2 });
    expect(storage.uploads).toEqual(['facebook/1_3.jpg']);
    expect(storage.removed).toEqual(['facebook/1_1.jpg']);
    expect(s.calls.filter(c => c.includes('cdn.test/fb2'))).toHaveLength(1);
  });

  it('jeton expiré : l\'erreur est notée pour l\'équipe, les publications restent', async () => {
    const s: MetaState = { fb: [fbPost(1)], ig: [igPost(2)], refreshed: 0, calls: [] };
    await run(s);
    await again();
    s.igError = { message: 'Error validating access token: Session has expired.', code: 190 };
    expect(await run(s)).toEqual({ facebook: 1, instagram: 'error' });
    const f = (await feed('director'))!;
    expect(f.posts.map(p => p.id)).toContain('instagram:92');
    expect(f.health!.accounts.find(a => a.network === 'instagram')!.error).toMatch(/^Jeton Meta expiré ou révoqué : Error validating/);
  });

  it('jeton Instagram : gardé tant qu\'il a plus de 45 jours ; un nouveau jeton des secrets reprend la main', async () => {
    const s: MetaState = { fb: [], ig: [igPost(1)], refreshed: 0, calls: [] };
    const env = { ...ENV, FACEBOOK_PAGE_ID: '' };
    await run(s, env);
    expect(s.refreshed).toBe(1);
    await again();
    s.calls = [];
    await run(s, env);
    expect(s.refreshed).toBe(1);
    expect(s.calls.some(c => c.includes('access_token=IGTOKEN-NEW'))).toBe(true);
    await again();
    await run(s, { ...env, INSTAGRAM_TOKEN: 'AUTRE' });
    expect(s.refreshed).toBe(2);
    expect((await tokenRow()).token).toBe('AUTRE-NEW');
  });

  it('Instagram relié à la page Facebook : le jeton de la page suffit', async () => {
    const s: MetaState = { fb: [], ig: [igPost(1)], refreshed: 0, calls: [] };
    expect(await run(s, { SUPABASE_URL: ENV.SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY: 'service', FACEBOOK_PAGE_TOKEN: 'PAGETOKEN', INSTAGRAM_ACCOUNT_ID: 'IGID' })).toEqual({ instagram: 1 });
    expect(s.calls.some(c => c.startsWith('https://graph.facebook.com/v26.0/IGID/media?'))).toBe(true);
    expect(s.refreshed).toBe(0);
  });

  it('sans clé Meta : erreur claire, rien n\'est touché', async () => {
    const res = await syncSocial(new Request('https://x', { method: 'POST' }), { env: k => ({ SUPABASE_URL: 'https://ref.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 's' })[k], createClient: client, fetch: meta({ fb: [], ig: [], refreshed: 0, calls: [] }) });
    expect(res.status).toBe(500);
    expect((await res.json()).error).toMatch(/Configuration incomplète/);
    expect(await root('select * from club_social_settings where last_run is not null')).toEqual([]);
  });
});

describe('l\'accueil', () => {
  it('dates des publications : aujourd\'hui, hier, il y a N jours, puis la date', async () => {
    const { ago, demoFeed } = await import('../src/lib/social');
    const now = Date.parse('2026-12-05T10:00:00+01:00');
    expect(ago('2026-12-05T08:00:00+01:00', now)).toBe('aujourd\'hui');
    expect(ago('2026-12-04T23:30:00+01:00', now)).toBe('hier');
    expect(ago('2026-12-02T20:00:00+01:00', now)).toBe('il y a 3 jours');
    expect(ago('2026-11-20T20:00:00+01:00', now)).toBe('20 novembre');
    expect(ago('2025-01-20T20:00:00+01:00', now)).toBe('20 janvier 2025');
    expect(ago('n\'importe quoi', now)).toBe('');
    const demo = demoFeed(now, false);
    expect(demo.health).toBeNull();
    expect(demo.posts.map(p => p.posted_at)).toEqual([...demo.posts.map(p => p.posted_at)].sort().reverse());
    expect(demoFeed(now, true).health!.accounts.every(a => a.error === null)).toBe(true);
  });
});
