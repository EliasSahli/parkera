// Hämtar Aimo Parks parkeringar (f.d. Q-Park) i Göteborgsregionen från aimopark.se
// (offentliga sidor, robots.txt tillåter allt utom bokningsflödet). Veckovis, en sida åt gången.
// Sparar data/aimo.json. Bara anläggningar med korttidspris eller zonkod tas med.
//
//   node scripts/build-aimo.mjs        (hoppar över om filen är yngre än 6 dagar)
//   FORCE=1 node scripts/build-aimo.mjs
import { readFile, writeFile } from 'node:fs/promises';
import { htmlToText } from './build-apcoa.mjs';

const OUT = new URL('../data/aimo.json', import.meta.url);
const BASE = 'https://www.aimopark.se';
const UA = 'parkera-bot/1.0 (+https://github.com/EliasSahli/parkera; veckovis, en sida i taget)';
export const CITIES = ['goteborg', 'molndal', 'partille', 'kungsbacka', 'kungalv', 'lerum', 'harryda', 'molnlycke', 'alingsas', 'ale', 'stenungsund', 'ockero', 'landvetter'];
const REGION = { south: 57.3, north: 58.15, west: 11.5, east: 12.7 };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const num = (s) => Number(String(s).replace(/\s/g, '').replace(',', '.'));

export function facilityLinks(html, city) {
  const re = new RegExp(`href="((?:https://(?:www\\.)?aimopark\\.se)?/en/cities/${city}/[a-z0-9-]+)/?"`, 'g');
  const out = new Set();
  for (const m of String(html).matchAll(re)) out.add(m[1].replace(/^https:\/\/(www\.)?aimopark\.se/, ''));
  return [...out];
}

// ---------- "Short term prices" -> regeltext för rules.js ----------
const DAYS = [
  [/every day|daily|all days|mon(day)?\s*-\s*sun(day)?/i, 'alla dagar'],
  [/mon(day)?\s*-\s*fri(day)?|weekdays/i, 'mån-fre'],
  [/mon(day)?\s*-\s*sat(urday)?/i, 'mån-lör'],
  [/sat(urday)?\s*-\s*sun(day)?|weekends?/i, 'lör-sön'],
  [/\bsat(urday)?\b/i, 'lör'],
  [/\bsun(day)?\b/i, 'sön'],
];
function whenOf(line) {
  const days = (DAYS.find(([re]) => re.test(line)) || [null, 'alla dagar'])[1];
  const t = /(\d{1,2})(?:[:.](\d{2}))?\s*-\s*(\d{1,2})(?:[:.](\d{2}))?/.exec(line.replace(/(mon|tue|wed|thu|fri|sat|sun)\w*\s*-\s*\w+/gi, ''));
  const hh = (h, m) => `${String(Number(h)).padStart(2, '0')}${m && m !== '00' ? `.${m}` : ''}`;
  let win = t ? `${hh(t[1], t[2])}-${hh(t[3], t[4])}` : '00-24';
  if (win === '00-00') win = '00-24';
  return `${days} ${win}`;
}
// "1 h - 10 SEK", "For every started 30 min - 12 SEK", "Thereafter 1 h - 20 SEK", "24 h - 48 SEK"
const RATE = /(\d+(?:[.,]\d+)?)\s*(h|hours?|min(?:utes)?)\s*-\s*(\d+(?:[.,]\d+)?)\s*(?:SEK|kr)/i;

export function aimoTariff(text) {
  const lines = String(text).split('\n').map((l) => l.trim()).filter(Boolean);
  const start = lines.findIndex((l) => /^short term prices$/i.test(l));
  if (start < 0) return { price: null, zone: null, freeFirst: null };
  const rows = [];
  let zone = null;
  let cap = null;
  let when = null;
  let freeFirst = null;
  for (const line of lines.slice(start + 1)) {
    if (/service fee|^services$|payment methods|season ticket|book a long term/i.test(line) || rows.length > 10) break;
    if (/^short term prices$/i.test(line)) continue;
    const z = /zone code\s*(\d{3,6})/i.exec(line);
    if (z) { if (!zone) zone = z[1]; else if (z[1] !== zone) break; continue; } // flera zoner: ta första
    const free = /free parking\s*(\d+(?:[.,]\d+)?)\s*(h|hours?|min)/i.exec(line);
    if (free) { freeFirst = `${num(free[1])} ${/min/i.test(free[2]) ? 'min' : 'tim'}`; continue; }
    if (/^other times?:?$/i.test(line)) { when = 'Övrig tid'; continue; }
    if (/:$/.test(line)) { when = whenOf(line); continue; }
    const r = RATE.exec(line);
    if (!r) continue;
    const qty = num(r[1]);
    const mins = /^h/i.test(r[2]) ? qty * 60 : qty;
    const price = num(r[3]);
    if (mins >= 24 * 60) { cap = price; continue; }
    const unit = mins === 60 ? 'tim' : `${mins} min`;
    rows.push(when === 'Övrig tid' ? `Övrig tid: ${price} kr/${unit}.` : `${price} kr/${unit} ${when || 'alla dagar 00-24'}.`);
  }
  if (!rows.length && cap) rows.push(`${cap} kr/tim alla dagar 00-24.`);
  if (!rows.length) return { price: null, zone, freeFirst };
  if (rows.every((r) => r.startsWith('Övrig tid:'))) rows.splice(0, rows.length, rows[0].replace('Övrig tid: ', '').replace(/\.$/, ' alla dagar 00-24.'));
  if (cap) rows.push(`Maxpris ${cap} kr/dygn.`);
  return { price: rows.join(' '), zone, freeFirst };
}

export function parseFacility(html, url = '') {
  const text = htmlToText(html);
  const h1 = /<h1[^>]*>([\s\S]*?)<\/h1>/i.exec(html);
  const name = h1 ? htmlToText(h1[1]).trim() : null;
  const dest = /destination=(-?\d{1,2}\.\d+)(?:,|%2C)(-?\d{1,3}\.\d+)/i.exec(html);
  if (!name || !dest) return null;
  const lat = Number(dest[1]);
  const lon = Number(dest[2]);
  if (lat < REGION.south || lat > REGION.north || lon < REGION.west || lon > REGION.east) return null;
  const t = aimoTariff(text);
  const spaces = /(?:number of (?:parking )?spaces|parking spaces|spaces)\s*:?\s*(\d{1,5})\b/i.exec(text);
  const indoor = /indoors?\s*:?\s*yes|garage|p-hus|parking garage|multi-?storey/i.test(name + '\n' + text.slice(0, 600));
  const addr = new RegExp(`${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\n([^\\n]{4,80}?)\\s*View in maps`, 'i').exec(text);
  return {
    id: `aimo-${url.split('/').filter(Boolean).slice(-2).join('-')}`,
    source: 'aimo',
    name,
    kind: indoor ? 'Parkeringshus / anläggning' : 'Parkeringsplats',
    lat: Math.round(lat * 1e5) / 1e5,
    lon: Math.round(lon * 1e5) / 1e5,
    fee: t.price ? 'paid' : 'unknown',
    price: t.price,
    payCode: t.zone,
    capacity: spaces ? Number(spaces[1]) || null : null,
    access: 'public',
    operator: 'Aimo Park',
    extra: [addr ? addr[1].trim() : null, t.freeFirst ? `Fri parkering ${t.freeFirst} (med digital biljett)` : null].filter(Boolean).join(' · ') || null,
    sourceUrl: `${BASE}${url}`,
    shortTerm: Boolean(t.price || t.zone),
  };
}

async function get(url, fetchImpl) {
  const res = await fetchImpl(url, { headers: { 'User-Agent': UA, 'Accept-Language': 'en,sv' } });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.text();
}

export async function buildAimo({ fetchImpl = fetch, pause = 1200, cities = CITIES } = {}) {
  const items = [];
  const debug = { cities: {}, unparsed: [] };
  const seen = new Set();
  for (const city of cities) {
    let html;
    try { html = await get(`${BASE}/en/cities/${city}/`, fetchImpl); } catch (e) { debug.cities[city] = e.message; continue; }
    await sleep(pause);
    if (!html) { debug.cities[city] = 404; continue; }
    const links = facilityLinks(html, city).filter((l) => !seen.has(l));
    debug.cities[city] = links.length;
    for (const link of links) {
      seen.add(link);
      try {
        const page = await get(`${BASE}${link}/`, fetchImpl);
        const f = page && parseFacility(page, link);
        if (f && f.shortTerm) {
          delete f.shortTerm;
          items.push(f);
          if (!f.price && debug.unparsed.length < 6) {
            const t = htmlToText(page);
            const i = t.search(/Short term prices/i);
            debug.unparsed.push({ link, text: i >= 0 ? t.slice(i, i + 500) : null });
          }
        }
      } catch (e) { if (debug.unparsed.length < 6) debug.unparsed.push({ link, error: e.message }); }
      await sleep(pause);
    }
  }
  return { generated: new Date().toISOString(), source: 'aimopark.se', count: items.length, items, debug };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  let old = null;
  try { old = JSON.parse(await readFile(OUT, 'utf8')); } catch { /* första gången */ }
  if (!process.env.FORCE && old && Date.now() - Date.parse(old.generated) < 6 * 864e5) {
    console.log(`Aimo: senast hämtat ${old.generated} – hoppar över (veckovis).`);
    process.exit(0);
  }
  const out = await buildAimo();
  console.log('Aimo:', JSON.stringify(out.debug));
  if (!out.items.length) { console.error('Aimo: inga anläggningar tolkades – behåller den gamla filen.'); process.exit(0); }
  // Felsökning: sidor med zonkod men utan tolkat pris (tas bort när tolkningen är klar)
  out.unparsed = out.debug.unparsed;
  delete out.debug;
  await writeFile(OUT, JSON.stringify(out));
  console.log(`Aimo: ${out.count} anläggningar`);
}
