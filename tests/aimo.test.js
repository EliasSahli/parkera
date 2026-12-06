import { test } from 'node:test';
import assert from 'node:assert/strict';
import { aimoTariff, parseFacility, facilityLinks, buildAimo } from '../scripts/build-aimo.mjs';
import { evaluate } from '../rules.js';

const block = (s) => `Göteborg\nAimo Park Botaniska\nCarl Skottsbergs gata 22 View in maps\nShort term prices\nShort term prices\n${s}\nService fee may apply\nServices\nMobile payment`;

test('Aimo: riktiga prisformat blir regler', () => {
  let t = aimoTariff(block('Zone code 7749 Aimo Park Botaniska\nEvery day 08-22:\n1 h - 10 SEK\nOther time:\n1 h - 3 SEK'));
  assert.equal(t.zone, '7749');
  assert.equal(t.price, '10 kr/tim alla dagar 08-22. Övrig tid: 3 kr/tim.');
  assert.equal(evaluate({ fee: 'paid', price: t.price }, new Date('2026-12-08T10:00:00+01:00'), 120).cost, 20);
  t = aimoTariff(block('Zone code 7759 Aimo Park Elisedal, uteparkering\nEvery day 08-18:\nFor every started 30 min - 12 SEK\nOther time:\n1 h - 5 SEK'));
  assert.equal(t.price, '12 kr/30 min alla dagar 08-18. Övrig tid: 5 kr/tim.');
  assert.equal(evaluate({ fee: 'paid', price: t.price }, new Date('2026-12-08T10:00:00+01:00'), 60).cost, 24);
  t = aimoTariff(block('Zone code 7001 Gamlestadsvägen 14\nEvery day 00-24:\n1 h - 6 SEK\n24 h - 48 SEK'));
  assert.equal(t.price, '6 kr/tim alla dagar 00-24. Maxpris 48 kr/dygn.');
  assert.equal(evaluate({ fee: 'paid', price: t.price }, new Date('2026-12-08T08:00:00+01:00'), 600).cost, 48);
  t = aimoTariff(block('Zone code 7803 Backaplan Handelsparkering\nEvery day 06-23:\nFree parking 2 h with a digital ticket\nThereafter 1 h - 20 SEK'));
  assert.equal(t.freeFirst, '2 tim');
  assert.equal(t.price, '20 kr/tim alla dagar 06-23.');
  t = aimoTariff(block('Zone code 7100 X\nMon-Fri 07-18:\n1 h - 25 SEK\nOther time:\n1 h - 10 SEK'));
  assert.equal(t.price, '25 kr/tim mån-fre 07-18. Övrig tid: 10 kr/tim.');
  assert.equal(evaluate({ fee: 'paid', price: t.price }, new Date('2026-12-12T10:00:00+01:00'), 60).cost, 10, 'lördag = övrig tid');
});

test('Aimo: sida och länkar', async () => {
  const html = `<h1>Aimo Park Botaniska</h1><p>Aimo Park Botaniska</p><p>Carl Skottsbergs gata 22 <a href="https://www.google.com/maps/dir/?api=1&amp;destination=57.682449,11.94977">View in maps</a></p>
    <h2>Short term prices</h2><ul><li>Zone code 7749 Aimo Park Botaniska</li><li>Every day 08-22:</li><li>1 h - 10 SEK</li><li>Other time:</li><li>1 h - 3 SEK</li><li>Service fee may apply</li></ul><p>Number of spaces: 44</p>`;
  const f = parseFacility(html, '/en/cities/goteborg/aimo-park-botaniska');
  assert.equal(f.payCode, '7749');
  assert.equal(f.lat, 57.68245);
  assert.equal(f.capacity, 44);
  assert.equal(f.id, 'aimo-goteborg-aimo-park-botaniska');
  assert.equal(f.operator, 'Aimo Park');
  const city = '<a href="https://www.aimopark.se/en/cities/goteborg/p-hus-kanold/">K</a><a href="/en/cities/goteborg/backaplan">B</a><a href="/en/cities/stockholm/x/">S</a>';
  assert.deepEqual(facilityLinks(city, 'goteborg'), ['/en/cities/goteborg/p-hus-kanold', '/en/cities/goteborg/backaplan']);
  const season = html.replace(/<h2>Short term prices[\s\S]*<\/ul>/, '<h2>Season ticket prices</h2>');
  const pages = { 'https://www.aimopark.se/en/cities/goteborg/': city, 'https://www.aimopark.se/en/cities/goteborg/p-hus-kanold/': season, 'https://www.aimopark.se/en/cities/goteborg/backaplan/': html };
  const out = await buildAimo({ pause: 0, cities: ['goteborg'], fetchImpl: async (u) => (pages[u] ? { ok: true, status: 200, text: async () => pages[u] } : { ok: false, status: 404 }) });
  assert.equal(out.count, 1, 'bara månadskort -> tas inte med');
});

test('Aimo: svenska rader, 12-timmarspris, dubbletter och å/ä/ö', async () => {
  const { htmlToText } = await import('../scripts/build-apcoa.mjs');
  assert.equal(htmlToText('Burg&#xE5;rden Sm&#229;landsgatan'), 'Burgården Smålandsgatan');
  let t = aimoTariff(block('Zone code 7694 Nya Älvegårdsvägen 2\nAlla dagar 00-24:\nFri parkering 1 h med digital biljett\nDärefter per påbörjad timme - 3 kr\nServiceavgift kan tillkomma'));
  assert.equal(t.price, '3 kr/tim alla dagar 00-24.');
  assert.equal(t.freeFirst, '1 tim');
  t = aimoTariff(block('Zone code 7575 P-hus Burgården\nEvery day 00-24:\n1 h - 32 SEK\n12 h - 195 SEK'));
  assert.equal(t.price, '32 kr/tim alla dagar 00-24. Maxpris 195 kr/dygn.');
  assert.equal(evaluate({ fee: 'paid', price: t.price }, new Date('2026-12-08T08:00:00+01:00'), 480).cost, 195);
  t = aimoTariff(block('Zone code 7592 Kruthusgatan\nEvery day 00-24:\n1 h - 15 SEK\nShort term prices\nZone code 7592 Kruthusgatan\nEvery day 00-24:\n1 h - 15 SEK'));
  assert.equal(t.price, '15 kr/tim alla dagar 00-24.');
  t = aimoTariff(block('Zone code 7100 X\nMån-fre 07-18:\n1 tim - 25 kr\nÖvrig tid:\n1 tim - 10 kr'));
  assert.equal(t.price, '25 kr/tim mån-fre 07-18. Övrig tid: 10 kr/tim.');
});
