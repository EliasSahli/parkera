// sources.js – hämtar data från nätet (körs i webbläsaren)
import { fromOsm, fromGbg, buildOverpassQuery, haversine } from './core.js';
import { mergeParts } from './merge.js';
import { PROXY_URL } from './config.js';
import { cellsForRadius } from './tiles.js';

// Göteborgsområdet – styr adressökningen hit
const GBG_VIEWBOX = '11.70,57.85,12.25,57.55'; // väst,nord,öst,syd
const GBG_CENTER = { lat: 57.7089, lon: 11.9746 };

async function fetchJson(url, opts = {}, timeoutMs = 15000) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  const outer = opts.signal;
  if (outer) {
    if (outer.aborted) ctrl.abort();
    else outer.addEventListener('abort', () => ctrl.abort(), { once: true });
  }
  try {
    const res = await fetch(url, { ...opts, signal: ctrl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(t);
  }
}

// Adress -> lista med träffar {label, lat, lon}
export async function geocode(query) {
  const q = query.trim();
  if (!q) return [];
  try {
    const url =
      'https://nominatim.openstreetmap.org/search?' +
      new URLSearchParams({
        q, format: 'jsonv2', limit: '5', countrycodes: 'se',
        viewbox: GBG_VIEWBOX, bounded: '0', 'accept-language': 'sv', addressdetails: '1',
      });
    const data = await fetchJson(url, { headers: { Accept: 'application/json' } });
    if (data.length) {
      return preferNear(data.map((d) => ({
        label: shortLabel(d),
        full: d.display_name,
        lat: parseFloat(d.lat),
        lon: parseFloat(d.lon),
      })));
    }
  } catch (e) {
    console.warn('Nominatim misslyckades, provar Photon', e);
  }
  // Reserv: Photon (komoot)
  const url =
    'https://photon.komoot.io/api/?' +
    new URLSearchParams({ q, limit: '5', lang: 'default', lat: GBG_CENTER.lat, lon: GBG_CENTER.lon });
  const data = await fetchJson(url);
  return preferNear((data.features || [])
    .filter((f) => (f.properties.countrycode || '').toUpperCase() === 'SE')
    .map((f) => {
      const p = f.properties;
      const street = [p.street || p.name, p.housenumber].filter(Boolean).join(' ');
      return {
        label: [p.name && p.name !== p.street ? p.name : street || p.name, p.city].filter(Boolean).join(', '),
        full: [p.name, street, p.postcode, p.city].filter(Boolean).join(', '),
        lat: f.geometry.coordinates[1],
        lon: f.geometry.coordinates[0],
      };
    }));
}

// Position -> kort adress ("Vasagatan 12") för "Parkera här"
export async function reverseGeocode(lat, lon) {
  try {
    const data = await fetchJson(`https://photon.komoot.io/reverse?lat=${lat}&lon=${lon}&limit=1`, {}, 5000);
    const p = data.features?.[0]?.properties;
    if (!p) return null;
    const street = [p.street || p.name, p.housenumber].filter(Boolean).join(' ');
    return street || p.name || null;
  } catch { return null; }
}

// ---------- Sökförslag medan man skriver (Photon – byggt för autocomplete) ----------
const suggestCache = new Map();

// Förslag långt från Göteborg (t.ex. "Kungsgärdet, Uppsala" för "Kungsgaraget") visas bara
// om inget närmare finns – appen täcker Göteborgsregionen.
const REGION_KM = 80;
export function preferNear(list) {
  const near = list.filter((s) => haversine(GBG_CENTER.lat, GBG_CENTER.lon, s.lat, s.lon) <= REGION_KM * 1000);
  return near.length ? near : list;
}

// Orternas centrum i kranskommunerna. Photon tolkar "Mölndals centrum" som Mölndalsvägen i Göteborg
// och "Kungälvs centrum" som Kungälvsgatan, så de vanligaste orterna finns här (OSM:s ortspunkt).
const TOWNS = [
  ['Mölndal', 57.65649, 12.01531], ['Kungsbacka', 57.48886, 12.07875], ['Lerum', 57.77017, 12.26951],
  ['Kungälv', 57.8708, 11.97996], ['Alingsås', 57.92997, 12.53297], ['Mölnlycke', 57.65836, 12.11358],
  ['Partille', 57.74063, 12.11008], ['Stenungsund', 58.07251, 11.82294], ['Kållered', 57.61029, 12.04981],
  ['Lindome', 57.57913, 12.08766], ['Torslanda', 57.72437, 11.76534], ['Landvetter', 57.68869, 12.21902],
  ['Gråbo', 57.83856, 12.2992], ['Nödinge', 57.89457, 12.05376], ['Älvängen', 57.95766, 12.11883],
  ['Surte', 57.82676, 12.01616], ['Öckerö', 57.70925, 11.65641], ['Floda', 57.80777, 12.36234],
  ['Bollebygd', 57.66886, 12.57072],
];
export function townSuggestions(query) {
  const q = query.trim().toLowerCase().replace(/\s+/g, ' ');
  if (q.length < 4) return [];
  return TOWNS
    .filter(([name]) => { const t = name.toLowerCase(); return [t, `${t}s`, `${t} centrum`, `${t}s centrum`, `${t} c`].some((v) => v.startsWith(q) && (q.length >= t.length || v === t + ' centrum' || v === t + 's centrum')); })
    .slice(0, 2)
    .map(([name, lat, lon]) => ({ label: `${name} centrum`, title: `${name} centrum`, sub: name, full: `${name} centrum`, kind: '◎', lat, lon }));
}

// Appens egna anläggningar (Apcoa, Aimo, handplockade) går att söka på namn, t.ex. "Kungsgaraget"
export async function placeSuggestions(query, max = 3) {
  const q = query.trim().toLowerCase();
  if (q.length < 3) return [];
  const items = (await Promise.all(['curated.json', 'apcoa.json', 'aimo.json'].map(staticItems))).flat();
  const seen = new Set();
  return items
    .filter((p) => Number.isFinite(p.lat) && (p.name || '').toLowerCase().includes(q))
    .filter((p) => !seen.has(p.name) && seen.add(p.name))
    .slice(0, max)
    .map((p) => {
      // Ort: ur adressen ("Kungsgatan 1, 411 19 Göteborg") om den finns, annars kommunen
      const addr = (p.extra || '').split(' · ')[0];
      const place = /\d{3} ?\d{2}/.test(addr) ? addr.replace(/^.*\d{3} ?\d{2}\s*/, '') : String(p.municipality || '').replace(/s? kommun$/i, '').replace(/^Göteborgs Stad$/, 'Göteborg');
      return { label: [p.name, place].filter(Boolean).join(', '), title: p.name, sub: [p.operator, place].filter(Boolean).join(' · '), full: p.name, kind: '🅿', lat: p.lat, lon: p.lon };
    });
}

export async function suggest(query, signal) {
  const q = query.trim();
  if (q.length < 2) return [];
  const key = q.toLowerCase();
  if (suggestCache.has(key)) return suggestCache.get(key);
  const own = [...townSuggestions(q), ...(await placeSuggestions(q).catch(() => []))];
  const url =
    'https://photon.komoot.io/api/?' +
    new URLSearchParams({
      q, limit: '8', lang: 'default',
      lat: GBG_CENTER.lat, lon: GBG_CENTER.lon, location_bias_scale: '0.3', zoom: '12',
    });
  // Photon svarar ofta på 2–6 s – för kort gräns gjorde att förslagen aldrig hann visas
  let data;
  try { data = await fetchJson(url, { signal }, 12000); } catch (e) { if (own.length) return own; throw e; }
  const seen = new Set();
  const out = [];
  for (const f of data.features || []) {
    const p = f.properties || {};
    if ((p.countrycode || '').toUpperCase() !== 'SE') continue;
    const street = [p.street, p.housenumber].filter(Boolean).join(' ');
    const isAddress = p.osm_key === 'place' && p.osm_value === 'house' || (!p.name && street);
    const title = isAddress ? street || p.name : p.name || street;
    if (!title) continue;
    const place = p.city || p.town || p.village || p.locality || p.district || p.county || '';
    const sub = [isAddress ? '' : street, place].filter(Boolean).join(', ');
    const id = `${title}|${sub}`;
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({
      isAddress: Boolean(isAddress),
      label: [title, place].filter(Boolean).join(', '),
      title,
      sub,
      full: [title, sub].filter(Boolean).join(', '),
      kind: kindOf(p),
      lat: f.geometry.coordinates[1],
      lon: f.geometry.coordinates[0],
    });
    if (out.length >= 8) break;
  }
  const res = [...own, ...addressFirst(q, preferNear(out))].slice(0, 6);
  suggestCache.set(key, res);
  return res;
}

// "Götgatan 10": själva adressen före företag som ligger på adressen (Photon blandar dem).
// Gäller bara när sökningen slutar på ett husnummer; ordningen i övrigt behålls.
export function addressFirst(query, list) {
  const m = /^\D*\p{L}\D*\s(\d+)\s*[a-zA-Z]?$/u.exec(query.trim());
  if (!m) return list;
  const rank = (s) => (s.isAddress && new RegExp(`\\b${m[1]}\\b`).test(s.title) ? 0 : 1);
  return list.map((s, i) => [rank(s), i, s]).sort((a, b) => a[0] - b[0] || a[1] - b[1]).map((x) => x[2]);
}

function kindOf(p) {
  const v = `${p.osm_key}:${p.osm_value}`;
  if (/amenity:(restaurant|cafe|bar|pub|fast_food)/.test(v)) return '🍽';
  if (/shop:|amenity:marketplace/.test(v)) return '🛍';
  if (/railway|public_transport|highway:bus_stop|amenity:bus_station/.test(v)) return '🚉';
  if (/amenity:(hospital|clinic|doctors|dentist)/.test(v)) return '🏥';
  if (/leisure|tourism|amenity:(theatre|cinema|arts_centre)/.test(v)) return '★';
  if (/place:(city|town|village|suburb|neighbourhood|quarter)/.test(v)) return '◎';
  if (/highway/.test(v)) return '⟋';
  return '📍';
}

function shortLabel(d) {
  const a = d.address || {};
  const street = [a.road || a.pedestrian, a.house_number].filter(Boolean).join(' ');
  const place = a.city || a.town || a.village || a.municipality || '';
  const head = d.name && d.name !== a.road ? d.name : street;
  return [head || d.display_name.split(',')[0], place].filter(Boolean).join(', ');
}

const OVERPASS_MIRRORS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
];

// Enkel cache (10 min) så att samma mål inte hämtas om
const CACHE_MS = 10 * 60 * 1000;
function cacheGet(key, ttl = CACHE_MS) {
  try {
    const raw = sessionStorage.getItem('parkera.c.' + key);
    if (!raw) return null;
    const { t, v } = JSON.parse(raw);
    return Date.now() - t < ttl ? v : null;
  } catch { return null; }
}
function cacheSet(key, v) {
  try { sessionStorage.setItem('parkera.c.' + key, JSON.stringify({ t: Date.now(), v })); } catch { /* fullt */ }
}

// Frågar båda speglarna samtidigt och tar det första svaret
// ---------- Färdiga rutor från nattjobbet (data/<mapp>/index.json + en fil per ruta) ----------
const tileSources = new Map();
function tileSource(dir, maxAgeMs = 8 * 864e5) {
  if (!tileSources.has(dir)) {
    const index = fetch(`data/${dir}/index.json`, { cache: 'no-cache' })
      .then((r) => (r.ok ? r.json() : null))
      .then((i) => (i && i.cells && Object.keys(i.cells).length && Date.now() - Date.parse(i.generated) < maxAgeMs ? i : null))
      .catch(() => null);
    tileSources.set(dir, { index, cells: new Map() });
  }
  return tileSources.get(dir);
}
// -> lista, eller null om rutorna saknas/är för gamla (då används reserv)
async function fromTiles(dir, lat, lon, radius) {
  const src = tileSource(dir);
  const index = await src.index;
  if (!index) return null;
  const v = encodeURIComponent(index.generated);
  const lists = await Promise.all(cellsForRadius(lat, lon, radius + 60).filter((k) => index.cells[k]).map((k) => {
    if (!src.cells.has(k)) src.cells.set(k, fetch(`data/${dir}/${k}.json?v=${v}`).then((r) => (r.ok ? r.json() : [])).catch(() => []));
    return src.cells.get(k);
  }));
  return lists.flat().filter((p) => haversine(lat, lon, p.lat, p.lon) <= radius + 60);
}

// OpenStreetMap: nattens rutor först. Bara om de saknas frågas Overpass direkt (reserv).
export async function fetchOsmParkings(lat, lon, radius) {
  const tiles = await fromTiles('osm', lat, lon, radius);
  if (tiles) return mergeParts(tiles); // även här – om nattens OSM-hämtning inte hunnit slå ihop
  const key = `osm2:${lat.toFixed(4)},${lon.toFixed(4)},${radius}`;
  const hit = cacheGet(key);
  if (hit) return hit;
  const body = 'data=' + encodeURIComponent(buildOverpassQuery(lat, lon, radius));
  const ctrl = new AbortController();
  const attempts = OVERPASS_MIRRORS.map((url) =>
    fetchJson(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
      signal: ctrl.signal,
    }, 9000).then((data) => {
      if (!Array.isArray(data.elements)) throw new Error('tomt svar');
      return data.elements;
    }),
  );
  try {
    const elements = await Promise.any(attempts);
    ctrl.abort(); // avbryt den långsammare
    const items = mergeParts(elements.map(fromOsm).filter(Boolean));
    cacheSet(key, items);
    return items;
  } catch (e) {
    throw new Error('Overpass otillgängligt');
  }
}

// ---------- Göteborgs Stads data ----------
// Hämtas bara av nattjobbet (nyckeln är en GitHub-secret). Webbläsaren läser de färdiga filerna
// i data/gbg/ – inga nycklar och ingen kod från andra servrar körs i appen.
export const hasProxy = () => Boolean(PROXY_URL);

// Lediga platser just nu (via Parkeras server). Nattens data har inga räknare – de blir gamla
// direkt – så appen hämtar bara dem live och lägger dem ovanpå. Utan server: null.
export function occupancyMap(data, now = Date.now()) {
  const out = new Map();
  for (const it of data?.items || []) {
    if (!it || !it.id || !Number.isFinite(it.free) || it.free < 0) continue;
    if (it.at && now - it.at > 30 * 60 * 1000) continue; // räknaren har inte uppdaterats på länge
    out.set(it.id, it.free);
  }
  return out;
}
export async function fetchOccupancy(lat, lon, radius) {
  if (!PROXY_URL) return null;
  const url = `${PROXY_URL.replace(/\/$/, '')}/occupancy?lat=${lat.toFixed(5)}&lon=${lon.toFixed(5)}&radius=${Math.round(Math.min(radius, 3000))}`;
  try { return occupancyMap(await fetchJson(url, {}, 6000)); } catch (e) { console.warn('Lediga platser:', e.message); return null; }
}

// Via Parkeras egen server (nyckeln ligger på servern)
async function fetchViaProxy(lat, lon, radius) {
  const url = `${PROXY_URL.replace(/\/$/, '')}/parking?lat=${lat.toFixed(5)}&lon=${lon.toFixed(5)}&radius=${Math.round(radius)}`;
  const data = await fetchJson(url, {}, 8000);
  return [
    ...(data.time || []).map((it) => fromGbg(it, 'time')),
    ...(data.toll || []).map((it) => fromGbg(it, 'toll')),
    ...(data.private || []).map((it) => fromGbg(it, 'private')),
    ...(data.commuter || []).map((it) => fromGbg(it, 'commuter')),
    ...(data.handicap || []).map((it) => fromGbg(it, 'handicap')),
  ].filter(Boolean);
}

// onPartial(items): anropas varje gång en lista har kommit, så att appen kan visa den direkt
// i stället för att vänta på den långsammaste (pendelparkeringarna svarade inte vid test).
// ---------- Nattlig ögonblicksbild (data/gbg/, byggs av GitHub Actions) ----------
// Göteborgs data, färdigtolkad och uppdelad i rutor (tiles.js). Ingen nyckel behövs i webbläsaren,
// och telefonen laddar bara rutorna runt målet.
const SNAPSHOT_MAX_AGE = 8 * 24 * 3600 * 1000;
let snapshotPromise = null;
const cellCache = new Map();
export function loadSnapshot() {
  if (!snapshotPromise) {
    snapshotPromise = fetch('data/gbg/index.json', { cache: 'no-cache' })
      .then((r) => (r.ok ? r.json() : null))
      .then((index) => {
        if (!index || !index.cells || !Object.keys(index.cells).length) return null;
        if (Date.now() - Date.parse(index.generated) > SNAPSHOT_MAX_AGE) return null; // för gammal
        return index;
      })
      .catch(() => null);
  }
  return snapshotPromise;
}
function loadCell(index, key) {
  if (!index.cells[key]) return Promise.resolve([]);
  if (!cellCache.has(key)) {
    // datumet i adressen gör att en ny natts data inte fastnar i webbläsarens cache
    const v = encodeURIComponent(index.generated);
    cellCache.set(key, fetch(`data/gbg/${key}.json?v=${v}`).then((r) => (r.ok ? r.json() : [])).catch(() => []));
  }
  return cellCache.get(key);
}
// ---------- Laddplatser från NOBIL (data/nobil/, byggs av nattjobbet) ----------
// Samma rutsystem som Göteborgsdatan. Saknas filerna (ingen nyckel än) blir det bara en tom lista.
export async function fetchChargers(lat, lon, radius) {
  return (await fromTiles('nobil', lat, lon, radius)) || [];
}

// ---------- Små färdiga datafiler: handplockade anläggningar och Apcoa ----------
const staticFiles = new Map();
function staticItems(file) {
  if (!staticFiles.has(file)) {
    staticFiles.set(file, fetch(`data/${file}`, { cache: 'no-cache' })
      .then((r) => (r.ok ? r.json() : { items: [] }))
      .then((d) => (Array.isArray(d.items) ? d.items : []))
      .catch(() => []));
  }
  return staticFiles.get(file);
}
async function near(file, lat, lon, radius) {
  return (await staticItems(file)).filter((p) => Number.isFinite(p.lat) && haversine(lat, lon, p.lat, p.lon) <= radius + 60);
}
export const fetchCurated = (lat, lon, radius) => near('curated.json', lat, lon, radius);
// Apcoas anläggningar (från apcoa.se, hämtas veckovis av nattjobbet)
export const fetchApcoa = (lat, lon, radius) => near('apcoa.json', lat, lon, radius);
// Aimo Parks anläggningar (f.d. Q-Park, från aimopark.se, veckovis)
export const fetchAimo = (lat, lon, radius) => near('aimo.json', lat, lon, radius);

// Har Göteborgsdatan något i närheten? (styr skylten "begränsad data här")
export async function gbgCoverage(lat, lon, radiusM = 1500) {
  const index = await loadSnapshot();
  if (!index) return null; // vet inte
  return cellsForRadius(lat, lon, radiusM).some((k) => index.cells[k] > 0);
}

export async function fetchGbgParkings(appId, lat, lon, radius, onPartial = null) {
  const index = await loadSnapshot();
  if (index) {
    const cells = await Promise.all(cellsForRadius(lat, lon, radius + 60).map((k) => loadCell(index, k)));
    const items = cells.flat().filter((p) => haversine(lat, lon, p.lat, p.lon) <= radius + 60);
    if (onPartial) onPartial(items);
    return { items, ok: true, reason: '', transport: 'snapshot', generated: index.generated };
  }
  if (PROXY_URL) {
    const key = `gbgp:${lat.toFixed(4)},${lon.toFixed(4)},${radius}`;
    const hit = cacheGet(key, 3 * 60 * 1000);
    if (hit) return { items: hit, ok: true, reason: '', transport: 'cache' };
    try {
      const items = await fetchViaProxy(lat, lon, radius);
      cacheSet(key, items);
      return { items, ok: true, reason: '', transport: 'proxy' };
    } catch (e) {
      console.warn('Proxy misslyckades', e);
      return { items: [], ok: false, reason: 'servern svarar inte' };
    }
  }
  return { items: [], ok: false, reason: 'nattens data saknas' };
}


