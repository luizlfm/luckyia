// Armazenamento do LUCKY na nuvem: banco D1 da Cloudflare (tabela chave → JSON).
// Segredos (Smart Life, DVR) são cifrados com AES-GCM usando o segredo DATA_KEY do Worker.

export async function getJson(env, key, fallback) {
  const row = await env.DB.prepare('SELECT v FROM kv WHERE k = ?').bind(key).first();
  if (!row) return fallback;
  try { return JSON.parse(row.v); } catch { return fallback; }
}

export async function putJson(env, key, value) {
  await env.DB.prepare('INSERT INTO kv (k, v, at) VALUES (?, ?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v, at = excluded.at')
    .bind(key, JSON.stringify(value), Date.now()).run();
  return value;
}

export async function delKey(env, key) {
  await env.DB.prepare('DELETE FROM kv WHERE k = ?').bind(key).run();
}

// ---------- Cifra ----------
const enc = new TextEncoder();
const dec = new TextDecoder();
const b64 = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes)));
const unb64 = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

let keyCache = null;
async function dataKey(env) {
  if (!env.DATA_KEY) throw new Error('Segredo DATA_KEY não configurado no Worker.');
  // Ignora quebras de linha/BOM que o terminal possa ter colado junto com o segredo.
  const clean = String(env.DATA_KEY).replace(/[^A-Za-z0-9+/=]/g, '');
  keyCache ??= await crypto.subtle.importKey('raw', unb64(clean), 'AES-GCM', false, ['encrypt', 'decrypt']);
  return keyCache;
}

export async function seal(env, text) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await dataKey(env), enc.encode(String(text)));
  return `${b64(iv)}.${b64(data)}`;
}

export async function open(env, sealed) {
  const [iv, data] = String(sealed || '').split('.');
  if (!iv || !data) throw new Error('Segredo inválido');
  return dec.decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(iv) }, await dataKey(env), unb64(data)));
}

export function hex(bytes) {
  return [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function randomHex(size = 32) {
  return hex(crypto.getRandomValues(new Uint8Array(size)));
}
