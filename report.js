// report.js – samlad rapport från flera förares exporterade loggar (CSV från Parkera).
// Allt sker i webbläsaren: filerna laddas aldrig upp någonstans. Ren logik, testbar i Node.

// CSV med semikolon (Parkeras export, Excel med svenska inställningar), citattecken enligt RFC 4180
export function parseCsv(text) {
  const s = String(text || '').replace(/^﻿/, '');
  const sep = (s.split(/\r?\n/)[0].match(/;/g) || []).length >= (s.split(/\r?\n/)[0].match(/,/g) || []).length ? ';' : ',';
  const rows = [];
  let row = [], cell = '', q = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) {
      if (c === '"' && s[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') q = false; else cell += c;
    } else if (c === '"') q = true;
    else if (c === sep) { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && s[i + 1] === '\n') i++;
      row.push(cell); cell = '';
      if (row.some((x) => x !== '')) rows.push(row);
      row = [];
    } else cell += c;
  }
  row.push(cell);
  if (row.some((x) => x !== '')) rows.push(row);
  return rows;
}

const num = (v) => { const n = parseFloat(String(v ?? '').replace(/\s/g, '').replace(',', '.')); return Number.isFinite(n) ? n : null; };

// En förares fil → rader. Kolumnerna hittas på rubriken, så äldre och nyare exporter fungerar.
export function readLog(text, driver) {
  const [head, ...rows] = parseCsv(text);
  if (!head) return { rows: [], error: 'Filen är tom.' };
  const col = (re) => head.findIndex((h) => re.test(h.trim()));
  const c = { date: col(/^datum$/i), start: col(/^start$/i), end: col(/^slut$/i), min: col(/^minuter$/i), client: col(/^kund/i),
    place: col(/^parkering$/i), code: col(/^zonkod$/i), cost: col(/kostnad/i), approx: col(/^ungefärlig$/i), paid: col(/^betald$/i), dest: col(/^mål$/i) };
  if (c.date < 0 || c.place < 0) return { rows: [], error: 'Det här ser inte ut som en export från Parkeras logg.' };
  const g = (r, i) => (i >= 0 ? (r[i] ?? '').trim() : '');
  return {
    rows: rows.map((r) => ({
      driver, date: g(r, c.date), start: g(r, c.start), end: g(r, c.end), minutes: num(g(r, c.min)), client: g(r, c.client),
      place: g(r, c.place), code: g(r, c.code), cost: num(g(r, c.cost)), approx: g(r, c.approx) === 'ja', paid: g(r, c.paid), dest: g(r, c.dest),
    })).filter((r) => /^\d{4}-\d{2}-\d{2}$/.test(r.date)),
  };
}

// Förarens namn ur filnamnet: "parkeringar-2026-12-14.csv" → '', "Anna parkeringar.csv" → 'Anna'
export function driverFromFile(name) {
  return String(name || '').replace(/\.csv$/i, '').replace(/parkeringar/ig, '').replace(/\d{4}-\d{2}-\d{2}/g, '')
    .replace(/[-_()]+/g, ' ').replace(/\s+/g, ' ').trim();
}

export const months = (rows) => [...new Set(rows.map((r) => r.date.slice(0, 7)))].sort().reverse();

function sumBy(rows, key) {
  const m = new Map();
  for (const r of rows) {
    const k = r[key] || (key === 'client' ? '(utan kund)' : '(okänd)');
    const t = m.get(k) || { name: k, count: 0, cost: 0, unknown: 0, minutes: 0 };
    t.count++; t.minutes += r.minutes || 0;
    if (r.cost == null) t.unknown++; else t.cost += r.cost;
    m.set(k, t);
  }
  return [...m.values()].sort((a, b) => b.cost - a.cost || b.count - a.count || a.name.localeCompare(b.name, 'sv'));
}

export function summarize(rows, month = '') {
  const list = (month ? rows.filter((r) => r.date.startsWith(month)) : rows.slice())
    .sort((a, b) => (a.date + a.start).localeCompare(b.date + b.start) || a.driver.localeCompare(b.driver, 'sv'));
  return {
    rows: list,
    byDriver: sumBy(list, 'driver'),
    byClient: sumBy(list, 'client'),
    total: { count: list.length, cost: list.reduce((s, r) => s + (r.cost || 0), 0), unknown: list.filter((r) => r.cost == null).length },
  };
}

export function toMergedCsv(rows) {
  const cell = (v) => { const s = v == null ? '' : String(v); return /[;"\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const head = ['Förare', 'Datum', 'Start', 'Slut', 'Minuter', 'Kund/jobb', 'Parkering', 'Zonkod', 'Uppskattad kostnad (kr)', 'Ungefärlig', 'Betald', 'Mål'];
  const body = rows.map((r) => [r.driver, r.date, r.start, r.end, r.minutes, r.client, r.place, r.code, r.cost, r.approx ? 'ja' : '', r.paid, r.dest]);
  return '﻿' + [head, ...body].map((r) => r.map(cell).join(';')).join('\r\n') + '\r\n';
}
