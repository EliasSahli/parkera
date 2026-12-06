// Hälsokoll efter nattens hämtningar: jämför varje källa med det som redan är sparat (HEAD).
// Rasar en källa (färre än 60 % av gårdagen) eller försvinner den läggs gårdagens data tillbaka,
// så att appen aldrig tappar platser för att en webbplats ändrat sig. Resultatet skrivs till
// data/health.json och larmen till GITHUB_OUTPUT så att jobbet kan skapa ett GitHub-ärende.
import { readFile, writeFile, appendFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';

export const SOURCES = [
  { name: 'Göteborgs Stad', path: 'data/gbg', kind: 'tiles', maxAgeDays: 2 },
  { name: 'OpenStreetMap', path: 'data/osm', kind: 'tiles', maxAgeDays: 3 },
  { name: 'NOBIL (laddplatser)', path: 'data/nobil', kind: 'tiles', maxAgeDays: 3 },
  { name: 'Apcoa', path: 'data/apcoa.json', kind: 'file', maxAgeDays: 9 },
  { name: 'Aimo Park', path: 'data/aimo.json', kind: 'file', maxAgeDays: 9 },
];
const DROP = 0.6;

// Antal platser och datum ur en källas innehåll
export function measure(kind, text) {
  if (!text) return null;
  try {
    const j = JSON.parse(text);
    if (kind === 'tiles') return { count: Object.values(j.cells || {}).reduce((a, b) => a + b, 0), generated: j.generated };
    return { count: j.count ?? (j.items || []).length, generated: j.generated };
  } catch { return null; }
}

// Ren bedömning (testbar): prev/now = { count, generated } eller null
export function judge(prev, now, { maxAgeDays, today = Date.now() } = {}) {
  if (!now && prev) return 'saknas';
  if (!now) return 'ny-saknas';
  if (prev && prev.count >= 20 && now.count < prev.count * DROP) return 'ras';
  if (maxAgeDays && now.generated && today - Date.parse(now.generated) > maxAgeDays * 864e5) return 'gammal';
  return 'ok';
}

const indexFile = (s) => (s.kind === 'tiles' ? `${s.path}/index.json` : s.path);
function headText(path) {
  try { return execFileSync('git', ['show', `HEAD:${path}`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }); } catch { return null; }
}
async function nowText(path) {
  try { return await readFile(path, 'utf8'); } catch { return null; }
}
function restore(s) {
  execFileSync('git', ['checkout', 'HEAD', '--', s.path], { stdio: 'ignore' });
  if (s.kind === 'tiles') execFileSync('git', ['clean', '-fdq', '--', s.path], { stdio: 'ignore' });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const report = { checked: new Date().toISOString(), sources: {} };
  const alerts = [];
  for (const s of SOURCES) {
    const prev = measure(s.kind, headText(indexFile(s)));
    const now = measure(s.kind, await nowText(indexFile(s)));
    const status = judge(prev, now, { maxAgeDays: s.maxAgeDays });
    if (status === 'ras' || status === 'saknas') {
      restore(s);
      alerts.push(`${s.name}: ${status === 'ras' ? `rasade från ${prev.count} till ${now.count} platser` : 'saknas helt'} – gårdagens data används.`);
    } else if (status === 'gammal') {
      alerts.push(`${s.name}: har inte uppdaterats sedan ${now.generated.slice(0, 10)}.`);
    }
    report.sources[s.name] = { status, count: now?.count ?? null, prev: prev?.count ?? null, generated: now?.generated ?? null };
  }
  report.alerts = alerts;
  await writeFile('data/health.json', JSON.stringify(report, null, 1));
  console.log(JSON.stringify(report, null, 1));
  if (process.env.GITHUB_OUTPUT) {
    await appendFile(process.env.GITHUB_OUTPUT, `alerts<<EOF\n${alerts.join('\n')}\nEOF\n`);
  }
}
