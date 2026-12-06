// license.js – licenser per företag (ren logik, testbar i Node).
//
// Varje kund får en länk med en hemlig kod: ?licens=<id>.<hemlighet>
// I repot finns bara data/licenses/<id>.json med SHA-256 av hemligheten – aldrig själva koden.
// Ta bort filen (eller sätt "active": false) så stängs kunden ute nästa gång appen kollar.
//
// Kontrollen sker i webbläsaren. Den stoppar vanliga användare, men eftersom webbsidan är publik
// kan en tekniskt kunnig person ta sig förbi den. Se README (Licenser) för hur man skärper det.

export const TOKEN_RE = /^([a-z0-9][a-z0-9-]{1,38}[a-z0-9])\.([A-Za-z0-9_-]{22,64})$/;
export const RECHECK_MS = 6 * 3600 * 1000; // kolla igen var 6:e timme
export const OFFLINE_GRACE_MS = 7 * 24 * 3600 * 1000; // utan nät: max 7 dagar sedan senaste godkända koll

export function parseToken(raw) {
  const t = String(raw || '').trim();
  // Tillåt att hela länken klistras in
  const m = /[?&]licens=([^&#\s]+)/.exec(t);
  const tok = m ? decodeURIComponent(m[1]) : t;
  const r = TOKEN_RE.exec(tok);
  return r ? { id: r[1], secret: r[2], token: tok } : null;
}

export async function sha256Hex(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// Jämför utan att avslöja var strängarna skiljer sig (tidskonstant)
function sameHex(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

// Slutdatum gäller hela dagen (svensk tid räcker med marginal: +1 dygn)
function expired(rec, now) {
  if (!rec.expires) return false;
  const end = Date.parse(`${rec.expires}T23:59:59+01:00`);
  return Number.isFinite(end) && now > end;
}

// -> { state: 'ok' | 'none' | 'invalid' | 'revoked' | 'expired' | 'offline', company, expires }
export async function verifyLicense({ token, fetchImpl = fetch, now = Date.now(), lastOk = null, base = '' } = {}) {
  const t = parseToken(token);
  if (!t) return { state: token ? 'invalid' : 'none' };
  let res;
  try {
    res = await fetchImpl(`${base}data/licenses/${t.id}.json?t=${now}`, { cache: 'no-store' });
  } catch {
    // Inget nät: släpp in om senaste godkända koll är färsk nog
    if (lastOk && now - lastOk.at < OFFLINE_GRACE_MS && lastOk.id === t.id) {
      return { state: 'offline', company: lastOk.company, expires: lastOk.expires };
    }
    return { state: 'offline-locked' };
  }
  if (res.status === 404) return { state: 'revoked' };
  if (!res.ok) {
    if (lastOk && now - lastOk.at < OFFLINE_GRACE_MS && lastOk.id === t.id) return { state: 'offline', company: lastOk.company, expires: lastOk.expires };
    return { state: 'offline-locked' };
  }
  let rec;
  try { rec = await res.json(); } catch { return { state: 'invalid' }; }
  const hash = await sha256Hex(t.secret);
  if (!sameHex(String(rec.hash || '').toLowerCase(), hash)) return { state: 'invalid' };
  if (rec.active === false) return { state: 'revoked', company: rec.company };
  if (expired(rec, now)) return { state: 'expired', company: rec.company, expires: rec.expires };
  return { state: 'ok', id: t.id, company: String(rec.company || ''), expires: rec.expires || null, admin: rec.admin === true };
}

export const allowed = (state) => state === 'ok' || state === 'offline';

// För admin-sidan: ny licens
export function slug(name) {
  const s = String(name).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 28);
  return s.length >= 2 ? s : 'kund';
}
// Bara bokstäver och siffror: tecken som - och _ i slutet av en länk tappas ofta bort
// när länken skickas i chatt, mejl eller sms – då blir koden fel.
const ALNUM = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
export function randomSecret(length = 32) {
  const out = [];
  while (out.length < length) {
    for (const b of crypto.getRandomValues(new Uint8Array(length))) {
      if (b < 248 && out.length < length) out.push(ALNUM[b % 62]); // 248 = 4·62: ingen snedfördelning
    }
  }
  return out.join('');
}
export async function newLicense({ company, expires = null, now = new Date() }) {
  const suffix = randomSecret(4).toLowerCase();
  const id = `${slug(company)}-${suffix}`;
  const secret = randomSecret();
  const record = {
    company: String(company).trim().slice(0, 80),
    hash: await sha256Hex(secret),
    active: true,
    expires: expires || null,
    created: now.toISOString().slice(0, 10),
  };
  return { id, token: `${id}.${secret}`, record };
}
