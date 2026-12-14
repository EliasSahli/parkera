// Räknar hur många parkeringar och p-platser appen känner till – visas på välkomstsidan.
// Körs i nattjobbet efter att alla källor hämtats. Skriver data/stats.json.
//
//   node scripts/build-stats.mjs
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { areaM2, isArea, M2_PER_SPACE } from '../geometry.js';

const ROOT = new URL('../data/', import.meta.url);
const STREET_M_PER_SPACE = 5.5; // en bil längs trottoaren

async function tiles(dir) {
  try {
    const files = (await readdir(new URL(dir + '/', ROOT))).filter((f) => f.endsWith('.json') && f !== 'index.json');
    const all = (await Promise.all(files.map(async (f) => JSON.parse(await readFile(new URL(`${dir}/${f}`, ROOT), 'utf8'))))).flat();
    return [...new Map(all.map((p) => [p.id, p])).values()]; // samma plats kan ligga i två rutor
  } catch { return []; }
}
async function list(file) {
  try {
    const d = JSON.parse(await readFile(new URL(file, ROOT), 'utf8'));
    return Array.isArray(d) ? d : d.items || [];
  } catch { return []; }
}

function lineLengthM(g) {
  const lines = g?.type === 'LineString' ? [g.coordinates] : g?.type === 'MultiLineString' ? g.coordinates
    : g?.type === 'GeometryCollection' ? g.geometries.flatMap((x) => (x.type === 'LineString' ? [x.coordinates] : x.type === 'MultiLineString' ? x.coordinates : [])) : [];
  let m = 0;
  for (const l of lines) {
    for (let i = 1; i < l.length; i++) {
      const k = 111320 * Math.cos((l[i][1] * Math.PI) / 180);
      m += Math.hypot((l[i][0] - l[i - 1][0]) * k, (l[i][1] - l[i - 1][1]) * 111320);
    }
  }
  return m;
}

// Antal bilplatser: känt antal, annars uppskattat från ytan eller gatans längd (försiktigt)
export function spacesOf(p) {
  if (Number.isFinite(p.capacity) && p.capacity > 0) return { n: p.capacity, known: true };
  if (isArea(p.geom) && !/hus|garage|anläggning/i.test(p.kind || '')) return { n: Math.max(0, Math.round(areaM2(p.geom) / M2_PER_SPACE)), known: false };
  const len = lineLengthM(p.geom);
  if (len > 0) return { n: Math.floor(len / STREET_M_PER_SPACE), known: false };
  return { n: 0, known: false };
}

// OSM-platser som redan finns från en officiell källa (inom 35 m) räknas inte två gånger
export function dedupe(official, osm) {
  const cell = (lat, lon) => `${Math.round(lat * 1500)}_${Math.round(lon * 800)}`;
  const grid = new Map();
  for (const p of official) {
    const k = cell(p.lat, p.lon);
    if (!grid.has(k)) grid.set(k, []);
    grid.get(k).push(p);
  }
  const near = (p) => {
    const [r, c] = cell(p.lat, p.lon).split('_').map(Number);
    for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) {
      for (const q of grid.get(`${r + dr}_${c + dc}`) || []) {
        const k = 111320 * Math.cos((p.lat * Math.PI) / 180);
        if (Math.hypot((p.lon - q.lon) * k, (p.lat - q.lat) * 111320) < 35) return true;
      }
    }
    return false;
  };
  return osm.filter((p) => !near(p));
}

// Ungefärlig indelning per kommun: närmaste centralort (Göteborg har flera punkter, annars hamnar
// t.ex. Torslanda i Öckerö). Göteborgs Stads data och handplockade platser har känd kommun.
export const AREAS = [
  ['Göteborg', 57.7089, 11.9746], ['Göteborg', 57.7244, 11.7653], ['Göteborg', 57.7943, 12.0478], ['Göteborg', 57.6526, 11.9105],
  ['Göteborg', 57.7586, 11.9285], ['Göteborg', 57.6283, 11.9356], ['Göteborg', 57.7397, 12.0322], ['Göteborg', 57.7006, 11.6858],
  ['Mölndal', 57.6565, 12.0153], ['Mölndal', 57.6103, 12.0498], ['Mölndal', 57.5791, 12.0877],
  ['Partille', 57.7406, 12.1101], ['Partille', 57.7518, 12.1712],
  ['Härryda', 57.6584, 12.1136], ['Härryda', 57.6887, 12.219], ['Härryda', 57.6958, 12.3013],
  ['Lerum', 57.7702, 12.2695], ['Lerum', 57.8078, 12.3623], ['Lerum', 57.8386, 12.2992],
  ['Alingsås', 57.93, 12.533], ['Kungsbacka', 57.4889, 12.0788], ['Kungsbacka', 57.4206, 12.0164], ['Kungsbacka', 57.535, 11.95],
  ['Kungälv', 57.8708, 11.98], ['Kungälv', 57.9036, 11.82], ['Ale', 57.8946, 12.0538], ['Ale', 57.9577, 12.1188], ['Ale', 57.8268, 12.0162],
  ['Öckerö', 57.7093, 11.6564], ['Stenungsund', 58.0725, 11.8229], ['Bollebygd', 57.6689, 12.5707], ['Lilla Edet', 58.1337, 12.1236],
  ['Tjörn', 57.99, 11.55],
];
export function areaOf(p) {
  if (p.source === 'gbg') return 'Göteborg';
  if (p.municipality) return String(p.municipality).replace(/s? kommun$/i, '').replace(/^Göteborgs Stad$/, 'Göteborg');
  let best = null; let bd = Infinity;
  const k = Math.cos((p.lat * Math.PI) / 180);
  for (const [name, lat, lon] of AREAS) {
    const d = (p.lat - lat) ** 2 + ((p.lon - lon) * k) ** 2;
    if (d < bd) { bd = d; best = name; }
  }
  return best;
}
// "Med pris eller regler": officiella källor alltid, OSM bara när avgiften är känd
const hasRules = (p) => p.source !== 'osm' || p.fee !== 'unknown';

export async function buildStats() {
  const [gbg, osm, apcoa, aimo, curated] = await Promise.all([tiles('gbg'), tiles('osm'), list('apcoa.json'), list('aimo.json'), list('curated.json')]);
  const official = [...gbg, ...apcoa, ...aimo, ...curated].filter((p) => p.access !== 'private');
  const osmOnly = dedupe(official, osm.filter((p) => p.access !== 'private'));
  const all = [...official, ...osmOnly].filter((p) => !p.evOnly);
  let spaces = 0; let known = 0;
  const areas = new Map();
  for (const p of all) {
    const s = spacesOf(p);
    spaces += s.n;
    if (s.known) known += s.n;
    const a = areaOf(p);
    const t = areas.get(a) || { name: a, places: 0, withRules: 0, paid: 0, free: 0, spaces: 0 };
    t.places++; t.spaces += s.n;
    if (hasRules(p)) t.withRules++;
    if (p.fee === 'paid') t.paid++; else if (p.fee === 'free') t.free++;
    areas.set(a, t);
  }
  return {
    generated: new Date().toISOString(),
    places: all.length,
    withRules: official.length + osmOnly.filter((p) => p.fee !== 'unknown').length,
    spaces,
    spacesKnown: known,
    bySource: { gbg: gbg.length, osm: osmOnly.length, apcoa: apcoa.length, aimo: aimo.length, curated: curated.length },
    byArea: [...areas.values()].sort((a, b) => b.places - a.places),
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const s = await buildStats();
  await writeFile(new URL('stats.json', ROOT), JSON.stringify(s, null, 1) + '\n');
  console.log(`Statistik: ${s.places} parkeringar, ca ${s.spaces} platser (${s.spacesKnown} med känt antal)`);
}
