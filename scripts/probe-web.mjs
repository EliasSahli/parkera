// Engångssond (körs i GitHub Actions): svarar Photon på sökförslag, och hur mycket gatuparkering finns i OSM?
import { mkdir, writeFile } from 'node:fs/promises';
const UA = 'Parkera/1.0 (+https://eliassahli.github.io/parkera; elias.parkera@gmail.com)';
const out = { checked: new Date().toISOString(), photon: [], overpass: {} };

async function timed(url, opts = {}) {
  const t = Date.now();
  try {
    const r = await fetch(url, { ...opts, headers: { 'User-Agent': UA, ...(opts.headers || {}) } });
    const text = await r.text();
    return { status: r.status, ms: Date.now() - t, bytes: text.length, text };
  } catch (e) { return { error: `${e.message} ${e.cause?.code || ''}`, ms: Date.now() - t }; }
}

for (const q of ['Allum', 'Allum Partille', 'Partille centrum', 'Mölndals sjukhus', 'Kungsbacka station', 'Lindholmen', 'Al']) {
  const params = new URLSearchParams({ q, limit: '8', lang: 'default', lat: '57.7089', lon: '11.9746', location_bias_scale: '0.3', zoom: '12' });
  for (const variant of ['app', 'plain']) {
    const url = 'https://photon.komoot.io/api/?' + (variant === 'app' ? params : new URLSearchParams({ q, limit: '8' }));
    const r = await timed(url, { headers: { Referer: 'https://eliassahli.github.io/parkera/' } });
    let names = null;
    try { names = JSON.parse(r.text).features.map((f) => `${f.properties.name || f.properties.street} (${f.properties.city || f.properties.county || ''}, ${f.properties.countrycode})`); } catch {}
    out.photon.push({ q, variant, status: r.status, ms: r.ms, error: r.error, names, body: names ? undefined : (r.text || '').slice(0, 300) });
    await new Promise((s) => setTimeout(s, 1200));
  }
}

const OVERPASS = 'https://overpass-api.de/api/interpreter';
const street = '[~"^parking:(both|left|right|lane:both|lane:left|lane:right)$"~"."]';
const queries = {
  partilleCentrum: `[out:json][timeout:60];way["highway"]${street}(57.733,12.085,57.752,12.125);out tags center;`,
  regionCount: `[out:json][timeout:120];way["highway"]${street}(57.35,11.6,58.0,12.6);out count;`,
  partilleAmenity: `[out:json][timeout:60];nwr["amenity"="parking"](57.733,12.085,57.752,12.125);out tags center;`,
};
for (const [k, q] of Object.entries(queries)) {
  const r = await timed(OVERPASS, { method: 'POST', body: 'data=' + encodeURIComponent(q), headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });
  let data = null;
  try { data = JSON.parse(r.text); } catch {}
  out.overpass[k] = { status: r.status, ms: r.ms, error: r.error, count: data?.elements?.length, elements: data?.elements?.slice(0, 80).map((e) => ({ id: e.id, tags: e.tags, c: e.center })) };
}
await mkdir('data/probe', { recursive: true });
await writeFile('data/probe/web.json', JSON.stringify(out, null, 1) + '\n');
console.log(JSON.stringify(out.photon.map((p) => [p.q, p.variant, p.status, p.ms, p.error]), null, 0));
