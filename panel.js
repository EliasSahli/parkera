// panel.js – det dragbara kortet nerifrån, ovanför flikarna.
// Tre lägen: peek (bara sökfältet och tiden), half (halva skärmen), full.
// På bred skärm (dator) är kortet en fast sidopanel och lägena används inte.

const DETENTS = ['peek', 'half', 'full'];
let panel, body, grab;
let detent = 'peek';
let onChange = () => {};
const wide = () => matchMedia('(min-width: 820px), (orientation: landscape) and (max-height: 520px)').matches;

// Första synliga markören i kortet (startkortet och resultatet har var sin)
function visibleMark(sel) {
  return [...panel.querySelectorAll(sel)].find((el) => el.offsetParent !== null) || null;
}
function heights() {
  const h = panel.getBoundingClientRect().height;
  const vh = window.innerHeight;
  const peekEl = visibleMark('[data-peek-end]');
  const peekVisible = Math.min(h, (peekEl ? peekEl.offsetTop : 170) + 30);
  // Halvläget visar de tre svaren utan att något behöver skrollas (högst 78 % av skärmen)
  const halfEl = visibleMark('[data-half-end]');
  const halfVisible = halfEl ? Math.min(halfEl.offsetTop + 34, Math.round(vh * 0.78), h) : Math.round(vh * 0.5);
  return {
    full: 0,
    half: Math.max(0, h - Math.max(halfVisible, peekVisible)),
    peek: Math.max(0, h - peekVisible),
  };
}
const tabbarHeight = () => document.getElementById('tabbar')?.getBoundingClientRect().height || 0;

// Hur mycket av kartan kortet täcker (px från skärmens nederkant) – kartan centrerar ovanför
// Räknas från läget kortet är på väg till – mitt i animationen täckte det nästan hela skärmen,
// så målet hamnade vid överkanten. Högst 60 % så att kartan alltid har plats att visa något.
export function coveredBottom() {
  if (!panel || wide()) return 0;
  const visible = panel.getBoundingClientRect().height - heights()[detent] + tabbarHeight();
  return Math.round(Math.min(Math.max(0, visible), window.innerHeight * 0.72));
}
export function coveredLeft() {
  if (!panel || !wide()) return 0;
  const r = panel.getBoundingClientRect();
  return r.right + 12;
}

export function setDetent(d, { silent = false } = {}) {
  if (!DETENTS.includes(d)) return;
  detent = d;
  panel.dataset.detent = d;
  document.body.dataset.detent = d;
  if (!wide()) panel.style.setProperty('--panel-y', `${heights()[d]}px`);
  if (d !== 'full') body.scrollTop = d === 'peek' ? 0 : body.scrollTop;
  document.documentElement.style.setProperty('--map-bottom', `${wide() ? tabbarHeight() : panel.getBoundingClientRect().height - heights()[d] + tabbarHeight()}px`);
  if (!silent) setTimeout(() => onChange(d), 340); // efter animationen
}
export const getDetent = () => detent;

export function initPanel({ onDetent } = {}) {
  panel = document.getElementById('panel');
  body = document.getElementById('panelBody');
  grab = document.getElementById('grab');
  if (onDetent) onChange = onDetent;
  setDetent('peek', { silent: true });
  window.addEventListener('resize', () => setDetent(detent, { silent: true }));

  // Dra i greppet (eller i kortet när innehållet är högst upp)
  let startY = 0, startOff = 0, lastY = 0, lastT = 0, vel = 0, dragging = false;
  const offset = () => heights()[detent];
  const begin = (y) => {
    if (wide()) return;
    dragging = true; startY = lastY = y; lastT = performance.now(); vel = 0;
    startOff = offset();
    panel.classList.add('dragging');
  };
  const move = (y) => {
    if (!dragging) return;
    const now = performance.now();
    vel = (y - lastY) / Math.max(1, now - lastT);
    lastY = y; lastT = now;
    const off = Math.max(0, Math.min(heights().peek + 40, startOff + (y - startY)));
    panel.style.setProperty('--panel-y', `${off}px`);
  };
  const end = () => {
    if (!dragging) return;
    dragging = false;
    panel.classList.remove('dragging');
    const h = heights();
    const cur = parseFloat(getComputedStyle(panel).getPropertyValue('--panel-y')) || 0;
    // Snabb svepning avgör riktningen, annars närmaste läge
    let target;
    if (Math.abs(vel) > 0.5) {
      const i = DETENTS.indexOf(detent);
      target = vel < 0 ? DETENTS[Math.min(2, i + 1)] : DETENTS[Math.max(0, i - 1)];
    } else {
      target = DETENTS.reduce((a, b) => (Math.abs(h[b] - cur) < Math.abs(h[a] - cur) ? b : a));
    }
    setDetent(target);
  };

  grab.addEventListener('pointerdown', (e) => { grab.setPointerCapture(e.pointerId); begin(e.clientY); });
  grab.addEventListener('pointermove', (e) => move(e.clientY));
  grab.addEventListener('pointerup', end);
  grab.addEventListener('pointercancel', end);
  // Tryck på greppet växlar mellan lägena
  grab.addEventListener('click', () => {
    if (Math.abs(lastY - startY) > 4) return;
    setDetent(detent === 'peek' ? 'half' : detent === 'half' ? 'full' : 'half');
  });

  // Touch i själva kortet: dra kortet när innehållet inte kan skrolla åt det hållet
  let touchStart = null;
  body.addEventListener('touchstart', (e) => {
    if (wide() || e.target.closest('input, select, .chips, .seg, .slider, .chips *')) { touchStart = null; return; }
    touchStart = { y: e.touches[0].clientY, top: body.scrollTop };
  }, { passive: true });
  body.addEventListener('touchmove', (e) => {
    if (!touchStart) return;
    const y = e.touches[0].clientY;
    const dy = y - touchStart.y;
    const canDrag = detent !== 'full' || (dy > 0 && body.scrollTop <= 0 && touchStart.top <= 0);
    if (!dragging && Math.abs(dy) > 6 && canDrag) begin(touchStart.y);
    if (dragging) { e.preventDefault(); move(y); }
  }, { passive: false });
  body.addEventListener('touchend', () => { end(); touchStart = null; });
}
