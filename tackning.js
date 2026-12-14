// tackning.js – täckningssidan läser data/stats.json (byggs av nattjobbet)
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const nf = (n) => Math.round(n).toLocaleString('sv-SE');
const round = (n) => (n >= 1000 ? Math.floor(n / 100) * 100 : n);

try {
  const s = await (await fetch(`data/stats.json?t=${Date.now()}`, { cache: 'no-store' })).json();
  const areas = (s.byArea || []).filter((a) => a.places >= 20);
  $('big').innerHTML = [
    [`${nf(round(s.places))}+`, 'parkeringar i regionen'],
    [`${nf(round(s.spaces))}+`, 'bilplatser'],
    [`${nf(round(s.withRules))}+`, 'med pris och regler'],
    [areas.length, 'kommuner'],
  ].map(([v, l]) => `<div><b>${esc(v)}</b><span>${l}</span></div>`).join('');
  $('rows').innerHTML = areas.map((a) => {
    const pct = Math.round((100 * a.withRules) / a.places);
    return `<tr><td>${esc(a.name)}</td><td class="n">${nf(a.places)}</td><td class="n hide-s">${nf(a.spaces)}</td>
      <td><div class="bar" role="img" aria-label="${pct} procent"><i style="width:${pct}%"></i></div><span class="pct">${nf(a.withRules)} (${pct} %)</span></td></tr>`;
  }).join('');
  $('updated').textContent = `Senast uppdaterad ${new Date(s.generated).toLocaleString('sv-SE', { dateStyle: 'long', timeStyle: 'short' })}.`;
} catch {
  $('rows').innerHTML = '<tr><td colspan="4">Kunde inte hämta siffrorna just nu. Försök igen om en stund.</td></tr>';
}
