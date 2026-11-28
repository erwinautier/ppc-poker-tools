// L'adhérent connecté ouvre un paiement HelloAsso, ou revient de HelloAsso. Voir ../_shared/app.ts.
import { createClient } from 'npm:@supabase/supabase-js@2.119.2';
import { pay, type CreateClient } from '../_shared/app.ts';

Deno.serve(req => pay(req, { env: k => Deno.env.get(k), createClient: createClient as unknown as CreateClient }));
