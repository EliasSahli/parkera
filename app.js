// app.js – UI och flöde
import {
  prepare, pickOptions, applyFilters, navUrl, feeLabel, formatDistance, walkMinutes, walkText, fits,
  PAY_APPS, payAppUrl, opensDirectly, shareUrl, reportUrl,
} from './core.js';
import { evaluate, fmtDuration, parseMaxStay } from './rules.js';
import {
  newEntry, addEntry, findRecent, markPaid, updateEntry, removeEntry, needsPayment, inRange, totalsByClient, toCsv, toIcs,
  tripStep, unpaidReminder, addFavorite, removeFavorite, renameFavorite, findFavorite, matchFavorites, fmtDate, fmtTime,
} from './logbook.js';
import { initMap, updateMap, openPopupFor } from './map.js';
import { attachChargers, chargingText } from './nobil.js';
import { initPanel, setDetent, getDetent, coveredBottom, coveredLeft } from './panel.js';
import { parseToken, verifyLicense, allowed, RECHECK_MS, demoStatus, fmtLeft } from './license.js';
import { focusOn, clearMap } from './map.js';
import { initBiz, openBiz } from './biz.js';
import { STATS_URL } from './config.js';
import { initIntro } from './intro.js';
import {
  geocode, suggest, reverseGeocode, fetchOsmParkings, fetchGbgParkings, hasProxy, loadSnapshot, fetchCurated, fetchApcoa, fetchAimo, fetchChargers, fetchOccupancy,
  gbgCoverage,
} from './sources.js';

// Får inte visas inuti en annan sida (skydd mot klickkapning)
if (window.top !== window.self) {
  document.documentElement.innerHTML = '';
  throw new Error('Parkera kan inte visas i en ram');
}
const $ = (id) => document.getElementById(id);

// ---------- Anonym statistik per företag (bara licens-id + händelse; ingen position, inga personuppgifter) ----------
function track(e) {
  try {
    const lic = (store.get('license', '') || '').split('.')[0] || (store.get('demoStart', null) ? 'demo' : '');
    if (!STATS_URL || !lic) return;
    const body = new Blob([JSON.stringify({ l: lic, e, v: APP_VERSION })], { type: 'text/plain' });
    navigator.sendBeacon?.(`${STATS_URL.replace(/\/$/, '')}/e`, body);
  } catch { /* statistik får aldrig störa appen */ }
}
const APP_VERSION = '1.7.0';
const reportLink = (p) => reportUrl(p, { dur: state.dur, arrival: arrival().toLocaleString('sv-SE'), version: APP_VERSION });

// ---------- Inställningar (lagras lokalt i webbläsaren) ----------
const store = {
  get(k, d) { try { const v = localStorage.getItem('parkera.' + k); return v === null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('parkera.' + k, JSON.stringify(v)); } catch { /* privat läge */ } },
};
const isApple = /iPhone|iPad|iPod|Macintosh/.test(navigator.userAgent);
const isIos = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const settings = {
  navApp: store.get('navApp', isApple ? 'apple' : 'google'),
  payApp: store.get('payApp2', 'parkster'), // ny nyckel: tidigare sparat val pekade på App Store
  radius: store.get('radius', 1500),
  payReminder: store.get('payReminder', true),
  appId: '',
};

// Licens via länk: ?licens=<id>.<hemlighet> sparas i telefonen och tas bort ur adressfältet
try {
  const params = new URLSearchParams(location.search);
  const fromUrl = params.get('licens');
  if (fromUrl && parseToken(fromUrl)) store.set('license', parseToken(fromUrl).token);
  // Demolänk från säljsidan: ?demo startar dygnet (en gång per telefon)
  if (params.has('demo')) {
    if (!store.get('demoStart', null)) store.set('demoStart', Date.now());
    params.delete('demo');
    const rest = params.toString();
    history.replaceState(null, '', location.pathname + (rest ? '?' + rest : '') + location.hash);
  }
  // Gamla delningslänkar med Göteborgsnyckel: ta bort nyckeln ur adressen, spara den inte
  if (params.has('licens') || params.has('appid')) {
    params.delete('licens');
    params.delete('appid');
    const rest = params.toString();
    history.replaceState(null, '', location.pathname + (rest ? '?' + rest : '') + location.hash);
  }
} catch { /* ignorera */ }
// Egen Göteborgsnyckel i webbläsaren används inte längre (nattjobbet har datan) – rensa gamla
store.set('appId', '');

const state = {
  dest: null,
  all: [],
  maxDist: store.get('maxDist', 800),
  fee: 'all',
  dur: store.get('dur', 120),
  onlyFits: store.get('onlyFits', true),
  needCharge: store.get('needCharge', false),
  sort: store.get('sort', 'near'),
  prh: store.get('prh', false),
  arriveIn: 0, // minuter från nu, eller null när en egen tid är vald
  arriveAt: null, // Date när en egen tid är vald
  req: 0,
  loading: false,
};

// ---------- Karta ----------
let mapStarted = false;
function ensureMap() {
  if (mapStarted) return;
  mapStarted = true;
  initMap($('map'), { onSelect: (id) => openPopupFor(id), getInsets: () => ({ bottom: coveredBottom(), left: coveredLeft() }) }).catch((e) => {
    console.warn('Kartan kunde inte laddas', e);
    $('map').innerHTML = '<p class="maperr">Kartan kunde inte laddas just nu. Listan fungerar ändå.</p>';
  });
}

// ---------- Status ----------
function status(msg, { err = false, spin = false } = {}) {
  const el = $('status');
  if (!msg) { el.hidden = true; return; }
  el.hidden = false;
  el.className = 'status' + (err ? ' err' : '');
  el.innerHTML = (spin ? '<span class="spinner"></span>' : '') + escapeHtml(msg);
}
// Bara vanliga webblänkar får bli klickbara (stoppar javascript:-länkar i data)
function safeUrl(u) {
  try { const x = new URL(String(u)); return x.protocol === 'https:' ? x.href : null; } catch { return null; }
}
function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// ---------- Sök med förslag medan man skriver ----------
const input = $('q');
const sugBox = $('suggestions');
let sugItems = [];
let sugActive = -1;
let sugTimer = null;
let sugCtrl = null;

input.addEventListener('input', () => {
  clearTimeout(sugTimer);
  const q = input.value.trim();
  if (q.length < 2) { q.length ? hideSuggestions() : showRecentAsSuggestions(); return; }
  sugTimer = setTimeout(() => runSuggest(q), 180);
});
input.addEventListener('focus', () => {
  setSearching(true);
  setDetent('full'); // som Apple Kartor: kortet åker upp när man söker
  if (!input.value.trim()) showRecentAsSuggestions();
  else if (sugItems.length) sugBox.hidden = false;
});
input.addEventListener('blur', () => setTimeout(() => {
  if (document.activeElement === input) return;
  setSearching(false);
  hideSuggestions();
  // Tangentbordet stängt utan sökning: kortet åker ner igen så att kartan och knapparna syns
  if (!state.dest && !input.value.trim() && getDetent() === 'full' && document.activeElement !== input) setDetent('peek');
}, 150));
input.addEventListener('keydown', (e) => {
  if (sugBox.hidden || !sugItems.length) return;
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    const n = sugItems.length;
    sugActive = (sugActive + (e.key === 'ArrowDown' ? 1 : -1) + n) % n;
    paintActive();
  } else if (e.key === 'Escape') {
    hideSuggestions();
  }
});

// Sökläge: medan tangentbordet är uppe visas bara sökfältet och förslagen, och kortet
// anpassas till ytan ovanför tangentbordet (visualViewport) så att inget hamnar bakom det.
function fitToKeyboard() {
  const vv = window.visualViewport;
  const root = document.documentElement.style;
  root.setProperty('--vvh', `${vv ? vv.height : window.innerHeight}px`);
  root.setProperty('--vvtop', `${vv ? vv.offsetTop : 0}px`);
}
function setSearching(on) {
  document.body.classList.toggle('searching', on);
  fitToKeyboard();
  if (!on) setDetent(getDetent(), { silent: true });
}
window.visualViewport?.addEventListener('resize', fitToKeyboard);
window.visualViewport?.addEventListener('scroll', fitToKeyboard);

async function runSuggest(q) {
  sugCtrl?.abort();
  sugCtrl = new AbortController();
  const mine = sugCtrl;
  // Visa något direkt – annars ser det ut som att inget händer medan Photon svarar
  if (sugBox.hidden || !sugItems.length || sugItems.every((h) => h.searchAll || h.kind === '🕘')) showSuggestions(localMatches(q, true), q);
  let hits = [];
  try {
    hits = await suggest(q, mine.signal);
  } catch (err) {
    if (err.name === 'AbortError' && mine !== sugCtrl) return; // ersatt av en nyare sökning
    console.warn('Förslag misslyckades', err);
  }
  if (mine !== sugCtrl || input.value.trim() !== q) return; // gammalt svar
  showSuggestions(hits.length ? [...favRows(q), ...hits, searchRow(q)] : localMatches(q), q);
}

// Tidigare sökningar som matchar + en rad som gör en bredare sökning
function favRows(q) {
  return matchFavorites(store.get('favs', []), q).slice(0, 4)
    .map((f) => ({ label: f.label, full: f.full, lat: f.lat, lon: f.lon, title: f.name, sub: f.name === f.label.split(',')[0] ? f.label.split(',').slice(1).join(',').trim() : f.label, kind: '★' }));
}
function localMatches(q, loading = false) {
  const lq = q.toLowerCase();
  const recent = store.get('recent', [])
    .filter((r) => r.label.toLowerCase().includes(lq))
    .slice(0, 3)
    .map((r) => ({ ...r, title: r.label.split(',')[0], sub: r.label.split(',').slice(1).join(',').trim(), kind: '🕘' }));
  return [...favRows(q), ...recent, searchRow(q, loading)];
}
function searchRow(q, loading = false) {
  return { searchAll: true, title: `Sök efter "${q}"`, sub: loading ? 'Hämtar förslag…' : 'Adresser, platser och företag', kind: '🔍' };
}

function showSuggestions(hits, q = '') {
  sugItems = hits;
  sugActive = hits.length ? 0 : -1;
  sugBox.innerHTML = '';
  if (!hits.length) {
    sugBox.innerHTML = `<li class="none">Inga förslag – tryck Sök för att söka bredare</li>`;
    sugBox.hidden = !q;
    return;
  }
  hits.forEach((h, i) => {
    const li = document.createElement('li');
    li.innerHTML = `<span class="k">${h.kind || '🕘'}</span><span class="tx"><b>${highlight(h.title || h.label, q)}</b>${h.sub ? `<small>${escapeHtml(h.sub)}</small>` : ''}</span>`;
    // pointerdown hinner före blur – annars stängs listan innan klicket registreras
    li.addEventListener('pointerdown', (e) => { e.preventDefault(); pick(i); });
    sugBox.appendChild(li);
  });
  paintActive();
  sugBox.hidden = false;
}
function paintActive() {
  [...sugBox.children].forEach((li, i) => li.classList.toggle('on', i === sugActive));
}
function highlight(text, q) {
  const t = escapeHtml(text);
  if (!q) return t;
  const i = text.toLowerCase().indexOf(q.toLowerCase());
  if (i < 0) return t;
  return escapeHtml(text.slice(0, i)) + '<u>' + escapeHtml(text.slice(i, i + q.length)) + '</u>' + escapeHtml(text.slice(i + q.length));
}
function pick(i) {
  const h = sugItems[i];
  if (!h) return;
  if (h.searchAll) return broadSearch(input.value.trim());
  hideSuggestions();
  input.blur();
  chooseDest(h);
}
function hideSuggestions() { sugBox.hidden = true; }
function showRecentAsSuggestions() {
  const favs = favRows('');
  const recent = store.get('recent', [])
    .filter((r) => !favs.some((f) => Math.abs(f.lat - r.lat) < 1e-5 && Math.abs(f.lon - r.lon) < 1e-5))
    .map((r) => ({ ...r, title: r.label.split(',')[0], sub: r.label.split(',').slice(1).join(',').trim(), kind: '🕘' }));
  if (favs.length || recent.length) showSuggestions([...favs, ...recent].slice(0, 8));
  else hideSuggestions();
}

$('searchForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const q = input.value.trim();
  if (!q) return;
  if (!sugBox.hidden && sugItems.length && sugActive >= 0) return pick(sugActive);
  broadSearch(q);
});

// Bredare sökning (Nominatim) – när man trycker Sök eller "Sök efter …"
async function broadSearch(q) {
  if (!q) return;
  clearTimeout(sugTimer);
  sugCtrl?.abort();
  input.blur();
  hideSuggestions();
  status('Söker adress…', { spin: true });
  try {
    const hits = await geocode(q);
    if (!hits.length) return status('Hittade ingen adress. Prova att lägga till stad, t.ex. "…, Göteborg".', { err: true });
    if (hits.length === 1) return chooseDest(hits[0]);
    status('');
    setDetent('full');
    showSuggestions(hits.map((h) => ({ ...h, title: h.label, sub: h.full, kind: '📍' })));
  } catch (err) {
    console.error(err);
    status('Adressökningen svarar inte just nu. Försök igen om en stund.', { err: true });
  }
}

// ---------- Parkera här (min position) ----------
$('hereBtn').addEventListener('click', () => {
  if (!navigator.geolocation) return status('Din webbläsare kan inte dela position.', { err: true });
  hideSuggestions();
  status('Hämtar din position…', { spin: true });
  navigator.geolocation.getCurrentPosition(
    async (pos) => {
      const { latitude: lat, longitude: lon } = pos.coords;
      const dest = { label: 'Min position', full: '', lat, lon, isHere: true };
      chooseDest(dest);
      const street = await reverseGeocode(lat, lon);
      if (street && state.dest === dest) {
        dest.label = `Nära ${street}`;
        input.value = dest.label;
        $('destLabel').textContent = destHeading();
      }
    },
    (err) => {
      const msg = err.code === 1
        ? 'Du behöver tillåta platstjänster för Parkera (Inställningar → Integritet → Platstjänster → Safari).'
        : 'Kunde inte hitta din position. Försök igen utomhus eller sök på en adress.';
      status(msg, { err: true });
    },
    { enableHighAccuracy: true, timeout: 10000, maximumAge: 30000 },
  );
});

// ---------- Hämta parkeringar (visar första källan direkt, fyller på med resten) ----------
async function chooseDest(dest) {
  const req = ++state.req;
  state.dest = dest;
  track('search');
  input.blur();
  setDetent('half');
  state.all = [];
  input.value = dest.label;
  if (!dest.isHere) saveRecent(dest);
  paintFav();
  status(dest.isHere ? 'Letar parkeringar runt dig…' : 'Letar parkeringar runt ' + dest.label + '…', { spin: true });

  const radius = Number(settings.radius) || 1500;
  const parts = { osm: null, gbg: null, cur: null, apcoa: null, aimo: null, ev: null, occ: null };
  $('coverage').hidden = true;
  gbgCoverage(dest.lat, dest.lon).then((covered) => {
    if (req === state.req) $('coverage').hidden = covered !== false;
  });
  let pending = 2;
  let errors = 0;

  fetchCurated(dest.lat, dest.lon, radius).then((items) => { parts.cur = items; if (items.length) merge(); });
  fetchApcoa(dest.lat, dest.lon, radius).then((items) => { parts.apcoa = items; if (items.length) merge(); });
  fetchAimo(dest.lat, dest.lon, radius).then((items) => { parts.aimo = items; if (items.length) merge(); });
  // Lediga platser i P-hus just nu (bara om Parkeras server finns)
  fetchOccupancy(dest.lat, dest.lon, radius).then((occ) => { parts.occ = occ; if (occ?.size) merge(); });
  fetchChargers(dest.lat, dest.lon, radius).then((items) => {
    parts.ev = items;
    $('nobilCredit').hidden = !items.length;
    if (items.length) merge();
  });

  const merge = () => {
    if (req !== state.req) return; // användaren har hunnit söka något annat
    state.all = attachChargers(prepare([...(parts.osm || []), ...(parts.gbg || []), ...(parts.cur || []), ...(parts.apcoa || []), ...(parts.aimo || [])], dest), parts.ev, dest);
    if (parts.occ) for (const p of state.all) if (parts.occ.has(p.id)) p.freeSpaces = p.freeSpacesNow = parts.occ.get(p.id);
    state.loading = pending > 0;
    if (state.all.length || pending === 0) render();
    if (pending > 0) status(state.all.length ? 'Hämtar fler parkeringar…' : 'Letar parkeringar runt ' + dest.label + '…', { spin: true });
    else if (!state.all.length && errors === 2) status('Kunde inte hämta parkeringsdata just nu. Försök igen om en stund.', { err: true });
    else status('');
  };

  fetchOsmParkings(dest.lat, dest.lon, radius)
    .then((items) => { parts.osm = items; })
    .catch((e) => { console.warn(e); errors++; })
    .finally(() => { pending--; merge(); });

  fetchGbgParkings(settings.appId, dest.lat, dest.lon, radius, (partial) => {
    // visa varje Göteborgslista så fort den har kommit
    parts.gbg = partial;
    merge();
  })
    .then((res) => {
      parts.gbg = res.items;
      $('gbgCredit').hidden = !res.items.length;
      if (res.transport === 'snapshot') {
        setGbgState([`Göteborgs data: uppdaterad ${new Date(res.generated).toLocaleDateString('sv-SE', { day: 'numeric', month: 'short' })} – ingen egen nyckel behövs.`, 'ok']);
      }
      if (!res.ok) errors++;
    })
    .catch((e) => { console.warn(e); errors++; })
    .finally(() => { pending--; merge(); });
}

// ---------- Bedömning för vald parkeringstid ----------
function arrival() {
  if (state.arriveAt) return new Date(state.arriveAt.getTime());
  return new Date(Date.now() + state.arriveIn * 60000);
}
// Lediga platser just nu säger inget om läget om en timme
const occupancyRelevant = () => arrival().getTime() - Date.now() <= 30 * 60000;

function evaluateAll() {
  const start = arrival();
  const occ = occupancyRelevant();
  state.all.forEach((p) => {
    if (p.freeSpacesNow === undefined) p.freeSpacesNow = p.freeSpaces;
    p.freeSpaces = occ ? p.freeSpacesNow : null;
    p.eval = evaluate(p, start, state.dur);
  });
}

const hhmm = (d) => d.toLocaleTimeString('sv-SE', { hour: '2-digit', minute: '2-digit' });
function destHeading() {
  const a = arrival();
  const sameDay = a.toDateString() === new Date().toDateString();
  const when = state.arriveIn === 0 && !state.arriveAt ? '' :
    ` · ankomst ${sameDay ? '' : a.toLocaleDateString('sv-SE', { weekday: 'short', day: 'numeric', month: 'short' }) + ' '}${hhmm(a)}`;
  return (state.dest.isHere ? state.dest.label : 'Mål: ' + state.dest.label) + when;
}

function costText(p) {
  const e = p.eval;
  const d = fmtDuration(state.dur);
  if (!e) return feeLabel(p);
  if (!e.ok) return `Passar inte: ${e.reason}`;
  if (e.cost === 0) return `${d}: gratis`;
  if (e.cost != null) return `${d}: ${e.approx ? 'ca ' : ''}${e.cost} kr${e.note ? ` (${e.note})` : ''}`;
  if (p.fee === 'paid') return 'Avgift (pris okänt)';
  return 'Avgift okänd';
}
function costClass(p) {
  const e = p.eval;
  if (e && !e.ok) return 'bad';
  if (e?.cost === 0 || p.fee === 'free') return 'free';
  if (p.fee === 'paid') return 'paid';
  return 'unknown';
}

// ---------- Rendering ----------
// Vill man ladda visas bara platser med laddare; annars döljs rena laddplatser (de är för elbilar)
// Platser för rörelsehindrade visas bara för den som har tillstånd
function base() {
  const list = state.prh ? state.all : state.all.filter((p) => !p.prh);
  return state.needCharge ? list.filter((p) => p.charging) : list.filter((p) => !p.evOnly);
}

function render() {
  const { dest, all } = state;
  dropPastArrival();
  evaluateAll();
  $('results').hidden = false;
  $('destLabel').textContent = destHeading();

  const { nearest, nearestFree, nearestTitle } = pickOptions(base());
  const wait = state.loading ? 'Söker…' : null;
  const opts = $('options');
  opts.innerHTML = '';
  // Parkeringarna först – det är dem man söker. "Kör direkt till målet" som en smal rad sist.
  opts.append(
    nearest
      ? optionCard('near', 'P', nearestTitle, nearest.name, metaLine(nearest), nearest)
      : emptyCard('near', 'P', 'Närmaste parkering', wait || `Ingen parkering för ${fmtDuration(state.dur)} hittad i närheten`),
    nearestFree
      ? optionCard('free', '0', 'Närmaste gratis', nearestFree.name, metaLine(nearestFree), nearestFree)
      : emptyCard('free', '0', 'Närmaste gratis', wait || `Ingen gratisparkering för ${fmtDuration(state.dur)} inom ${formatDistance(Number(settings.radius))}`),
    ...(dest.isHere ? [] : [destRow(dest)]),
  );

  opts.append(coverageNote());

  renderList();
  renderMap(nearest, nearestFree);
}

// Ärlig om vad "närmast" betyder: närmast bland de platser appen känner till
const SOURCE_NAMES = { gbg: 'Göteborgs Stad', apcoa: 'Apcoa', aimo: 'Aimo Park', osm: 'OpenStreetMap', curated: 'handplockade anläggningar', nobil: 'NOBIL' };
function coverageNote() {
  const used = [...new Set(state.all.map((p) => p.source))].filter((s) => SOURCE_NAMES[s]);
  const order = ['gbg', 'apcoa', 'aimo', 'curated', 'osm'];
  const names = order.filter((s) => used.includes(s)).map((s) => SOURCE_NAMES[s]);
  const p = document.createElement('p');
  p.className = 'cover-note';
  const list = names.length > 1 ? `${names.slice(0, -1).join(', ')} och ${names.at(-1)}` : names[0] || 'öppna källor';
  p.append(`Närmast bland ${state.all.length} kända platser från ${list}. Privata ytor och nya platser kan saknas. `);
  const a = document.createElement('a');
  a.href = missingReportUrl(state.dest);
  a.target = '_blank';
  a.rel = 'noopener noreferrer';
  a.textContent = 'Saknas en parkering? Tipsa';
  p.append(a);
  return p;
}
function missingReportUrl(dest) {
  const body = ['**Vilken parkering saknas?**', '(namn eller adress, gärna pris och tider från skylten)', '', '---',
    `Sökt mål: ${dest?.label || ''}`, `Position: ${dest?.lat?.toFixed?.(5)}, ${dest?.lon?.toFixed?.(5)}`, `Appversion: ${APP_VERSION}`].join('\n');
  return `https://github.com/EliasSahli/parkera/issues/new?${new URLSearchParams({ title: `Saknad parkering nära ${dest?.label || ''}`.slice(0, 120), body, labels: 'saknad-plats' })}`;
}

function metaLine(p) {
  const bits = [walkText(p.distance), costText(p)];
  if (p.freeSpaces != null) bits.push(`${p.freeSpaces} lediga`);
  if (p.access === 'customers') bits.push('endast kunder');
  return bits.join(' · ');
}

function optionCard(cls, icon, title, name, meta, target) {
  const div = document.createElement('div');
  div.className = 'opt ' + cls;
  div.innerHTML = `
    <div class="ico">${icon}</div>
    <div style="min-width:0">
      <div class="t">${escapeHtml(title)}</div>
      <div class="n">${escapeHtml(name)}</div>
      <div class="m">${escapeHtml(meta)}</div>
    </div>`;
  div.appendChild(actions(target, name));
  return div;
}
function actions(p, label, small = false) {
  const go = goLink(p, label, small, p);
  if (!(p.fee === 'paid' && (p.payCode || p.easypark || p.source === 'apcoa' || p.source === 'aimo') && p.eval?.ok !== false)) return go;
  const box = document.createElement('div');
  box.className = 'actions';
  const pay = document.createElement('button');
  pay.type = 'button';
  pay.className = 'pay';
  pay.textContent = 'Betala';
  pay.addEventListener('click', () => openPay(p));
  box.append(go, pay);
  return box;
}
function destRow(dest) {
  const div = document.createElement('div');
  div.className = 'opt dest-opt compact';
  div.innerHTML = `<div style="min-width:0"><div class="t">Kör direkt till målet</div><div class="n">${escapeHtml(dest.label)}</div></div>`;
  div.appendChild(goLink(dest, dest.label, true));
  return div;
}
function emptyCard(cls, icon, title, msg) {
  const div = document.createElement('div');
  div.className = 'opt none ' + cls;
  div.innerHTML = `<div class="ico">${icon}</div><div><div class="t">${escapeHtml(title)}</div><div class="m">${escapeHtml(msg)}</div></div><span></span>`;
  return div;
}
function goLink(target, label, small = false, place = null) {
  const a = document.createElement('a');
  a.className = 'go' + (small ? ' small' : '');
  a.href = navUrl(settings.navApp, target.lat, target.lon, label);
  a.target = '_blank';
  a.rel = 'noopener';
  a.textContent = 'Kör';
  a.addEventListener('click', () => { track('go'); if (place) recordGo(place); });
  return a;
}

function currentFilter() {
  return { maxDistance: state.maxDist, fee: state.fee, onlyFits: state.onlyFits };
}

function renderList() {
  let items = applyFilters(base(), currentFilter());
  if (state.sort === 'price') {
    const c = (p) => (p.eval?.cost ?? (p.fee === 'free' ? 0 : 9999));
    items = [...items].sort((a, b) => (fits(b) - fits(a)) || c(a) - c(b) || a.distance - b.distance);
  }
  const hidden = state.onlyFits ? applyFilters(base(), { ...currentFilter(), onlyFits: false }).length - items.length : 0;
  $('hiddenCount').textContent = hidden > 0 ? `(${hidden} dolda)` : '';
  const ul = $('list');
  ul.innerHTML = '';
  if (!items.length) {
    ul.innerHTML = `<li class="empty">${state.loading ? 'Hämtar…' : 'Inga parkeringar matchar. Öka avståndet, välj kortare tid eller visa alla.'}</li>`;
    return;
  }
  items.slice(0, 40).forEach((p) => {
    const li = document.createElement('li');
    if (!fits(p)) li.className = 'nofit';
    // Passar platsen trots att vald tid är längre än tidsgränsen gäller gränsen bara andra tider –
    // "8 h: gratis" bredvid "max 30 min" såg ut som ett fel
    const limMin = p.maxStay ? parseMaxStay(p.maxStay) : null;
    const rule = p.fee === 'free' && p.maxStay && fits(p)
      ? `<span class="tag unknown">${limMin != null && limMin < state.dur ? `max ${escapeHtml(p.maxStay)} gäller inte då` : `max ${escapeHtml(p.maxStay)}`}</span>` : '';
    // Råa regeltexter är långa: de ligger ihopfällda under "Regler"
    const ruleTexts = [p.fee === 'paid' ? p.price : null, p.extra, p.restriction].filter(Boolean);
    const tags = [
      `<span class="tag ${costClass(p)}">${escapeHtml(costText(p))}</span>`,
      rule,
      p.freeSpaces != null ? `<span class="tag occ">${p.freeSpaces} lediga</span>` : '',
      p.access === 'customers' ? '<span class="tag cust">Endast kunder</span>' : '',
      p.gbgKind === 'private' ? '<span class="tag kind">P-hus / anläggning</span>' : '',
      (p.gbgKind === 'commuter' || p.commuter) ? '<span class="tag kind">Pendelparkering</span>' : '',
      p.source === 'gbg' ? '<span class="tag gbg">Göteborgs Stad</span>' : '',
      p.source === 'curated' ? '<span class="tag kind">Handplockad</span>' : '',
      p.source === 'apcoa' ? '<span class="tag kind">Apcoa</span>' : '',
      p.source === 'aimo' ? '<span class="tag kind">Aimo Park</span>' : '',
      p.easypark ? '<span class="tag occ">EasyPark</span>' : '',
      p.prh ? '<span class="tag prh">♿ Rörelsehindrade</span>' : '',
      p.charging ? `<span class="tag ev">${escapeHtml(chargingText(p.charging))}</span>` : '',
    ].join('');
    const src = ['curated', 'apcoa', 'aimo'].includes(p.source) && safeUrl(p.sourceUrl)
      ? `<div>Pris från <a href="${escapeHtml(safeUrl(p.sourceUrl))}" target="_blank" rel="noopener noreferrer">operatören</a>, kollat ${escapeHtml(p.checked || '')} – kan ha ändrats</div>` : '';
    const notes = `<details class="rules"><summary>Regler${ruleTexts.length ? '' : ' och källa'}</summary>`
      + ruleTexts.map((t) => `<div>${escapeHtml(t)}</div>`).join('') + src
      + `<div><a class="report" href="${escapeHtml(reportLink(p))}" target="_blank" rel="noopener noreferrer">Rapportera fel</a></div></details>`;
    const cap = p.capacity ? ` · ${p.capacity} platser` : p.capacityEst ? ` · ca ${p.capacityEst} platser` : '';
    li.innerHTML = `<div>
        <div class="n">${escapeHtml(p.name)}</div>
        <div class="m">${tags}</div>
        <div class="m">${walkText(p.distance)}${cap}${p.operator && p.operator !== p.name ? ' · ' + escapeHtml(p.operator) : ''}</div>${notes}
      </div>`;
    li.appendChild(actions(p, p.name, true));
    // Tryck på platsen (inte på knappar/länkar) -> visa den på kartan
    li.classList.add('tappable');
    li.addEventListener('click', (e) => {
      if (e.target.closest('a, button, details')) return;
      setDetent('peek');
      setTimeout(() => openPopupFor(p.id), 360);
    });
    ul.appendChild(li);
  });
}

function renderMap(nearest, nearestFree) {
  ensureMap();
  const { dest } = state;
  const fitTo = [[dest.lon, dest.lat]];
  const parkings = applyFilters(base(), currentFilter()).slice(0, 80).map((p) => {
    const focus = p === nearest || p === nearestFree;
    const ok = fits(p);
    const free = ok && p.eval?.cost === 0;
    if (focus) fitTo.push([p.lon, p.lat]);
    return {
      p,
      fits: ok,
      focus,
      cls: ok ? (free ? 'free' : p.fee) : 'nofit',
      label: state.needCharge && p.charging ? '⚡' : p.prh ? '♿' : free ? '0' : 'P',
    };
  });
  updateMap({
    dest,
    parkings,
    fitTo,
    popupHtml: (p) => `<b>${escapeHtml(p.name)}</b><br>${escapeHtml(costText(p))}`
      + `${p.capacity ? `<br>${p.capacity} platser` : p.capacityEst ? `<br>ca ${p.capacityEst} platser (uppskattat från ytan)` : ''}${p.freeSpaces != null ? ` · ${p.freeSpaces} lediga` : ''}${p.charging ? `<br>${escapeHtml(chargingText(p.charging))}` : ''}`
      + `${p.geomEst ? '<br><small>Streckad yta = ungefärligt läge och storlek</small>' : ''}`
      + `<br>${formatDistance(p.distance)} från målet`
      + `<br><a href="${navUrl(settings.navApp, p.lat, p.lon, p.name)}" target="_blank" rel="noopener" data-go-id="${escapeHtml(p.id)}">Kör hit</a>`
      + ` · <a class="report" href="${escapeHtml(reportLink(p))}" target="_blank" rel="noopener">Rapportera fel</a>`,
  });
}

// ---------- Parkeringstid ----------
function paintDur() {
  document.querySelectorAll('#durBar button').forEach((b) => b.classList.toggle('on', Number(b.dataset.min) === state.dur));
}
document.querySelectorAll('#durBar button').forEach((b) =>
  b.addEventListener('click', () => {
    state.dur = Number(b.dataset.min);
    store.set('dur', state.dur);
    paintDur();
    if (state.dest) render();
  }),
);
paintDur();

// ---------- Ankomsttid ----------
function paintArrive() {
  document.querySelectorAll('#arriveBar button').forEach((b) => {
    const on = state.arriveAt ? b.dataset.in === 'pick' : Number(b.dataset.in) === state.arriveIn && b.dataset.in !== 'pick';
    b.classList.toggle('on', on);
  });
  $('arrivePickBtn').textContent = state.arriveAt ? hhmm(state.arriveAt) + (state.arriveAt.toDateString() === new Date().toDateString() ? '' : ' ' + state.arriveAt.toLocaleDateString('sv-SE', { weekday: 'short' })) : 'Välj tid…';
}
document.querySelectorAll('#arriveBar button').forEach((b) =>
  b.addEventListener('click', () => {
    if (b.dataset.in === 'pick') {
      // Dator: öppna väljaren via kod. Mobil: inputen ligger ovanpå knappen och tar trycket själv.
      prefillPicker();
      try { $('arrivePick').showPicker(); } catch { $('arrivePick').focus(); }
      return;
    }
    state.arriveAt = null;
    state.arriveIn = Number(b.dataset.in);
    paintArrive();
    if (state.dest) render();
  }),
);
const isTouch = matchMedia('(pointer: coarse)').matches;
if (!isTouch) document.documentElement.classList.add('no-touch');
// En vald ankomsttid som har passerat (appen låg öppen i bakgrunden) gäller inte längre:
// tillbaka till "Nu" i stället för att räkna på en tid som varit.
function dropPastArrival() {
  if (state.arriveAt && state.arriveAt.getTime() < Date.now() - 60000) {
    state.arriveAt = null;
    state.arriveIn = 0;
    paintArrive();
  }
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && state.arriveAt && state.arriveAt.getTime() < Date.now() - 60000) {
    dropPastArrival();
    if (state.dest) render();
  }
});

function prefillPicker() {
  const now = new Date();
  now.setMinutes(now.getMinutes() - now.getTimezoneOffset());
  $('arrivePick').min = now.toISOString().slice(0, 16); // inga tider som redan varit
  const d = arrival();
  d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
  $('arrivePick').value = d.toISOString().slice(0, 16);
}
$('arrivePick').addEventListener('pointerdown', prefillPicker);
$('arrivePick').addEventListener('change', (e) => {
  const v = e.target.value;
  if (!v) return;
  state.arriveAt = new Date(v);
  if (state.arriveAt.getTime() < Date.now() - 60000) { state.arriveAt = null; state.arriveIn = 0; } // passerad tid = nu
  paintArrive();
  if (state.dest) render();
});
paintArrive();

// ---------- Betala ----------
let payTarget = null;
function openPay(p) {
  payTarget = p;
  track('pay');
  // Utan zonkod (t.ex. Apcoa-anläggning) men med EasyPark: EasyPark hittar platsen själv via GPS
  const key = p.source === 'aimo' ? 'aimo' : p.payCode ? settings.payApp : p.source === 'apcoa' && !p.easypark ? 'apcoaflow' : 'easypark';
  const app = PAY_APPS[key] || PAY_APPS.pgbg;
  document.querySelector('#paySheet .zone').hidden = !p.payCode;
  $('payTitle').textContent = p.name;
  $('payPrice').textContent = [p.price, p.eval?.cost != null ? `Uppskattat: ${p.eval.cost} kr för ${fmtDuration(state.dur)}` : ''].filter(Boolean).join(' · ');
  $('payCode').textContent = p.payCode;
  setPayLink($('payOpen'), key);
  $('payOpen').textContent = opensDirectly(key, isIos) ? `Öppna ${app.name}` : `Öppna ${app.name} (App Store)`;
  $('payHow').textContent = !p.payCode ? `${p.operator || 'Anläggningen'} tar betalt i ${app.name}${p.source === 'apcoa' ? ' (eller i automat/på betala.apcoa.se inom 72 timmar)' : ''}. Appen hittar parkeringen via din position – kontrollera namnet på skylten.` : key === 'pgbgShortcut'
    ? 'Zonkoden kopieras och genvägen "Betala parkering" öppnar appen. Klistra in koden i appens sökfält. Saknas genvägen? Se ⚙︎ → Betala med.'
    : key === 'aimo' ? 'Zonkoden kopieras när du trycker. Välj zonen i Aimo-appen (eller betala med sms/Scan and Pay enligt skylten). Kontrollera alltid zonkoden på skylten.'
    : 'Zonkoden kopieras när du trycker. Klistra in den i appens sökfält. Kontrollera alltid zonkoden på skylten.';
  // Andra appar som alternativ (samma app bara en gång)
  const others = [];
  if (p.payCode && p.source !== 'aimo') others.push(...Object.keys(PAY_APPS).filter((k) => k !== key && !PAY_APPS[k].only && !(PAY_APPS[k].name === app.name) && !(PAY_APPS[k].iosOnly && !isIos)));
  if (p.source === 'apcoa' && p.easypark && key !== 'apcoaflow') others.push('apcoaflow');
  // "Parkering Göteborg" finns både som genväg och som app – visa namnet bara en gång
  const seenNames = new Set();
  for (let i = others.length - 1; i >= 0; i--) {
    const nm = PAY_APPS[others[i]]?.name;
    if (seenNames.has(nm)) others.splice(i, 1); else seenNames.add(nm);
  }
  const box = $('payOthers');
  box.hidden = !others.length;
  box.innerHTML = 'Eller betala med ';
  others.forEach((k, i) => {
    const link = document.createElement('a');
    link.textContent = PAY_APPS[k].name;
    setPayLink(link, k);
    box.append(link, document.createTextNode(i < others.length - 2 ? ', ' : i === others.length - 2 ? ' eller ' : '.'));
  });
  $('paySheet').hidden = false;
  $('sheetBg').hidden = false;
}
function setPayLink(a, key) {
  a.href = payAppUrl(key, isIos);
  // Universal Links öppnar appen bäst i samma flik; appbutiken i ny flik
  if (opensDirectly(key, isIos)) { a.removeAttribute('target'); a.removeAttribute('rel'); }
  else { a.target = '_blank'; a.rel = 'noopener'; }
  a.onclick = () => { copyCode(); if (payTarget) recordPaid(payTarget); };
}
async function copyCode() {
  try { await navigator.clipboard.writeText(payTarget?.payCode || ''); return true; } catch { return false; }
}
function closePay() { $('paySheet').hidden = true; $('sheetBg').hidden = true; }
$('calBtn').addEventListener('click', () => {
  const p = payTarget;
  if (!p) return;
  downloadFile(`parkering-${fmtDate(arrival())}.ics`, 'text/calendar;charset=utf-8',
    toIcs({ name: p.name, start: arrival(), durMin: state.dur, payCode: p.payCode, lat: p.lat, lon: p.lon }));
  track('calendar');
});
$('closePay').addEventListener('click', closePay);
$('copyCode').addEventListener('click', async () => {
  $('copyCode').textContent = (await copyCode()) ? 'Kopierad ✓' : 'Markera koden';
  setTimeout(() => ($('copyCode').textContent = 'Kopiera'), 1800);
});

// ---------- Dela ----------
let snapshotAvailable = false;
loadSnapshot().then((snap) => { snapshotAvailable = Boolean(snap); });
function paintShare() {
  $('shareState').textContent = 'Länken går till appen. Den som saknar licens får en fråga om inbjudningskod.';
}
$('shareBtn').addEventListener('click', async () => {
  const url = location.origin + location.pathname; // aldrig med licenskod eller nycklar
  const text = 'Parkera – hitta närmaste parkering och gratisparkering i Göteborg';
  try {
    if (navigator.share) { await navigator.share({ title: 'Parkera', text, url }); return; }
    await navigator.clipboard.writeText(url);
    $('shareState').textContent = 'Länken är kopierad.';
  } catch (e) {
    if (e.name !== 'AbortError') $('shareState').textContent = url;
  }
});

// ---------- Filter ----------
const distVal = () => ($('distVal').textContent = formatDistance(state.maxDist));
$('maxDist').value = state.maxDist;
distVal();
const refreshListAndMap = () => { if (state.dest) { renderList(); const o = pickOptions(base()); renderMap(o.nearest, o.nearestFree); } };
$('maxDist').addEventListener('input', (e) => {
  state.maxDist = Number(e.target.value);
  store.set('maxDist', state.maxDist);
  distVal();
  refreshListAndMap();
});
document.querySelectorAll('.seg button[data-fee]').forEach((b) =>
  b.addEventListener('click', () => {
    document.querySelectorAll('.seg button[data-fee]').forEach((x) => x.classList.toggle('on', x === b));
    state.fee = b.dataset.fee;
    refreshListAndMap();
  }),
);
$('prh').checked = state.prh;
$('prh').addEventListener('change', (e) => {
  state.prh = e.target.checked;
  store.set('prh', state.prh);
  if (state.dest) render();
});
$('needCharge').checked = state.needCharge;
$('needCharge').addEventListener('change', (e) => {
  state.needCharge = e.target.checked;
  store.set('needCharge', state.needCharge);
  if (state.dest) render();
});
$('onlyFits').checked = state.onlyFits;
$('onlyFits').addEventListener('change', (e) => {
  state.onlyFits = e.target.checked;
  store.set('onlyFits', state.onlyFits);
  refreshListAndMap();
});

// ---------- Senaste sökningar ----------
function saveRecent(d) {
  const list = store.get('recent', []).filter((r) => r.label !== d.label);
  list.unshift({ label: d.label, full: d.full, lat: d.lat, lon: d.lon });
  store.set('recent', list.slice(0, 5));
}

// ---------- Inställningar ----------
function openSettings(open) {
  $('settings').hidden = !open;
  $('sheetBg').hidden = !open;
}
$('navApp').value = settings.navApp;
$('payReminderOpt').checked = settings.payReminder;
$('payApp').value = settings.payApp;
const paintHowto = () => { $('shortcutHowto').hidden = $('payApp').value !== 'pgbgShortcut' || !isIos; };
$('payApp').addEventListener('change', () => { paintHowto(); $('shortcutHowto').open = $('payApp').value === 'pgbgShortcut'; });
paintHowto();
$('radius').value = String(settings.radius);
$('settingsBtn').addEventListener('click', () => { paintShare(); openSettings(true); });
$('appVersion').textContent = `Version ${APP_VERSION}`;
$('aboutLink').addEventListener('click', () => {
  paintShare();
  openSettings(true);
  document.querySelector('#settings .about').scrollIntoView({ block: 'start' });
});

// ---------- Introduktion första gången ----------
const intro = initIntro({
  appId: settings.appId,
  payApp: () => settings.payApp,
  onDone: () => { store.set('introSeen', true); intro.close(); $('q').focus(); },
});
function showIntro(show) { if (show) intro.open(); else intro.close(); }
$('introDone').addEventListener('click', () => { store.set('introSeen', true); intro.close(); });
$('replayIntro').addEventListener('click', () => { closeSettings(); showIntro(true); });
if (!store.get('introSeen', false) && !new URLSearchParams(location.search).has('here')) showIntro(true);

// Genväg från hemskärmen: "Parkera här" (manifest shortcut ?here=1)
if (new URLSearchParams(location.search).has('here')) {
  history.replaceState(null, '', location.pathname);
  setTimeout(() => $('hereBtn').click(), 300);
}
$('sheetBg').addEventListener('click', () => (!$('logSheet').hidden ? openLog(false) : $('paySheet').hidden ? closeSettings() : closePay()));
$('closeSettings').addEventListener('click', () => closeSettings());

function setGbgState([msg, cls]) {
  const el = $('gbgState');
  el.textContent = msg;
  el.className = 'hint ' + (cls || '');
}
loadSnapshot().then((snap) => {
  if (snap) setGbgState([`Göteborgs data: uppdaterad ${new Date(snap.generated).toLocaleDateString('sv-SE', { day: 'numeric', month: 'short' })} – ingen egen nyckel behövs.`, 'ok']);
});
function closeSettings() {
  const prevRadius = settings.radius;
  settings.navApp = $('navApp').value;
  settings.payApp = $('payApp').value;
  settings.radius = Number($('radius').value);
  settings.payReminder = $('payReminderOpt').checked;
  if (!settings.payReminder) stopTrip();
  Object.entries(settings).forEach(([k, v]) => store.set(k === 'payApp' ? 'payApp2' : k, v));
  openSettings(false);
  if (!state.dest) return;
  if (prevRadius !== settings.radius) chooseDest(state.dest);
  else render(); // uppdatera Kör-länkar för ny kartapp
}

// ---------- Parkeringslogg, kundadresser och betalningspåminnelse (sparas i telefonen) ----------
const getLog = () => store.get('log', []);
const setLog = (log) => store.set('log', log);
// Kund/jobb: sparat namn för målet om det är en kundadress
function currentClient() {
  const d = state.dest;
  if (!d || d.isHere) return '';
  return findFavorite(store.get('favs', []), d.lat, d.lon)?.name || '';
}
function recordGo(p) {
  const entry = newEntry(p, { start: arrival(), durMin: state.dur, client: currentClient(), dest: state.dest?.isHere ? '' : state.dest?.label || '' });
  setLog(addEntry(getLog(), entry));
  if (settings.payReminder && needsPayment(entry)) startTrip(entry);
}
function recordPaid(p) {
  const log = getLog();
  const hit = findRecent(log, p.id);
  if (hit) setLog(markPaid(log, hit.id));
  else setLog(addEntry(log, { ...newEntry(p, { start: arrival(), durMin: state.dur, client: currentClient(), dest: state.dest?.label || '' }), paid: true, paidAt: new Date().toISOString() }));
  const trip = store.get('trip', null);
  if (trip && trip.placeId === p.id) stopTrip();
  hidePayReminder();
}
document.addEventListener('click', (e) => {
  const a = e.target.closest?.('a[data-go-id]');
  if (!a) return;
  const p = state.all.find((x) => x.id === a.dataset.goId);
  if (p) recordGo(p);
});

// Glömt betala: medan Parkera lever följs positionen. Framme vid betalplatsen och sedan iväg utan
// att ha tryckt Betala → notis/vibration/banner. (Bakgrundsnotiser när appen är stängd kräver en
// riktig app – se roadmap.)
let tripWatch = null;
function startTrip(entry) {
  store.set('trip', { ...entry, state: 'driving' });
  try { if ('Notification' in window && Notification.permission === 'default') Notification.requestPermission().catch(() => {}); } catch { /* äldre webbläsare */ }
  watchTrip();
}
function stopTrip() {
  store.set('trip', null);
  if (tripWatch != null) { navigator.geolocation?.clearWatch(tripWatch); tripWatch = null; }
}
function watchTrip() {
  if (tripWatch != null || !navigator.geolocation || !store.get('trip', null)) return;
  tripWatch = navigator.geolocation.watchPosition((pos) => {
    const trip = store.get('trip', null);
    if (!trip) return stopTrip();
    const paid = getLog().find((e) => e.id === trip.id)?.paid;
    const next = tripStep({ ...trip, paid }, { lat: pos.coords.latitude, lon: pos.coords.longitude, accuracy: pos.coords.accuracy });
    if (next.state === 'done') return stopTrip();
    store.set('trip', next);
    if (next.state === 'remind') { stopTrip(); remindToPay(next, true); }
  }, () => {}, { enableHighAccuracy: true, maximumAge: 15000, timeout: 30000 });
}
function remindToPay(entry, notify) {
  if (notify) {
    try { navigator.vibrate?.([200, 100, 200]); } catch { /* ingen vibration */ }
    const body = `Du lämnade ${entry.name} utan att trycka på Betala. Har du startat parkeringen?`;
    try {
      if ('Notification' in window && Notification.permission === 'granted') {
        navigator.serviceWorker?.ready
          .then((reg) => reg.showNotification('Glöm inte att betala', { body, tag: 'parkera-pay', icon: 'icons/icon-192.png' }))
          .catch(() => new Notification('Glöm inte att betala', { body }));
      }
    } catch { /* bannern räcker */ }
  }
  showPayReminder(entry);
}
function showPayReminder(entry) {
  const box = $('payReminder');
  box.innerHTML = `<div><b>Har du betalat?</b><br>Du körde till ${escapeHtml(entry.name)} ${escapeHtml(fmtTime(entry.at))}.</div>
    <div class="row"><button type="button" class="pay" data-act="pay">Betala</button><button type="button" class="ghost" data-act="paid">Ja, betalat</button><button type="button" class="ghost" data-act="no">Parkerade inte</button></div>`;
  box.hidden = false;
  box.onclick = (e) => {
    const act = e.target.closest('button')?.dataset.act;
    if (!act) return;
    if (act === 'pay') {
      const p = state.all.find((x) => x.id === entry.placeId)
        || { id: entry.placeId, name: entry.name, lat: entry.lat, lon: entry.lon, fee: entry.fee, payCode: entry.payCode, source: entry.placeId.split('-')[0], eval: { ok: true, cost: entry.cost } };
      openPay(p);
    } else if (act === 'paid') {
      setLog(markPaid(getLog(), entry.id));
      hidePayReminder();
    } else {
      setLog(updateEntry(getLog(), entry.id, { reminded: true }));
      hidePayReminder();
    }
  };
}
function hidePayReminder() { $('payReminder').hidden = true; }
function checkUnpaid() {
  const e = unpaidReminder(getLog());
  if (e) showPayReminder(e);
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') return;
  watchTrip();
  checkUnpaid();
});

// Stjärnan vid målet: spara/ta bort kundadress
function paintFav() {
  const d = state.dest;
  const btn = $('favBtn');
  btn.hidden = !d || d.isHere;
  if (!d || d.isHere) return;
  const on = Boolean(findFavorite(store.get('favs', []), d.lat, d.lon));
  btn.textContent = on ? '★' : '☆';
  btn.setAttribute('aria-pressed', String(on));
  btn.setAttribute('aria-label', on ? 'Ta bort från kundadresser' : 'Spara som kundadress');
}
$('favBtn').addEventListener('click', () => {
  const d = state.dest;
  if (!d || d.isHere) return;
  const favs = store.get('favs', []);
  const on = findFavorite(favs, d.lat, d.lon);
  store.set('favs', on ? removeFavorite(favs, d.lat, d.lon) : addFavorite(favs, d));
  paintFav();
  if (!on) toast('Sparad som kundadress – byt namn under Logg → Kundadresser');
});
function toast(text) {
  const t = document.createElement('div');
  t.className = 'toast';
  t.textContent = text;
  document.body.appendChild(t);
  setTimeout(() => t.remove(), 3200);
}

// Loggbladet
let logTab = 'trips';
function periodRange(v, now = new Date()) {
  if (v === 'all') return [null, null];
  const y = now.getFullYear(); const m = now.getMonth();
  return v === 'last' ? [new Date(y, m - 1, 1), new Date(y, m, 1)] : [new Date(y, m, 1), new Date(y, m + 1, 1)];
}
function shownLog() { return inRange(getLog(), ...periodRange($('logPeriod').value)); }
function openLog(open = true) {
  $('logSheet').hidden = !open;
  $('sheetBg').hidden = !open;
  if (open) renderLog();
}
function renderLog() {
  document.querySelectorAll('.log-tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === logTab));
  $('logTrips').hidden = logTab !== 'trips';
  $('logFavs').hidden = logTab !== 'favs';
  // Parkeringar
  const log = shownLog();
  const ul = $('logList');
  ul.innerHTML = '';
  $('logEmpty').hidden = log.length > 0;
  let day = '';
  for (const e of log) {
    const d = fmtDate(e.start);
    if (d !== day) {
      day = d;
      const h = document.createElement('li');
      h.className = 'log-day';
      h.textContent = new Date(e.start).toLocaleDateString('sv-SE', { weekday: 'long', day: 'numeric', month: 'long' });
      ul.appendChild(h);
    }
    const end = new Date(new Date(e.start).getTime() + e.durMin * 60000);
    const li = document.createElement('li');
    li.className = 'log-row';
    li.dataset.id = e.id;
    const costTxt = e.cost == null ? 'pris okänt' : e.cost === 0 ? 'gratis' : `${e.approx ? 'ca ' : ''}${e.cost} kr`;
    const payTxt = needsPayment(e) ? (e.paid ? '<span class="tag ok">Betald</span>' : '<button type="button" class="tag warn" data-act="paid" title="Markera som betald">Ej betald</button>') : '';
    li.innerHTML = `<div class="log-main"><b>${escapeHtml(e.name)}</b>
        <small>${fmtTime(e.start)}–${fmtTime(end)} · ${escapeHtml(costTxt)}${e.payCode ? ` · zon ${escapeHtml(e.payCode)}` : ''}</small>
        <input type="text" class="client" placeholder="Kund eller jobb" value="${escapeHtml(e.client)}" maxlength="80" aria-label="Kund eller jobb"></div>
      <div class="log-side">${payTxt}<button type="button" class="close-x small" data-act="del" aria-label="Ta bort raden">✕</button></div>`;
    ul.appendChild(li);
  }
  const totals = totalsByClient(log);
  const sum = log.reduce((a, e) => a + (e.cost || 0), 0);
  $('logSum').textContent = log.length ? `${log.length} ${log.length === 1 ? 'parkering' : 'parkeringar'} · ca ${sum} kr${totals.length > 1 ? ` · ${totals.length} kunder/jobb` : ''}` : '';
  // Kundadresser
  const favs = store.get('favs', []);
  const fl = $('favList');
  fl.innerHTML = '';
  $('favEmpty').hidden = favs.length > 0;
  for (const f of favs) {
    const li = document.createElement('li');
    li.className = 'log-row';
    li.dataset.lat = f.lat;
    li.dataset.lon = f.lon;
    li.innerHTML = `<div class="log-main"><input type="text" class="fav-name" value="${escapeHtml(f.name)}" maxlength="60" aria-label="Namn på kundadressen">
        <small>${escapeHtml(f.label)}</small></div>
      <div class="log-side"><button type="button" class="ghost small" data-act="go">Sök</button><button type="button" class="close-x small" data-act="delfav" aria-label="Ta bort kundadressen">✕</button></div>`;
    fl.appendChild(li);
  }
}
$('logBtn').addEventListener('click', () => openLog(true));
$('closeLog').addEventListener('click', () => openLog(false));
$('logPeriod').addEventListener('change', renderLog);
document.querySelectorAll('.log-tabs button').forEach((b) => b.addEventListener('click', () => { logTab = b.dataset.tab; renderLog(); }));
$('logList').addEventListener('click', (e) => {
  const act = e.target.closest('button')?.dataset.act;
  const id = e.target.closest('li')?.dataset.id;
  if (!act || !id) return;
  if (act === 'del') setLog(removeEntry(getLog(), id));
  if (act === 'paid') setLog(markPaid(getLog(), id));
  renderLog();
});
$('logList').addEventListener('change', (e) => {
  if (!e.target.classList.contains('client')) return;
  setLog(updateEntry(getLog(), e.target.closest('li').dataset.id, { client: e.target.value.trim() }));
  renderLog();
});
$('favList').addEventListener('change', (e) => {
  if (!e.target.classList.contains('fav-name')) return;
  const li = e.target.closest('li');
  store.set('favs', renameFavorite(store.get('favs', []), Number(li.dataset.lat), Number(li.dataset.lon), e.target.value.trim()));
});
$('favList').addEventListener('click', (e) => {
  const act = e.target.closest('button')?.dataset.act;
  const li = e.target.closest('li');
  if (!act || !li) return;
  const f = findFavorite(store.get('favs', []), Number(li.dataset.lat), Number(li.dataset.lon));
  if (!f) return;
  if (act === 'delfav') { store.set('favs', removeFavorite(store.get('favs', []), f.lat, f.lon)); renderLog(); }
  if (act === 'go') { openLog(false); chooseDest({ label: f.label, full: f.full, lat: f.lat, lon: f.lon }); }
});
function downloadFile(name, type, text) {
  const blob = new Blob([text], { type });
  const file = typeof File === 'function' ? new File([blob], name, { type }) : null;
  // iPhone: dela-menyn (spara i Filer, mejla, öppna i Numbers). Annars en vanlig nedladdning.
  if (file && navigator.canShare?.({ files: [file] }) && isIos) {
    navigator.share({ files: [file], title: name }).catch(() => {});
    return;
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}
$('logCsv').addEventListener('click', () => {
  const log = shownLog();
  if (!log.length) return toast('Inga parkeringar i perioden');
  downloadFile(`parkeringar-${fmtDate(new Date())}.csv`, 'text/csv;charset=utf-8', toCsv(log));
  track('export');
});
$('logPrint').addEventListener('click', () => {
  const log = shownLog();
  if (!log.length) return toast('Inga parkeringar i perioden');
  const totals = totalsByClient(log);
  const company = store.get('licenseOk', null)?.company || '';
  $('printArea').innerHTML = `<h1>Parkeringar ${escapeHtml($('logPeriod').selectedOptions[0].textContent.toLowerCase())}</h1>
    <p>${escapeHtml(company)}${company ? ' · ' : ''}Utskrivet ${fmtDate(new Date())} från Parkera. Kostnader är uppskattningar – kvitton finns i betalappen.</p>
    <table><thead><tr><th>Datum</th><th>Tid</th><th>Kund/jobb</th><th>Parkering</th><th>Kostnad</th><th>Betald</th></tr></thead><tbody>
    ${log.map((e) => `<tr><td>${fmtDate(e.start)}</td><td>${fmtTime(e.start)}–${fmtTime(new Date(new Date(e.start).getTime() + e.durMin * 60000))}</td><td>${escapeHtml(e.client)}</td><td>${escapeHtml(e.name)}</td><td>${e.cost == null ? '–' : `${e.approx ? 'ca ' : ''}${e.cost} kr`}</td><td>${needsPayment(e) ? (e.paid ? 'ja' : 'nej') : ''}</td></tr>`).join('')}
    </tbody></table>
    <h2>Per kund/jobb</h2><table><tbody>${totals.map((t) => `<tr><td>${escapeHtml(t.client)}</td><td>${t.count} st</td><td>${t.cost} kr${t.unknown ? ` + ${t.unknown} med okänt pris` : ''}</td></tr>`).join('')}</tbody></table>`;
  track('print');
  window.print();
});

// Vid start: fortsätt följa en pågående resa, visa obetald parkering
watchTrip();
checkUnpaid();

// ---------- PWA ----------
if ('serviceWorker' in navigator && location.protocol === 'https:') {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}

// ---------- Sortering ----------
document.querySelectorAll('.seg button[data-sort]').forEach((b) => {
  b.classList.toggle('on', b.dataset.sort === state.sort);
  b.addEventListener('click', () => {
    state.sort = b.dataset.sort;
    store.set('sort', state.sort);
    document.querySelectorAll('.seg button[data-sort]').forEach((x) => x.classList.toggle('on', x === b));
    if (state.dest) renderList();
  });
});

// ---------- Rensa sökningen (krysset vid målet) ----------
$('clearDest').addEventListener('click', () => {
  state.req++;
  state.dest = null;
  state.all = [];
  $('results').hidden = true;
  status('');
  input.value = '';
  clearMap();
  setDetent('peek');
});

// ---------- Företaget (bara admin) ----------
initBiz();
$('bizBtn').addEventListener('click', openBiz);
$('sheetBg').addEventListener('click', () => { if (!$('biz').hidden) { $('biz').hidden = true; $('sheetBg').hidden = true; } });

// ---------- Kort + karta direkt vid start ----------
initPanel();
ensureMap();

// ---------- Licens ----------
// Kollas vid start och var 6:e timme. Saknas eller stängs licensen av låses appen.
const lockEl = $('lock');
function lock(title, msg, askCode = true) {
  $('lockTitle').textContent = title;
  $('lockMsg').textContent = msg;
  $('lockForm').hidden = !askCode;
  lockEl.hidden = false;
}
async function checkLicense({ quiet = false } = {}) {
  const token = store.get('license', '');
  const lastOk = store.get('licenseOk', null);
  if (!quiet) lock('Parkera för företag', 'Kontrollerar licensen…', false);
  const r = await verifyLicense({ token, lastOk });
  if (allowed(r.state)) {
    if (r.state === 'ok') store.set('licenseOk', { at: Date.now(), id: r.id, company: r.company, expires: r.expires, admin: r.admin });
    $('bizBtn').hidden = !(r.state === 'ok' ? r.admin : store.get('licenseOk', null)?.admin);
    lockEl.hidden = true;
    if (!sessionStorage.getItem('parkera.opened')) { sessionStorage.setItem('parkera.opened', '1'); track('open'); }
    $('licensee').textContent = `Licensierad till ${r.company}${r.expires ? ` · giltig till ${r.expires}` : ''}`;
    return true;
  }
  store.set('licenseOk', null);
  $('bizBtn').hidden = true;
  // Ingen licens: demoläget släpper in under sitt dygn
  const demo = r.state === 'none' ? demoStatus(store.get('demoStart', null)) : null;
  if (demo?.state === 'demo') {
    lockEl.hidden = true;
    showDemoBar(demo.leftMs);
    if (!sessionStorage.getItem('parkera.opened')) { sessionStorage.setItem('parkera.opened', '1'); track('demo-open'); }
    $('licensee').textContent = `Demoläge · ${fmtLeft(demo.leftMs)}`;
    return true;
  }
  $('demoBar').hidden = true;
  $('lockDemo').hidden = !(r.state === 'none' && !store.get('demoStart', null));
  if (demo?.state === 'demo-over') {
    lock('Demot är slut', 'Tack för att du provade Parkera! Vill ni fortsätta? Beställ en gratis testvecka för hela företaget, så får ni en egen länk.', true);
    return false;
  }
  const msgs = {
    none: ['Parkera för företag', 'Parkera används via ert företags licens. Öppna inbjudningslänken ni fått, eller klistra in den här.'],
    invalid: ['Ogiltig kod', 'Koden stämmer inte. Kontrollera att hela länken kom med.'],
    revoked: ['Åtkomsten är avstängd', 'Er licens för Parkera är inte aktiv längre. Kontakta den som gav er tillgång.'],
    expired: ['Licensen har gått ut', `Licensen${r.expires ? ` gällde till ${r.expires}` : ''}. Kontakta den som gav er tillgång för att förlänga.`],
    'offline-locked': ['Ingen anslutning', 'Licensen behöver kontrolleras. Anslut till internet och försök igen.'],
  };
  const [t, m] = msgs[r.state] || msgs.invalid;
  lock(t, m, r.state !== 'offline-locked');
  return false;
}
function showDemoBar(leftMs) {
  $('demoLeft').textContent = fmtLeft(leftMs);
  $('demoBar').hidden = false;
}
$('lockDemo').addEventListener('click', () => {
  if (!store.get('demoStart', null)) store.set('demoStart', Date.now());
  track('demo-start');
  checkLicense();
});
$('lockForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const t = parseToken($('lockCode').value);
  if (!t) { lock('Ogiltig kod', 'Det där ser inte ut som en inbjudningslänk från Parkera.'); return; }
  store.set('license', t.token);
  $('demoBar').hidden = true;
  $('lockCode').value = '';
  checkLicense();
});
{
  const lastOk = store.get('licenseOk', null);
  const fresh = lastOk && Date.now() - lastOk.at < RECHECK_MS && store.get('license', '');
  // Nyss godkänd: släpp in direkt och kolla i bakgrunden
  if (fresh) {
    $('licensee').textContent = `Licensierad till ${lastOk.company}`;
    $('bizBtn').hidden = !lastOk.admin;
    checkLicense({ quiet: true });
  } else checkLicense();
  setInterval(() => checkLicense({ quiet: true }), RECHECK_MS);
  document.addEventListener('visibilitychange', () => {
    const l = store.get('licenseOk', null);
    if (document.visibilityState === 'visible' && (!l || Date.now() - l.at > RECHECK_MS)) checkLicense({ quiet: true });
  });
}
