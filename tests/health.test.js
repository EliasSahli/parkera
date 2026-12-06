import { test } from 'node:test';
import assert from 'node:assert/strict';
import { judge, measure } from '../scripts/health.mjs';

test('Hälsokoll: ras, försvunnen källa och gammal data upptäcks', () => {
  const today = Date.parse('2026-12-07T03:00:00Z');
  const g = '2026-12-07T02:30:00Z';
  assert.equal(judge({ count: 3500 }, { count: 3400, generated: g }, { maxAgeDays: 2, today }), 'ok');
  assert.equal(judge({ count: 3500 }, { count: 900, generated: g }, { today }), 'ras');
  assert.equal(judge({ count: 144 }, null, { today }), 'saknas');
  assert.equal(judge({ count: 10 }, { count: 2, generated: g }, { today }), 'ok', 'små källor larmar inte för brus');
  assert.equal(judge({ count: 150 }, { count: 150, generated: '2026-11-20T00:00:00Z' }, { maxAgeDays: 9, today }), 'gammal');
  assert.equal(judge(null, { count: 5, generated: g }, { today }), 'ok', 'ny källa');
});

test('Hälsokoll: räknar platser i rutor och filer', () => {
  assert.equal(measure('tiles', JSON.stringify({ generated: 'x', cells: { a: 3, b: 4 } })).count, 7);
  assert.equal(measure('file', JSON.stringify({ generated: 'x', count: 75, items: [] })).count, 75);
  assert.equal(measure('file', 'inte json'), null);
});
