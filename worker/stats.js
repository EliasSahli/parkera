// Parkera – anonym användningsstatistik per företag (Cloudflare Worker + KV, gratisnivå)
//
// Appen skickar bara: licens-id (företaget, inte personen), händelse och appversion.
// Ingen position, ingen IP-adress, inga cookies sparas. Räknas per dag och företag.
//
//   POST /e        { "l": "rorfirman-ab12", "e": "search", "v": "1.4.0" }   -> 204
//   GET  /stats    Authorization: Bearer <STATS_KEY>                        -> summering 30 dagar
//
// Bindningar i Cloudflare: KV-namnrymd STATS, hemlighet STATS_KEY (lång slumpad text).
const ALLOWED_ORIGINS = ['https://eliassahli.github.io', 'http://localhost:8000'];
export const EVENTS = new Set(['open', 'search', 'go', 'pay']);
const LIC_RE = /^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/;
const DAYS_KEPT = 400;

function cors(origin) {
  return {
    'Access-Control-Allow-Origin': ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0],
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type',
    Vary: 'Origin',
  };
}
const json = (b, s, origin) => new Response(JSON.stringify(b), { status: s, headers: { 'Content-Type': 'application/json', ...cors(origin) } });

// Tidskonstant jämförelse av nyckeln
function sameKey(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length || !a.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const origin = request.headers.get('Origin') || '';
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors(origin) });

    if (request.method === 'POST' && url.pathname === '/e') {
      if (origin && !ALLOWED_ORIGINS.includes(origin)) return new Response(null, { status: 403 });
      let b;
      try { b = JSON.parse((await request.text()).slice(0, 300)); } catch { return new Response(null, { status: 400 }); }
      if (!LIC_RE.test(b?.l || '') || !EVENTS.has(b?.e)) return new Response(null, { status: 400, headers: cors(origin) });
      const day = new Date().toISOString().slice(0, 10);
      const key = `d:${day}:${b.l}:${b.e}`;
      const n = Number(await env.STATS.get(key)) || 0;
      await env.STATS.put(key, String(n + 1), { expirationTtl: DAYS_KEPT * 86400 });
      return new Response(null, { status: 204, headers: cors(origin) });
    }

    if (request.method === 'GET' && url.pathname === '/stats') {
      const auth = (request.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
      if (!sameKey(auth, env.STATS_KEY || '')) return json({ error: 'nekad' }, 401, origin);
      const since = new Date(Date.now() - 30 * 864e5).toISOString().slice(0, 10);
      const out = {};
      let cursor;
      do {
        const page = await env.STATS.list({ prefix: 'd:', cursor });
        for (const k of page.keys) {
          const [, day, lic, ev] = k.name.split(':');
          if (day < since) continue;
          const n = Number(await env.STATS.get(k.name)) || 0;
          const r = (out[lic] ||= { open: 0, search: 0, go: 0, pay: 0, days: [], last: null });
          r[ev] += n;
          if (!r.days.includes(day)) r.days.push(day);
          if (!r.last || day > r.last) r.last = day;
        }
        cursor = page.list_complete ? null : page.cursor;
      } while (cursor);
      for (const r of Object.values(out)) { r.activeDays = r.days.length; delete r.days; }
      return json({ since, byLicense: out }, 200, origin);
    }
    return new Response('Parkera statistik', { status: 404, headers: cors(origin) });
  },
};
