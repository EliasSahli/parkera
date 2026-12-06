// cluster.js – slår ihop nålar som ligger för tätt på skärmen (ren logik, testbar i Node).
// Förslagen (focus) slås aldrig ihop: de ska alltid synas och gå att trycka på.
//
// pins: [{ id, x, y, focus, cls }]  (x/y i skärmpixlar)
// -> [{ ids:[...], x, y, cls, single:boolean }]
export function clusterPins(pins, radiusPx = 40) {
  const out = [];
  const free = [];
  for (const p of pins) {
    if (p.focus) out.push({ ids: [p.id], x: p.x, y: p.y, cls: p.cls, single: true });
    else free.push(p);
  }
  const r2 = radiusPx * radiusPx;
  const used = new Set();
  // Girigt: ta nålarna i ordning (listan är sorterad på avstånd till målet), samla grannar runt varje
  for (let i = 0; i < free.length; i++) {
    if (used.has(i)) continue;
    const seed = free[i];
    const members = [seed];
    used.add(i);
    for (let j = i + 1; j < free.length; j++) {
      if (used.has(j)) continue;
      const dx = free[j].x - seed.x;
      const dy = free[j].y - seed.y;
      if (dx * dx + dy * dy <= r2) { members.push(free[j]); used.add(j); }
    }
    if (members.length === 1) {
      out.push({ ids: [seed.id], x: seed.x, y: seed.y, cls: seed.cls, single: true });
      continue;
    }
    const x = members.reduce((s, m) => s + m.x, 0) / members.length;
    const y = members.reduce((s, m) => s + m.y, 0) / members.length;
    out.push({ ids: members.map((m) => m.id), x, y, cls: clusterClass(members), single: false });
  }
  return out;
}

// Gruppens färg: grön om någon plats är gratis och passar, annars gul om någon passar, annars grå
export function clusterClass(members) {
  if (members.some((m) => m.cls === 'free')) return 'free';
  if (members.some((m) => m.cls === 'paid')) return 'paid';
  if (members.some((m) => m.cls === 'unknown')) return 'unknown';
  return 'nofit';
}
