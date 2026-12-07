/** Les publications Facebook et Instagram du club (018_club_social.sql, fonction « club-social »). */

export type Network = 'facebook' | 'instagram';
export interface SocialPost {
  id: string;
  network: Network;
  url: string;
  caption: string;
  /** Photo copiée dans le stockage du club, ou null pour un texte seul. */
  image: string | null;
  kind: 'image' | 'video' | 'album' | 'text';
  posted_at: string;
}
export interface SocialAccount { network: Network; name: string; url: string }
export interface SocialHealth {
  enabled: boolean;
  last_run: string | null;
  accounts: { network: Network; checked_at: string | null; tried_at: string | null; error: string | null }[];
}
export interface SocialFeed { accounts: SocialAccount[]; posts: SocialPost[]; health: SocialHealth | null }

export const NETWORK: Record<Network, string> = { facebook: 'Facebook', instagram: 'Instagram' };

const DAY = 86_400_000;
const dayOf = (t: number) => new Date(t).toLocaleDateString('fr-CA', { timeZone: 'Europe/Paris' });

/** « aujourd'hui », « hier », « il y a 3 jours », puis la date. */
export function ago(iso: string, now: number): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return '';
  if (dayOf(t) === dayOf(now)) return 'aujourd\'hui';
  if (dayOf(t) === dayOf(now - DAY)) return 'hier';
  const days = Math.round((Date.parse(dayOf(now)) - Date.parse(dayOf(t))) / DAY);
  if (days > 1 && days < 7) return `il y a ${days} jours`;
  return new Date(t).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', ...(now - t > 300 * DAY ? { year: 'numeric' } : {}), timeZone: 'Europe/Paris' });
}

/** Image de démonstration : un visuel aux couleurs du club, sans photo réelle. */
function poster(title: string, sub: string, suit: string, hue: number): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 600">
<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="hsl(${hue} 55% 16%)"/><stop offset="1" stop-color="hsl(${hue + 20} 60% 30%)"/></linearGradient></defs>
<rect width="600" height="600" fill="url(#g)"/>
<text x="300" y="290" text-anchor="middle" font-size="230" fill="#F2B81A" opacity=".9" font-family="Georgia, serif">${suit}</text>
<text x="300" y="420" text-anchor="middle" font-size="44" font-weight="700" fill="#F7F3E8" font-family="Arial, sans-serif">${title}</text>
<text x="300" y="470" text-anchor="middle" font-size="26" fill="#F2B81A" font-family="Arial, sans-serif">${sub}</text>
</svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

/** Le fil de la démo : un club fictif, des publications inventées. */
export function demoFeed(now: number, staff: boolean): SocialFeed {
  const at = (days: number, hour = 19) => { const d = new Date(now - days * DAY); d.setHours(hour, 30, 0, 0); return d.toISOString(); };
  const posts: SocialPost[] = [
    { id: 'instagram:d1', network: 'instagram', url: 'https://www.instagram.com/', kind: 'image', posted_at: at(1, 23),
      caption: 'Belle soirée hier : 24 joueurs pour la manche 4 du championnat. Bravo au vainqueur, et merci à tous ! Prochaine manche jeudi prochain.',
      image: poster('Manche 4', '24 joueurs', '♠', 222) },
    { id: 'facebook:d2', network: 'facebook', url: 'https://www.facebook.com/', kind: 'text', posted_at: at(3, 12), image: null,
      caption: 'Soirée découverte le samedi 12 : on vous apprend les bases du Texas Hold\'em, sans argent en jeu. Ouvert à tous, sur inscription. Venez avec un ami !' },
    { id: 'instagram:d3', network: 'instagram', url: 'https://www.instagram.com/', kind: 'video', posted_at: at(5, 22),
      caption: 'La table finale de la manche 3, en accéléré.', image: poster('Table finale', 'Manche 3', '♥', 350) },
    { id: 'facebook:d4', network: 'facebook', url: 'https://www.facebook.com/', kind: 'image', posted_at: at(8, 10),
      caption: 'Le programme des tournois de décembre est en ligne, avec la Soirée Turbo de Noël.', image: poster('Décembre', 'Le programme', '♦', 205) },
    { id: 'instagram:d5', network: 'instagram', url: 'https://www.instagram.com/', kind: 'album', posted_at: at(12, 21),
      caption: 'Retour en images sur la manche 2.', image: poster('Manche 2', 'En images', '♣', 160) },
    { id: 'instagram:d6', network: 'instagram', url: 'https://www.instagram.com/', kind: 'image', posted_at: at(20, 18),
      caption: 'Nouvelle saison, nouveau championnat : 10 manches et une grande finale au printemps.', image: poster('Saison 2026-2027', 'C\'est parti', '♠', 40) },
  ];
  const checked = new Date(now - 20 * 60_000).toISOString();
  return {
    accounts: [
      { network: 'facebook', name: 'Club de démonstration', url: 'https://www.facebook.com/' },
      { network: 'instagram', name: '@club_demo', url: 'https://www.instagram.com/' },
    ],
    posts,
    health: staff ? { enabled: true, last_run: checked, accounts: (['facebook', 'instagram'] as const).map(network => ({ network, checked_at: checked, tried_at: checked, error: null })) } : null,
  };
}
