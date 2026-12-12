// Slumptest: slumpade sökningar mot appens riktiga kod och data, utan nät.
// Kör: npm run fuzz            (300 sökningar)
//      TZ=Europe/Stockholm node scripts/fuzz.mjs . 10000 1 > rapport.json
// Avslutar med felkod 1 om något allvarligt hittas (krasch, ogiltigt pris, kort som inte stämmer).
// Nattjobbet kör det innan ny data sparas.
import { readFile } from 'node:fs/promises';
import path from 'node:path';

const REPO = path.resolve(process.argv[2] || '.');
const N = Number(process.argv[3] || 300);
let seed = Number(process.argv[4] || 1);

// ---- miljö som i webbläsaren ----
globalThis.fetch = async (url) => {
  const rel = String(url).split('?')[0];
  try {
    const txt = await readFile(path.join(REPO, rel), 'utf8');
    return { ok: true, status: 200, json: async () => JSON.parse(txt) };
  } catch { return { ok: false, status: 404, json: async () => null }; }
};
const mem = new Map();
globalThis.sessionStorage = globalThis.localStorage = {
  getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k),
};

const imp = (f) => import(path.join(REPO, f));
const S = await imp('sources.js');
const C = await imp('core.js');
const R = await imp('rules.js');
const NB = await imp('nobil.js');

// ---- slump ----
const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
const pick = (a) => a[Math.floor(rnd() * a.length)];

// Destinationer: nära kända parkeringar (där folk faktiskt söker) och helt slumpade punkter
const gbgIndex = JSON.parse(await readFile(path.join(REPO, 'data/gbg/index.json'), 'utf8'));
const anchors = [];
for (const k of Object.keys(gbgIndex.cells)) {
  try { for (const p of JSON.parse(await readFile(path.join(REPO, `data/gbg/${k}.json`), 'utf8'))) anchors.push(p); } catch {}
}
for (const f of ['curated.json', 'apcoa.json', 'aimo.json']) {
  try { anchors.push(...JSON.parse(await readFile(path.join(REPO, 'data', f), 'utf8')).items); } catch {}
}
const anchorPts = anchors.filter((p) => Number.isFinite(p.lat));

function randomDest() {
  const r = rnd();
  if (r < 0.75) {
    const a = pick(anchorPts);
    const off = () => (rnd() - 0.5) * 0.008;
    return { lat: a.lat + off(), lon: a.lon + off() * 2, label: 'nära ' + a.name };
  }
  // hela Göteborgsområdet (appens viewbox)
  return { lat: 57.55 + rnd() * 0.30, lon: 11.70 + rnd() * 0.55, label: 'slump' };
}

// Tider: nu + 0..14 dagar, plus specialdagar (jul, nyår, trettondag, sommartid, vintertid)
const SPECIAL = ['2026-12-24T10:00', '2026-12-25T13:00', '2026-12-31T23:30', '2027-01-01T08:00', '2027-01-06T12:00',
  '2027-03-28T01:30', '2027-03-28T03:00', '2027-10-31T02:30', '2026-12-13T08:55', '2026-12-14T07:58', '2026-12-19T17:59'];
function randomStart() {
  if (rnd() < 0.15) return new Date(pick(SPECIAL));
  const base = Date.now();
  const d = new Date(base + Math.floor(rnd() * 14 * 24 * 60) * 60000);
  d.setSeconds(0, 0);
  if (rnd() < 0.5) d.setMinutes(pick([0, 15, 30, 45, 59]));
  return d;
}
const DURS = [30, 60, 120, 180, 240, 480]; // knapparna i appen
const RADII = [500, 1000, 1500, 2000, 3000];

// ---- fynd ----
const findings = new Map(); // typ -> {count, examples[]}
function flag(type, ex) {
  if (!findings.has(type)) findings.set(type, { count: 0, examples: [], keys: new Set() });
  const f = findings.get(type);
  f.count++;
  const key = ex.id || JSON.stringify(ex).slice(0, 80);
  if (!f.keys.has(key)) { f.keys.add(key); if (f.examples.length < 12) f.examples.push(ex); }
}
const brief = (p) => ({ id: p.id, name: p.name, source: p.source, fee: p.fee, price: p.price, maxStay: p.maxStay, restriction: p.restriction, extra: p.extra });
const fmt = (d) => d.toLocaleString('sv-SE', { weekday: 'short', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });

async function search(dest, radius) {
  const [osm, gbg, cur, apcoa, aimo, ev] = await Promise.all([
    S.fetchOsmParkings(dest.lat, dest.lon, radius).catch((e) => { flag('OSM-hämtning kastar fel', { err: String(e) }); return []; }),
    S.fetchGbgParkings('', dest.lat, dest.lon, radius).then((r) => r.items),
    S.fetchCurated(dest.lat, dest.lon, radius), S.fetchApcoa(dest.lat, dest.lon, radius),
    S.fetchAimo(dest.lat, dest.lon, radius), S.fetchChargers(dest.lat, dest.lon, radius),
  ]);
  return NB.attachChargers(C.prepare([...osm, ...gbg, ...cur, ...apcoa, ...aimo], dest), ev, dest);
}

const evalCache = new Map();
let searches = 0, evals = 0, exceptions = 0;
const t0 = Date.now();

for (let i = 0; i < N; i++) {
  const dest = randomDest();
  const radius = rnd() < 0.7 ? 1500 : pick(RADII);
  const start = randomStart();
  const dur = pick(DURS);
  let all;
  try { all = await search(dest, radius); } catch (e) { exceptions++; flag('Krasch i sökningen', { dest, radius, err: e.stack?.split('\n').slice(0, 3).join(' | ') }); continue; }
  searches++;

  // listan: sorterad, inom radien, rimliga koordinater
  for (let j = 0; j < all.length; j++) {
    const p = all[j];
    if (!Number.isFinite(p.lat) || !Number.isFinite(p.lon) || !Number.isFinite(p.distance)) flag('Ogiltig position/avstånd', brief(p));
    if (p.distance > radius + 61) flag('Plats utanför vald radie', { ...brief(p), distance: Math.round(p.distance), radius });
    if (j && all[j - 1].distance > p.distance + 1e-6) flag('Listan inte sorterad på avstånd', { a: all[j - 1].name, b: p.name });
    if (!p.name || /undefined|null|NaN/.test(p.name)) flag('Namn saknas eller trasigt', brief(p));
    if (!['free', 'paid', 'unknown'].includes(p.fee)) flag('Okänt fee-värde', { ...brief(p) });
    if (!p.access) flag('access saknas (platsen kan aldrig föreslås)', brief(p));
  }
  // dubbletter som slapp igenom
  for (let a = 0; a < all.length; a++) for (let b = a + 1; b < all.length && all[b].distance - all[a].distance < 15; b++) {
    const d = C.haversine(all[a].lat, all[a].lon, all[b].lat, all[b].lon);
    if (d < 8 && all[a].fee === all[b].fee && all[a].source !== all[b].source && !all[a].prh && !all[b].prh && !all[a].evOnly && !all[b].evOnly)
      flag('Trolig dubblett (två källor, <8 m, samma avgift)', { a: brief(all[a]), b: brief(all[b]), meter: Math.round(d) });
  }

  // bedömning som i evaluateAll()
  for (const p of all) {
    let e;
    try { e = R.evaluate(p, new Date(start), dur); } catch (err) { exceptions++; flag('Krasch i evaluate()', { ...brief(p), when: fmt(start), dur, err: String(err) }); continue; }
    evals++;
    p.eval = e;
    if (typeof e.ok !== 'boolean') flag('eval.ok inte boolean', brief(p));
    if (!e.ok && !e.reason) flag('Passar inte men ingen anledning', brief(p));
    if (e.cost != null && (!Number.isFinite(e.cost) || e.cost < 0)) flag('Ogiltigt pris (NaN/negativt)', { ...brief(p), when: fmt(start), dur, cost: e.cost });
    if (e.cost != null && e.cost > 0 && !Number.isInteger(e.cost) && Math.abs(e.cost * 100 - Math.round(e.cost * 100)) > 1e-6) flag('Pris med konstiga decimaler', { ...brief(p), cost: e.cost, dur });
    if (e.cost != null && e.cost / Math.max(dur / 60, 1) > 120) flag('Orimligt högt pris (>120 kr/tim i snitt)', { ...brief(p), when: fmt(start), dur, cost: e.cost });
    if (p.fee === 'free' && e.ok && e.cost !== 0) flag('Gratisplats får pris ≠ 0', { ...brief(p), cost: e.cost });
    if (p.fee === 'free' && /\d+\s*(kr|:-)/i.test(p.price || '') && !/gratis|avgiftsfri|0 kr/i.test(p.price || '')) flag('Märkt gratis men pristext nämner kronor', brief(p));
    if (p.fee === 'paid' && e.ok && e.cost == null && p.price) flag('Avgiftsplats med pristext men okänt pris', { ...brief(p), when: fmt(start), dur });

    // Kortare parkering från samma start måste vara minst lika ok och högst lika dyr
    const k = p.id + '|' + start.getTime();
    if (!evalCache.has(k)) {
      const row = {};
      for (const d of DURS) { try { row[d] = R.evaluate(p, new Date(start), d); } catch { row[d] = null; } }
      evalCache.set(k, 1);
      for (let x = 0; x < DURS.length - 1; x++) {
        const a = row[DURS[x]], b = row[DURS[x + 1]];
        if (!a || !b) continue;
        if (b.ok && !a.ok) flag('Kortare tid passar inte men längre gör det', { ...brief(p), when: fmt(start), kort: DURS[x], lång: DURS[x + 1], skäl: a.reason });
        if (a.ok && b.ok && a.cost != null && b.cost != null && b.cost < a.cost) flag('Längre parkering billigare än kortare', { ...brief(p), when: fmt(start), [DURS[x] + 'min']: a.cost, [DURS[x + 1] + 'min']: b.cost });
        if (a.ok && b.ok && a.cost === 0 && b.cost == null) flag('Gratis kort tid men okänt pris längre', { ...brief(p), when: fmt(start), kort: DURS[x] });
      }
    }
    // Samma svar två gånger (ingen dold muterbar state, t.ex. Date som ändras)
    const s0 = new Date(start);
    const e2 = R.evaluate(p, s0, dur);
    if (s0.getTime() !== start.getTime()) flag('evaluate() ändrar start-datumet', brief(p));
    if (JSON.stringify(e2) !== JSON.stringify(e)) flag('evaluate() ger olika svar för samma fråga', { ...brief(p), e, e2 });
  }

  // korten
  let opt;
  try { opt = C.pickOptions(all.filter((p) => !p.prh && !p.evOnly)); } catch (err) { exceptions++; flag('Krasch i pickOptions()', { err: String(err) }); continue; }
  const { nearest, nearestFree } = opt;
  if (nearestFree) {
    if (nearestFree.fee !== 'free' && nearestFree.eval?.cost !== 0) flag('"Närmaste gratis" är inte gratis', brief(nearestFree));
    if (nearestFree.eval && !nearestFree.eval.ok) flag('"Närmaste gratis" passar inte tiden', brief(nearestFree));
  }
  if (nearest) {
    if (nearest.eval && !nearest.eval.ok) flag('"Närmaste" passar inte tiden', brief(nearest));
    if (nearestFree && nearest.id === nearestFree.id) flag('Samma plats i båda korten', brief(nearest));
    if (nearest.access !== 'public') flag('"Närmaste" är inte publik', brief(nearest));
  }
  // en gratisplats som ändå kostar 0 kr hela tiden finns, men kortet säger "ingen gratis"
  if (!nearestFree) {
    const zero = all.find((p) => !p.prh && !p.evOnly && p.access === 'public' && p.fee !== 'free' && p.eval?.ok && p.eval.cost === 0 && !(p.freeSpaces != null && p.freeSpaces <= 0));
    if (zero) flag('"Ingen gratis" fast en avgiftsplats kostar 0 kr vid vald tid', { ...brief(zero), when: fmt(start), dur, distance: Math.round(zero.distance) });
  }
  if (nearest) {
    const nav = C.navUrl('apple', nearest.lat, nearest.lon, nearest.name);
    if (!/^https?:|^[a-z]+:/.test(nav) || /NaN|undefined/.test(nav)) flag('Trasig navigeringslänk', { nav });
    try { new URL(C.reportUrl(nearest, { dur, arrival: start.toISOString() })); } catch { flag('Trasig felrapportlänk', brief(nearest)); }
  }
  if (all.length === 0) flag('Inga parkeringar alls', { dest: [dest.lat.toFixed(4), dest.lon.toFixed(4)], radius, label: dest.label });
}

const out = {
  searches, evals, exceptions, seconds: (Date.now() - t0) / 1000,
  findings: Object.fromEntries([...findings].sort((a, b) => b[1].count - a[1].count).map(([k, v]) => [k, { count: v.count, unika: v.keys.size, examples: v.examples }])),
};
console.log(JSON.stringify(out, null, 1));

// Allvarliga fynd: ska aldrig hända oavsett data
const SEVERE = [/^Krasch/, /^Ogiltigt pris/, /^Ogiltig position/, /^"Närmaste gratis" är inte gratis/, /^"Närmaste gratis" passar inte/,
  /^"Närmaste" passar inte/, /^"Närmaste" är inte publik/, /^Samma plats i båda korten/, /^evaluate\(\)/, /^Trasig/, /^Längre parkering billigare/,
  /^Kortare tid passar inte/, /^eval.ok inte boolean/, /^Listan inte sorterad/];
const severe = Object.entries(out.findings).filter(([k]) => SEVERE.some((r) => r.test(k)));
if (severe.length) {
  console.error('ALLVARLIGA FYND:\n' + severe.map(([k, v]) => `- ${k}: ${v.count} gånger, t.ex. ${JSON.stringify(v.examples[0]).slice(0, 300)}`).join('\n'));
  process.exit(1);
}
console.error(`Slumptest OK: ${searches} sökningar, ${evals} bedömningar, inga allvarliga fynd.`);
