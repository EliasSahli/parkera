import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addressFirst } from '../sources.js';

test('sökförslag: "Götgatan 10" visar adressen före företag på adressen', () => {
  const list = [
    { title: 'Café Husaren', isAddress: false },
    { title: 'Götgatan 10', isAddress: true },
    { title: 'Götgatan 100', isAddress: true },
  ];
  assert.deepEqual(addressFirst('Götgatan 10', list).map((s) => s.title), ['Götgatan 10', 'Café Husaren', 'Götgatan 100']);
  // Utan husnummer behålls Photons ordning
  assert.deepEqual(addressFirst('Götgatan', list), list);
  assert.deepEqual(addressFirst('Nordstan', list), list);
});

import { borrowShapes } from '../core.js';
test('Allum: OSM-ytor som hör till anläggningen visas inte som gratis bredvid', () => {
  const sq = (x, y) => ({ type: 'Polygon', coordinates: [[[x, y], [x + 0.001, y], [x + 0.001, y + 0.001], [x, y + 0.001], [x, y]]] });
  const osm1 = { id: 'osm-way-314185997', source: 'osm', name: 'Allum', fee: 'free', lat: 57.7374, lon: 12.1059, geom: sq(12.1054, 57.7369) };
  const osm2 = { id: 'osm-way-27881541', source: 'osm', name: 'Parkeringshus', fee: 'free', lat: 57.7386, lon: 12.1043, geom: sq(12.1038, 57.7381) };
  const other = { id: 'osm-way-1', source: 'osm', name: 'Annan', fee: 'free', lat: 57.75, lon: 12.2, geom: sq(12.2, 57.75) };
  const cur = { id: 'cur-allum', source: 'curated', name: 'Allum', fee: 'paid', lat: 57.7377, lon: 12.1058, sameAs: ['osm-way-314185997', 'osm-way-27881541'] };
  const out = borrowShapes([osm1, osm2, other, cur]);
  assert.deepEqual(out.map((p) => p.id).sort(), ['cur-allum', 'osm-way-1']);
  assert.ok(out.find((p) => p.id === 'cur-allum').geom, 'formen lånas från OSM');
});

import { demoStatus, fmtLeft, DEMO_MS } from '../license.js';
test('demoläge: ett dygn per telefon, sedan låst', () => {
  const t0 = Date.parse('2026-12-14T10:00:00+01:00');
  assert.equal(demoStatus(null, t0), null);
  assert.equal(demoStatus(t0, t0 + 3600e3).state, 'demo');
  assert.equal(fmtLeft(demoStatus(t0, t0 + 3600e3).leftMs), '23 tim kvar');
  assert.equal(fmtLeft(5 * 60e3), '5 min kvar');
  assert.equal(demoStatus(t0, t0 + DEMO_MS + 1).state, 'demo-over');
});
