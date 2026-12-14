// config.js – inställningar för hela appen
//
// PROXY_URL: adressen till Parkeras Cloudflare Worker (se worker/README.md).
// När den är satt får alla användare Göteborgs Stads data utan egen nyckel.
// Lämna tom ('') för att bara använda egen nyckel.
export const PROXY_URL = 'https://parkera.elias-sahli.workers.dev';

// STATS_URL: adressen till statistik-workern (worker/stats.js), t.ex. 'https://parkera-stats.DITTNAMN.workers.dev'.
// Tom = ingen statistik skickas.
export const STATS_URL = '';
