// Envoie les e-mails du club notés par la base (sans compte : déployer avec --no-verify-jwt). Voir ../_shared/mail.ts.
import { createClient } from 'npm:@supabase/supabase-js@2.119.2';
import type { CreateClient } from '../_shared/app.ts';
import { sendMails } from '../_shared/mail.ts';

Deno.serve(req => sendMails(req, { env: k => Deno.env.get(k), createClient: createClient as unknown as CreateClient }));
