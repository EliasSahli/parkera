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

export async function buildStats() {
  const [gbg, osm, apcoa, aimo, curated] = await Promise.all([tiles('gbg'), tiles('osm'), list('apcoa.json'), list('aimo.json'), list('curated.json')]);
  const official = [...gbg, ...apcoa, ...aimo, ...curated].filter((p) => p.access !== 'private');
  const osmOnly = dedupe(official, osm.filter((p) => p.access !== 'private'));
  const all = [...official, ...osmOnly].filter((p) => !p.evOnly);
  let spaces = 0; let known = 0;
  for (const p of all) {
    const s = spacesOf(p);
    spaces += s.n;
    if (s.known) known += s.n;
  }
  return {
    generated: new Date().toISOString(),
    places: all.length,
    withRules: official.length + osmOnly.filter((p) => p.fee !== 'unknown').length,
    spaces,
    spacesKnown: known,
    bySource: { gbg: gbg.length, osm: osmOnly.length, apcoa: apcoa.length, aimo: aimo.length, curated: curated.length },
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const s = await buildStats();
  await writeFile(new URL('stats.json', ROOT), JSON.stringify(s, null, 1) + '\n');
  console.log(`Statistik: ${s.places} parkeringar, ca ${s.spaces} platser (${s.spacesKnown} med känt antal)`);
}
