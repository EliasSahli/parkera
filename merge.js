// merge.js – slår ihop parkeringar som i OpenStreetMap är ritade i flera bitar.
// Ett parkeringshus (t.ex. P-hus Nordstan) ritas ofta som en yta per plan eller sektion,
// och då blev det tio nålar för ett och samma hus. Här blir de en parkering med en samlad form.
import { distToAreaM, pointInGeom, areaM2, isArea } from './geometry.js';

const GENERIC = new Set(['parkering', 'gatuparkering', 'parkeringshus', 'garage', 'pendelparkering', 'p', 'p-hus', 'parkeringsgarage']);
const BUILDING = new Set(['Parkeringshus', 'Garage']);
const NAMED_GAP_M = 40; // bitar med samma namn som ligger högst så här långt isär
const TOUCH_GAP_M = 3; // bitar av parkeringshus som nuddar varandra
const CELL = 0.004; // grovt rutnät för att bara jämföra grannar

const norm = (s) => String(s || '').trim().toLowerCase().replace(/\s+/g, ' ');
const isGeneric = (p) => GENERIC.has(norm(p.name));
const verts = (g) => {
  if (!g) return [];
  if (g.type === 'Polygon') return g.coordinates[0];
  if (g.type === 'MultiPolygon') return g.coordinates.flatMap((p) => p[0]);
  return [];
};
const polys = (g) => (g?.type === 'Polygon' ? [g.coordinates] : g?.type === 'MultiPolygon' ? g.coordinates : []);

// Minsta avstånd (m) mellan två ytor – 0 om de överlappar. Räcker med hörnen åt båda hållen.
export function gapM(a, b) {
  let best = Infinity;
  for (const [lon, lat] of verts(a)) { best = Math.min(best, distToAreaM(lon, lat, b)); if (best === 0) return 0; }
  for (const [lon, lat] of verts(b)) { best = Math.min(best, distToAreaM(lon, lat, a)); if (best === 0) return 0; }
  return best;
}

function sameKindOfPlace(a, b) {
  if ((a.access || 'public') !== (b.access || 'public')) return false;
  if (a.fee !== b.fee && a.fee !== 'unknown' && b.fee !== 'unknown') return false;
  return true;
}

// Hör a och b till samma anläggning?
export function belongTogether(a, b) {
  if (!isArea(a.geom) || !isArea(b.geom) || !sameKindOfPlace(a, b)) return false;
  const aB = BUILDING.has(a.kind); const bB = BUILDING.has(b.kind);
  const named = !isGeneric(a) && !isGeneric(b);
  if (named) {
    if (norm(a.name) !== norm(b.name)) return false;
    // Namnet är bara operatören ("Parkster", "Kungsbacka kommun") – då är det olika platser,
    // utom när det är bitar av ett parkeringshus
    const onlyOperator = (p) => p.operator && norm(p.name) === norm(p.operator);
    if (!(aB || bB) && (onlyOperator(a) || onlyOperator(b) || a.kind === 'Gatuparkering' || b.kind === 'Gatuparkering')) return false;
    return gapM(a.geom, b.geom) <= NAMED_GAP_M;
  }
  if (!aB && !bB) return false; // vanliga markparkeringar bredvid varandra är ofta olika ägare
  // Namnlös bit inuti eller kant i kant med ett parkeringshus, eller två namnlösa husbitar som nuddar
  if (pointInGeom(a.lon, a.lat, b.geom) || pointInGeom(b.lon, b.lat, a.geom)) return true;
  if ((aB && bB) || (aB && isGeneric(b)) || (bB && isGeneric(a))) return gapM(a.geom, b.geom) <= TOUCH_GAP_M;
  return false;
}

function combine(group) {
  // Huvudbiten: har ett riktigt namn, annars är ett parkeringshus, annars är störst
  const score = (p) => (isGeneric(p) ? 0 : 2e9) + (BUILDING.has(p.kind) ? 1e9 : 0) + areaM2(p.geom);
  const main = [...group].sort((x, y) => score(y) - score(x) || String(x.id).localeCompare(String(y.id)))[0];
  const out = { ...main };
  for (const p of group) for (const [k, v] of Object.entries(p)) if (out[k] == null && v != null) out[k] = v;
  out.geom = { type: 'MultiPolygon', coordinates: group.flatMap((p) => polys(p.geom)) };
  out.kind = group.some((p) => BUILDING.has(p.kind)) ? (BUILDING.has(main.kind) ? main.kind : 'Parkeringshus') : main.kind;
  out.fee = group.some((p) => p.fee === 'paid') ? 'paid' : group.every((p) => p.fee === 'free') ? 'free' : main.fee;
  // OSM upprepar ofta husets totala antal platser på varje bit – samma tal överallt = totalen
  const caps = group.map((p) => p.capacity).filter((c) => Number.isFinite(c) && c > 0);
  if (caps.length) out.capacity = new Set(caps).size === 1 ? caps[0] : caps.reduce((a, c) => a + c, 0);
  out.easypark = group.some((p) => p.easypark) || undefined;
  if (group.some((p) => p.commuter)) out.commuter = true;
  out.parts = group.length;
  return out;
}

export function mergeParts(items) {
  const n = items.length;
  const parent = items.map((_, i) => i);
  const find = (i) => { while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; } return i; };
  const grid = new Map();
  items.forEach((p, i) => {
    if (!isArea(p.geom)) return;
    const k = `${Math.floor(p.lat / CELL)}_${Math.floor(p.lon / (CELL * 2))}`;
    if (!grid.has(k)) grid.set(k, []);
    grid.get(k).push(i);
  });
  for (const [k, list] of grid) {
    const [r, c] = k.split('_').map(Number);
    const near = [];
    for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) near.push(...(grid.get(`${r + dr}_${c + dc}`) || []));
    for (const i of list) {
      for (const j of near) {
        if (j <= i || find(i) === find(j)) continue;
        if (belongTogether(items[i], items[j])) parent[find(j)] = find(i);
      }
    }
  }
  const groups = new Map();
  for (let i = 0; i < n; i++) {
    const r = find(i);
    if (!groups.has(r)) groups.set(r, []);
    groups.get(r).push(items[i]);
  }
  return [...groups.values()].map((g) => (g.length === 1 ? g[0] : combine(g)));
}
