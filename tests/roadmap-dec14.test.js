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
