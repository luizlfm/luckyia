// Vídeo ao vivo de baixa latência: MP4 fragmentado (1 fragmento por quadro) entregue
// numa resposta HTTP contínua. O navegador toca via Media Source Extensions assim que
// cada quadro chega — sem os segmentos de 2 s do HLS.
//
// Um processo FFmpeg por câmera+qualidade, compartilhado por todos os espectadores.
// Para cada quadro registramos o horário real de chegada; com isso o app sabe o
// horário exato do quadro exibido e sincroniza as caixas da IA.
import { spawn } from 'node:child_process';

const IDLE_MS = 15000;              // sem espectadores por esse tempo → encerra o FFmpeg
const MAX_CLIENT_BACKLOG = 4 * 1024 * 1024; // cliente lento demais → desconecta
const OFFSET_WINDOW_MS = 10000;

// ---------- Leitura de caixas MP4 ----------

function boxes(buffer, start = 0, end = buffer.length) {
  const list = [];
  let offset = start;
  while (offset + 8 <= end) {
    const size = buffer.readUInt32BE(offset);
    const type = buffer.toString('latin1', offset + 4, offset + 8);
    if (size < 8 || offset + size > end) break;
    list.push({ type, start: offset, end: offset + size });
    offset += size;
  }
  return list;
}

/** Lê o moof: horário de decodificação (tfdt) e se o 1º quadro é chave. */
function parseMoof(moof) {
  let baseTime = 0;
  let keyframe = false;
  for (const traf of boxes(moof, 8).filter((box) => box.type === 'traf')) {
    let defaultFlags = 0;
    for (const child of boxes(moof, traf.start + 8, traf.end)) {
      const p = child.start + 8;
      const version = moof[p];
      const flags = moof.readUIntBE(p + 1, 3);
      if (child.type === 'tfhd') {
        let q = p + 8; // version/flags + track_ID
        if (flags & 0x1) q += 8;
        if (flags & 0x2) q += 4;
        if (flags & 0x8) q += 4;
        if (flags & 0x10) q += 4;
        if (flags & 0x20) defaultFlags = moof.readUInt32BE(q);
      } else if (child.type === 'tfdt') {
        baseTime = version === 1 ? Number(moof.readBigUInt64BE(p + 4)) : moof.readUInt32BE(p + 4);
      } else if (child.type === 'trun') {
        let q = p + 8; // version/flags + sample_count
        if (flags & 0x1) q += 4;
        let sampleFlags = defaultFlags;
        if (flags & 0x4) {
          sampleFlags = moof.readUInt32BE(q);
        } else if (flags & 0x400) {
          let r = q;
          if (flags & 0x100) r += 4;
          if (flags & 0x200) r += 4;
          sampleFlags = moof.readUInt32BE(r);
        }
        keyframe = (sampleFlags & 0x10000) === 0; // bit "sample_is_non_sync_sample"
      }
    }
  }
  return { baseTime, keyframe };
}

function parseInit(moov) {
  let timescale = 90000;
  const mdhd = moov.indexOf('mdhd', 0, 'latin1');
  if (mdhd > 0) {
    const p = mdhd + 4;
    timescale = moov[p] === 1 ? moov.readUInt32BE(p + 4 + 16) : moov.readUInt32BE(p + 4 + 8);
  }
  let codec = 'avc1.42E01E';
  const avcC = moov.indexOf('avcC', 0, 'latin1');
  if (avcC > 0) {
    const hex = (value) => value.toString(16).padStart(2, '0').toUpperCase();
    codec = `avc1.${hex(moov[avcC + 5])}${hex(moov[avcC + 6])}${hex(moov[avcC + 7])}`;
  }
  return { timescale, codec };
}

// ---------- Hub ----------

export function createLiveHub({ ffmpeg, rtspUrl, codecArgs, maxHd = 4 }) {
  const hubs = new Map(); // "canal-qualidade" → estado
  const warm = new Set(); // streams mantidos sempre conectados (SD de cada câmera)
  const failures = new Map(); // última falha de streams aquecidos

  function key(channel, quality) {
    return `${channel}-${quality}`;
  }

  function stop(state) {
    state.stopped = true;
    state.process?.kill();
    for (const client of [...state.clients, ...state.waiting]) client.close();
    state.clients.clear();
    state.waiting.clear();
    hubs.delete(state.key);
  }

  function start(channel, quality) {
    if (quality === 'hd') {
      const running = [...hubs.values()].filter((state) => state.quality === 'hd').sort((a, b) => a.lastAccess - b.lastAccess);
      while (running.length >= maxHd) stop(running.shift());
    }
    const state = {
      key: key(channel, quality), channel, quality,
      init: null, timescale: 90000, codec: '', gop: [], clients: new Set(), waiting: new Set(),
      offsets: [], offsetMs: null, lastFrameAt: 0, lastAccess: Date.now(), error: '', stopped: false,
    };
    let pending = Buffer.alloc(0);
    let moof = null;
    const initParts = [];
    const child = spawn(ffmpeg, [
      '-hide_banner', '-loglevel', 'error',
      '-rtsp_transport', 'tcp',
      '-fflags', 'nobuffer', '-flags', 'low_delay', '-probesize', '32768', '-analyzeduration', '0',
      '-i', rtspUrl(channel, quality),
      '-an', ...codecArgs(quality),
      '-f', 'mp4', '-movflags', 'frag_every_frame+empty_moov+default_base_moof',
      'pipe:1',
    ], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    state.process = child;

    child.stdout.on('data', (chunk) => {
      const now = Date.now();
      pending = pending.length ? Buffer.concat([pending, chunk]) : chunk;
      let offset = 0;
      while (pending.length - offset >= 8) {
        const size = pending.readUInt32BE(offset);
        if (size < 8 || pending.length - offset < size) break;
        const type = pending.toString('latin1', offset + 4, offset + 8);
        const box = pending.subarray(offset, offset + size);
        offset += size;
        if (!state.init && (type === 'ftyp' || type === 'moov')) {
          initParts.push(Buffer.from(box));
          if (type === 'moov') {
            state.init = Buffer.concat(initParts);
            Object.assign(state, parseInit(box));
            for (const client of state.waiting) sendHeadersAndInit(state, client);
          }
        } else if (type === 'moof') {
          moof = Buffer.from(box);
        } else if (type === 'mdat' && moof) {
          const fragment = Buffer.concat([moof, box]);
          const { baseTime, keyframe } = parseMoof(moof);
          moof = null;
          recordClock(state, now, (baseTime / state.timescale) * 1000);
          if (keyframe) state.gop = [fragment];
          else if (state.gop.length && state.gop.length < 300) state.gop.push(fragment);
          state.lastFrameAt = now;
          broadcast(state, fragment, keyframe);
        }
      }
      pending = offset ? pending.subarray(offset) : pending;
    });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (text) => {
      if (/401|unauthorized/i.test(text)) state.error = 'Autenticação recusada pelo DVR';
      else if (/timed out|refused|no route/i.test(text)) state.error = 'DVR sem resposta';
      else if (/error/i.test(text)) state.error ||= 'Falha ao abrir o stream';
    });
    child.on('exit', () => {
      if (state.stopped) return;
      state.error ||= 'Stream encerrado';
      for (const client of [...state.clients, ...state.waiting]) client.close();
      hubs.delete(state.key);
      // Câmera mantida aquecida: reconecta sozinha (com calma se nunca deu imagem).
      if (warm.has(state.key)) {
        const delay = state.lastFrameAt ? 3000 : 30000;
        failures.set(state.key, { error: state.error, at: Date.now() });
        setTimeout(() => warm.has(state.key) && !hubs.has(state.key) && start(channel, quality), delay);
      }
    });
    hubs.set(state.key, state);
    return state;
  }

  /** Horário real do instante 0 do vídeo = chegada − tempo de mídia (mínimo da janela = menor atraso). */
  function recordClock(state, arrivedAt, mediaMs) {
    state.offsets.push({ t: arrivedAt, v: arrivedAt - mediaMs });
    while (state.offsets.length && arrivedAt - state.offsets[0].t > OFFSET_WINDOW_MS) state.offsets.shift();
    state.offsetMs = Math.min(...state.offsets.map((entry) => entry.v));
  }

  function sendHeadersAndInit(state, client) {
    state.waiting.delete(client);
    client.start({ codec: state.codec, key: state.key });
    client.send(state.init);
    // Começa no último quadro-chave: imagem imediata, sem esperar o próximo.
    for (const fragment of state.gop) client.send(fragment);
    client.gopSent = state.gop.length > 0;
    state.clients.add(client);
  }

  function broadcast(state, fragment, keyframe) {
    for (const client of state.clients) {
      if (!client.gopSent) {
        if (!keyframe) continue;
        client.gopSent = true;
      }
      if (client.backlog() > MAX_CLIENT_BACKLOG) {
        state.clients.delete(client);
        client.close();
        continue;
      }
      client.send(fragment);
    }
  }

  setInterval(() => {
    const now = Date.now();
    for (const state of hubs.values()) {
      if (state.clients.size || state.waiting.size || warm.has(state.key)) state.lastAccess = now;
      else if (now - state.lastAccess > IDLE_MS) stop(state);
    }
  }, 5000).unref();

  /** Liga um espectador (HTTP ou WebSocket) ao stream; `onGone` registra a desconexão. */
  function attach(channel, quality, client, onGone) {
    const state = hubs.get(key(channel, quality)) ?? start(channel, quality);
    state.lastAccess = Date.now();
    onGone(() => {
      state.clients.delete(client);
      state.waiting.delete(client);
    });
    if (state.init) {
      sendHeadersAndInit(state, client);
      return;
    }
    state.waiting.add(client);
    setTimeout(() => {
      // DVR não respondeu a tempo.
      if (state.waiting.has(client)) {
        state.waiting.delete(client);
        client.fail(state.error || 'Aguardando stream do DVR');
      }
    }, 12000);
  }

  return {
    /** GET /live/{canal}/{sd|hd}.mp4 — resposta HTTP contínua (conta no limite de 6 conexões do navegador). */
    attachHttp(channel, quality, request, response) {
      const client = {
        start: ({ codec, key: streamKey }) => response.writeHead(200, {
          'Content-Type': 'video/mp4', 'Cache-Control': 'no-store', 'X-Codec': codec, 'X-Stream-Key': streamKey,
        }),
        send: (buffer) => response.write(buffer),
        backlog: () => response.writableLength,
        close: () => response.destroy(),
        fail: (message) => {
          response.writeHead(503, { 'Content-Type': 'application/json' });
          response.end(JSON.stringify({ error: message }));
        },
      };
      attach(channel, quality, client, (gone) => {
        request.on('close', gone);
        response.on('error', gone);
      });
    },
    /** ws://…/live/{canal}/{sd|hd} — usado pelo app: não esbarra no limite de 6 conexões HTTP. */
    attachSocket(channel, quality, socket) {
      const client = {
        start: (meta) => socket.send(JSON.stringify({ type: 'start', ...meta })),
        send: (buffer) => socket.send(buffer, { binary: true }),
        backlog: () => socket.bufferedAmount,
        close: () => socket.terminate(),
        // Motivo de fechamento do WebSocket: máx. 123 bytes (acentos ocupam 2).
        fail: (message) => socket.close(1011, message.slice(0, 55)),
      };
      attach(channel, quality, client, (gone) => {
        socket.on('close', gone);
        socket.on('error', gone);
      });
    },
    /** Horário real do instante 0 de cada stream ativo, para o app sincronizar caixas. */
    clocks() {
      const result = {};
      for (const state of hubs.values()) if (state.offsetMs !== null) result[state.key] = Math.round(state.offsetMs);
      return result;
    },
    channelStatus(channel) {
      const states = ['sd', 'hd'].map((quality) => hubs.get(key(channel, quality))).filter(Boolean);
      if (states.some((state) => Date.now() - state.lastFrameAt < 5000)) return { status: 'online', error: '' };
      const failing = states.find((state) => state.error) ?? failures.get(key(channel, 'sd'));
      return failing ? { status: 'error', error: failing.error } : null;
    },
    /** Mantém o SD destas câmeras sempre conectado: a imagem abre na hora no app. */
    keepWarm(channels) {
      warm.clear();
      failures.clear();
      for (const channel of channels) {
        const k = key(channel, 'sd');
        warm.add(k);
        if (!hubs.has(k)) start(channel, 'sd');
      }
    },
    stopAll() {
      warm.clear();
      for (const state of [...hubs.values()]) stop(state);
    },
  };
}
