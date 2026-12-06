import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../worker/stats.js';

function kv() {
  const m = new Map();
  return {
    m,
    get: async (k) => m.get(k) ?? null,
    put: async (k, v) => { m.set(k, v); },
    list: async ({ prefix }) => ({ keys: [...m.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name })), list_complete: true }),
  };
}
const ORIGIN = 'https://eliassahli.github.io';
const post = (body, origin = ORIGIN) => new Request('https://s.workers.dev/e', { method: 'POST', headers: { Origin: origin }, body: JSON.stringify(body) });

test('Statistik: räknar per företag och händelse, sparar inget annat', async () => {
  const env = { STATS: kv(), STATS_KEY: 'hemlig-nyckel-1234567890' };
  for (const e of ['open', 'search', 'search', 'go']) assert.equal((await worker.fetch(post({ l: 'rorfirman-ab12', e, v: '1.4.0', lat: 57.7 }), env)).status, 204);
  assert.equal((await worker.fetch(post({ l: '../x', e: 'search' }), env)).status, 400, 'ogiltigt id');
  assert.equal((await worker.fetch(post({ l: 'rorfirman-ab12', e: 'hack' }), env)).status, 400, 'okänd händelse');
  assert.equal((await worker.fetch(post({ l: 'rorfirman-ab12', e: 'search' }, 'https://evil.example'), env)).status, 403);
  const stored = JSON.stringify([...env.STATS.m]);
  assert.ok(!/57\.7|1\.4\.0/.test(stored), 'position och version sparas inte');
  const no = await worker.fetch(new Request('https://s.workers.dev/stats'), env);
  assert.equal(no.status, 401);
  const res = await worker.fetch(new Request('https://s.workers.dev/stats', { headers: { Authorization: 'Bearer hemlig-nyckel-1234567890' } }), env);
  const d = await res.json();
  assert.deepEqual({ ...d.byLicense['rorfirman-ab12'], last: undefined }, { open: 1, search: 2, go: 1, pay: 0, activeDays: 1, last: undefined });
});
