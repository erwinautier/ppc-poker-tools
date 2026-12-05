/**
 * Les publications Facebook et Instagram du club (règles : 018_club_social.sql).
 * La fonction lit la page et le compte chez Meta avec les clés des secrets Supabase,
 * copie chaque photo dans le stockage Supabase (les adresses des photos de Meta
 * expirent) et note les publications dans la base. Un appel de l'extérieur ne fait
 * rien de plus qu'une lecture, au plus une fois toutes les 10 minutes.
 * Aucune dépendance à Deno, pour les tests.
 *
 * Secrets (au moins un des deux comptes) :
 *  - FACEBOOK_PAGE_ID + FACEBOOK_PAGE_TOKEN : la page Facebook (jeton de page, sans fin) ;
 *  - INSTAGRAM_ACCOUNT_ID (+ FACEBOOK_PAGE_TOKEN) : le compte Instagram relié à la page ;
 *  - ou INSTAGRAM_TOKEN : le compte Instagram seul (jeton de 60 jours, renouvelé ici).
 *  - META_API_VERSION : facultatif (v26.0 par défaut).
 */
import type { CreateClient, SupabaseLike } from './app.ts';

export interface SocialDeps {
  env(key: string): string | undefined;
  createClient: CreateClient;
  /** Pour les tests : Meta et les photos simulés. */
  fetch?: typeof fetch;
  now?: () => number;
}

export type Network = 'facebook' | 'instagram';
export type Kind = 'image' | 'video' | 'album' | 'text';
/** Une publication lue chez Meta ; « picture » est l'adresse (provisoire) de sa photo. */
export interface Found { id: string; network: Network; url: string; caption: string; picture: string | null; kind: Kind; posted_at: string }
export interface Account { name: string; url: string; posts: Found[] }

interface Storage {
  from(bucket: string): {
    upload(path: string, body: ArrayBuffer | Uint8Array, options?: object): PromiseLike<{ error: { message: string } | null }>;
    remove(paths: string[]): PromiseLike<{ error: { message: string } | null }>;
  };
}
type Db = SupabaseLike & { storage: Storage };

export const BUCKET = 'club-social';
export const KEEP = 12;
const MAX_IMAGE = 5 * 1024 * 1024;
const TYPES: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif' };
const DAY = 86_400_000;

export class MetaError extends Error {
  constructor(message: string, readonly status: number, readonly code?: number) { super(message); }
}

/** Texte d'une publication : sans caractères de contrôle, 1000 signes au plus. */
export const clean = (s: unknown) => String(s ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim().slice(0, 1000);
const https = (s: unknown) => typeof s === 'string' && /^https:\/\/\S+$/.test(s) ? s : null;
const safeId = (s: unknown) => String(s ?? '').replace(/[^A-Za-z0-9_]/g, '_');
const when = (s: unknown) => { const t = Date.parse(String(s ?? '')); return Number.isNaN(t) ? null : new Date(t).toISOString(); };

async function graph<T>(http: typeof fetch, url: string): Promise<T> {
  const r = await http(url, { headers: { accept: 'application/json' } });
  const body = await r.json().catch(() => ({})) as { error?: { message?: string; code?: number } };
  if (!r.ok || body.error) {
    const code = body.error?.code;
    const what = code === 190 ? 'Jeton Meta expiré ou révoqué' : `Meta ${r.status}`;
    throw new MetaError(`${what} : ${body.error?.message ?? 'réponse inattendue'}`.slice(0, 300), r.status, code);
  }
  return body as T;
}

/** Page Facebook : ses dernières publications, avec photo ou texte. */
export function facebookPosts(raw: unknown): Found[] {
  const data = (raw as { data?: unknown[] } | null)?.data ?? [];
  const out: Found[] = [];
  for (const p of data as Record<string, unknown>[]) {
    const id = safeId(p.id), url = https(p.permalink_url), posted = when(p.created_time);
    const caption = clean(p.message), picture = https(p.full_picture);
    if (!id || !url || !posted || (!caption && !picture)) continue;
    out.push({ id: `facebook:${id}`, network: 'facebook', url, caption, picture, kind: picture ? 'image' : 'text', posted_at: posted });
  }
  return out.slice(0, KEEP);
}

/** Compte Instagram : photos, vidéos (leur vignette) et carrousels (la première photo). */
export function instagramPosts(raw: unknown): Found[] {
  const data = (raw as { data?: unknown[] } | null)?.data ?? [];
  const out: Found[] = [];
  for (const p of data as Record<string, unknown>[]) {
    const id = safeId(p.id), url = https(p.permalink), posted = when(p.timestamp);
    const type = String(p.media_type ?? '');
    const kind: Kind = type === 'VIDEO' ? 'video' : type === 'CAROUSEL_ALBUM' ? 'album' : 'image';
    const picture = kind === 'video' ? https(p.thumbnail_url) ?? https(p.media_url) : https(p.media_url) ?? https(p.thumbnail_url);
    if (!id || !url || !posted) continue;
    out.push({ id: `instagram:${id}`, network: 'instagram', url, caption: clean(p.caption), picture, kind, posted_at: posted });
  }
  return out.slice(0, KEEP);
}

async function sha(s: string): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(d)].slice(0, 12).map(b => b.toString(16).padStart(2, '0')).join('');
}

interface Begin { images: Record<string, string>; instagram: { token: string; expires: string | null; seed: string | null } | null }

function config(deps: SocialDeps) {
  const e = (k: string) => deps.env(k)?.trim() || undefined;
  const url = e('SUPABASE_URL'), service = e('SUPABASE_SERVICE_ROLE_KEY');
  const v = /^v\d+\.\d+$/.test(e('META_API_VERSION') ?? '') ? e('META_API_VERSION')! : 'v26.0';
  const page = e('FACEBOOK_PAGE_ID'), pageToken = e('FACEBOOK_PAGE_TOKEN');
  const igId = e('INSTAGRAM_ACCOUNT_ID'), igToken = e('INSTAGRAM_TOKEN');
  const facebook = page && pageToken ? { page, token: pageToken } : null;
  const instagram = igToken ? { login: true as const, token: igToken } : igId && pageToken ? { login: false as const, id: igId, token: pageToken } : null;
  if (!url || !service || (!facebook && !instagram)) return null;
  return { url: url.replace(/\/+$/, ''), service, v, facebook, instagram };
}
type Config = NonNullable<ReturnType<typeof config>>;

async function readFacebook(c: Config, http: typeof fetch): Promise<Account> {
  const f = c.facebook!;
  const q = new URLSearchParams({ fields: 'name,link', access_token: f.token });
  const page = await graph<{ name?: string; link?: string }>(http, `https://graph.facebook.com/${c.v}/${encodeURIComponent(f.page)}?${q}`);
  const p = new URLSearchParams({ fields: 'id,message,created_time,permalink_url,full_picture', limit: String(KEEP), access_token: f.token });
  const posts = await graph(http, `https://graph.facebook.com/${c.v}/${encodeURIComponent(f.page)}/posts?${p}`);
  return { name: clean(page.name).slice(0, 120), url: https(page.link) ?? `https://www.facebook.com/${encodeURIComponent(f.page)}`, posts: facebookPosts(posts) };
}

const MEDIA = 'id,caption,media_type,media_url,thumbnail_url,permalink,timestamp';
async function readInstagram(c: Config, token: string, http: typeof fetch): Promise<Account> {
  const ig = c.instagram!;
  const base = ig.login ? `https://graph.instagram.com/${c.v}/me` : `https://graph.facebook.com/${c.v}/${encodeURIComponent(ig.id)}`;
  const who = await graph<{ username?: string }>(http, `${base}?${new URLSearchParams({ fields: 'username', access_token: token })}`);
  const media = await graph(http, `${base}/media?${new URLSearchParams({ fields: MEDIA, limit: String(KEEP), access_token: token })}`);
  const user = String(who.username ?? '').replace(/[^A-Za-z0-9._]/g, '');
  return { name: user ? `@${user}` : 'Instagram', url: user ? `https://www.instagram.com/${user}/` : 'https://www.instagram.com/', posts: instagramPosts(media) };
}

/**
 * Le jeton Instagram à utiliser : celui gardé en base s'il descend du jeton des secrets
 * (sinon, un nouveau jeton y a été posé : on repart de lui). Renouvelé quand il lui reste
 * moins de 45 jours : un passage par heure suffit largement à ne jamais le perdre.
 */
async function instagramToken(db: Db, c: Config, kept: Begin['instagram'], http: typeof fetch, now: number): Promise<string> {
  const ig = c.instagram!;
  if (!ig.login) return ig.token;
  const seed = await sha(ig.token);
  const current = kept && kept.seed === seed ? kept : null;
  const token = current?.token ?? ig.token;
  const expires = current?.expires ? Date.parse(current.expires) : NaN;
  if (!Number.isNaN(expires) && expires - now > 45 * DAY) return token;
  try {
    const r = await graph<{ access_token?: string; expires_in?: number }>(http,
      `https://graph.instagram.com/refresh_access_token?${new URLSearchParams({ grant_type: 'ig_refresh_token', access_token: token })}`);
    if (r.access_token) {
      const until = new Date(now + (Number(r.expires_in) > 0 ? Number(r.expires_in) * 1000 : 60 * DAY)).toISOString();
      await call(db, 'club_social_token_save', { p_token: r.access_token, p_expires: until, p_seed: seed });
      return r.access_token;
    }
  } catch (e) {
    // Un jeton de moins de 24 h ne se renouvelle pas encore : il reste bon.
    console.warn('Jeton Instagram non renouvelé :', e instanceof Error ? e.message : e);
  }
  return token;
}

async function call<T>(db: SupabaseLike, fn: string, args?: object): Promise<T> {
  const { data, error } = await db.rpc(fn, args);
  if (error) throw new Error(`${fn} : ${error.message}`);
  return data as T;
}

/** Copie une photo dans le stockage ; rend son adresse publique, ou null. */
async function copy(db: Db, c: Config, p: Found, http: typeof fetch): Promise<string | null> {
  if (!p.picture) return null;
  try {
    const r = await http(p.picture);
    const type = (r.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
    const ext = TYPES[type];
    if (!r.ok || !ext || Number(r.headers.get('content-length') ?? 0) > MAX_IMAGE) return null;
    const bytes = await r.arrayBuffer();
    if (bytes.byteLength === 0 || bytes.byteLength > MAX_IMAGE) return null;
    const path = `${p.network}/${p.id.split(':')[1]}.${ext}`;
    const { error } = await db.storage.from(BUCKET).upload(path, bytes, { contentType: type, upsert: true, cacheControl: '86400' });
    if (error) throw new Error(error.message);
    return `${c.url}/storage/v1/object/public/${BUCKET}/${path}`;
  } catch (e) {
    console.warn(`Photo de ${p.id} non copiée :`, e instanceof Error ? e.message : e);
    return null;
  }
}

/** Le chemin dans le stockage d'une photo copiée par nous ; null pour toute autre adresse. */
export function storedPath(c: { url: string }, image: string): string | null {
  const prefix = `${c.url}/storage/v1/object/public/${BUCKET}/`;
  return image.startsWith(prefix) ? image.slice(prefix.length) : null;
}

const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** Un passage : appelé par la base (pg_net) toutes les heures, ou à la demande d'un administrateur. */
export async function syncSocial(req: Request, deps: SocialDeps): Promise<Response> {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204 });
  const c = config(deps);
  if (!c) return reply({ error: 'Configuration incomplète (FACEBOOK_PAGE_ID et FACEBOOK_PAGE_TOKEN, ou INSTAGRAM_TOKEN ?).' }, 500);
  const http = deps.fetch ?? fetch;
  const now = (deps.now ?? Date.now)();
  const db = deps.createClient(c.url, c.service, { auth: { persistSession: false, autoRefreshToken: false } }) as Db;

  let begin: Begin | null;
  try { begin = await call<Begin | null>(db, 'club_social_begin'); } catch (e) { return reply({ error: e instanceof Error ? e.message : String(e) }, 500); }
  if (!begin) return reply({ status: 'skipped' });

  const result: Partial<Record<Network, number | string>> = {};
  const sources: [Network, () => Promise<Account>][] = [];
  if (c.facebook) sources.push(['facebook', () => readFacebook(c, http)]);
  if (c.instagram) sources.push(['instagram', async () => readInstagram(c, await instagramToken(db, c, begin!.instagram, http, now), http)]);
  for (const [network, read] of sources) {
    try {
      const a = await read();
      const posts = [];
      for (const p of a.posts) {
        const image = begin.images[p.id] ?? await copy(db, c, p, http);
        // Sans photo (copie impossible) ni texte, il n'y aurait rien à montrer.
        if (!image && !p.caption) continue;
        posts.push({ id: p.id, url: p.url, caption: p.caption, image, kind: image ? p.kind : 'text', posted_at: p.posted_at });
      }
      const gone = await call<string[]>(db, 'club_social_save', { p_network: network, p_name: a.name, p_url: a.url, p_posts: posts });
      const paths = (gone ?? []).map(x => storedPath(c, x)).filter((x): x is string => x !== null);
      if (paths.length) {
        const { error } = await db.storage.from(BUCKET).remove(paths);
        if (error) console.warn('Photos anciennes non retirées :', error.message);
      }
      result[network] = posts.length;
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      console.error(network, message);
      await call(db, 'club_social_failed', { p_network: network, p_error: message }).catch(() => undefined);
      result[network] = 'error';
    }
  }
  return reply(result);
}
