import { spawn, spawnSync } from 'node:child_process';
import { createServer, request as httpRequest } from 'node:http';
import { networkInterfaces } from 'node:os';
import { homedir, tmpdir } from 'node:os';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { URL } from 'node:url';
import { createVision } from './auron-vision.mjs';
import { createLiveHub } from './auron-live.mjs';
import { createTts } from './auron-tts.mjs';
import { createKnowledge } from './auron-knowledge.mjs';
import { createLlm } from './auron-llm.mjs';
import { createSystem } from './auron-system.mjs';
import { createAuth } from './auron-auth.mjs';
import { WebSocketServer } from 'ws';
import { ipForMac, scanNetwork, seenRecently, tcpOpen } from './auron-network.mjs';
import { createTuya } from './auron-tuya.mjs';
import { readPower, runCustom, setPower } from './auron-local-control.mjs';

const port = Number(process.env.AURON_CAMERA_PORT || 8766);
const mediaRoot = path.join(tmpdir(), 'auron-camera-hls');
const streams = new Map();
const allowedOrigins = new Set(['http://localhost:8100', 'http://127.0.0.1:8100', 'capacitor://localhost']);

for (const addresses of Object.values(networkInterfaces())) {
  for (const address of addresses ?? []) {
    if (address.family === 'IPv4' && !address.internal) allowedOrigins.add(`http://${address.address}:8100`);
  }
}

// Confirma que o executável abre de verdade: algumas builds (ex.: "shared")
// encerram na inicialização por DLL ausente/bloqueada.
function ffmpegWorks(candidate) {
  if (!candidate || !existsSync(candidate)) return false;
  const probe = spawnSync(candidate, ['-hide_banner', '-version'], { windowsHide: true, timeout: 10000 });
  return probe.status === 0;
}

function findFfmpeg() {
  const candidates = [];
  if (process.env.AURON_FFMPEG) candidates.push(process.env.AURON_FFMPEG);
  const where = spawnSync('where.exe', ['ffmpeg'], { encoding: 'utf8', windowsHide: true });
  candidates.push(...(where.stdout?.split(/\r?\n/).filter((c) => c.toLowerCase().endsWith('ffmpeg.exe')) ?? []));

  const packageRoot = path.join(process.env.LOCALAPPDATA || path.join(homedir(), 'AppData', 'Local'), 'Microsoft', 'WinGet', 'Packages');
  try {
    // Builds estáticas (Essentials/Full) primeiro; a Shared depende de DLLs.
    const packages = readdirSync(packageRoot)
      .filter((name) => name.startsWith('Gyan.FFmpeg'))
      .sort((a, b) => Number(a.includes('Shared')) - Number(b.includes('Shared')));
    for (const packageName of packages) {
      const packagePath = path.join(packageRoot, packageName);
      for (const release of readdirSync(packagePath)) {
        candidates.push(path.join(packagePath, release, 'bin', 'ffmpeg.exe'));
      }
    }
  } catch {}

  return candidates.find(ffmpegWorks);
}

const ffmpeg = findFfmpeg();

// ---------- Locais (casas) ----------
// Cada local tem seu DVR. A câmera recebe um número global = vaga × 100 + canal do DVR:
// local da vaga 0 → câmeras 1..32 (compatível com tudo que já existia), vaga 1 → 101..132, etc.
// Assim contagem, alertas, nomes e organização continuam usando um número por câmera.
const SITE_STRIDE = 100;
const MAX_SITES = 10;
const MAX_CHANNELS_PER_SITE = 32;
/** @type {Array<{slot:number,name:string,host:string,rtspPort:number,username:string,password:string,channelCount:number,defaultQuality:string}>} */
let sites = [];

function siteOf(channel) {
  return sites.find((site) => site.slot === Math.floor(channel / SITE_STRIDE));
}

function localChannel(channel) {
  return channel % SITE_STRIDE;
}

function isValidChannel(channel) {
  const site = Number.isInteger(channel) ? siteOf(channel) : undefined;
  const local = localChannel(channel);
  return Boolean(site) && local >= 1 && local <= site.channelCount;
}

function allChannels() {
  return sites.flatMap((site) => Array.from({ length: site.channelCount }, (_, index) => site.slot * SITE_STRIDE + index + 1));
}

function publicSite(site) {
  const { password, ...rest } = site;
  return { ...rest, firstChannel: site.slot * SITE_STRIDE + 1 };
}

/** Origens que podem usar a ponte: este PC, rede local, VPN Tailscale (100.64/10, *.ts.net) e o app nativo. */
function isAllowedOrigin(origin) {
  if (allowedOrigins.has(origin)) return true;
  try {
    const { hostname, protocol } = new URL(origin);
    if (!['http:', 'https:', 'capacitor:'].includes(protocol)) return false;
    if (hostname === 'localhost' || hostname.endsWith('.ts.net')) return true;
    // app publicado no Firebase (só https)
    if (protocol === 'https:' && /^luckyia-8898f\.(web\.app|firebaseapp\.com)$/.test(hostname)) return true;
    const parts = hostname.split('.').map(Number);
    if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part))) return false;
    const [a, b] = parts;
    return a === 10 || a === 127 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31) || (a === 100 && b >= 64 && b <= 127);
  } catch {
    return false;
  }
}

// ---------- Conexão salva ----------
// Fica em %APPDATA%\AURON. A senha é cifrada com DPAPI do Windows (só esta
// conta de usuário neste PC consegue decifrar).
const configDir = path.join(process.env.APPDATA || path.join(homedir(), 'AppData', 'Roaming'), 'AURON');
const configFile = path.join(configDir, 'camera-connection.json');
const layoutFile = path.join(configDir, 'layout.json');
const scenesFile = path.join(configDir, 'cenas.json');
const devicesFile = path.join(configDir, 'dispositivos.json');

/** Portas seriais (COM) presentes neste PC (cache de 10 s: a consulta ao Windows é lenta). */
let serialCache = { at: 0, ports: [] };
function listSerialPorts() {
  if (Date.now() - serialCache.at < 10000) return serialCache.ports;
  try {
    const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', '[System.IO.Ports.SerialPort]::GetPortNames() -join ","'], { encoding: 'utf8', windowsHide: true, timeout: 8000 });
    serialCache = { at: Date.now(), ports: (result.stdout || '').trim().split(',').filter(Boolean) };
  } catch { /* mantém o último */ }
  return serialCache.ports;
}

/** Online? IP/host: responde HTTP em até 2,5 s. COM: a porta existe no PC. */
async function probeDevice(device, serialPorts) {
  const address = String(device.address || '').trim();
  if (!address) return { id: device.id, online: null, detail: 'sem endereço' };
  if (/^com\d+$/i.test(address)) {
    const present = serialPorts.some((port) => port.toUpperCase() === address.toUpperCase());
    return { id: device.id, online: present, detail: present ? 'porta USB encontrada' : 'porta USB não encontrada' };
  }
  if (!/^[a-z0-9.-]+$/i.test(address)) return { id: device.id, online: false, detail: 'endereço inválido' };
  const port = Number(device.port) || 80;
  const started = Date.now();
  // Página web (80/8080…): responde HTTP → online, e lê se está ligado quando tem controle.
  if ([80, 8080, 8000, 8081].includes(port)) {
    try {
      await fetch(`http://${address}:${port}/`, { signal: AbortSignal.timeout(2500), redirect: 'manual' });
      const latency = Date.now() - started;
      let on = null;
      if (device.platform && device.platform !== 'none') on = await readPower(device).catch(() => null);
      return { id: device.id, online: true, latency, detail: on === null ? 'respondendo' : on ? 'ligado' : 'desligado', on };
    } catch { /* tenta como porta comum abaixo */ }
  }
  // Qualquer porta aberta (ex.: 6668 do Smart Life, 554 de câmera) também conta como online.
  if (await tcpOpen(address, port, 1500)) return { id: device.id, online: true, latency: Date.now() - started, detail: `na rede (porta ${port})` };
  if (port !== 6668 && await tcpOpen(address, 6668, 1200)) return { id: device.id, online: true, latency: Date.now() - started, detail: 'na rede (Smart Life)' };
  // Aparelhos Wi-Fi que “dormem” (tomadas Smart Life): visto pela busca/anúncio há pouco.
  const ago = seenRecently(address);
  if (ago !== null) return { id: device.id, online: true, detail: `visto na rede há ${Math.max(1, Math.round(ago / 60000))} min` };
  return { id: device.id, online: false, detail: 'sem resposta na rede' };
}

/** Sincronização: aparelho que mudou de IP (mesmo MAC) é corrigido sozinho no cadastro. */
function syncAddresses() {
  try {
    if (!existsSync(devicesFile)) return 0;
    const data = JSON.parse(readFileSync(devicesFile, 'utf8'));
    let fixed = 0;
    for (const device of data.devices ?? []) {
      const ip = ipForMac(device.mac);
      if (ip && device.address !== ip && !/^com\d+$/i.test(device.address || '')) { device.address = ip; fixed++; }
    }
    if (fixed) writeFileSync(devicesFile, JSON.stringify({ ...data, devices: data.devices, savedAt: Date.now() }, null, 2));
    return fixed;
  } catch { return 0; }
}

// Busca automática a cada 10 minutos (e 20 s depois de ligar): mantém a lista e os IPs em dia.
setTimeout(() => void scanNetwork({ fresh: true }).then(syncAddresses).catch(() => undefined), 20000);
setInterval(() => void scanNetwork({ fresh: true }).then(syncAddresses).catch(() => undefined), 10 * 60000);

function runPowerShell(script, input) {
  const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    input, encoding: 'utf8', windowsHide: true, timeout: 15000,
  });
  if (result.status !== 0) throw new Error('PowerShell falhou');
  return result.stdout.trim();
}

function protectSecret(secret) {
  return runPowerShell('$s = [Console]::In.ReadToEnd(); ConvertTo-SecureString $s -AsPlainText -Force | ConvertFrom-SecureString', secret);
}

function unprotectSecret(cipher) {
  return runPowerShell('$c = [Console]::In.ReadToEnd().Trim(); $p = ConvertTo-SecureString $c; [System.Net.NetworkCredential]::new("", $p).Password', cipher);
}

const tuya = createTuya({ configDir, protectSecret, unprotectSecret });

/**
 * Sincronização completa com o app Smart Life: aparelhos, nomes, cômodos e CENAS.
 * Cenas: novas entram na Automação, renomeadas mudam de nome, apagadas no app saem
 * (só as importadas do Smart Life; as suas cenas não são tocadas).
 */
let syncRunning = null;
async function syncSmartLife(reason = 'manual') {
  if (syncRunning) return syncRunning;
  syncRunning = (async () => {
    const before = tuya.cached();
    const beforeNames = new Map((before.devices ?? []).map((device) => [device.id, device.name]));
    const cache = await tuya.sync();
    const devicesAdded = cache.devices.filter((device) => !beforeNames.has(device.id)).length;
    const devicesRemoved = [...beforeNames.keys()].filter((id) => !cache.devices.some((device) => device.id === id)).length;
    const devicesRenamed = cache.devices.filter((device) => beforeNames.has(device.id) && beforeNames.get(device.id) !== device.name).length;
    let scenesAdded = 0, scenesRenamed = 0, scenesRemoved = 0;
    try {
      const file = existsSync(scenesFile) ? JSON.parse(readFileSync(scenesFile, 'utf8')) : { scenes: [], commands: [] };
      file.scenes = file.scenes ?? [];
      const tuyaIdOf = (scene) => (scene.actions?.length === 1 && scene.actions[0].type === 'tuyaScene') ? String(scene.actions[0].text ?? '').split('|')[1] : null;
      // apagadas no app
      const kept = file.scenes.filter((scene) => {
        const id = tuyaIdOf(scene);
        if (id && !cache.scenes.some((item) => item.id === id)) { scenesRemoved++; return false; }
        return true;
      });
      for (const item of cache.scenes) {
        const text = `${item.homeId}|${item.id}|${item.name}`;
        const existing = kept.find((scene) => (scene.actions ?? []).some((action) => action.type === 'tuyaScene' && String(action.text ?? '').split('|')[1] === item.id));
        if (existing) {
          const oldName = String(existing.actions.find((action) => action.type === 'tuyaScene').text ?? '').split('|')[2] ?? '';
          if (oldName !== item.name) {
            for (const action of existing.actions) if (action.type === 'tuyaScene' && String(action.text).split('|')[1] === item.id) action.text = text;
            if (tuyaIdOf(existing) && existing.name.trim() === oldName.trim()) existing.name = item.name.trim().slice(0, 30);
            scenesRenamed++;
          }
        } else {
          kept.push({ id: Math.random().toString(36).slice(2, 10), name: item.name.trim().slice(0, 30), icon: 'flash-outline', phrases: [], actions: [{ type: 'tuyaScene', text }], confirm: false, showButton: false });
          scenesAdded++;
        }
      }
      if (scenesAdded || scenesRenamed || scenesRemoved) {
        mkdirSync(configDir, { recursive: true });
        writeFileSync(scenesFile, JSON.stringify({ ...file, scenes: kept, savedAt: Date.now() }, null, 2));
      }
    } catch { /* cenas ficam como estão */ }
    const result = { at: Date.now(), reason, devices: cache.devices.length, devicesAdded, devicesRemoved, devicesRenamed, scenes: cache.scenes.length, scenesAdded, scenesRenamed, scenesRemoved };
    tuya.noteSync(result);
    return result;
  })();
  try { return await syncRunning; } finally { syncRunning = null; }
}

// Automática: a cada 5 minutos (e 1 minuto depois de ligar), quando conectado e ligada.
setTimeout(() => { if (tuya.status().configured && tuya.status().autoSync) void syncSmartLife('automática').catch(() => undefined); }, 60000);
setInterval(() => { if (tuya.status().configured && tuya.status().autoSync) void syncSmartLife('automática').catch(() => undefined); }, 5 * 60000);

async function readJsonBody(request, limit = 8192) {
  let body = '';
  for await (const chunk of request) {
    body += chunk;
    if (body.length > limit) throw new Error('Corpo muito grande');
  }
  return JSON.parse(body || '{}');
}

function saveConfiguration() {
  try {
    mkdirSync(configDir, { recursive: true });
    if (!sites.length) {
      rmSync(configFile, { force: true });
      return;
    }
    const stored = sites.map((site) => ({ ...site, password: protectSecret(site.password) }));
    writeFileSync(configFile, JSON.stringify({ sites: stored }, null, 2));
  } catch (error) {
    console.warn('Não foi possível salvar os locais:', error.message);
  }
}

function loadConfiguration() {
  try {
    if (!existsSync(configFile)) return;
    const stored = JSON.parse(readFileSync(configFile, 'utf8'));
    // Formato antigo (um DVR só) vira o 1º local, mantendo os números das câmeras.
    const list = Array.isArray(stored.sites) ? stored.sites : [{ ...stored, slot: 0, name: 'Minha casa' }];
    sites = list.map((site) => ({
      slot: site.slot,
      name: site.name || `Local ${site.slot + 1}`,
      host: site.host,
      rtspPort: site.rtspPort || 554,
      username: site.username,
      password: unprotectSecret(site.password),
      channelCount: site.channelCount,
      defaultQuality: site.defaultQuality || 'sd',
    }));
    for (const site of sites) console.log(`Local carregado: ${site.name} — DVR ${site.host}:${site.rtspPort} (${site.channelCount} canais).`);
  } catch (error) {
    sites = [];
    console.warn('Locais salvos inválidos; cadastre novamente pelo app.', error.message);
  }
}

loadConfiguration();

const vision = createVision({
  ffmpeg,
  dataDir: configDir,
  rtspUrl: (channel, quality) => buildRtspUrl(channel, quality),
});
function setCors(request, response) {
  const origin = request.headers.origin;
  if (origin && isAllowedOrigin(origin)) response.setHeader('Access-Control-Allow-Origin', origin);
  response.setHeader('Vary', 'Origin');
  response.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  response.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  response.setHeader('Access-Control-Allow-Private-Network', 'true');
  response.setHeader('Access-Control-Expose-Headers', 'X-Codec, X-Stream-Key');
}

function sendJson(response, status, value) {
  const body = Buffer.from(JSON.stringify(value));
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': body.length,
  });
  response.end(body);
}

// SD = substream do DVR (subtype=1, H.264 352×240): repassado SEM recodificar (CPU ~0).
//      O app estica para 16:9, que é como o DVR exibe.
// HD = stream principal (subtype=0, H.265 960×1080): o navegador não toca H.265,
//      então é convertido para H.264 1280×720 a 15 fps. É caro: limite de HD simultâneos.
const QUALITY_PROFILES = {
  sd: {
    subtype: '1',
    codec: ['-c:v', 'copy'],
  },
  hd: {
    subtype: '0',
    codec: [
      '-threads', '3', '-vf', 'scale=1280:720,setsar=1', '-r', '15',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-tune', 'zerolatency',
      '-b:v', '2500k', '-maxrate', '2500k', '-bufsize', '2500k',
      '-pix_fmt', 'yuv420p', '-g', '30', '-sc_threshold', '0',
    ],
  },
};
const MAX_HD_STREAMS = 4;
const tts = createTts({ ffmpeg, dataDir: configDir });
const knowledge = createKnowledge({ dataDir: configDir });
const llm = createLlm({ dataDir: configDir, knowledge });
const auth = createAuth({ dataDir: configDir });
void llm.warm(); // deixa a IA local pronta (se o Ollama estiver instalado)

// Configurações: estado de cada serviço (para a tela mostrar o que está ligado/desligado).
const system = createSystem({
  probes: async () => {
    const arduino = await fetch('http://127.0.0.1:8765/reading', { signal: AbortSignal.timeout(2500) }).then((r) => r.json()).catch(() => null);
    const dvr = sites[0] ? await tcpOpen(sites[0].host, sites[0].rtspPort || 554, 1500).catch(() => false) : null;
    const ai = await llm.status().catch(() => ({ online: false, ready: false }));
    const tuyaInfo = tuya.status();
    return {
      arduinoBridge: arduino !== null,
      arduinoBoard: arduino !== null && arduino.status !== 'waiting',
      dvr: sites[0] ? { online: dvr === true, host: sites[0].host, name: sites[0].name, channels: sites[0].channelCount } : null,
      smartLife: { configured: tuyaInfo.configured, devices: tuyaInfo.devices, scenes: tuyaInfo.scenes, autoSync: tuyaInfo.autoSync, syncedAt: tuyaInfo.syncedAt },
      ai: { online: ai.online, ready: ai.ready, model: ai.model, enabled: ai.enabled },
      vision: (() => { try { const v = vision.status(); return { enabled: !!v.enabled, alerts: !!v.alerts?.enabled }; } catch { return null; } })(),
      ffmpeg: Boolean(ffmpeg),
    };
  },
});

const live = createLiveHub({
  ffmpeg,
  rtspUrl: (channel, quality) => buildRtspUrl(channel, quality),
  codecArgs: (quality) => QUALITY_PROFILES[quality].codec,
  maxHd: MAX_HD_STREAMS,
});
const IDLE_STREAM_MS = 20000;

function buildRtspUrl(channel, quality) {
  const site = siteOf(channel);
  const url = new URL(`rtsp://${site.host}:${site.rtspPort}/cam/realmonitor`);
  url.username = site.username;
  url.password = site.password;
  url.searchParams.set('channel', String(localChannel(channel)));
  url.searchParams.set('subtype', QUALITY_PROFILES[quality].subtype);
  return url.toString();
}

function streamKey(channel, quality) {
  return `${channel}-${quality}`;
}

function isRunning(state) {
  return state && state.process.exitCode === null && state.process.signalCode === null;
}

function startStream(channel, quality) {
  const key = streamKey(channel, quality);
  const current = streams.get(key);
  if (isRunning(current)) {
    current.lastAccess = Date.now();
    return current;
  }

  if (quality === 'hd') {
    // Acima do limite, encerra o HD assistido há mais tempo.
    const running = [...streams.values()].filter((state) => state.quality === 'hd' && isRunning(state));
    running.sort((a, b) => a.lastAccess - b.lastAccess);
    while (running.length >= MAX_HD_STREAMS) {
      const oldest = running.shift();
      oldest.process.kill();
      streams.delete(streamKey(oldest.channel, 'hd'));
    }
  }

  const directory = path.join(mediaRoot, String(channel), quality);
  mkdirSync(directory, { recursive: true });
  for (const file of readdirSync(directory)) rmSync(path.join(directory, file), { force: true, recursive: true });

  const profile = QUALITY_PROFILES[quality];
  const playlist = path.join(directory, 'index.m3u8');
  const segmentPattern = path.join(directory, 'segment_%05d.ts');
  const child = spawn(ffmpeg, [
    '-hide_banner', '-loglevel', 'warning',
    '-rtsp_transport', 'tcp',
    // Sem pré-análise longa: o horário real (PDT) dos segmentos fica alinhado ao
    // momento em que o quadro chegou do DVR (senão adianta ~2,5 s).
    '-fflags', 'nobuffer', '-probesize', '32768', '-analyzeduration', '0',
    '-i', buildRtspUrl(channel, quality),
    '-an', ...profile.codec,
    '-f', 'hls', '-hls_time', '1', '-hls_list_size', '4',
    // program_date_time: cada segmento leva o horário real (relógio deste PC), para o app
    // sincronizar as caixas da IA com o quadro exato que o vídeo está mostrando.
    '-hls_flags', 'delete_segments+append_list+omit_endlist+independent_segments+program_date_time',
    '-hls_segment_filename', segmentPattern,
    playlist,
  ], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });

  const state = { process: child, channel, quality, directory, playlist, status: 'starting', error: '', lastAccess: Date.now() };
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (text) => {
    const safeText = text.replace(/rtsp:\/\/[^\s]+/gi, 'RTSP source');
    state.lastLog = `${state.lastLog || ''}${safeText}`.slice(-500).trim();
    if (/401|unauthorized|authentication/i.test(safeText)) state.error = 'Autenticação recusada pelo DVR';
    else if (/404|not found|describe failed/i.test(safeText)) state.error = 'Canal ou caminho RTSP não reconhecido';
    else if (/connection refused|timed out|no route/i.test(safeText)) state.error = 'DVR sem resposta';
    else if (/invalid data|unsupported codec/i.test(safeText)) state.error = 'Formato de vídeo não suportado';
    else if (/error/i.test(safeText)) state.error = 'Falha ao abrir o stream';
  });
  child.on('spawn', () => { state.status = 'starting'; });
  child.on('error', () => { state.status = 'offline'; state.error = 'Não foi possível iniciar o FFmpeg'; });
  child.on('exit', (code) => {
    state.status = code === 0 ? 'offline' : 'error';
    if (!state.error) state.error = state.lastLog || `FFmpeg encerrou com código ${code}`;
  });
  streams.set(key, state);
  return state;
}

// Encerra streams que ninguém está assistindo (ex.: HD após fechar os detalhes).
setInterval(() => {
  const now = Date.now();
  for (const [key, state] of streams) {
    if (isRunning(state) && now - state.lastAccess > IDLE_STREAM_MS) {
      state.process.kill();
      streams.delete(key);
    }
  }
}, 10000).unref();

function channelStatus(channel) {
  const liveStatus = live.channelStatus(channel);
  if (liveStatus?.status === 'online') return liveStatus;
  const states = ['sd', 'hd'].map((quality) => streams.get(streamKey(channel, quality))).filter(Boolean);
  const online = states.find((state) => state.status === 'online');
  if (online) return { status: 'online', error: '' };
  const latest = states.sort((a, b) => b.lastAccess - a.lastAccess)[0];
  return { status: latest?.status || 'idle', error: latest?.error || '' };
}

async function waitForManifest(state, timeoutMs = 12000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline && state.status === 'starting' && !existsSync(state.playlist)) {
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  if (!existsSync(state.playlist) && state.status === 'starting') {
    state.status = 'error';
    state.error = state.error || state.lastLog || 'Timeout aguardando o DVR iniciar o stream';
    state.process.kill();
  }
  return existsSync(state.playlist);
}

function statusPayload() {
  return {
    configured: sites.length > 0,
    sites: sites.map(publicSite),
    channels: allChannels().map((channel) => ({
      channel,
      site: siteOf(channel).slot,
      local: localChannel(channel),
      ...channelStatus(channel),
    })),
  };
}

/** Reaplica a lista de locais: derruba streams antigos e reconecta todas as câmeras. */
function restartAll() {
  for (const state of streams.values()) state.process.kill();
  streams.clear();
  live.stopAll();
  const channels = allChannels();
  if (channels.length) {
    live.keepWarm(channels);
    vision.configure(channels);
  } else {
    vision.disconnect();
  }
}

/** Rotas que só o administrador pode chamar (mudam a configuração do sistema). */
const ADMIN_ONLY = ['/configure', '/disconnect', '/tuya/config', '/tuya/disconnect', '/tuya/forget', '/tuya/restore', '/tuya/settings', '/llm/settings', '/tts/settings', '/tts/pronunciations', '/vision', '/vision/reset', '/layout'];

async function handle(request, response) {
  setCors(request, response);
  if (request.method === 'OPTIONS') {
    response.writeHead(204, { 'Content-Length': '0' });
    response.end();
    return;
  }

  const url = new URL(request.url, `http://${request.headers.host}`);
  system.seen(request);

  // ---------- Contas (login) ----------
  if (url.pathname.startsWith('/auth/')) {
    const me = auth.userFrom(request);
    const fail = (status, error) => sendJson(response, status, { ok: false, error });
    try {
      if (request.method === 'GET' && url.pathname === '/auth/me') { me ? sendJson(response, 200, { ok: true, user: me }) : fail(401, 'Entre novamente.'); return; }
      if (request.method === 'POST' && url.pathname === '/auth/login') {
        const body = await readJsonBody(request);
        const result = auth.login(body.login, body.password);
        sendJson(response, result.ok ? 200 : 401, result);
        return;
      }
      if (request.method === 'POST' && url.pathname === '/auth/logout') { sendJson(response, 200, auth.logout(request)); return; }
      if (!me) { fail(401, 'Entre novamente.'); return; }
      if (request.method === 'POST' && url.pathname === '/auth/password') {
        const body = await readJsonBody(request);
        sendJson(response, 200, { ok: true, user: auth.changePassword(me.id, body.current, body.next) });
        return;
      }
      if (me.role !== 'admin') { fail(403, 'Só o administrador pode fazer isso.'); return; }
      if (request.method === 'GET' && url.pathname === '/auth/users') { sendJson(response, 200, { ok: true, users: auth.list() }); return; }
      if (request.method === 'POST' && url.pathname === '/auth/users') {
        const body = await readJsonBody(request);
        sendJson(response, 200, { ok: true, user: auth.upsert(body) });
        return;
      }
      if (request.method === 'POST' && url.pathname === '/auth/users/remove') {
        const body = await readJsonBody(request);
        sendJson(response, 200, auth.remove(body.id, me.id));
        return;
      }
      fail(404, 'Rota não encontrada.');
    } catch (error) {
      fail(400, error instanceof Error ? error.message : 'Não foi possível concluir.');
    }
    return;
  }

  // Sem login não se vê nada: câmeras, voz, IA, dispositivos... (token no cabeçalho ou ?t= para vídeo/áudio)
  const user = auth.userFrom(request, url);
  if (!user && url.pathname !== '/health') {
    sendJson(response, 401, { ok: false, error: 'Entre no LUCKY para continuar.' });
    return;
  }
  // Arduino de fora de casa: repassa para a ponte do Arduino (porta 8765) só depois do login
  if (url.pathname === '/arduino' || url.pathname.startsWith('/arduino/')) {
    const target = (url.pathname.slice('/arduino'.length) || '/') + url.search.replace(/([?&])t=[^&]*&?/, '$1').replace(/[?&]$/, '');
    const upstream = httpRequest({ host: '127.0.0.1', port: 8765, path: target, method: request.method, headers: { 'content-type': request.headers['content-type'] || 'application/json' }, timeout: 8000 }, (reply) => {
      response.writeHead(reply.statusCode || 502, { 'Content-Type': reply.headers['content-type'] || 'application/json', 'Cache-Control': 'no-store' });
      reply.pipe(response);
    });
    upstream.on('timeout', () => upstream.destroy(new Error('timeout')));
    upstream.on('error', () => { if (!response.headersSent) sendJson(response, 502, { ok: false, error: 'Ponte do Arduino desligada.' }); else response.end(); });
    request.pipe(upstream);
    return;
  }

  // Morador usa a casa, mas não muda configurações do sistema
  if (user && user.role !== 'admin' && request.method === 'POST' && ADMIN_ONLY.some((p) => url.pathname === p || url.pathname.startsWith(p + '/'))) {
    sendJson(response, 403, { ok: false, error: 'Só o administrador pode mudar isso.' });
    return;
  }
  if (request.method === 'GET' && url.pathname === '/system/info') {
    sendJson(response, 200, { ...(await system.info(url.searchParams.has('force'))), clients: system.clients() });
    return;
  }
  if (request.method === 'GET' && url.pathname === '/health') {
    sendJson(response, 200, { service: 'auron-camera-bridge', ffmpeg: Boolean(ffmpeg), configured: sites.length > 0 });
    return;
  }

  if (request.method === 'GET' && url.pathname === '/status') {
    sendJson(response, 200, statusPayload());
    return;
  }

  // Cria ou altera um local (casa). Sem `slot` = novo local; senha vazia ao editar = mantém a atual.
  if (request.method === 'POST' && url.pathname === '/configure') {
    let body = '';
    for await (const chunk of request) {
      body += chunk;
      if (body.length > 8192) {
        sendJson(response, 413, { error: 'Configuração muito grande' });
        return;
      }
    }
    let input;
    try { input = JSON.parse(body); } catch { sendJson(response, 400, { error: 'JSON inválido' }); return; }
    const existing = Number.isInteger(input.slot) ? sites.find((site) => site.slot === input.slot) : undefined;
    const name = String(input.name || '').trim().slice(0, 40);
    const host = String(input.host || '').trim().toLowerCase();
    const rtspPort = input.rtspPort === undefined || input.rtspPort === '' ? 554 : Number(input.rtspPort);
    const username = String(input.username || '').trim();
    const password = String(input.password || '') || existing?.password || '';
    const channelCount = Number(input.channelCount);
    const defaultQuality = input.streamType === 'main' ? 'hd' : 'sd';
    const validHost = /^(\d{1,3}(\.\d{1,3}){3}|[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+)$/.test(host) && host.length <= 253;
    if (!validHost || !username || !password || !Number.isInteger(rtspPort) || rtspPort < 1 || rtspPort > 65535
      || !Number.isInteger(channelCount) || channelCount < 1 || channelCount > MAX_CHANNELS_PER_SITE) {
      sendJson(response, 400, { error: `Informe endereço (IP ou DDNS), porta, usuário, senha e de 1 a ${MAX_CHANNELS_PER_SITE} canais` });
      return;
    }
    let slot = existing?.slot;
    if (slot === undefined) {
      slot = Array.from({ length: MAX_SITES }, (_, index) => index).find((candidate) => !sites.some((site) => site.slot === candidate));
      if (slot === undefined) { sendJson(response, 400, { error: `Limite de ${MAX_SITES} locais atingido` }); return; }
    }
    const site = { slot, name: name || existing?.name || `Local ${slot + 1}`, host, rtspPort, username, password, channelCount, defaultQuality };
    sites = [...sites.filter((item) => item.slot !== slot), site].sort((a, b) => a.slot - b.slot);
    saveConfiguration();
    restartAll();
    sendJson(response, 200, { ...statusPayload(), site: publicSite(site) });
    return;
  }

  // Remove um local (?site=vaga). Sem parâmetro remove todos.
  if (request.method === 'POST' && url.pathname === '/disconnect') {
    const slot = url.searchParams.has('site') ? Number(url.searchParams.get('site')) : undefined;
    sites = slot === undefined ? [] : sites.filter((site) => site.slot !== slot);
    saveConfiguration();
    restartAll();
    sendJson(response, 200, statusPayload());
    return;
  }

  // ---------- IA local (Ollama): conversa, aprende e sugere ----------
  if (request.method === 'GET' && url.pathname === '/llm/status') {
    sendJson(response, 200, await llm.status());
    return;
  }
  if (request.method === 'POST' && url.pathname.startsWith('/llm/')) {
    try {
      const body = await readJsonBody(request);
      if (url.pathname === '/llm/ask') sendJson(response, 200, await llm.ask(body.text));
      else if (url.pathname === '/llm/suggest') {
        let scenes = [];
        try { scenes = (JSON.parse(readFileSync(scenesFile, 'utf8')).scenes ?? []).map((scene) => scene.name); } catch { /* sem cenas */ }
        const devices = new Set(Array.isArray(body.devices) ? body.devices.map(String) : []);
        try { for (const d of JSON.parse(readFileSync(devicesFile, 'utf8')).devices ?? []) if (d?.name) devices.add(d.name); } catch { /* */ }
        try { for (const d of JSON.parse(readFileSync(path.join(configDir, 'tuya-cache.json'), 'utf8')).devices ?? []) if (d?.name) devices.add(d.name); } catch { /* */ }
        sendJson(response, 200, await llm.suggest({ scenes, devices: [...devices] }));
      } else if (url.pathname === '/llm/settings') sendJson(response, 200, llm.settings(body));
      else sendJson(response, 404, { error: 'Rota desconhecida' });
    } catch (error) {
      sendJson(response, 503, { text: null, error: /fetch failed|ECONNREFUSED/i.test(String(error?.cause?.code ?? error?.message)) ? 'IA local não está instalada/aberta (Ollama).' : (error.message || 'Falha na IA local') });
    }
    return;
  }

  // ---------- Conhecimento: aprender e consultar ----------
  if (request.method === 'GET' && url.pathname === '/ask') {
    const question = (url.searchParams.get('q') || '').slice(0, 300);
    const answer = question ? await knowledge.ask(question, url.searchParams.get('web') !== '0') : null;
    sendJson(response, 200, answer ?? { text: null });
    return;
  }
  if (request.method === 'GET' && url.pathname === '/route') {
    const from = (url.searchParams.get('from') || '').slice(0, 80);
    const to = (url.searchParams.get('to') || '').slice(0, 80);
    if (!from || !to) { sendJson(response, 400, { error: 'Informe origem e destino' }); return; }
    try {
      sendJson(response, 200, await knowledge.route(from, to));
    } catch {
      sendJson(response, 502, { text: 'Não consegui calcular a rota agora. Tente de novo em instantes.' });
    }
    return;
  }
  if (request.method === 'POST' && url.pathname === '/learn/pref') {
    try {
      const body = await readJsonBody(request);
      sendJson(response, 200, knowledge.setPref(String(body.key), body.value));
    } catch (error) {
      sendJson(response, 400, { error: error.message || 'Falha ao salvar' });
    }
    return;
  }
  if (request.method === 'POST' && (url.pathname === '/learn/remove' || url.pathname === '/learn/update')) {
    try {
      const body = await readJsonBody(request);
      sendJson(response, 200, url.pathname === '/learn/remove' ? knowledge.remove(body.at) : knowledge.update(body.at, body.question, body.answer));
    } catch (error) {
      sendJson(response, 400, { error: error.message || 'Falha ao salvar' });
    }
    return;
  }
  if (request.method === 'GET' && url.pathname === '/forecast/today') {
    try { sendJson(response, 200, await knowledge.hourly()); } catch { sendJson(response, 200, { city: '', points: [] }); }
    return;
  }
  if (request.method === 'GET' && url.pathname === '/learn') {
    sendJson(response, 200, knowledge.list());
    return;
  }
  if (request.method === 'POST' && (url.pathname === '/learn' || url.pathname === '/forget')) {
    let body = '';
    for await (const chunk of request) {
      body += chunk;
      if (body.length > 4096) { sendJson(response, 413, { error: 'Texto muito grande' }); return; }
    }
    try {
      const input = JSON.parse(body || '{}');
      sendJson(response, 200, url.pathname === '/learn' ? knowledge.learn(input.question, input.answer) : knowledge.forget(String(input.question || '')));
    } catch (error) {
      sendJson(response, 400, { error: error.message });
    }
    return;
  }

  // ---------- Voz do LUCKY (Piper + efeito robótico) ----------
  if (request.method === 'GET' && url.pathname === '/tts') {
    if (!tts.available) { sendJson(response, 503, { error: 'Voz do LUCKY não instalada (bridge/tts)' }); return; }
    try {
      // fx = configuração de teste (prévia no painel de voz), sem salvar.
      let override;
      if (url.searchParams.has('fx')) {
        try { override = JSON.parse(url.searchParams.get('fx')); } catch { override = undefined; }
      } else if (url.searchParams.has('style')) {
        override = { preset: url.searchParams.get('style') };
      }
      const audio = await tts.speak(url.searchParams.get('text') || '', override);
      response.writeHead(200, { 'Content-Type': 'audio/wav', 'Content-Length': audio.length, 'Cache-Control': 'no-store' });
      response.end(audio);
    } catch (error) {
      sendJson(response, 500, { error: error.message || 'Falha ao gerar a voz' });
    }
    return;
  }
  if (request.method === 'GET' && url.pathname === '/tts/voices') {
    sendJson(response, 200, { available: tts.available, ...tts.catalog() });
    return;
  }
  if (request.method === 'POST' && url.pathname === '/tts/settings') {
    let body = '';
    for await (const chunk of request) {
      body += chunk;
      if (body.length > 4096) { sendJson(response, 413, { error: 'Configuração muito grande' }); return; }
    }
    try {
      sendJson(response, 200, tts.saveSettings(JSON.parse(body || '{}')));
    } catch {
      sendJson(response, 400, { error: 'Configuração de voz inválida' });
    }
    return;
  }

  // Dicionário de pronúncia ("escreve X, fala Y").
  if (url.pathname === '/tts/pronunciations') {
    try {
      if (request.method === 'GET') sendJson(response, 200, tts.pronunciations());
      else if (request.method === 'POST') { const body = await readJsonBody(request); sendJson(response, 200, tts.setPronunciation(body.word, body.say)); }
      else sendJson(response, 405, { error: 'Método não suportado' });
    } catch (error) {
      sendJson(response, 400, { error: error.message || 'Pronúncia inválida' });
    }
    return;
  }

  // ---------- Dispositivos (Arduino, ESP32/Wi-Fi, outros) ----------
  if (request.method === 'GET' && url.pathname === '/devices') {
    try {
      sendJson(response, 200, existsSync(devicesFile) ? JSON.parse(readFileSync(devicesFile, 'utf8')) : { devices: [] });
    } catch {
      sendJson(response, 200, { devices: [] });
    }
    return;
  }
  if (request.method === 'POST' && url.pathname === '/devices') {
    let body = '';
    for await (const chunk of request) {
      body += chunk;
      if (body.length > 65536) { sendJson(response, 413, { error: 'Dispositivos demais' }); return; }
    }
    try {
      const data = JSON.parse(body);
      if (!Array.isArray(data.devices) || data.devices.length > 200) throw new Error('formato');
      mkdirSync(configDir, { recursive: true });
      writeFileSync(devicesFile, JSON.stringify({ devices: data.devices, savedAt: Date.now() }, null, 2));
      sendJson(response, 200, { saved: true });
    } catch {
      sendJson(response, 400, { error: 'Dispositivos inválidos' });
    }
    return;
  }
  // Verifica se cada dispositivo responde: IP → requisição HTTP; COM → porta serial presente no PC.
  if (request.method === 'GET' && url.pathname === '/devices/status') {
    let devices = [];
    try { devices = existsSync(devicesFile) ? JSON.parse(readFileSync(devicesFile, 'utf8')).devices ?? [] : []; } catch { devices = []; }
    const only = url.searchParams.get('address');
    const targets = only ? [{ id: 'test', address: only, port: Number(url.searchParams.get('port')) || 80 }] : devices;
    const serialPorts = listSerialPorts();
    const cloud = tuya.cached().devices ?? [];
    const results = await Promise.all(targets.map(async (device) => {
      const result = await probeDevice(device, serialPorts);
      if (device.platform === 'tuya' && device.tuyaId) {
        const item = cloud.find((entry) => entry.id === device.tuyaId);
        if (item) return { ...result, on: item.on, online: result.online || item.online, detail: item.on === null ? result.detail : item.on ? 'ligado' : 'desligado' };
      }
      return result;
    }));
    sendJson(response, 200, { status: Object.fromEntries(results.map((result) => [result.id, result])), serialPorts });
    return;
  }

  // Ligar/desligar (ou comando extra) de um dispositivo cadastrado, direto pela rede.
  if (request.method === 'POST' && url.pathname === '/devices/command') {
    try {
      const body = await readJsonBody(request);
      const devices = existsSync(devicesFile) ? JSON.parse(readFileSync(devicesFile, 'utf8')).devices ?? [] : [];
      const device = devices.find((item) => item.id === String(body.id));
      if (!device) throw new Error('Dispositivo não encontrado');
      if (body.custom !== undefined) { sendJson(response, 200, await runCustom(device, body.custom)); return; }
      const action = ['on', 'off', 'toggle'].includes(body.action) ? body.action : 'toggle';
      if (device.platform === 'tuya') {
        if (!device.tuyaId) throw new Error('Escolha qual aparelho do Smart Life é este (Editar → Controle).');
        if (!tuya.status().configured) throw new Error('Conecte o Smart Life (Adicionar dispositivo → aba Smart Life) para ligar/desligar.');
        const result = await tuya.command(device.tuyaId, action === 'toggle' ? 'toggle' : action === 'on');
        sendJson(response, 200, { id: device.id, on: result.on });
        return;
      }
      sendJson(response, 200, { id: device.id, ...(await setPower(device, action)) });
    } catch (error) {
      const message = /fetch failed|aborted|timeout/i.test(String(error?.message)) ? 'O aparelho não respondeu na rede.' : error.message;
      sendJson(response, 400, { error: message || 'Falha ao acionar' });
    }
    return;
  }

  // ---------- Procurar aparelhos na rede de casa ----------
  if (request.method === 'GET' && url.pathname === '/network/scan') {
    try {
      const result = await scanNetwork({ fresh: url.searchParams.get('fresh') === '1' });
      sendJson(response, 200, { ...result, ipFixed: syncAddresses() });
    } catch (error) {
      sendJson(response, 500, { error: error.message || 'Falha ao procurar na rede' });
    }
    return;
  }

  // ---------- Smart Life: cômodo trocado no LUCKY e grupos de teclas ----------
  if (url.pathname === '/tuya/local') {
    const localFile = path.join(configDir, 'tuya-local.json');
    if (request.method === 'GET') {
      try { sendJson(response, 200, existsSync(localFile) ? JSON.parse(readFileSync(localFile, 'utf8')) : { rooms: {}, groups: [] }); } catch { sendJson(response, 200, { rooms: {}, groups: [] }); }
      return;
    }
    if (request.method === 'POST') {
      try {
        const body = await readJsonBody(request, 65536);
        const rooms = Object.fromEntries(Object.entries(body.rooms ?? {}).filter(([id, room]) => /^[a-z0-9]{6,40}$/i.test(id) && typeof room === 'string').map(([id, room]) => [id, room.trim().slice(0, 30)]));
        const groups = (Array.isArray(body.groups) ? body.groups : []).slice(0, 50).map((group) => ({
          id: String(group.id || Math.random().toString(36).slice(2, 10)).slice(0, 20),
          name: String(group.name || 'Grupo').trim().slice(0, 40),
          room: String(group.room || '').trim().slice(0, 30),
          members: (Array.isArray(group.members) ? group.members : []).slice(0, 40)
            .filter((member) => /^[a-z0-9]{6,40}$/i.test(String(member.deviceId)) && /^[a-z0-9_]{0,40}$/i.test(String(member.code ?? '')))
            .map((member) => ({ deviceId: String(member.deviceId), code: String(member.code ?? '') })),
        }));
        mkdirSync(configDir, { recursive: true });
        writeFileSync(localFile, JSON.stringify({ rooms, groups, savedAt: Date.now() }, null, 2));
        sendJson(response, 200, { rooms, groups });
      } catch {
        sendJson(response, 400, { error: 'Dados inválidos' });
      }
      return;
    }
  }

  // ---------- Smart Life / Tuya ----------
  if (url.pathname.startsWith('/tuya/')) {
    try {
      if (request.method === 'GET' && url.pathname === '/tuya/status') { sendJson(response, 200, { ...tuya.status(), regions: tuya.regions() }); return; }
      if (request.method === 'GET' && url.pathname === '/tuya/cache') { sendJson(response, 200, tuya.cached()); return; }
      if (request.method === 'POST' && url.pathname === '/tuya/config') { sendJson(response, 200, await tuya.configure(await readJsonBody(request))); return; }
      if (request.method === 'POST' && url.pathname === '/tuya/disconnect') { tuya.disconnect(); sendJson(response, 200, { ok: true }); return; }
      if (request.method === 'POST' && url.pathname === '/tuya/forget') { tuya.forget(); sendJson(response, 200, { ok: true }); return; }
      if (request.method === 'POST' && url.pathname === '/tuya/restore') { sendJson(response, 200, await tuya.restore()); return; }
      if (request.method === 'POST' && url.pathname === '/tuya/sync') { const result = await syncSmartLife('manual'); sendJson(response, 200, { ...tuya.cached(), result }); return; }
      if (request.method === 'POST' && url.pathname === '/tuya/settings') { const body = await readJsonBody(request); sendJson(response, 200, tuya.setAutoSync(body.autoSync === true)); return; }
      if (request.method === 'POST' && url.pathname === '/tuya/refresh') { sendJson(response, 200, await tuya.refresh()); return; }
      if (request.method === 'POST' && url.pathname === '/tuya/command') {
        const body = await readJsonBody(request);
        if (!/^[a-z0-9]{6,40}$/i.test(String(body.id))) throw new Error('Aparelho inválido');
        const raw = body.value;
        const value = raw === 'toggle' ? 'toggle'
          : typeof raw === 'boolean' || (typeof raw === 'number' && Number.isFinite(raw)) ? raw
            : typeof raw === 'string' && /^[a-z0-9_]{1,24}$/i.test(raw) ? raw : raw === true;
        if (body.code && !/^[a-z0-9_]{1,40}$/i.test(String(body.code))) throw new Error('Código inválido');
        if (Array.isArray(body.commands)) {
          const commands = body.commands.slice(0, 12).filter((item) => /^[a-z0-9_]{1,40}$/i.test(String(item?.code)) && ['boolean', 'number', 'string'].includes(typeof item.value))
            .map((item) => ({ code: String(item.code), value: typeof item.value === 'string' ? item.value.slice(0, 24) : item.value }));
          if (!commands.length) throw new Error('Nenhum comando válido');
          sendJson(response, 200, await tuya.commandMany(String(body.id), commands));
          return;
        }
        sendJson(response, 200, await tuya.command(String(body.id), value, body.code ? String(body.code) : undefined));
        return;
      }
      if (request.method === 'POST' && url.pathname === '/tuya/scene') {
        const body = await readJsonBody(request);
        sendJson(response, 200, await tuya.runScene(String(body.homeId), String(body.sceneId)));
        return;
      }
      if (request.method === 'POST' && url.pathname === '/tuya/automation') {
        const body = await readJsonBody(request);
        sendJson(response, 200, await tuya.setAutomation(String(body.homeId), String(body.automationId), body.enabled === true));
        return;
      }
      sendJson(response, 404, { error: 'Rota Smart Life desconhecida' });
    } catch (error) {
      sendJson(response, 400, { error: error.message || 'Falha no Smart Life' });
    }
    return;
  }

  // ---------- Cenas e comandos do LUCKY (tela Automação) ----------
  if (request.method === 'GET' && url.pathname === '/scenes') {
    try {
      sendJson(response, 200, existsSync(scenesFile) ? JSON.parse(readFileSync(scenesFile, 'utf8')) : { firstRun: true });
    } catch {
      sendJson(response, 200, { firstRun: true });
    }
    return;
  }
  if (request.method === 'POST' && url.pathname === '/scenes') {
    let body = '';
    for await (const chunk of request) {
      body += chunk;
      if (body.length > 65536) { sendJson(response, 413, { error: 'Cenas demais' }); return; }
    }
    try {
      const data = JSON.parse(body);
      if (!Array.isArray(data.scenes) || !Array.isArray(data.commands) || data.scenes.length > 50 || data.commands.length > 100) throw new Error('formato');
      mkdirSync(configDir, { recursive: true });
      writeFileSync(scenesFile, JSON.stringify({ scenes: data.scenes, commands: data.commands, savedAt: Date.now() }, null, 2));
      sendJson(response, 200, { saved: true });
    } catch {
      sendJson(response, 400, { error: 'Cenas inválidas' });
    }
    return;
  }

  // ---------- Organização das telas (ordem, nomes, layout) ----------
  // Salva no PC e não no navegador: vale para qualquer endereço/dispositivo.
  if (request.method === 'GET' && url.pathname === '/layout') {
    try {
      sendJson(response, 200, existsSync(layoutFile) ? JSON.parse(readFileSync(layoutFile, 'utf8')) : {});
    } catch {
      sendJson(response, 200, {});
    }
    return;
  }

  if (request.method === 'POST' && url.pathname === '/layout') {
    let body = '';
    for await (const chunk of request) {
      body += chunk;
      if (body.length > 32768) { sendJson(response, 413, { error: 'Organização muito grande' }); return; }
    }
    try {
      const layout = JSON.parse(body);
      if (!layout || typeof layout !== 'object' || Array.isArray(layout)) throw new Error('formato');
      mkdirSync(configDir, { recursive: true });
      writeFileSync(layoutFile, JSON.stringify({ ...layout, savedAt: Date.now() }, null, 2));
      sendJson(response, 200, { saved: true });
    } catch {
      sendJson(response, 400, { error: 'Organização inválida' });
    }
    return;
  }

  // ---------- Análise de movimento ----------
  if (request.method === 'GET' && url.pathname === '/vision') {
    sendJson(response, 200, { ...vision.status(), clocks: live.clocks() });
    return;
  }

  // ---------- Vídeo ao vivo de baixa latência ----------
  const liveMatch = request.method === 'GET' && url.pathname.match(/^\/live\/(\d+)\/(sd|hd)\.mp4$/);
  if (liveMatch) {
    const channel = Number(liveMatch[1]);
    if (!isValidChannel(channel)) { sendJson(response, 404, { error: 'Câmera não configurada' }); return; }
    live.attachHttp(channel, liveMatch[2], request, response);
    return;
  }

  if (request.method === 'POST' && url.pathname === '/vision') {
    let body = '';
    for await (const chunk of request) {
      body += chunk;
      if (body.length > 8192) { sendJson(response, 413, { error: 'Pedido muito grande' }); return; }
    }
    let input;
    try { input = JSON.parse(body || '{}'); } catch { sendJson(response, 400, { error: 'JSON inválido' }); return; }
    vision.setSettings(input);
    sendJson(response, 200, vision.status());
    return;
  }

  if (request.method === 'GET' && url.pathname === '/vision/counts') {
    const date = url.searchParams.get('date') || undefined;
    if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) { sendJson(response, 400, { error: 'Data inválida' }); return; }
    sendJson(response, 200, vision.counts(date));
    return;
  }

  if (request.method === 'POST' && url.pathname === '/vision/alert-test') {
    try {
      const sound = url.searchParams.has('sound') ? Number(url.searchParams.get('sound')) : undefined;
      await vision.testAlert(sound);
      sendJson(response, 200, vision.status());
    } catch {
      sendJson(response, 502, { error: 'O Arduino não respondeu. Verifique a ponte do Arduino (porta 8765) e o cabo USB.' });
    }
    return;
  }

  if (request.method === 'POST' && url.pathname === '/vision/reset') {
    const channel = url.searchParams.has('channel') ? Number(url.searchParams.get('channel')) : undefined;
    if (channel !== undefined && !isValidChannel(channel)) { sendJson(response, 400, { error: 'Câmera inválida' }); return; }
    vision.resetCounts(channel);
    sendJson(response, 200, vision.status());
    return;
  }

  // /hls/{canal}/{sd|hd}/index.m3u8 — sem qualidade usa a escolhida no /configure.
  const playlistMatch = request.method === 'GET' && url.pathname.match(/^\/hls\/(\d+)(?:\/(sd|hd))?\/index\.m3u8$/);
  const segmentMatch = request.method === 'GET' && url.pathname.match(/^\/hls\/(\d+)(?:\/(sd|hd))?\/(segment_\d+\.ts)$/);
  if (playlistMatch || segmentMatch) {
    if (!ffmpeg) { sendJson(response, 503, { error: 'FFmpeg não encontrado' }); return; }
    const match = playlistMatch || segmentMatch;
    const channel = Number(match[1]);
    if (!isValidChannel(channel)) { sendJson(response, 404, { error: 'Câmera não configurada' }); return; }
    const quality = match[2] || siteOf(channel).defaultQuality;
    const state = startStream(channel, quality);
    if (playlistMatch && !await waitForManifest(state)) {
      sendJson(response, 503, { error: state.error || 'Aguardando stream do DVR' });
      return;
    }
    const file = playlistMatch ? state.playlist : path.join(state.directory, segmentMatch[3]);
    if (!existsSync(file) || !statSync(file).isFile()) { sendJson(response, 503, { error: state.error || 'Aguardando stream do DVR' }); return; }
    let content = readFileSync(file);
    // iPhone (HLS): os pedaços do vídeo também precisam do login → repassa o ?t= da playlist para cada pedaço
    const token = url.searchParams.get('t');
    if (playlistMatch && token) {
      content = Buffer.from(content.toString('utf8').replace(/^(?!#)(\S+)$/gm, (line) => `${line}${line.includes('?') ? '&' : '?'}t=${encodeURIComponent(token)}`));
    }
    response.writeHead(200, {
      'Content-Type': playlistMatch ? 'application/vnd.apple.mpegurl' : 'video/mp2t',
      'Cache-Control': 'no-store, no-cache, must-revalidate',
      'Content-Length': content.length,
    });
    response.end(content);
    if (playlistMatch) state.status = 'online';
    return;
  }

  sendJson(response, 404, { error: 'Endpoint desconhecido' });
}

if (!ffmpeg) {
  console.error('FFmpeg não encontrado. Instale o pacote Gyan.FFmpeg.Shared ou defina AURON_FFMPEG.');
  process.exit(1);
}

const server = createServer((request, response) => {
  handle(request, response).catch(() => {
    if (!response.headersSent) sendJson(response, 500, { error: 'Falha no serviço de câmeras' });
    else response.destroy();
  });
});

// Vídeo ao vivo por WebSocket: ws://IP:8766/live/{canal}/{sd|hd}. O navegador limita a 6
// conexões HTTP por endereço — com 9+ câmeras em HTTP as últimas (e a detecção) travavam.
const sockets = new WebSocketServer({ noServer: true, perMessageDeflate: false });
server.on('upgrade', (request, socket, head) => {
  const url = new URL(request.url, `http://${request.headers.host}`);
  const match = url.pathname.match(/^\/live\/(\d+)\/(sd|hd)$/);
  const origin = request.headers.origin;
  const channel = match ? Number(match[1]) : 0;
  if (!auth.userFrom(request, url)) {
    socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
    socket.destroy();
    return;
  }
  if (!match || (origin && !isAllowedOrigin(origin)) || !isValidChannel(channel)) {
    socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
    socket.destroy();
    return;
  }
  sockets.handleUpgrade(request, socket, head, (ws) => live.attachSocket(channel, match[2], ws));
});

server.listen(port, '0.0.0.0', () => {
  console.log(`Ponte de câmeras LUCKY disponível na porta ${port}. Use apenas em uma rede local confiável.`);
  console.log(`FFmpeg: ${ffmpeg}`);
});

if (sites.length) restartAll();

function stop() {
  vision.stop();
  live.stopAll();
  tts.stop();
  for (const state of streams.values()) state.process.kill();
  server.close(() => process.exit(0));
}
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
