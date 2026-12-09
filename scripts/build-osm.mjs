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
const MIRRORS = ['https://overpass-api.de/api/interpreter', 'https://overpass.kumi.systems/api/interpreter'];
const UA = 'parkera-bot/1.0 (+https://github.com/EliasSahli/parkera; en fråga per natt)';

export function query(b = BBOX) {
  return `[out:json][timeout:300][maxsize:1073741824];nwr["amenity"="parking"](${b.south},${b.west},${b.north},${b.east});out geom;`;
}

export async function buildOsm({ fetchImpl = fetch } = {}) {
  let lastErr;
  for (const url of MIRRORS) {
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        const res = await fetchImpl(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': UA },
          body: 'data=' + encodeURIComponent(query()),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        if (!Array.isArray(data.elements)) throw new Error('svar utan element');
        // Parkeringshus som är ritade i flera bitar blir en parkering
        const items = mergeParts(data.elements.map(fromOsm).filter(Boolean)).map(compact);
        return { generated: new Date().toISOString(), counts: { osm: items.length }, reused: [], items };
      } catch (e) {
        lastErr = new Error(`${url}: ${e.message}`);
        await new Promise((r) => setTimeout(r, 15000 * attempt));
      }
    }
  }
  throw lastErr;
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
