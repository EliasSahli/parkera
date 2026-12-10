// Hämtar alla parkeringar i OpenStreetMap för Göteborgsregionen en gång per natt och sparar dem
// i rutor (data/osm/). Då frågar appen inte OpenStreetMaps volontärdrivna servrar vid varje sökning.
// Data © OpenStreetMap-bidragsgivare, ODbL. Parkeringshus i flera bitar slås ihop (merge.js).
//
//   node scripts/build-osm.mjs
import { fromOsm } from '../core.js';
import { mergeParts } from '../merge.js';
import { compact, writeSnapshot } from './build-gbg-snapshot.mjs';

const DIR = new URL('../data/osm/', import.meta.url);
export const BBOX = { south: 57.35, west: 11.6, north: 58.0, east: 12.6 }; // Kungsbacka–Kungälv, Öckerö–Alingsås
export const MIRRORS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
];
const UA = 'parkera-bot/1.0 (+https://github.com/EliasSahli/parkera; en fråga per natt)';
const ROWS = 3; // hela regionen i en fråga blev för tung (timeout) – dela i 3×3 rutor
const COLS = 3;

export function query(b = BBOX) {
  return `[out:json][timeout:180][maxsize:536870912];nwr["amenity"="parking"](${b.south},${b.west},${b.north},${b.east});out geom;`;
}

// Delar regionen i mindre rutor (lite överlapp så inget hamnar mellan stolarna)
export function splitBbox(b = BBOX, rows = ROWS, cols = COLS) {
  const dLat = (b.north - b.south) / rows; const dLon = (b.east - b.west) / cols; const pad = 0.002;
  const out = [];
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    out.push({
      south: +(b.south + r * dLat - (r ? pad : 0)).toFixed(4), north: +(b.south + (r + 1) * dLat + (r < rows - 1 ? pad : 0)).toFixed(4),
      west: +(b.west + c * dLon - (c ? pad : 0)).toFixed(4), east: +(b.west + (c + 1) * dLon + (c < cols - 1 ? pad : 0)).toFixed(4),
    });
  }
  return out;
}

// Overpass svarar med XML/HTML när den är överbelastad – plocka ut orsaken till loggen
export function overpassError(status, text) {
  const remark = (text.match(/<remark>\s*([\s\S]*?)\s*<\/remark>/i) || text.match(/<p>\s*<strong[^>]*>[^<]*<\/strong>\s*([^<]+)/i) || text.match(/<title>([^<]+)<\/title>/i) || [])[1];
  return `HTTP ${status}${remark ? ` – ${remark.trim().slice(0, 160)}` : ` – ${text.slice(0, 120).replace(/\s+/g, ' ')}`}`;
}

async function fetchBox(box, fetchImpl, log) {
  let lastErr;
  for (let round = 0; round < 2; round++) {
    for (const url of MIRRORS) {
      try {
        const res = await fetchImpl(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': UA, Accept: 'application/json' },
          body: 'data=' + encodeURIComponent(query(box)),
        });
        const text = await res.text();
        if (!res.ok || !text.trimStart().startsWith('{')) throw new Error(overpassError(res.status, text));
        const data = JSON.parse(text);
        if (!Array.isArray(data.elements)) throw new Error('svar utan element');
        if (data.remark && /runtime error|timed out|out of memory/i.test(data.remark)) throw new Error(`ofullständigt svar: ${data.remark.slice(0, 120)}`);
        return data.elements;
      } catch (e) {
        lastErr = new Error(`${new URL(url).host}: ${e.message}`);
        log(`  ${lastErr.message}`);
        await new Promise((r) => setTimeout(r, 5000));
      }
    }
    await new Promise((r) => setTimeout(r, 30000)); // vänta innan nästa varv
  }
  throw lastErr;
}

export async function buildOsm({ fetchImpl = fetch, boxes = splitBbox(), log = console.log } = {}) {
  const byId = new Map();
  for (const [i, box] of boxes.entries()) {
    const els = await fetchBox(box, fetchImpl, log); // en ruta som inte går = behåll gårdagens data
    for (const e of els) byId.set(`${e.type}/${e.id}`, e);
    log(`OSM ruta ${i + 1}/${boxes.length}: ${els.length} element`);
    if (boxes.length > 1 && i < boxes.length - 1) await new Promise((r) => setTimeout(r, 2000)); // snällt mot volontärservrarna
  }
  // Parkeringshus som är ritade i flera bitar blir en parkering
  const items = mergeParts([...byId.values()].map(fromOsm).filter(Boolean)).map(compact);
  return { generated: new Date().toISOString(), counts: { osm: items.length }, reused: [], items };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  try {
    const snap = await buildOsm();
    if (snap.items.length < 100) throw new Error(`bara ${snap.items.length} parkeringar – misstänkt`);
    const index = await writeSnapshot(snap, DIR);
    console.log(`OSM: ${snap.items.length} parkeringar i ${Object.keys(index.cells).length} rutor`);
  } catch (e) {
    console.error(`OSM: ${e.message} – behåller gårdagens rutor.`);
  }
}
