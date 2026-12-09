// Sond: kan nattjobbet läsa Transportstyrelsens trafikföreskriftssamling (STFS)?
// Läser robots.txt först och hämtar bara sidor som tillåts. Skriver en sammanfattning
// (statuskoder, titlar, länkar, formulärfält) till data/probe/stfs.json – ingen föreskriftsdata sparas.
import { mkdir, writeFile } from 'node:fs/promises';

const HOST = 'https://rdt.transportstyrelsen.se';
const UA = 'Parkera/1.0 (+https://eliassahli.github.io/parkera; elias.parkera@gmail.com)';
const START = ['/rdt/defaultstfs.aspx', '/rdt/AF06_Search.aspx?UseStfs=1'];
const MAX_FOLLOW = 8;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function disallowed(robots, path) {
  // Enkel tolkning: regler under "User-agent: *"
  let active = false;
  const rules = [];
  for (const raw of String(robots || '').split(/\r?\n/)) {
    const line = raw.replace(/#.*/, '').trim();
    const m = line.match(/^([a-z-]+)\s*:\s*(.*)$/i);
    if (!m) continue;
    const [, key, val] = m;
    if (/^user-agent$/i.test(key)) active = val.trim() === '*';
    else if (active && /^(dis)?allow$/i.test(key)) rules.push({ allow: /^allow$/i.test(key), path: val.trim() });
  }
  let best = null;
  for (const r of rules) {
    if (!r.path) continue;
    if (path.toLowerCase().startsWith(r.path.toLowerCase()) && (!best || r.path.length > best.path.length)) best = r;
  }
  return best ? !best.allow : false;
}

function summarize(html) {
  const title = (html.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1]?.trim() || null;
  const links = [...new Set([...html.matchAll(/href\s*=\s*["']([^"'#]+)["']/gi)].map((m) => m[1]))].slice(0, 120);
  const fields = [...new Set([...html.matchAll(/<(?:input|select)[^>]*name\s*=\s*["']([^"']+)["']/gi)].map((m) => m[1]))].slice(0, 80);
  const forms = [...html.matchAll(/<form[^>]*action\s*=\s*["']([^"']*)["']/gi)].map((m) => m[1]);
  return { title, links, fields, forms };
}

async function get(url) {
  try {
    const res = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'text/html,*/*' }, redirect: 'follow' });
    const text = await res.text();
    return { url, finalUrl: res.url, status: res.status, type: res.headers.get('content-type'), bytes: text.length, text };
  } catch (e) {
    // "fetch failed" säger inget – spara orsaken (DNS, TLS-certifikat, timeout …)
    const c = e.cause || {};
    return { url, error: [e.message, c.code, c.message].filter(Boolean).join(' | ') };
  }
}

import { execFileSync } from 'node:child_process';

// Jämförelse med curl (systemets certifikat) för att se om felet är Node-specifikt
function curlCheck(url) {
  try {
    const o = execFileSync('curl', ['-sS', '-o', '/dev/null', '-m', '25', '-A', UA, '-w', '%{http_code} %{ssl_verify_result} %{remote_ip} %{url_effective}', url], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    return o.trim();
  } catch (e) {
    return `fel: ${(e.stderr || e.message || '').toString().trim().slice(0, 300)}`;
  }
}

async function main() {
  const out = { checked: new Date().toISOString(), host: HOST, robots: null, curl: {}, pages: [] };
  for (const u of [`${HOST}/robots.txt`, `${HOST}/rdt/defaultstfs.aspx`, 'https://www.stfs.se/', 'http://www.stfs.se/']) out.curl[u] = curlCheck(u);
  const r = await get(`${HOST}/robots.txt`);
  out.robots = { status: r.status ?? null, error: r.error ?? null, text: r.status === 200 ? r.text.slice(0, 4000) : null };
  const robots = r.status === 200 ? r.text : '';

  const queue = [...START];
  const seen = new Set();
  while (queue.length && out.pages.length < START.length + MAX_FOLLOW) {
    const path = queue.shift();
    if (seen.has(path)) continue;
    seen.add(path);
    if (disallowed(robots, path)) { out.pages.push({ path, skipped: 'robots.txt' }); continue; }
    const page = await get(HOST + path);
    const entry = { path, status: page.status ?? null, error: page.error ?? null, finalUrl: page.finalUrl, type: page.type, bytes: page.bytes };
    if (page.text && /html/i.test(page.type || '')) {
      Object.assign(entry, summarize(page.text));
      // Följ några interna länkar som ser ut att leda till sökning/föreskrifter
      for (const href of entry.links) {
        let u;
        try { u = new URL(href, page.finalUrl || HOST + path); } catch { continue; }
        if (u.origin !== HOST) continue;
        const p = u.pathname + u.search;
        if (/stfs|sok|search|forfattning|foreskrift|AF0|karta|kommun|export|xml/i.test(p) && !seen.has(p)) queue.push(p);
      }
    }
    out.pages.push(entry);
    await sleep(1500);
  }
  await mkdir('data/probe', { recursive: true });
  await writeFile('data/probe/stfs.json', JSON.stringify(out, null, 1) + '\n');
  console.log(out.curl);
  console.log(`STFS-sond: robots ${out.robots.status}, ${out.pages.length} sidor`);
  for (const p of out.pages) console.log(p.path, p.status ?? p.skipped ?? p.error, p.title || '');
}

if (import.meta.url === `file://${process.argv[1]}`) main();
