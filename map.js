// map.js – kartan (MapLibre GL + OpenFreeMap i Frammes lugna färger)
// Varje parkering ritas som sin yta (remsa längs gatan eller hela p-ytan) med en markör på.
// Gratis: rund och "0". Avgift: fyrkantig och "kr". Okänt: fyrkantig och "?". Målet är den gula punkten.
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

// Ljust/mörkt följer appens tema (theme.js sätter data-theme, även när man valt Dag eller Natt)
const isDark = () => document.documentElement.dataset.theme === 'dark';

const AREA_SRC = 'parkera-areas';

// Ytornas färg matchar markören (tokens free, paid, unknown – dag och natt)
export const AREA_COLORS = {
  free: '#146c3b',
  freeDark: '#90d794',
  paid: '#a2400a',
  paidDark: '#ff9a5c',
  unknown: '#5b6272',
  unknownDark: '#a1a1a6',
  nofit: '#5b6272',
};
const WALK_SRC = 'parkera-walk';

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
    dark ? AREA_COLORS.unknownDark : AREA_COLORS.unknown];
  map.addSource(AREA_SRC, { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
  // Fyllning för ytor (parkeringsplatser, p-hus)
  map.addLayer({
    id: 'parkera-fill',
    type: 'fill',
    source: AREA_SRC,
    filter: ['in', ['geometry-type'], ['literal', ['Polygon', 'MultiPolygon']]],
    paint: {
      'fill-color': color,
      'fill-opacity': ['case', ['==', ['get', 'focus'], true], 0.38, ['==', ['get', 'est'], true], 0.12, ['==', ['get', 'fits'], true], 0.22, 0.12],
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
      'line-width': ['interpolate', ['linear'], ['zoom'], 13, 2, 16, ['case', ['get', 'focus'], 9, 6], 19, ['case', ['get', 'focus'], 18, 14]],
      'line-opacity': ['case', ['==', ['get', 'focus'], true], 0.9, ['==', ['get', 'fits'], true], 0.6, 0.3],
    },
  });
  // Gångvägen mellan parkeringen och adressen: prickad linje som slutar i den gula punkten
  map.addSource(WALK_SRC, { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
  map.addLayer({
    id: 'parkera-walk',
    type: 'line',
    source: WALK_SRC,
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': dark ? '#f4f5f8' : '#171a23', 'line-width': 4.5, 'line-dasharray': [0, 2.2] },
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
      // Källhänvisningen börjar ihopfälld (i-knappen) så den inte täcker kartan
      map.getContainer().querySelector('.maplibregl-ctrl-attrib')?.classList.remove('maplibregl-compact-show');
      addOverlayLayers();
      resolve(map);
      if (pending) { const p = pending; pending = null; updateMap(p); }
    });
    // Följ appens ljust/mörkt läge
    document.addEventListener('themechange', () => {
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

// Markör: form och text skiljer gratis (rund, 0) från avgift (fyrkant, kr) – inte bara färgen.
// De två föreslagna platserna får en prisbubbla.
function pinEl({ cls, label, bubble, focus, sel }, title) {
  const el = document.createElement('button');
  el.type = 'button';
  el.className = `mk mk--${cls}${focus ? ' focus' : ''}${sel ? ' sel' : ''}`;
  el.setAttribute('aria-label', title);
  const b = document.createElement('span');
  b.className = bubble ? 'mk-bubble' : 'mk-pin';
  b.textContent = bubble || label;
  el.append(b);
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
  // Gångväg från de föreslagna platserna till adressen
  const walks = dest.isHere ? [] : parkings.filter(({ focus }) => focus).map(({ p }) => ({
    type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: [[p.lon, p.lat], [dest.lon, dest.lat]] },
  }));
  map.getSource(WALK_SRC)?.setData({ type: 'FeatureCollection', features: walks });

  drawPins(data);

  // Mål / min position
  destMarker?.remove();
  const del = document.createElement('div');
  del.className = 'mdest-wrap';
  del.innerHTML = `<div class="${dest.isHere ? 'mdot' : 'mdest'}"></div>`;
  destMarker = new maplibregl.Marker({ element: del, anchor: 'center' })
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
  const { parkings } = data;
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
      const item = itemById.get(g.ids[0]);
      const { p } = item;
      const el = pinEl({ ...item, sel: p.id === selectedId }, p.name);
      el.addEventListener('click', (e) => { e.stopPropagation(); if (onPick) onPick(p.id); });
      const mk = new maplibregl.Marker({ element: el, anchor: 'center' })
        .setLngLat([p.lon, p.lat])
        .addTo(map);
      byId.set(p.id, mk);
      return mk;
    }
    const members = g.ids.map((id) => itemById.get(id).p);
    const el = document.createElement('button');
    el.type = 'button';
    el.className = 'mcluster';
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
  selectedId = null;
  if (map && overlayReady && map.getSource(AREA_SRC)) map.getSource(AREA_SRC).setData({ type: 'FeatureCollection', features: [] });
  if (map && overlayReady && map.getSource(WALK_SRC)) map.getSource(WALK_SRC).setData({ type: 'FeatureCollection', features: [] });
}

// Markera en plats (detaljarket är öppet) och flytta kartan dit
let selectedId = null;
export function selectPlace(id, { move = true } = {}) {
  selectedId = id;
  if (!map || !lastData) return;
  drawPins(lastData);
  const item = id && lastData.parkings.find(({ p }) => p.id === id);
  if (item && move) focusOn(item.p.lon, item.p.lat, Math.max(map.getZoom(), 16.5));
}
export const openPopupFor = (id) => selectPlace(id);

// Min position (blå prick) – utan att söka
let meMarker = null;
export function showMe(lon, lat) {
  if (!map) return;
  meMarker?.remove();
  const el = document.createElement('div');
  el.className = 'mme';
  meMarker = new maplibregl.Marker({ element: el, anchor: 'center' }).setLngLat([lon, lat]).addTo(map);
  const ins = insets();
  map.easeTo({ center: [lon, lat], zoom: Math.max(map.getZoom(), 15.5), duration: 600, padding: { top: 0, bottom: ins.bottom, left: ins.left, right: 0 } });
}
