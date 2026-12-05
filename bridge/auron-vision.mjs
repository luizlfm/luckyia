// Análise de movimento do LUCKY: detecta pessoas e veículos nas câmeras do DVR,
// acompanha cada objeto entre quadros e conta (uma vez) só o que se move.
// Modelo: YOLOX-tiny (Apache 2.0, Megvii) rodando localmente via onnxruntime-node.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const MODEL_PATH = path.join(here, 'models', 'yolox_tiny.onnx');
const INPUT = 416;                 // entrada do modelo (quadrado)
const FRAME_W = 416;               // quadro analisado: 16:9, pixel quadrado
const FRAME_H = 234;
const FRAME_BYTES = FRAME_W * FRAME_H * 3;
const ANALYSIS_FPS = 4;
const STRIDES = [8, 16, 32];

/** Classes COCO de interesse → chave usada no app. */
export const CLASSES = {
  0: 'pessoa',
  1: 'bicicleta',
  2: 'carro',
  3: 'moto',
  5: 'onibus',
  7: 'caminhao',
  // Animais numa categoria só (gato, cachorro, cavalo, ovelha, boi).
  15: 'animal',
  16: 'animal',
  17: 'animal',
  18: 'animal',
  19: 'animal',
};
const MIN_SCORE = { pessoa: 0.42, bicicleta: 0.35, carro: 0.4, moto: 0.35, onibus: 0.4, caminhao: 0.4, animal: 0.35 };
const NMS_IOU = 0.45;

// Rastreamento / movimento
const MAX_MISSED = 6;              // quadros sem ver o objeto antes de esquecê-lo (~2 s)
const MOTION_WINDOW_MS = 2500;     // janela para medir deslocamento
const MIN_HITS = 3;                // detecções antes de poder contar

function iou(a, b) {
  const x1 = Math.max(a[0], b[0]);
  const y1 = Math.max(a[1], b[1]);
  const x2 = Math.min(a[0] + a[2], b[0] + b[2]);
  const y2 = Math.min(a[1] + a[3], b[1] + b[3]);
  const inter = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
  const union = a[2] * a[3] + b[2] * b[3] - inter;
  return union > 0 ? inter / union : 0;
}

/** Grade de ancoragem do YOLOX (o ONNX oficial sai sem decodificar). */
const GRID = (() => {
  const cells = [];
  for (const stride of STRIDES) {
    const size = INPUT / stride;
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) cells.push([x, y, stride]);
  }
  return cells;
})();

function toTensorData(rgb) {
  // YOLOX foi treinado em BGR, 0–255, letterbox no canto superior esquerdo com 114.
  const data = new Float32Array(3 * INPUT * INPUT).fill(114);
  const plane = INPUT * INPUT;
  for (let y = 0; y < FRAME_H; y++) {
    for (let x = 0; x < FRAME_W; x++) {
      const src = (y * FRAME_W + x) * 3;
      const dst = y * INPUT + x;
      data[dst] = rgb[src + 2];
      data[plane + dst] = rgb[src + 1];
      data[2 * plane + dst] = rgb[src];
    }
  }
  return data;
}

function decode(output) {
  const rows = GRID.length;
  const width = 85;
  const candidates = [];
  for (let i = 0; i < rows; i++) {
    const o = i * width;
    const objectness = output[o + 4];
    if (objectness < 0.25) continue;
    let best = -1;
    let bestScore = 0;
    for (const id in CLASSES) {
      const score = objectness * output[o + 5 + Number(id)];
      if (score > bestScore) { bestScore = score; best = Number(id); }
    }
    const kind = CLASSES[best];
    if (!kind || bestScore < MIN_SCORE[kind]) continue;
    const [gx, gy, stride] = GRID[i];
    const cx = (output[o] + gx) * stride;
    const cy = (output[o + 1] + gy) * stride;
    const w = Math.exp(output[o + 2]) * stride;
    const h = Math.exp(output[o + 3]) * stride;
    const box = [
      Math.max(0, (cx - w / 2) / FRAME_W),
      Math.max(0, (cy - h / 2) / FRAME_H),
      Math.min(1, w / FRAME_W),
      Math.min(1, h / FRAME_H),
    ];
    if (box[1] >= 1) continue; // caiu na faixa de preenchimento
    candidates.push({ kind, score: bestScore, box });
  }
  candidates.sort((a, b) => b.score - a.score);
  const kept = [];
  for (const candidate of candidates) {
    if (kept.every((other) => other.kind !== candidate.kind || iou(other.box, candidate.box) < NMS_IOU)) kept.push(candidate);
  }
  return kept;
}

// ---------- Rastreador simples (IoU + distância), um por câmera ----------

class Tracker {
  constructor(onCount) {
    this.tracks = [];
    this.nextId = 1;
    this.onCount = onCount;
  }

  update(detections, now) {
    const unmatched = new Set(detections.map((_, index) => index));
    const pairs = [];
    for (const track of this.tracks) {
      // Prevê onde o objeto deve estar agora (velocidade do último trecho):
      // essencial para moto/carro rápidos, que andam muito entre dois quadros.
      const elapsed = (now - track.lastSeen) / 1000;
      const predicted = [center(track.box)[0] + track.velocity[0] * elapsed, center(track.box)[1] + track.velocity[1] * elapsed];
      detections.forEach((detection, index) => {
        if (detection.kind !== track.kind && !(VEHICLES.has(detection.kind) && VEHICLES.has(track.kind))) return;
        const overlap = iou(track.box, detection.box);
        const c = center(detection.box);
        const distance = Math.hypot(predicted[0] - c[0], predicted[1] - c[1]);
        const size = Math.max(track.box[2], track.box[3], 0.06);
        // Sem velocidade conhecida (só 1 detecção), aceita um salto maior; depois a previsão aperta a busca.
        const reach = track.hits === 1 ? Math.max(size * 3, 0.3) : size * 1.5 + 0.04 * (track.missed + 1);
        if (overlap > 0.15 || distance < reach) pairs.push({ track, index, cost: overlap - distance });
      });
    }
    pairs.sort((a, b) => b.cost - a.cost);
    const usedTracks = new Set();
    for (const { track, index } of pairs) {
      if (usedTracks.has(track) || !unmatched.has(index)) continue;
      usedTracks.add(track);
      unmatched.delete(index);
      const detection = detections[index];
      const dt = Math.max(0.05, (now - track.lastSeen) / 1000);
      const before = center(track.box);
      const after = center(detection.box);
      const measured = [(after[0] - before[0]) / dt, (after[1] - before[1]) / dt];
      // Velocidade suavizada (evita saltos por caixa tremida).
      track.velocity = [track.velocity[0] * 0.4 + measured[0] * 0.6, track.velocity[1] * 0.4 + measured[1] * 0.6];
      track.box = detection.box;
      track.score = detection.score;
      // Mantém o tipo mais confiável (ex.: moto vs bicicleta oscilando).
      if (detection.kind !== track.kind && detection.score > track.kindScore) {
        track.kind = detection.kind;
        track.kindScore = detection.score;
      }
      track.hits++;
      track.missed = 0;
      track.lastSeen = now;
      track.history.push({ t: now, p: anchor(detection.box) });
    }
    for (const track of this.tracks) if (!usedTracks.has(track)) track.missed++;
    this.tracks = this.tracks.filter((track) => track.missed <= MAX_MISSED);
    for (const index of unmatched) {
      const detection = detections[index];
      this.tracks.push({
        id: this.nextId++, kind: detection.kind, kindScore: detection.score, box: detection.box, score: detection.score,
        velocity: [0, 0], lastSeen: now,
        hits: 1, missed: 0, moving: false, counted: false, history: [{ t: now, p: anchor(detection.box) }],
      });
    }

    for (const track of this.tracks) {
      track.history = track.history.filter((point) => now - point.t <= MOTION_WINDOW_MS * 2);
      const recent = track.history.filter((point) => now - point.t <= MOTION_WINDOW_MS);
      const first = recent[0]?.p;
      const last = recent[recent.length - 1]?.p;
      const moved = first && last ? Math.hypot(last[0] - first[0], last[1] - first[1]) : 0;
      // Limite proporcional ao tamanho: ignora a "tremida" da caixa de um carro parado.
      const threshold = Math.max(0.02, 0.3 * Math.sqrt(track.box[2] * track.box[3]));
      const speed = Math.hypot(track.velocity[0], track.velocity[1]);
      // Em movimento: deslocou na janela, ou está claramente veloz (passagem rápida).
      track.moving = (recent.length >= 2 && moved > threshold) || (track.hits >= 2 && speed > Math.max(0.08, threshold * 2));
      // Rápido sai da imagem em poucos quadros: conta com 2 confirmações.
      const neededHits = speed > 0.15 ? 2 : MIN_HITS;
      if (track.moving && !track.counted && track.hits >= neededHits) {
        track.counted = true;
        this.onCount(track.kind);
      }
    }
  }

  /** Todos os objetos vistos agora; `moving` diferencia parados de em movimento. */
  visible() {
    return this.tracks
      // Mantém a caixa até ~1 s depois da última detecção (objetos rápidos somem
      // entre quadros) e mostra já no 1º quadro quando a confiança é boa.
      // O app atrasa a exibição para casar com o vídeo; aqui só tolera 1 quadro perdido.
      .filter((track) => track.missed <= 1 && (track.moving || track.hits >= 2 || track.score >= 0.55))
      .map((track) => ({
        id: track.id,
        kind: track.kind,
        moving: track.moving,
        score: Number(track.score.toFixed(2)),
        box: track.box.map((value) => Number(value.toFixed(4))),
        // Rastro: pontos de apoio (base da caixa) dos últimos segundos — só para quem se move.
        trail: track.moving ? track.history.slice(-12).map((point) => [Number(point.p[0].toFixed(4)), Number(point.p[1].toFixed(4))]) : undefined,
      }));
  }

  reset() {
    this.tracks = [];
  }
}

const VEHICLES = new Set(['carro', 'moto', 'bicicleta', 'caminhao', 'onibus']);

function center(box) {
  return [box[0] + box[2] / 2, box[1] + box[3] / 2];
}

/** Ponto de apoio (base da caixa): mais estável que o centro para quem anda. */
function anchor(box) {
  return [box[0] + box[2] / 2, box[1] + box[3]];
}

// ---------- Contagem por hora, salva em disco ----------

function today(date = new Date()) {
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60000);
  return local.toISOString().slice(0, 10);
}

class CountStore {
  constructor(directory) {
    this.directory = directory;
    this.date = today();
    this.data = this.load(this.date);
    this.dirty = false;
    setInterval(() => this.flush(), 10000).unref();
  }

  file(date) {
    return path.join(this.directory, `${date}.json`);
  }

  load(date) {
    try {
      if (existsSync(this.file(date))) return JSON.parse(readFileSync(this.file(date), 'utf8'));
    } catch {}
    return { date, hours: {} };
  }

  add(channel, kind) {
    const now = new Date();
    if (today(now) !== this.date) {
      this.flush();
      this.date = today(now);
      this.data = this.load(this.date);
    }
    const hour = String(now.getHours()).padStart(2, '0');
    const bucket = (this.data.hours[hour] ??= {});
    const perChannel = (bucket[channel] ??= {});
    perChannel[kind] = (perChannel[kind] || 0) + 1;
    this.dirty = true;
  }

  totals(channel) {
    const sum = {};
    for (const bucket of Object.values(this.data.hours)) {
      for (const [ch, kinds] of Object.entries(bucket)) {
        if (channel !== undefined && Number(ch) !== channel) continue;
        for (const [kind, value] of Object.entries(kinds)) sum[kind] = (sum[kind] || 0) + value;
      }
    }
    return sum;
  }

  read(date) {
    if (!date || date === this.date) return this.data;
    return this.load(date);
  }

  /** Zera o dia inteiro, ou só uma câmera. */
  reset(channel) {
    if (channel === undefined) {
      this.data = { date: this.date, hours: {} };
    } else {
      for (const bucket of Object.values(this.data.hours)) delete bucket[channel];
    }
    this.dirty = true;
    this.flush();
  }

  flush() {
    if (!this.dirty) return;
    try {
      mkdirSync(this.directory, { recursive: true });
      writeFileSync(this.file(this.date), JSON.stringify(this.data));
      this.dirty = false;
    } catch (error) {
      console.warn('Não foi possível salvar a contagem:', error.message);
    }
  }
}

// Exposto para diagnóstico/testes.
export { decode, toTensorData, MODEL_PATH, INPUT, FRAME_W, FRAME_H };

// ---------- Serviço ----------

const ARDUINO_URL = process.env.AURON_ARDUINO_URL || 'http://127.0.0.1:8765';

/** Duração aproximada de cada som do firmware (ms), para encadear repetições. */
const SOUND_MS = [340, 1900, 650, 870, 640, 640, 1350, 550, 1760, 800];

const DEFAULT_ALERTS = {
  enabled: false,
  channels: [],                       // câmeras que disparam o som
  kinds: ['pessoa', 'carro', 'bicicleta', 'moto', 'caminhao', 'onibus'],
  cooldownSec: 15,                    // intervalo mínimo entre alertas da mesma câmera
  beeps: 2,                           // quantas vezes o som se repete
  sound: 0,                           // som padrão (0–9, ver firmware playAlertSound)
  channelSounds: {},                  // som próprio por câmera: { canal: 0–9 }
  schedule: { mode: 'always', start: '22:00', end: '06:00' },
};

function minutesOf(text) {
  const [h, m] = String(text).split(':').map(Number);
  return Number.isInteger(h) && Number.isInteger(m) && h >= 0 && h < 24 && m >= 0 && m < 60 ? h * 60 + m : null;
}

function withinSchedule(schedule, date = new Date()) {
  if (schedule.mode !== 'window') return true;
  const start = minutesOf(schedule.start);
  const end = minutesOf(schedule.end);
  if (start === null || end === null || start === end) return true;
  const now = date.getHours() * 60 + date.getMinutes();
  return start < end ? now >= start && now < end : now >= start || now < end; // janela que cruza a meia-noite
}

function isSound(value) {
  return Number.isInteger(value) && value >= 0 && value <= 9;
}

function sanitizeAlerts(input, current) {
  const next = { ...current, schedule: { ...current.schedule } };
  if (typeof input.enabled === 'boolean') next.enabled = input.enabled;
  if (Array.isArray(input.channels)) next.channels = [...new Set(input.channels.filter((v) => Number.isInteger(v) && v >= 1 && v <= 999))];
  if (Array.isArray(input.kinds)) next.kinds = input.kinds.filter((v) => Object.values(CLASSES).includes(v));
  if ([5, 10, 15, 30, 60, 120, 300].includes(input.cooldownSec)) next.cooldownSec = input.cooldownSec;
  if ([1, 2, 3, 5].includes(input.beeps)) next.beeps = input.beeps;
  if (isSound(input.sound)) next.sound = input.sound;
  if (input.channelSounds && typeof input.channelSounds === 'object') {
    next.channelSounds = Object.fromEntries(
      Object.entries(input.channelSounds).filter(([channel, sound]) => /^\d{1,3}$/.test(channel) && isSound(sound)),
    );
  }
  if (input.schedule && typeof input.schedule === 'object') {
    if (['always', 'window'].includes(input.schedule.mode)) next.schedule.mode = input.schedule.mode;
    if (minutesOf(input.schedule.start) !== null) next.schedule.start = input.schedule.start;
    if (minutesOf(input.schedule.end) !== null) next.schedule.end = input.schedule.end;
  }
  return next;
}

export function createVision({ ffmpeg, dataDir, rtspUrl }) {
  const settingsFile = path.join(dataDir, 'analise.json');
  const counts = new CountStore(path.join(dataDir, 'contagem'));
  const channels = new Map();   // canal → { process, frame, frameAt, tracker, status, error, retryTimer }
  let session;
  let ort;
  let available = existsSync(MODEL_PATH);
  let loadError = available ? '' : 'Modelo não encontrado em bridge/models/yolox_tiny.onnx';
  let settings = { enabled: false, disabledChannels: [], alerts: { ...DEFAULT_ALERTS } };
  const lastAlertAt = new Map();      // canal → timestamp
  const recentAlerts = [];            // [{ at, channel, kind, sent, error }]
  let arduino = { online: false, checkedAt: 0, error: '' };
  let beeping = Promise.resolve();

  async function arduinoCommand(name) {
    const response = await fetch(`${ARDUINO_URL}/command?name=${name}`, { signal: AbortSignal.timeout(2500) });
    if (!response.ok) throw new Error(`Arduino respondeu ${response.status}`);
  }

  async function checkArduino() {
    try {
      const response = await fetch(`${ARDUINO_URL}/health`, { signal: AbortSignal.timeout(2000) });
      arduino = { online: response.ok, checkedAt: Date.now(), error: response.ok ? '' : `HTTP ${response.status}` };
    } catch {
      arduino = { online: false, checkedAt: Date.now(), error: 'Ponte do Arduino (porta 8765) não responde' };
    }
  }
  setInterval(checkArduino, 10000).unref();
  void checkArduino();

  /** Toca o som N vezes em sequência (fila única para não embaralhar comandos). */
  function soundAlarm(times, sound) {
    const run = beeping.catch(() => undefined).then(async () => {
      for (let i = 0; i < times; i++) {
        await arduinoCommand(`som${sound}`);
        // O Arduino toca de forma bloqueante; espera o som acabar antes do próximo.
        await new Promise((resolve) => setTimeout(resolve, SOUND_MS[sound] + 250));
      }
    });
    beeping = run.catch(() => undefined);
    return run;
  }

  function onMovement(channel, kind) {
    counts.add(channel, kind);
    const alerts = settings.alerts;
    if (!alerts.enabled || !alerts.channels.includes(channel) || !alerts.kinds.includes(kind)) return;
    if (!withinSchedule(alerts.schedule)) return;
    const now = Date.now();
    if (now - (lastAlertAt.get(channel) || 0) < alerts.cooldownSec * 1000) return;
    lastAlertAt.set(channel, now);
    const entry = { at: now, channel, kind, sent: false, error: '' };
    recentAlerts.unshift(entry);
    recentAlerts.length = Math.min(recentAlerts.length, 30);
    const sound = alerts.channelSounds[channel] ?? alerts.sound;
    entry.sound = sound;
    soundAlarm(alerts.beeps, sound)
      .then(() => { entry.sent = true; })
      .catch((error) => {
        entry.error = error.name === 'TimeoutError' ? 'Arduino não respondeu' : 'Ponte do Arduino offline';
      });
  }
  let channelList = new Set();
  let running = false;
  let stats = { inferenceMs: 0, analyzedPerSecond: 0 };
  let analyzedInWindow = 0;

  try {
    if (existsSync(settingsFile)) {
      const stored = JSON.parse(readFileSync(settingsFile, 'utf8'));
      settings = { ...settings, ...stored, alerts: sanitizeAlerts(stored.alerts ?? {}, DEFAULT_ALERTS) };
    }
  } catch {}

  setInterval(() => {
    stats.analyzedPerSecond = Number((analyzedInWindow / 5).toFixed(1));
    analyzedInWindow = 0;
  }, 5000).unref();

  async function ensureSession() {
    if (session || !available) return session;
    try {
      ort = (await import('onnxruntime-node')).default;
      session = await ort.InferenceSession.create(MODEL_PATH, { intraOpNumThreads: 4, graphOptimizationLevel: 'all' });
    } catch (error) {
      available = false;
      loadError = `Falha ao carregar o modelo: ${error.message}`;
    }
    return session;
  }

  function saveSettings() {
    try {
      mkdirSync(dataDir, { recursive: true });
      writeFileSync(settingsFile, JSON.stringify(settings, null, 2));
    } catch {}
  }

  function startChannel(channel) {
    const state = channels.get(channel) ?? { tracker: new Tracker((kind) => onMovement(channel, kind)), status: 'starting', error: '' };
    channels.set(channel, state);
    clearTimeout(state.retryTimer);
    state.retryTimer = undefined;
    state.status = 'starting';
    let pending = Buffer.alloc(0);
    const child = spawn(ffmpeg, [
      '-hide_banner', '-loglevel', 'error', '-threads', '1',
      '-rtsp_transport', 'tcp',
      // Baixo atraso: sem pré-análise/buffer, o horário de cada quadro analisado
      // corresponde ao momento real — igual ao vídeo ao vivo, para a caixa casar.
      '-fflags', 'nobuffer', '-flags', 'low_delay', '-probesize', '32768', '-analyzeduration', '0',
      '-i', rtspUrl(channel, 'sd'),
      '-an', '-vf', `fps=${ANALYSIS_FPS},scale=${FRAME_W}:${FRAME_H},setsar=1`,
      '-pix_fmt', 'rgb24', '-f', 'rawvideo', 'pipe:1',
    ], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    state.process = child;
    child.stdout.on('data', (chunk) => {
      pending = pending.length ? Buffer.concat([pending, chunk]) : chunk;
      while (pending.length >= FRAME_BYTES) {
        state.frame = pending.subarray(0, FRAME_BYTES);
        state.frameAt = Date.now();
        state.status = 'online';
        state.error = '';
        pending = pending.subarray(FRAME_BYTES);
      }
    });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (text) => {
      if (/401|unauthorized/i.test(text)) state.error = 'Autenticação recusada pelo DVR';
      else if (/timed out|refused|no route/i.test(text)) state.error = 'DVR sem resposta';
    });
    child.on('exit', () => {
      if (state.process !== child) return;
      state.process = undefined;
      state.frame = undefined;
      state.tracker.reset();
      if (!running || !isChannelEnabled(channel)) return;
      state.status = 'error';
      state.error ||= 'Stream encerrado';
      // Canal sem câmera: tenta de novo com calma.
      state.retryTimer = setTimeout(() => running && isChannelEnabled(channel) && startChannel(channel), 15000);
    });
  }

  function stopChannel(channel) {
    const state = channels.get(channel);
    if (!state) return;
    clearTimeout(state.retryTimer);
    state.retryTimer = undefined;
    const child = state.process;
    state.process = undefined;
    child?.kill();
    state.frame = undefined;
    state.status = 'off';
    state.tracker.reset();
  }

  /** Câmeras com alerta são analisadas mesmo com a detecção desligada na tela. */
  function alertsActive() {
    return settings.alerts.enabled && settings.alerts.channels.length > 0;
  }

  function isChannelEnabled(channel) {
    if (!channelList.has(channel) || settings.disabledChannels.includes(channel)) return false;
    return settings.enabled || (alertsActive() && settings.alerts.channels.includes(channel));
  }

  function sync() {
    running = (settings.enabled || alertsActive()) && channelList.size > 0 && available;
    for (const channel of new Set([...channelList, ...channels.keys()])) {
      const state = channels.get(channel);
      if (running && isChannelEnabled(channel)) {
        if (!state?.process && !state?.retryTimer) startChannel(channel);
      } else if (state) {
        stopChannel(channel);
      }
    }
    if (running) void loop();
  }

  let looping = false;
  async function loop() {
    if (looping) return;
    looping = true;
    try {
      if (!await ensureSession()) return;
      while (running) {
        // Pega o quadro mais antigo ainda não analisado (rodízio justo entre câmeras).
        let next;
        for (const [channel, state] of channels) {
          if (!state.frame || state.analyzedAt === state.frameAt) continue;
          if (!next || state.frameAt < next.state.frameAt) next = { channel, state };
        }
        if (!next) {
          await new Promise((resolve) => setTimeout(resolve, 40));
          continue;
        }
        const { state } = next;
        const frameAt = state.frameAt;
        const tensor = new ort.Tensor('float32', toTensorData(state.frame), [1, 3, INPUT, INPUT]);
        const started = performance.now();
        const result = await session.run({ [session.inputNames[0]]: tensor });
        stats.inferenceMs = Number((performance.now() - started).toFixed(1));
        analyzedInWindow++;
        state.analyzedAt = frameAt;
        state.tracker.update(decode(result[session.outputNames[0]].data), frameAt);
        state.objects = state.tracker.visible();
      }
    } catch (error) {
      loadError = `Erro na análise: ${error.message}`;
    } finally {
      looping = false;
    }
  }

  return {
    /** Lista de câmeras (números globais de todos os locais) a analisar. */
    configure(list) {
      channelList = new Set(list);
      for (const channel of [...channels.keys()]) stopChannel(channel);
      sync();
    },
    disconnect() {
      channelList = new Set();
      sync();
    },
    setSettings(input) {
      if (typeof input.enabled === 'boolean') settings.enabled = input.enabled;
      if (Array.isArray(input.disabledChannels)) {
        settings.disabledChannels = input.disabledChannels.filter((value) => Number.isInteger(value) && value >= 1 && value <= 999);
      }
      if (input.alerts && typeof input.alerts === 'object') settings.alerts = sanitizeAlerts(input.alerts, settings.alerts);
      saveSettings();
      sync();
    },
    status() {
      const perChannel = {};
      for (const channel of channelList) {
        const state = channels.get(channel);
        const objects = state?.status === 'online' && Date.now() - (state.frameAt || 0) < 3000 ? state.objects ?? [] : [];
        const moving = {};
        const present = {};
        for (const object of objects) {
          present[object.kind] = (present[object.kind] || 0) + 1;
          if (object.moving) moving[object.kind] = (moving[object.kind] || 0) + 1;
        }
        perChannel[channel] = {
          enabled: isChannelEnabled(channel),
          status: isChannelEnabled(channel) ? state?.status ?? 'starting' : 'off',
          error: state?.error || '',
          // Horário (relógio deste PC) do quadro analisado: o app casa com o horário do vídeo.
          at: state?.analyzedAt ?? 0,
          objects,
          moving,
          present,
          today: counts.totals(channel),
        };
      }
      return {
        enabled: settings.enabled,
        available,
        error: loadError,
        disabledChannels: settings.disabledChannels,
        model: 'YOLOX-tiny',
        fps: ANALYSIS_FPS,
        serverNow: Date.now(),
        ...stats,
        today: counts.totals(),
        channels: perChannel,
        alerts: {
          ...settings.alerts,
          active: alertsActive() && withinSchedule(settings.alerts.schedule),
          arduinoOnline: arduino.online,
          arduinoError: arduino.error,
          recent: recentAlerts.slice(0, 12),
        },
      };
    },
    /** Sem `sound`: toca o alerta como configurado. Com `sound`: pré-escuta 1 vez. */
    async testAlert(sound) {
      if (isSound(sound)) await soundAlarm(1, sound);
      else await soundAlarm(settings.alerts.beeps, settings.alerts.sound);
      await checkArduino();
    },
    counts(date) {
      return counts.read(date);
    },
    resetCounts(channel) {
      counts.reset(channel);
    },
    stop() {
      running = false;
      counts.flush();
      for (const channel of [...channels.keys()]) stopChannel(channel);
    },
  };
}
