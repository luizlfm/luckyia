/**
 * Cenas e comandos personalizados do LUCKY (salvos na ponte: %APPDATA%\LUCKY\cenas.json).
 * - Cena: nome + ícone + lista de ações, ativada por voz, botão ou pelo painel.
 * - Comando: frases suas → resposta falada, podendo disparar uma cena.
 */
import { Intent, interpret, normalize } from './lucky-brain';

export type SceneActionType =
  // Casa (Arduino)
  | 'led' | 'sound' | 'melody' | 'volume' | 'doorOpen' | 'doorClose' | 'doorToggle' | 'arduinoTest'
  // Câmeras
  | 'openCamera' | 'cameraSnapshot' | 'cameraLayout' | 'markMode' | 'openCameras'
  // Segurança
  | 'alertsOn' | 'alertsOff' | 'detectionOn' | 'detectionOff' | 'alertCameraOn' | 'alertCameraOff' | 'resetCounts'
  // LUCKY
  | 'say' | 'notify' | 'speakSummary' | 'speakTemperature' | 'speakWeather' | 'askWeb' | 'voicePreset' | 'muteVoice' | 'unmuteVoice'
  // Controle remoto
  | 'nextCamera' | 'prevCamera' | 'closeCamera' | 'nextPage' | 'prevPage' | 'volumeUp' | 'volumeDown' | 'goBack'
  // Telas e controle
  | 'goScreen' | 'pressButton' | 'setField' | 'wait' | 'runScene'
  // Smart Life (Tuya)
  | 'tuyaScene' | 'tuyaDevice'
  // Dispositivos cadastrados (controle direto na rede)
  | 'deviceControl';

export type ParamKind = 'sound' | 'volume' | 'seconds' | 'text' | 'camera' | 'layout' | 'mark' | 'screen' | 'preset' | 'scene' | 'button' | 'field' | 'tuyaScene' | 'tuyaDevice' | 'deviceControl';

export interface SceneAction {
  type: SceneActionType;
  /** som (0–9), volume (1–5), segundos, câmera, mosaico (0/1/4/9/16) */
  value?: number;
  /** texto (falar, aviso, pesquisa) ou id (tela, voz, cena, marcação) */
  text?: string;
}

export interface Scene {
  id: string;
  name: string;
  icon: string;
  /** Frases extras que ativam a cena (o nome já ativa: "modo cinema", "ativar cinema"). */
  phrases: string[];
  actions: SceneAction[];
  /** Pedir “sim” antes (automático quando abre porta ou desliga alertas). */
  confirm: boolean;
  /** Mostrar como botão na tela Início. */
  showButton: boolean;
  /** Grupo para organizar na Automação (ex.: "Escada", "Jardim"). */
  group?: string;
}

export interface CustomCommand {
  id: string;
  phrases: string[];
  reply: string;
  sceneId?: string;
}

export interface ScenesFile {
  scenes: Scene[];
  commands: CustomCommand[];
}

export interface ActionInfo {
  type: SceneActionType;
  label: string;
  icon: string;
  group: string;
  param?: ParamKind;
  /** Abre porta/desliga proteção: a cena sempre pede confirmação. */
  sensitive?: boolean;
}

export const ACTION_GROUPS = ['Casa (Arduino)', 'Dispositivos', 'Smart Life', 'Câmeras', 'Controle remoto', 'Segurança', 'LUCKY', 'Telas e controle'];

export const ACTION_CATALOG: ActionInfo[] = [
  { group: 'Casa (Arduino)', type: 'led', label: 'Acender a luz', icon: 'bulb-outline' },
  { group: 'Casa (Arduino)', type: 'sound', label: 'Tocar som', icon: 'musical-notes-outline', param: 'sound' },
  { group: 'Casa (Arduino)', type: 'melody', label: 'Tocar melodia', icon: 'musical-note-outline' },
  { group: 'Casa (Arduino)', type: 'volume', label: 'Ajustar volume', icon: 'volume-medium-outline', param: 'volume' },
  { group: 'Casa (Arduino)', type: 'doorOpen', label: 'Abrir a porta', icon: 'lock-open-outline', sensitive: true },
  { group: 'Casa (Arduino)', type: 'doorClose', label: 'Trancar a porta', icon: 'lock-closed-outline' },
  { group: 'Casa (Arduino)', type: 'doorToggle', label: 'Alternar a porta', icon: 'swap-horizontal-outline', sensitive: true },
  { group: 'Casa (Arduino)', type: 'arduinoTest', label: 'Autoteste do Arduino', icon: 'hardware-chip-outline' },

  { group: 'Câmeras', type: 'openCamera', label: 'Expandir câmera', icon: 'expand-outline', param: 'camera' },
  { group: 'Câmeras', type: 'cameraSnapshot', label: 'Tirar foto da câmera', icon: 'camera-outline', param: 'camera' },
  { group: 'Câmeras', type: 'cameraLayout', label: 'Mudar o mosaico', icon: 'grid-outline', param: 'layout' },
  { group: 'Câmeras', type: 'markMode', label: 'Marcação nas câmeras', icon: 'scan-circle-outline', param: 'mark' },
  { group: 'Câmeras', type: 'openCameras', label: 'Abrir a tela de câmeras', icon: 'videocam-outline' },

  { group: 'Controle remoto', type: 'nextCamera', label: 'Próxima câmera', icon: 'chevron-forward-circle-outline' },
  { group: 'Controle remoto', type: 'prevCamera', label: 'Câmera anterior', icon: 'chevron-back-circle-outline' },
  { group: 'Controle remoto', type: 'closeCamera', label: 'Fechar câmera expandida', icon: 'close-circle-outline' },
  { group: 'Controle remoto', type: 'nextPage', label: 'Próxima página do mosaico', icon: 'play-forward-outline' },
  { group: 'Controle remoto', type: 'prevPage', label: 'Página anterior do mosaico', icon: 'play-back-outline' },
  { group: 'Controle remoto', type: 'volumeUp', label: 'Aumentar volume', icon: 'volume-high-outline' },
  { group: 'Controle remoto', type: 'volumeDown', label: 'Diminuir volume', icon: 'volume-low-outline' },
  { group: 'Controle remoto', type: 'goBack', label: 'Voltar à tela anterior', icon: 'arrow-undo-outline' },

  { group: 'Segurança', type: 'alertsOn', label: 'Ativar alertas', icon: 'notifications-outline' },
  { group: 'Segurança', type: 'alertsOff', label: 'Desativar alertas', icon: 'notifications-off-outline', sensitive: true },
  { group: 'Segurança', type: 'detectionOn', label: 'Ligar detecção', icon: 'scan-outline' },
  { group: 'Segurança', type: 'detectionOff', label: 'Desligar detecção', icon: 'eye-off-outline', sensitive: true },
  { group: 'Segurança', type: 'alertCameraOn', label: 'Ligar alerta numa câmera', icon: 'notifications-circle-outline', param: 'camera' },
  { group: 'Segurança', type: 'alertCameraOff', label: 'Tirar alerta de uma câmera', icon: 'remove-circle-outline', param: 'camera', sensitive: true },
  { group: 'Segurança', type: 'resetCounts', label: 'Zerar contagem do dia', icon: 'refresh-outline' },

  { group: 'LUCKY', type: 'say', label: 'Falar uma frase', icon: 'chatbubble-ellipses-outline', param: 'text' },
  { group: 'LUCKY', type: 'notify', label: 'Mostrar aviso (sem falar)', icon: 'reader-outline', param: 'text' },
  { group: 'LUCKY', type: 'speakSummary', label: 'Falar o resumo da casa', icon: 'pulse-outline' },
  { group: 'LUCKY', type: 'speakTemperature', label: 'Falar a temperatura', icon: 'thermometer-outline' },
  { group: 'LUCKY', type: 'speakWeather', label: 'Falar a previsão de amanhã', icon: 'partly-sunny-outline' },
  { group: 'LUCKY', type: 'askWeb', label: 'Pesquisar e responder', icon: 'globe-outline', param: 'text' },
  { group: 'LUCKY', type: 'voicePreset', label: 'Mudar a voz', icon: 'mic-circle-outline', param: 'preset' },
  { group: 'LUCKY', type: 'muteVoice', label: 'Silenciar as respostas', icon: 'volume-mute-outline' },
  { group: 'LUCKY', type: 'unmuteVoice', label: 'Voltar a falar', icon: 'volume-high-outline' },

  { group: 'Dispositivos', type: 'deviceControl', label: 'Ligar/desligar dispositivo', icon: 'power-outline', param: 'deviceControl' },
  { group: 'Smart Life', type: 'tuyaDevice', label: 'Ligar/desligar aparelho Smart Life', icon: 'power-outline', param: 'tuyaDevice' },
  { group: 'Smart Life', type: 'tuyaScene', label: 'Executar cena do Smart Life', icon: 'flash-outline', param: 'tuyaScene' },
  { group: 'Telas e controle', type: 'goScreen', label: 'Ir para a tela', icon: 'apps-outline', param: 'screen' },
  { group: 'Telas e controle', type: 'pressButton', label: 'Apertar botão de uma tela', icon: 'hand-left-outline', param: 'button' },
  { group: 'Telas e controle', type: 'setField', label: 'Preencher campo de uma tela', icon: 'create-outline', param: 'field' },
  { group: 'Telas e controle', type: 'wait', label: 'Esperar', icon: 'hourglass-outline', param: 'seconds' },
  { group: 'Telas e controle', type: 'runScene', label: 'Executar outra cena', icon: 'color-wand-outline', param: 'scene' },
];

export const SCREENS: Array<{ id: string; label: string }> = [
  { id: 'inicio', label: 'Início' },
  { id: 'cameras', label: 'Câmeras' },
  { id: 'apps', label: 'Aplicativos' },
  { id: 'system', label: 'Dispositivos' },
  { id: 'painel', label: 'Painel de equipamentos' },
  { id: 'automacao', label: 'Automação' },
  { id: 'aprendizado', label: 'LUCKY IA' },
  { id: 'sensor', label: 'Configurações' },
  { id: 'sobre', label: 'Sobre' },
  { id: 'rfid', label: 'Teste do leitor RFID (cartão)' },
  { id: 'servo', label: 'Teste da trava (servo)' },
  { id: 'lcd', label: 'Teste do LCD' },
  { id: 'esp', label: 'Teste do ESP / Wi-Fi' },
  { id: 'temperatura', label: 'Temperatura' },
  { id: 'chuva', label: 'Sensor de chuva' },
  { id: 'sompc', label: 'Som do PC' },
];

export const LAYOUTS: Array<{ value: number; label: string }> = [
  { value: 0, label: 'Automático' }, { value: 1, label: '1 tela' }, { value: 4, label: '4 telas' }, { value: 9, label: '9 telas' }, { value: 16, label: '16 telas' },
];

export const MARK_MODES: Array<{ id: string; label: string }> = [
  { id: 'off', label: 'Nada' }, { id: 'moving', label: 'Só movimento' }, { id: 'all', label: 'Tudo' },
];

/** Nomes usados nos rótulos (câmeras, vozes, cenas) — preenchidos pela tela que mostra. */
export interface ActionNames {
  camera?: (channel: number) => string;
  preset?: (id: string) => string;
  scene?: (id: string) => string;
}

export const SCENE_ICONS = [
  'film-outline', 'moon-outline', 'sunny-outline', 'home-outline', 'car-outline', 'game-controller-outline',
  'cafe-outline', 'musical-notes-outline', 'shield-checkmark-outline', 'sparkles-outline', 'bed-outline', 'restaurant-outline',
  'barbell-outline', 'book-outline', 'walk-outline', 'flash-outline',
];

export const SOUND_NAMES = ['Bipe duplo', 'Sirene', 'Alarme rápido', 'Campainha', 'Subida', 'Descida', 'Alerta grave', 'Pássaro', 'Viatura', 'Bipe longo'];

export function actionLabel(action: SceneAction, names: ActionNames = {}): string {
  const info = ACTION_CATALOG.find((item) => item.type === action.type);
  const base = info?.label ?? action.type;
  switch (info?.param) {
    case 'sound': return `${base}: ${SOUND_NAMES[action.value ?? 0]}`;
    case 'volume': return `${base}: ${action.value ?? 3}/5`;
    case 'seconds': return `${base} ${action.value ?? 2} s`;
    case 'camera': return `${base}: ${names.camera?.(action.value ?? 1) ?? `câmera ${action.value ?? 1}`}`;
    case 'layout': return `${base}: ${LAYOUTS.find((item) => item.value === action.value)?.label ?? 'Automático'}`;
    case 'mark': return `${base}: ${MARK_MODES.find((item) => item.id === action.text)?.label ?? 'Tudo'}`;
    case 'screen': return `${base}: ${SCREENS.find((item) => item.id === action.text)?.label ?? 'Início'}`;
    case 'preset': return `${base}: ${names.preset?.(action.text ?? '') ?? action.text ?? ''}`;
    case 'scene': return `${base}: ${names.scene?.(action.text ?? '') ?? ''}`;
    case 'tuyaScene': return `Cena Smart Life: ${(action.text ?? '').split('|')[2] || '(escolha)'}`;
    case 'deviceControl':
    case 'tuyaDevice': {
      const [, mode, name] = (action.text ?? '').split('|');
      return `${mode === 'off' ? 'Desligar' : mode === 'toggle' ? 'Alternar' : 'Ligar'}: ${name || '(escolha o aparelho)'}`;
    }
    case 'field': {
      const { screen, label, value } = splitField(action.text);
      const where = SCREENS.find((item) => item.id === screen)?.label ?? screen;
      return value === '?' ? `Perguntar e preencher “${label}” em ${where}` : `Preencher “${label}” com “${value}” em ${where}`;
    }
    case 'button': {
      const { screen, label } = splitButton(action.text);
      return `Apertar “${label || '?'}” em ${SCREENS.find((item) => item.id === screen)?.label ?? screen}`;
    }
    case 'text': return action.type === 'say' ? `Falar: “${action.text ?? ''}”` : `${base}: “${action.text ?? ''}”`;
    default: return base;
  }
}

/** Valores iniciais quando a ação é adicionada. */
export function defaultAction(type: SceneActionType): SceneAction {
  switch (ACTION_CATALOG.find((item) => item.type === type)?.param) {
    case 'sound': return { type, value: 0 };
    case 'volume': return { type, value: 3 };
    case 'seconds': return { type, value: 2 };
    case 'camera': return { type, value: 1 };
    case 'layout': return { type, value: 4 };
    case 'mark': return { type, text: 'all' };
    case 'screen': return { type, text: 'cameras' };
    case 'preset': return { type, text: 'lucky' };
    case 'scene': return { type, text: '' };
    case 'button': return { type, text: joinButton('rfid', 'Testar chip') };
    case 'field': return { type, text: joinField('automacao', 'Nome da cena', '?') };
    case 'tuyaScene': return { type, text: '' };
    case 'tuyaDevice': return { type, text: '||on' };
    case 'deviceControl': return { type, text: '||on' };
    case 'text': return { type, text: type === 'askWeb' ? 'cotação do dólar' : 'Pronto!' };
    default: return { type };
  }
}

/** Ação "apertar botão": guardada como "tela|texto do botão". */
export function splitButton(text: string | undefined): { screen: string; label: string } {
  const [screen, ...rest] = (text ?? '').split('|');
  return { screen: screen || 'inicio', label: rest.join('|').trim() };
}

export function joinButton(screen: string, label: string): string {
  return `${screen}|${(label ?? '').replace(/\|/g, ' ').trim()}`;
}

/** Ação "preencher campo": "tela|rótulo do campo|valor" (valor "?" = perguntar na hora). */
export function splitField(text: string | undefined): { screen: string; label: string; value: string } {
  const [screen, label, ...rest] = (text ?? '').split('|');
  return { screen: screen || 'inicio', label: (label ?? '').trim(), value: rest.join('|').trim() || '?' };
}

export function joinField(screen: string, label: string, value: string): string {
  const clean = (part: string) => (part ?? '').replace(/\|/g, ' ').trim();
  return `${screen}|${clean(label)}|${clean(value) || '?'}`;
}

/** Palavras que identificam cada tela quando a pessoa fala ("a do cartão", "leitor", "trava"). */
export const SCREEN_WORDS: Record<string, string[]> = {
  inicio: ['inicio', 'tela inicial', 'conversa', 'chat'],
  sobre: ['sobre', 'sobre o lucky', 'informacoes', 'versao'],
  aprendizado: ['lucky ia', 'ia', 'inteligencia artificial', 'aprendizado', 'fatos', 'sugestoes'],
  cameras: ['camera', 'cameras', 'mosaico', 'dvr'],
  system: ['dispositivos', 'dispositivo', 'aparelhos'],
  painel: ['painel', 'equipamentos', 'sensores'],
  automacao: ['automacao', 'cenas', 'comandos'],
  sensor: ['configuracoes', 'configuracao', 'ajustes', 'ultrassonico'],
  rfid: ['rfid', 'leitor', 'cartao', 'cartoes', 'chip', 'tag', 'cracha'],
  servo: ['servo', 'trava', 'porta', 'fechadura', 'tranca'],
  lcd: ['lcd', 'display', 'visor', 'tela pequena'],
  esp: ['esp', 'wifi', 'wi fi', 'esp01'],
  temperatura: ['temperatura', 'umidade', 'dht', 'clima'],
  chuva: ['chuva', 'sensor de chuva', 'molhado'],
  sompc: ['som do pc', 'audio', 'caixa de som', 'som do computador'],
};

/** Acha a tela citada numa frase (pelo nome ou pelas palavras-chave). */
export function findScreen(text: string): string | null {
  const said = normalize(text);
  if (!said) return null;
  const direct = SCREENS.find((screen) => normalize(screen.label) === said || screen.id === said);
  if (direct) return direct.id;
  let best: { id: string; score: number } | null = null;
  for (const [id, words] of Object.entries(SCREEN_WORDS)) {
    const score = words.filter((word) => new RegExp(`(^|\\s)${word}(\\s|$)`).test(said)).reduce((sum, word) => sum + word.length, 0);
    if (score && (!best || score > best.score)) best = { id, score };
  }
  return best?.id ?? null;
}

/** Escolhe, entre os textos dos botões, o que mais combina com o que a pessoa falou. */
export function bestMatch(said: string, options: string[]): string | null {
  const words = normalize(said).split(' ').filter((word) => word.length > 2);
  let best: { option: string; score: number } | null = null;
  for (const option of options) {
    const norm = normalize(option);
    if (norm === normalize(said)) return option;
    const score = words.filter((word) => norm.includes(word)).length / Math.max(1, norm.split(' ').length);
    if (score > 0 && (!best || score > best.score)) best = { option, score };
  }
  return best?.option ?? null;
}

export function needsConfirmation(scene: Scene): boolean {
  return scene.confirm || scene.actions.some((action) => ACTION_CATALOG.find((item) => item.type === action.type)?.sensitive);
}

export function newId(): string {
  return Math.random().toString(36).slice(2, 10);
}

/** Tira o chamado e palavras de ligação: "LUCKY, ativa o modo cinema" → "cinema". */
function core(text: string): string {
  return normalize(text)
    .replace(/^(ei |hey )?(lucky|luke|luk|luc|luck|lucki|luki|luky|lukey|luqui|luque|look|kyro|kiro|kairo|cairo|quiro|kayro|kaíro|kyros|kiros|lucky|aurom|aurora|auro)\s*/, '')
    .replace(/^(por favor\s+)?(ativar|ative|ativa|ligar|ligue|liga|iniciar|inicie|inicia|executar|execute|executa|rodar|rode|roda|modo|cena|rotina)\s+/, '')
    .replace(/^(a|o|as|os)\s+/, '')
    .replace(/^(modo|cena|rotina)\s+(de\s+|do\s+|da\s+)?/, '')
    .replace(/\s+(por favor|agora)$/, '')
    .trim();
}

/** Procura comando ou cena do usuário que combine com a frase dita (os seus têm prioridade). */
export function matchCustom(text: string, file: ScenesFile | null): { command?: CustomCommand; scene?: Scene } | null {
  if (!file) return null;
  const said = normalize(text).replace(/^(ei |hey )?(lucky|luke|luk|luc|luck|lucki|luki|luky|lukey|luqui|luque|look|kyro|kiro|kairo|cairo|quiro|kayro|kaíro|kyros|kiros|lucky|aurom|aurora|auro)\s*/, '').trim();
  const saidCore = core(text);
  if (!said) return null;
  for (const command of file.commands) {
    if (command.phrases.some((phrase) => {
      const p = normalize(phrase).replace(/^(lucky|luke|luk|luc|luck|lucki|luki|luky|lukey|luqui|luque|look|kyro|kiro|kairo|cairo|lucky|aurora)\s*/, '');
      return p && (said === p || saidCore === core(phrase) || (p.split(' ').length >= 3 && said.includes(p)));
    })) {
      return { command, scene: file.scenes.find((scene) => scene.id === command.sceneId) };
    }
  }
  for (const scene of file.scenes) {
    const names = [scene.name, ...scene.phrases].map((phrase) => core(phrase)).filter(Boolean);
    if (names.some((name) => saidCore === name || said === normalize(name))) return { scene };
  }
  return null;
}

/** Converte o que o cérebro entendeu de um trecho falado em ação de cena. */
function intentToAction(intent: Intent, fragment: string): SceneAction | null {
  switch (intent.type) {
    case 'led': return { type: 'led' };
    case 'sound': return { type: 'sound', value: intent.sound };
    case 'volume': return { type: 'volume', value: intent.level };
    case 'door':
      if (intent.action === 'open') return { type: 'doorOpen' };
      if (intent.action === 'close') return { type: 'doorClose' };
      if (intent.action === 'toggle') return { type: 'doorToggle' };
      return null;
    case 'alerts': return { type: intent.on ? 'alertsOn' : 'alertsOff' };
    case 'detection': return { type: intent.on ? 'detectionOn' : 'detectionOff' };
    case 'openCameras': return intent.camera ? { type: 'openCamera', value: intent.camera } : { type: 'openCameras' };
    case 'summary': return { type: 'speakSummary' };
    case 'climate': return { type: 'speakTemperature' };
    case 'ask': return /previs|amanh|chover/i.test(fragment) ? { type: 'speakWeather' } : { type: 'askWeb', text: intent.text };
    case 'remote': {
      const map: Record<string, SceneActionType> = {
        nextCamera: 'nextCamera', prevCamera: 'prevCamera', closeCamera: 'closeCamera', nextPage: 'nextPage', prevPage: 'prevPage',
        back: 'goBack', close: 'goBack', volumeUp: 'volumeUp', volumeDown: 'volumeDown',
      };
      if (intent.command === 'screen') return { type: 'goScreen', text: intent.screen ?? 'inicio' };
      return map[intent.command] ? { type: map[intent.command] } : null;
    }
    case 'routine': return null;
    default: return null;
  }
}

/**
 * "acende a luz, toca a campainha e diz bom jantar" → ações da cena.
 * Usa o mesmo cérebro dos comandos de voz para entender cada trecho.
 */
export function parseSceneActions(steps: string): { actions: SceneAction[]; ignored: string[] } {
  const actions: SceneAction[] = [];
  const ignored: string[] = [];
  // Trechos separados por vírgula, "e", "depois", "em seguida". O "diga/fale" leva o resto da frase.
  const sayIndex = steps.search(/\b(diga|diz|dizer|fala|fale|falar|anuncie|anuncia)\b/i);
  const head = sayIndex >= 0 ? steps.slice(0, sayIndex) : steps;
  const sayText = sayIndex >= 0 ? steps.slice(sayIndex).replace(/^(diga|diz|dizer|fala|fale|falar|anuncie|anuncia)\s+(que\s+)?/i, '').trim() : '';
  const fragments = head.split(/\s*(?:,|;|\be depois\b|\bdepois\b|\bem seguida\b|\be\b)\s*/i).map((part) => part.trim()).filter((part) => part.length > 1);
  for (const fragment of fragments) {
    const wait = fragment.match(/esper[ae]r?\s+(\d+)\s*(segundos?|s)?/i);
    if (wait) { actions.push({ type: 'wait', value: Math.min(60, Number(wait[1])) }); continue; }
    if (/\bfoto\b/i.test(fragment)) {
      const camera = Number(fragment.match(/\d+/)?.[0] ?? 1);
      actions.push({ type: 'cameraSnapshot', value: camera });
      continue;
    }
    if (/\bmelodia\b/i.test(fragment)) { actions.push({ type: 'melody' }); continue; }
    const action = intentToAction(interpret(fragment), fragment);
    if (action) actions.push(action);
    else ignored.push(fragment);
  }
  if (sayText) actions.push({ type: 'say', text: sayText.charAt(0).toUpperCase() + sayText.slice(1).replace(/[.!]?$/, '.') });
  return { actions, ignored };
}

/** Exemplos para começar (o usuário pode editar ou apagar). */
export const EXAMPLE_SCENES: ScenesFile = {
  scenes: [
    {
      id: 'cinema', name: 'Cinema', icon: 'film-outline', phrases: ['hora do filme', 'vamos ver um filme'], confirm: false, showButton: true,
      actions: [{ type: 'volume', value: 2 }, { type: 'sound', value: 3 }, { type: 'say', text: 'Modo cinema ativado. Bom filme!' }],
    },
    {
      id: 'seguranca', name: 'Segurança total', icon: 'shield-checkmark-outline', phrases: ['proteger a casa'], confirm: false, showButton: true,
      actions: [{ type: 'doorClose' }, { type: 'detectionOn' }, { type: 'alertsOn' }, { type: 'say', text: 'Casa protegida.' }],
    },
  ],
  commands: [
    { id: 'bomdia', phrases: ['bom dia lucky', 'acordei'], reply: 'Bom dia! Vou acender a luz para você começar o dia.', sceneId: undefined },
  ],
};
