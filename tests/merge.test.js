import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mergeParts, gapM } from '../merge.js';

// Rektangel i meter runt en punkt (x,y = förskjutning i meter)
const K = 111320 * Math.cos((57.7 * Math.PI) / 180);
function rect(x, y, w, h) {
  const lon = 11.97 + x / K; const lat = 57.7 + y / 111320;
  const dl = w / K; const dh = h / 111320;
  return { type: 'Polygon', coordinates: [[[lon, lat], [lon + dl, lat], [lon + dl, lat + dh], [lon, lat + dh], [lon, lat]]] };
}
function item(id, x, y, extra = {}) {
  const geom = rect(x, y, 30, 30);
  const [[lon0, lat0], , [lon1, lat1]] = geom.coordinates[0];
  return { id, source: 'osm', name: 'Parkering', kind: 'Parkering', fee: 'unknown', access: 'public', lat: (lat0 + lat1) / 2, lon: (lon0 + lon1) / 2, geom, ...extra };
}

test('merge: bitar av samma namngivna p-hus blir en', () => {
  const parts = [0, 32, 64].map((x, i) => item(`osm-way-${i}`, x, 0, { name: 'P-hus Nordstan', kind: 'Parkeringshus', fee: 'paid', capacity: 2700 }));
  const out = mergeParts(parts);
  assert.equal(out.length, 1);
  assert.equal(out[0].name, 'P-hus Nordstan');
  assert.equal(out[0].parts, 3);
  assert.equal(out[0].capacity, 2700); // samma tal på varje bit = totalen, inte 8100
  // en sammanhängande kontur runt hela huset, inte en kant per bit
  assert.equal(out[0].geom.type, 'Polygon');
  assert.equal(out[0].geom.coordinates.length, 1, 'inga hål');
});

test('merge: separata markytor med samma namn behåller sina egna konturer', async () => {
  const { unionGeom } = await import('../merge.js');
  const sq = (x) => [[[x, 0], [x + 0.0002, 0], [x + 0.0002, 0.0002], [x, 0.0002], [x, 0]]];
  assert.equal(unionGeom([sq(0), sq(0.001)], false).type, 'MultiPolygon', '60 m isär = två ytor');
  assert.equal(unionGeom([sq(0), sq(0.0002)], false).type, 'Polygon', 'kant i kant = en yta');
  assert.equal(unionGeom([sq(0), sq(0.00022)], true).type, 'Polygon', 'husdelar 1 m isär växer ihop');
  assert.equal(unionGeom([sq(0)], true).type, 'Polygon');
});

test('merge: olika kapacitet per bit summeras, namnlös bit i huset slukas', () => {
  const out = mergeParts([
    item('a', 0, 0, { name: 'Garaget', kind: 'Garage', capacity: 100, fee: 'paid' }),
    item('b', 31, 0, { name: 'Garaget', kind: 'Garage', capacity: 50 }),
    item('c', 5, 5, { fee: 'paid' }), // namnlös yta inuti
  ]);
  assert.equal(out.length, 1);
  assert.equal(out[0].capacity, 150);
  assert.equal(out[0].fee, 'paid');
  assert.equal(out[0].name, 'Garaget');
});

test('merge: vanliga markparkeringar och olika namn hålls isär', () => {
  assert.equal(mergeParts([item('a', 0, 0), item('b', 30.5, 0)]).length, 2);
  assert.equal(mergeParts([
    item('a', 0, 0, { name: 'P-hus A', kind: 'Parkeringshus' }),
    item('b', 31, 0, { name: 'P-hus B', kind: 'Parkeringshus' }),
  ]).length, 2);
  // samma operatörsnamn på två gatuparkeringar = olika platser
  assert.equal(mergeParts([
    item('a', 0, 0, { name: 'Parkster', operator: 'Parkster', kind: 'Gatuparkering' }),
    item('b', 35, 0, { name: 'Parkster', operator: 'Parkster', kind: 'Gatuparkering' }),
  ]).length, 2);
  // avgift mot gratis = olika
  assert.equal(mergeParts([
    item('a', 0, 0, { name: 'Huset', kind: 'Parkeringshus', fee: 'paid' }),
    item('b', 31, 0, { name: 'Huset', kind: 'Parkeringshus', fee: 'free' }),
  ]).length, 2);
});

test('merge: namnlösa husbitar som nuddar slås ihop, långt isär gör de inte', () => {
  const h = { name: 'Parkeringshus', kind: 'Parkeringshus' };
  assert.equal(mergeParts([item('a', 0, 0, h), item('b', 31, 0, h)]).length, 1);
  assert.equal(mergeParts([item('a', 0, 0, h), item('b', 60, 0, h)]).length, 2);
  assert.ok(gapM(rect(0, 0, 30, 30), rect(60, 0, 30, 30)) > 25);
});

test('merge: en smal del av själva ytan klipps inte bort (bara skåror utanför ytan stängs)', async () => {
  const { closeSlits } = await import('../merge.js');
  // L-form med en 3 m bred och 40 m lång arm – armen är en del av ytan och ska vara kvar
  const m = 1 / 111320; const kx = 1 / (111320 * Math.cos((57.7 * Math.PI) / 180));
  const ring = [[0, 57.7], [40 * kx, 57.7], [40 * kx, 57.7 + 3 * m], [3 * kx, 57.7 + 3 * m], [3 * kx, 57.7 + 30 * m], [0, 57.7 + 30 * m], [0, 57.7]];
  assert.equal(closeSlits(ring).length, ring.length);
});
