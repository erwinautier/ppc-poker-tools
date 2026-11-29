/*
 * Service worker de l'appli PPC (installation sur téléphone).
 *
 * Volontairement minimal : il ne met RIEN en cache, pour que les tournois, l'horloge
 * et les classements restent toujours à jour. Il sert seulement à deux choses :
 *   1. rendre le site « installable » (Chrome / Android le demandent) ;
 *   2. afficher une page « Pas de réseau » propre si on ouvre l'appli hors connexion,
 *      au lieu du dinosaure du navigateur.
 * Seules les ouvertures de pages sont interceptées ; les appels Supabase, images,
 * scripts, etc. passent directement par le réseau, comme sans service worker.
 */

const OFFLINE_HTML = `<!DOCTYPE html>
<html lang="fr"><head><meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="theme-color" content="#0B2238">
<title>Pas de réseau · PPC</title>
<style>
  html,body{height:100%;margin:0}
  body{display:grid;place-items:center;background:#081A2B;color:#F7ECDD;
       font-family:Montserrat,system-ui,-apple-system,'Segoe UI',sans-serif;text-align:center;padding:24px}
  h1{font-size:1.2rem;letter-spacing:.08em;text-transform:uppercase;color:#C9A85B;margin:0 0 10px}
  p{color:#A9B5C3;line-height:1.6;margin:0 0 22px}
  button{border:0;border-radius:999px;padding:12px 26px;background:#C9A85B;color:#0B2238;
         font:inherit;font-weight:800;cursor:pointer}
</style></head>
<body><div>
  <div style="font-size:2.4rem;margin-bottom:12px">♠ ♥ ♣ ♦</div>
  <h1>Pas de réseau</h1>
  <p>L'appli du club a besoin d'internet.<br>Vérifie ta connexion puis réessaie.</p>
  <button onclick="location.reload()">Réessayer</button>
</div></body></html>`;

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

self.addEventListener('fetch', (event) => {
  if (event.request.mode !== 'navigate') return; // tout le reste : réseau direct
  event.respondWith(
    fetch(event.request).catch(
      () => new Response(OFFLINE_HTML, { headers: { 'Content-Type': 'text/html; charset=utf-8' } })
    )
  );
});
