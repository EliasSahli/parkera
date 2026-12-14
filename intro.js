// intro.js – välkomstsidorna. Exemplen räknas fram live ur samma data och regler som appen
// använder, så det som visas är på riktigt (inte påhittade siffror).
import { prepare, pickOptions, formatDistance, walkMinutes, PAY_APPS } from './core.js';
import { evaluate, fmtDuration } from './rules.js';
import { attachChargers } from './nobil.js';
import { fetchOsmParkings, fetchGbgParkings, fetchCurated, fetchApcoa, fetchAimo, fetchChargers } from './sources.js';

export const EXAMPLES = {
  liseberg: { label: 'Liseberg', lat: 57.6952, lon: 11.9925 },
  gotaplatsen: { label: 'Götaplatsen', lat: 57.6970, lon: 11.9795 },
  jarntorget: { label: 'Järntorget', lat: 57.6996, lon: 11.9526 },
  frolunda: { label: 'Frölunda torg', lat: 57.6522, lon: 11.9110 },
};

// Nästa vardag kl 14 – annars visar ett kvällsexempel bara "gratis" överallt
export function nextWeekdayAt14(now = new Date()) {
  const d = new Date(now);
  d.setHours(14, 0, 0, 0);
  if (d <= now) d.setDate(d.getDate() + 1);
  while (d.getDay() === 0 || d.getDay() === 6) d.setDate(d.getDate() + 1);
  return d;
}

// Tusentalsavgränsning med mellanslag och avrundning nedåt ("13 700", "ca 350 000")
export function roundDown(n, step) {
  return (Math.floor(n / step) * step).toLocaleString('sv-SE');
}

const cache = new Map();
async function around(key, appId, radius = 700) {
  if (cache.has(key)) return cache.get(key);
  const dest = EXAMPLES[key];
  const safe = (p) => p.catch(() => []);
  const job = Promise.all([
    safe(fetchOsmParkings(dest.lat, dest.lon, radius)),
    safe(fetchGbgParkings(appId, dest.lat, dest.lon, radius).then((r) => r.items || [])),
    safe(fetchCurated(dest.lat, dest.lon, radius)),
    safe(fetchApcoa(dest.lat, dest.lon, radius)),
    safe(fetchAimo(dest.lat, dest.lon, radius)),
    safe(fetchChargers(dest.lat, dest.lon, radius)),
  ]).then(([osm, gbg, cur, apcoa, aimo, ev]) => {
    const all = attachChargers(prepare([...osm, ...gbg, ...cur, ...apcoa, ...aimo], dest), ev, dest)
      .filter((p) => !p.prh && !p.evOnly && p.access === 'public');
    return { dest, all, ev };
  });
  cache.set(key, job);
  return job;
}

function withEval(list, start, dur) {
  return list.map((p) => ({ ...p, eval: evaluate(p, start, dur) }));
}
function cost(p, dur) {
  const e = p.eval;
  if (e && !e.ok) return `passar inte (${e.reason})`;
  if (e?.cost === 0) return 'gratis';
  if (e?.cost != null) return `${e.approx ? 'ca ' : ''}${e.cost} kr`;
  return p.fee === 'free' ? 'gratis' : 'pris okänt';
}
const el = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
};
function miniCard(kind, title, name, meta) {
  const c = el('div', `mini ${kind}`);
  const t = el('div', 'mt');
  t.append(el('small', null, title), el('b', null, name), el('span', null, meta));
  c.append(t, el('span', 'mk', 'Kör'));
  return c;
}
const fail = (box) => { box.replaceChildren(el('p', 'hint', 'Exemplet kunde inte hämtas just nu, men appen fungerar som vanligt.')); };

// Sida 2: tre val vid Liseberg
async function renderThree(box, appId) {
  try {
    const { dest, all } = await around('liseberg', appId);
    const dur = 120;
    const list = withEval(all, nextWeekdayAt14(), dur);
    const { nearest, nearestFree, nearestTitle } = pickOptions(list);
    const meta = (p) => `${walkMinutes(p.distance)} min att gå, ${cost(p, dur)}`;
    box.replaceChildren(
      miniCard('dest', 'Till adressen', dest.label, 'Kör ända fram'),
      ...(nearestFree ? [miniCard('free', 'Gratis, närmast', nearestFree.name, meta(nearestFree))] : []),
      ...(nearest ? [miniCard('near', nearestTitle === 'Annan parkering' ? 'Annan p-plats' : 'Närmaste p-plats', nearest.name, meta(nearest))] : []),
    );
  } catch { fail(box); }
}

// Sida 3: samma plats, olika lång tid – priset och "passar inte" ändras
async function renderDurations(box, appId) {
  try {
    const { all } = await around('gotaplatsen', appId);
    const start = nextWeekdayAt14();
    const durs = [30, 120, 240];
    // Närmaste avgiftsplats med uträknat pris, och närmaste gratis med tidsgräns
    const paid = withEval(all, start, 120).find((p) => p.fee === 'paid' && p.eval?.ok && p.eval.cost > 0);
    const limited = all.find((p) => p.fee === 'free' && durs.some((d) => evaluate(p, start, d)?.ok === false));
    const rows = [paid, limited].filter(Boolean);
    if (!rows.length) return fail(box);
    const table = el('div', 'durtab');
    const head = el('div', 'dr head');
    head.append(el('span', null, ''), ...durs.map((d) => el('span', null, fmtDuration(d))));
    table.append(head);
    for (const p of rows) {
      const r = el('div', 'dr');
      const name = el('span', 'dn');
      name.append(el('b', null, p.name), el('small', null, `${formatDistance(p.distance)} bort`));
      r.append(name, ...durs.map((d) => {
        const e = evaluate(p, start, d);
        const txt = e && !e.ok ? '✕' : e?.cost === 0 ? 'gratis' : e?.cost != null ? `${e.approx ? '~' : ''}${e.cost} kr` : '?';
        return el('span', e && !e.ok ? 'bad' : e?.cost === 0 ? 'free' : 'paid', txt);
      }));
      table.append(r);
    }
    box.replaceChildren(table, el('p', 'note', '✕ betyder att du inte får stå så länge. Framme visar då en annan plats.'));
  } catch { fail(box); }
}

// Sida 4: Betala med zonkoden
async function renderPay(box, appId, payApp) {
  try {
    const { all } = await around('jarntorget', appId);
    const list = withEval(all, nextWeekdayAt14(), 120);
    const p = list.find((x) => x.payCode && x.fee === 'paid' && x.eval?.ok !== false);
    if (!p) return fail(box);
    const appName = PAY_APPS[p.source === 'aimo' ? 'aimo' : payApp]?.name || 'din parkeringsapp';
    const c = el('div', 'mini pay');
    const t = el('div', 'mt');
    t.append(el('small', null, `${formatDistance(p.distance)} · 2 h: ${cost(p, 120)}`), el('b', null, p.name), el('span', null, `Zonkod ${p.payCode}`));
    c.append(t, el('span', 'mk pay', 'Betala'));
    box.replaceChildren(c, el('p', 'note', `Betala kopierar zonkoden ${p.payCode} och öppnar ${appName}.`));
  } catch { fail(box); }
}

// Sida 5: laddplatser vid Frölunda torg
async function renderEv(span, appId) {
  try {
    const { ev } = await around('frolunda', appId);
    if (ev?.length) span.textContent = `Vid Frölunda torg finns ${ev.length} laddstationer inom 700 m.`;
  } catch { /* texten utan exempel räcker */ }
}

export async function loadStats() {
  try {
    const res = await fetch('data/stats.json', { cache: 'no-cache' });
    if (!res.ok) return null;
    return await res.json();
  } catch { return null; }
}

// Räknar upp siffran – liten effekt, hoppas över om användaren vill ha mindre rörelse
function countUp(node, target, step, prefix = '') {
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (reduce) { node.textContent = prefix + roundDown(target, step); return; }
  const t0 = performance.now(); const ms = 900;
  const tick = (t) => {
    const k = Math.min(1, (t - t0) / ms);
    const v = target * (1 - (1 - k) ** 3);
    node.textContent = prefix + roundDown(v, k < 1 ? 1 : step);
    if (k < 1) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

export function initIntro({ appId = '', payApp = () => 'pgbg', onDone = () => {} } = {}) {
  const root = document.getElementById('intro');
  const pages = [...root.querySelectorAll('.ip')];
  const dots = document.getElementById('introDots');
  const next = document.getElementById('introNext');
  const back = document.getElementById('introBack');
  let i = 0;
  const loaded = new Set();
  dots.replaceChildren(...pages.map(() => el('span')));

  const loaders = [
    async () => {
      const s = await loadStats();
      if (!s) return;
      countUp(document.getElementById('stPlaces'), s.places, 100);
      countUp(document.getElementById('stSpaces'), s.spaces, 10000);
      const d = new Date(s.generated);
      document.getElementById('stNote').textContent = `Senast uppdaterat ${d.toLocaleDateString('sv-SE', { day: 'numeric', month: 'long' })}. Antalet bilplatser är delvis uppskattat från parkeringarnas storlek.`;
    },
    () => renderThree(document.getElementById('ex1'), appId),
    () => renderDurations(document.getElementById('ex2'), appId),
    () => renderPay(document.getElementById('ex3'), appId, payApp()),
    () => renderEv(document.getElementById('ex4'), appId),
  ];
  const load = (k) => { if (k < loaders.length && !loaded.has(k)) { loaded.add(k); loaders[k](); } };

  const show = (k) => {
    i = Math.max(0, Math.min(pages.length - 1, k));
    pages.forEach((p, n) => { p.hidden = n !== i; });
    [...dots.children].forEach((d, n) => d.classList.toggle('on', n === i));
    back.hidden = i === 0;
    back.parentElement.classList.toggle('two', i !== 0);
    next.textContent = i === pages.length - 1 ? 'Kom igång' : 'Nästa';
    root.querySelector('.intro-pages').scrollTop = 0;
    load(i);
    load(i + 1); // hämta nästa exempel i förväg
  };
  next.addEventListener('click', () => (i === pages.length - 1 ? onDone() : show(i + 1)));
  back.addEventListener('click', () => show(i - 1));
  // Svep i sidled
  let x0 = null;
  root.addEventListener('touchstart', (e) => { x0 = e.touches[0].clientX; }, { passive: true });
  root.addEventListener('touchend', (e) => {
    if (x0 == null) return;
    const dx = e.changedTouches[0].clientX - x0;
    x0 = null;
    if (Math.abs(dx) > 50) show(i + (dx < 0 ? 1 : -1));
  });
  return { open: () => { root.hidden = false; show(0); }, close: () => { root.hidden = true; } };
}
