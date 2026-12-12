import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseToken, verifyLicense, newLicense, slug, allowed, OFFLINE_GRACE_MS } from '../license.js';

const serve = (files) => async (url) => {
  const id = /licenses\/([^/?]+)\.json/.exec(url)?.[1];
  if (!(id in files)) return { ok: false, status: 404, json: async () => ({}) };
  return { ok: true, status: 200, json: async () => files[id] };
};

test('Licens: kod tolkas, även från en hel länk', () => {
  assert.equal(parseToken('rorfirman-ab12.' + 'a'.repeat(32)).id, 'rorfirman-ab12');
  assert.equal(parseToken('https://x.github.io/parkera/?licens=abc-1.' + 'B'.repeat(30) + '&x=1').id, 'abc-1');
  assert.equal(parseToken('../hack.' + 'a'.repeat(32)), null, 'inga sökvägar i id');
  assert.equal(parseToken('abc.<script>'), null);
  assert.equal(slug('Rörfirman i Mölndal AB'), 'rorfirman-i-molndal-ab');
});

test('Licens: ny licens fungerar, fel kod och avstängd gör det inte', async () => {
  const lic = await newLicense({ company: 'Testbolaget AB', now: new Date('2026-12-06') });
  assert.ok(!JSON.stringify(lic.record).includes(lic.token.split('.')[1]), 'hemligheten sparas aldrig i filen');
  const files = { [lic.id]: lic.record };
  assert.equal((await verifyLicense({ token: lic.token, fetchImpl: serve(files) })).state, 'ok');
  assert.equal((await verifyLicense({ token: `${lic.id}.${'x'.repeat(32)}`, fetchImpl: serve(files) })).state, 'invalid');
  assert.equal((await verifyLicense({ token: lic.token, fetchImpl: serve({}) })).state, 'revoked', 'borttagen fil = avstängd');
  assert.equal((await verifyLicense({ token: lic.token, fetchImpl: serve({ [lic.id]: { ...lic.record, active: false } }) })).state, 'revoked');
  assert.equal((await verifyLicense({ token: '', fetchImpl: serve(files) })).state, 'none');
});

test('Licens: slutdatum gäller hela dagen', async () => {
  const lic = await newLicense({ company: 'X', expires: '2026-12-31' });
  const f = serve({ [lic.id]: lic.record });
  assert.equal((await verifyLicense({ token: lic.token, fetchImpl: f, now: Date.parse('2026-12-31T20:00:00+01:00') })).state, 'ok');
  assert.equal((await verifyLicense({ token: lic.token, fetchImpl: f, now: Date.parse('2027-01-01T08:00:00+01:00') })).state, 'expired');
});

test('Licens: utan nät släpps man in max 7 dagar efter senaste godkända koll', async () => {
  const lic = await newLicense({ company: 'X' });
  const down = async () => { throw new Error('offline'); };
  const now = Date.now();
  const recent = { at: now - 3600e3, id: lic.id, company: 'X' };
  assert.ok(allowed((await verifyLicense({ token: lic.token, fetchImpl: down, lastOk: recent, now })).state));
  const old = { ...recent, at: now - OFFLINE_GRACE_MS - 1 };
  assert.ok(!allowed((await verifyLicense({ token: lic.token, fetchImpl: down, lastOk: old, now })).state));
  assert.ok(!allowed((await verifyLicense({ token: lic.token, fetchImpl: down, lastOk: { ...recent, id: 'annan' }, now })).state), 'annan licens räknas inte');
});

test('Licens: koder innehåller bara bokstäver och siffror (kan inte kapas i länkar)', async () => {
  for (let i = 0; i < 50; i++) {
    const lic = await newLicense({ company: 'Ett Företag AB' });
    assert.match(lic.token, /^[a-z0-9-]+\.[A-Za-z0-9]{32}$/);
    assert.match(lic.id, /[a-z0-9]$/);
  }
});

test('Licens: företagsnamnet syns varken i filen, id:t eller utan rätt kod', async () => {
  const lic = await newLicense({ company: 'Hemliga Rör AB', now: new Date('2026-12-12') });
  const file = JSON.stringify(lic.record);
  assert.ok(!/hemliga|rör/i.test(file), 'inget namn i klartext');
  assert.ok(!/hemliga|ror/i.test(lic.id), 'id:t är slumpat');
  assert.match(lic.id, /^k-[a-z0-9]{10}$/);
  const r = await verifyLicense({ token: lic.token, fetchImpl: serve({ [lic.id]: lic.record }) });
  assert.equal(r.company, 'Hemliga Rör AB', 'kunden med länken ser sitt namn');
  const { decryptName } = await import('../license.js');
  assert.equal(await decryptName('x'.repeat(32), lic.record.nameEnc), '', 'fel kod ger inget namn');
  const old = await verifyLicense({ token: lic.token, fetchImpl: serve({ [lic.id]: { hash: lic.record.hash, company: 'Gammal AB' } }) });
  assert.equal(old.company, 'Gammal AB', 'äldre filer med namn i klartext fungerar');
});
