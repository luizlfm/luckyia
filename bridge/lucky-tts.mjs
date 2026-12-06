// Voz do LUCKY: Piper (vozes neurais pt-BR, offline) + efeitos com FFmpeg, todos ajustáveis.
// Cada voz fica carregada num processo Piper (--json-input): ~0,2 s por frase.
// As configurações ficam em %APPDATA%\LUCKY\voz.json (mesma voz em qualquer aparelho)
// e o áudio gerado vai para um cache (frases repetidas saem na hora).
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const PIPER = path.join(here, 'tts', 'piper', 'piper.exe');
const VOICES_DIR = path.join(here, 'tts', 'voices');
const CACHE_DIR = path.join(tmpdir(), 'lucky-tts');
const MAX_TEXT = 400;
const MAX_CACHE_FILES = 400;

export const VOICES = {
  faber: { file: 'pt_BR-faber-medium.onnx', label: 'Faber', description: 'Masculina, clara' },
  cadu: { file: 'pt_BR-cadu-medium.onnx', label: 'Cadu', description: 'Masculina, jovem' },
  jeff: { file: 'pt_BR-jeff-medium.onnx', label: 'Jeff', description: 'Masculina, grave' },
  edresson: { file: 'pt_BR-edresson-low.onnx', label: 'Edresson', description: 'Masculina, simples' },
};

/** Faixa de cada ajuste: [mín, máx, padrão]. */
export const RANGES = {
  pitch: [-12, 12, 0], // semitons
  speed: [0.6, 1.6, 1], // ×
  volume: [50, 200, 100], // %
  robot: [0, 100, 0], // robotização (voz sintetizada, tom fixo)
  metal: [0, 100, 0], // metálico (flanger)
  crush: [0, 100, 0], // digital / 8 bits
  echo: [0, 100, 0], // eco
  radio: [0, 100, 0], // rádio / walkie-talkie
  bass: [-12, 12, 0], // graves (dB)
  treble: [-12, 12, 0], // agudos (dB)
};

export const PRESETS = {
  lucky: { label: 'Robô LUCKY', voice: 'faber', pitch: 0, speed: 0.8, volume: 170, robot: 45, metal: 15, crush: 0, echo: 25, radio: 10, bass: 0, treble: 2 },
  classico: { label: 'Robô clássico', voice: 'faber', pitch: 0, speed: 0.95, volume: 160, robot: 100, metal: 30, crush: 0, echo: 40, radio: 25, bass: -2, treble: 0 },
  androide: { label: 'Androide', voice: 'jeff', pitch: -2, speed: 1.08, volume: 130, robot: 30, metal: 45, crush: 0, echo: 45, radio: 0, bass: 3, treble: 0 },
  computador: { label: 'Computador antigo', voice: 'cadu', pitch: 0, speed: 1, volume: 140, robot: 50, metal: 0, crush: 75, echo: 10, radio: 30, bass: 0, treble: 0 },
  radio: { label: 'Rádio / walkie-talkie', voice: 'cadu', pitch: 0, speed: 1.05, volume: 150, robot: 0, metal: 0, crush: 20, echo: 0, radio: 90, bass: -6, treble: 4 },
  gigante: { label: 'Gigante', voice: 'jeff', pitch: -7, speed: 0.92, volume: 150, robot: 25, metal: 10, crush: 0, echo: 55, radio: 0, bass: 8, treble: -3 },
  mini: { label: 'Mini robô', voice: 'cadu', pitch: 6, speed: 1.12, volume: 130, robot: 45, metal: 20, crush: 15, echo: 10, radio: 0, bass: -4, treble: 3 },
  natural: { label: 'Natural', voice: 'faber', pitch: 0, speed: 1, volume: 100, robot: 0, metal: 0, crush: 0, echo: 0, radio: 0, bass: 0, treble: 0 },
};

const clamp = (value, [min, max, fallback]) => {
  const number = Number(value);
  return Number.isFinite(number) ? Math.min(max, Math.max(min, number)) : fallback;
};

/** Valida e completa uma configuração (nunca deixa texto livre chegar ao FFmpeg). */
export function sanitizeVoice(input = {}) {
  if (input?.preset === 'auron') input = { ...input, preset: 'lucky' }; // nome antigo do preset
  const base = PRESETS[input.preset] ?? {};
  const merged = { ...PRESETS.lucky, ...base, ...input };
  // Como a voz deve pronunciar "LUCKY" (o Piper lê "aurôn"; "Áuron" força a sílaba forte no começo).
  // Pronúncias do nome antigo ("Áuron", "Lucky"…) passam para o nome novo.
  let nameSay = String(input.nameSay ?? 'Lúqui').replace(/[^A-Za-zÀ-ÿ' -]/g, '').trim().slice(0, 24) || 'Lúqui';
  if (/^(áu|au|aurô|ôron|oron|ká|kai|kái|kí|ky|cá|cai)/i.test(nameSay)) nameSay = 'Lúqui';
  const settings = { voice: VOICES[merged.voice] ? merged.voice : 'faber', chime: merged.chime !== false, nameSay, preset: PRESETS[input.preset] ? input.preset : (input.preset === 'custom' ? 'custom' : undefined) };
  for (const [key, range] of Object.entries(RANGES)) settings[key] = clamp(merged[key], range);
  return settings;
}

const fmt = (value) => Number(value.toFixed(4)).toString();

/** Monta o filtro do FFmpeg a partir dos números validados. */
function buildFilter(s) {
  const chain = [];
  // Tom (sem mudar a velocidade) e velocidade (sem mudar o tom).
  const ratio = 2 ** (s.pitch / 12);
  let tempo = s.speed;
  if (s.pitch !== 0) {
    chain.push(`asetrate=${Math.round(22050 * ratio)}`, 'aresample=22050');
    tempo /= ratio;
  }
  // atempo aceita 0,5–2: divide em etapas quando precisa.
  while (tempo > 2) { chain.push('atempo=2'); tempo /= 2; }
  while (tempo < 0.5) { chain.push('atempo=0.5'); tempo /= 0.5; }
  if (Math.abs(tempo - 1) > 0.001) chain.push(`atempo=${fmt(tempo)}`);
  const pre = chain.length ? `${chain.join(',')},` : '';

  // Robotização: fase zerada (voz sintetizada, monótona) misturada com a voz original.
  const robot = s.robot / 100;
  let graph;
  if (robot > 0) {
    const robotFx = "afftfilt=real='hypot(re,im)*cos(0)':imag='hypot(re,im)*sin(0)':win_size=512:overlap=0.75";
    graph = `[0:a]${pre}asplit=2[a][b];[a]${robotFx},volume=${fmt(robot * 1.1)}[r];[b]volume=${fmt(1 - robot * 0.85)}[o];[r][o]amix=inputs=2:normalize=0`;
  } else {
    graph = `[0:a]${pre}anull`;
  }
  const post = [];
  if (s.metal > 0) post.push(`flanger=delay=1:depth=${fmt(1 + (s.metal / 100) * 6)}:regen=${Math.round((s.metal / 100) * 85)}:speed=0.35:width=80`);
  if (s.crush > 0) {
    const c = s.crush / 100;
    post.push(`acrusher=bits=${fmt(16 - c * 12)}:samples=${Math.round(1 + c * 9)}:mix=${fmt(0.3 + c * 0.7)}:mode=log`);
  }
  if (s.radio > 0) {
    const r = s.radio / 100;
    post.push(`highpass=f=${Math.round(80 + r * 420)}`, `lowpass=f=${Math.round(9000 - r * 5800)}`);
  } else {
    post.push('highpass=f=70');
  }
  if (s.bass !== 0) post.push(`bass=g=${fmt(s.bass)}`);
  if (s.treble !== 0) post.push(`treble=g=${fmt(s.treble)}`);
  if (s.echo > 0) {
    const e = s.echo / 100;
    post.push(`aecho=0.85:0.7:${Math.round(25 + e * 60)}|${Math.round(60 + e * 140)}:${fmt(e * 0.45)}|${fmt(e * 0.25)}`);
  }
  post.push('acompressor=threshold=0.25:ratio=3:attack=5:release=80', `volume=${fmt(s.volume / 100)}`, 'alimiter=limit=0.95');
  return `${graph},${post.join(',')}`;
}

export function createTts({ ffmpeg, dataDir }) {
  const settingsFile = path.join(dataDir, 'voz.json');
  const available = existsSync(PIPER) && Object.values(VOICES).some((voice) => existsSync(path.join(VOICES_DIR, voice.file)));
  const processes = new Map(); // voz → { child, buffer, waiting[] }
  let chain = Promise.resolve();
  let settings = sanitizeVoice({ preset: 'lucky' });
  try {
    if (existsSync(settingsFile)) settings = sanitizeVoice(JSON.parse(readFileSync(settingsFile, 'utf8')));
  } catch { /* usa o padrão */ }
  mkdirSync(CACHE_DIR, { recursive: true });

  // ---------- Dicionário de pronúncia: escreve X, fala Y ----------
  // Palavras em inglês e siglas que a voz brasileira costuma falar errado.
  const DEFAULT_SAY = {
    'Smart Life': 'Ismárti Láife', 'Wi-Fi': 'uai fai', 'WiFi': 'uai fai', 'online': 'onláine', 'offline': 'ófi láine',
    'DVR': 'dê vê érre', 'USB': 'u ésse bê', 'LED': 'léd', 'RFID': 'érre éfe i dê', 'ESP32': 'é ésse pê trinta e dois',
    'ESP': 'é ésse pê', 'IA': 'i á', 'app': 'épi', 'ok': 'oquêi', 'hall': 'ról', 'spot': 'ispóti', 'Tuya': 'Túia',
    'Google': 'Gúgou', 'YouTube': 'Iutúbi', 'email': 'imêiou', 'e-mail': 'imêiou', 'Chrome': 'Crôume',
    'Smart': 'Ismárti', 'Switch': 'Suítch', 'timer': 'táimer', 'gourmet': 'gurmê', 'home': 'rôume', 'PC': 'pê cê',
  };
  const sayFile = path.join(dataDir, 'pronuncia.json');
  let custom = {};
  try { if (existsSync(sayFile)) custom = JSON.parse(readFileSync(sayFile, 'utf8')).words ?? {}; } catch { custom = {}; }
  const escapeRe = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  let sayRules = [];
  function buildRules() {
    const all = { ...DEFAULT_SAY, ...custom };
    // palavra/sigla só inteira; símbolo ("%", "°C") vale colado no número e vira palavra separada
    const wordy = (w) => /^[\p{L}\d]/u.test(w) && /[\p{L}\d]$/u.test(w);
    sayRules = Object.entries(all).filter(([word, say]) => word && say)
      .sort((a, b) => b[0].length - a[0].length)
      .map(([word, say]) => [
        new RegExp(`${/^[\p{L}\d]/u.test(word) ? '(^|[^\\p{L}\\d])' : '()'}${escapeRe(word)}${/[\p{L}\d]$/u.test(word) ? '(?=$|[^\\p{L}\\d])' : ''}`, 'giu'),
        wordy(word) ? say : ` ${say} `,
      ]);
  }
  buildRules();
  const pronounce = (text) => sayRules.reduce((out, [pattern, say]) => out.replace(pattern, (_, before) => `${before}${say}`), text).replace(/ +([.,!?;:])/g, '$1');

  function piperFor(voice) {
    const current = processes.get(voice);
    if (current && current.child.exitCode === null) return current;
    const model = path.join(VOICES_DIR, VOICES[voice].file);
    const state = { child: spawn(PIPER, ['--model', model, '--json-input'], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] }), buffer: '', waiting: [] };
    state.child.stdout.setEncoding('utf8');
    state.child.stdout.on('data', (chunk) => {
      state.buffer += chunk;
      let index;
      while ((index = state.buffer.indexOf('\n')) >= 0) {
        const line = state.buffer.slice(0, index).trim();
        state.buffer = state.buffer.slice(index + 1);
        if (line) state.waiting.shift()?.resolve(line);
      }
    });
    state.child.on('exit', () => {
      while (state.waiting.length) state.waiting.shift().reject(new Error('Piper encerrou'));
      processes.delete(voice);
    });
    processes.set(voice, state);
    return state;
  }

  function synthesizeRaw(voice, text, file) {
    return new Promise((resolve, reject) => {
      const state = piperFor(voice);
      const timer = setTimeout(() => reject(new Error('Piper não respondeu')), 15000);
      state.waiting.push({
        resolve: (value) => { clearTimeout(timer); resolve(value); },
        reject: (error) => { clearTimeout(timer); reject(error); },
      });
      state.child.stdin.write(`${JSON.stringify({ text, output_file: file })}\n`);
    });
  }

  function applyEffects(input, output, voiceSettings) {
    return new Promise((resolve, reject) => {
      const child = spawn(ffmpeg, ['-v', 'error', '-y', '-i', input, '-filter_complex', buildFilter(voiceSettings), '-ac', '1', '-ar', '22050', output], { windowsHide: true });
      child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error('Falha no efeito de voz'))));
      child.on('error', reject);
    });
  }

  function pruneCache() {
    try {
      const files = readdirSync(CACHE_DIR).map((name) => ({ name, time: statSync(path.join(CACHE_DIR, name)).mtimeMs }));
      if (files.length <= MAX_CACHE_FILES) return;
      files.sort((a, b) => a.time - b.time).slice(0, files.length - MAX_CACHE_FILES)
        .forEach((file) => rmSync(path.join(CACHE_DIR, file.name), { force: true }));
    } catch { /* cache é opcional */ }
  }

  return {
    available,
    catalog() {
      return {
        voices: Object.entries(VOICES).filter(([, voice]) => existsSync(path.join(VOICES_DIR, voice.file))).map(([id, voice]) => ({ id, label: voice.label, description: voice.description })),
        presets: Object.entries(PRESETS).map(([id, preset]) => ({ id, ...preset })),
        ranges: RANGES,
        settings,
      };
    },
    getSettings() {
      return settings;
    },
    saveSettings(input) {
      settings = sanitizeVoice(input);
      mkdirSync(dataDir, { recursive: true });
      writeFileSync(settingsFile, JSON.stringify(settings, null, 2));
      return settings;
    },
    /** Gera (ou reaproveita) o WAV. `override` = configuração de teste (prévia sem salvar). */
    speak(text, override) {
      const voiceSettings = override ? sanitizeVoice(override) : settings;
      const clean = pronounce(String(text)).replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, '')
        .replace(/\b(LUCKY|KYRO|LUCKY)\b/gi, voiceSettings.nameSay)
        // Palavra de chamada: escreve "Lucky", fala "Lúqui" (som de Luke).
        .replace(/\bLucky\b/gi, 'Lúqui')
        .replace(/\s+/g, ' ').trim().slice(0, MAX_TEXT);
      if (!clean) return Promise.reject(new Error('Texto vazio'));
      const filter = buildFilter(voiceSettings);
      const key = createHash('sha1').update(`${voiceSettings.voice}|${filter}|${clean}`).digest('hex').slice(0, 24);
      const finalFile = path.join(CACHE_DIR, `${key}.wav`);
      if (existsSync(finalFile)) return Promise.resolve(readFileSync(finalFile));
      const job = chain.then(async () => {
        if (existsSync(finalFile)) return readFileSync(finalFile);
        const rawFile = path.join(CACHE_DIR, `${key}.raw.wav`);
        await synthesizeRaw(voiceSettings.voice, clean, rawFile);
        await applyEffects(rawFile, finalFile, voiceSettings);
        rmSync(rawFile, { force: true });
        pruneCache();
        return readFileSync(finalFile);
      });
      chain = job.catch(() => undefined);
      return job;
    },
    /** Lista do dicionário (padrão + suas palavras). */
    pronunciations() {
      return { custom, defaults: DEFAULT_SAY };
    },
    /** Ensina como falar uma palavra; fala vazia = volta ao normal. */
    setPronunciation(word, say) {
      const key = String(word ?? '').trim().slice(0, 40);
      if (!key) throw new Error('Escreva a palavra');
      const value = String(say ?? '').trim().slice(0, 60);
      if (value) custom[key] = value; else delete custom[key];
      writeFileSync(sayFile, JSON.stringify({ words: custom }, null, 2));
      buildRules();
      return { custom, defaults: DEFAULT_SAY };
    },
    stop() {
      for (const state of processes.values()) state.child.kill();
    },
  };
}
