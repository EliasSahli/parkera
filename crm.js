// crm.js – företagets kundregister och loggbok (ren logik, testbar i Node).
// Hela objektet krypteras av vault.js innan det sparas.

export const STATUSES = {
  lead: 'Kontaktad',
  trial: 'Provperiod',
  active: 'Aktiv kund',
  paused: 'Pausad',
  ended: 'Avslutad',
};
export const ACTIVE = new Set(['trial', 'active']);

const today = (now = new Date()) => now.toISOString().slice(0, 10);
const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);

export function emptyCrm() {
  return { v: 1, customers: [], log: [], github: { token: '' }, created: today() };
}

export function addLog(crm, text, { customerId = null, type = 'note', at = new Date().toISOString() } = {}) {
  const t = String(text || '').trim().slice(0, 2000);
  if (!t) return null;
  const e = { id: uid(), at, type, customerId, text: t };
  crm.log.unshift(e);
  return e;
}

export function addCustomer(crm, fields, { now = new Date() } = {}) {
  const c = {
    id: uid(),
    company: String(fields.company || '').trim().slice(0, 100) || 'Namnlöst företag',
    contact: String(fields.contact || '').trim().slice(0, 100),
    email: String(fields.email || '').trim().slice(0, 120),
    phone: String(fields.phone || '').trim().slice(0, 40),
    website: String(fields.website || '').trim().slice(0, 200),
    status: STATUSES[fields.status] ? fields.status : 'lead',
    price: Number(fields.price) || 0, // kr per månad (avtalat pris)
    notes: String(fields.notes || '').slice(0, 4000),
    payments: [],
    license: null, // { id, token, expires, active }
    created: today(now),
  };
  crm.customers.push(c);
  addLog(crm, `Ny kund: ${c.company} (${STATUSES[c.status]})`, { customerId: c.id, type: 'customer', at: now.toISOString() });
  return c;
}

export function updateCustomer(crm, id, fields) {
  const c = crm.customers.find((x) => x.id === id);
  if (!c) return null;
  const before = c.status;
  for (const k of ['company', 'contact', 'email', 'phone', 'website', 'notes']) {
    if (k in fields) c[k] = String(fields[k] || '').trim().slice(0, k === 'notes' ? 4000 : 200);
  }
  if ('price' in fields) c.price = Math.max(0, Number(fields.price) || 0);
  if (fields.status && STATUSES[fields.status] && fields.status !== before) {
    c.status = fields.status;
    addLog(crm, `${c.company}: ${STATUSES[before]} → ${STATUSES[c.status]}`, { customerId: c.id, type: 'status' });
  }
  return c;
}

export function addPayment(crm, id, { amount, date, note = '' }) {
  const c = crm.customers.find((x) => x.id === id);
  const a = Math.round(Number(String(amount).replace(',', '.')) * 100) / 100;
  if (!c || !Number.isFinite(a) || a <= 0) return null;
  const d = /^\d{4}-\d{2}-\d{2}$/.test(date || '') ? date : today();
  const p = { id: uid(), amount: a, date: d, note: String(note).slice(0, 200) };
  c.payments.push(p);
  c.payments.sort((x, y) => y.date.localeCompare(x.date));
  addLog(crm, `Betalning från ${c.company}: ${fmtKr(a)}${p.note ? ` (${p.note})` : ''}`, { customerId: c.id, type: 'payment', at: `${d}T12:00:00.000Z` });
  return p;
}

export function removePayment(crm, id, paymentId) {
  const c = crm.customers.find((x) => x.id === id);
  if (!c) return false;
  const p = c.payments.find((x) => x.id === paymentId);
  if (!p) return false;
  c.payments = c.payments.filter((x) => x.id !== paymentId);
  addLog(crm, `Betalning borttagen för ${c.company}: ${fmtKr(p.amount)} (${p.date})`, { customerId: c.id, type: 'payment' });
  return true;
}

export const totalPaid = (c) => c.payments.reduce((s, p) => s + p.amount, 0);
export const lastPayment = (c) => c.payments.reduce((m, p) => (!m || p.date > m.date ? p : m), null);

export function summary(crm, now = new Date()) {
  const month = today(now).slice(0, 7);
  const active = crm.customers.filter((c) => ACTIVE.has(c.status));
  const all = crm.customers.flatMap((c) => c.payments);
  return {
    activeCount: active.length,
    leadCount: crm.customers.filter((c) => c.status === 'lead').length,
    total: all.reduce((s, p) => s + p.amount, 0),
    thisMonth: all.filter((p) => p.date.startsWith(month)).reduce((s, p) => s + p.amount, 0),
    mrr: active.filter((c) => c.status === 'active').reduce((s, c) => s + (c.price || 0), 0),
  };
}

// Sortering i listan: aktiva först, sedan provperiod, kontaktade, pausade, avslutade
const ORDER = { active: 0, trial: 1, lead: 2, paused: 3, ended: 4 };
export function sortedCustomers(crm, filter = 'all') {
  return crm.customers
    .filter((c) => filter === 'all' || (filter === 'active' ? ACTIVE.has(c.status) : c.status === filter))
    .sort((a, b) => (ORDER[a.status] - ORDER[b.status]) || a.company.localeCompare(b.company, 'sv'));
}

export function fmtKr(n) {
  return `${Number(n || 0).toLocaleString('sv-SE', { maximumFractionDigits: 2 })} kr`;
}

// Webbadress -> klickbar https-länk (eller null)
export function websiteUrl(w) {
  const s = String(w || '').trim();
  if (!s) return null;
  try {
    const u = new URL(/^https?:\/\//i.test(s) ? s : `https://${s}`);
    return /^https?:$/.test(u.protocol) && u.hostname.includes('.') ? u.href : null;
  } catch { return null; }
}

// De företag som fick mejl 6 dec 2026 – läggs in när företagsdelen skapas första gången
export const FIRST_LEADS = [
  { company: 'VVS Group AB', email: 'info@vvsgroup.se', website: 'vvsgroup.se', phone: '010-330 93 93' },
  { company: 'Brunnsbo Rör AB', email: 'info@brunnsboror.se', website: 'brunnsboror.se', phone: '072-324 14 10' },
  { company: 'Rörinspektion i Göteborg AB', email: 'gbg@rorinsp.se', website: 'ror-inspektion.se', phone: '031-86 99 00' },
  { company: 'El-Fast Göteborg AB', email: 'info@elfastgbg.se', website: 'elfastgbg.com' },
  { company: 'Eliam Elteknik AB', email: 'info@eliamelteknik.se', website: 'eliamelteknik.se', phone: '070-730 34 04' },
  { company: 'Cleanhouse i Väst AB', email: 'info@cleanhousevast.se', website: 'cleanhousevast.se', phone: '031-300 88 58' },
  { company: 'Hemfrid', email: 'info@hemfrid.se', website: 'hemfrid.se' },
];
export function seedFirstLeads(crm) {
  for (const f of FIRST_LEADS) {
    const c = addCustomer(crm, { ...f, status: 'lead' }, { now: new Date('2026-12-06T19:15:00+01:00') });
    addLog(crm, `Mejl skickat: erbjudande om en veckas gratis test mot feedback`, { customerId: c.id, type: 'mail', at: '2026-12-06T19:15:00.000Z' });
  }
}
