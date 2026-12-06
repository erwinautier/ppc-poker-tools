/**
 * Envoi des e-mails du club (règles : 014_club_mails.sql). La base note chaque e-mail ;
 * cette fonction les envoie par Brevo, puis les marque. Personne ne choisit le contenu
 * ni le destinataire de l'extérieur : un appel ne fait que vider la file d'attente.
 * Aucune dépendance à Deno, pour les tests.
 */
import type { CreateClient, SupabaseLike } from './app.ts';

export interface MailDeps {
  env(key: string): string | undefined;
  createClient: CreateClient;
  /** Pour les tests : Brevo simulé. */
  fetch?: typeof fetch;
}

export interface Outgoing {
  id: string;
  kind: 'new_account' | 'welcome';
  to_email: string;
  payload: Record<string, unknown>;
  created_at: string;
  attempts: number;
}

export interface Message { subject: string; html: string; text: string; replyTo: string | null }

export const SITE = 'https://www.penthievre-poker-club.fr';
export const FROM = 'contact@penthievre-poker-club.fr';
const CLUB = 'Penthièvre Poker Club';
const BREVO = 'https://api.brevo.com/v3/smtp/email';

const EMAIL = /^[^@\s<>"]+@[^@\s<>"]+\.[^@\s<>"]+$/;
const esc = (s: string) => s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
/** Texte venu d'un compte : une ligne, sans caractères de contrôle, raisonnable. */
const line = (x: unknown, max = 80) => String(x ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
const when = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : new Intl.DateTimeFormat('fr-FR', { dateStyle: 'full', timeStyle: 'short', timeZone: 'Europe/Paris' }).format(d).replace(':', ' h ');
};

function page(title: string, paragraphs: string[], button: { href: string; label: string } | null): string {
  const body = paragraphs.map(p => `<p style="margin:0 0 14px">${p}</p>`).join('');
  const cta = button ? `<p style="margin:22px 0"><a href="${esc(button.href)}" style="display:inline-block;background:#C9A85B;color:#0B2238;text-decoration:none;font-weight:700;padding:12px 20px;border-radius:8px">${esc(button.label)}</a></p>` : '';
  return `<!doctype html><html lang="fr"><body style="margin:0;background:#f4f1ea;font-family:Arial,Helvetica,sans-serif;color:#1d2433;line-height:1.5">
<div style="max-width:560px;margin:0 auto;padding:24px 16px"><div style="background:#ffffff;border-radius:12px;padding:24px">
<p style="margin:0 0 6px;font-size:12px;letter-spacing:.08em;text-transform:uppercase;color:#a0761a;font-weight:700">${esc(CLUB)}</p>
<h1 style="margin:0 0 18px;font-size:20px">${esc(title)}</h1>${body}${cta}
</div><p style="font-size:12px;color:#6b7280;margin:14px 4px">Message automatique de l'application du club.</p></div></body></html>`;
}

/** Le contenu de chaque e-mail. Les données d'un compte sont toujours échappées. */
export function render(m: Outgoing, site: string): Message {
  if (m.kind === 'new_account') {
    const email = line(m.payload.email, 120), name = line(m.payload.username) || 'Sans pseudo';
    const link = `${site}/club/#/adherents`;
    const date = when(String(m.payload.created_at ?? m.created_at));
    return {
      subject: `Nouveau compte à valider : ${name}`,
      replyTo: EMAIL.test(email) ? email : null,
      html: page('Un nouveau compte attend sa validation', [
        `<b>${esc(name)}</b> (${esc(email)}) a créé son compte${date ? ` le ${esc(date)}` : ''}.`,
        'Le compte attend qu\'un gestionnaire ou un administrateur le valide, dans Le Club, page Adhérents. Pour répondre à cette personne, réponds simplement à cet e-mail.',
      ], { href: link, label: 'Voir les comptes à valider' }),
      text: `${name} (${email}) a créé son compte${date ? ` le ${date}` : ''}.\n\nLe compte attend qu'un gestionnaire ou un administrateur le valide, dans Le Club, page Adhérents :\n${link}\n\nPour répondre à cette personne, réponds simplement à cet e-mail.\n\n-- \nMessage automatique de l'application du ${CLUB}.`,
    };
  }
  const first = line(m.payload.name).split(' ')[0];
  return {
    subject: `Bienvenue au ${CLUB} : ton compte est validé`,
    replyTo: null,
    html: page(first ? `Bienvenue, ${first} !` : 'Bienvenue !', [
      'Le bureau du club a validé ton compte. Tu as maintenant accès à toute l\'application : les tournois et le championnat dans Le Club, et les outils pour progresser.',
      'Connecte-toi avec l\'adresse et le mot de passe choisis à l\'inscription.',
      'Une question ? Réponds simplement à cet e-mail.',
    ], { href: `${site}/`, label: 'Ouvrir l\'application' }),
    text: `${first ? `Bienvenue, ${first} !` : 'Bienvenue !'}\n\nLe bureau du club a validé ton compte. Tu as maintenant accès à toute l'application : les tournois et le championnat dans Le Club, et les outils pour progresser.\n\nConnecte-toi avec l'adresse et le mot de passe choisis à l'inscription :\n${site}/\n\nUne question ? Réponds simplement à cet e-mail.\n\n-- \n${CLUB}`,
  };
}

const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** Vide la file : appelé par la base (pg_net) à chaque nouvel e-mail, et toutes les 10 minutes. */
export async function sendMails(req: Request, deps: MailDeps): Promise<Response> {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204 });
  const e = (k: string) => deps.env(k)?.trim() || undefined;
  const url = e('SUPABASE_URL'), service = e('SUPABASE_SERVICE_ROLE_KEY'), key = e('BREVO_API_KEY');
  // Sans clé, on ne touche pas à la file : rien n'est perdu, tout partira une fois la clé posée.
  if (!url || !service || !key) return reply({ error: 'Configuration incomplète (BREVO_API_KEY ?).' }, 500);
  const from = e('MAIL_FROM') ?? FROM;
  const site = (e('SITE_URL') ?? SITE).replace(/\/+$/, '');
  const http = deps.fetch ?? fetch;
  const db: SupabaseLike = deps.createClient(url, service, { auth: { persistSession: false, autoRefreshToken: false } });

  const { data, error } = await db.rpc('club_mail_take', { p_limit: 20 });
  if (error) return reply({ error: error.message }, 500);
  let sent = 0, failed = 0;
  for (const m of (data ?? []) as Outgoing[]) {
    let problem: string | null = null;
    try {
      if (!EMAIL.test(m.to_email)) throw new Error(`Adresse invalide : ${m.to_email}`);
      const msg = render(m, site);
      const r = await http(BREVO, {
        method: 'POST',
        headers: { 'api-key': key, accept: 'application/json', 'content-type': 'application/json' },
        body: JSON.stringify({
          sender: { name: CLUB, email: from },
          to: [{ email: m.to_email }],
          replyTo: { email: msg.replyTo ?? from },
          subject: msg.subject,
          htmlContent: msg.html,
          textContent: msg.text,
          tags: [`club-${m.kind}`],
        }),
      });
      if (!r.ok) throw new Error(`Brevo ${r.status} : ${(await r.text()).slice(0, 300)}`);
    } catch (x) {
      problem = x instanceof Error ? x.message : String(x);
    }
    await db.rpc('club_mail_done', { p_id: m.id, p_error: problem });
    if (problem) failed++; else sent++;
  }
  return reply({ sent, failed });
}
