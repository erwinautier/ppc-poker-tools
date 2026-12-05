// Lit les publications Facebook et Instagram du club (sans compte : déployer avec --no-verify-jwt). Voir ../_shared/social.ts.
import { createClient } from 'npm:@supabase/supabase-js@2.119.2';
import type { CreateClient } from '../_shared/app.ts';
import { syncSocial } from '../_shared/social.ts';

Deno.serve(req => syncSocial(req, { env: k => Deno.env.get(k), createClient: createClient as unknown as CreateClient }));
