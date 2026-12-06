// biz.js – "Företaget": kundregister, betalningar, licenser och loggbok inne i Parkera.
// Syns bara för en licens med admin-status. Allt låses upp med adminkoden och sparas
// krypterat i repot (data/crm.enc.json) via GitHub-nyckeln som ligger krypterad i datan.
import { deriveKey, encryptJson, decryptJson, newSalt, codeProblem } from './vault.js';
import { getFile, putFile, testToken } from './gh.js';
import { newLicense } from './license.js';
import {
  STATUSES, emptyCrm, addLog, addCustomer, updateCustomer, addPayment, removePayment,
  totalPaid, lastPayment, summary, sortedCustomers, fmtKr, websiteUrl, seedFirstLeads,
} from './crm.js';

const CRM_PATH = 'data/crm.enc.json';
const LOCK_AFTER_MS = 5 * 60 * 1000;
const APP_URL = new URL('./', location.href).href;

// Statistik från workern (cachas 5 min)
let statsCache = { at: 0, data: null, err: null };
async function loadStats(force = false) {
  const cfg = S.crm?.stats;
  if (!cfg?.url || !cfg?.key) return null;
  if (!force && statsCache.data && Date.now() - statsCache.at < 300000) return statsCache.data;
  try {
    const res = await fetch(`${cfg.url.replace(/\/$/, '')}/stats`, { headers: { Authorization: `Bearer ${cfg.key}` }, cache: 'no-store' });
    if (!res.ok) throw new Error(res.status === 401 ? 'fel statistiknyckel' : `svar ${res.status}`);
    statsCache = { at: Date.now(), data: await res.json(), err: null };
  } catch (e) { statsCache = { at: Date.now(), data: null, err: e.message }; }
  return statsCache.data;
}
function usageLine(c) {
  const lic = c.license?.id;
  const u = lic && statsCache.data?.byLicense?.[lic];
  if (!S.crm?.stats?.url) return null;
  if (!lic) return 'Ingen licens än';
  if (!u) return statsCache.data ? 'Ingen användning senaste 30 dagarna' : null;
  return `30 dagar: ${u.search} sökningar · ${u.go} Kör · ${u.activeDays} dagar · senast ${fmtDate(u.last)}`;
}

const S = { key: null, salt: null, iter: null, crm: null, sha: null, view: 'home', sel: null, filter: 'active', saving: false, hiddenAt: 0 };
let root, body, statusEl;

// ---------- liten DOM-hjälp (all text via textContent – ingen HTML från data) ----------
function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'value') el.value = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const k of kids.flat()) if (k != null && k !== false) el.append(k instanceof Node ? k : document.createTextNode(String(k)));
  return el;
}
const field = (label, input) => h('label', { class: 'bf' }, h('span', {}, label), input);
const fmtDate = (iso) => (iso ? new Date(iso.length === 10 ? `${iso}T12:00:00` : iso).toLocaleDateString('sv-SE', { day: 'numeric', month: 'short', year: 'numeric' }) : '–');
const plusDays = (n) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);

function setStatus(msg, bad = false) {
  statusEl.textContent = msg;
  statusEl.className = 'biz-status' + (bad ? ' bad' : '');
}

// ---------- spara / ladda ----------
async function readRemote(token) {
  if (token) {
    const f = await getFile(token, CRM_PATH);
    return f ? { box: JSON.parse(f.text), sha: f.sha } : null;
  }
  // Utan nyckel (ny telefon): läs den publicerade, krypterade filen
  const res = await fetch(`${CRM_PATH}?t=${Date.now()}`, { cache: 'no-store' });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`kunde inte läsa (${res.status})`);
  return { box: await res.json(), sha: null };
}

async function save(what = 'Uppdatera') {
  if (!S.crm || !S.key) return;
  const box = await encryptJson(S.key, S.salt, S.crm, S.iter);
  try { localStorage.setItem('parkera.crmCache', JSON.stringify(box)); } catch { /* fullt */ }
  const token = S.crm.github?.token;
  if (!token) { setStatus('Sparat i telefonen – lägg in GitHub-nyckel för att spara i molnet.', true); return; }
  S.saving = true;
  setStatus('Sparar…');
  try {
    if (!S.sha) S.sha = (await getFile(token, CRM_PATH))?.sha;
    S.sha = await putFile(token, CRM_PATH, JSON.stringify(box), `Företagsdata: ${what} (krypterad)`, S.sha);
    setStatus(`Sparat ${new Date().toLocaleTimeString('sv-SE', { hour: '2-digit', minute: '2-digit' })} ✓`);
  } catch (e) {
    setStatus(`Kunde inte spara: ${e.message}. Ändringen finns kvar i telefonen.`, true);
  } finally { S.saving = false; }
}

function lock() {
  S.key = null; S.crm = null; S.sha = null; S.view = 'home'; S.sel = null;
  render();
}

// ---------- vyer ----------
async function viewUnlock() {
  body.replaceChildren(h('p', { class: 'hint' }, 'Hämtar…'));
  let remote = null;
  try { remote = await readRemote(null); } catch { /* offline */ }
  let box = remote?.box;
  if (!box) { try { box = JSON.parse(localStorage.getItem('parkera.crmCache') || 'null'); } catch { box = null; } }

  if (!box) return viewSetup();
  const code = h('input', { type: 'password', autocomplete: 'current-password', placeholder: 'Adminkod', class: 'bi' });
  const err = h('p', { class: 'hint bad' });
  const form = h('form', { class: 'bcard', onsubmit: async (e) => {
    e.preventDefault();
    err.textContent = 'Låser upp…';
    try {
      const key = await deriveKey(code.value, box.salt, box.iter);
      const crm = await decryptJson(key, box);
      Object.assign(S, { key, salt: box.salt, iter: box.iter, crm, sha: remote?.sha ?? null });
      code.value = '';
      // Färskaste versionen via GitHub om nyckeln finns
      if (crm.github?.token) {
        try {
          const fresh = await readRemote(crm.github.token);
          if (fresh && fresh.box.updated > box.updated) S.crm = await decryptJson(key, fresh.box);
          S.sha = fresh?.sha ?? null;
        } catch { /* använd det vi har */ }
      }
      render();
    } catch {
      err.textContent = 'Fel kod.';
    }
  } }, h('b', {}, 'Lås upp företagsdelen'), code, h('button', { class: 'primary wide', type: 'submit' }, 'Lås upp'), err);
  body.replaceChildren(form);
  code.focus();
}

function viewSetup() {
  const c1 = h('input', { type: 'password', autocomplete: 'new-password', placeholder: 'Välj adminkod (minst 12 tecken)', class: 'bi' });
  const c2 = h('input', { type: 'password', autocomplete: 'new-password', placeholder: 'Samma kod igen', class: 'bi' });
  const tok = h('input', { type: 'password', autocomplete: 'off', placeholder: 'github_pat_…', class: 'bi', spellcheck: 'false' });
  const err = h('p', { class: 'hint bad' });
  const form = h('form', { class: 'bcard', onsubmit: async (e) => {
    e.preventDefault();
    const p = codeProblem(c1.value);
    if (p) { err.textContent = p; return; }
    if (c1.value !== c2.value) { err.textContent = 'Koderna är inte lika.'; return; }
    err.textContent = 'Kontrollerar GitHub-nyckeln…';
    const t = tok.value.trim();
    if (t) {
      const r = await testToken(t);
      if (!r.ok) { err.textContent = `GitHub-nyckeln fungerar inte: ${r.reason}.`; return; }
    }
    err.textContent = 'Skapar…';
    const salt = newSalt();
    const key = await deriveKey(c1.value, salt);
    const crm = emptyCrm();
    crm.github.token = t;
    seedFirstLeads(crm);
    addLog(crm, 'Företagsdelen skapades', { type: 'note' });
    Object.assign(S, { key, salt, iter: undefined, crm, sha: null });
    c1.value = c2.value = tok.value = '';
    render();
    await save('Skapa');
  } },
  h('b', {}, 'Skapa företagsdelen'),
  h('p', { class: 'hint' }, 'Adminkoden låser upp allt. Den sparas inte någonstans – glöm den inte. Kunddatan sparas krypterad i ditt GitHub-repo, så den finns kvar om du byter telefon.'),
  c1, c2,
  h('b', {}, 'GitHub-nyckel (för att spara och hantera licenser)'),
  h('ol', { class: 'hint steps' },
    h('li', {}, 'Öppna ', h('a', { href: 'https://github.com/settings/personal-access-tokens/new', target: '_blank', rel: 'noopener noreferrer' }, 'github.com/settings/personal-access-tokens/new'), '.'),
    h('li', {}, 'Namn: Parkera. Utgång: 1 år. Repository access: Only select repositories → parkera.'),
    h('li', {}, 'Permissions → Repository → Contents: Read and write. Tryck Generate token och klistra in här.')),
  tok,
  h('button', { class: 'primary wide', type: 'submit' }, 'Skapa'), err);
  body.replaceChildren(form);
}

function viewHome() {
  const s = summary(S.crm);
  const tiles = h('div', { class: 'btiles' },
    tile('Aktiva kunder', String(s.activeCount)),
    tile('Intäkt denna månad', fmtKr(s.thisMonth)),
    tile('Totalt betalt', fmtKr(s.total)),
    tile('Kontaktade', String(s.leadCount)));
  const seg = h('div', { class: 'seg seg3' }, ...[['active', 'Aktiva'], ['lead', 'Kontaktade'], ['all', 'Alla']].map(([k, l]) =>
    h('button', { type: 'button', class: S.filter === k ? 'on' : '', onclick: () => { S.filter = k; render(); } }, l)));
  const list = sortedCustomers(S.crm, S.filter);
  const ul = h('ul', { class: 'list blist' }, list.length ? list.map((c) => {
    const lp = lastPayment(c);
    return h('li', { class: 'tappable', onclick: () => { S.view = 'customer'; S.sel = c.id; render(); } },
      h('div', {},
        h('div', { class: 'n' }, c.company),
        h('div', { class: 'm' }, h('span', { class: `tag st-${c.status}` }, STATUSES[c.status]),
          c.license ? h('span', { class: 'tag unknown' }, c.license.active === false ? 'Licens pausad' : `Licens${c.license.expires ? ` t.o.m. ${c.license.expires}` : ''}`) : ''),
        h('div', { class: 'm' }, `Betalat ${fmtKr(totalPaid(c))} · senast ${lp ? fmtDate(lp.date) : '–'}`),
        usageLine(c) ? h('div', { class: 'm use' }, usageLine(c)) : ''),
      h('span', { class: 'chev' }, '›'));
  }) : h('li', { class: 'empty' }, 'Inga kunder här.'));
  // Hämta statistik i bakgrunden och rita om när den kommit
  if (S.crm.stats?.url && Date.now() - statsCache.at > 300000) loadStats().then(() => { if (S.view === 'home' && S.crm) viewHome(); });
  body.replaceChildren(tiles, statsCache.err ? h('p', { class: 'hint bad' }, `Statistik: ${statsCache.err}`) : '', h('div', { class: 'brow' }, seg,
    h('button', { class: 'ghost', type: 'button', onclick: () => { S.view = 'new'; render(); } }, '+ Ny kund')), ul);
}
const tile = (label, value) => h('div', { class: 'btile' }, h('small', {}, label), h('b', {}, value));

function customerForm(c, onSubmit, submitLabel) {
  const inp = (name, ph, type = 'text') => h('input', { name, type, placeholder: ph, value: c?.[name] ?? '', class: 'bi', autocomplete: 'off' });
  const status = h('select', { name: 'status', class: 'bi' }, Object.entries(STATUSES).map(([k, l]) => h('option', { value: k, ...(c?.status === k ? { selected: true } : {}) }, l)));
  const notes = h('textarea', { name: 'notes', class: 'bi', rows: '3', placeholder: 'Anteckningar' });
  notes.value = c?.notes || '';
  return h('form', { class: 'bcard', onsubmit: (e) => {
    e.preventDefault();
    onSubmit(Object.fromEntries(new FormData(e.target)));
  } },
  field('Företag', inp('company', 'Företagets namn')),
  field('Kontaktperson', inp('contact', 'Namn')),
  field('E-post', inp('email', 'namn@foretag.se', 'email')),
  field('Telefon', inp('phone', '070-…', 'tel')),
  field('Hemsida', inp('website', 'foretag.se')),
  field('Status', status),
  field('Pris per månad (kr)', inp('price', '0', 'number')),
  field('Anteckningar', notes),
  h('button', { class: 'primary wide', type: 'submit' }, submitLabel));
}

function viewNew() {
  body.replaceChildren(back(), customerForm(null, (f) => {
    const c = addCustomer(S.crm, f);
    S.view = 'customer'; S.sel = c.id;
    render(); save(`Ny kund ${c.company}`);
  }, 'Lägg till kund'));
}

function viewCustomer() {
  const c = S.crm.customers.find((x) => x.id === S.sel);
  if (!c) { S.view = 'home'; return render(); }
  const web = websiteUrl(c.website);
  const contact = h('div', { class: 'bcard bcontact' },
    h('div', { class: 'n big' }, c.company),
    h('div', { class: 'm' }, h('span', { class: `tag st-${c.status}` }, STATUSES[c.status]), c.price ? ` ${fmtKr(c.price)}/mån` : ''),
    usageLine(c) ? h('div', { class: 'm use' }, usageLine(c)) : '',
    h('div', { class: 'blinks' },
      c.email ? h('a', { href: `mailto:${encodeURIComponent(c.email).replace('%40', '@')}` }, '✉︎ ', c.email) : '',
      c.phone ? h('a', { href: `tel:${c.phone.replace(/[^\d+]/g, '')}` }, '☎︎ ', c.phone) : '',
      web ? h('a', { href: web, target: '_blank', rel: 'noopener noreferrer' }, '↗ ', c.website) : ''));

  // Betalningar
  const amount = h('input', { type: 'number', inputmode: 'decimal', step: '0.01', min: '0', placeholder: 'Belopp kr', class: 'bi' });
  const date = h('input', { type: 'date', value: new Date().toISOString().slice(0, 10), class: 'bi' });
  const pnote = h('input', { type: 'text', placeholder: 'Notering (t.ex. faktura 1001)', class: 'bi' });
  const pays = h('div', { class: 'bcard' },
    h('div', { class: 'bh' }, h('b', {}, 'Betalningar'), h('span', {}, `Totalt ${fmtKr(totalPaid(c))}`)),
    c.payments.length ? h('ul', { class: 'blines' }, c.payments.map((p) => h('li', {},
      h('span', {}, fmtDate(p.date)), h('b', {}, fmtKr(p.amount)), h('small', {}, p.note),
      h('button', { class: 'x', type: 'button', 'aria-label': 'Ta bort betalning', onclick: () => {
        if (!confirmInline(`Ta bort ${fmtKr(p.amount)} från ${p.date}?`)) return;
        removePayment(S.crm, c.id, p.id); render(); save('Ta bort betalning');
      } }, '✕')))) : h('p', { class: 'hint' }, 'Inga betalningar än.'),
    h('form', { class: 'brow3', onsubmit: (e) => {
      e.preventDefault();
      if (addPayment(S.crm, c.id, { amount: amount.value, date: date.value, note: pnote.value })) { render(); save('Betalning'); }
    } }, amount, date, pnote, h('button', { class: 'ghost', type: 'submit' }, 'Lägg till')));

  // Licens
  const lic = c.license;
  const licLink = lic?.token ? `${APP_URL}?licens=${lic.token}` : null;
  const licBox = h('div', { class: 'bcard' }, h('b', {}, 'Licens'),
    lic ? [
      h('p', { class: 'hint' }, lic.active === false ? 'Pausad – appen är låst för kunden.' : `Aktiv${lic.expires ? ` till och med ${lic.expires}` : ' tills vidare'}.`),
      licLink ? h('div', { class: 'out' }, licLink) : '',
      h('div', { class: 'bbtns' },
        licLink ? h('button', { class: 'ghost', type: 'button', onclick: (e) => copy(licLink, e.target) }, 'Kopiera länk') : '',
        licLink && c.email ? h('a', { class: 'ghost', href: inviteMail(c, licLink) }, 'Mejla länken') : '',
        lic.active === false
          ? h('button', { class: 'ghost', type: 'button', onclick: () => setLicense(c, { active: true }, 'Licens aktiverad') }, 'Aktivera')
          : h('button', { class: 'ghost danger', type: 'button', onclick: () => setLicense(c, { active: false }, 'Licens pausad') }, 'Pausa (stäng av)'),
        h('button', { class: 'ghost', type: 'button', onclick: () => setLicense(c, { expires: plusDays(7), active: true }, 'Licens förlängd 7 dagar') }, '+7 dagar'),
        h('button', { class: 'ghost', type: 'button', onclick: () => setLicense(c, { expires: plusDays(31), active: true }, 'Licens förlängd en månad') }, '+1 månad'),
        h('button', { class: 'ghost', type: 'button', onclick: () => setLicense(c, { expires: null, active: true }, 'Licens tills vidare') }, 'Tills vidare')),
    ] : [
      h('p', { class: 'hint' }, 'Ingen licens än. Skapa en när kunden ska testa eller har betalat.'),
      h('div', { class: 'bbtns' },
        h('button', { class: 'primary', type: 'button', onclick: () => createLicense(c, plusDays(7)) }, 'Provvecka (7 dagar)'),
        h('button', { class: 'ghost', type: 'button', onclick: () => createLicense(c, null) }, 'Tills vidare')),
    ]);

  // Loggbok för kunden
  const note = h('textarea', { class: 'bi', rows: '2', placeholder: 'Skriv i loggboken: samtal, möte, feedback…' });
  const entries = S.crm.log.filter((e) => e.customerId === c.id);
  const logBox = h('div', { class: 'bcard' }, h('b', {}, 'Loggbok'),
    h('form', { class: 'brow2', onsubmit: (e) => {
      e.preventDefault();
      if (addLog(S.crm, note.value, { customerId: c.id })) { render(); save('Loggbok'); }
    } }, note, h('button', { class: 'ghost', type: 'submit' }, 'Spara')),
    logList(entries, false));

  const edit = h('details', { class: 'bcard' }, h('summary', {}, 'Ändra uppgifter'),
    customerForm(c, (f) => { updateCustomer(S.crm, c.id, f); render(); save(`Ändra ${c.company}`); }, 'Spara ändringar'));
  body.replaceChildren(back(), contact, licBox, pays, logBox, edit);
}

function viewLog() {
  const note = h('textarea', { class: 'bi', rows: '2', placeholder: 'Ny anteckning i företagets loggbok' });
  body.replaceChildren(
    h('form', { class: 'bcard brow2', onsubmit: (e) => {
      e.preventDefault();
      if (addLog(S.crm, note.value)) { render(); save('Loggbok'); }
    } }, note, h('button', { class: 'ghost', type: 'submit' }, 'Spara')),
    h('div', { class: 'bcard' }, logList(S.crm.log, true)));
}

function logList(entries, withCompany) {
  if (!entries.length) return h('p', { class: 'hint' }, 'Inget i loggboken än.');
  const name = (id) => S.crm.customers.find((c) => c.id === id)?.company;
  const icon = { payment: '💰', status: '↺', customer: '＋', license: '🔑', mail: '✉︎', note: '✎' };
  return h('ul', { class: 'blog' }, entries.slice(0, 300).map((e) => h('li', {},
    h('span', { class: 'bi-ic' }, icon[e.type] || '✎'),
    h('div', {},
      h('small', {}, `${new Date(e.at).toLocaleString('sv-SE', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })}${withCompany && e.customerId && name(e.customerId) ? ` · ${name(e.customerId)}` : ''}`),
      h('div', {}, e.text)))));
}

function viewSettings() {
  const tok = h('input', { type: 'password', class: 'bi', placeholder: S.crm.github?.token ? 'Ny GitHub-nyckel (lämna tomt för att behålla)' : 'github_pat_…', autocomplete: 'off' });
  const msg = h('p', { class: 'hint' });
  body.replaceChildren(
    h('form', { class: 'bcard', onsubmit: async (e) => {
      e.preventDefault();
      const t = tok.value.trim();
      if (!t) return;
      msg.textContent = 'Kontrollerar…';
      const r = await testToken(t);
      if (!r.ok) { msg.textContent = `Fungerar inte: ${r.reason}.`; return; }
      S.crm.github.token = t; tok.value = '';
      msg.textContent = 'Sparad.';
      save('Ny GitHub-nyckel');
    } }, h('b', {}, 'GitHub-nyckel'),
    h('p', { class: 'hint' }, S.crm.github?.token ? 'En nyckel finns sparad (krypterad).' : 'Ingen nyckel – ändringar sparas bara i den här telefonen.'),
    tok, h('button', { class: 'ghost wide', type: 'submit' }, 'Byt nyckel'), msg),
    statsForm(),
    h('div', { class: 'bcard' }, h('b', {}, 'Säkerhet'),
      h('p', { class: 'hint' }, 'Företagsdelen låses automatiskt efter 5 minuter i bakgrunden. Allt sparas krypterat (AES-256) med din adminkod – utan koden går datan inte att läsa, inte ens för den som ser repot.'),
      h('button', { class: 'ghost wide', type: 'button', onclick: lock }, 'Lås nu')));
}

function statsForm() {
  const url = h('input', { class: 'bi', type: 'url', placeholder: 'https://parkera-stats.….workers.dev', value: S.crm.stats?.url || '', autocomplete: 'off' });
  const key = h('input', { class: 'bi', type: 'password', placeholder: S.crm.stats?.key ? 'Nyckel sparad (lämna tomt för att behålla)' : 'Statistiknyckel (STATS_KEY)', autocomplete: 'off' });
  const msg = h('p', { class: 'hint' });
  return h('form', { class: 'bcard', onsubmit: async (e) => {
    e.preventDefault();
    const u = url.value.trim();
    if (u && !/^https:\/\/[a-z0-9.-]+\.workers\.dev\/?$/i.test(u)) { msg.textContent = 'Adressen ska sluta på .workers.dev'; return; }
    S.crm.stats = { url: u, key: key.value.trim() || S.crm.stats?.key || '' };
    key.value = '';
    msg.textContent = 'Testar…';
    const d = await loadStats(true);
    msg.textContent = d ? `Fungerar – ${Object.keys(d.byLicense || {}).length} företag med användning senaste 30 dagarna.` : `Fungerar inte: ${statsCache.err}`;
    save('Statistikinställning');
  } }, h('b', {}, 'Användningsstatistik'),
  h('p', { class: 'hint' }, 'Visar per kund hur många sökningar och Kör-tryck de gjort. Kräver statistik-workern (se worker/README.md). Adressen ska också läggas in i config.js så att appen skickar händelser.'),
  url, key, h('button', { class: 'ghost wide', type: 'submit' }, 'Spara och testa'), msg);
}

const back = () => h('button', { class: 'link bback', type: 'button', onclick: () => { S.view = 'home'; S.sel = null; render(); } }, '‹ Kunder');

// ---------- licenser via GitHub ----------
async function createLicense(c, expires) {
  const token = S.crm.github?.token;
  if (!token) { setStatus('Lägg in en GitHub-nyckel under Inställningar först.', true); return; }
  setStatus('Skapar licens…');
  try {
    const lic = await newLicense({ company: c.company, expires });
    await putFile(token, `data/licenses/${lic.id}.json`, JSON.stringify(lic.record, null, 2) + '\n', `Licens: ${c.company}`);
    c.license = { id: lic.id, token: lic.token, expires, active: true };
    if (c.status === 'lead') updateCustomer(S.crm, c.id, { status: expires ? 'trial' : 'active' });
    addLog(S.crm, `Licens skapad för ${c.company}${expires ? ` (t.o.m. ${expires})` : ' (tills vidare)'}`, { customerId: c.id, type: 'license' });
    render();
    await save('Ny licens');
    setStatus('Licensen fungerar om någon minut. Skicka länken till kunden.');
  } catch (e) { setStatus(`Kunde inte skapa licens: ${e.message}`, true); }
}

async function setLicense(c, patch, logText) {
  const token = S.crm.github?.token;
  if (!token || !c.license) return;
  setStatus('Uppdaterar licens…');
  try {
    const path = `data/licenses/${c.license.id}.json`;
    const f = await getFile(token, path);
    const rec = f ? JSON.parse(f.text) : {};
    if ('active' in patch) rec.active = patch.active;
    if ('expires' in patch) rec.expires = patch.expires;
    await putFile(token, path, JSON.stringify(rec, null, 2) + '\n', `Licens: ${c.company} – ${logText}`, f?.sha);
    Object.assign(c.license, patch);
    if (patch.active === false && c.status === 'active') updateCustomer(S.crm, c.id, { status: 'paused' });
    if (patch.active === true && c.status === 'paused') updateCustomer(S.crm, c.id, { status: 'active' });
    addLog(S.crm, `${logText}: ${c.company}${patch.expires ? ` (t.o.m. ${patch.expires})` : ''}`, { customerId: c.id, type: 'license' });
    render();
    await save('Licens');
  } catch (e) { setStatus(`Kunde inte uppdatera licensen: ${e.message}`, true); }
}

function inviteMail(c, link) {
  const subject = 'Er länk till Parkera';
  const text = `Hej!\n\nHär är er personliga länk till Parkera:\n${link}\n\nÖppna länken i mobilen en gång, så sparas licensen. Lägg gärna appen på hemskärmen (Dela → Lägg till på hemskärmen).\n\nHör av er om något krånglar!\n\nMed vänliga hälsningar\nElias Sahli, Parkera`;
  return `mailto:${encodeURIComponent(c.email).replace('%40', '@')}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(text)}`;
}

async function copy(text, btn) {
  try { await navigator.clipboard.writeText(text); btn.textContent = 'Kopierad ✓'; } catch { /* markera manuellt */ }
}
// Bekräftelse utan webbläsarens dialogrutor: andra trycket inom 4 s räknas
let pendingConfirm = null;
function confirmInline(msg) {
  if (pendingConfirm && pendingConfirm.msg === msg && Date.now() - pendingConfirm.at < 4000) { pendingConfirm = null; return true; }
  pendingConfirm = { msg, at: Date.now() };
  setStatus(`${msg} Tryck igen för att bekräfta.`, true);
  return false;
}

// ---------- ram ----------
function render() {
  const tabs = root.querySelector('.btabs');
  tabs.hidden = !S.crm;
  tabs.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.v === (S.view === 'customer' || S.view === 'new' ? 'home' : S.view)));
  if (!S.crm) return viewUnlock();
  ({ home: viewHome, new: viewNew, customer: viewCustomer, log: viewLog, settings: viewSettings }[S.view] || viewHome)();
  body.scrollTop = 0;
}

export function openBiz() {
  root.hidden = false;
  document.getElementById('sheetBg').hidden = false;
  render();
}
export function closeBiz() {
  root.hidden = true;
  document.getElementById('sheetBg').hidden = true;
}

export function initBiz() {
  root = document.getElementById('biz');
  body = document.getElementById('bizBody');
  statusEl = document.getElementById('bizStatus');
  document.getElementById('bizClose').addEventListener('click', closeBiz);
  root.querySelectorAll('.btabs button').forEach((b) => b.addEventListener('click', () => { S.view = b.dataset.v; S.sel = null; render(); }));
  // Lås efter 5 minuter i bakgrunden
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') S.hiddenAt = Date.now();
    else if (S.key && Date.now() - S.hiddenAt > LOCK_AFTER_MS && S.hiddenAt) lock();
  });
}
