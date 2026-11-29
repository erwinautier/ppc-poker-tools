/**
 * Les deux fonctions serveur du paiement en ligne (règles : 008_club_bar_online.sql) :
 *  - pay    (bar-pay)       : l'adhérent connecté ouvre un paiement, ou revient de HelloAsso ;
 *  - notify (bar-helloasso) : HelloAsso prévient qu'un paiement a bougé.
 * On ne croit ni le navigateur ni l'avis de HelloAsso : chaque paiement est relu chez
 * HelloAsso avant de solder l'ardoise. Aucune dépendance à Deno, pour les tests.
 */
import { HaError, helloasso, paidOrder, type HelloAsso, type TokenStore } from './helloasso.ts';

interface RpcResult { data: unknown; error: { message: string; code?: string } | null }
/** Le peu du client Supabase dont on se sert. */
export interface SupabaseLike {
  rpc(fn: string, args?: object): PromiseLike<RpcResult>;
  auth: { getUser(jwt?: string): Promise<{ data: { user: { email?: string | null } | null } }> };
}
export type CreateClient = (url: string, key: string, options?: object) => SupabaseLike;
export interface Deps {
  env(key: string): string | undefined;
  createClient: CreateClient;
  /** Pour les tests : HelloAsso et Supabase simulés. */
  fetch?: typeof fetch;
}

export const DEFAULT_SITE = 'https://www.penthievre-poker-club.fr';
const ITEM = { slate: 'Buvette du club : règlement de l\'ardoise', topup: 'Buvette du club : recharge du compte' } as const;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KEY = /^[0-9a-f]{64}$/;

const CORS = {
  'access-control-allow-origin': '*',
  // Tous les en-têtes que le client Supabase peut envoyer (liste de supabase-js/cors).
  'access-control-allow-headers': 'authorization, x-client-info, apikey, content-type, x-retry-count, traceparent, tracestate, baggage',
  'access-control-allow-methods': 'POST, OPTIONS',
};
const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...CORS, 'content-type': 'application/json' } });

/** Refus attendu (règle, donnée) : le message est pour la personne. */
class Refused extends Error {}

interface Checkout { id: string; ha_id: number | null; amount: number; status: 'open' | 'paid' }
export type Settled = 'paid' | 'open';

async function call<T>(sb: SupabaseLike, fn: string, args?: object): Promise<T> {
  const { data, error } = await sb.rpc(fn, args);
  if (!error) return data as T;
  if (error.code === 'P0001') throw new Refused(error.message);
  if (error.code === 'PGRST202' || error.code === '42883') throw new Refused('Le paiement en ligne n\'est pas encore installé sur la base (scripts 008 et 010).');
  if (error.code === '42501') throw new Refused('Réservé aux adhérents connectés.');
  throw new Error(`${fn} : ${error.message}`);
}

/** L'adresse du site où revenir : celle d'où vient la demande si elle est connue, sinon la première. */
export function siteFor(origin: string | null, sites: string[]): string {
  const o = (origin ?? '').replace(/\/+$/, '');
  return sites.includes(o) ? o : sites[0];
}

function setup(deps: Deps) {
  const e = (k: string) => deps.env(k)?.trim() || undefined;
  const url = e('SUPABASE_URL'), anon = e('SUPABASE_ANON_KEY'), service = e('SUPABASE_SERVICE_ROLE_KEY');
  const clientId = e('HELLOASSO_CLIENT_ID'), clientSecret = e('HELLOASSO_CLIENT_SECRET'), organization = e('HELLOASSO_ORGANIZATION');
  if (!url || !anon || !service || !clientId || !clientSecret || !organization) return null;
  const sites = (e('SITE_URLS') ?? DEFAULT_SITE).split(',').map(s => s.trim().replace(/\/+$/, '')).filter(s => s.startsWith('https://'));
  if (sites.length === 0) return null;
  const options = (headers?: Record<string, string>) => ({
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { ...(deps.fetch ? { fetch: deps.fetch } : {}), ...(headers ? { headers } : {}) },
  });
  const admin = deps.createClient(url, service, options());
  const tokens: TokenStore = {
    get: () => call<string | null>(admin, 'club_bar_ha_token'),
    save: (token, at) => call<void>(admin, 'club_bar_ha_token_save', { p_token: token, p_expires: at.toISOString() }),
  };
  const ha: HelloAsso = helloasso({ clientId, clientSecret, organization, sandbox: /^(1|true|oui|yes)$/i.test(e('HELLOASSO_SANDBOX') ?? '') }, tokens, deps.fetch ?? fetch);
  return {
    sites, ha,
    user: (authorization: string) => deps.createClient(url, anon, options({ Authorization: authorization })),
    find: (q: { p_id?: string; p_ha?: number }) => call<Checkout | null>(admin, 'club_bar_checkout_find', q),
    attach: (id: string, ha: number) => call<void>(admin, 'club_bar_checkout_attach', { p_id: id, p_ha: ha }),
    paid: (id: string, order: number) => call<unknown>(admin, 'club_bar_checkout_paid', { p_id: id, p_order: order }),
    // Le QR code d'un non-premium : la base vérifie la clé ; ouvert seulement avec la clé de service.
    openByKey: (key: string, amount: number | null) => call<{ id: string; amount: number; kind?: 'slate' | 'topup' }>(admin, 'club_bar_checkout_open_key', { p_key: key, ...(amount === null ? {} : { p_amount: amount }) }),
  };
}
type Setup = NonNullable<ReturnType<typeof setup>>;

/** Relit le paiement chez HelloAsso ; payé, il solde l'ardoise (une seule fois). */
async function settle(s: Setup, c: Checkout): Promise<Settled> {
  if (c.status === 'paid') return 'paid';
  if (c.ha_id === null) return 'open';
  const order = paidOrder(await s.ha.read(c.ha_id), { checkout: c.id, amount: c.amount });
  if (order === null) return 'open';
  await s.paid(c.id, order);
  return 'paid';
}

function failure(e: unknown): Response {
  if (e instanceof Refused) return reply({ error: e.message }, 400);
  console.error(e);
  if (e instanceof HaError) {
    return reply({ error: e.status === 409 ? e.message : 'Le paiement en ligne est indisponible pour le moment : réessaie plus tard, ou paie autrement.' }, 502);
  }
  return reply({ error: 'Erreur du serveur : réessaie dans un instant.' }, 500);
}

/**
 * bar-pay : { action: 'start' } rend l'adresse de la page HelloAsso pour régler l'ardoise,
 * { action: 'start', amount } pour recharger le compte de ce montant (en centimes, contrôlé par la base) ;
 * { action: 'confirm', checkoutIntentId } dit si c'est payé ;
 * { action: 'link', key } : la même chose depuis le QR code d'un adhérent sans compte (non premium).
 */
export async function pay(req: Request, deps: Deps): Promise<Response> {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return reply({ error: 'Méthode non prévue.' }, 405);
  const s = setup(deps);
  if (!s) return reply({ error: 'Le paiement en ligne n\'est pas encore configuré sur le serveur.' }, 503);
  const authorization = req.headers.get('authorization') ?? '';
  if (!/^Bearer \S+$/.test(authorization)) return reply({ error: 'Connecte-toi pour payer.' }, 401);
  const body = await req.json().catch(() => ({})) as { action?: unknown; checkoutIntentId?: unknown; amount?: unknown; key?: unknown };
  const user = s.user(authorization);
  const topup = body.amount === undefined || body.amount === null ? null : Number(body.amount);
  if (topup !== null && !Number.isSafeInteger(topup)) return reply({ error: 'Montant invalide.' }, 400);
  try {
    if (body.action === 'link') {
      const key = typeof body.key === 'string' ? body.key : '';
      if (!KEY.test(key)) return reply({ error: 'Ce QR code n\'est pas valable.' }, 400);
      const c = await s.openByKey(key, topup);
      const site = siteFor(req.headers.get('origin'), s.sites);
      // Pas d'e-mail connu : HelloAsso le demande. La clé ne part jamais chez HelloAsso.
      const r = await s.ha.open({
        amount: c.amount, itemName: ITEM[c.kind ?? 'slate'], email: null, metadata: { checkout: c.id },
        returnUrl: `${site}/club/?ha=lien`, backUrl: `${site}/club/?ha=retour`, errorUrl: `${site}/club/?ha=erreur`,
      });
      await s.attach(c.id, r.id);
      return reply({ url: r.redirectUrl, amount: c.amount });
    }
    if (body.action === 'start') {
      // Sans montant, aucun argument : la base d'avant le script 010 ne connaît que cette forme.
      const c = await call<{ id: string; amount: number; kind?: 'slate' | 'topup' }>(user, 'club_bar_checkout_open', topup === null ? undefined : { p_amount: topup });
      // Pour pré-remplir la page HelloAsso et y envoyer le reçu ; facultatif.
      const email = await user.auth.getUser(authorization.slice(7)).then(r => r.data.user?.email ?? null, () => null);
      const site = siteFor(req.headers.get('origin'), s.sites);
      const r = await s.ha.open({
        amount: c.amount, itemName: ITEM[c.kind ?? 'slate'], email, metadata: { checkout: c.id },
        returnUrl: `${site}/club/`, backUrl: `${site}/club/?ha=retour`, errorUrl: `${site}/club/?ha=erreur`,
      });
      await s.attach(c.id, r.id);
      return reply({ url: r.redirectUrl, amount: c.amount });
    }
    if (body.action === 'confirm') {
      const ha = Number(body.checkoutIntentId);
      if (!Number.isSafeInteger(ha) || ha <= 0) return reply({ error: 'Paiement introuvable.' }, 400);
      const mine = await call<{ id: string; amount: number }>(user, 'club_bar_checkout_mine', { p_ha: ha });
      const c = await s.find({ p_id: mine.id });
      if (!c) return reply({ error: 'Paiement introuvable.' }, 400);
      return reply({ status: await settle(s, c), amount: c.amount });
    }
    return reply({ error: 'Action inconnue.' }, 400);
  } catch (e) {
    return failure(e);
  }
}

/** Quel paiement relire, d'après l'avis : nos metadata d'abord, sinon le numéro HelloAsso. */
export function target(body: unknown): { p_id: string } | { p_ha: number } | null {
  const b = (body ?? {}) as { metadata?: { checkout?: unknown } | null; data?: { checkoutIntentId?: unknown; order?: { checkoutIntentId?: unknown } | null } | null };
  const id = b.metadata?.checkout;
  if (typeof id === 'string' && UUID.test(id)) return { p_id: id.toLowerCase() };
  const ha = Number(b.data?.order?.checkoutIntentId ?? b.data?.checkoutIntentId);
  return Number.isSafeInteger(ha) && ha > 0 ? { p_ha: ha } : null;
}

/**
 * bar-helloasso : l'avis de HelloAsso. Son contenu ne sert qu'à savoir quel paiement relire.
 * Réponse 200, sauf panne de notre côté ou de HelloAsso : il réessaiera (pendant 27 h).
 */
export async function notify(req: Request, deps: Deps): Promise<Response> {
  if (req.method !== 'POST') return reply({ status: 'ignored' });
  const s = setup(deps);
  if (!s) return reply({ error: 'Le paiement en ligne n\'est pas encore configuré sur le serveur.' }, 503);
  let body: unknown;
  try { body = JSON.parse(await req.text()); } catch { return reply({ status: 'ignored' }); }
  const t = target(body);
  if (!t) return reply({ status: 'ignored' });
  try {
    const c = await s.find(t);
    if (!c) return reply({ status: 'unknown' });
    return reply({ status: await settle(s, c) });
  } catch (e) {
    if (e instanceof Refused) return reply({ status: 'unknown' });
    console.error(e);
    return reply({ error: 'Réessaie plus tard.' }, 500);
  }
}
