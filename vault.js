// vault.js – kryptering av företagsdatan (kunder, betalningar, loggbok).
// Nyckeln tas fram ur adminkoden med PBKDF2 (600 000 varv, SHA-256) och datan krypteras med AES-GCM.
// Koden sparas aldrig – bara den krypterade filen. Utan koden är filen oläsbar.

export const ITERATIONS = 600000;
const enc = new TextEncoder();
const dec = new TextDecoder();

const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

export function newSalt() {
  return b64(crypto.getRandomValues(new Uint8Array(16)));
}

export async function deriveKey(code, saltB64, iterations = ITERATIONS) {
  const base = await crypto.subtle.importKey('raw', enc.encode(String(code).normalize('NFC')), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt: unb64(saltB64), iterations, hash: 'SHA-256' },
    base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'],
  );
}

// -> { v, alg, iter, salt, iv, ct, updated }  (allt utom ct/iv är öppet: salt och varvtal behövs för att låsa upp)
export async function encryptJson(key, saltB64, data, iterations = ITERATIONS) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, enc.encode(JSON.stringify(data)));
  return { v: 1, alg: 'PBKDF2-SHA256/AES-GCM', iter: iterations, salt: saltB64, iv: b64(iv), ct: b64(ct), updated: new Date().toISOString() };
}

// Kastar fel om koden är fel (AES-GCM upptäcker det)
export async function decryptJson(key, box) {
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(box.iv) }, key, unb64(box.ct));
  return JSON.parse(dec.decode(pt));
}

// Krav på adminkoden: lång nog för att filen är publik (en angripare kan gissa i lugn och ro)
export function codeProblem(code) {
  const c = String(code || '');
  if (c.length < 12) return 'Minst 12 tecken.';
  if (/^(.)\1+$/.test(c) || /^(0123|1234|abcd|qwer|parkera)/i.test(c)) return 'För lätt att gissa.';
  if (!/[a-zåäö]/i.test(c) || !/[^a-zåäö]/i.test(c)) return 'Blanda bokstäver med siffror eller tecken.';
  return null;
}
