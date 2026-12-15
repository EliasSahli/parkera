// mapstyle.js – färgsätter OpenFreeMaps "liberty"-stil i Frammes lugna kartfärger (ljust och mörkt läge)
// Ren funktion: tar stil-JSON och returnerar en ändrad kopia. Testbar i Node.

export const STYLE_URL = 'https://tiles.openfreemap.org/styles/liberty';

export const PALETTE = {
  // Framme: kartan är appens bakgrund och ska vara lugn så att markörerna syns (tokens map-*)
  light: {
    bg: '#ece8df',
    residential: '#ece8df',
    park: '#d3e3c6',
    wood: '#cadcbc',
    water: '#b8d2e9',
    waterLine: '#b8d2e9',
    sand: '#ebe3cf',
    school: '#e6e1d8',
    hospital: '#ebe0dc',
    building: '#e2ddd2',
    buildingLine: '#d8d1c4',
    roadMinor: '#ffffff',
    roadMinorCase: '#dcd6cb',
    roadSecondary: '#ffffff',
    roadSecondaryCase: '#d6cfc2',
    roadMajor: '#ffffff',
    roadMajorCase: '#cfc7b8',
    motorway: '#f6e7bf',
    motorwayCase: '#dcc994',
    path: '#d9d3c8',
    rail: '#cdc7bc',
    aeroway: '#e4e0d7',
    boundary: '#b7b0a2',
    text: '#6e6a60',
    textMajor: '#3a3833',
    halo: 'rgba(255,255,255,0.9)',
    waterText: '#4f7aa3',
  },
  dark: {
    // Natt: nästan svart och neutralt grått, ingen blå ton (designsystem 2.1)
    bg: '#121214',
    residential: '#121214',
    park: '#16211a',
    wood: '#15201a',
    water: '#14222d',
    waterLine: '#14222d',
    sand: '#1c1b19',
    school: '#171719',
    hospital: '#1a1819',
    building: '#1b1b1e',
    buildingLine: '#232327',
    roadMinor: '#2c2c30',
    roadMinorCase: '#2c2c30',
    roadSecondary: '#333338',
    roadSecondaryCase: '#333338',
    roadMajor: '#3a3a40',
    roadMajorCase: '#3a3a40',
    motorway: '#45454c',
    motorwayCase: '#45454c',
    path: '#252528',
    rail: '#2a2a2e',
    aeroway: '#1a1a1d',
    boundary: '#4a4a50',
    text: '#8e8e93',
    textMajor: '#c7c7cc',
    halo: 'rgba(18,18,20,0.9)',
    waterText: '#6d8ea6',
  },
};

// Vilken färg ett lager ska ha, utifrån dess id i liberty-stilen
function colorFor(id, type, c) {
  if (id === 'background') return { 'background-color': c.bg };
  if (type === 'fill') {
    if (/^park$|landcover_grass|landuse_pitch|landuse_cemetery|landuse_track/.test(id)) return { 'fill-color': c.park, 'fill-opacity': 1, 'fill-outline-color': c.park };
    if (/landcover_wood|landcover_wetland/.test(id)) return { 'fill-color': c.wood, 'fill-opacity': 0.9 };
    if (/landuse_residential/.test(id)) return { 'fill-color': c.residential, 'fill-opacity': 1 };
    if (/^water$/.test(id)) return { 'fill-color': c.water };
    if (/landcover_sand|landcover_ice/.test(id)) return { 'fill-color': c.sand, 'fill-opacity': 0.8 };
    if (/landuse_school/.test(id)) return { 'fill-color': c.school, 'fill-opacity': 1 };
    if (/landuse_hospital/.test(id)) return { 'fill-color': c.hospital, 'fill-opacity': 1 };
    if (/aeroway/.test(id)) return { 'fill-color': c.aeroway };
    if (/^building$/.test(id)) return { 'fill-color': c.building, 'fill-outline-color': c.buildingLine, 'fill-opacity': 1 };
    return null;
  }
  if (type === 'line') {
    if (/^waterway/.test(id)) return { 'line-color': c.waterLine };
    if (/boundary/.test(id)) return { 'line-color': c.boundary };
    if (/aeroway/.test(id)) return { 'line-color': c.aeroway };
    if (/rail/.test(id)) return { 'line-color': c.rail };
    const casing = /casing/.test(id);
    if (/path_pedestrian/.test(id)) return { 'line-color': casing ? c.bg : c.path };
    if (/motorway/.test(id)) return { 'line-color': casing ? c.motorwayCase : c.motorway };
    if (/trunk_primary/.test(id)) return { 'line-color': casing ? c.roadMajorCase : c.roadMajor };
    if (/secondary_tertiary/.test(id)) return { 'line-color': casing ? c.roadSecondaryCase : c.roadSecondary };
    if (/minor|street|link|service_track/.test(id)) return { 'line-color': casing ? c.roadMinorCase : c.roadMinor };
    return null;
  }
  if (type === 'symbol') {
    const major = /label_city|label_town|highway-name-major/.test(id);
    const water = /water/.test(id);
    return {
      'text-color': water ? c.waterText : major ? c.textMajor : c.text,
      'text-halo-color': c.halo,
      'text-halo-width': 1.4,
    };
  }
  return null;
}

// Lager som Apple-looken klarar sig utan
const HIDE = /^natural_earth$|park_outline|road_area_pattern|building-3d|hatching|highway-shield|road_shield/;

export function appleStyle(style, dark = false) {
  const c = dark ? PALETTE.dark : PALETTE.light;
  const out = JSON.parse(JSON.stringify(style));
  out.layers = out.layers
    .filter((l) => !HIDE.test(l.id))
    .map((l) => {
      const paint = colorFor(l.id, l.type, c);
      let out2 = paint ? { ...l, paint: { ...(l.paint || {}), ...paint } } : l;
      // Liberty ritar t.ex. våtmark med ett bildmönster (fill-pattern), och mönstret vinner
      // över fill-color. Färgar vi om ett lager ska det bli en enfärgad yta, så mönstret tas bort.
      if (paint && out2.paint['fill-pattern'] !== undefined) delete out2.paint['fill-pattern'];
      // Liberty visar platta hus bara upp till zoom 14 och 3D-hus därefter.
      // 3D-lagret är dolt (Apple-looken är platt), så de platta husen måste gälla på alla zoomnivåer.
      if (l.id === 'building' && out2.maxzoom != null) {
        out2 = { ...out2 };
        delete out2.maxzoom;
      }
      return out2;
    });
  return out;
}
