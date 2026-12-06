// Voz do LUCKY gerada no próprio aparelho (versão online, sem PC):
// Piper (mesmos modelos pt-BR do PC) via WebAssembly + os mesmos efeitos do FFmpeg refeitos em JS/Web Audio.
import type { VoiceSettings } from './lucky-voice-settings.component';

const PHONEMIZE_JS = 'assets/piper/piper-DeOu3H9E.js';
const PHONEMIZE_WASM = 'https://cdn.jsdelivr.net/npm/@diffusionstudio/piper-wasm@1.0.0/build/piper_phonemize';
const ORT_WASM = 'https://cdnjs.cloudflare.com/ajax/libs/onnxruntime-web/1.18.0/';
const CACHE = 'lucky-voice-v1';
const MAX_TEXT = 400;

export const VOICE_MODELS: Record<string, string> = {
  faber: 'pt_BR-faber-medium',
  cadu: 'pt_BR-cadu-medium',
  jeff: 'pt_BR-jeff-medium',
  edresson: 'pt_BR-edresson-low',
};

interface VoiceConfig { espeak: { voice: string }; audio: { sample_rate: number }; inference: { noise_scale: number; length_scale: number; noise_w: number }; speaker_id_map?: Record<string, number> }
interface LoadedVoice { session: any; config: VoiceConfig }
export type VoiceProgress = (loaded: number, total: number) => void;

const asset = (path: string) => new URL(path, document.baseURI).href;

/**
 * Arquivo da voz. No app instalado (APK) vem junto (funciona sem internet). No site, vem do
 * repositório oficial das vozes Piper no Hugging Face (arquivos idênticos; o site não hospeda
 * arquivos de 60 MB).
 */
const PIPER_HF = 'https://huggingface.co/rhasspy/piper-voices/resolve/main/pt/pt_BR';
const isNativeApp = () => !!(window as unknown as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor?.isNativePlatform?.();
function voiceUrl(file: string): string {
  if (isNativeApp()) return asset(`voices/${file}`);
  const [, name, quality] = /^pt_BR-([a-z]+)-([a-z]+)\./.exec(file) ?? [];
  return name ? `${PIPER_HF}/${name}/${quality}/${file}` : asset(`voices/${file}`);
}
const dynamicImport = new Function('url', 'return import(url)') as (url: string) => Promise<any>;

let ortPromise: Promise<any> | null = null;
let phonemizerPromise: Promise<any> | null = null;
const voices = new Map<string, Promise<LoadedVoice>>();

function ort(): Promise<any> {
  ortPromise ??= import('onnxruntime-web').then((mod: any) => {
    const lib = mod.default ?? mod;
    lib.env.wasm.wasmPaths = ORT_WASM;
    lib.env.wasm.numThreads = 1;
    return lib;
  });
  return ortPromise;
}

/** Baixa (uma vez) e guarda no aparelho. */
async function cachedFetch(url: string, onProgress?: VoiceProgress): Promise<Response> {
  const cache = 'caches' in window ? await caches.open(CACHE).catch(() => null) : null;
  const hit = await cache?.match(url);
  if (hit) return hit;
  // sem "referer": o Hugging Face recusa (404) pedidos vindos de endereços *.workers.dev
  const response = await fetch(url, { referrerPolicy: 'no-referrer' });
  if (!response.ok) throw new Error(`Falha ao baixar a voz (${response.status})`);
  const total = Number(response.headers.get('content-length') || 0);
  const reader = response.body?.getReader();
  const parts: Uint8Array[] = [];
  let loaded = 0;
  while (reader) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value);
    loaded += value.length;
    onProgress?.(loaded, total);
  }
  const blob = new Blob(parts as BlobPart[], { type: response.headers.get('content-type') || 'application/octet-stream' });
  const copy = new Response(blob, { headers: { 'content-type': blob.type } });
  await cache?.put(url, copy.clone()).catch(() => undefined);
  return copy;
}

export function isVoiceCached(voice: string): Promise<boolean> {
  const model = VOICE_MODELS[voice] ?? VOICE_MODELS['cadu'];
  if (!('caches' in window)) return Promise.resolve(false);
  return caches.open(CACHE).then((cache) => cache.match(voiceUrl(`${model}.onnx`))).then(Boolean).catch(() => false);
}

/** Carrega o modelo (baixa na 1ª vez) e prepara o motor. */
export function loadVoice(voice: string, onProgress?: VoiceProgress): Promise<LoadedVoice> {
  const model = VOICE_MODELS[voice] ?? VOICE_MODELS['cadu'];
  let job = voices.get(model);
  if (!job) {
    job = (async () => {
      const lib = await ort();
      const config = await (await cachedFetch(voiceUrl(`${model}.onnx.json`))).json() as VoiceConfig;
      const bytes = await (await cachedFetch(voiceUrl(`${model}.onnx`), onProgress)).arrayBuffer();
      const session = await lib.InferenceSession.create(bytes);
      return { session, config };
    })();
    job.catch(() => voices.delete(model));
    voices.set(model, job);
  }
  return job;
}

async function phonemes(text: string, espeakVoice: string): Promise<number[]> {
  phonemizerPromise ??= dynamicImport(asset(PHONEMIZE_JS));
  const { createPiperPhonemize } = await phonemizerPromise;
  return new Promise<number[]>((resolve, reject) => {
    void createPiperPhonemize({
      print: (line: string) => { try { resolve(JSON.parse(line).phoneme_ids); } catch (error) { reject(error); } },
      printErr: () => undefined,
      locateFile: (file: string) => file.endsWith('.wasm') ? `${PHONEMIZE_WASM}.wasm` : file.endsWith('.data') ? `${PHONEMIZE_WASM}.data` : file,
    }).then((module: any) => module.callMain(['-l', espeakVoice, '--input', JSON.stringify([{ text }]), '--espeak_data', '/espeak-ng-data'])).catch(reject);
  });
}

// ---------- Efeitos (equivalentes aos filtros do FFmpeg da ponte do PC) ----------

function fft(re: Float64Array, im: Float64Array, inverse: boolean): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const angle = (2 * Math.PI / len) * (inverse ? 1 : -1);
    const wr = Math.cos(angle), wi = Math.sin(angle);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k, b = a + len / 2;
        const tr = re[b] * cr - im[b] * ci, ti = re[b] * ci + im[b] * cr;
        re[b] = re[a] - tr; im[b] = im[a] - ti;
        re[a] += tr; im[a] += ti;
        const nr = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = nr;
      }
    }
  }
  if (inverse) for (let i = 0; i < n; i++) { re[i] /= n; im[i] /= n; }
}

/** Robotização: fase zerada (afftfilt, janela 512, sobreposição 75%). */
function robotize(input: Float32Array): Float32Array {
  const size = 512, hop = 128;
  const win = new Float64Array(size).map((_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / size));
  const out = new Float32Array(input.length + size);
  const re = new Float64Array(size), im = new Float64Array(size);
  for (let start = -size; start < input.length; start += hop) {
    for (let i = 0; i < size; i++) { const x = input[start + i] ?? 0; re[i] = x * win[i]; im[i] = 0; }
    fft(re, im, false);
    for (let i = 0; i < size; i++) { re[i] = Math.hypot(re[i], im[i]); im[i] = 0; }
    fft(re, im, true);
    for (let i = 0; i < size; i++) { const at = start + i; if (at >= 0 && at < out.length) out[at] += (re[i] * win[i]) / 1.5; }
  }
  return out.subarray(0, input.length);
}

function flanger(input: Float32Array, rate: number, metal: number): Float32Array {
  const m = metal / 100;
  const base = 0.001 * rate, depth = ((1 + m * 6) / 1000) * rate, regen = m * 0.85, width = 0.8;
  const out = new Float32Array(input.length);
  const buffer = new Float32Array(input.length);
  for (let n = 0; n < input.length; n++) {
    const delay = base + depth * (0.5 + 0.5 * Math.sin((2 * Math.PI * 0.35 * n) / rate));
    const pos = n - delay, i = Math.floor(pos), frac = pos - i;
    const delayed = i >= 0 ? buffer[i] * (1 - frac) + (buffer[i + 1] ?? 0) * frac : 0;
    buffer[n] = input[n] + delayed * regen;
    out[n] = input[n] + delayed * width;
  }
  return out;
}

function crusher(input: Float32Array, crush: number): Float32Array {
  const c = crush / 100;
  const levels = 2 ** (16 - c * 12 - 1), hold = Math.round(1 + c * 9), mix = 0.3 + c * 0.7;
  const out = new Float32Array(input.length);
  let held = 0;
  for (let n = 0; n < input.length; n++) {
    if (n % hold === 0) held = Math.round(input[n] * levels) / levels;
    out[n] = input[n] * (1 - mix) + held * mix;
  }
  return out;
}

function resample(input: Float32Array, ratio: number): Float32Array {
  if (Math.abs(ratio - 1) < 0.001) return input;
  const out = new Float32Array(Math.floor(input.length / ratio));
  for (let n = 0; n < out.length; n++) {
    const pos = n * ratio, i = Math.floor(pos), frac = pos - i;
    out[n] = input[i] * (1 - frac) + (input[i + 1] ?? 0) * frac;
  }
  return out;
}

async function applyEffects(raw: Float32Array, rate: number, s: VoiceSettings): Promise<{ samples: Float32Array; rate: number }> {
  // Tom: igual ao asetrate do FFmpeg (a velocidade já veio certa do Piper).
  let x = resample(raw, 2 ** (s.pitch / 12));
  if (s.robot > 0) {
    const robot = s.robot / 100;
    const r = robotize(x);
    const mixed = new Float32Array(x.length);
    for (let i = 0; i < x.length; i++) mixed[i] = r[i] * robot * 1.1 + x[i] * (1 - robot * 0.85);
    x = mixed;
  }
  if (s.metal > 0) x = flanger(x, rate, s.metal);
  if (s.crush > 0) x = crusher(x, s.crush);

  const tail = s.echo > 0 ? 0.4 : 0.05;
  const Offline = (window as any).OfflineAudioContext || (window as any).webkitOfflineAudioContext;
  const outRate = 44100;
  const ctx = new Offline(1, Math.ceil((x.length / rate + tail) * outRate), outRate);
  const buffer = ctx.createBuffer(1, x.length, rate);
  buffer.getChannelData(0).set(x);
  const source = ctx.createBufferSource();
  source.buffer = buffer;
  let node: AudioNode = source;
  const chain = (next: AudioNode) => { node.connect(next); node = next; };
  const biquad = (type: BiquadFilterType, frequency: number, gain = 0) => {
    const filter = ctx.createBiquadFilter();
    filter.type = type; filter.frequency.value = frequency; filter.gain.value = gain;
    return filter;
  };
  if (s.radio > 0) {
    const r = s.radio / 100;
    chain(biquad('highpass', 80 + r * 420));
    chain(biquad('lowpass', 9000 - r * 5800));
  } else {
    chain(biquad('highpass', 70));
  }
  if (s.bass !== 0) chain(biquad('lowshelf', 100, s.bass));
  if (s.treble !== 0) chain(biquad('highshelf', 3000, s.treble));
  if (s.echo > 0) {
    const e = s.echo / 100;
    const sum = ctx.createGain();
    const dry = ctx.createGain(); dry.gain.value = 0.85 * 0.7;
    node.connect(dry); dry.connect(sum);
    for (const [ms, decay] of [[25 + e * 60, e * 0.45], [60 + e * 140, e * 0.25]]) {
      const delay = ctx.createDelay(1); delay.delayTime.value = ms / 1000;
      const gain = ctx.createGain(); gain.gain.value = 0.85 * decay * 0.7;
      node.connect(delay); delay.connect(gain); gain.connect(sum);
    }
    node = sum;
  }
  const compressor = ctx.createDynamicsCompressor();
  compressor.threshold.value = -12; compressor.knee.value = 0; compressor.ratio.value = 3; compressor.attack.value = 0.005; compressor.release.value = 0.08;
  chain(compressor);
  const volume = ctx.createGain(); volume.gain.value = s.volume / 100;
  chain(volume);
  const limiter = ctx.createDynamicsCompressor();
  limiter.threshold.value = -1; limiter.knee.value = 0; limiter.ratio.value = 20; limiter.attack.value = 0.001; limiter.release.value = 0.05;
  chain(limiter);
  node.connect(ctx.destination);
  source.start();
  const rendered: AudioBuffer = await ctx.startRendering();
  return { samples: rendered.getChannelData(0), rate: outRate };
}

function wav(samples: Float32Array, rate: number): Blob {
  const view = new DataView(new ArrayBuffer(44 + samples.length * 2));
  const text = (at: number, value: string) => { for (let i = 0; i < value.length; i++) view.setUint8(at + i, value.charCodeAt(i)); };
  text(0, 'RIFF'); view.setUint32(4, 36 + samples.length * 2, true); text(8, 'WAVE'); text(12, 'fmt ');
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true); view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true); text(36, 'data'); view.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) view.setInt16(44 + i * 2, Math.max(-1, Math.min(1, samples[i])) * 0x7fff, true);
  return new Blob([view.buffer], { type: 'audio/wav' });
}

// ---------- Texto: pronúncias e o nome "LUCKY" (igual à ponte) ----------
const escapeRe = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Onde a palavra vale: palavra/sigla só inteira ("IA" não troca dentro de "dIA"); símbolo vale
 * colado em qualquer coisa ("50%", "21°C").
 */
export function sayPattern(word: string): RegExp {
  const left = /^[\p{L}\d]/u.test(word) ? '(^|[^\\p{L}\\d])' : '()';
  const right = /[\p{L}\d]$/u.test(word) ? '(?=$|[^\\p{L}\\d])' : '';
  return new RegExp(`${left}${escapeRe(word)}${right}`, 'giu');
}

/** símbolo vira palavra separada: "50%" → "50 por cento" */
export function sayReplacement(word: string, say: string): string {
  return /^[\p{L}\d]/u.test(word) && /[\p{L}\d]$/u.test(word) ? say : ` ${say} `;
}

export function prepareText(text: string, settings: VoiceSettings, words: Record<string, string>): string {
  const rules = Object.entries(words).filter(([word, say]) => word && say)
    .sort((a, b) => b[0].length - a[0].length)
    .map(([word, say]) => [sayPattern(word), sayReplacement(word, say)] as const);
  const pronounced = rules.reduce((out, [pattern, say]) => out.replace(pattern, (_m, before: string) => `${before}${say}`), String(text));
  return pronounced.replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, '')
    .replace(/\b(LUCKY|KYRO|LUCKY)\b/gi, settings.nameSay || 'Lúqui')
    .replace(/\bLucky\b/gi, 'Lúqui')
    .replace(/\s+/g, ' ').replace(/ ([.,!?;:])/g, '$1').trim().slice(0, MAX_TEXT);
}

export interface VoiceClip { samples: Float32Array; rate: number }
const clipCache = new Map<string, Promise<VoiceClip>>();

/** Gera a fala com a voz e os efeitos configurados (amostras prontas para tocar). */
export function speakClip(text: string, settings: VoiceSettings, words: Record<string, string> = {}, onProgress?: VoiceProgress): Promise<VoiceClip> {
  const clean = prepareText(text, settings, words);
  if (!clean) return Promise.reject(new Error('Texto vazio'));
  const key = JSON.stringify([clean, settings.voice, settings.pitch, settings.speed, settings.volume, settings.robot, settings.metal, settings.crush, settings.echo, settings.radio, settings.bass, settings.treble]);
  let job = clipCache.get(key);
  if (!job) {
    job = synthesize(clean, settings, onProgress);
    job.catch(() => clipCache.delete(key));
    clipCache.set(key, job);
    if (clipCache.size > 40) clipCache.delete(clipCache.keys().next().value as string);
  }
  return job;
}

/** Igual ao speakClip, mas devolve um endereço de áudio (blob:) — usado na prévia do painel de voz. */
export async function speakUrl(text: string, settings: VoiceSettings, words: Record<string, string> = {}, onProgress?: VoiceProgress): Promise<string> {
  const { samples, rate } = await speakClip(text, settings, words, onProgress);
  return URL.createObjectURL(wav(samples, rate));
}

async function synthesize(clean: string, settings: VoiceSettings, onProgress?: VoiceProgress): Promise<VoiceClip> {
  const { session, config } = await loadVoice(settings.voice, onProgress);
  const lib = await ort();
  const ids = await phonemes(clean, config.espeak.voice);
  // Velocidade sem mudar o tom: o próprio Piper fala mais rápido/devagar (o tom é ajustado depois).
  const ratio = 2 ** (settings.pitch / 12);
  const lengthScale = (config.inference.length_scale * ratio) / settings.speed;
  const inputs: Record<string, any> = {
    input: new lib.Tensor('int64', ids, [1, ids.length]),
    input_lengths: new lib.Tensor('int64', [ids.length]),
    scales: new lib.Tensor('float32', [config.inference.noise_scale, lengthScale, config.inference.noise_w]),
  };
  if (config.speaker_id_map && Object.keys(config.speaker_id_map).length) inputs['sid'] = new lib.Tensor('int64', [0]);
  const { output } = await session.run(inputs);
  return applyEffects(output.data as Float32Array, config.audio.sample_rate, settings);
}
