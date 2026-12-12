// Fel som hittades med 10 000 slumpade sökningar och webbläsartester (natten 10–11 dec 2026)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { evaluate, parsePrice } from '../rules.js';
import { prepare, pickOptions, applyFilters, sameName } from '../core.js';
import { fixStackedPositions } from '../scripts/build-apcoa.mjs';

const D = 1 / 111320; // grader per meter (latitud)

test('Personalparkering ("Ej publik … Tjänsteparkeringstillstånd") kräver tillstånd', () => {
  const p = { id: 's', fee: 'paid', price: 'Ej publik besöksparkering.', extra: 'Gäller endast dig med Tjänsteparkeringstillstånd.' };
  const e = evaluate(p, new Date('2026-12-14T09:00'), 120);
  assert.equal(e.ok, false);
  assert.equal(e.reason, 'kräver tillstånd');
});

test('Engelska priser från OpenStreetMap: SEK/hour och SEK/day', () => {
  assert.equal(parsePrice('12 SEK/hour').rules[0].rate, 12);
  assert.equal(parsePrice('15 SEK/hours').rules[0].rate, 15);
  assert.equal(parsePrice('40 SEK/day').dayCap, 40);
  const e = evaluate({ id: 'o', fee: 'paid', price: '12 SEK/hour' }, new Date('2026-12-14T09:00'), 120);
  assert.equal(e.cost, 24);
});

const at = (lat, lon, m) => ({ lat: lat + m * D, lon });
const dest = { lat: 57.7046, lon: 11.9609 };

test('Garage slås inte ihop med gatuparkeringen vid infarten (Kungsgaraget/Ekelundsgatan)', () => {
  const garage = { id: 'apcoa-kungsgaraget', source: 'apcoa', name: 'Kungsgaraget', kind: 'Parkeringshus / anläggning', fee: 'paid', access: 'public', ...at(dest.lat, dest.lon, 0) };
  const street = { id: 'gbg-toll-1', source: 'gbg', gbgKind: 'toll', name: 'Ekelundsgatan', kind: 'Avgiftsparkering', fee: 'paid', access: 'public', ...at(dest.lat, dest.lon, 5) };
  const ids = prepare([garage, street], dest).map((p) => p.id).sort();
  assert.deepEqual(ids, ['apcoa-kungsgaraget', 'gbg-toll-1']);
});

test('Två garage med olika namn 54 m isär är olika anläggningar (Rosenlund 2/Fiskekyrkan)', () => {
  const aimo = { id: 'aimo-rosenlund', source: 'aimo', name: 'Rosenlund 2, garage', kind: 'Parkeringshus / anläggning', fee: 'paid', access: 'public', ...at(dest.lat, dest.lon, 0) };
  const gbg = { id: 'gbg-private-106', source: 'gbg', gbgKind: 'private', name: 'Fiskekyrkan', kind: 'Parkeringshus / anläggning', fee: 'paid', access: 'public', ...at(dest.lat, dest.lon, 54) };
  assert.equal(prepare([aimo, gbg], dest).length, 2);
});

test('Samma garage med liknande namn slås ihop (P-hus Burgården/Burgården), kommunens version vinner', () => {
  const aimo = { id: 'aimo-burg', source: 'aimo', name: 'P-hus Burgården', kind: 'Parkeringshus / anläggning', fee: 'paid', access: 'public', ...at(dest.lat, dest.lon, 0) };
  const gbg = { id: 'gbg-burg', source: 'gbg', gbgKind: 'private', name: 'Burgården', kind: 'Parkeringshus / anläggning', fee: 'paid', access: 'public', ...at(dest.lat, dest.lon, 58) };
  const out = prepare([aimo, gbg], dest);
  assert.equal(out.length, 1);
  assert.equal(out[0].id, 'gbg-burg');
  assert.equal(sameName({ name: 'Kungsgaraget' }, { name: 'Ekelundsgatan' }), false);
  assert.equal(sameName({ name: 'Parkeringshus' }, { name: 'Ekelundsgatan' }), true, 'namnlöst avgörs på avstånd');
});

test('Operatörens anläggning ersätter en namnlös OSM-yta, inte tvärtom', () => {
  const osm = { id: 'osm-1', source: 'osm', name: 'Parkering', kind: 'Parkering', fee: 'paid', access: 'public', ...at(dest.lat, dest.lon, 0) };
  const apcoa = { id: 'apcoa-1', source: 'apcoa', name: 'Väderkvarnsgatan 15', kind: 'Parkeringsplats', fee: 'paid', price: '20 kr/tim alla dagar 00-24.', access: 'public', ...at(dest.lat, dest.lon, 10) };
  const out = prepare([osm, apcoa], dest);
  assert.equal(out.length, 1);
  assert.equal(out[0].id, 'apcoa-1');
});

test('Listan är sorterad på avstånd även när en dubblett byts ut', () => {
  const list = [
    { id: 'osm-a', source: 'osm', name: 'Parkering', fee: 'free', access: 'public', ...at(dest.lat, dest.lon, 100) },
    { id: 'osm-b', source: 'osm', name: 'Parkering', fee: 'paid', access: 'public', ...at(dest.lat, dest.lon, 110) },
    { id: 'gbg-a', source: 'gbg', gbgKind: 'time', name: 'Gatan', kind: 'Gatuparkering (tidsbegränsad)', fee: 'free', access: 'public', ...at(dest.lat, dest.lon, 120) },
  ];
  const out = prepare(list, dest);
  for (let i = 1; i < out.length; i++) assert.ok(out[i - 1].distance <= out[i].distance, 'sorterad');
});

test('"Närmaste gratis" tar med avgiftsplatser som kostar 0 kr vid vald tid (badplats på vintern)', () => {
  const bad = { id: 'bad', source: 'gbg', name: 'Näsets badplats', fee: 'paid', access: 'public', distance: 300, eval: { ok: true, cost: 0 } };
  const paid = { id: 'p', source: 'gbg', name: 'Betal', fee: 'paid', access: 'public', distance: 100, eval: { ok: true, cost: 20 } };
  const { nearest, nearestFree } = pickOptions([paid, bad]);
  assert.equal(nearestFree.id, 'bad');
  assert.equal(nearest.id, 'p');
  assert.deepEqual(applyFilters([paid, bad], { fee: 'free' }).map((p) => p.id), ['bad']);
  assert.deepEqual(applyFilters([paid, bad], { fee: 'paid' }).map((p) => p.id), ['p']);
});

test('Gratis just nu som närmaste plats: kort 2 blir en annan plats', () => {
  const bad = { id: 'bad', fee: 'paid', access: 'public', distance: 50, eval: { ok: true, cost: 0 } };
  const paid = { id: 'p', fee: 'paid', access: 'public', distance: 100, eval: { ok: true, cost: 20 } };
  const { nearest, nearestFree, nearestTitle } = pickOptions([bad, paid]);
  assert.equal(nearestFree.id, 'bad');
  assert.equal(nearest.id, 'p');
  assert.equal(nearestTitle, 'Närmaste avgiftsparkering');
});

test('Apcoa: anläggningar staplade på samma koordinat får adressens position', async () => {
  const items = ['A', 'B', 'C'].map((n, i) => ({ id: n, name: n, lat: 57.48886, lon: 12.07875, extra: `Gata ${i + 1}, 434 34 Kungsbacka` }));
  items.push({ id: 'X', name: 'X', lat: 57.7, lon: 11.9, extra: null });
  const fetchImpl = async (url) => ({
    ok: true,
    json: async () => { const u = decodeURIComponent(url.replace(/\+/g, ' ')); return u.includes('Gata 3') ? [] : [{ lat: '57.49', lon: u.includes('Gata 1') ? '12.06' : '12.07' }]; },
  });
  const out = await fixStackedPositions(items, { fetchImpl, pause: 0 });
  assert.deepEqual(out.map((p) => p.id), ['A', 'B', 'X'], 'C hittades inte och tas bort');
  assert.equal(out[0].lon, 12.06);
  assert.equal(out[2].lat, 57.7, 'ensamma platser orörda');
});

test('Datan: inga tre Apcoa-anläggningar på exakt samma punkt', async () => {
  const d = JSON.parse(await readFile(new URL('../data/apcoa.json', import.meta.url), 'utf8'));
  const n = new Map();
  for (const p of d.items) n.set(`${p.lat},${p.lon}`, (n.get(`${p.lat},${p.lon}`) || 0) + 1);
  const stacks = [...n].filter(([k, c]) => c >= 3 && !d.items.find((p) => `${p.lat},${p.lon}` === k)?.geocoded);
  assert.deepEqual(stacks, []);
});

test('Sökförslag: platser långt från Göteborg bara om inget närmare finns, egna anläggningar på namn', async () => {
  globalThis.fetch = async (url) => {
    const rel = String(url).split('?')[0];
    try { const t = await readFile(new URL('../' + rel, import.meta.url), 'utf8'); return { ok: true, json: async () => JSON.parse(t) }; } catch { return { ok: false, json: async () => null }; }
  };
  const { preferNear, placeSuggestions } = await import('../sources.js');
  const upp = { label: 'Kungsgärdet, Uppsala', lat: 59.86, lon: 17.62 };
  const gbg = { label: 'Kungsgatan, Göteborg', lat: 57.703, lon: 11.963 };
  assert.deepEqual(preferNear([upp, gbg]), [gbg]);
  assert.deepEqual(preferNear([upp]), [upp]);
  const own = await placeSuggestions('kungsgara');
  assert.equal(own[0]?.title, 'Kungsgaraget');
  assert.equal(own[0].kind, '🅿');
  const ns = await placeSuggestions('nordstan');
  assert.equal(ns[0].label, 'P-hus Nordstan, Göteborg', 'orten, inte öppettiderna');
});

test('Tillstånd "på vissa platser" spärrar inte hela parkeringen (Streteredsskolan)', () => {
  const p = { id: 'st', fee: 'paid', price: '5 kr/tim alla dagar 00-24.', extra: 'P-tillstånd erfordras 7-17 på vissa platser. Se skyltsättning på platsen.' };
  const e = evaluate(p, new Date('2026-12-14T12:00'), 120);
  assert.equal(e.ok, true);
  assert.equal(e.cost, 10);
  const all = { id: 'h', fee: 'paid', price: '32 kr/tim alla dagar 08-22.', extra: 'P-tillstånd erfordras helgfri Mån-Fre 07-17.' };
  assert.equal(evaluate(all, new Date('2026-12-14T12:00'), 120).reason, 'kräver tillstånd');
});

test('Stora P-hus: Nordstan (gratis 18–20, natt 5 kr, tak 199 kr) och "första 3 tim gratis"', () => {
  const nordstan = { id: 'n', fee: 'paid', price: '30 kr/tim alla dagar 06-18. Avgiftsfritt alla dagar 18-20. 30 kr/tim alla dagar 20-22. 5 kr/tim alla dagar 22-06. Maxpris 199 kr/dygn.' };
  assert.equal(evaluate(nordstan, new Date('2026-12-14T10:00'), 120).cost, 60);
  assert.equal(evaluate(nordstan, new Date('2026-12-14T17:00'), 180).cost, 30);
  assert.equal(evaluate(nordstan, new Date('2026-12-14T21:00'), 120).cost, 35);
  assert.equal(evaluate(nordstan, new Date('2026-12-14T08:00'), 600).cost, 199);
  const kh = { id: 'k', fee: 'paid', price: 'Första 3 tim gratis. Därefter 15 kr/30 min. Maxpris 150 kr/dygn.', extra: 'Stängt alla dagar 23-07.' };
  const two = evaluate(kh, new Date('2026-12-14T10:00'), 120);
  assert.equal(two.cost, 0);
  assert.match(two.note, /första 3 h gratis/);
  assert.equal(evaluate(kh, new Date('2026-12-14T10:00'), 240).cost, 30);
  assert.equal(evaluate(kh, new Date('2026-12-14T22:00'), 120).reason, 'stängt 23.00–07.00');
});

test('Sökförslag: kranskommunernas centrum (Photon gav Mölndalsvägen för "Mölndals centrum")', async () => {
  const { townSuggestions } = await import('../sources.js');
  assert.equal(townSuggestions('Mölndals centrum')[0].label, 'Mölndal centrum');
  assert.equal(townSuggestions('Kungälvs centrum')[0].label, 'Kungälv centrum');
  assert.deepEqual(townSuggestions('Mölndalsvägen 12'), []);
  assert.deepEqual(townSuggestions('Kungsbackagatan'), []);
  assert.deepEqual(townSuggestions('Möl'), [], 'för kort');
});

test('Per påbörjad timme/halvtimme (Nordstan, Kongahälla)', async () => {
  const { startedUnit } = await import('../rules.js');
  assert.equal(startedUnit('30 kr per påbörjad timme'), 60);
  assert.equal(startedUnit('15 kr per påbörjad halvtimme'), 30);
  assert.equal(startedUnit('Debiteras per påbörjad 15 min'), 15);
  assert.equal(startedUnit('34 kr/tim alla dagar 08-22'), null, 'gatuparkering i app: per minut');
  const ns = { id: 'n', fee: 'paid', price: '30 kr per påbörjad timme alla dagar 06-18. Avgiftsfritt alla dagar 18-20. 30 kr/tim alla dagar 20-22. 5 kr/tim alla dagar 22-06. Maxpris 199 kr/dygn.' };
  assert.equal(evaluate(ns, new Date('2026-12-14T17:54'), 120).cost, 30, 'påbörjad timme 17:54–18:54');
  assert.equal(evaluate(ns, new Date('2026-12-14T10:00'), 61).cost, 60, 'två påbörjade timmar');
  assert.equal(evaluate(ns, new Date('2026-12-14T08:00'), 600).cost, 199, 'dygnstak');
  const kh = { id: 'k', fee: 'paid', price: 'Första 3 tim gratis. Därefter 15 kr per påbörjad halvtimme. Maxpris 150 kr/dygn.' };
  assert.equal(evaluate(kh, new Date('2026-12-14T10:00'), 190).cost, 15);
  assert.equal(evaluate(kh, new Date('2026-12-14T10:00'), 240).cost, 30);
  // vanlig per-minut-taxa påverkas inte
  assert.equal(evaluate({ id: 'g', fee: 'paid', price: '30 kr/tim alla dagar 08-22.' }, new Date('2026-12-14T10:00'), 61).cost, 31);
});
