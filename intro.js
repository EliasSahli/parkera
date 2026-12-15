// intro.js – välkomstkorten (designsystem 2.1). Sju korta animerade scener, en funktion var.
// Varje scen spelas en gång när kortet visas och slutar på en stillbild som förklarar sig själv.
// Med "minska rörelse" visas bara stillbilderna. Kartan i scenerna är en illustration, inte riktig geografi.
import { ic, mark } from './icons.js';

// Tusentalsavgränsning med mellanslag och avrundning nedåt ("13 700", "ca 350 000")
export function roundDown(n, step) {
  return (Math.floor(n / step) * step).toLocaleString('sv-SE');
}

export async function loadStats() {
  try {
    const res = await fetch('data/stats.json', { cache: 'no-cache' });
    if (!res.ok) return null;
    return await res.json();
  } catch { return null; }
}

const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

// Räknar upp siffran – liten effekt, hoppas över om användaren vill ha mindre rörelse
function countUp(node, target, step) {
  if (calm()) { node.textContent = roundDown(target, step); return; }
  const t0 = performance.now(); const ms = 900;
  const tick = (t) => {
    const k = Math.min(1, (t - t0) / ms);
    node.textContent = roundDown(target * (1 - (1 - k) ** 3), k < 1 ? 1 : step);
    if (k < 1) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

// ---------- Illustrerad karta (samma som i designsystemet) ----------
function pin(x, y, kind) {
  const txt = kind === 'free' ? '0' : kind === 'paid' ? 'kr' : '?';
  const shape = kind === 'free' ? `<circle class="p-${kind} p-ring" cx="${x}" cy="${y}" r="12"/>`
    : `<rect class="p-${kind} p-ring" x="${x - 11.5}" y="${y - 11.5}" width="23" height="23" rx="6"/>`;
  return `${shape}<text class="p-text t-${kind}" x="${x}" y="${y + 4}">${txt}</text>`;
}
function price(x, y, kind, label, sel) {
  const s = sel ? 1.18 : 1, w = (label.length * 8.5 + 18) * s, h = 26 * s;
  return `<g${sel ? ' class="p-sel"' : ''}><path class="p-${kind}" d="M${x - 7} ${y - 9}L${x} ${y}L${x + 7} ${y - 9}z"/>`
    + `<rect class="p-${kind} p-ring" x="${x - w / 2}" y="${y - 8 - h}" width="${w}" height="${h}" rx="${h / 2}"/>`
    + `<text class="p-price t-${kind}" style="font-size:${15 * s}px" x="${x}" y="${y - 8 - h / 2 + 5 * s}">${label}</text></g>`;
}
const cluster = (x, y, n) => `<circle class="p-cluster" cx="${x}" cy="${y}" r="17"/><text class="p-count" x="${x}" y="${y + 5}">${n}</text>`;
const dest = (x, y) => `<circle class="p-dest" cx="${x}" cy="${y}" r="10.5"/>`;
const car = (x, y) => `<rect class="p-car p-ring" x="${x - 16}" y="${y - 16}" width="32" height="32" rx="9"/><text class="p-price t-car" x="${x}" y="${y + 6}">P</text>`;
const walk = (d) => `<path class="p-walk" d="${d}"/>`;
const me = (x, y) => `<circle class="p-mehalo pulse" cx="${x}" cy="${y}" r="28"/><circle class="p-me" cx="${x}" cy="${y}" r="9"/>`;

function map(w, h, over = '') {
  let s = `<svg class="imap" width="100%" height="100%" viewBox="0 0 ${w} ${h}" preserveAspectRatio="xMidYMid slice" aria-hidden="true">`;
  s += `<rect class="m-land" width="${w}" height="${h}"/><g transform="rotate(-14 ${w / 2} ${h / 2})">`;
  let seed = 7;
  const r = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  for (let gy = -200, row = 0; gy < h + 200; gy += 74, row++) {
    for (let gx = -200, c = 0; gx < w + 200; gx += 104, c++) {
      const park = (row === 4 && c === 3) || (row === 7 && c === 5) || (row === 9 && c === 2);
      if (park) s += `<rect class="m-park" x="${gx + 6}" y="${gy + 6}" width="92" height="62" rx="8"/>`;
      else {
        const split = 34 + Math.round(r() * 30);
        s += `<rect class="m-block" x="${gx + 8}" y="${gy + 8}" width="${split}" height="58" rx="4"/>`;
        s += `<rect class="m-block" x="${gx + split + 13}" y="${gy + 8}" width="${83 - split}" height="${30 + Math.round(r() * 28)}" rx="4"/>`;
      }
    }
  }
  for (let y = -200; y < h + 200; y += 74) s += `<path class="m-road" stroke-width="${(y + 200) % 222 === 0 ? 14 : 7}" d="M-250 ${y}H${w + 250}"/>`;
  for (let x = -200; x < w + 200; x += 104) s += `<path class="m-road" stroke-width="7" d="M${x} -250V${h + 250}"/>`;
  ['Vasagatan', 'Storgatan', 'Parkgatan', 'Erik Dahlbergsgatan', 'Engelbrektsgatan'].forEach((n, i) => {
    s += `<text class="m-label" x="${20 + (i * 137) % Math.max(60, w - 140)}" y="${-200 + 74 * (3 + i * 2) + 4}">${n}</text>`;
  });
  s += `</g><path class="m-water" d="M-10 -10H${w * 0.62}C${w * 0.45} 42 ${w * 0.2} 50 -10 96z"/>`;
  return `${s}${over}</svg>`;
}
const PL = {
  storgatan: { kind: 'paid', price: '68 kr' },
  besvars: { kind: 'free', price: '0 kr' },
  phus: { kind: 'paid', price: '80 kr', lot: 1 },
  parkgatan: { kind: 'unknown', price: '?' },
};
function rot(w, h, x, y) {
  const a = -14 * Math.PI / 180, dx = x - w / 2, dy = y - h / 2;
  return [Math.round(w / 2 + dx * Math.cos(a) - dy * Math.sin(a)), Math.round(h / 2 + dx * Math.sin(a) + dy * Math.cos(a))];
}
function zone(w, h, j, k, place, o = {}) {
  const p = PL[place], X = -200 + 104 * j, Y = -200 + 74 * k;
  const r = p.lot ? [X + 14, Y + 12, 76, 50] : [X + 14, Y + 3, 76, 8];
  const c = rot(w, h, r[0] + r[2] / 2, r[1] + r[3] / 2);
  const mk = o.label ? price(c[0], c[1], p.kind, p.price, o.sel) : pin(c[0], c[1], p.kind);
  return `<g><g transform="rotate(-14 ${w / 2} ${h / 2})"><rect class="z z-${p.kind}" x="${r[0]}" y="${r[1]}" width="${r[2]}" height="${r[3]}" rx="${p.lot ? 8 : 4}"/></g>${mk}</g>`;
}

// ---------- Små kopior av appens delar ----------
const dotIcon = (s) => `<svg width="${s}" height="${s}" viewBox="0 0 24 24" aria-hidden="true"><circle class="p-dest" cx="12" cy="12" r="8.5"/></svg>`;
function answer(o) {
  const k = o.kind;
  const block = k === 'dest' ? `<div class="ans-price">${dotIcon(22)}</div>`
    : `<div class="ans-price"><b>${o.price}</b>${o.unit ? `<span>${o.unit}</span>` : ''}</div>`;
  const act = `<div class="ans-act"><span class="btn btn--drive">${ic('arrow')}<span>Kör</span></span>${o.pay ? '<span class="btn btn--pay">Betala</span>' : ''}</div>`;
  const text = `<span class="ans-kind">${o.label}</span><b>${o.big}</b>${o.where ? `<span class="ans-where"><span>${o.where}</span>${ic('chev', 'sm')}</span>` : ''}`;
  return `<div class="ans ans--${k}">${block}<div class="ans-text">${text}</div>${act}</div>`;
}
const cDest = () => answer({ kind: 'dest', label: 'Till adressen', big: 'Vasagatan 22' });
const cFree = () => answer({ kind: 'free', price: '0 kr', unit: '2 h', label: 'Gratis, närmast', big: '7 min att gå', where: 'Besvärsgatan' });
const cPaid = () => answer({ kind: 'paid', price: '68 kr', unit: '2 h', label: 'Närmaste p-plats', big: '3 min att gå', where: 'Storgatan', pay: true });
const sug = (icon, a, b, tag = '') => `<div class="sug"><span class="round">${ic(icon)}</span><div class="grow"><b>${a}</b><small>${b}</small></div>${tag}</div>`;

// A(): en del som animeras, med fördröjning d sekunder
const A = (cls, d, extra = '') => ` class="a ${cls}" style="--d:${d}s;${extra}"`;
const g = (d, inner) => `<g${A('a-pop', d)}>${inner}</g>`;

function scenes() {
  return [
    // 1. Välkommen: vägen ritas fram till Frammes märke
    `<div class="scene">${map(358, 400, '<path class="route a a-draw" style="--d:0s;--len:280" d="M36 420V270Q36 250 56 250H110"/>')}
      <div class="center"><svg${A('a-pop', 0.55)} width="150" height="150" viewBox="0 0 100 100" aria-hidden="true"><rect width="100" height="100" rx="24" class="mk-tile"/>
      <path${A('mk-f a-draw', 0.9, '--len:70')} d="M33 76V39Q33 25 47 25H71"/><path${A('mk-f a-draw', 1.3, '--len:16')} d="M33 51H47"/><circle${A('mk-dot a-pop', 1.55)} cx="68" cy="51" r="9"/></svg></div></div>`,
    // 2. Sök: adressen skrivs, tre svar kommer
    `<div class="scene scene--plain"><div class="shrink"><div class="search">${ic('search', 'mag')}<span class="grow"><span${A('typed a-type', 0.3)}>Vasagatan 22</span><i class="caret"></i></span><span class="round">${ic('mic')}</span></div>
      <div${A('a-fadeup', 1.4)}>${cDest()}</div><div${A('a-fadeup', 1.6)}>${cFree()}</div><div${A('a-fadeup', 1.8)}>${cPaid()}</div></div></div>`,
    // 3. Kartan: markörerna dyker upp, en väljs och arket glider upp
    `<div class="scene">${map(358, 400, g(0.1, zone(358, 400, 2, 4, 'storgatan')) + g(0.2, zone(358, 400, 4, 4, 'besvars')) + g(0.3, zone(358, 400, 2, 5, 'phus'))
      + g(0.4, zone(358, 400, 4, 6, 'parkgatan')) + g(0.5, zone(358, 400, 3, 6, 'besvars')) + g(0.6, cluster(300, 330, 8)) + `<g${A('a-pop', 1.1)}>${zone(358, 400, 3, 5, 'storgatan', { label: 1, sel: 1 })}</g>`)}
      <div${A('mini-sheet a-slideup', 1.6)}><b class="heading">Storgatan</b><div class="facts"><div class="ans-price ans--paid"><b>68 kr</b><span>2 h</span></div><div class="grow"><p class="avail"><b>4</b> lediga av 12</p><div class="cells">
      <i class="on"></i><i class="on"></i><i class="on"></i><i class="on"></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i></div></div></div></div></div>`,
    // 4. Kör och Betala: tryck på Kör, sedan Betala, zonkoden kopieras
    `<div class="scene">${map(358, 400, dest(250, 330))}<div class="abs" style="left:12px;right:12px;top:14px"><div class="shrink">${cPaid()}</div>
      <span${A('tapdot a-tap', 0.7, 'right:22px;top:15px')}></span><span${A('tapdot a-tap', 2.6, 'right:22px;top:70px')}></span></div>
      <div${A('itoast a-toast', 1.1)}>${ic('arrow')}Öppnar Apple Kartor</div>
      <div${A('mini-sheet a-slideup', 2.9)}><div class="zone"><span>Zonkod</span><b>4021</b></div><p class="ok">${ic('check')}Zonkoden är kopierad</p></div></div>`,
    // 5. Tiden: kortet faller ner, Förläng trycks, tiden hoppar fram
    `<div class="scene">${map(358, 400, me(120, 330) + walk('M128 324C170 300 200 290 236 274') + g(0.6, car(250, 262)))}
      <div${A('a-drop', 0.2, 'position:absolute;left:12px;right:12px;top:12px')}><div class="live"><div class="live-top">${mark(40)}<div class="grow"><b>Storgatan</b><small class="stack"><span${A('a-out', 2.1)}>Betalt till 10:10</span><span${A('a-in', 2.2)}>Betalt till 11:10</span></small></div>
      <span class="live-time stack"><span${A('a-out', 2.1)}>1:42</span><span${A('a-in', 2.2)}>2:42</span></span></div><div class="bar"><i${A('a-grow', 2.2, 'width:45%;--w0:15%')}></i></div>
      <span class="btn btn--quiet btn--wide">Förläng</span></div><span${A('tapdot a-tap', 1.7, 'left:calc(50% - 22px);top:116px')}></span></div></div>`,
    // 6. Sparade kunder och loggen
    `<div class="scene scene--plain"><div class="col"><div class="headrow"><h3 class="heading iconhead">${ic('star')}Sparade kunder</h3></div><div class="card">
      <div${A('a-slidein', 0.3)}>${sug('star', 'BRF Exemplet', 'Vasagatan 22', `<span${A('tag tag--next a-pop', 1.3)}>Nästa</span>`)}</div>
      <div${A('a-slidein', 0.45)}>${sug('star', 'Villa Provet', 'Parkgatan 4')}</div><div${A('a-slidein', 0.6)}>${sug('star', 'Kafé Demo', 'Storgatan 18')}</div>
      <div${A('a-slidein', 0.75)}>${sug('star', 'Testgården', 'Engelbrektsgatan 9')}</div></div>
      <p${A('ok a-fadeup', 1.9)}>${ic('check')}Sparad i loggen: Storgatan, 68 kr</p></div></div>`,
    // 7. Platsen: du och parkeringarna runt dig
    `<div class="scene scene--short">${map(358, 240, me(179, 130) + g(0.3, zone(358, 240, 2, 3, 'besvars')) + g(0.4, zone(358, 240, 4, 4, 'storgatan')) + g(0.5, zone(358, 240, 2, 5, 'storgatan')) + g(0.6, zone(358, 240, 4, 5, 'besvars')))}</div>`,
  ];
}
const TEXT = [
  ['Välkommen till Framme', 'Rätt parkering vid varje adress, med en blick och ett tryck.'],
  ['Skriv eller säg vart du ska', 'Du får tre svar, alltid i samma ordning: till adressen, närmaste gratis och närmaste p-plats.'],
  ['Varje parkering på kartan', 'Tryck på en markör för pris, lediga platser och reglerna som gäller.'],
  ['Kör och betala med ett tryck', 'Kör öppnar din kartapp. Betala kopierar zonkoden och öppnar rätt betalapp.'],
  ['Ha koll på tiden', 'Se tiden kvar, förläng innan den tar slut och hitta tillbaka till bilen.'],
  ['Kunderna, redo när du är', 'Spara kundernas adresser med stjärnan. De ligger först när du söker, och varje parkering hamnar i din logg.'],
  ['En sak innan du kör', 'Du kan ändra det i telefonens inställningar.'],
];

export function initIntro({ onDone = () => {} } = {}) {
  const root = document.getElementById('intro');
  const track = document.getElementById('introPages');
  const dotsBox = document.getElementById('introDots');
  const next = document.getElementById('introNext');
  const skip = document.getElementById('introDone');
  let built = false;
  let cur = -1;
  let slides = [];
  let dots = [];
  let timer = null;

  function build() {
    built = true;
    track.innerHTML = scenes().map((sc, i) => `<section class="slide" aria-roledescription="kort" aria-label="${i + 1} av 7">${sc}
      <h2 class="title">${TEXT[i][0]}</h2><p class="lead">${TEXT[i][1]}</p>${i === 0 ? `<div class="bigstats"><div><b id="stPlaces">–</b><span>parkeringar</span></div><div><b id="stSpaces">–</b><span>bilplatser, ungefär</span></div></div>
      <p class="note" id="stNote">Göteborg med kranskommuner. Uppdateras varje natt.</p>` : ''}${i === 6 ? `<div class="card"><div class="srow"><span class="round">${ic('here')}</span><span class="grow">Din plats<small class="sub">Visar parkering nära dig och märker när du är framme.</small></span><button type="button" class="btn btn--pay btn--sm" id="introLoc">Tillåt</button></div></div>` : ''}</section>`).join('');
    slides = [...track.querySelectorAll('.slide')];
    dotsBox.innerHTML = slides.map((_, i) => `<button type="button" aria-label="Kort ${i + 1}"></button>`).join('');
    dots = [...dotsBox.querySelectorAll('button')];
    dots.forEach((d, j) => d.addEventListener('click', () => go(j)));
    const loc = document.getElementById('introLoc');
    loc.addEventListener('click', () => {
      if (!navigator.geolocation) { loc.textContent = 'Saknas'; return; }
      navigator.geolocation.getCurrentPosition(() => { loc.textContent = 'Klart'; loc.disabled = true; }, () => { loc.textContent = 'Nekad'; }, { timeout: 15000 });
    });
    loadStats().then((s) => {
      if (!s) return;
      countUp(document.getElementById('stPlaces'), s.places, 100);
      countUp(document.getElementById('stSpaces'), s.spaces, 10000);
      const d = new Date(s.generated);
      document.getElementById('stNote').textContent = `Senast uppdaterat ${d.toLocaleDateString('sv-SE', { day: 'numeric', month: 'long' })}. Antalet bilplatser är delvis uppskattat från parkeringarnas storlek.`;
    });
  }

  // Visa kort i: starta om dess animationer så att scenen spelas från början
  function activate(i) {
    if (i === cur) return;
    cur = i;
    slides.forEach((s, j) => {
      s.classList.remove('on');
      if (j !== i) return;
      const els = s.querySelectorAll('.a');
      els.forEach((e) => { e.style.animationName = 'none'; });
      void s.offsetWidth;
      els.forEach((e) => { e.style.animationName = ''; });
      s.classList.add('on');
      s.scrollTop = 0;
    });
    dots.forEach((d, j) => (j === i ? d.setAttribute('aria-current', 'true') : d.removeAttribute('aria-current')));
    next.textContent = i === slides.length - 1 ? 'Kom igång' : 'Nästa';
    skip.hidden = i === slides.length - 1;
  }
  function go(i) {
    activate(i);
    track.scrollTo({ left: i * track.clientWidth, behavior: calm() ? 'auto' : 'smooth' });
  }
  next.addEventListener('click', () => (cur === slides.length - 1 ? onDone() : go(cur + 1)));
  skip.addEventListener('click', () => go(slides.length - 1));
  track.addEventListener('scroll', () => {
    clearTimeout(timer);
    timer = setTimeout(() => activate(Math.round(track.scrollLeft / track.clientWidth)), 90);
  });

  return {
    open: () => {
      if (!built) build();
      root.hidden = false;
      cur = -1;
      track.scrollLeft = 0;
      activate(0);
    },
    close: () => { root.hidden = true; },
  };
}
