// LUCKY — ponte das câmeras no celular antigo (Android + Termux), 24 h perto do DVR.
// Só câmeras: vídeo ao vivo e HLS, igual à ponte do PC, sem detecção de pessoas nem voz.
// De fora de casa o app chega aqui pelo Tailscale (endereço 100.x ou nome .ts.net).
// Login: o mesmo do LUCKY — o token do app é conferido na nuvem do LUCKY.
//
// Uso no Termux:  node lucky-phone-bridge.mjs      (porta 8767; LUCKY_PHONE_PORT muda)
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import path from 'node:path';
import { WebSocketServer } from 'ws';
import { createCameraCore, isAllowedOrigin, sendJson } from './lucky-camera-core.mjs';

const port = Number(process.env.LUCKY_PHONE_PORT || 8767);
const CLOUD_API = process.env.LUCKY_CLOUD || 'https://lucky-api.placarproapp.workers.dev';
const dataDir = path.join(homedir(), '.lucky');
const configFile = path.join(dataDir, 'cameras.json');

const ffmpeg = process.env.LUCKY_FFMPEG || (spawnSync('ffmpeg', ['-hide_banner', '-version']).status === 0 ? 'ffmpeg' : '');
if (!ffmpeg) {
  console.error('FFmpeg não encontrado. No Termux: pkg install ffmpeg');
  process.exit(1);
}

// Celular antigo: HD exige recodificar (pesado) → só 1 câmera em HD por vez.
const cameras = createCameraCore({ ffmpeg, maxHd: 1 });

// ---------- DVR salvo (pasta privada do Termux; só este app do celular lê) ----------
function load() {
  try {
    if (existsSync(configFile)) cameras.setSites(JSON.parse(readFileSync(configFile, 'utf8')).sites ?? []);
    for (const site of cameras.sites) console.log(`Local: ${site.name} — DVR ${site.host}:${site.rtspPort} (${site.channelCount} canais).`);
  } catch (error) {
    console.warn('Cadastro do DVR inválido; cadastre de novo pelo app.', error.message);
  }
}
function save() {
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(configFile, JSON.stringify({ sites: cameras.sites }, null, 2));
  try { chmodSync(configFile, 0o600); } catch { /* sistema sem permissões Unix */ }
}

// ---------- Login: confere o token do app na nuvem do LUCKY (guarda a resposta por 5 min) ----------
const tokens = new Map();
function tokenFrom(request, url) {
  const header = String(request.headers.authorization || '');
  return header.startsWith('Bearer ') ? header.slice(7) : (url.searchParams.get('t') || '');
}
async function userFrom(request, url) {
  const token = tokenFrom(request, url);
  if (!token) return null;
  const known = tokens.get(token);
  if (known && Date.now() - known.at < (known.user ? 5 * 60000 : 30000)) return known.user;
  try {
    const reply = await fetch(`${CLOUD_API}/auth/me`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(6000) });
    const data = await reply.json().catch(() => ({}));
    const user = reply.ok && data.ok ? data.user : null;
    tokens.set(token, { user, at: Date.now() });
    if (tokens.size > 200) tokens.delete(tokens.keys().next().value);
    return user;
  } catch {
    // sem internet agora: quem já tinha entrado continua vendo
    return known?.user ?? null;
  }
}

async function readJson(request, limit = 8192) {
  let body = '';
  for await (const chunk of request) {
    body += chunk;
    if (body.length > limit) throw new Error('Pedido muito grande');
  }
  return JSON.parse(body || '{}');
}

/** No celular cada câmera só liga quando alguém abre (economiza bateria, CPU e rede). */
function restart() {
  cameras.restart({ warm: false });
}

// ---------- Cadastro vindo da nuvem (LUCKY_KEY = chave da ponte): o DVR é cadastrado só uma vez, no app ----------
const DEVICE_KEY = String(process.env.LUCKY_KEY || '').trim();
let cloudSignature = '';
async function syncFromCloud() {
  if (!DEVICE_KEY) return;
  try {
    const reply = await fetch(`${CLOUD_API}/device/sites`, { headers: { 'X-Lucky-Key': DEVICE_KEY }, signal: AbortSignal.timeout(10000) });
    const data = await reply.json().catch(() => ({}));
    if (!reply.ok || !data.ok || !Array.isArray(data.sites)) return;
    const signature = JSON.stringify(data.sites);
    if (signature === cloudSignature) return;
    cloudSignature = signature;
    cameras.setSites(data.sites);
    save();
    restart();
    for (const site of cameras.sites) console.log(`Nuvem: ${site.name} — DVR ${site.host}:${site.rtspPort} (${site.channelCount} canais).`);
  } catch { /* sem internet agora: continua com o último cadastro salvo */ }
}

async function handle(request, response) {
  const origin = request.headers.origin;
  if (origin && isAllowedOrigin(origin)) response.setHeader('Access-Control-Allow-Origin', origin);
  response.setHeader('Vary', 'Origin');
  response.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  response.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  response.setHeader('Access-Control-Allow-Private-Network', 'true');
  response.setHeader('Access-Control-Expose-Headers', 'X-Codec, X-Stream-Key');
  if (request.method === 'OPTIONS') { response.writeHead(204, { 'Content-Length': '0' }); response.end(); return; }

  const url = new URL(request.url, `http://${request.headers.host}`);
  if (request.method === 'GET' && url.pathname === '/health') {
    sendJson(response, 200, { service: 'lucky-phone-bridge', ffmpeg: true, configured: cameras.sites.length > 0 });
    return;
  }

  const user = await userFrom(request, url);
  if (!user) { sendJson(response, 401, { ok: false, error: 'Entre no LUCKY para continuar.' }); return; }

  if (request.method === 'GET' && url.pathname === '/status') { sendJson(response, 200, cameras.statusPayload()); return; }

  if (request.method === 'POST' && (url.pathname === '/configure' || url.pathname === '/disconnect')) {
    if (user.role !== 'admin') { sendJson(response, 403, { ok: false, error: 'Só o administrador pode mudar isso.' }); return; }
    if (url.pathname === '/configure') {
      let input;
      try { input = await readJson(request); } catch { sendJson(response, 400, { error: 'JSON inválido' }); return; }
      const parsed = cameras.siteFromInput(input);
      if (parsed.error) { sendJson(response, 400, { error: parsed.error }); return; }
      cameras.setSites([...cameras.sites.filter((item) => item.slot !== parsed.site.slot), parsed.site]);
      save();
      restart();
      sendJson(response, 200, { ...cameras.statusPayload(), site: cameras.publicSite(parsed.site) });
      return;
    }
    const slot = url.searchParams.has('site') ? Number(url.searchParams.get('site')) : undefined;
    cameras.setSites(slot === undefined ? [] : cameras.sites.filter((site) => site.slot !== slot));
    save();
    restart();
    sendJson(response, 200, cameras.statusPayload());
    return;
  }

  // a detecção de pessoas só existe na ponte do PC
  if (request.method === 'GET' && url.pathname === '/vision') { sendJson(response, 200, { enabled: false, available: false }); return; }

  if (await cameras.serveVideo(request, response, url)) return;
  sendJson(response, 404, { error: 'Endpoint desconhecido' });
}

const server = createServer((request, response) => {
  handle(request, response).catch(() => {
    if (!response.headersSent) sendJson(response, 500, { error: 'Falha no serviço de câmeras' });
    else response.destroy();
  });
});

// Vídeo ao vivo por WebSocket: ws://ENDEREÇO:8767/live/{canal}/{sd|hd}
const sockets = new WebSocketServer({ noServer: true, perMessageDeflate: false });
server.on('upgrade', async (request, socket, head) => {
  const url = new URL(request.url, `http://${request.headers.host}`);
  const match = url.pathname.match(/^\/live\/(\d+)\/(sd|hd)$/);
  const origin = request.headers.origin;
  const channel = match ? Number(match[1]) : 0;
  if (!await userFrom(request, url)) { socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n'); socket.destroy(); return; }
  if (!match || (origin && !isAllowedOrigin(origin)) || !cameras.isValidChannel(channel)) {
    socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
    socket.destroy();
    return;
  }
  sockets.handleUpgrade(request, socket, head, (ws) => cameras.live.attachSocket(channel, match[2], ws));
});

load();
server.listen(port, '0.0.0.0', () => {
  console.log(`LUCKY: ponte das câmeras do celular na porta ${port}.`);
  if (cameras.sites.length) restart();
  void syncFromCloud();
  setInterval(() => void syncFromCloud(), 2 * 60000);
});

function stop() {
  cameras.stopAll();
  server.close(() => process.exit(0));
}
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
