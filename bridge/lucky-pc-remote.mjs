// Monitor PC de fora de casa.
// Um servidor separado (só 127.0.0.1:8768) responde APENAS /pc/stats, /pc/icon e /pc/action,
// e só com a chave do PC (X-Lucky-Key). Um túnel do Cloudflare aponta para ele e o endereço
// é registrado na nuvem do LUCKY, que repassa os pedidos de quem fez login no app.
// A chave fica em %APPDATA%\LUCKY\pc-key (a mesma é o segredo PC_KEY na nuvem).
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { existsSync, readFileSync } from 'node:fs';
import { timingSafeEqual } from 'node:crypto';
import path from 'node:path';

const CLOUD_API = process.env.LUCKY_CLOUD || 'https://lucky-api.placarproapp.workers.dev';
const PORT = Number(process.env.LUCKY_PC_REMOTE_PORT || 8768);

function findCloudflared() {
  const list = [process.env.LUCKY_CLOUDFLARED, 'C:\\Program Files (x86)\\cloudflared\\cloudflared.exe', 'C:\\Program Files\\cloudflared\\cloudflared.exe'];
  return list.find((p) => p && existsSync(p)) || 'cloudflared';
}

function same(a, b) {
  const x = Buffer.from(String(a)); const y = Buffer.from(String(b));
  return x.length === y.length && timingSafeEqual(x, y);
}

export function startPcRemote({ system, configDir }) {
  let key = '';
  try { key = readFileSync(path.join(configDir, 'pc-key'), 'utf8').trim(); } catch { /* sem chave: desligado */ }
  if (key.length < 32) { console.log('Monitor PC remoto desligado (sem %APPDATA%\\LUCKY\\pc-key).'); return; }

  const send = (res, status, data) => { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(data)); };
  const server = createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://localhost');
    if (!same(req.headers['x-lucky-key'] || '', key)) { send(res, 401, { ok: false }); return; }
    try {
      if (req.method === 'GET' && url.pathname === '/pc/stats') { send(res, 200, await system.stats()); return; }
      if (req.method === 'GET' && url.pathname === '/pc/icon') {
        const png = await system.appIcon(url.searchParams.get('n') || '');
        if (!png) { res.writeHead(404); res.end(); return; }
        res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'max-age=3600' }); res.end(png); return;
      }
      if (req.method === 'POST' && url.pathname === '/pc/action') {
        let text = '';
        for await (const chunk of req) { text += chunk; if (text.length > 1024) throw new Error('Pedido muito grande'); }
        const input = text ? JSON.parse(text) : {};
        send(res, 200, await system.action(String(input?.action || ''))); return;
      }
      send(res, 404, { ok: false });
    } catch (error) {
      send(res, 400, { ok: false, error: error?.message || 'Não consegui fazer isso.' });
    }
  });
  server.listen(PORT, '127.0.0.1', () => console.log(`Monitor PC remoto: porta ${PORT} (só pelo túnel, com chave).`));

  let current = '';
  const register = async () => {
    if (!current) return;
    try {
      const r = await fetch(`${CLOUD_API}/device/tunnel?kind=pc&url=${encodeURIComponent(current)}`, { method: 'POST', headers: { 'X-Lucky-Key': key }, signal: AbortSignal.timeout(20000) });
      if (!r.ok) console.log(`Monitor PC remoto: a nuvem recusou o registro (${r.status}).`);
    } catch { /* sem internet: tenta depois */ }
  };
  setInterval(register, 5 * 60000).unref();

  const exe = findCloudflared();
  const run = () => {
    const child = spawn(exe, ['tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${PORT}`], { windowsHide: true });
    const onData = (buf) => {
      const m = String(buf).match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/);
      if (m && m[0] !== current) { current = m[0]; console.log('Monitor PC remoto: túnel ligado.'); void register(); }
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.on('error', () => console.log('Monitor PC remoto: cloudflared não encontrado.'));
    child.on('exit', () => { current = ''; setTimeout(run, 10000); });
    process.on('exit', () => { try { child.kill(); } catch { /* ok */ } });
  };
  run();
}
