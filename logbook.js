// Parkeringslogg, sparade kundadresser och betalningspåminnelser – allt sparas i telefonen.
// Ren logik utan DOM, så att den går att testa. app.js står för knappar och lagring.

const MAX_ENTRIES = 500;
const DAY = 24 * 3600 * 1000;

// ---------- Parkeringslogg ----------
// En rad skapas när föraren trycker Kör till en parkering. Trycker föraren Betala på samma plats
// inom 12 timmar markeras raden som betald (annars skapas en ny rad).
export function newEntry(place, { now = new Date(), start = now, durMin = 60, client = '', dest = '' } = {}) {
  return {
    id: `${now.getTime().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    at: now.toISOString(),
    start: new Date(start).toISOString(),
    durMin,
    placeId: place.id || '',
    name: String(place.name || 'Parkering').slice(0, 80),
    lat: Number(place.lat),
    lon: Number(place.lon),
    fee: place.fee || 'unknown',
    cost: Number.isFinite(place.eval?.cost) ? place.eval.cost : null,
    approx: Boolean(place.eval?.approx),
    payCode: place.payCode || '',
    client: String(client || '').slice(0, 80),
    dest: String(dest || '').slice(0, 120),
    paid: false,
    paidAt: null,
    reminded: false,
  };
}

export function addEntry(log, entry) {
  return [entry, ...(log || [])].slice(0, MAX_ENTRIES);
}

// Senaste raden för samma plats inom 12 h (Kör följt av Betala)
export function findRecent(log, placeId, now = new Date(), withinMs = 12 * 3600 * 1000) {
  return (log || []).find((e) => e.placeId && e.placeId === placeId && now - new Date(e.at) < withinMs) || null;
}

export function markPaid(log, id, now = new Date()) {
  return (log || []).map((e) => (e.id === id ? { ...e, paid: true, paidAt: now.toISOString() } : e));
}

export function updateEntry(log, id, patch) {
  const allowed = {};
  if ('client' in patch) allowed.client = String(patch.client || '').slice(0, 80);
  if ('paid' in patch) { allowed.paid = Boolean(patch.paid); allowed.paidAt = patch.paid ? (patch.paidAt || new Date().toISOString()) : null; }
  if ('cost' in patch) allowed.cost = patch.cost === '' || patch.cost == null ? null : Math.max(0, Math.round(Number(patch.cost)));
  if ('reminded' in patch) allowed.reminded = Boolean(patch.reminded);
  return (log || []).map((e) => (e.id === id ? { ...e, ...allowed } : e));
}

export function removeEntry(log, id) {
  return (log || []).filter((e) => e.id !== id);
}

// Platser som kostar pengar (eller troligen gör det): bara då behövs betalningspåminnelse
export const needsPayment = (e) => e.fee === 'paid' && e.cost !== 0;

// Rader inom en period, för exporten
export function inRange(log, from, to) {
  const a = from ? new Date(from).getTime() : -Infinity;
  const b = to ? new Date(to).getTime() : Infinity;
  return (log || []).filter((e) => { const t = new Date(e.start).getTime(); return t >= a && t < b; });
}

// Summa per kund/jobb
export function totalsByClient(log) {
  const m = new Map();
  for (const e of log || []) {
    const k = e.client || '(utan kund)';
    const t = m.get(k) || { client: k, count: 0, cost: 0, unknown: 0 };
    t.count++;
    if (e.cost == null) t.unknown++; else t.cost += e.cost;
    m.set(k, t);
  }
  return [...m.values()].sort((a, b) => b.cost - a.cost || b.count - a.count);
}

// ---------- Export ----------
const pad = (n) => String(n).padStart(2, '0');
export const fmtDate = (d) => { d = new Date(d); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
export const fmtTime = (d) => { d = new Date(d); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };

// CSV för Excel/Numbers med svenska inställningar: semikolon, BOM för å/ä/ö, decimalkomma
export function toCsv(log) {
  const cell = (v) => {
    const s = v == null ? '' : String(v);
    return /[;"\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const head = ['Datum', 'Start', 'Slut', 'Minuter', 'Kund/jobb', 'Parkering', 'Zonkod', 'Uppskattad kostnad (kr)', 'Ungefärlig', 'Betald', 'Mål', 'Lat', 'Lon'];
  const rows = (log || []).map((e) => {
    const end = new Date(new Date(e.start).getTime() + e.durMin * 60000);
    return [fmtDate(e.start), fmtTime(e.start), fmtTime(end), e.durMin, e.client, e.name, e.payCode,
      e.cost == null ? '' : e.cost, e.approx ? 'ja' : '', e.paid ? 'ja' : (needsPayment(e) ? 'nej' : ''), e.dest,
      String(e.lat).replace('.', ','), String(e.lon).replace('.', ',')];
  });
  return '\ufeff' + [head, ...rows].map((r) => r.map(cell).join(';')).join('\r\n') + '\r\n';
}

// ---------- Kalenderpåminnelse (.ics) ----------
const icsDate = (d) => { d = new Date(d); return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`; };
const icsText = (s) => String(s || '').replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');

// Händelse när parkeringen går ut, med larm 10 min innan
export function toIcs({ name, start, durMin, payCode = '', lat, lon, alarmMin = 10, now = new Date() }) {
  const end = new Date(new Date(start).getTime() + durMin * 60000);
  const lines = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Parkera//SV', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH',
    'BEGIN:VEVENT',
    `UID:${end.getTime()}-${Math.random().toString(36).slice(2, 8)}@parkera`,
    `DTSTAMP:${icsDate(now)}`,
    `DTSTART:${icsDate(new Date(end.getTime() - 5 * 60000))}`,
    `DTEND:${icsDate(end)}`,
    `SUMMARY:${icsText(`Parkeringen går ut: ${name}`)}`,
    `DESCRIPTION:${icsText(`Parkeringstiden på ${name} går ut ${fmtTime(end)}.${payCode ? ` Zonkod ${payCode}.` : ''} Flytta bilen eller förläng i betalappen.`)}`,
    ...(Number.isFinite(lat) && Number.isFinite(lon) ? [`GEO:${lat.toFixed(5)};${lon.toFixed(5)}`, `LOCATION:${icsText(name)}`] : []),
    'BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${icsText(`Parkeringen går ut om ${alarmMin} min`)}`, `TRIGGER:-PT${alarmMin + 5}M`, 'END:VALARM',
    'END:VEVENT', 'END:VCALENDAR',
  ];
  return lines.join('\r\n') + '\r\n';
}

// ---------- Glömt att betala ----------
const distM = (a, b) => {
  const r = Math.PI / 180;
  const x = (b.lon - a.lon) * r * Math.cos(((a.lat + b.lat) / 2) * r);
  const y = (b.lat - a.lat) * r;
  return Math.sqrt(x * x + y * y) * 6371000;
};
export const ARRIVE_M = 80;
export const LEAVE_M = 180;

// Följer en resa till en betalparkering: framme (inom 80 m), sedan iväg (180 m bort) utan att ha
// betalat → påminn. state: 'driving' | 'arrived' | 'remind' | 'done'.
export function tripStep(trip, pos, now = new Date()) {
  if (!trip || trip.state === 'done' || trip.state === 'remind') return trip;
  if (trip.paid) return { ...trip, state: 'done' };
  if (now - new Date(trip.at) > 6 * 3600 * 1000) return { ...trip, state: 'done' }; // gammal resa
  if (!pos || !Number.isFinite(pos.lat) || (pos.accuracy && pos.accuracy > 150)) return trip;
  const d = distM(trip, pos);
  if (trip.state === 'driving' && d <= ARRIVE_M) return { ...trip, state: 'arrived', arrivedAt: now.toISOString() };
  if (trip.state === 'arrived' && d >= LEAVE_M) return { ...trip, state: 'remind' };
  return trip;
}

// Banner när appen öppnas igen: senaste obetalda resa till en betalparkering de senaste 6 timmarna
export function unpaidReminder(log, now = new Date()) {
  return (log || []).find((e) => needsPayment(e) && !e.paid && !e.reminded && now - new Date(e.at) < 6 * 3600 * 1000 && now - new Date(e.at) > 5 * 60000) || null;
}

// ---------- Sparade kundadresser ----------
export function addFavorite(favs, d, name = '') {
  const label = String(d.label || '').slice(0, 120);
  const list = (favs || []).filter((f) => !(Math.abs(f.lat - d.lat) < 1e-5 && Math.abs(f.lon - d.lon) < 1e-5));
  return [{ name: String(name || label.split(',')[0]).slice(0, 60), label, full: d.full || label, lat: d.lat, lon: d.lon }, ...list].slice(0, 50);
}
export function removeFavorite(favs, lat, lon) {
  return (favs || []).filter((f) => !(Math.abs(f.lat - lat) < 1e-5 && Math.abs(f.lon - lon) < 1e-5));
}
export function renameFavorite(favs, lat, lon, name) {
  return (favs || []).map((f) => (Math.abs(f.lat - lat) < 1e-5 && Math.abs(f.lon - lon) < 1e-5 ? { ...f, name: String(name || f.name).slice(0, 60) } : f));
}
export function findFavorite(favs, lat, lon) {
  return (favs || []).find((f) => Math.abs(f.lat - lat) < 1e-5 && Math.abs(f.lon - lon) < 1e-5) || null;
}
export function matchFavorites(favs, q) {
  const s = String(q || '').trim().toLowerCase();
  return (favs || []).filter((f) => !s || f.name.toLowerCase().includes(s) || f.label.toLowerCase().includes(s));
}

export const __test = { distM, DAY };
