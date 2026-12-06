import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clusterPins, clusterClass } from '../cluster.js';

test('Grupper: täta nålar slås ihop, glesa och förslag får vara ifred', () => {
  const pins = [
    { id: 'a', x: 100, y: 100, cls: 'paid' },
    { id: 'b', x: 110, y: 105, cls: 'free' },
    { id: 'c', x: 95, y: 120, cls: 'nofit' },
    { id: 'd', x: 400, y: 400, cls: 'paid' },
    { id: 'f', x: 102, y: 101, cls: 'paid', focus: true },
  ];
  const g = clusterPins(pins, 40);
  const big = g.find((x) => !x.single);
  assert.deepEqual(big.ids.sort(), ['a', 'b', 'c']);
  assert.equal(big.cls, 'free');
  assert.ok(g.some((x) => x.single && x.ids[0] === 'd'));
  assert.ok(g.some((x) => x.single && x.ids[0] === 'f'), 'förslaget visas alltid själv');
  assert.equal(g.reduce((s, x) => s + x.ids.length, 0), pins.length, 'ingen nål försvinner');
});

test('Grupper: färg efter bästa plats i gruppen', () => {
  assert.equal(clusterClass([{ cls: 'nofit' }, { cls: 'paid' }]), 'paid');
  assert.equal(clusterClass([{ cls: 'nofit' }]), 'nofit');
});
