// app.js – Frammes gränssnitt och flöde. Logiken (regler, priser, källor) ligger i core.js, rules.js och sources.js.
import {
  prepare, pickOptions, applyFilters, navUrl, feeLabel, formatDistance, walkMinutes, fits,
  PAY_APPS, payAppUrl, opensDirectly, reportUrl,
} from './core.js';
import { evaluate, fmtDuration, parseMaxStay } from './rules.js';
import {
  newEntry, addEntry, findRecent, markPaid, updateEntry, removeEntry, needsPayment, inRange, totalsByClient, toCsv, toIcs,
  tripStep, unpaidReminder, addFavorite, removeFavorite, renameFavorite, findFavorite, matchFavorites, fmtDate, fmtTime,
} from './logbook.js';
import { initMap, updateMap, selectPlace, showMe, clearMap } from './map.js';
import { attachChargers, chargingText } from './nobil.js';
import { initPanel, setDetent, getDetent, coveredBottom, coveredLeft } from './panel.js';
import { parseToken, verifyLicense, allowed, RECHECK_MS, demoStatus, fmtLeft } from './license.js';
import { initBiz, openBiz } from './biz.js';
import { STATS_URL } from './config.js';
import { initIntro } from './intro.js';
import { ic, hydrateIcons } from './icons.js';
import {
  geocode, suggest, reverseGeocode, fetchOsmParkings, fetchGbgParkings, loadSnapshot, fetchCurated, fetchApcoa, fetchAimo, fetchChargers, fetchOccupancy,
  gbgCoverage,
} from './sources.js';

// Får inte visas inuti en annan sida (skydd mot klickkapning)
if (window.top !== window.self) {
  document.documentElement.innerHTML = '';
  throw new Error('Framme kan inte visas i en ram');
}
const $ = (id) => document.getElementById(id);
hydrateIcons();

// ---------- Anonym statistik per företag (bara licens-id + händelse; ingen position, inga personuppgifter) ----------
function track(e) {
  try {
    const lic = (store.get('license', '') || '').split('.')[0] || (store.get('demoStart', null) ? 'demo' : '');
    if (!STATS_URL || !lic) return;
    const body = new Blob([JSON.stringify({ l: lic, e, v: APP_VERSION })], { type: 'text/plain' });
    navigator.sendBeacon?.(`${STATS_URL.replace(/\/$/, '')}/e`, body);
  } catch { /* statistik får aldrig störa appen */ }
}
const APP_VERSION = '2.1.0';
const reportLink = (p) => reportUrl(p, { dur: state.dur, arrival: arrival().toLocaleString('sv-SE'), version: APP_VERSION });

// ---------- Inställningar (lagras lokalt i telefonen; nycklarna heter fortfarande parkera.* så att inget försvinner) ----------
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
const saveSetting = (k, v) => { settings[k] = v; store.set(k === 'payApp' ? 'payApp2' : k, v); };

// Licens via länk: ?licens=<id>.<hemlighet> sparas i telefonen och tas bort ur adressfältet
let joinedByLink = false;
try {
  const params = new URLSearchParams(location.search);
  const fromUrl = params.get('licens');
  if (fromUrl && parseToken(fromUrl)) {
    joinedByLink = store.get('license', '') !== parseToken(fromUrl).token;
    store.set('license', parseToken(fromUrl).token);
  }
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

const DURS = [30, 60, 120, 240, 480];
const DISTS = [300, 500, 1000, 2000];
const nearestOf = (list, v) => list.reduce((a, b) => (Math.abs(b - v) < Math.abs(a - v) ? b : a));
const state = {
  dest: null,
  all: [],
  maxDist: nearestOf(DISTS, store.get('maxDist', 1000)),
  fee: 'all',
  dur: nearestOf(DURS, store.get('dur', 120)),
  onlyFits: store.get('onlyFits', true),
  needCharge: store.get('needCharge', false),
  sort: store.get('sort', 'near'),
  prh: store.get('prh', false),
  priceMax: 0, // 0 = alla priser
  arriveIn: 0, // minuter från nu, eller null när en egen tid är vald
  arriveAt: null, // Date när en egen tid är vald
  req: 0,
  loading: false,
  list: false, // visar "Fler parkeringar" i stället för de tre svaren
};

// ---------- Karta ----------
let mapStarted = false;
function ensureMap() {
  if (mapStarted) return;
  mapStarted = true;
  initMap($('map'), { onSelect: (id) => openDetailsById(id), getInsets: () => ({ bottom: coveredBottom(), left: coveredLeft() }) }).catch((e) => {
    console.warn('Kartan kunde inte laddas', e);
    $('map').innerHTML = '<p class="maperr">Kartan kunde inte laddas just nu. Svaren och listan fungerar ändå.</p>';
  });
}

// ---------- Hjälp ----------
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
function toast(text) {
  document.querySelectorAll('.toast').forEach((t) => t.remove());
  const t = document.createElement('div');
  t.className = 'toast';
  t.setAttribute('role', 'status');
  t.textContent = text;
  document.body.appendChild(t);
  setTimeout(() => t.remove(), 3300);
}
// Segmenterade val: markera knappen med rätt värde
function paintSeg(root, value, key = 'v') {
  root.querySelectorAll('button').forEach((b) => {
    const on = String(b.dataset[key]) === String(value);
    b.classList.toggle('on', on);
    b.setAttribute('aria-pressed', String(on));
  });
}
function onSeg(root, fn, key = 'v') {
  root.querySelectorAll('button').forEach((b) => b.addEventListener('click', () => { paintSeg(root, b.dataset[key], key); fn(b.dataset[key]); }));
}
const walkMin = (p) => walkMinutes(p.distance);
const walkLine = (p) => (p.distance < 30 ? 'Vid adressen' : `${walkMin(p)} min att gå`);
const shortLabel = (label) => String(label || '').split(',')[0];

// ---------- Flikar: Karta, Jobb, (Företaget), Inställningar ----------
function setView(v, { pop = true } = {}) {
  document.body.dataset.view = v;
  $('viewJobs').hidden = v !== 'jobs';
  $('viewSettings').hidden = v !== 'settings';
  $('viewCompany').hidden = v !== 'company';
  const tabs = [...document.querySelectorAll('#tabbar .tab')].filter((t) => !t.hidden);
  tabs.forEach((t, i) => {
    const on = t.dataset.view === v;
    if (on) t.setAttribute('aria-current', 'page'); else t.removeAttribute('aria-current');
    if (on) {
      $('tabbar').style.setProperty('--i', i);
      if (pop) { t.classList.remove('pop'); void t.offsetWidth; t.classList.add('pop'); }
    }
  });
  $('tabbar').style.setProperty('--n', tabs.length);
  closeSheets();
  if (v === 'jobs') renderJobs();
  if (v === 'settings') paintSettings();
  if (v === 'company') openBiz();
  if (v === 'map') setTimeout(() => setDetent(getDetent(), { silent: true }), 0);
}
document.querySelectorAll('#tabbar .tab').forEach((t) => t.addEventListener('click', () => setView(t.dataset.view)));

// ---------- Ark (detaljer, betala, filter, ankomst, framme) ----------
const SHEETS = ['detailSheet', 'paySheet', 'filterSheet', 'arriveSheet', 'arrivedSheet'];
// Ett ark som stängs tonar ut först (0,2 s) och döljs sedan
const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
let sheetTimer = null;
function stopClosing() {
  clearTimeout(sheetTimer);
  sheetTimer = null;
  [...SHEETS, 'sheetBg'].forEach((s) => $(s).classList.remove('closing'));
}
function openSheet(id) {
  stopClosing();
  SHEETS.forEach((s) => { if (s !== id) $(s).hidden = true; });
  $(id).hidden = false;
  $(id).scrollTop = 0;
  $('sheetBg').hidden = false;
}
function closeSheets() {
  selectPlace(null, { move: false });
  const open = [...SHEETS, 'sheetBg'].filter((s) => !$(s).hidden);
  if (!open.length || sheetTimer) return;
  const hide = () => { open.forEach((s) => { $(s).hidden = true; }); stopClosing(); };
  if (calm()) { hide(); return; }
  open.forEach((s) => $(s).classList.add('closing'));
  sheetTimer = setTimeout(hide, 200);
}

// Segmentknappar: en tumme glider till valet (designsystem 2.1)
function segInd(seg) {
  const btns = [...seg.querySelectorAll(':scope > button')];
  if (btns.length < 2) return;
  let ind = seg.querySelector(':scope > .seg-ind');
  if (!ind) { ind = document.createElement('i'); ind.className = 'seg-ind'; ind.setAttribute('aria-hidden', 'true'); seg.prepend(ind); seg.classList.add('has-ind'); }
  const i = btns.findIndex((b) => b.classList.contains('on') || b.getAttribute('aria-pressed') === 'true');
  ind.classList.toggle('off', i < 0);
  seg.style.setProperty('--n', btns.length);
  if (i >= 0) seg.style.setProperty('--i', i);
}
function watchSegs(root = document) {
  root.querySelectorAll('.seg').forEach(segInd);
}
new MutationObserver((muts) => {
  const segs = new Set();
  for (const m of muts) {
    const t = m.target.nodeType === 1 ? m.target : m.target.parentElement;
    const seg = t?.closest?.('.seg');
    if (seg) segs.add(seg);
    if (m.type === 'childList') m.addedNodes.forEach((n) => { if (n.nodeType === 1) { if (n.matches('.seg')) segs.add(n); n.querySelectorAll?.('.seg').forEach((x) => segs.add(x)); } });
  }
  segs.forEach(segInd);
}).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'aria-pressed'] });
watchSegs();
$('sheetBg').addEventListener('click', closeSheets);
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('sheetBg').hidden) closeSheets(); });
// Dra ner ett ark i greppet för att stänga det
SHEETS.forEach((id) => {
  const grab = $(id).querySelector('.grab');
  let y0 = null;
  grab?.addEventListener('pointerdown', (e) => { y0 = e.clientY; });
  grab?.addEventListener('pointerup', (e) => { if (y0 != null && e.clientY - y0 > 30) closeSheets(); y0 = null; });
  grab?.addEventListener('click', () => { if (y0 == null) closeSheets(); });
});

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
  setDetent('full');
  if (!input.value.trim()) showRecentAsSuggestions();
  else if (sugItems.length) sugBox.hidden = false;
});
input.addEventListener('blur', () => setTimeout(() => {
  if (document.activeElement === input) return;
  setSearching(false);
  hideSuggestions();
  // Tangentbordet stängt utan sökning: kortet åker ner igen så att kartan och knapparna syns
  if (!state.dest && getDetent() === 'full' && document.activeElement !== input) setDetent('half');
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
  if (sugBox.hidden || !sugItems.length || sugItems.every((h) => h.searchAll || h.kind === 'recent')) showSuggestions(localMatches(q, true), q);
  let hits = [];
  try {
    hits = await suggest(q, mine.signal);
  } catch (err) {
    if (err.name === 'AbortError' && mine !== sugCtrl) return; // ersatt av en nyare sökning
    console.warn('Förslag misslyckades', err);
  }
  if (mine !== sugCtrl || input.value.trim() !== q) return; // gammalt svar
  showSuggestions(hits.length ? [...favRows(q), ...hits.map((h) => ({ ...h, kind: 'place' })), searchRow(q)] : localMatches(q), q);
}

// Sparade kunder först, sedan senaste, sedan en rad som gör en bredare sökning
function favRows(q) {
  return matchFavorites(store.get('favs', []), q).slice(0, 4)
    .map((f) => ({ label: f.label, full: f.full, lat: f.lat, lon: f.lon, title: f.name, sub: f.name === shortLabel(f.label) ? f.label.split(',').slice(1).join(',').trim() : f.label, kind: 'fav' }));
}
const recentRow = (r) => ({ ...r, title: shortLabel(r.label), sub: r.label.split(',').slice(1).join(',').trim() || 'Senaste', kind: 'recent' });
function localMatches(q, loading = false) {
  const lq = q.toLowerCase();
  const recent = store.get('recent', []).filter((r) => r.label.toLowerCase().includes(lq)).slice(0, 3).map(recentRow);
  return [...favRows(q), ...recent, searchRow(q, loading)];
}
function searchRow(q, loading = false) {
  return { searchAll: true, title: `Sök efter "${q}"`, sub: loading ? 'Hämtar förslag…' : 'Adresser, platser och företag', kind: 'search' };
}
const SUG_ICON = { fav: 'star', recent: 'clock', search: 'search', place: 'pin' };

function showSuggestions(hits, q = '') {
  sugItems = hits;
  sugActive = hits.length ? 0 : -1;
  sugBox.innerHTML = '';
  if (!hits.length) {
    sugBox.innerHTML = '<li class="sug none">Inga förslag. Tryck Sök för att söka bredare.</li>';
    sugBox.hidden = !q;
    return;
  }
  hits.forEach((h, i) => {
    const li = document.createElement('li');
    li.className = 'sug';
    li.setAttribute('role', 'option');
    li.innerHTML = `<span class="round">${ic(SUG_ICON[h.kind] || 'pin')}</span><span class="grow"><b>${highlight(h.title || h.label, q)}</b>${h.sub ? `<small>${escapeHtml(h.sub)}</small>` : ''}</span>`;
    // pointerdown hinner före blur – annars stängs listan innan klicket registreras
    li.addEventListener('pointerdown', (e) => { e.preventDefault(); pick(i); });
    sugBox.appendChild(li);
  });
  paintActive();
  sugBox.hidden = false;
}
function paintActive() {
  [...sugBox.children].forEach((li, i) => li.classList.toggle('on', i === sugActive && sugItems.length > 1 && Boolean(input.value.trim())));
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
    .map(recentRow);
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
  status('Söker adressen…', { spin: true });
  try {
    const hits = await geocode(q);
    if (!hits.length) return status('Hittade inte adressen. Lägg till staden, till exempel "Vasagatan 22, Göteborg".', { err: true });
    if (hits.length === 1) return chooseDest(hits[0]);
    status('');
    setDetent('full');
    showSuggestions(hits.map((h) => ({ ...h, title: h.label, sub: h.full, kind: 'place' })));
  } catch (err) {
    console.error(err);
    status('Adressökningen svarar inte just nu. Försök igen om en stund.', { err: true });
  }
}

// ---------- Röstsökning (där telefonen har taligenkänning) ----------
{
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (SR) {
    $('micBtn').hidden = false;
    let rec = null;
    $('micBtn').addEventListener('click', () => {
      if (rec) { rec.abort(); return; }
      rec = new SR();
      rec.lang = 'sv-SE';
      rec.interimResults = false;
      rec.maxAlternatives = 1;
      $('micBtn').classList.add('on');
      $('micBtn').setAttribute('aria-label', 'Lyssnar… tryck för att avbryta');
      rec.onresult = (e) => {
        const text = e.results?.[0]?.[0]?.transcript?.trim();
        if (text) { input.value = text; broadSearch(text); }
      };
      rec.onerror = (e) => { if (e.error === 'not-allowed') toast('Framme behöver mikrofonen för att höra adressen'); };
      rec.onend = () => { rec = null; $('micBtn').classList.remove('on'); $('micBtn').setAttribute('aria-label', 'Säg adressen'); };
      try { rec.start(); } catch { rec = null; $('micBtn').classList.remove('on'); }
    });
  }
}

// ---------- Parkera här och Min position ----------
function locate(onPos) {
  if (!navigator.geolocation) return status('Den här webbläsaren kan inte dela position.', { err: true });
  navigator.geolocation.getCurrentPosition(
    (pos) => onPos(pos.coords.latitude, pos.coords.longitude),
    (err) => {
      const msg = err.code === 1
        ? 'Platsen är avstängd. Slå på plats för Safari (Inställningar → Integritet → Platstjänster), eller sök på en adress.'
        : 'Kunde inte hitta din position. Försök igen utomhus, eller sök på en adress.';
      status(msg, { err: true });
    },
    { enableHighAccuracy: true, timeout: 10000, maximumAge: 30000 },
  );
}
$('hereBtn').addEventListener('click', () => {
  hideSuggestions();
  status('Hämtar din position…', { spin: true });
  locate(async (lat, lon) => {
    const dest = { label: 'Här', full: '', lat, lon, isHere: true };
    chooseDest(dest);
    const street = await reverseGeocode(lat, lon);
    if (street && state.dest === dest) {
      dest.label = `Nära ${street}`;
      paintDestHead();
    }
  });
});
$('locateBtn').addEventListener('click', () => {
  ensureMap();
  locate((lat, lon) => { status(''); showMe(lon, lat); $('locateBtn').classList.add('on'); });
});

// ---------- Hämta parkeringar (visar första källan direkt, fyller på med resten) ----------
function setMode(mode) {
  document.body.dataset.mode = mode;
  $('results').hidden = mode !== 'results';
}
async function chooseDest(dest) {
  const req = ++state.req;
  state.dest = dest;
  state.list = false;
  track('search');
  input.blur();
  setView('map', { pop: false });
  setMode('results');
  closeSheets();
  state.all = [];
  input.value = '';
  if (!dest.isHere) saveRecent(dest);
  paintFav();
  paintDestHead();
  state.loading = true;
  renderAnswers();
  paintListMode();
  setDetent('half');
  status('');

  const radius = Number(settings.radius) || 1500;
  const parts = { osm: null, gbg: null, cur: null, apcoa: null, aimo: null, ev: null, occ: null };
  $('coverage').hidden = true;
  gbgCoverage(dest.lat, dest.lon).then((covered) => {
    if (req === state.req) { $('coverage').hidden = covered !== false; setDetent(getDetent(), { silent: true }); }
  });
  let pending = 2;
  let errors = 0;

  fetchCurated(dest.lat, dest.lon, radius).then((items) => { parts.cur = items; if (items.length) merge(); });
  fetchApcoa(dest.lat, dest.lon, radius).then((items) => { parts.apcoa = items; if (items.length) merge(); });
  fetchAimo(dest.lat, dest.lon, radius).then((items) => { parts.aimo = items; if (items.length) merge(); });
  // Lediga platser i P-hus just nu (bara om Frammes server finns)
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
    if (pending === 0 && !state.all.length && errors === 2) status('Kunde inte hämta parkeringar just nu. Kontrollera anslutningen och försök igen.', { err: true });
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
      if (res.transport === 'snapshot') setGbgState(res.generated);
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
function arrivalText() {
  if (state.arriveIn === 0 && !state.arriveAt) return '';
  const a = arrival();
  const sameDay = a.toDateString() === new Date().toDateString();
  return `${sameDay ? '' : a.toLocaleDateString('sv-SE', { weekday: 'short', day: 'numeric', month: 'short' }) + ' '}${hhmm(a)}`;
}
function paintDestHead() {
  if (!state.dest) return;
  $('destLabel').textContent = state.dest.isHere ? state.dest.label : shortLabel(state.dest.label);
  const when = arrivalText();
  // Ankomsttiden syns i den blå tidsknappen; detaljarket säger "från 15:34"
  $('destWhen').hidden = true;
  $('destWhen').textContent = when ? `Du kommer ${when}.` : '';
}

// Pris för hela tiden: { cls, big, small } – priset och gångtiden är det största på kortet
function priceOf(p) {
  const e = p.eval;
  const d = fmtDuration(state.dur);
  if (e && !e.ok) {
    const lim = parseMaxStay(p.maxStay);
    return { cls: 'nofit', big: lim != null ? fmtDuration(lim).replace(' ', ' ') : '✕', small: 'för kort', word: e.reason };
  }
  if (e?.cost === 0 || (!e && p.fee === 'free')) return { cls: 'free', big: '0 kr', small: d, num: '0' };
  if (e?.cost != null) return { cls: 'paid', big: `${e.cost} kr`, small: `${e.approx ? 'ca ' : ''}${d}`, num: String(e.cost) };
  if (p.fee === 'paid') return { cls: 'unknown', big: '?', small: 'avgift', num: '?' };
  return { cls: 'unknown', big: '?', small: 'okänt', num: '?' };
}
function priceBlock(p, { num = false } = {}) {
  const pr = priceOf(p);
  const big = num ? (pr.num ?? pr.big) : pr.big;
  return `<div class="ans-price"><b${big.length > 5 ? ' class="long"' : ''}>${escapeHtml(big)}</b>${num ? '' : `<span>${escapeHtml(pr.small)}</span>`}</div>`;
}
function costText(p) {
  const e = p.eval;
  const d = fmtDuration(state.dur);
  if (!e) return feeLabel(p);
  if (!e.ok) return `Passar inte: ${e.reason}`;
  if (e.cost === 0) return `${d}: gratis`;
  if (e.cost != null) return `${d}: ${e.approx ? 'ca ' : ''}${e.cost} kr${e.note ? ` (${e.note})` : ''}`;
  if (p.fee === 'paid') return 'Avgift, pris saknas';
  return 'Pris saknas';
}
const payable = (p) => p.fee === 'paid' && (p.payCode || p.easypark || p.source === 'apcoa' || p.source === 'aimo') && p.eval?.ok !== false;

// ---------- Rendering ----------
// Vill man ladda visas bara platser med laddare; annars döljs rena laddplatser (de är för elbilar)
// Platser för rörelsehindrade visas bara för den som har tillstånd
function base() {
  const list = state.prh ? state.all : state.all.filter((p) => !p.prh);
  return state.needCharge ? list.filter((p) => p.charging) : list.filter((p) => !p.evOnly);
}

function render() {
  dropPastArrival();
  evaluateAll();
  setMode('results');
  paintDestHead();
  const o = pickOptions(base());
  renderAnswers(o);
  renderList();
  renderMap(o.nearest, o.nearestFree);
  setDetent(getDetent(), { silent: true });
}

// Tre svar, alltid i samma ordning: till adressen, närmaste gratis, närmaste p-plats
function renderAnswers(o = null) {
  const { dest } = state;
  const box = $('options');
  box.innerHTML = '';
  if (!dest) return;
  if (!dest.isHere) box.append(destCard(dest));
  const waiting = state.loading && !state.all.length;
  const { nearest = null, nearestFree = null, nearestTitle = '' } = o || {};
  const radius = formatDistance(Number(settings.radius) || 1500);
  box.append(
    nearestFree ? answerCard(nearestFree, 'Gratis, närmast')
      : waiting || (state.loading && !nearestFree) ? skeletonCard()
        : noneCard('0', `Ingen gratis inom ${radius}`, `Välj kortare tid än ${fmtDuration(state.dur)} eller sök längre bort.`),
    nearest ? answerCard(nearest, nearestTitle === 'Annan parkering' ? 'Annan p-plats' : 'Närmaste p-plats')
      : waiting ? skeletonCard()
        : noneCard('P', 'Ingen p-plats hittad', `Ingen plats där du får stå ${fmtDuration(state.dur)} inom ${radius}.`),
  );
  const n = applyFilters(base(), { maxDistance: Infinity }).length;
  $('moreLabel').textContent = n ? `Fler parkeringar (${n})` : 'Fler parkeringar';
  $('moreBtn').hidden = waiting;
}
function driveBtn(target, label, place = null) {
  const a = document.createElement('a');
  a.className = 'btn btn--drive';
  a.href = navUrl(settings.navApp, target.lat, target.lon, label);
  a.target = '_blank';
  a.rel = 'noopener';
  a.innerHTML = `${ic('arrow')}<span>Kör</span>`;
  a.setAttribute('aria-label', `Kör till ${label}`);
  a.addEventListener('click', () => { track('go'); if (place) recordGo(place); toast(`Öppnar ${NAV_NAMES[settings.navApp] || 'kartappen'}`); });
  return a;
}
const NAV_NAMES = { apple: 'Apple Kartor', google: 'Google Maps', waze: 'Waze' };
function payBtn(p, cls = 'btn btn--pay') {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = cls;
  b.textContent = 'Betala';
  b.addEventListener('click', () => openPay(p));
  return b;
}
function destCard(dest) {
  const div = document.createElement('div');
  div.className = 'ans ans--dest';
  div.innerHTML = `<div class="ans-price"><span class="dot"></span></div>
    <div class="ans-text"><span class="ans-kind">Till adressen</span><b>${escapeHtml(shortLabel(dest.label))}</b></div>`;
  const act = document.createElement('div');
  act.className = 'ans-act';
  act.append(driveBtn(dest, dest.label));
  div.append(act);
  return div;
}
function answerCard(p, kind) {
  const pr = priceOf(p);
  const div = document.createElement('div');
  div.className = `ans ans--${pr.cls}`;
  const k = pr.cls === 'unknown' ? (p.fee === 'paid' ? 'Avgift, pris saknas' : 'Pris saknas') : kind;
  const extra = [p.freeSpaces != null ? `${p.freeSpaces} lediga` : '', p.access === 'customers' ? 'Endast kunder' : '', p.charging && state.needCharge ? chargingText(p.charging) : ''].filter(Boolean).join(', ');
  div.innerHTML = priceBlock(p);
  const t = document.createElement('button');
  t.type = 'button';
  t.className = 'ans-text';
  t.setAttribute('aria-label', `${k}: ${p.name}. Visa detaljer`);
  t.innerHTML = `<span class="ans-kind">${escapeHtml(k)}</span><b>${escapeHtml(walkLine(p))}</b>
    <span class="ans-where"><span>${escapeHtml(p.name)}</span>${ic('chev')}</span>${extra ? `<span class="ans-extra">${escapeHtml(extra)}</span>` : ''}`;
  t.addEventListener('click', () => openDetails(p));
  const act = document.createElement('div');
  act.className = 'ans-act';
  act.append(driveBtn(p, p.name, p));
  if (payable(p)) act.append(payBtn(p));
  div.append(t, act);
  return div;
}
function noneCard(sym, title, msg) {
  const div = document.createElement('div');
  div.className = 'ans ans--none ans--unknown';
  div.innerHTML = `<div class="ans-price"><b>${escapeHtml(sym)}</b></div><div class="ans-text"><b>${escapeHtml(title)}</b><span class="ans-where">${escapeHtml(msg)}</span></div>`;
  return div;
}
function skeletonCard() {
  const div = document.createElement('div');
  div.className = 'ans';
  div.innerHTML = '<div class="ans-price"></div><div class="ans-text"><span class="ans-kind">Söker parkering</span><span class="skel"></span><span class="skel"></span></div>';
  return div;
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

function currentFilter() {
  return { maxDistance: state.maxDist, fee: state.fee, onlyFits: state.onlyFits };
}
// Filtren i listan: avstånd, avgift, "får stå hela tiden" och pristak
function filtered(f = currentFilter(), priceMax = state.priceMax) {
  let items = applyFilters(base(), f);
  if (priceMax) items = items.filter((p) => { const c = p.eval?.cost ?? (p.fee === 'free' ? 0 : null); return c != null && c <= priceMax; });
  if (state.sort === 'price') {
    const c = (p) => (p.eval?.cost ?? (p.fee === 'free' ? 0 : 9999));
    items = [...items].sort((a, b) => (fits(b) - fits(a)) || c(a) - c(b) || a.distance - b.distance);
  }
  return items;
}
function filterCount() {
  return (state.maxDist !== 1000) + !state.onlyFits + state.prh + state.needCharge + Boolean(state.priceMax);
}

function renderList() {
  const items = filtered();
  const hidden = state.onlyFits ? filtered({ ...currentFilter(), onlyFits: false }).length - items.length : 0;
  $('hiddenCount').textContent = hidden > 0 ? `${hidden} platser med kortare maxtid döljs` : '';
  $('hiddenNote').hidden = !(hidden > 0);
  $('hiddenNote').textContent = hidden > 0 ? `${hidden} platser där du inte får stå ${fmtDuration(state.dur)} är dolda. Ändra under Filter.` : '';
  const n = filterCount();
  $('filterBtn').textContent = n ? `Filter ${n}` : 'Filter';
  $('filterApply').textContent = `Visa ${items.length} ${items.length === 1 ? 'parkering' : 'parkeringar'}`;
  const ul = $('list');
  ul.innerHTML = '';
  if (!items.length) {
    ul.innerHTML = `<li class="row empty">${state.loading ? 'Hämtar…' : 'Inga parkeringar matchar. Öka gångavståndet, välj kortare tid eller ändra filtren.'}</li>`;
  }
  items.slice(0, 40).forEach((p) => {
    const li = document.createElement('li');
    const pr = priceOf(p);
    li.className = `prow ans--${pr.cls}${fits(p) ? '' : ' nofit'}`;
    const cap = p.capacity ? `${p.capacity} platser` : p.capacityEst ? `ca ${p.capacityEst} platser` : '';
    const meta = [walkLine(p), p.freeSpaces != null ? `${p.freeSpaces} lediga` : '', p.fee === 'free' && p.maxStay && fits(p) ? `max ${p.maxStay}` : '', !p.freeSpaces && cap && p.freeSpaces == null ? cap : '']
      .filter(Boolean).join(', ');
    const tags = [p.access === 'customers' ? 'Endast kunder' : '', (p.gbgKind === 'commuter' || p.commuter) ? 'Pendelparkering' : '', p.prh ? 'Rörelsehindrade' : '', p.charging ? chargingText(p.charging) : ''].filter(Boolean).join(' · ');
    li.innerHTML = `${priceBlock(p, { num: true })}<div class="grow"><b>${escapeHtml(p.name)}</b><small>${escapeHtml(meta)}</small>`
      + `${tags ? `<small>${escapeHtml(tags)}</small>` : ''}`
      + `${!fits(p) && p.eval?.reason ? `<span class="warn">${ic('warn')}Passar inte: ${escapeHtml(p.eval.reason)}</span>` : ''}</div>`;
    const go = document.createElement('a');
    go.className = 'go';
    go.href = navUrl(settings.navApp, p.lat, p.lon, p.name);
    go.target = '_blank';
    go.rel = 'noopener';
    go.innerHTML = ic('arrow');
    go.setAttribute('aria-label', `Kör till ${p.name}`);
    go.addEventListener('click', (e) => { e.stopPropagation(); track('go'); recordGo(p); toast(`Öppnar ${NAV_NAMES[settings.navApp] || 'kartappen'}`); });
    li.append(go);
    li.addEventListener('click', () => openDetails(p));
    ul.appendChild(li);
  });
  $('coverNote').replaceChildren(state.all.length ? coverageNote() : '');
}

function renderMap(nearest, nearestFree) {
  ensureMap();
  const { dest } = state;
  const fitTo = [[dest.lon, dest.lat]];
  const parkings = filtered().slice(0, 80);
  for (const x of [nearest, nearestFree]) if (x && !parkings.includes(x)) parkings.push(x);
  updateMap({
    dest,
    fitTo,
    parkings: parkings.map((p) => {
      const focus = p === nearest || p === nearestFree;
      const pr = priceOf(p);
      if (focus) fitTo.push([p.lon, p.lat]);
      const cls = fits(p) ? pr.cls : 'nofit';
      return {
        p,
        fits: fits(p),
        focus,
        cls: cls === 'nofit' ? 'unknown' : cls,
        label: cls === 'free' ? '0' : cls === 'paid' ? 'kr' : '?',
        bubble: focus ? (pr.cls === 'unknown' ? '?' : pr.big) : null,
      };
    }),
  });
}

// ---------- Detaljer för en parkering ----------
function typeText(p) {
  if (p.gbgKind === 'private' || /p-hus|garage|parkeringshus/i.test(p.name || '')) return 'P-hus eller anläggning';
  if (p.gbgKind === 'commuter' || p.commuter) return 'Pendelparkering';
  if (p.geom?.type === 'LineString' || p.geom?.type === 'MultiLineString') return 'Gatuparkering';
  return 'Parkering';
}
function ruleLines(p) {
  const lines = [];
  const e = p.eval;
  if (p.fee === 'paid' && p.price) lines.push(['clock', p.price]);
  if (p.fee === 'free' && !p.price) lines.push(['clock', 'Ingen avgift enligt källan']);
  if (p.maxStay) lines.push(['timer', `Max ${p.maxStay}`]);
  if (p.restriction) lines.push(['broom', p.restriction]);
  if (p.extra) lines.push(['info', p.extra]);
  if (e?.note) lines.push(['info', `Uppskattat: ${e.note}`]);
  if (p.access === 'customers') lines.push(['users', 'Endast för kunder']);
  if (p.prh) lines.push(['access', 'Plats för rörelsehindrade']);
  if (p.charging) lines.push(['bolt', chargingText(p.charging)]);
  if (p.payCode) lines.push(['card', `Zonkod ${p.payCode}`]);
  if (p.operator && p.operator !== p.name) lines.push(['info', `Drivs av ${p.operator}`]);
  if (!lines.length) lines.push(['warn', 'Inga priser eller regler för den här platsen'], ['clock', 'Skylten på plats gäller']);
  return lines;
}
let detailTarget = null;
function openDetailsById(id) {
  const p = state.all.find((x) => x.id === id);
  if (p) openDetails(p);
}
function openDetails(p) {
  detailTarget = p;
  track('details');
  const pr = priceOf(p);
  const body = $('detailBody');
  const cap = p.capacity || null;
  const avail = p.freeSpaces != null && cap
    ? `<span class="avail"><b>${p.freeSpaces}</b> lediga av ${cap}</span>${cap <= 40 ? `<span class="cells">${Array.from({ length: Math.min(cap, 12) }, (_, i) => `<i${i < Math.round((p.freeSpaces / cap) * Math.min(cap, 12)) ? ' class="on"' : ''}></i>`).join('')}</span>` : ''}`
    : p.freeSpaces != null ? `<span class="avail"><b>${p.freeSpaces}</b> lediga</span>`
      : cap ? `<span>${cap} platser</span>` : p.capacityEst ? `<span>Ca ${p.capacityEst} platser</span>` : '<span class="muted">Antal platser okänt</span>';
  const rate = pr.cls === 'free' ? 'Gratis' : pr.cls === 'paid' ? `Uppskattat för ${fmtDuration(state.dur)}` : pr.cls === 'nofit' ? 'Du får inte stå så länge' : 'Pris saknas';
  const verdict = !fits(p)
    ? `<p class="ok bad">${ic('warn')}Passar inte: ${escapeHtml(p.eval?.reason || 'platsen är full')}</p>`
    : pr.cls === 'unknown' ? `<p class="ok muted">${ic('info')}Kontrollera skylten innan du parkerar</p>`
      : `<p class="ok">${ic('check')}Passar ${escapeHtml(fmtDuration(state.dur))}${arrivalText() ? `, från ${escapeHtml(arrivalText())}` : ''}</p>`;
  const src = SOURCE_NAMES[p.source] || 'Öppna data';
  const opUrl = ['curated', 'apcoa', 'aimo'].includes(p.source) && safeUrl(p.sourceUrl);
  body.innerHTML = `
    <div class="dhead"><div class="grow"><h2>${escapeHtml(p.name)}</h2><p>${escapeHtml(typeText(p))}, ${escapeHtml(walkLine(p).toLowerCase())}</p></div>
      <button type="button" class="round" data-act="close" aria-label="Stäng">${ic('close')}</button></div>
    <div class="facts ans--${pr.cls}">${priceBlock(p)}<div class="grow"><span>${escapeHtml(rate)}</span>${avail}</div></div>
    ${verdict}
    <div class="card rules"><span class="sec">Regler på platsen</span>${ruleLines(p).map(([i, t]) => `<div class="rule">${ic(i)}<span>${escapeHtml(t)}</span></div>`).join('')}</div>
    <p class="srcline">${escapeHtml(src)}${p.checked ? `, kollat ${escapeHtml(p.checked)}` : ''}${p.geomEst ? '. Ytan på kartan är ungefärlig' : ''}.
      ${opUrl ? `<a href="${escapeHtml(opUrl)}" target="_blank" rel="noopener noreferrer">Operatörens prislista</a> · ` : ''}<a href="${escapeHtml(reportLink(p))}" target="_blank" rel="noopener noreferrer">Rapportera fel</a></p>
    <p class="srcline">Priset är Frammes uppskattning. Skylten på plats gäller alltid.</p>`;
  const acts = document.createElement('div');
  acts.className = 'dacts';
  if (payable(p)) acts.append(payBtn(p, 'btn btn--pay'));
  acts.append(driveBtn(p, p.name, p));
  body.append(acts);
  body.querySelector('[data-act="close"]').addEventListener('click', closeSheets);
  openSheet('detailSheet');
  selectPlace(p.id);
}

// ---------- Hur länge och när ----------
function paintDur() {
  document.querySelectorAll('#durBar .chip[data-min]').forEach((b) => {
    const on = Number(b.dataset.min) === state.dur;
    b.classList.toggle('on', on);
    b.setAttribute('aria-pressed', String(on));
  });
}
document.querySelectorAll('#durBar .chip[data-min]').forEach((b) =>
  b.addEventListener('click', () => {
    state.dur = Number(b.dataset.min);
    store.set('dur', state.dur);
    paintDur();
    if (state.dest) render();
  }),
);
paintDur();

function paintArrive() {
  document.querySelectorAll('#arriveBar .chip[data-in]').forEach((b) => {
    const on = !state.arriveAt && Number(b.dataset.in) === state.arriveIn;
    b.classList.toggle('on', on);
  });
  $('arrivePickBtn').classList.toggle('on', Boolean(state.arriveAt));
  const t = arrivalText();
  $('arrivePickLabel').textContent = state.arriveAt ? t : 'Välj tid';
  $('arriveChip').textContent = t || 'Nu';
  $('arriveChip').classList.toggle('later', Boolean(t));
  $('arriveChip').setAttribute('aria-label', t ? `Du kommer ${t}. Ändra` : 'Du kommer nu. Ändra');
  if (state.dest) paintDestHead();
}
$('arriveChip').addEventListener('click', () => { paintArrive(); openSheet('arriveSheet'); });
$('closeArrive').addEventListener('click', closeSheets);
document.querySelectorAll('#arriveBar .chip[data-in]').forEach((b) =>
  b.addEventListener('click', () => {
    state.arriveAt = null;
    state.arriveIn = Number(b.dataset.in);
    paintArrive();
    closeSheets();
    if (state.dest) render();
  }),
);
const isTouch = matchMedia('(pointer: coarse)').matches;
if (!isTouch) document.documentElement.classList.add('no-touch');
$('arrivePickBtn').addEventListener('click', (e) => {
  if (e.target === $('arrivePick')) return;
  // Dator: öppna väljaren via kod. Mobil: inputen ligger ovanpå knappen och tar trycket själv.
  prefillPicker();
  try { $('arrivePick').showPicker(); } catch { $('arrivePick').focus(); }
});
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
  closeSheets();
  if (state.dest) render();
});
paintArrive();

// ---------- Fler parkeringar och filter ----------
function paintListMode() {
  $('answersView').hidden = state.list;
  $('listView').hidden = !state.list;
}
$('moreBtn').addEventListener('click', () => { state.list = true; paintListMode(); setDetent('full'); $('panelBody').scrollTop = 0; });
$('closeList').addEventListener('click', () => { state.list = false; paintListMode(); setDetent('half'); $('panelBody').scrollTop = 0; });
paintSeg($('feeSeg'), state.fee, 'fee');
onSeg($('feeSeg'), (v) => { state.fee = v; refreshListAndMap(); }, 'fee');
paintSeg($('sortSeg'), state.sort, 'sort');
onSeg($('sortSeg'), (v) => { state.sort = v; store.set('sort', v); if (state.dest) renderList(); }, 'sort');
const refreshListAndMap = () => { if (state.dest) { renderList(); const o = pickOptions(base()); renderMap(o.nearest, o.nearestFree); } };

function paintFilters() {
  paintSeg($('distSeg'), state.maxDist);
  paintSeg($('priceSeg'), state.priceMax);
  $('onlyFits').checked = state.onlyFits;
  $('prh').checked = state.prh;
  $('needCharge').checked = state.needCharge;
  $('setPrh').checked = state.prh;
  $('setCharge').checked = state.needCharge;
}
$('filterBtn').addEventListener('click', () => { paintFilters(); openSheet('filterSheet'); });
$('closeFilter').addEventListener('click', closeSheets);
$('filterApply').addEventListener('click', closeSheets);
onSeg($('distSeg'), (v) => { state.maxDist = Number(v); store.set('maxDist', state.maxDist); refreshListAndMap(); });
onSeg($('priceSeg'), (v) => { state.priceMax = Number(v); refreshListAndMap(); });
$('onlyFits').addEventListener('change', (e) => { state.onlyFits = e.target.checked; store.set('onlyFits', state.onlyFits); refreshListAndMap(); });
function setPrh(on) { state.prh = on; store.set('prh', on); paintFilters(); if (state.dest) render(); }
function setCharge(on) { state.needCharge = on; store.set('needCharge', on); paintFilters(); if (state.dest) render(); }
$('prh').addEventListener('change', (e) => setPrh(e.target.checked));
$('needCharge').addEventListener('change', (e) => setCharge(e.target.checked));
$('setPrh').addEventListener('change', (e) => setPrh(e.target.checked));
$('setCharge').addEventListener('change', (e) => setCharge(e.target.checked));
$('filterReset').addEventListener('click', () => {
  state.maxDist = 1000; state.onlyFits = true; state.priceMax = 0;
  store.set('maxDist', 1000); store.set('onlyFits', true);
  paintFilters();
  refreshListAndMap();
});
paintFilters();

// ---------- Betala ----------
let payTarget = null;
const payKeyFor = (p) => (p.source === 'aimo' ? 'aimo' : p.payCode ? settings.payApp : p.source === 'apcoa' && !p.easypark ? 'apcoaflow' : 'easypark');
function openPay(p) {
  payTarget = p;
  track('pay');
  // Utan zonkod (t.ex. Apcoa-anläggning) men med EasyPark: EasyPark hittar platsen själv via GPS
  const key = payKeyFor(p);
  const app = PAY_APPS[key] || PAY_APPS.pgbg;
  $('payZone').hidden = !p.payCode;
  $('payTitle').textContent = p.name;
  $('payCode').textContent = p.payCode || '';
  const cost = p.eval?.cost;
  $('payEst').hidden = cost == null;
  $('payEstLabel').textContent = `Uppskattat för ${fmtDuration(state.dur)}`;
  $('payEstKr').textContent = cost != null ? `${p.eval.approx ? 'ca ' : ''}${cost} kr` : '';
  $('payPrice').textContent = p.price || '';
  $('payPrice').hidden = !p.price;
  setPayLink($('payOpen'), key);
  const store_ = opensDirectly(key, isIos) ? '' : ' (App Store)';
  $('payOpen').textContent = p.payCode ? `Kopiera kod och öppna ${app.name}${store_}` : `Öppna ${app.name}${store_}`;
  $('payHow').textContent = !p.payCode ? `${p.operator || 'Anläggningen'} tar betalt i ${app.name}${p.source === 'apcoa' ? ' (eller i automat, eller på betala.apcoa.se inom 72 timmar)' : ''}. Appen hittar parkeringen via din position.` : key === 'pgbgShortcut'
    ? 'Koden kopieras och genvägen "Betala parkering" öppnar appen. Klistra in koden i appens sökfält. Saknas genvägen? Se Inställningar → Betalning.'
    : key === 'aimo' ? 'Koden kopieras. Välj zonen i Aimo-appen, eller betala med sms enligt skylten.'
      : key === settings.payApp ? `${app.name} är ditt förval och fungerar här. Klistra in koden i appens sökfält.` : `Klistra in koden i ${app.name}s sökfält.`;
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
  box.innerHTML = 'Byt app: ';
  others.forEach((k, i) => {
    const link = document.createElement('a');
    link.textContent = PAY_APPS[k].name;
    setPayLink(link, k);
    box.append(link, document.createTextNode(i < others.length - 2 ? ', ' : i === others.length - 2 ? ' eller ' : ''));
  });
  openSheet('paySheet');
}
function setPayLink(a, key) {
  a.href = payAppUrl(key, isIos);
  // Universal Links öppnar appen bäst i samma flik; appbutiken i ny flik
  if (opensDirectly(key, isIos)) { a.removeAttribute('target'); a.removeAttribute('rel'); }
  else { a.target = '_blank'; a.rel = 'noopener'; }
  a.onclick = () => { copyCode(); if (payTarget) { recordPaid(payTarget); startParked(payTarget, key); } };
}
async function copyCode() {
  try { await navigator.clipboard.writeText(payTarget?.payCode || ''); return true; } catch { return false; }
}
$('closePay').addEventListener('click', closeSheets);
$('calBtn').addEventListener('click', () => {
  const p = payTarget;
  if (!p) return;
  downloadFile(`parkering-${fmtDate(arrival())}.ics`, 'text/calendar;charset=utf-8',
    toIcs({ name: p.name, start: arrival(), durMin: state.dur, payCode: p.payCode, lat: p.lat, lon: p.lon }));
  track('calendar');
});

// ---------- Pågående parkering: tid kvar (Framme ser inte betalningen – tiden är den du valde) ----------
function startParked(p, key) {
  const start = arrival();
  store.set('parked', {
    placeId: p.id, name: p.name, lat: p.lat, lon: p.lon, payCode: p.payCode || '', key: key || payKeyFor(p),
    start: start.toISOString(), until: new Date(start.getTime() + state.dur * 60000).toISOString(),
  });
  paintParked();
}
function walkUrl(lat, lon, label) {
  const ll = `${lat.toFixed(6)},${lon.toFixed(6)}`;
  if (settings.navApp === 'google' || (!isApple && settings.navApp === 'waze')) return `https://www.google.com/maps/dir/?api=1&destination=${ll}&travelmode=walking`;
  return `https://maps.apple.com/?daddr=${ll}&dirflg=w${label ? `&q=${encodeURIComponent(label)}` : ''}`;
}
function paintParked() {
  const box = $('parkedCard');
  const pk = store.get('parked', null);
  const now = Date.now();
  if (!pk || now - new Date(pk.until).getTime() > 2 * 3600 * 1000) {
    if (pk) store.set('parked', null);
    box.hidden = true;
    return;
  }
  const start = new Date(pk.start).getTime();
  const end = new Date(pk.until).getTime();
  const left = Math.round((end - now) / 60000);
  const over = left < 0;
  const h = Math.floor(Math.abs(left) / 60);
  const m = Math.abs(left) % 60;
  const t = `${h ? `${h} h ` : ''}${m} min`;
  const pct = Math.max(0, Math.min(100, ((now - start) / Math.max(1, end - start)) * 100));
  const app = PAY_APPS[pk.key];
  box.innerHTML = `<h3>Parkerad på ${escapeHtml(pk.name)}</h3>
    <div class="timer${over ? ' over' : ''}"><b class="figure">${over ? `${t}` : t}</b><span>${over ? 'över tiden' : 'kvar'}</span></div>
    <div class="bar"><i style="width:${pct.toFixed(0)}%"></i></div>
    <p class="note">Till ${hhmm(new Date(end))}. Framme ser inte betalningen, tiden bygger på det du valde.</p>
    <div class="two"><a class="btn btn--primary" data-act="extend"></a><a class="btn btn--quiet" data-act="walk" target="_blank" rel="noopener">${ic('walk')}Gå till bilen</a></div>
    <button type="button" class="link link--big" data-act="end">Avsluta parkering</button>`;
  const ext = box.querySelector('[data-act="extend"]');
  if (app) {
    payTarget = { id: pk.placeId, name: pk.name, payCode: pk.payCode, lat: pk.lat, lon: pk.lon };
    ext.href = payAppUrl(pk.key, isIos);
    if (!opensDirectly(pk.key, isIos)) { ext.target = '_blank'; ext.rel = 'noopener'; }
    ext.textContent = `Förläng i ${app.name}`;
    ext.onclick = () => { copyCode(); };
  } else ext.hidden = true;
  box.querySelector('[data-act="walk"]').href = walkUrl(pk.lat, pk.lon, pk.name);
  box.querySelector('[data-act="end"]').onclick = () => { store.set('parked', null); paintParked(); setDetent(getDetent(), { silent: true }); };
  box.hidden = false;
}
setInterval(() => { if (!$('parkedCard').hidden || store.get('parked', null)) paintParked(); }, 30000);

// ---------- Startkortet: sparade kunder och senaste ----------
function renderHome() {
  const box = $('homeList');
  const favs = store.get('favs', []);
  const recent = store.get('recent', []).filter((r) => !favs.some((f) => Math.abs(f.lat - r.lat) < 1e-5 && Math.abs(f.lon - r.lon) < 1e-5));
  const row = (icon, title, sub, dest, tag = '') => {
    const li = document.createElement('li');
    li.className = 'row';
    li.dataset.go = '1';
    li.innerHTML = `<span class="round">${ic(icon)}</span><span class="grow"><b>${escapeHtml(title)}</b><small>${escapeHtml(sub)}</small></span>${tag}${ic('chev', 'sm')}`;
    li.addEventListener('click', () => chooseDest(dest));
    return li;
  };
  const parts = [];
  if (favs.length) {
    const head = document.createElement('div');
    head.className = 'headrow';
    head.innerHTML = '<h3>Sparade kunder</h3>';
    if (favs.length > 4) {
      const all = document.createElement('button');
      all.type = 'button';
      all.className = 'link link--big';
      all.textContent = `Alla ${favs.length}`;
      all.addEventListener('click', () => { jobsTab = 'favs'; setView('jobs'); });
      head.append(all);
    }
    const ul = document.createElement('ul');
    ul.className = 'card rows';
    favs.slice(0, 4).forEach((f) => ul.append(row('star', f.name, f.name === shortLabel(f.label) ? f.label.split(',').slice(1).join(',').trim() || f.label : shortLabel(f.label), f)));
    parts.push(head, ul);
  }
  if (recent.length) {
    const head = document.createElement('div');
    head.className = 'headrow';
    head.innerHTML = '<h3>Senaste</h3>';
    const ul = document.createElement('ul');
    ul.className = 'card rows';
    recent.slice(0, favs.length ? 2 : 4).forEach((r) => ul.append(row('clock', shortLabel(r.label), r.label.split(',').slice(1).join(',').trim() || 'Senaste', r)));
    parts.push(head, ul);
  }
  if (!parts.length) {
    const m = document.createElement('div');
    m.className = 'msg';
    m.innerHTML = `<span class="round">${ic('star')}</span><div class="grow"><b>Spara dina kunder</b><p>Sök en kunds adress och tryck på stjärnan. Då ligger kunden här, ett tryck från parkeringen.</p></div>`;
    parts.push(m);
  }
  box.replaceChildren(...parts);
}

// ---------- Senaste sökningar ----------
function saveRecent(d) {
  const list = store.get('recent', []).filter((r) => r.label !== d.label);
  list.unshift({ label: d.label, full: d.full, lat: d.lat, lon: d.lon });
  store.set('recent', list.slice(0, 5));
}

// ---------- Rensa sökningen (krysset vid målet) ----------
$('clearDest').addEventListener('click', () => {
  state.req++;
  state.dest = null;
  state.all = [];
  state.list = false;
  setMode('home');
  status('');
  input.value = '';
  clearMap();
  closeSheets();
  renderHome();
  paintParked();
  setDetent('half');
});

// ---------- Inställningar ----------
function paintSettings() {
  paintSeg($('navSeg'), settings.navApp);
  paintSeg($('radiusSeg'), settings.radius);
  paintSeg($('themeSeg'), store.get('theme', 'auto'));
  $('payApp').value = settings.payApp;
  $('payReminderOpt').checked = settings.payReminder;
  paintHowto();
  paintFilters();
}
onSeg($('navSeg'), (v) => { saveSetting('navApp', v); if (state.dest) render(); });
onSeg($('radiusSeg'), (v) => { saveSetting('radius', Number(v)); if (state.dest) chooseDest(state.dest); });
onSeg($('themeSeg'), (v) => { store.set('theme', v); window.frammeTheme?.apply(); });
const paintHowto = () => { $('shortcutHowto').hidden = $('payApp').value !== 'pgbgShortcut' || !isIos; };
$('payApp').addEventListener('change', () => { saveSetting('payApp', $('payApp').value); paintHowto(); $('shortcutHowto').open = $('payApp').value === 'pgbgShortcut'; });
$('payReminderOpt').addEventListener('change', (e) => { saveSetting('payReminder', e.target.checked); if (!e.target.checked) stopTrip(); });
$('appVersion').textContent = `Framme ${APP_VERSION}`;
$('shareBtn').addEventListener('click', async () => {
  const url = location.origin + location.pathname; // aldrig med licenskod eller nycklar
  const text = 'Framme – rätt parkering vid varje adress';
  try {
    if (navigator.share) { await navigator.share({ title: 'Framme', text, url }); return; }
    await navigator.clipboard.writeText(url);
    $('shareState').textContent = 'Länken är kopierad.';
  } catch (e) {
    if (e.name !== 'AbortError') $('shareState').textContent = url;
  }
});
function setGbgState(generated) {
  $('gbgState').textContent = `Göteborgs data uppdaterad ${new Date(generated).toLocaleDateString('sv-SE', { day: 'numeric', month: 'short' })}. Uppdateras varje natt.`;
}
loadSnapshot().then((snap) => { if (snap) setGbgState(snap.generated); });

// ---------- Introduktion första gången ----------
// Hoppa över går till sista kortet; Kom igång stänger
const intro = initIntro({
  onDone: () => { store.set('introSeen', true); intro.close(); },
});
$('replayIntro').addEventListener('click', () => intro.open());
if (!store.get('introSeen', false) && !new URLSearchParams(location.search).has('here')) intro.open();

// Genväg från hemskärmen: "Parkera här" (manifest shortcut ?here=1)
if (new URLSearchParams(location.search).has('here')) {
  history.replaceState(null, '', location.pathname);
  setTimeout(() => $('hereBtn').click(), 300);
}

// ---------- Parkeringslogg, kunder och betalningspåminnelse (sparas i telefonen) ----------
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

// Glömt betala: medan Framme lever följs positionen. Framme vid betalplatsen och sedan iväg utan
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
    if (next.state === 'arrived' && trip.state !== 'arrived') maybeShowArrived();
    if (next.state === 'remind') { stopTrip(); remindToPay(next, true); }
  }, () => {}, { enableHighAccuracy: true, maximumAge: 15000, timeout: 30000 });
}

// Framme vid parkeringen: ett lugnt ark med zonkoden och en knapp som betalar
function maybeShowArrived() {
  const trip = store.get('trip', null);
  if (!trip || trip.state !== 'arrived' || trip.arrivedShown || document.visibilityState !== 'visible') return;
  store.set('trip', { ...trip, arrivedShown: true });
  showArrived(trip);
}
function showArrived(trip) {
  const p = state.all.find((x) => x.id === trip.placeId)
    || { id: trip.placeId, name: trip.name, lat: trip.lat, lon: trip.lon, fee: trip.fee, payCode: trip.payCode, source: String(trip.placeId).split('-')[0], eval: { ok: true, cost: trip.cost } };
  const key = payKeyFor(p);
  const app = PAY_APPS[key] || PAY_APPS.parkster;
  const body = $('arrivedBody');
  body.innerHTML = `<div class="dhead"><div class="grow"><h2 class="arrive-title"><span class="doti"></span>Framme vid ${escapeHtml(p.name)}</h2>
      ${trip.dest ? `<p>Till ${escapeHtml(shortLabel(trip.dest))}</p>` : ''}</div>
      <button type="button" class="round" data-act="close" aria-label="Stäng">${ic('close')}</button></div>
    <div class="arrive-pay">${p.payCode ? `<div class="zone zone--sm"><span>Zonkod</span><b>${escapeHtml(p.payCode)}</b></div>` : ''}
      ${trip.cost != null ? `<div class="est"><span>Uppskattat för ${escapeHtml(fmtDuration(trip.durMin || state.dur))}</span><b>${trip.cost} kr</b></div>` : ''}</div>
    <a class="btn btn--primary btn--wide" data-act="pay"></a>
    <button type="button" class="btn btn--quiet btn--wide" data-act="paid">Jag har redan betalt</button>
    <button type="button" class="link link--big" data-act="other">Visa annan parkering</button>
    <p class="note center">Kontrollera alltid zonkoden på skylten.</p>`;
  const a = body.querySelector('[data-act="pay"]');
  payTarget = p;
  setPayLink(a, key);
  a.textContent = p.payCode ? `Kopiera kod och betala i ${app.name}` : `Betala i ${app.name}`;
  body.querySelector('[data-act="close"]').onclick = closeSheets;
  body.querySelector('[data-act="paid"]').onclick = () => {
    setLog(markPaid(getLog(), trip.id));
    stopTrip();
    startParked(p, key);
    closeSheets();
    toast('Markerad som betald');
  };
  body.querySelector('[data-act="other"]').onclick = () => {
    closeSheets();
    setView('map');
    if (state.dest) { state.list = true; paintListMode(); setDetent('full'); }
  };
  openSheet('arrivedSheet');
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
  box.innerHTML = `<span class="round">${ic('bell')}</span><div class="grow"><b>Har du betalat?</b><p>Du körde till ${escapeHtml(entry.name)} ${escapeHtml(fmtTime(entry.at))}.</p>
    <div class="acts"><button type="button" class="btn btn--primary" data-act="pay">Betala</button><button type="button" class="btn btn--quiet" data-act="paid">Ja, betalat</button><button type="button" class="btn btn--quiet" data-act="no">Parkerade inte</button></div></div>`;
  box.hidden = false;
  // Påminnelsen ska synas även utan sökning: visa den i startkortet
  if (!state.dest) { setMode('results'); $('answersView').hidden = true; $('listView').hidden = true; $('destRow').hidden = true; $('durBar').hidden = true; }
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
function hidePayReminder() {
  $('payReminder').hidden = true;
  $('destRow').hidden = false;
  $('durBar').hidden = false;
  if (!state.dest) setMode('home');
  else paintListMode();
}
function checkUnpaid() {
  const e = unpaidReminder(getLog());
  if (e) showPayReminder(e);
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') return;
  watchTrip();
  maybeShowArrived();
  checkUnpaid();
  paintParked();
});

// Stjärnan vid målet: spara/ta bort kund
function paintFav() {
  const d = state.dest;
  const btn = $('favBtn');
  btn.hidden = !d || d.isHere;
  if (!d || d.isHere) return;
  const on = Boolean(findFavorite(store.get('favs', []), d.lat, d.lon));
  btn.setAttribute('aria-pressed', String(on));
  btn.setAttribute('aria-label', on ? 'Ta bort från sparade kunder' : 'Spara som kund');
}
$('favBtn').addEventListener('click', () => {
  const d = state.dest;
  if (!d || d.isHere) return;
  const favs = store.get('favs', []);
  const on = findFavorite(favs, d.lat, d.lon);
  store.set('favs', on ? removeFavorite(favs, d.lat, d.lon) : addFavorite(favs, d));
  paintFav();
  const btn = $('favBtn');
  btn.classList.remove('pop'); void btn.offsetWidth; btn.classList.add('pop');
  toast(on ? 'Borttagen från sparade kunder' : 'Sparad som kund. Byt namn under Jobb.');
});

// ---------- Jobb: kunder och mina parkeringar ----------
let jobsTab = store.get('jobsTab', 'favs');
let logPeriod = 'month';
let editFavs = false;
let openTrip = null;
function periodRange(v, now = new Date()) {
  if (v === 'all') return [null, null];
  const y = now.getFullYear(); const m = now.getMonth();
  return v === 'last' ? [new Date(y, m - 1, 1), new Date(y, m, 1)] : [new Date(y, m, 1), new Date(y, m + 1, 1)];
}
function shownLog() { return inRange(getLog(), ...periodRange(logPeriod)); }
const PERIOD_TITLE = () => {
  const now = new Date();
  if (logPeriod === 'all') return 'Alla parkeringar';
  const d = logPeriod === 'last' ? new Date(now.getFullYear(), now.getMonth() - 1, 1) : now;
  return `Parkering i ${d.toLocaleDateString('sv-SE', { month: 'long' })}`;
};
function dayTitle(d) {
  const day = new Date(d); day.setHours(0, 0, 0, 0);
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const diff = Math.round((today - day) / 864e5);
  if (diff === 0) return 'I dag';
  if (diff === 1) return 'I går';
  return day.toLocaleDateString('sv-SE', { weekday: 'long', day: 'numeric', month: 'long' });
}
function renderJobs() {
  paintSeg($('jobsSeg'), jobsTab, 'tab');
  $('logFavs').hidden = jobsTab !== 'favs';
  $('logTrips').hidden = jobsTab !== 'trips';
  paintSeg($('logPeriod'), logPeriod);
  // Kunder
  const favs = store.get('favs', []);
  const q = $('favSearch').value.trim();
  const shown = matchFavorites(favs, q);
  const fl = $('favList');
  fl.innerHTML = '';
  $('favEmpty').hidden = favs.length > 0;
  fl.hidden = !favs.length;
  $('editFavs').hidden = !favs.length;
  $('editFavs').textContent = editFavs ? 'Klar' : 'Ändra namn eller ta bort';
  $('favSearch').closest('.search').hidden = favs.length < 5;
  for (const f of shown) {
    const li = document.createElement('li');
    li.className = 'row';
    li.dataset.lat = f.lat;
    li.dataset.lon = f.lon;
    if (editFavs) {
      li.innerHTML = `<span class="grow"><input type="text" class="fav-name" value="${escapeHtml(f.name)}" maxlength="60" aria-label="Namn på kunden"><small>${escapeHtml(f.label)}</small></span>
        <button type="button" class="round" data-act="delfav" aria-label="Ta bort ${escapeHtml(f.name)}">${ic('trash')}</button>`;
    } else {
      li.dataset.go = '1';
      li.innerHTML = `<span class="grow"><b>${escapeHtml(f.name)}</b><small>${escapeHtml(f.name === shortLabel(f.label) ? f.label.split(',').slice(1).join(',').trim() || f.label : f.label)}</small></span>
        <button type="button" class="go" data-act="go" aria-label="Visa parkering vid ${escapeHtml(f.name)}">${ic('arrow')}</button>`;
    }
    fl.appendChild(li);
  }
  if (favs.length && !shown.length) fl.innerHTML = '<li class="row empty">Ingen kund matchar.</li>';
  // Mina parkeringar
  const log = shownLog();
  const box = $('logList');
  box.innerHTML = '';
  $('logEmpty').hidden = log.length > 0;
  const sum = log.reduce((a, e) => a + (e.cost || 0), 0);
  const totals = totalsByClient(log);
  $('logSumCard').hidden = !log.length;
  $('logSumTitle').textContent = PERIOD_TITLE();
  $('logSumKr').textContent = `${sum} kr`;
  $('logSum').textContent = `${log.length} ${log.length === 1 ? 'parkering' : 'parkeringar'}, uppskattad kostnad${totals.length > 1 ? `. ${totals.length} kunder eller jobb` : ''}.`;
  let grp = null; let day = '';
  for (const e of log) {
    const d = fmtDate(e.start);
    if (d !== day) {
      day = d;
      const g = document.createElement('div');
      g.className = 'daygrp';
      g.innerHTML = `<span class="sec">${escapeHtml(dayTitle(e.start))}</span>`;
      grp = document.createElement('ul');
      grp.className = 'card rows';
      g.append(grp);
      box.append(g);
    }
    const end = new Date(new Date(e.start).getTime() + e.durMin * 60000);
    const li = document.createElement('li');
    li.className = 'row trip tappable';
    li.dataset.id = e.id;
    const cost = e.cost == null ? '–' : `${e.approx ? 'ca ' : ''}${e.cost} kr`;
    const tag = needsPayment(e) ? (e.paid ? '<span class="tag tag--ok">Betald</span>' : '<button type="button" class="tag tag--due" data-act="paid" title="Markera som betald">Ej betald</button>') : '';
    li.innerHTML = `<span class="grow"><b>${escapeHtml(e.client || e.name)}</b><small>${e.client ? `${escapeHtml(e.name)}, ` : ''}${fmtTime(e.start)} till ${fmtTime(end)}${e.payCode ? `, zon ${escapeHtml(e.payCode)}` : ''}</small></span>
      <span class="side"><span class="amt">${escapeHtml(cost)}</span>${tag}</span>`;
    grp.append(li);
    if (openTrip === e.id) {
      const ed = document.createElement('li');
      ed.className = 'trip-edit';
      ed.dataset.id = e.id;
      ed.innerHTML = `<input type="text" class="client" placeholder="Kund eller jobb" value="${escapeHtml(e.client)}" maxlength="80" aria-label="Kund eller jobb">
        <button type="button" class="round" data-act="del" aria-label="Ta bort parkeringen">${ic('trash')}</button>`;
      grp.append(ed);
    }
  }
}
onSeg($('jobsSeg'), (v) => { jobsTab = v; store.set('jobsTab', v); renderJobs(); }, 'tab');
onSeg($('logPeriod'), (v) => { logPeriod = v; renderJobs(); });
$('favSearch').addEventListener('input', renderJobs);
$('editFavs').addEventListener('click', () => { editFavs = !editFavs; renderJobs(); });
$('addFav').addEventListener('click', () => {
  setView('map');
  if (state.dest) $('clearDest').click();
  toast('Sök kundens adress och tryck på stjärnan');
  setTimeout(() => input.focus(), 50);
});
$('logList').addEventListener('click', (e) => {
  const act = e.target.closest('button')?.dataset.act;
  const id = e.target.closest('[data-id]')?.dataset.id;
  if (!id) return;
  if (act === 'del') { setLog(removeEntry(getLog(), id)); openTrip = null; }
  else if (act === 'paid') setLog(markPaid(getLog(), id));
  else if (e.target.closest('input')) return;
  else openTrip = openTrip === id ? null : id;
  renderJobs();
});
$('logList').addEventListener('change', (e) => {
  if (!e.target.classList.contains('client')) return;
  setLog(updateEntry(getLog(), e.target.closest('[data-id]').dataset.id, { client: e.target.value.trim() }));
  renderJobs();
});
$('favList').addEventListener('change', (e) => {
  if (!e.target.classList.contains('fav-name')) return;
  const li = e.target.closest('li');
  store.set('favs', renameFavorite(store.get('favs', []), Number(li.dataset.lat), Number(li.dataset.lon), e.target.value.trim()));
  renderHome();
});
$('favList').addEventListener('click', (e) => {
  const li = e.target.closest('li');
  if (!li?.dataset.lat) return;
  const act = e.target.closest('button')?.dataset.act || (li.dataset.go ? 'go' : null);
  const f = findFavorite(store.get('favs', []), Number(li.dataset.lat), Number(li.dataset.lon));
  if (!act || !f) return;
  if (act === 'delfav') { store.set('favs', removeFavorite(store.get('favs', []), f.lat, f.lon)); renderJobs(); renderHome(); }
  if (act === 'go') chooseDest({ label: f.label, full: f.full, lat: f.lat, lon: f.lon });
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
  $('printArea').innerHTML = `<h1>${escapeHtml(PERIOD_TITLE())}</h1>
    <p>${escapeHtml(company)}${company ? ' · ' : ''}Utskrivet ${fmtDate(new Date())} från Framme. Kostnader är uppskattningar, kvitton finns i betalappen.</p>
    <table><thead><tr><th>Datum</th><th>Tid</th><th>Kund/jobb</th><th>Parkering</th><th>Kostnad</th><th>Betald</th></tr></thead><tbody>
    ${log.map((e) => `<tr><td>${fmtDate(e.start)}</td><td>${fmtTime(e.start)}–${fmtTime(new Date(new Date(e.start).getTime() + e.durMin * 60000))}</td><td>${escapeHtml(e.client)}</td><td>${escapeHtml(e.name)}</td><td>${e.cost == null ? '–' : `${e.approx ? 'ca ' : ''}${e.cost} kr`}</td><td>${needsPayment(e) ? (e.paid ? 'ja' : 'nej') : ''}</td></tr>`).join('')}
    </tbody></table>
    <h2>Per kund/jobb</h2><table><tbody>${totals.map((t) => `<tr><td>${escapeHtml(t.client)}</td><td>${t.count} st</td><td>${t.cost} kr${t.unknown ? ` + ${t.unknown} med okänt pris` : ''}</td></tr>`).join('')}</tbody></table>`;
  track('print');
  window.print();
});

// ---------- PWA ----------
if ('serviceWorker' in navigator && location.protocol === 'https:') {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}

// ---------- Företaget (bara admin) ----------
initBiz();
$('bizClose').addEventListener('click', () => setView('map'));

// ---------- Kort + karta direkt vid start ----------
setMode('home');
renderHome();
paintParked();
initPanel();
setDetent('half', { silent: true });
setView('map', { pop: false });
ensureMap();
// Vid start: fortsätt följa en pågående resa, visa obetald parkering
watchTrip();
maybeShowArrived();
checkUnpaid();

// ---------- Licens ----------
// Kollas vid start och var 6:e timme. Saknas eller stängs licensen av låses appen.
const lockEl = $('lock');
function lock(title, msg, askCode = true) {
  $('lockTitle').textContent = title;
  $('lockMsg').textContent = msg;
  $('lockForm').hidden = !askCode;
  lockEl.querySelector('.buy').hidden = !askCode;
  lockEl.hidden = false;
}
function showJoined(r) {
  const box = document.createElement('div');
  box.className = 'lock-inner';
  box.innerHTML = `<div class="done-mark">${ic('check')}</div>
    <h1 class="title">Du kör för ${escapeHtml(r.company || 'ditt företag')}</h1>
    <p class="lead">${r.expires ? `Licensen gäller till ${escapeHtml(r.expires)}. ` : ''}Välj kartapp och betalapp en gång, sedan är det bara att köra.</p>
    <div class="card"><button type="button" class="srow" data-go="settings"><span class="grow">Kartapp</span><span class="val">${escapeHtml(NAV_NAMES[settings.navApp])}</span>${ic('chev', 'sm')}</button>
      <button type="button" class="srow" data-go="settings"><span class="grow">Betalning</span><span class="val">${escapeHtml(PAY_APPS[settings.payApp]?.name || 'Välj')}</span>${ic('chev', 'sm')}</button></div>
    <button type="button" class="btn btn--primary btn--wide" data-go="map">Fortsätt</button>`;
  const old = lockEl.querySelector('.lock-inner');
  old.hidden = true;
  lockEl.append(box);
  lockEl.hidden = false;
  box.addEventListener('click', (e) => {
    const go = e.target.closest('[data-go]')?.dataset.go;
    if (!go) return;
    box.remove();
    old.hidden = false;
    lockEl.hidden = true;
    setView(go);
  });
}
function paintLicence(company, sub) {
  $('licCompany').textContent = company;
  $('licensee').textContent = sub;
}
async function checkLicense({ quiet = false, joined = false } = {}) {
  const token = store.get('license', '');
  const lastOk = store.get('licenseOk', null);
  if (!quiet) lock('Kom igång med Framme', 'Kontrollerar licensen…', false);
  const r = await verifyLicense({ token, lastOk });
  if (allowed(r.state)) {
    if (r.state === 'ok') store.set('licenseOk', { at: Date.now(), id: r.id, company: r.company, expires: r.expires, admin: r.admin });
    const admin = r.state === 'ok' ? r.admin : store.get('licenseOk', null)?.admin;
    if ($('bizBtn').hidden === Boolean(admin)) { $('bizBtn').hidden = !admin; setView(document.body.dataset.view, { pop: false }); }
    lockEl.hidden = true;
    $('demoBar').hidden = true;
    if (!sessionStorage.getItem('parkera.opened')) { sessionStorage.setItem('parkera.opened', '1'); track('open'); }
    paintLicence(r.company, `Licens via företaget${r.expires ? `, gäller till ${r.expires}` : ''}`);
    if (joined && r.state === 'ok') showJoined(r);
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
    paintLicence('Provdygn', `Demoläge, ${fmtLeft(demo.leftMs)}`);
    return true;
  }
  $('demoBar').hidden = true;
  $('lockDemoCard').hidden = !(r.state === 'none' && !store.get('demoStart', null));
  if (demo?.state === 'demo-over') {
    lock('Provdygnet är slut', 'Be din chef om en inbjudan, eller köp till ditt företag. Testveckan gäller hela företaget.', true);
    return false;
  }
  const msgs = {
    none: ['Kom igång med Framme', 'Framme används med en licens från ditt företag.'],
    invalid: ['Koden stämmer inte', 'Kontrollera att hela länken kom med, eller be din chef om en ny.'],
    revoked: ['Licensen är avstängd', 'Ert företags licens är inte aktiv längre. Kontakta den som gav er tillgång.'],
    expired: ['Licensen har gått ut', `Den gällde${r.expires ? ` till ${r.expires}` : ''}. Be din chef att förnya den.`],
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
  if (!t) { lock('Koden stämmer inte', 'Det där ser inte ut som en inbjudningslänk till Framme. Klistra in hela länken från din chef.'); return; }
  store.set('license', t.token);
  $('demoBar').hidden = true;
  $('lockCode').value = '';
  checkLicense({ joined: true });
});
{
  const lastOk = store.get('licenseOk', null);
  const fresh = lastOk && Date.now() - lastOk.at < RECHECK_MS && store.get('license', '');
  // Nyss godkänd: släpp in direkt och kolla i bakgrunden
  if (fresh && !joinedByLink) {
    paintLicence(lastOk.company, `Licens via företaget${lastOk.expires ? `, gäller till ${lastOk.expires}` : ''}`);
    $('bizBtn').hidden = !lastOk.admin;
    setView('map', { pop: false });
    checkLicense({ quiet: true });
  } else checkLicense({ joined: joinedByLink });
  setInterval(() => checkLicense({ quiet: true }), RECHECK_MS);
  document.addEventListener('visibilitychange', () => {
    const l = store.get('licenseOk', null);
    if (document.visibilityState === 'visible' && (!l || Date.now() - l.at > RECHECK_MS)) checkLicense({ quiet: true });
  });
}
