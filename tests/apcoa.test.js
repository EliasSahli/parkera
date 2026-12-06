import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parsePark, parkLinks, htmlToText, buildApcoa } from '../scripts/build-apcoa.mjs';
import { evaluate } from '../rules.js';
import { prepare, fromOsm } from '../core.js';

const page = (body) => `<html><body><h1>Parkering på plats P-hus City, G&ouml;teborg</h1><p>P-hus City, G&ouml;teborg</p><p>Parkeringshus</p><p>&Ouml;stra Larmgatan 3-7, 411 07 G&ouml;teborg</p>
<a href="https://www.google.com/maps/dir/?api=1&amp;hl=sv&amp;destination=57.7061,11.97152">Vägbeskrivning</a>${body}</body></html>`;

test('Apcoa: sida tolkas till plats med pris, koordinater och EasyPark', () => {
  const p = parsePark(page('<dl><dt>Totalt antal platser</dt><dd>450</dd></dl><p>Från SEK 40.00 per påbörjad timme</p><p>till SEK 280.00 per dag</p><p>Betala med APCOA FLOW eller EasyPark</p>'), '/hitta-parkering/parkering/goeteborg/p-hus-city-goeteborg');
  assert.equal(p.name, 'P-hus City, Göteborg');
  assert.equal(p.lat, 57.7061);
  assert.equal(p.capacity, 450);
  assert.equal(p.price, '40 kr/tim alla dagar 00-24. Maxpris 280 kr/dygn.');
  assert.equal(p.easypark, true);
  assert.equal(p.kind, 'Parkeringshus / anläggning');
  assert.equal(p.id, 'apcoa-goeteborg-p-hus-city-goeteborg');
  const e = evaluate(p, new Date('2026-12-08T10:00:00+01:00'), 120);
  assert.equal(e.cost, 80);
  assert.equal(e.approx, true);
});

test('Apcoa: 45-minuterstaxa, månadsplatser och platser utanför regionen', () => {
  const p = parsePark(page('<p>Från SEK 54.00 per 45 minuter</p><p>till SEK 620.00 per dag</p>'), '/x/goeteborg/kungsgaraget');
  assert.equal(p.price, '54 kr/45 min alla dagar 00-24. Maxpris 620 kr/dygn.');
  assert.equal(evaluate(p, new Date('2026-12-08T10:00:00+01:00'), 90).cost, 108);
  const m = parsePark(page('<p>Från SEK 800.00 per månad</p>'), '/x/goeteborg/brf');
  assert.equal(m.monthlyOnly, true);
  const far = page('').replace('57.7061,11.97152', '59.33,18.06');
  assert.equal(parsePark(far, '/x'), null, 'Stockholm tas inte med');
});

test('Apcoa: länkar från stadssidan och hela körningen', async () => {
  const city = '<a href="/hitta-parkering/parkering/goeteborg/a-hus">A</a><a href="https://www.apcoa.se/hitta-parkering/parkering/goeteborg/b-plats/">B</a><a href="/hitta-parkering/parkering/moelndal/c">C</a>';
  assert.deepEqual(parkLinks(city, 'goeteborg'), ['/hitta-parkering/parkering/goeteborg/a-hus', '/hitta-parkering/parkering/goeteborg/b-plats']);
  const pages = {
    'https://www.apcoa.se/hitta-parkering/parkering/goeteborg': city,
    'https://www.apcoa.se/hitta-parkering/parkering/goeteborg/a-hus': page('<p>Från SEK 15.00 per påbörjad timme</p>'),
    'https://www.apcoa.se/hitta-parkering/parkering/goeteborg/b-plats': page('<p>Från SEK 900.00 per månad</p>'),
  };
  const fetchImpl = async (u) => (pages[u] ? { ok: true, status: 200, text: async () => pages[u] } : { ok: false, status: 404, text: async () => '' });
  const out = await buildApcoa({ fetchImpl, pause: 0, cities: ['goeteborg', 'finnsinte'] });
  assert.equal(out.count, 1, 'månadsplatsen hoppas över');
  assert.equal(out.debug.cities.finnsinte, 404);
  assert.equal(htmlToText('<p>a&nbsp;&amp;b</p>'), 'a &b');
});

test('Apcoa: punkt inuti OSM-yta får formen, och OSM:s EasyPark-tagg följer med', () => {
  const sq = [[57.7059, 11.9713], [57.7059, 11.9718], [57.7063, 11.9718], [57.7063, 11.9713], [57.7059, 11.9713]];
  const osm = fromOsm({ type: 'way', id: 9, tags: { amenity: 'parking', 'payment:app': 'easypark;parkster' }, geometry: sq.map(([lat, lon]) => ({ lat, lon })) });
  assert.equal(osm.easypark, true);
  const ap = { id: 'apcoa-x', source: 'apcoa', name: 'P-hus City', lat: 57.7061, lon: 11.97152, fee: 'paid', price: '40 kr/tim', easypark: false };
  const res = prepare([osm, ap], { lat: 57.706, lon: 11.97 });
  assert.equal(res.length, 1);
  assert.equal(res[0].source, 'apcoa');
  assert.ok(res[0].geom && res[0].easypark);
});
