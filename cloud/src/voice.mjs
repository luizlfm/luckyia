// Catálogo e configurações da voz do LUCKY (mesmos da ponte do PC).
// Na nuvem a fala é gerada no próprio aparelho; aqui só ficam as escolhas.
export const VOICES = {
  faber: { label: 'Faber', description: 'Masculina, clara' },
  cadu: { label: 'Cadu', description: 'Masculina, jovem' },
  jeff: { label: 'Jeff', description: 'Masculina, grave' },
  edresson: { label: 'Edresson', description: 'Masculina, simples' },
};

export const RANGES = {
  pitch: [-12, 12, 0], speed: [0.6, 1.6, 1], volume: [50, 200, 100], robot: [0, 100, 0], metal: [0, 100, 0],
  crush: [0, 100, 0], echo: [0, 100, 0], radio: [0, 100, 0], bass: [-12, 12, 0], treble: [-12, 12, 0],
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

export const DEFAULT_SAY = {
  'Smart Life': 'Ismárti Láife', 'Wi-Fi': 'uai fai', 'WiFi': 'uai fai', 'online': 'onláine', 'offline': 'ófi láine',
  'DVR': 'dê vê érre', 'USB': 'u ésse bê', 'LED': 'léd', 'RFID': 'érre éfe i dê', 'ESP32': 'é ésse pê trinta e dois',
  'ESP': 'é ésse pê', 'IA': 'i á', 'app': 'épi', 'ok': 'oquêi', 'hall': 'ról', 'spot': 'ispóti', 'Tuya': 'Túia',
  'Google': 'Gúgou', 'YouTube': 'Iutúbi', 'email': 'imêiou', 'e-mail': 'imêiou', 'Chrome': 'Crôume',
  'Smart': 'Ismárti', 'Switch': 'Suítch', 'timer': 'táimer', 'gourmet': 'gurmê', 'home': 'rôume', 'PC': 'pê cê',
};

const clamp = (value, [min, max, fallback]) => {
  const number = Number(value);
  return Number.isFinite(number) ? Math.min(max, Math.max(min, number)) : fallback;
};

export function sanitizeVoice(input = {}) {
  if (input?.preset === 'auron') input = { ...input, preset: 'lucky' }; // nome antigo do preset
  const base = PRESETS[input.preset] ?? {};
  const merged = { ...PRESETS.lucky, ...base, ...input };
  let nameSay = String(input.nameSay ?? 'Lúqui').replace(/[^A-Za-zÀ-ÿ' -]/g, '').trim().slice(0, 24) || 'Lúqui';
  if (/^(áu|au|aurô|ôron|oron|ká|kai|kái|kí|ky|cá|cai)/i.test(nameSay)) nameSay = 'Lúqui';
  const settings = { voice: VOICES[merged.voice] ? merged.voice : 'faber', chime: merged.chime !== false, nameSay, preset: PRESETS[input.preset] ? input.preset : (input.preset === 'custom' ? 'custom' : undefined) };
  for (const [key, range] of Object.entries(RANGES)) settings[key] = clamp(merged[key], range);
  return settings;
}

export function catalog(settings) {
  return {
    available: true,
    engine: 'device',
    voices: Object.entries(VOICES).map(([id, voice]) => ({ id, ...voice })),
    presets: Object.entries(PRESETS).map(([id, preset]) => ({ id, ...preset })),
    ranges: RANGES,
    settings: sanitizeVoice(settings ?? { preset: 'lucky' }),
  };
}
