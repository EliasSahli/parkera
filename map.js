// map.js – kartan (MapLibre GL + OpenFreeMap, färgsatt som Apple Kartor)
// Visar parkeringsytor som gröna konturer och nålar för varje plats.
import { appleStyle, STYLE_URL } from './mapstyle.js';
import { clusterPins } from './cluster.js';

let map = null;
let ready = null;
let baseStyle = null;
let markers = []; // ritade nålar och grupper
let byId = new Map(); // plats-id -> ensam nål (för att öppna rutan från listan)
let destMarker = null;
let pending = null;
let onPick = null;
let insets = () => ({ bottom: 0, left: 0 }); // hur mycket kortet täcker kartan
let overlayReady = false; // sant när vår datakälla finns i kartan

const darkQuery = matchMedia('(prefers-color-scheme: dark)');
const isDark = () => darkQuery.matches;

const AREA_SRC = 'parkera-areas';

// Ytornas färg matchar nålen: grönt = gratis, gult = avgift, grått = okänt / passar inte
export const AREA_COLORS = {
  free: '#2fb34f',
  freeDark: '#3ccf62',
  paid: '#e8a317',
  paidDark: '#f0b429',
  unknown: '#8e95a3',
  nofit: '#8e95a3',
};

async function loadBaseStyle() {
  if (baseStyle) return baseStyle;
  const res = await fetch(STYLE_URL);
  if (!res.ok) throw new Error('Kartstilen kunde inte hämtas');
  baseStyle = await res.json();
  return baseStyle;
}

function addOverlayLayers() {
  if (map.getSource(AREA_SRC)) { overlayReady = true; return; }
  const dark = isDark();
  const color = ['match', ['get', 'cls'],
    'free', dark ? AREA_COLORS.freeDark : AREA_COLORS.free,
    'paid', dark ? AREA_COLORS.paidDark : AREA_COLORS.paid,
    AREA_COLORS.nofit];
  map.addSource(AREA_SRC, { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
  // Fyllning för ytor (parkeringsplatser, p-hus)
  map.addLayer({
    id: 'parkera-fill',
    type: 'fill',
    source: AREA_SRC,
    filter: ['in', ['geometry-type'], ['literal', ['Polygon', 'MultiPolygon']]],
    paint: {
      'fill-color': color,
      'fill-opacity': ['case', ['==', ['get', 'est'], true], 0.1, ['==', ['get', 'fits'], true], 0.22, 0.12],
    },
  });
  // Uppskattad yta (ingen källa har formen) – streckad kontur
  map.addLayer({
    id: 'parkera-outline-est',
    type: 'line',
    source: AREA_SRC,
    filter: ['all', ['in', ['geometry-type'], ['literal', ['Polygon', 'MultiPolygon']]], ['==', ['get', 'est'], true]],
    paint: { 'line-color': color, 'line-width': 1.6, 'line-opacity': 0.8, 'line-dasharray': [2, 2] },
  });
  // Kontur för ytor
  map.addLayer({
    id: 'parkera-outline',
    type: 'line',
    source: AREA_SRC,
    filter: ['all', ['in', ['geometry-type'], ['literal', ['Polygon', 'MultiPolygon']]], ['!=', ['get', 'est'], true]],
    paint: {
      'line-color': color,
      'line-width': ['interpolate', ['linear'], ['zoom'], 14, ['case', ['get', 'focus'], 2, 1.2], 18, ['case', ['get', 'focus'], 4, 2.5]],
      'line-opacity': 0.95,
    },
  });
  // Gatuparkering som remsor längs gatan
  map.addLayer({
    id: 'parkera-strip',
    type: 'line',
    source: AREA_SRC,
    filter: ['in', ['geometry-type'], ['literal', ['LineString', 'MultiLineString']]],
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: {
      'line-color': color,
      'line-width': ['interpolate', ['linear'], ['zoom'], 13, 2, 16, 6, 19, 14],
      'line-opacity': ['case', ['==', ['get', 'focus'], true], 0.8, ['==', ['get', 'fits'], true], 0.55, 0.3],
    },
  });
  overlayReady = true;
  for (const id of ['parkera-fill', 'parkera-strip']) {
    map.on('click', id, (e) => {
      const f = e.features?.[0];
      if (f && onPick) onPick(f.properties.id);
    });
    map.on('mouseenter', id, () => { map.getCanvas().style.cursor = 'pointer'; });
    map.on('mouseleave', id, () => { map.getCanvas().style.cursor = ''; });
  }
}

export function initMap(container, { onSelect, getInsets } = {}) {
  if (getInsets) insets = getInsets;
  if (map) return ready;
  if (!window.maplibregl) return Promise.reject(new Error('MapLibre saknas'));
  onPick = onSelect;
  ready = loadBaseStyle().then((style) => new Promise((resolve) => {
    map = new maplibregl.Map({
      container,
      style: appleStyle(style, isDark()),
      center: [11.9746, 57.7089],
      zoom: 14,
      attributionControl: { compact: true },
      dragRotate: false,
      pitchWithRotate: false,
    });
    map.touchZoomRotate.disableRotation();
    // Nålarna grupperas om när man zoomar (avståndet på skärmen ändras)
    map.on('zoomend', () => { if (lastData && overlayReady) drawPins(lastData); });
    map.on('load', () => {
      addOverlayLayers();
      resolve(map);
      if (pending) { const p = pending; pending = null; updateMap(p); }
    });
    // Följ telefonens ljust/mörkt läge
    darkQuery.addEventListener('change', () => {
      overlayReady = false;
      map.setStyle(appleStyle(baseStyle, isDark()));
      map.once('styledata', () => {
        addOverlayLayers();
        if (lastData) updateMap(lastData);
      });
    });
  }));
  return ready;
}

let lastData = null;

// MapLibre styr ytterelementets transform (positionen), så droppformen roteras på ett inre element
function pinEl(cls, text, title) {
  const el = document.createElement('button');
  el.type = 'button';
  el.className = `mpin-wrap ${cls.includes('focus') ? 'focus' : ''}`;
  el.setAttribute('aria-label', title);
  el.innerHTML = `<div class="mpin ${cls}"><span>${text}</span></div>`;
  return el;
}

// data: { dest, parkings: [{p, cls, label, fits, focus}], fitTo: [[lon,lat],...] , popupHtml(p) }
export function updateMap(data) {
  lastData = data;
  // OBS: map.isStyleLoaded() är falskt en stund efter varje setData, så den kan inte användas
  // som spärr – då fastnade snabba uppdateringar (en per Göteborgslista) och konturerna försvann.
  if (!map || !overlayReady || !map.getSource(AREA_SRC)) { pending = data; return; }
  pending = null;
  const { dest, parkings, fitTo, popupHtml } = data;

  // Ytor
  const features = parkings
    .filter(({ p }) => p.geom && p.geom.type !== 'Point')
    // GeometryCollection delas upp så att ytor och remsor får rätt lager
    .flatMap(({ p, fits, focus, cls }) => (p.geom.type === 'GeometryCollection' ? p.geom.geometries : [p.geom])
      .filter((g) => g.type !== 'Point')
      .map((g) => ({ type: 'Feature', geometry: g, properties: { id: p.id, fits, cls, focus: Boolean(focus), est: Boolean(p.geomEst) } })));
  map.getSource(AREA_SRC).setData({ type: 'FeatureCollection', features });

  drawPins(data);

  // Mål / min position
  destMarker?.remove();
  const del = document.createElement('div');
  del.className = 'mdest-wrap';
  del.innerHTML = `<div class="${dest.isHere ? 'mdot' : 'mdest'}"></div>`;
  destMarker = new maplibregl.Marker({ element: del, anchor: dest.isHere ? 'center' : 'bottom' })
    .setLngLat([dest.lon, dest.lat]).addTo(map);

  // Zooma in på målet och förslagen
  map.resize();
  if (fitTo.length > 1) {
    const lons = fitTo.map((c) => c[0]);
    const lats = fitTo.map((c) => c[1]);
    const ins = insets();
    map.fitBounds([[Math.min(...lons), Math.min(...lats)], [Math.max(...lons), Math.max(...lats)]], {
      padding: { top: 80, bottom: 50 + ins.bottom, left: 50 + ins.left, right: 70 }, maxZoom: 17, duration: 600,
    });
  } else {
    const ins = insets();
    map.easeTo({ center: [dest.lon, dest.lat], zoom: 16, duration: 600, padding: { top: 0, bottom: ins.bottom, left: ins.left, right: 0 } });
  }
}

// Flytta kartan så att en punkt hamnar ovanför kortet (t.ex. när en plats väljs i listan)
export function focusOn(lon, lat, zoom) {
  if (!map) return;
  const ins = insets();
  map.easeTo({ center: [lon, lat], zoom: zoom ?? Math.max(map.getZoom(), 16), duration: 500, padding: { top: 0, bottom: ins.bottom, left: ins.left, right: 0 } });
}

// Nålar, med täta nålar ihopslagna till en grupp som visar antalet
function drawPins(data) {
  const { parkings, popupHtml } = data;
  markers.forEach((m) => m.remove());
  byId = new Map();
  const itemById = new Map(parkings.map((x) => [x.p.id, x]));
  const pins = parkings.map(({ p, cls, focus }) => {
    const pt = map.project([p.lon, p.lat]);
    return { id: p.id, x: pt.x, y: pt.y, focus: Boolean(focus), cls };
  });
  // Från gatunivå (zoom 17) visas alla nålar var för sig
  const groups = map.getZoom() >= 17 ? pins.map((q) => ({ ids: [q.id], single: true })) : clusterPins(pins, 38);
  markers = groups.map((g) => {
    if (g.single) {
      const { p, cls, label, focus } = itemById.get(g.ids[0]);
      const el = pinEl(`${cls}${focus ? ' focus' : ''}`, label, p.name);
      const mk = new maplibregl.Marker({ element: el, anchor: 'bottom' })
        .setLngLat([p.lon, p.lat])
        .setPopup(new maplibregl.Popup({ offset: 30, closeButton: false, maxWidth: '260px' }).setHTML(popupHtml(p)))
        .addTo(map);
      byId.set(p.id, mk);
      return mk;
    }
    const members = g.ids.map((id) => itemById.get(id).p);
    const el = document.createElement('button');
    el.type = 'button';
    el.className = `mcluster ${g.cls}`;
    el.textContent = String(members.length);
    el.setAttribute('aria-label', `${members.length} parkeringar – zooma in`);
    el.addEventListener('click', (e) => {
      e.stopPropagation();
      const lons = members.map((m) => m.lon);
      const lats = members.map((m) => m.lat);
      map.fitBounds([[Math.min(...lons), Math.min(...lats)], [Math.max(...lons), Math.max(...lats)]], {
        padding: 70, maxZoom: Math.max(map.getZoom() + 2, 17), duration: 500,
      });
    });
    const lng = members.reduce((s, m) => s + m.lon, 0) / members.length;
    const lat = members.reduce((s, m) => s + m.lat, 0) / members.length;
    return new maplibregl.Marker({ element: el, anchor: 'center' }).setLngLat([lng, lat]).addTo(map);
  });
}

// Töm kartan (när sökningen rensas)
export function clearMap() {
  lastData = null;
  markers.forEach((m) => m.remove());
  markers = [];
  byId = new Map();
  destMarker?.remove();
  destMarker = null;
  if (map && overlayReady && map.getSource(AREA_SRC)) map.getSource(AREA_SRC).setData({ type: 'FeatureCollection', features: [] });
}

export function openPopupFor(id) {
  const item = lastData?.parkings.find(({ p }) => p.id === id);
  if (!item || !map) return;
  markers.forEach((m) => m.getPopup()?.isOpen() && m.togglePopup());
  // Flytta/zooma först – nålarna ritas om när zoomen ändras – och öppna rutan när kartan stannat
  let done = false;
  const open = () => {
    if (done) return;
    done = true;
    const mk = byId.get(id);
    if (mk && !mk.getPopup()?.isOpen()) mk.togglePopup();
  };
  map.once('moveend', () => setTimeout(open, 30));
  setTimeout(open, 900); // om kartan inte behövde röra sig
  focusOn(item.p.lon, item.p.lat, Math.max(map.getZoom(), 17.2));
}
