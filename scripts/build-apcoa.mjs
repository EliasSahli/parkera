// Hämtar Apcoas parkeringar i Göteborgsregionen från apcoa.se (offentliga sidor, robots.txt tillåter)
// och sparar dem som data/apcoa.json. Körs högst en gång i veckan, en sida åt gången med paus,
// och anger vem vi är i User-Agent. Rena månadsplatser (hyrda platser) tas inte med.
//
//   node scripts/build-apcoa.mjs           (hoppar över om filen är yngre än 6 dagar)
//   FORCE=1 node scripts/build-apcoa.mjs
import { readFile, writeFile } from 'node:fs/promises';

const OUT = new URL('../data/apcoa.json', import.meta.url);
const BASE = 'https://www.apcoa.se';
const UA = 'parkera-bot/1.0 (+https://github.com/EliasSahli/parkera; veckovis, en sida i taget)';
export const CITIES = [
  'goeteborg', 'moelndal', 'partille', 'kungsbacka', 'kungaelv', 'lerum', 'haerryda', 'moelnlycke',
  'ale', 'oeckeroe', 'stenungsund', 'alingsaas', 'landvetter', 'saevedalen', 'askim', 'torslanda', 'hisings-backa', 'vaestra-froelunda',
];
const REGION = { south: 57.3, north: 58.15, west: 11.5, east: 12.7 };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- tolkning (ren, testbar) ----------
const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", nbsp: ' ', ndash: '–', mdash: '—', eacute: 'é', uuml: 'ü', aring: 'å', auml: 'ä', ouml: 'ö', Aring: 'Å', Auml: 'Ä', Ouml: 'Ö' };
export function htmlToText(html) {
  return String(html)
    .replace(/<(script|style|noscript)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>|<\/(p|div|li|tr|h\d|dt|dd|td|th|section)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&(#?\w+);/g, (m, e) => (/^#\d+$/.test(e) ? String.fromCodePoint(Number(e.slice(1)))
      : /^#x[0-9a-f]+$/i.test(e) ? String.fromCodePoint(parseInt(e.slice(2), 16)) : ENT[e] ?? m))
    .replace(/[ \t\r\f\v]+/g, ' ')
    .replace(/\n\s*/g, '\n')
    .trim();
}

export function parkLinks(html, city) {
  const re = new RegExp(`href="((?:https://www\\.apcoa\\.se)?/hitta-parkering/parkering/${city}/[a-z0-9-]+)/?"`, 'g');
  const out = new Set();
  for (const m of String(html).matchAll(re)) out.add(m[1].replace(BASE, ''));
  return [...out];
}

const num = (s) => Number(String(s).replace(/\s/g, '').replace(',', '.'));
// "SEK 54.00 per 45 minuter" / "54 kr per påbörjad timme" -> "54 kr/45 min"
function unitText(u) {
  const t = u.toLowerCase();
  const m = /(\d+)\s*min/.exec(t);
  if (m) return `${m[1]} min`;
  if (/timme|tim\b|h\b|hour/.test(t)) return 'tim';
  if (/dygn|dag|24 ?h|day/.test(t)) return 'dygn';
  if (/vecka|7 ?dag/.test(t)) return 'vecka';
  if (/månad|30 ?dag|month/.test(t)) return 'månad';
  return null;
}

// ---------- "Parkeringstaxor" -> regeltext som rules.js förstår ----------
const DAY = { måndag: 'mån', tisdag: 'tis', onsdag: 'ons', torsdag: 'tor', fredag: 'fre', lördag: 'lör', söndag: 'sön' };
function hhmm(t) {
  const [h, m = '00'] = t.replace('.', ':').split(':');
  const H = String(Number(h)).padStart(2, '0');
  return m === '00' ? H : `${H}.${m}`;
}
function whenText(line) {
  const l = line.toLowerCase().replace(/[–—]/g, '-');
  const time = /(\d{1,2}[:.]\d{2}|\d{1,2})\s*-\s*(\d{1,2}[:.]\d{2}|\d{1,2})/.exec(l);
  let days = 'alla dagar';
  const range = /(måndag|tisdag|onsdag|torsdag|fredag|lördag|söndag)\s*-\s*(måndag|tisdag|onsdag|torsdag|fredag|lördag|söndag)/.exec(l);
  const one = /(måndag|tisdag|onsdag|torsdag|fredag|lördag|söndag)/.exec(l);
  if (range) days = `${DAY[range[1]]}-${DAY[range[2]]}`;
  else if (/vardag/.test(l)) days = 'mån-fre';
  else if (/helg/.test(l)) days = 'lör-sön';
  else if (one) days = DAY[one[1]];
  let win = time ? `${hhmm(time[1])}-${hhmm(time[2])}` : '00-24';
  if (win === '00-00' || win === '00-23.59') win = '00-24';
  return `${days} ${win}`;
}
// "40 kr per påbörjad timme", "54 kr / per påbörjad 45 minuter", "4 kr per påbörjad 45 minutersperiod"
const RATE = /(\d+(?:[.,]\d+)?)\s*kr\s*(?:\/\s*)?(?:per\s*)?(?:påbörjad(?:e)?\s*)?(timme|tim\b|(\d+)\s*min\w*|dygn|dag\b)/i;
// Periodbiljett/maxtaxa för ett dygn: "620 kr / 24 timmar", "70 kr periodbiljett 24-tim", "280 kr maxtaxa"
const DAYCAP = /(\d+(?:[.,]\d+)?)\s*kr\s*(?:\/\s*)?(?:maxtaxa|(?:periodbiljett(?:er)?\s*)?24\s*-?\s*tim\w*|(?:per\s*)?dygn)|maxtaxa\D{0,12}(\d+(?:[.,]\d+)?)\s*kr/i;
function rateText(line) {
  const m = RATE.exec(line);
  if (!m) return null;
  const unit = m[3] ? `${m[3]} min` : /dygn|dag/i.test(m[2]) ? 'dygn' : 'tim';
  return `${num(m[1])} kr/${unit}`;
}

export function tariffText(text) {
  const all = String(text).split('\n').map((l) => l.trim()).filter(Boolean);
  const start = all.findIndex((l) => /^parkeringstaxor$/i.test(l));
  if (start < 0) return { price: null, maxStay: null };
  const rows = [];
  let maxStay = null;
  let cap = null;
  let pendingWhen = null;
  for (let line of all.slice(start + 1)) {
    if (/hyra en p-plats|enklare parkering|ladda ner|var parkerar du/i.test(line) || rows.length > 12) break;
    if (/30\s*-?\s*dag|månad|per mån\b|7\s*-?\s*dag|vecka/i.test(line) && !/\d\s*kr\s*(?:\/\s*)?(?:per\s*)?(?:påbörjad)/i.test(line)) continue; // långa periodkort
    const capM = DAYCAP.exec(line);
    if (capM) {
      cap = num(capM[1] || capM[2]);
      line = line.replace(capM[0], ' ').trim();
      if (!line || /^periodbiljett/i.test(line)) continue;
    }
    const maxM = /max(?:imal)?\s*parkeringstid\s*(\d+(?:[.,]\d+)?)\s*(tim|timmar|h|min)/i.exec(line);
    if (maxM) { maxStay = `${num(maxM[1])} ${/min/.test(maxM[2]) ? 'min' : 'tim'}`; continue; }
    if (/övrig tid/i.test(line) && /fri|avgiftsfri|gratis/i.test(line)) { rows.push('Övrig tid: 0 kr/tim.'); continue; }
    const rate = rateText(line);
    const hasWhen = /(måndag|tisdag|onsdag|torsdag|fredag|lördag|söndag|vardag|helg|kväll|natt|alla dagar|\d{1,2}[:.]\d{2}\s*-)/i.test(line);
    if (/^övrig tid/i.test(line)) {
      if (rate) rows.push(`Övrig tid: ${rate}.`); else pendingWhen = 'Övrig tid';
      continue;
    }
    if (rate && hasWhen) rows.push(`${rate} ${whenText(line)}.`);
    else if (rate) rows.push(pendingWhen === 'Övrig tid' ? `Övrig tid: ${rate}.` : `${rate} ${pendingWhen || 'alla dagar 00-24'}.`), (pendingWhen = null);
    else if (hasWhen) pendingWhen = whenText(line);
  }
  // Bara ett dygnspris ("160 kr per dygn") = priset per dygn
  // (skrivs som timpris med samma tak, så att även några timmar kostar dygnspriset)
  if (!rows.length && cap) return { price: `${cap} kr/tim alla dagar 00-24. Maxpris ${cap} kr/dygn.`, maxStay };
  if (!rows.length) return { price: null, maxStay };
  // Bara "Övrig tid" i tabellen = samma pris hela tiden
  if (rows.every((r) => r.startsWith('Övrig tid:'))) rows.splice(0, rows.length, rows[0].replace('Övrig tid: ', '').replace(/\.$/, ' alla dagar 00-24.'));
  if (cap) rows.push(`Maxpris ${cap} kr/dygn.`);
  return { price: rows.join(' '), maxStay };
}

export function parsePark(html, url = '') {
  const text = htmlToText(html);
  const h1 = /<h1[^>]*>([\s\S]*?)<\/h1>/i.exec(html);
  const name = h1 ? htmlToText(h1[1]).replace(/^Parkering på plats\s+/i, '').trim() : null;
  const dest = /destination=(-?\d{1,2}\.\d+)(?:,|%2C)(-?\d{1,3}\.\d+)/i.exec(html);
  if (!name || !dest) return null;
  const lat = Number(dest[1]);
  const lon = Number(dest[2]);
  if (lat < REGION.south || lat > REGION.north || lon < REGION.west || lon > REGION.east) return null;

  const spaces = /(?:Totalt antal platser|Antal platser|Totala platser|Total Spaces)\s*:?\s*(\d{1,5})/i.exec(text);
  // Sammanfattningsraden: "Från SEK 54.00 per 45 minuter … till SEK 620.00 per dag"
  const from = /fr[åa]n\s*(?:SEK\s*)?(\d+(?:[.,]\d+)?)\s*(?:kr|SEK)?\s*(?:per\s+)?(?:påbörjad(?:e)?\s+)?([0-9]*\s*(?:minuter|min|timme|timmar|tim|dygn|dag|vecka|månad))/i.exec(text);
  const to = /till\s*(?:SEK\s*)?(\d+(?:[.,]\d+)?)\s*(?:kr|SEK)?\s*(?:per\s+)?(?:påbörjad(?:e)?\s+)?([0-9]*\s*(?:minuter|min|timme|timmar|tim|dygn|dag|vecka|månad|[0-9]+\s*dagar))/i.exec(text);
  const fromU = from ? unitText(from[2]) : null;
  const toU = to ? unitText(to[2]) : null;
  const shortTerm = fromU && /min|tim/.test(fromU);
  const table = tariffText(text);
  let price = table.price;
  const exact = Boolean(price);
  if (!price && shortTerm) {
    price = `${num(from[1])} kr/${fromU} alla dagar 00-24.`;
    if (to && toU === 'dygn') price += ` Maxpris ${num(to[1])} kr/dygn.`;
  }
  const monthlyOnly = !exact && !shortTerm && (fromU === 'månad' || /kr\s*\/\s*mån|per månad|per mån\b|pe mån\b|månadskort/i.test(text)) ;
  // Överst på sidan: namn, sedan typ ("Parkeringshus", "Utomhusparkering", "Garage" …) och adress
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
  const at = lines.findIndex((l) => l === name);
  const type = at >= 0 ? (lines[at + 1] || '').toLowerCase() : '';
  const address = at >= 0 && /\d{3} ?\d{2}/.test(lines[at + 2] || '') ? lines[at + 2] : null;
  const garage = /parkeringshus|garage|underjord|p-däck|p-hus/.test(type) || /garage|p-hus|parkeringshus/i.test(name);
  // Bara uttryckliga anmärkningar ("OBSERVERA att P-huset är stängt mellan 00.00-06.00")
  const note = /(OBSERVERA[^\n]{5,160}|[^\n]{0,60}(?:stängt|låst) mellan[^\n]{3,60})/i.exec(text);
  return {
    id: `apcoa-${url.split('/').filter(Boolean).slice(-2).join('-') || name.toLowerCase().replace(/\W+/g, '-')}`,
    source: 'apcoa',
    name,
    kind: garage ? 'Parkeringshus / anläggning' : 'Parkeringsplats',
    lat: Math.round(lat * 1e5) / 1e5,
    lon: Math.round(lon * 1e5) / 1e5,
    fee: price ? 'paid' : 'unknown',
    price,
    priceFrom: Boolean(price) && !exact, // tabellen är exakt; bara "från"-raden är ungefärlig
    maxStay: table.maxStay,
    capacity: spaces && Number(spaces[1]) > 1 ? Number(spaces[1]) : null, // "1" står ofta fel på sidan
    access: 'public',
    operator: 'Apcoa',
    easypark: /easypark/i.test(text),
    apcoaFlow: /apcoa\s*flow/i.test(text),
    extra: [address, note ? note[1].trim() : null].filter(Boolean).join(' · ') || null,
    sourceUrl: `${BASE}${url}`,
    monthlyOnly,
  };
}

// ---------- hämtning ----------
async function get(url, fetchImpl) {
  const res = await fetchImpl(url, { headers: { 'User-Agent': UA, 'Accept-Language': 'sv-SE,sv' } });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`HTTP ${res.status} ${url}`);
  return res.text();
}

export async function buildApcoa({ fetchImpl = fetch, pause = 1200, cities = CITIES } = {}) {
  const seen = new Set();
  const items = [];
  const debug = { cities: {}, samples: [] };
  for (const city of cities) {
    let html;
    try { html = await get(`${BASE}/hitta-parkering/parkering/${city}`, fetchImpl); } catch (e) { debug.cities[city] = e.message; continue; }
    await sleep(pause);
    if (!html) { debug.cities[city] = 404; continue; }
    const links = parkLinks(html, city).filter((l) => !seen.has(l));
    debug.cities[city] = links.length;
    for (const link of links) {
      seen.add(link);
      try {
        const page = await get(`${BASE}${link}`, fetchImpl);
        if (page) {
          const p = parsePark(page, link);
          // Felsökning: sidor där priset inte gick att tolka
          if (p && !p.price && !p.monthlyOnly && debug.samples.length < 8) {
            const t = htmlToText(page);
            const i = t.search(/Priser och betalning/);
            debug.samples.push({ link, priceText: i >= 0 ? t.slice(i, i + 900) : '(ingen prisrubrik)' });
          }
          // Rena laddplatser utan publicerat pris hör hemma i laddfiltret (NOBIL), inte här
          const evOnly = p && /^(elbils)?laddning\b/i.test(p.name) && !p.price;
          if (p && !p.monthlyOnly && !evOnly) items.push(p);
        }
      } catch (e) { debug.samples.length < 6 && debug.samples.push({ link, error: e.message }); }
      await sleep(pause);
    }
  }
  const fixed = await fixStackedPositions(items, { fetchImpl, pause });
  return { generated: new Date().toISOString(), source: 'apcoa.se', count: fixed.length, items: fixed, debug };
}

// Apcoas sidor ger ibland samma koordinat för många anläggningar (t.ex. 12 i Kungsbacka på
// Guldgubbegatan 1). Ligger tre eller fler på exakt samma punkt slås adressen upp i stället;
// hittas den inte tas anläggningen bort hellre än att "Kör" leder fel.
export async function fixStackedPositions(items, { fetchImpl = fetch, pause = 1100, minStack = 3 } = {}) {
  const key = (p) => `${p.lat},${p.lon}`;
  const count = new Map();
  for (const p of items) count.set(key(p), (count.get(key(p)) || 0) + 1);
  const out = [];
  for (const p of items) {
    if (count.get(key(p)) < minStack) { out.push(p); continue; }
    const address = (p.extra || '').split(' · ')[0];
    let pos = null;
    if (/\d{3} ?\d{2}/.test(address)) {
      try {
        const url = 'https://nominatim.openstreetmap.org/search?' + new URLSearchParams({ q: address, format: 'jsonv2', limit: '1', countrycodes: 'se' });
        const res = await fetchImpl(url, { headers: { 'User-Agent': UA, Accept: 'application/json' } });
        const hit = res.ok ? (await res.json())[0] : null;
        if (hit) pos = { lat: Number(hit.lat), lon: Number(hit.lon) };
      } catch { /* hoppa över */ }
      await sleep(pause);
    }
    if (pos && pos.lat > REGION.south && pos.lat < REGION.north && pos.lon > REGION.west && pos.lon < REGION.east) {
      out.push({ ...p, lat: Math.round(pos.lat * 1e5) / 1e5, lon: Math.round(pos.lon * 1e5) / 1e5, geocoded: true });
    }
  }
  return out;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  let old = null;
  try { old = JSON.parse(await readFile(OUT, 'utf8')); } catch { /* första gången */ }
  if (!process.env.FORCE && old && Date.now() - Date.parse(old.generated) < 6 * 864e5) {
    console.log(`Apcoa: senast hämtat ${old.generated} – hoppar över (veckovis).`);
    process.exit(0);
  }
  const out = await buildApcoa();
  if (!out.items.length) {
    console.error('Apcoa: inga anläggningar tolkades – behåller den gamla filen. Kör lokalt med FORCE=1 för att felsöka.');
    process.exit(0);
  }
  delete out.debug;
  await writeFile(OUT, JSON.stringify(out));
  console.log(`Apcoa: ${out.count} anläggningar`);
}
