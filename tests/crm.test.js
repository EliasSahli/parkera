import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deriveKey, encryptJson, decryptJson, newSalt, codeProblem } from '../vault.js';
import {
  emptyCrm, addCustomer, addPayment, removePayment, updateCustomer, summary, totalPaid, lastPayment,
  sortedCustomers, websiteUrl, seedFirstLeads, FIRST_LEADS,
} from '../crm.js';

test('Valv: rätt kod låser upp, fel kod gör det inte, inget läcker i klartext', async () => {
  const salt = newSalt();
  const key = await deriveKey('Parkera-hemlig-2026!', salt, 1000);
  const crm = emptyCrm();
  crm.github.token = 'github_pat_HEMLIG';
  addCustomer(crm, { company: 'Rörfirman AB', email: 'info@ror.se' });
  const box = await encryptJson(key, salt, crm, 1000);
  const text = JSON.stringify(box);
  for (const s of ['Rörfirman', 'info@ror.se', 'github_pat_HEMLIG']) assert.ok(!text.includes(s), `${s} syns i den krypterade filen`);
  assert.equal((await decryptJson(key, box)).customers[0].company, 'Rörfirman AB');
  const wrong = await deriveKey('fel-kod-123456', salt, 1000);
  await assert.rejects(decryptJson(wrong, box));
  const tampered = { ...box, ct: box.ct.slice(0, -4) + (box.ct.endsWith('AAAA') ? 'BBBB' : 'AAAA') };
  await assert.rejects(decryptJson(key, tampered), 'ändrad fil upptäcks');
});

test('Valv: svaga koder nekas', () => {
  assert.ok(codeProblem('kort1'));
  assert.ok(codeProblem('aaaaaaaaaaaaaa'));
  assert.ok(codeProblem('bokstaverbaraaa'));
  assert.ok(codeProblem('123456789012345'));
  assert.equal(codeProblem('Partille-Parkera-77'), null);
});

test('Kundregister: betalningar, summering och loggbok', () => {
  const crm = emptyCrm();
  const a = addCustomer(crm, { company: 'Elfirman', status: 'active', price: 299 });
  const b = addCustomer(crm, { company: 'Städbolaget', status: 'trial' });
  addCustomer(crm, { company: 'Låssmeden' });
  addPayment(crm, a.id, { amount: '299', date: '2026-12-01', note: 'Faktura 1' });
  addPayment(crm, a.id, { amount: '149,50', date: '2026-11-01' });
  assert.equal(addPayment(crm, a.id, { amount: '-5' }), null, 'negativa belopp nekas');
  assert.equal(totalPaid(a), 448.5);
  assert.equal(lastPayment(a).date, '2026-12-01');
  const s = summary(crm, new Date('2026-12-15'));
  assert.equal(s.activeCount, 2);
  assert.equal(s.leadCount, 1);
  assert.equal(s.thisMonth, 299);
  assert.equal(s.mrr, 299);
  assert.deepEqual(sortedCustomers(crm, 'active').map((c) => c.company), ['Elfirman', 'Städbolaget']);
  updateCustomer(crm, b.id, { status: 'paused' });
  assert.ok(crm.log.some((e) => /Provperiod → Pausad/.test(e.text)));
  assert.ok(removePayment(crm, a.id, a.payments[1].id));
  assert.equal(totalPaid(a), 299);
  assert.ok(crm.log.filter((e) => e.type === 'payment').length >= 3);
});

test('Kundregister: hemsidor blir säkra länkar, de första företagen läggs in', () => {
  assert.equal(websiteUrl('vvsgroup.se'), 'https://vvsgroup.se/');
  assert.equal(websiteUrl('javascript:alert(1)'), null);
  assert.equal(websiteUrl(''), null);
  const crm = emptyCrm();
  seedFirstLeads(crm);
  assert.equal(crm.customers.length, FIRST_LEADS.length);
  assert.ok(crm.customers.every((c) => c.status === 'lead' && c.email));
  assert.equal(crm.log.filter((e) => e.type === 'mail').length, FIRST_LEADS.length);
});
