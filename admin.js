// admin.js – skapa och stänga av företagslicenser. Inga hemligheter lämnar den här sidan
// utom kundlänken som du själv kopierar; GitHub får bara kontrollvärdet (SHA-256).
import { newLicense } from './license.js';

const REPO = 'EliasSahli/parkera';
const BRANCH = 'main';
const APP_URL = new URL('./', location.href).href;
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ID_RE = /^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/;

if (window.top !== window.self) { document.documentElement.innerHTML = ''; throw new Error('ram'); }

$('newForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const company = $('company').value.trim();
  if (!company) return;
  const lic = await newLicense({ company, expires: $('expires').value || null });
  const link = `${APP_URL}?licens=${encodeURIComponent(lic.token)}`;
  const content = JSON.stringify(lic.record, null, 2) + '\n';
  $('activate').href = `https://github.com/${REPO}/new/${BRANCH}/data/licenses?filename=${encodeURIComponent(`${lic.id}.json`)}&value=${encodeURIComponent(content)}`;
  $('link').textContent = link;
  $('result').hidden = false;
  $('copyLink').onclick = async (ev) => {
    ev.preventDefault();
    try { await navigator.clipboard.writeText(link); ev.target.textContent = 'Kopierad ✓'; } catch { /* markera texten manuellt */ }
  };
  $('shareLink').onclick = async (ev) => {
    ev.preventDefault();
    try { await navigator.share({ title: 'Parkera', text: `Er inbjudan till Parkera (${company})`, url: link }); } catch { /* avbrutet */ }
  };
  $('result').scrollIntoView({ behavior: 'smooth' });
});

async function loadList() {
  const box = $('list');
  try {
    const res = await fetch(`https://api.github.com/repos/${REPO}/contents/data/licenses?ref=${BRANCH}`, { headers: { Accept: 'application/vnd.github+json' } });
    if (res.status === 404) { box.innerHTML = '<p class="hint">Inga kunder än.</p>'; return; }
    if (!res.ok) throw new Error(`GitHub svarade ${res.status}`);
    const files = (await res.json()).filter((f) => f.type === 'file' && f.name.endsWith('.json'));
    if (!files.length) { box.innerHTML = '<p class="hint">Inga kunder än.</p>'; return; }
    const rows = await Promise.all(files.map(async (f) => {
      const id = f.name.replace(/\.json$/, '');
      if (!ID_RE.test(id)) return null;
      let rec = {};
      try { rec = await (await fetch(`data/licenses/${id}.json?t=${Date.now()}`, { cache: 'no-store' })).json(); } catch { /* inte publicerad än */ }
      return { id, rec };
    }));
    box.innerHTML = '';
    for (const r of rows.filter(Boolean).sort((a, b) => String(a.rec.company).localeCompare(String(b.rec.company), 'sv'))) {
      const today = new Date().toISOString().slice(0, 10);
      const status = r.rec.active === false ? 'Pausad' : r.rec.expires && r.rec.expires < today ? `Gick ut ${r.rec.expires}` : r.rec.expires ? `Aktiv till ${r.rec.expires}` : 'Aktiv';
      const div = document.createElement('div');
      div.className = 'cust';
      div.innerHTML = `<div><b>${esc(r.rec.company || r.id)}</b><small>${esc(status)} · skapad ${esc(r.rec.created || '–')}</small></div>
        <div class="btns">
          <a href="https://github.com/${REPO}/edit/${BRANCH}/data/licenses/${r.id}.json" target="_blank" rel="noopener noreferrer">Ändra</a>
          <a class="danger" href="https://github.com/${REPO}/delete/${BRANCH}/data/licenses/${r.id}.json" target="_blank" rel="noopener noreferrer">Stäng av</a>
        </div>`;
      box.append(div);
    }
  } catch (e) {
    box.innerHTML = `<p class="hint">Kunde inte hämta listan (${esc(e.message)}). Se mappen <a href="https://github.com/${REPO}/tree/${BRANCH}/data/licenses" target="_blank" rel="noopener noreferrer">data/licenses</a> på GitHub.</p>`;
  }
}
loadList();
