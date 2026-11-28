// HelloAsso prévient qu'un paiement a bougé (sans compte : déployer avec --no-verify-jwt). Voir ../_shared/app.ts.
import { createClient } from 'npm:@supabase/supabase-js@2.119.2';
import { notify, type CreateClient } from '../_shared/app.ts';

Deno.serve(req => notify(req, { env: k => Deno.env.get(k), createClient: createClient as unknown as CreateClient }));
