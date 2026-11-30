/**
 * HelloAsso Checkout (API v5) : le jeton d'accès, l'ouverture d'un paiement, sa relecture.
 * Aucune dépendance à Deno : le même code tourne dans les tests.
 * Documentation : https://dev.helloasso.com/docs
 */

export interface HaConfig {
  clientId: string;
  clientSecret: string;
  /** Le « slug » de l'association, celui de son adresse helloasso.com/associations/… */
  organization: string;
  /** Environnement de test (helloasso-sandbox.com) : fausses cartes, aucun argent réel. */
  sandbox: boolean;
}

/** Où garder le jeton (valable 30 minutes) : HelloAsso interdit d'en redemander à chaque appel. */
export interface TokenStore {
  /** Le jeton encore valable, ou rien. */
  get(): Promise<string | null>;
  save(token: string, expiresAt: Date): Promise<void>;
}

/** Ce qui nous sert dans la réponse de GET checkout-intents/{id}. */
export interface CheckoutIntent {
  id: number;
  redirectUrl?: string | null;
  metadata?: Record<string, unknown> | null;
  /** Présente seulement quand le paiement est autorisé. */
  order?: {
    id: number;
    amount?: { total?: number } | null;
    items?: { amount?: number }[] | null;
    payments?: { amount?: number; amountTip?: number; state?: string }[] | null;
  } | null;
}

export class HaError extends Error {
  status: number;
  constructor(message: string, status: number) { super(message); this.status = status; }
}

export const haBase = (sandbox: boolean) => sandbox ? 'https://api.helloasso-sandbox.com' : 'https://api.helloasso.com';
/** Le club se présente : certains filtres refusent les appels anonymes venus de serveurs. */
export const HA_AGENT = 'PPC-Poker-Tools/1.0 (+https://www.penthievre-poker-club.fr)';

/** Pour le journal du serveur : la réponse d'un refus, sans balises, et qui l'a renvoyée. */
async function why(r: Response): Promise<string> {
  const text = (await r.text().catch(() => '')).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 300);
  const by = [r.headers.get('server'), r.headers.get('cf-ray') && `cf-ray ${r.headers.get('cf-ray')}`].filter(Boolean).join(', ');
  return [by && `[${by}]`, text].filter(Boolean).join(' ');
}

export interface OpenCheckout {
  /** En centimes. */
  amount: number;
  itemName: string;
  returnUrl: string;
  backUrl: string;
  errorUrl: string;
  email?: string | null;
  metadata: Record<string, string>;
}

export interface HelloAsso {
  open(o: OpenCheckout): Promise<{ id: number; redirectUrl: string }>;
  read(id: number): Promise<CheckoutIntent>;
}

export function helloasso(cfg: HaConfig, store: TokenStore, http: typeof fetch = fetch): HelloAsso {
  const base = haBase(cfg.sandbox);

  async function fresh(): Promise<string> {
    const r = await http(`${base}/oauth2/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json', 'user-agent': HA_AGENT },
      body: new URLSearchParams({ grant_type: 'client_credentials', client_id: cfg.clientId, client_secret: cfg.clientSecret }).toString(),
    });
    if (!r.ok) throw new HaError(`HelloAsso refuse la connexion du club (${r.status}) : vérifie les clés. ${await why(r)}`.trim(), r.status);
    const j = await r.json() as { access_token?: string; expires_in?: number };
    if (!j.access_token) throw new HaError('Réponse inattendue de HelloAsso.', 502);
    // Une marge d'une minute : le jeton ne doit pas expirer en route.
    await store.save(j.access_token, new Date(Date.now() + Math.max(60, (j.expires_in ?? 1800) - 60) * 1000));
    return j.access_token;
  }

  async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
    const url = `${base}/v5/organizations/${encodeURIComponent(cfg.organization)}${path}`;
    const send = (token: string) => http(url, { ...init, headers: { ...init.headers, authorization: `Bearer ${token}`, accept: 'application/json', 'user-agent': HA_AGENT } });
    let r = await send(await store.get() ?? await fresh());
    // Jeton révoqué ou expiré plus tôt que prévu : un seul nouvel essai.
    if (r.status === 401) r = await send(await fresh());
    if (r.status === 409) throw new HaError('Le compte HelloAsso du club ne peut pas encore recevoir de paiement (vérification en cours).', 409);
    if (!r.ok) throw new HaError(`HelloAsso a répondu ${r.status}. ${await why(r)}`.trim(), r.status);
    return await r.json() as T;
  }

  return {
    async open(o) {
      const r = await call<{ id?: number; redirectUrl?: string }>('/checkout-intents', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          totalAmount: o.amount,
          initialAmount: o.amount,
          itemName: o.itemName.slice(0, 250),
          backUrl: o.backUrl,
          errorUrl: o.errorUrl,
          returnUrl: o.returnUrl,
          // Une ardoise n'est pas un don : pas de reçu fiscal.
          containsDonation: false,
          ...(o.email ? { payer: { email: o.email } } : {}),
          metadata: o.metadata,
        }),
      });
      if (typeof r.id !== 'number' || !r.redirectUrl) throw new HaError('Réponse inattendue de HelloAsso.', 502);
      return { id: r.id, redirectUrl: r.redirectUrl };
    },
    read: id => call<CheckoutIntent>(`/checkout-intents/${encodeURIComponent(String(id))}`),
  };
}

/**
 * La commande, si le paiement est fait : un paiement accepté (« Authorized »), notre propre
 * paiement (metadata), et le montant demandé. Sinon rien.
 */
export function paidOrder(ci: CheckoutIntent, expected: { checkout: string; amount: number }): number | null {
  const o = ci.order;
  if (!o || typeof o.id !== 'number') return null;
  const payments = o.payments ?? [];
  if (!payments.some(p => p.state === 'Authorized')) return null;
  if (ci.metadata?.checkout !== expected.checkout) return null;
  const sum = (list: { amount?: number }[]) => list.reduce((n, x) => n + (x.amount ?? 0), 0);
  const tips = payments.reduce((n, p) => n + (p.amountTip ?? 0), 0);
  // La contribution volontaire à HelloAsso ne compte pas : seul ce qui revient au club.
  const seen = [o.amount?.total, o.items ? sum(o.items) : undefined, sum(payments) - tips];
  return seen.includes(expected.amount) ? o.id : null;
}
