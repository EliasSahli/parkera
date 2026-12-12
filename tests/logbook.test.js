import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  newEntry, addEntry, findRecent, markPaid, updateEntry, removeEntry, needsPayment, inRange, totalsByClient,
  toCsv, toIcs, tripStep, unpaidReminder, addFavorite, removeFavorite, renameFavorite, findFavorite, matchFavorites,
} from '../logbook.js';

const nordstan = { id: 'cur-p-hus-nordstan', name: 'P-hus Nordstan', lat: 57.7097, lon: 11.9685, fee: 'paid', payCode: '', eval: { ok: true, cost: 60, approx: false } };
const now = new Date('2026-12-14T09:58:00+01:00');

test('Logg: ny rad vid Kör, betald vid Betala på samma plats', () => {
  let log = addEntry([], newEntry(nordstan, { now, start: now, durMin: 120, client: 'Kund AB', dest: 'Götgatan 1' }));
  assert.equal(log.length, 1);
  assert.equal(log[0].cost, 60);
  assert.equal(log[0].paid, false);
  const hit = findRecent(log, nordstan.id, new Date(now.getTime() + 20 * 60000));
  assert.ok(hit);
  log = markPaid(log, hit.id, new Date(now.getTime() + 20 * 60000));
  assert.equal(log[0].paid, true);
  assert.equal(findRecent(log, nordstan.id, new Date(now.getTime() + 13 * 3600e3)), null, 'gammal rad räknas inte');
  assert.equal(findRecent(log, 'annan', now), null);
});

test('Logg: ändra kund och kostnad, ta bort, max 500 rader', () => {
  let log = addEntry([], newEntry(nordstan, { now }));
  const id = log[0].id;
  log = updateEntry(log, id, { client: '  Rörjobb 12  ', cost: '45', hack: 'x' });
  assert.equal(log[0].client, '  Rörjobb 12  '.slice(0, 80));
  assert.equal(log[0].cost, 45);
  assert.equal(log[0].hack, undefined);
  log = updateEntry(log, id, { cost: '' });
  assert.equal(log[0].cost, null);
  assert.equal(removeEntry(log, id).length, 0);
  let big = [];
  for (let i = 0; i < 520; i++) big = addEntry(big, newEntry(nordstan, { now }));
  assert.equal(big.length, 500);
});

test('Logg: betalning behövs bara för avgiftsplatser som inte är gratis just då', () => {
  assert.equal(needsPayment(newEntry(nordstan, { now })), true);
  assert.equal(needsPayment(newEntry({ ...nordstan, eval: { ok: true, cost: 0 } }, { now })), false);
  assert.equal(needsPayment(newEntry({ ...nordstan, fee: 'free' }, { now })), false);
  assert.equal(needsPayment(newEntry({ ...nordstan, eval: undefined }, { now })), true, 'okänt pris: påminn ändå');
});

test('Logg: period och summa per kund', () => {
  const a = newEntry(nordstan, { now, start: '2026-12-01T10:00', client: 'A' });
  const b = newEntry({ ...nordstan, eval: { cost: 20 } }, { now, start: '2026-12-10T10:00', client: 'A' });
  const c = newEntry({ ...nordstan, eval: {} }, { now, start: '2026-11-20T10:00', client: 'B' });
  const log = [a, b, c];
  assert.equal(inRange(log, '2026-12-01', '2027-01-01').length, 2);
  const t = totalsByClient(log);
  assert.deepEqual(t.map((x) => [x.client, x.count, x.cost, x.unknown]), [['A', 2, 80, 0], ['B', 1, 0, 1]]);
});

test('Export: CSV med semikolon, BOM och citat där det behövs', () => {
  const e = newEntry(nordstan, { now, start: new Date('2026-12-14T09:58:00+01:00'), durMin: 90, client: 'Kund; "Bygg" AB' });
  const csv = toCsv([e]);
  assert.ok(csv.startsWith('﻿Datum;Start;Slut'));
  const row = csv.split('\r\n')[1];
  assert.match(row, /^2026-12-14;09:58;11:28;90;"Kund; ""Bygg"" AB";P-hus Nordstan;;60;;nej;/);
  assert.ok(row.includes('57,7097'));
});

test('Kalender: händelse när parkeringen går ut, larm 10 min före', () => {
  const ics = toIcs({ name: 'Vasagatan, Göteborg', start: '2026-12-14T09:00:00Z', durMin: 120, payCode: '4115', lat: 57.7, lon: 11.97, now: new Date('2026-12-14T09:00:00Z') });
  assert.match(ics, /BEGIN:VCALENDAR\r\n/);
  assert.match(ics, /DTEND:20261214T110000Z/);
  assert.match(ics, /TRIGGER:-PT15M/);
  assert.match(ics, /SUMMARY:Parkeringen går ut: Vasagatan\\, Göteborg/);
  assert.match(ics, /Zonkod 4115/);
  assert.ok(ics.endsWith('END:VCALENDAR\r\n'));
});

test('Glömt betala: framme och sedan iväg utan att betala ger påminnelse', () => {
  let trip = { ...newEntry(nordstan, { now }), state: 'driving' };
  const at = (m) => new Date(now.getTime() + m * 60000);
  const off = (meters) => ({ lat: nordstan.lat + meters / 111320, lon: nordstan.lon, accuracy: 20 });
  trip = tripStep(trip, off(2000), at(5));
  assert.equal(trip.state, 'driving');
  trip = tripStep(trip, off(500), at(10));
  assert.equal(trip.state, 'driving');
  trip = tripStep(trip, off(40), at(15));
  assert.equal(trip.state, 'arrived');
  trip = tripStep(trip, off(100), at(17));
  assert.equal(trip.state, 'arrived', 'går runt bilen: ingen påminnelse');
  trip = tripStep(trip, off(300, 'x'), at(20));
  assert.equal(trip.state, 'remind');
});

test('Glömt betala: ingen påminnelse om man betalat, dålig GPS eller gammal resa', () => {
  const base = { ...newEntry(nordstan, { now }), state: 'arrived' };
  const far = { lat: nordstan.lat + 0.01, lon: nordstan.lon, accuracy: 20 };
  assert.equal(tripStep({ ...base, paid: true }, far, now).state, 'done');
  assert.equal(tripStep(base, { ...far, accuracy: 500 }, now).state, 'arrived', 'osäker position ignoreras');
  assert.equal(tripStep(base, far, new Date(now.getTime() + 7 * 3600e3)).state, 'done');
});

test('Glömt betala: banner när appen öppnas igen', () => {
  const e = newEntry(nordstan, { now });
  assert.equal(unpaidReminder([e], new Date(now.getTime() + 2 * 60000)), null, 'inte direkt efter Kör');
  assert.equal(unpaidReminder([e], new Date(now.getTime() + 40 * 60000))?.id, e.id);
  assert.equal(unpaidReminder([{ ...e, paid: true }], new Date(now.getTime() + 40 * 60000)), null);
  assert.equal(unpaidReminder([{ ...e, reminded: true }], new Date(now.getTime() + 40 * 60000)), null);
  assert.equal(unpaidReminder([e], new Date(now.getTime() + 7 * 3600e3)), null);
  assert.equal(unpaidReminder([newEntry({ ...nordstan, fee: 'free' }, { now })], new Date(now.getTime() + 40 * 60000)), null);
});

test('Sparade kundadresser: spara, döp om, sök, ta bort, inga dubbletter', () => {
  const d = { label: 'Götgatan 10, Göteborg', lat: 57.7091, lon: 11.9688 };
  let favs = addFavorite([], d);
  favs = addFavorite(favs, d, 'Kund: Nordstan');
  assert.equal(favs.length, 1);
  assert.equal(favs[0].name, 'Kund: Nordstan');
  favs = renameFavorite(favs, d.lat, d.lon, 'Rörjobb Nordstan');
  assert.equal(findFavorite(favs, d.lat, d.lon).name, 'Rörjobb Nordstan');
  assert.equal(matchFavorites(favs, 'rörj').length, 1);
  assert.equal(matchFavorites(favs, 'götgatan').length, 1);
  assert.equal(matchFavorites(favs, 'xyz').length, 0);
  assert.equal(matchFavorites(favs, '').length, 1);
  assert.equal(removeFavorite(favs, d.lat, d.lon).length, 0);
  assert.equal(addFavorite([], { label: 'Utan namn', lat: 1, lon: 2 }).at(0).name, 'Utan namn');
});
