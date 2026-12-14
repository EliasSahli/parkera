// rapport-ui.js – gränssnittet för rapport.html (logiken ligger i report.js)
import { readLog, driverFromFile, months, summarize, toMergedCsv } from './report.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const kr = (n) => `${Math.round(n).toLocaleString('sv-SE')} kr`;
const hm = (min) => (min >= 60 ? `${Math.floor(min / 60)} h ${min % 60 ? `${min % 60} min` : ''}`.trim() : `${min} min`);
const files = []; // { name, driver, text }
let current = null;

$('files').addEventListener('change', async (e) => {
  for (const f of e.target.files) {
    const text = await f.text();
    const n = files.filter((x) => x.name === f.name).length;
    files.push({ name: f.name, driver: driverFromFile(f.name) || `Förare ${files.length + 1}`, text, dup: n > 0 });
  }
  e.target.value = '';
  render();
});

function render() {
  const all = [];
  $('fileList').innerHTML = files.map((f, i) => {
    const r = readLog(f.text, f.driver);
    all.push(...r.rows);
    const info = r.error ? `<span class="err">${esc(r.error)}</span>` : `${r.rows.length} ${r.rows.length === 1 ? "parkering" : "parkeringar"}`;
    return `<li><input data-i="${i}" value="${esc(f.driver)}" aria-label="Förarens namn" maxlength="60">
      <button type="button" data-rm="${i}" aria-label="Ta bort ${esc(f.name)}">Ta bort</button>
      <span class="fname">${esc(f.name)} · ${info}${f.dup ? ' · samma filnamn två gånger?' : ''}</span></li>`;
  }).join('');
  $('report').hidden = !all.length;
  if (!all.length) return;
  const sel = $('month');
  const prev = sel.value;
  const ms = months(all);
  sel.innerHTML = ms.map((m) => `<option value="${m}">${monthName(m)}</option>`).join('') + '<option value="">Alla månader</option>';
  sel.value = sel.dataset.touched && [...ms, ''].includes(prev) ? prev : ms[0];
  current = all;
  show();
}

function monthName(m) {
  const [y, mo] = m.split('-').map(Number);
  return new Date(y, mo - 1, 1).toLocaleDateString('sv-SE', { month: 'long', year: 'numeric' });
}

function show() {
  const month = $('month').value;
  const s = summarize(current, month);
  $('printMonth').textContent = month ? monthName(month) : 'Alla månader';
  $('totals').innerHTML = [
    [s.total.count, 'parkeringar'],
    [kr(s.total.cost), 'uppskattad kostnad'],
    [s.byDriver.length, s.byDriver.length === 1 ? 'förare' : 'förare'],
    [s.byClient.length, 'kunder/jobb'],
  ].map(([v, l]) => `<div class="tot"><b>${esc(v)}</b><span>${l}</span></div>`).join('') +
    (s.total.unknown ? `<p class="hint" style="grid-column:1/-1;margin:0">${s.total.unknown} ${s.total.unknown === 1 ? 'parkering saknar' : 'parkeringar saknar'} känt pris och räknas inte i summan.</p>` : '');
  const sumTable = (list, label) => `<tr><th>${label}</th><th class="n">Antal</th><th class="n">Tid</th><th class="n">Kostnad</th></tr>` +
    list.map((t) => `<tr><td>${esc(t.name)}</td><td class="n">${t.count}</td><td class="n">${hm(t.minutes)}</td><td class="n">${kr(t.cost)}${t.unknown ? ` <span class="hint">(+${t.unknown} okänt)</span>` : ''}</td></tr>`).join('');
  $('byDriver').innerHTML = sumTable(s.byDriver, 'Förare');
  $('byClient').innerHTML = sumTable(s.byClient, 'Kund/jobb');
  $('rows').innerHTML = '<tr><th>Datum</th><th>Tid</th><th>Förare</th><th>Kund/jobb</th><th>Parkering</th><th class="n">Kostnad</th></tr>' +
    s.rows.map((r) => `<tr><td>${esc(r.date)}</td><td>${esc(r.start)}–${esc(r.end)}</td><td>${esc(r.driver)}</td><td>${esc(r.client)}</td><td>${esc(r.place)}</td><td class="n">${r.cost == null ? '–' : `${r.approx ? 'ca ' : ''}${kr(r.cost)}`}</td></tr>`).join('');
}

$('fileList').addEventListener('input', (e) => {
  const i = e.target.dataset.i;
  if (i == null) return;
  files[i].driver = e.target.value.trim() || `Förare ${Number(i) + 1}`;
  clearTimeout(render.t);
  render.t = setTimeout(() => { const f = document.activeElement?.dataset?.i; render(); if (f != null) { const el = document.querySelector(`input[data-i="${f}"]`); el?.focus(); el?.setSelectionRange(el.value.length, el.value.length); } }, 400);
});
$('fileList').addEventListener('click', (e) => {
  const i = e.target.dataset.rm;
  if (i == null) return;
  files.splice(Number(i), 1);
  render();
});
$('month').addEventListener('change', () => { $('month').dataset.touched = '1'; show(); });
$('csv').addEventListener('click', () => {
  const s = summarize(current, $('month').value);
  const blob = new Blob([toMergedCsv(s.rows)], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `parkera-rapport-${$('month').value || 'alla'}.csv`;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
});
$('print').addEventListener('click', () => window.print());
