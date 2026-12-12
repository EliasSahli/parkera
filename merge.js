// merge.js – slår ihop parkeringar som i OpenStreetMap är ritade i flera bitar.
// Ett parkeringshus (t.ex. P-hus Nordstan) ritas ofta som en yta per plan eller sektion,
// och då blev det tio nålar för ett och samma hus. Här blir de en parkering med en samlad form.
import { distToAreaM, pointInGeom, areaM2, isArea } from './geometry.js';
import polygonClipping from './vendor/polygon-clipping.js';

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

// Jämn marginal (m) runt varje kant: en remsa längs varje kant och en ruta i varje hörn. Unionen
// Flytta varje hörn ut från ytans mitt (m) – så att husdelar som ligger någon meter isär växer ihop
function grow(poly, m) {
  const ring = poly[0];
  const cx = ring.reduce((a, c) => a + c[0], 0) / ring.length;
  const cy = ring.reduce((a, c) => a + c[1], 0) / ring.length;
  const kx = 1 / (111320 * Math.cos((cy * Math.PI) / 180)); const ky = 1 / 110540;
  return [ring.map(([x, y]) => {
    const dx = (x - cx) / kx; const dy = (y - cy) / ky; const d = Math.hypot(dx, dy) || 1;
    return [x + (dx / d) * m * kx, y + (dy / d) * m * ky];
  })];
}

// Smala skåror (konturen går in i en springa mellan två husdelar och ut igen) syns som streck inne i
// ytan. Ligger två punkter på konturen högst 4,5 m isär men är vägen mellan dem minst fyra gånger
// längre, är det en skåra: punkterna emellan tas bort så att mynningen stängs.
export function closeSlits(ring) {
  let pts = ring.slice(0, -1);
  const kx = 111320 * Math.cos(((pts[0]?.[1] || 57.7) * Math.PI) / 180); const ky = 110540;
  const d = (p, q) => Math.hypot((p[0] - q[0]) * kx, (p[1] - q[1]) * ky);
  const ringM2 = (r) => { let a = 0; for (let i = 0; i < r.length; i++) { const p = r[i]; const q = r[(i + 1) % r.length]; a += p[0] * kx * q[1] * ky - q[0] * kx * p[1] * ky; } return Math.abs(a) / 2; };
  for (let changed = true, guard = 0; changed && guard < 100; guard++) {
    changed = false;
    const n = pts.length;
    if (n <= 6) break;
    outer: for (let i = 0; i < n; i++) {
      let path = 0;
      for (let k = 1; k <= Math.min(12, n - 4); k++) {
        path += d(pts[(i + k - 1) % n], pts[(i + k) % n]);
        if (k < 2) continue;
        const w = d(pts[i], pts[(i + k) % n]);
        if (w <= 4.5 && path >= 4 * Math.max(w, 1)) {
          const drop = new Set(); for (let t = 1; t < k; t++) drop.add((i + t) % n);
          const next = pts.filter((_, idx) => !drop.has(idx));
          // En skåra ligger utanför ytan: att stänga den gör ytan större. Krymper den var det en smal
          // del av själva anläggningen – den ska vara kvar.
          if (ringM2(next) + 1 < ringM2(pts)) continue;
          pts = next;
          changed = true;
          break outer;
        }
      }
    }
  }
  return [...pts, pts[0]];
}
// 7 decimaler ≈ 1 cm: tar bort flyttalsbrus som får unionen att snubbla
const snap = (poly) => poly.map((ring) => ring.map(([x, y]) => [Math.round(x * 1e7) / 1e7, Math.round(y * 1e7) / 1e7]));
const round = (g) => g.map((poly) => poly.map((ring) => ring.map(([x, y]) => [Math.round(x * 1e6) / 1e6, Math.round(y * 1e6) / 1e6])));

// Bitarna slås ihop till en yta, så att kartan ritar en kontur runt hela anläggningen i stället för
// en kant per sektion (P-hus Nordstan var elva rutor). Husdelar får 1,5 m marginal så att delar
// som nästan nuddar blir en; separata markytor behåller sina egna konturer.
export function unionGeom(parts, building = false) {
  const valid = parts.filter((p) => p?.[0]?.length >= 4);
  if (valid.length < 2) return valid.length ? { type: 'Polygon', coordinates: valid[0] } : null;
  try {
    const u = polygonClipping.union(...valid.map((p) => snap([building ? grow(p, 1.5)[0] : p[0]])));
    if (!u.length) throw new Error('tom');
    // Springor mellan bitarna blir hål – ett hus har inga hål, och för markytor tas små springor bort
    const ringArea = (r) => areaM2({ type: 'Polygon', coordinates: [r] });
    const g = round(u.map((poly) => [closeSlits(poly[0]), ...poly.slice(1).filter((h) => !building && ringArea(h) > 150)]));
    return g.length === 1 ? { type: 'Polygon', coordinates: g[0] } : { type: 'MultiPolygon', coordinates: g };
  } catch {
    return { type: 'MultiPolygon', coordinates: valid }; // reserv: bitarna som de är
  }
}

function combine(group) {
  // Huvudbiten: har ett riktigt namn, annars är ett parkeringshus, annars är störst
  const score = (p) => (isGeneric(p) ? 0 : 2e9) + (BUILDING.has(p.kind) ? 1e9 : 0) + areaM2(p.geom);
  const main = [...group].sort((x, y) => score(y) - score(x) || String(x.id).localeCompare(String(y.id)))[0];
  const out = { ...main };
  for (const p of group) for (const [k, v] of Object.entries(p)) if (out[k] == null && v != null) out[k] = v;
  out.geom = unionGeom(group.flatMap((p) => polys(p.geom)), group.some((p) => BUILDING.has(p.kind)));
  out.kind = group.some((p) => BUILDING.has(p.kind)) ? (BUILDING.has(main.kind) ? main.kind : 'Parkeringshus') : main.kind;
  out.fee = group.some((p) => p.fee === 'paid') ? 'paid' : group.every((p) => p.fee === 'free') ? 'free' : main.fee;
  // OSM upprepar ofta husets totala antal platser på varje bit – samma tal överallt = totalen
  const caps = group.map((p) => p.capacity).filter((c) => Number.isFinite(c) && c > 0);
  if (caps.length) out.capacity = new Set(caps).size === 1 ? caps[0] : caps.reduce((a, c) => a + c, 0);
  out.easypark = group.some((p) => p.easypark) || undefined;
  if (group.some((p) => p.commuter)) out.commuter = true;
  out.parts = group.length;
  out.outlined = true;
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
  return [...groups.values()].map((g) => (g.length === 1 ? outline(g[0]) : combine(g)));
}

// Redan hopslagen i nattens data men med bitarna kvar: rita en kontur
function outline(p) {
  if (p.parts > 1 && p.geom?.type === 'MultiPolygon' && !p.outlined) {
    return { ...p, geom: unionGeom(p.geom.coordinates, BUILDING.has(p.kind)), outlined: true };
  }
  return p;
}
