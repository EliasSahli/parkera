// gh.js – sparar filer i GitHub-repot direkt från appen (kräver en GitHub-nyckel med
// behörighet "Contents: Read and write" för bara det här repot). Nyckeln ligger krypterad
// i företagsdatan, aldrig öppet.

export const REPO = 'EliasSahli/parkera';
export const BRANCH = 'main';
const API = `https://api.github.com/repos/${REPO}/contents/`;

const toB64 = (text) => btoa(String.fromCharCode(...new TextEncoder().encode(text)));
const fromB64 = (b) => new TextDecoder().decode(Uint8Array.from(atob(b.replace(/\s/g, '')), (c) => c.charCodeAt(0)));

function headers(token) {
  return { Accept: 'application/vnd.github+json', Authorization: `Bearer ${token}`, 'X-GitHub-Api-Version': '2022-11-28' };
}
const okPath = (p) => /^data\/(licenses\/[a-z0-9-]+|crm)\.(json|enc\.json)$/.test(p);

// -> { text, sha } eller null om filen saknas
export async function getFile(token, path) {
  if (!okPath(path)) throw new Error('otillåten sökväg');
  const res = await fetch(`${API}${path}?ref=${BRANCH}&t=${Date.now()}`, { headers: headers(token), cache: 'no-store' });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(errText(res.status));
  const j = await res.json();
  return { text: fromB64(j.content || ''), sha: j.sha };
}

export async function putFile(token, path, text, message, sha = undefined) {
  if (!okPath(path)) throw new Error('otillåten sökväg');
  const res = await fetch(`${API}${path}`, {
    method: 'PUT',
    headers: { ...headers(token), 'Content-Type': 'application/json' },
    body: JSON.stringify({ message, content: toB64(text), branch: BRANCH, ...(sha ? { sha } : {}) }),
  });
  if (!res.ok) throw new Error(errText(res.status));
  const j = await res.json();
  return j.content?.sha;
}

export async function testToken(token) {
  const res = await fetch(`https://api.github.com/repos/${REPO}`, { headers: headers(token) });
  if (!res.ok) return { ok: false, reason: errText(res.status) };
  const j = await res.json();
  return j.permissions?.push ? { ok: true } : { ok: false, reason: 'nyckeln saknar skrivbehörighet' };
}

function errText(status) {
  if (status === 401) return 'GitHub-nyckeln är ogiltig eller har gått ut';
  if (status === 403) return 'GitHub-nyckeln saknar behörighet';
  if (status === 409) return 'filen ändrades samtidigt – försök igen';
  if (status === 422) return 'GitHub nekade ändringen';
  return `GitHub svarade ${status}`;
}
