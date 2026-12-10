import { test } from 'node:test';
import assert from 'node:assert/strict';
import { splitBbox, overpassError, buildOsm, BBOX } from '../scripts/build-osm.mjs';

test('osm: regionen delas i 9 rutor som täcker allt', () => {
  const boxes = splitBbox();
  assert.equal(boxes.length, 9);
  assert.equal(Math.min(...boxes.map((b) => b.south)), BBOX.south);
  assert.equal(Math.max(...boxes.map((b) => b.north)), BBOX.north);
  assert.equal(Math.min(...boxes.map((b) => b.west)), BBOX.west);
  assert.equal(Math.max(...boxes.map((b) => b.east)), BBOX.east);
});

test('osm: felsvar från Overpass blir läsbara', () => {
  const xml = '<?xml version="1.0"?><osm><remark> runtime error: Query timed out in "query" at line 1 after 181 seconds. </remark></osm>';
  assert.match(overpassError(200, xml), /HTTP 200 – runtime error: Query timed out/);
  assert.match(overpassError(429, '<html><title>429 Too Many Requests</title></html>'), /429 Too Many Requests/);
});

test('osm: rutor slås ihop och dubbletter tas bort', async () => {
  const el = (id, lon) => ({ type: 'way', id, tags: { amenity: 'parking', name: `P${id}` }, geometry: [{ lat: 57.7, lon }, { lat: 57.7, lon: lon + 0.001 }, { lat: 57.701, lon: lon + 0.001 }, { lat: 57.7, lon }] });
  let n = 0;
  const fetchImpl = async () => {
    n++;
    const elements = n === 1 ? [el(1, 11.9), el(2, 11.95)] : [el(2, 11.95), el(3, 12.0)];
    return { ok: true, status: 200, text: async () => JSON.stringify({ elements }) };
  };
  const snap = await buildOsm({ fetchImpl, boxes: splitBbox(BBOX, 1, 2), log: () => {} });
  assert.equal(snap.items.length, 3);
});
