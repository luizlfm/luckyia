// Núcleo das câmeras do LUCKY, usado pela ponte do PC e pela ponte do celular antigo:
// locais (DVRs), endereço RTSP, vídeo ao vivo (fMP4 por WebSocket/HTTP) e HLS (iPhone).
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createLiveHub } from './lucky-live.mjs';

// Cada local tem seu DVR. A câmera recebe um número global = vaga × 100 + canal do DVR:
// local da vaga 0 → câmeras 1..32, vaga 1 → 101..132, etc.
export const SITE_STRIDE = 100;
export const MAX_SITES = 10;
export const MAX_CHANNELS_PER_SITE = 32;

// SD = substream do DVR (subtype=1, H.264): repassado SEM recodificar (CPU ~0).
// HD = stream principal (subtype=0, H.265): o navegador não toca H.265, então vira H.264 1280×720 a 15 fps.
export const QUALITY_PROFILES = {
  sd: { subtype: '1', codec: ['-c:v', 'copy'] },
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

const IDLE_STREAM_MS = 20000;

/** Origens que podem usar a ponte: este aparelho, rede local, VPN Tailscale (100.64/10, *.ts.net), app nativo e app publicado. */
export function isAllowedOrigin(origin, extra = new Set()) {
  if (extra.has(origin)) return true;
  try {
    const { hostname, protocol } = new URL(origin);
    if (!['http:', 'https:', 'capacitor:'].includes(protocol)) return false;
    if (hostname === 'localhost' || hostname.endsWith('.ts.net')) return true;
    if (protocol === 'https:' && /^luckyia-8898f\.(web\.app|firebaseapp\.com)$/.test(hostname)) return true;
    if (protocol === 'https:' && hostname === 'lucky.placarproapp.workers.dev') return true;
    const parts = hostname.split('.').map(Number);
    if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part))) return false;
    const [a, b] = parts;
    return a === 10 || a === 127 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31) || (a === 100 && b >= 64 && b <= 127);
  } catch {
    return false;
  }
}

export function sendJson(response, status, value) {
  const body = Buffer.from(JSON.stringify(value));
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Length': body.length });
  response.end(body);
}

/**
 * @param {{ ffmpeg: string, maxHd?: number, hidden?: boolean }} options
 * hidden: no Windows, esconde a janela do FFmpeg.
 */
export function createCameraCore({ ffmpeg, maxHd = 4 }) {
  /** @type {Array<{slot:number,name:string,host:string,rtspPort:number,username:string,password:string,channelCount:number,defaultQuality:string}>} */
  let sites = [];
  const streams = new Map();
  const mediaRoot = path.join(tmpdir(), 'lucky-camera-hls');

  const siteOf = (channel) => sites.find((site) => site.slot === Math.floor(channel / SITE_STRIDE));
  const localChannel = (channel) => channel % SITE_STRIDE;
  const isValidChannel = (channel) => {
    const site = Number.isInteger(channel) ? siteOf(channel) : undefined;
    const local = localChannel(channel);
    return Boolean(site) && local >= 1 && local <= site.channelCount;
  };
  const allChannels = () => sites.flatMap((site) => Array.from({ length: site.channelCount }, (_, index) => site.slot * SITE_STRIDE + index + 1));
  const publicSite = (site) => { const { password, ...rest } = site; return { ...rest, firstChannel: site.slot * SITE_STRIDE + 1 }; };

  function buildRtspUrl(channel, quality) {
    const site = siteOf(channel);
    const url = new URL(`rtsp://${site.host}:${site.rtspPort}/cam/realmonitor`);
    url.username = site.username;
    url.password = site.password;
    url.searchParams.set('channel', String(localChannel(channel)));
    url.searchParams.set('subtype', QUALITY_PROFILES[quality].subtype);
    return url.toString();
  }

  const live = createLiveHub({ ffmpeg, rtspUrl: buildRtspUrl, codecArgs: (quality) => QUALITY_PROFILES[quality].codec, maxHd });

  const streamKey = (channel, quality) => `${channel}-${quality}`;
  const isRunning = (state) => state && state.process.exitCode === null && state.process.signalCode === null;

  /** HLS (iPhone e navegadores sem MSE): FFmpeg grava a playlist e os pedaços numa pasta temporária. */
  function startStream(channel, quality) {
    const key = streamKey(channel, quality);
    const current = streams.get(key);
    if (isRunning(current)) { current.lastAccess = Date.now(); return current; }
    if (quality === 'hd') {
      // Acima do limite, encerra o HD assistido há mais tempo.
      const running = [...streams.values()].filter((state) => state.quality === 'hd' && isRunning(state)).sort((a, b) => a.lastAccess - b.lastAccess);
      while (running.length >= maxHd) {
        const oldest = running.shift();
        oldest.process.kill();
        streams.delete(streamKey(oldest.channel, 'hd'));
      }
    }
    const directory = path.join(mediaRoot, String(channel), quality);
    mkdirSync(directory, { recursive: true });
    for (const file of readdirSync(directory)) rmSync(path.join(directory, file), { force: true, recursive: true });
    const playlist = path.join(directory, 'index.m3u8');
    const child = spawn(ffmpeg, [
      '-hide_banner', '-loglevel', 'warning', '-rtsp_transport', 'tcp',
      // sem pré-análise longa: o horário (PDT) dos pedaços fica alinhado ao quadro que chegou do DVR
      '-fflags', 'nobuffer', '-probesize', '32768', '-analyzeduration', '0',
      '-i', buildRtspUrl(channel, quality),
      '-an', ...QUALITY_PROFILES[quality].codec,
      '-f', 'hls', '-hls_time', '1', '-hls_list_size', '4',
      '-hls_flags', 'delete_segments+append_list+omit_endlist+independent_segments+program_date_time',
      '-hls_segment_filename', path.join(directory, 'segment_%05d.ts'),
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

  // Encerra HLS que ninguém está assistindo (ex.: HD depois de fechar os detalhes).
  setInterval(() => {
    const now = Date.now();
    for (const [key, state] of streams) {
      if (isRunning(state) && now - state.lastAccess > IDLE_STREAM_MS) { state.process.kill(); streams.delete(key); }
    }
  }, 10000).unref();

  function channelStatus(channel) {
    const liveStatus = live.channelStatus(channel);
    if (liveStatus?.status === 'online') return liveStatus;
    const states = ['sd', 'hd'].map((quality) => streams.get(streamKey(channel, quality))).filter(Boolean);
    if (states.some((state) => state.status === 'online')) return { status: 'online', error: '' };
    const latest = states.sort((a, b) => b.lastAccess - a.lastAccess)[0];
    return { status: latest?.status || 'idle', error: latest?.error || '' };
  }

  async function waitForManifest(state, timeoutMs = 12000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline && state.status === 'starting' && !existsSync(state.playlist)) await new Promise((resolve) => setTimeout(resolve, 200));
    if (!existsSync(state.playlist) && state.status === 'starting') {
      state.status = 'error';
      state.error = state.error || state.lastLog || 'Timeout aguardando o DVR iniciar o stream';
      state.process.kill();
    }
    return existsSync(state.playlist);
  }

  return {
    live,
    buildRtspUrl,
    siteOf,
    isValidChannel,
    allChannels,
    publicSite,
    get sites() { return sites; },
    setSites(list) { sites = [...list].sort((a, b) => a.slot - b.slot); },

    statusPayload() {
      return {
        configured: sites.length > 0,
        sites: sites.map(publicSite),
        channels: allChannels().map((channel) => ({ channel, site: siteOf(channel).slot, local: localChannel(channel), ...channelStatus(channel) })),
      };
    },

    /** Derruba os vídeos e reconecta. warm: deixa todas as câmeras ligadas (a detecção do PC precisa). Devolve a lista de câmeras. */
    restart({ warm = true } = {}) {
      for (const state of streams.values()) state.process.kill();
      streams.clear();
      live.stopAll();
      const channels = allChannels();
      if (warm && channels.length) live.keepWarm(channels);
      return channels;
    },

    /**
     * Valida o formulário de um local. Sem `slot` = novo; senha vazia ao editar = mantém a atual.
     * Devolve { site } ou { error }.
     */
    siteFromInput(input) {
      const existing = Number.isInteger(input.slot) ? sites.find((site) => site.slot === input.slot) : undefined;
      const host = String(input.host || '').trim().toLowerCase();
      const rtspPort = input.rtspPort === undefined || input.rtspPort === '' ? 554 : Number(input.rtspPort);
      const username = String(input.username || '').trim();
      const password = String(input.password || '') || existing?.password || '';
      const channelCount = Number(input.channelCount);
      const validHost = /^(\d{1,3}(\.\d{1,3}){3}|[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+)$/.test(host) && host.length <= 253;
      if (!validHost || !username || !password || !Number.isInteger(rtspPort) || rtspPort < 1 || rtspPort > 65535
        || !Number.isInteger(channelCount) || channelCount < 1 || channelCount > MAX_CHANNELS_PER_SITE) {
        return { error: `Informe endereço (IP ou DDNS), porta, usuário, senha e de 1 a ${MAX_CHANNELS_PER_SITE} canais` };
      }
      let slot = existing?.slot;
      if (slot === undefined) {
        slot = Array.from({ length: MAX_SITES }, (_, index) => index).find((candidate) => !sites.some((site) => site.slot === candidate));
        if (slot === undefined) return { error: `Limite de ${MAX_SITES} locais atingido` };
      }
      const name = String(input.name || '').trim().slice(0, 40) || existing?.name || `Local ${slot + 1}`;
      return { site: { slot, name, host, rtspPort, username, password, channelCount, defaultQuality: input.streamType === 'main' ? 'hd' : 'sd' } };
    },

    /** GET /live/{canal}/{sd|hd}.mp4 e /hls/{canal}[/{sd|hd}]/(index.m3u8|segment_N.ts). Devolve true se atendeu. */
    async serveVideo(request, response, url) {
      if (request.method !== 'GET') return false;
      const liveMatch = url.pathname.match(/^\/live\/(\d+)\/(sd|hd)\.mp4$/);
      if (liveMatch) {
        const channel = Number(liveMatch[1]);
        if (!isValidChannel(channel)) sendJson(response, 404, { error: 'Câmera não configurada' });
        else live.attachHttp(channel, liveMatch[2], request, response);
        return true;
      }
      const playlistMatch = url.pathname.match(/^\/hls\/(\d+)(?:\/(sd|hd))?\/index\.m3u8$/);
      const segmentMatch = url.pathname.match(/^\/hls\/(\d+)(?:\/(sd|hd))?\/(segment_\d+\.ts)$/);
      if (!playlistMatch && !segmentMatch) return false;
      const match = playlistMatch || segmentMatch;
      const channel = Number(match[1]);
      if (!isValidChannel(channel)) { sendJson(response, 404, { error: 'Câmera não configurada' }); return true; }
      const state = startStream(channel, match[2] || siteOf(channel).defaultQuality);
      if (playlistMatch && !await waitForManifest(state)) { sendJson(response, 503, { error: state.error || 'Aguardando stream do DVR' }); return true; }
      const file = playlistMatch ? state.playlist : path.join(state.directory, segmentMatch[3]);
      if (!existsSync(file) || !statSync(file).isFile()) { sendJson(response, 503, { error: state.error || 'Aguardando stream do DVR' }); return true; }
      let content = readFileSync(file);
      // iPhone (HLS): os pedaços também precisam do login → repassa o ?t= da playlist para cada pedaço
      const token = url.searchParams.get('t');
      if (playlistMatch && token) content = Buffer.from(content.toString('utf8').replace(/^(?!#)(\S+)$/gm, (line) => `${line}${line.includes('?') ? '&' : '?'}t=${encodeURIComponent(token)}`));
      response.writeHead(200, { 'Content-Type': playlistMatch ? 'application/vnd.apple.mpegurl' : 'video/mp2t', 'Cache-Control': 'no-store, no-cache, must-revalidate', 'Content-Length': content.length });
      response.end(content);
      if (playlistMatch) state.status = 'online';
      return true;
    },

    stopAll() {
      live.stopAll();
      for (const state of streams.values()) state.process.kill();
    },
  };
}
