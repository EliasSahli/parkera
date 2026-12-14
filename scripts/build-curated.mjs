// Bygger data/curated.json från den handplockade listan data/curated-source.json.
// Varje post letas upp i OpenStreetMap: först en parkering med matchande namn inom kommunen
// (ger både position och form), annars adressen via Nominatim. Körs av nattjobbet – ingen nyckel behövs.
//
//   node scripts/build-curated.mjs
import { readFile, writeFile } from 'node:fs/promises';
import { fromOsm } from '../core.js';
import { centroid } from '../geometry.js';

const SRC = new URL('../data/curated-source.json', import.meta.url);
const OUT = new URL('../data/curated.json', import.meta.url);
const UA = 'parkera-bot (https://github.com/EliasSahli/parkera)';
import { MIRRORS } from './build-osm.mjs';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function overpassByName(entry, fetchImpl) {
  const re = entry.osmName.replace(/"/g, '');
  const q = `[out:json][timeout:60];area["name"="${entry.municipality}"]["admin_level"="7"]->.a;` +
    `nwr["amenity"="parking"]["name"~"${re}",i](area.a);out geom;`;
  // Samma speglar som nattens OSM-hämtning – den första är ofta överbelastad
  let els = null; let lastErr;
  for (const url of MIRRORS) {
    try {
      const res = await fetchImpl(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': UA, Accept: 'application/json' },
        body: 'data=' + encodeURIComponent(q),
      });
      if (!res.ok) throw new Error(`Overpass HTTP ${res.status}`);
      let data;
      try { data = await res.json(); } catch { throw new Error('Overpass gav inget JSON (överbelastad)'); }
      els = data.elements || [];
      break;
    } catch (e) { lastErr = e; await sleep(2000); }
  }
  if (!els) throw lastErr;
  // Störst först: flest punkter i formen ≈ största ytan
  const parsed = els.map((el) => ({ el, p: fromOsm({ ...el, tags: { ...el.tags, access: 'yes' } }) })).filter((x) => x.p);
  parsed.sort((a, b) => (b.el.geometry?.length || 0) - (a.el.geometry?.length || 0));
  return parsed[0] || null;
}

async function nominatim(address, fetchImpl) {
  const url = 'https://nominatim.openstreetmap.org/search?' + new URLSearchParams({ q: address, format: 'jsonv2', limit: '1', countrycodes: 'se' });
  const res = await fetchImpl(url, { headers: { 'User-Agent': UA, Accept: 'application/json' } });
  if (!res.ok) throw new Error(`Nominatim HTTP ${res.status}`);
  const hit = (await res.json())[0];
  return hit ? { lat: Number(hit.lat), lon: Number(hit.lon) } : null;
}

export async function buildCurated({ source, fetchImpl = fetch, previous = null, pause = 1100 } = {}) {
  const prevById = new Map((previous?.items || []).map((i) => [i.curatedId, i]));
  const items = [];
  const missing = [];
  for (const e of source.items) {
    let lat = null, lon = null, geom = null, osmId = null;
    if (e.osmName) {
      try {
        const hit = await overpassByName(e, fetchImpl);
        if (hit) { ({ lat, lon, geom } = hit.p); osmId = hit.p.id; }
      } catch (err) {
        console.warn(`${e.name} (OSM): ${err.message}`);
      }
      await sleep(pause);
    }
    try {
      // Namnet hittades inte som parkering i OSM: sök platsen (adress, annars namn + ort).
      // Formen lånas då i appen från närmaste OSM-yta (borrowShapes).
      const query = e.address || `${e.name}, ${e.municipality.replace(/ kommun$/, '').replace(/s$/, '')}`;
      if (lat == null && !(Number.isFinite(e.lat) && Number.isFinite(e.lon))) {
        const pos = await nominatim(query, fetchImpl);
        if (pos) ({ lat, lon } = pos);
        await sleep(pause); // Nominatims regler: högst ett anrop per sekund
      }
    } catch (err) {
      console.warn(`${e.name}: ${err.message}`);
    }
    if (lat == null && Number.isFinite(e.lat) && Number.isFinite(e.lon)) ({ lat, lon } = e); // känd position i källfilen
    if (lat == null) {
      const old = prevById.get(e.id); // behåll gårdagens position om sökningen misslyckas
      if (old) ({ lat, lon, geom, osmId } = old);
    }
    if (lat == null) { missing.push(e.name); continue; }
    const mid = geom ? centroid(geom) : null;
    items.push({
      id: `cur-${e.id}`,
      curatedId: e.id,
      source: 'curated',
      name: e.name,
      kind: 'Parkeringshus / anläggning',
      lat: mid?.lat ?? lat,
      lon: mid?.lon ?? lon,
      fee: e.fee || (e.price ? 'paid' : 'unknown'),
      price: e.price || null,
      priceFrom: Boolean(e.priceFrom),
      capacity: e.spaces ?? null,
      access: 'public',
      operator: e.operator || null,
      extra: e.hours || null,
      municipality: e.municipality,
      sourceUrl: e.source,
      checked: e.checked,
      ...(geom ? { geom } : {}),
      ...(osmId ? { osmId } : {}),
      ...(e.osmIds?.length ? { sameAs: e.osmIds } : {}),
    });
  }
  return { generated: new Date().toISOString(), items, missing };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const source = JSON.parse(await readFile(SRC, 'utf8'));
  let previous = null;
  try { previous = JSON.parse(await readFile(OUT, 'utf8')); } catch { /* första gången */ }
  const out = await buildCurated({ source, previous });
  await writeFile(OUT, JSON.stringify(out));
  console.log(`Handplockade: ${out.items.length} hittade${out.missing.length ? `, saknas: ${out.missing.join(', ')}` : ''}`);
}
