import { HttpClient } from '@angular/common/http';
import { ChangeDetectorRef, Component, ElementRef, EventEmitter, HostListener, Input, NgZone, OnDestroy, OnInit, Output, ViewChild, inject } from '@angular/core';
import { Subscription, catchError, exhaustMap, firstValueFrom, of, timer } from 'rxjs';
import { Intent, WAKE_WORD, interpret, isOnlyWakeWord, isWakeWord, looksLikeQuestion, normalize } from './lucky-brain';
import { LuckyKnowledgeBase, KB_URL, KnowledgeBaseFile } from './lucky-kb';
import { RouteMap } from './lucky-route-map.component';
import { spokenIndex } from './lucky-voice-form';
import { joinField, splitField } from './lucky-scenes';
import { SCREENS, Scene, SceneAction, ScenesFile, actionLabel, bestMatch, findScreen, joinButton, matchCustom, needsConfirmation, newId, parseSceneActions, splitButton } from './lucky-scenes';
import { LuckyScenesService } from './lucky-scenes.service';
import { LuckyUiService, UiCommand } from './lucky-ui.service';
import { ARDUINO_ENABLED, CLOUD, luckyBase, arduinoBase } from './bridge-config';
import { isVoiceCached, loadVoice, speakClip } from './lucky-voice';
import type { VoiceSettings } from './lucky-voice-settings.component';
import { ClimateEvent, validClimateReading } from './climate-reading';
import { RainCondition, rainCondition, validRainReading } from './rain-reading';
import { sessionToken, withToken } from './auth.service';
import { MusicIntent, parseMusic } from './lucky-music';
import { AppsTab, MediaHubService } from './media-hub.service';
import { LocalWeatherService } from './local-weather.service';
import { getNews } from './news-client';

type Mood = 'idle' | 'listening' | 'thinking' | 'speaking' | 'alert';

interface CardRow {
  icon: string;
  label: string;
  value: string;
  tone?: 'ok' | 'warn' | 'bad' | 'info';
}

interface ChatMessage {
  id: number;
  from: 'user' | 'lucky' | 'event';
  text: string;
  at: number;
  ok?: boolean;
  card?: CardRow[];
  source?: string;
  map?: RouteMap;
  details?: string;
  /** Respostas rápidas (botões) para a pergunta do LUCKY. */
  options?: string[];
}

/** Pedidos em que vale procurar um aparelho do Smart Life pelo nome. */
function sceneTalkFree(type: Intent['type']): boolean {
  return !['createScene', 'editScene', 'renameScene', 'deleteScene', 'learnCommand', 'newEditor', 'editDevice', 'teach', 'forget', 'route', 'preference'].includes(type);
}

interface ScreenField {
  label: string;
  kind: 'text' | 'select' | 'check';
  options?: string[];
}

interface Reply {
  text: string;
  ok?: boolean;
  card?: CardRow[];
  source?: string;
  map?: RouteMap;
  /** Complemento mostrado só na tela (não é falado). */
  details?: string;
  options?: string[];
}

interface ArduinoEvent {
  seq: number;
  event: ClimateEvent & { name?: string; value?: number };
}

interface VisionSnapshot {
  enabled: boolean;
  today: Record<string, number>;
  channels: Record<string, { status: string; objects: Array<{ kind: string; moving: boolean }>; today: Record<string, number> }>;
  alerts: { enabled: boolean; channels: number[]; recent: Array<{ at: number; channel: number; kind: string }> };
}

interface LayoutSnapshot {
  labels?: Record<string, { name: string; location: string }>;
}

const CHAT_KEY = 'lucky.chat';
const VOICE_KEY = 'lucky.voice';
const MEMORY_KEY = 'lucky.sensorMemory';

const KIND_LABEL: Record<string, [string, string]> = {
  pessoa: ['pessoa', 'pessoas'], carro: ['carro', 'carros'], moto: ['moto', 'motos'], bicicleta: ['bicicleta', 'bicicletas'],
  caminhao: ['caminhão', 'caminhões'], onibus: ['ônibus', 'ônibus'], animal: ['animal', 'animais'],
};

/**
 * Texto do chat → texto para a voz: mesmo conteúdo, mas com símbolos e abreviações por
 * extenso ("29,3 °C" → "29,3 graus", "7 h 55 min" → "7 horas e 55 minutos", "R$ 5,69" → "5 reais e 69 centavos").
 */
export function spokenForm(text: string): string {
  return text
    .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/gu, '')
    .replace(/R\$\s*([\d.]+),(\d{2})/g, (_, reais: string, cents: string) => `${reais.replace(/\./g, '')} reais${cents === '00' ? '' : ` e ${Number(cents)} centavos`}`)
    .replace(/R\$\s*([\d.]+)/g, (_, reais: string) => `${reais.replace(/\./g, '')} reais`)
    .replace(/(\d)\s*°\s*C\b/g, '$1 graus')
    .replace(/(\d)\s*°/g, '$1 graus')
    .replace(/(\d+)\s*h\s*(\d+)\s*min\b/g, '$1 horas e $2 minutos')
    .replace(/\b1\s*h\b/g, '1 hora')
    .replace(/(\d+)\s*h\b/g, '$1 horas')
    .replace(/(\d+)\s*min\b/g, '$1 minutos')
    .replace(/(\d)\s*km\b/g, '$1 quilômetros')
    .replace(/(\d)\s*cm\b/g, '$1 centímetros')
    .replace(/(\d)\s*%/g, '$1 por cento')
    .replace(/(\d)\.(\d{3})\b/g, '$1$2')
    .replace(/[“”"«»]/g, '')
    .replace(/\s*—\s*/g, ', ')
    .replace(/\s*·\s*/g, ', ')
    .replace(/\bCAM\s*0?(\d+)/g, 'câmera $1')
    .replace(/\s+/g, ' ')
    .trim();
}

// Tipagem mínima da Web Speech API (não está no lib.dom padrão).
/** Um trecho de fala do "sempre ouvindo": se já bipou (nome reconhecido no começo) e se terminou. */
interface WakeSegment { chimed: boolean; probed: boolean; done: boolean; }

interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  start(): void;
  stop(): void;
  abort(): void;
  onresult: ((event: { resultIndex: number; results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void) | null;
  onend: (() => void) | null;
  onerror: ((event: { error: string }) => void) | null;
}

@Component({
  selector: 'app-lucky-assistant',
  templateUrl: 'lucky-assistant.component.html',
  styleUrls: ['lucky-assistant.component.scss'],
  standalone: false,
})
export class LuckyAssistantComponent implements OnInit, OnDestroy {
  private readonly http = inject(HttpClient);
  private readonly changeDetector = inject(ChangeDetectorRef);
  private readonly zone = inject(NgZone);
  private readonly scenesService = inject(LuckyScenesService);
  private readonly ui = inject(LuckyUiService);
  private readonly hub = inject(MediaHubService);
  /** Cenas e comandos da tela Automação. */
  scenesFile: ScenesFile | null = null;

  get sceneButtons(): Scene[] {
    return this.scenesFile?.scenes.filter((scene) => scene.showButton) ?? [];
  }
  private history?: ElementRef<HTMLElement>;

  /** Sempre que a conversa aparece (abrir a página, voltar de outra tela), abre na última mensagem. */
  @ViewChild('wave') waveRef?: ElementRef<HTMLElement>;
  @ViewChild('history') set historyRef(ref: ElementRef<HTMLElement> | undefined) {
    const isNew = ref?.nativeElement !== this.history?.nativeElement;
    this.history = ref;
    if (!ref || !isNew) return;
    const jump = () => {
      ref.nativeElement.scrollTop = ref.nativeElement.scrollHeight;
      this.atBottom = true;
      this.unread = 0;
    };
    setTimeout(jump);
    // Mapas e cartões terminam de crescer depois: confirma o fim.
    setTimeout(jump, 400);
    setTimeout(jump, 1200);
  }
  /** Pede para a tela principal abrir outra aba (ex.: câmeras, ou voltar ao Início). */
  @Output() readonly navigate = new EventEmitter<'cameras' | 'inicio'>();
  /** Fora da tela Início: barra compacta no topo, que continua ouvindo, falando e conversando. */
  @Input() compact = false;
  /** Sem Arduino vinculado: esconde os sensores que só ele fornece (chuva, distância, porta). */
  @Input() arduinoLinked = true;
  miniOpen = false;
  /** A conversa curta pode abrir sozinha (resposta com botões, aviso de câmera)? Padrão: não. Vale em todas as telas. */
  miniAuto = (() => { try { return localStorage.getItem('lucky.mini.auto') === '1'; } catch { return false; } })();

  toggleMiniAuto(): void {
    this.miniAuto = !this.miniAuto;
    try { this.miniAuto ? localStorage.setItem('lucky.mini.auto', '1') : localStorage.removeItem('lucky.mini.auto'); } catch { /* sem armazenamento */ }
  }
  /** Celular: a conversa curta só abre quando a pessoa toca na barra (nunca sozinha). */
  private get isMobile(): boolean {
    try { return window.matchMedia('(max-width: 760px)').matches; } catch { return false; }
  }
  miniHover = false;
  private readonly hostElement: ElementRef<HTMLElement> = inject(ElementRef);

  /** Clique fora da barra do LUCKY fecha a conversa curta (até a próxima resposta). */
  private readonly outsideListener = (event: Event) => this.zone.run(() => this.closeMiniOnOutsideClick(event));
  closeMiniOnOutsideClick(event: Event): void {
    if (!this.compact || !this.miniOpen) return;
    if (this.hostElement.nativeElement.contains(event.target as Node)) return;
    this.miniOpen = false;
    this.miniHover = false;
    clearTimeout(this.miniTimer);
    this.changeDetector.detectChanges();
  }
  private miniTimer?: ReturnType<typeof setTimeout>;

  /**
   * Conversa curta (barra do topo) fecha sozinha após ~8 s sem nada acontecer.
   * Fica aberta enquanto você passa o mouse, ele fala/pensa/ouve ou espera uma resposta sua.
   */
  scheduleMiniClose(): void {
    clearTimeout(this.miniTimer);
    if (!this.compact || !this.miniOpen || this.isMobile) return; // celular: tela cheia, só fecha no X
    this.miniTimer = setTimeout(() => this.zone.run(() => {
      const now = Date.now();
      const asking = (!!this.pending && this.pending.expires > now) || (!!this.lesson && this.lesson.expires > now) || (!!this.awaitingSteps && this.awaitingSteps.expires > now);
      if (this.miniHover || asking || this.mood === 'speaking' || this.mood === 'thinking' || this.mood === 'listening') {
        this.scheduleMiniClose();
        return;
      }
      this.miniOpen = false;
      this.changeDetector.detectChanges();
    }), 8000);
  }

  /** Mensagem cuja pergunta ainda espera resposta (avisos que chegam depois não somem com os botões). */
  get optionsMessageId(): number | null {
    for (let i = this.messages.length - 1; i >= 0; i--) {
      const message = this.messages[i];
      if (message.from === 'user') return null;
      if (message.from === 'lucky' || message.options?.length) return message.options?.length ? message.id : null;
    }
    return null;
  }

  /** Barra do LUCKY: no celular abre a conversa em tela cheia; no computador, a conversa curta. */
  toggleMini(): void {
    this.miniOpen = !this.miniOpen;
    if (this.miniOpen && this.isMobile) {
      setTimeout(() => {
        const pop = this.hostElement.nativeElement.querySelector('.mini-pop') as HTMLElement | null;
        if (pop) pop.scrollTop = pop.scrollHeight;
      }, 30);
    } else {
      this.scheduleMiniClose();
    }
  }

  get popMessages(): ChatMessage[] {
    return this.isMobile ? this.messages.slice(-40) : this.messages.slice(-6);
  }

  get recentMessages(): ChatMessage[] {
    return this.messages.slice(-6);
  }

  get stateLabel(): string {
    if (this.mood === 'listening') return 'Ouvindo…';
    if (this.mood === 'thinking') return 'Pensando…';
    if (this.mood === 'speaking') return 'Falando…';
    return this.wakeMode && this.listening ? 'Diga “Lucky”' : 'LUCKY IA';
  }

  // ---------- Conversa ----------
  messages: ChatMessage[] = [];
  draft = '';
  mood: Mood = 'idle';
  bubble = 'Olá! Eu sou o LUCKY. Fale ou digite o que precisa.';
  interim = '';
  private nextId = 1;
  private kb = new LuckyKnowledgeBase(null);
  /** Memória da conversa (base: conversation_memory). */
  private lastIntent: Intent | null = null;
  /** Ação aguardando "sim" (base: requires_confirmation). */
  private pending: { intent?: Intent; action?: () => Promise<Reply>; expires: number } | null = null;
  /** Pergunta aberta (resposta livre, não sim/não), ex.: "quais dispositivos deseja desligar?". */
  private choice: { answer: (said: string) => Promise<Reply | null>; expires: number } | null = null;

  /**
   * Entende a intenção por trás da frase (não só palavras-chave):
   * "estou com fome", "está muito quente", "apague tudo", "o que aconteceu hoje?",
   * "você lembra do que falei?", "boa noite".
   */
  private async understandIntention(raw: string): Promise<Reply | null> {
    // Tira o nome no fim também ("boa noite Lu", "tudo bem Lucky").
    const t = normalize(this.cleanPhrase(raw)).replace(/[,\s]+(lucky|luke|luk|luc|luck|lucki|luki|luky|lu|luqui|luque|look)$/, '').trim();
    if (!t) return null;
    const hour = new Date().getHours();
    const name = this.prefs.nickname ? `, ${this.prefs.nickname}` : '';

    // Fome → oferece sugestão (IA local se houver; senão, ideias pelo horário).
    if (/\b(fome|faminto|faminta|larica)\b/.test(t) || /^(o que|oque) (eu )?(como|comer|janto|almoco)\b/.test(t)) {
      this.pending = {
        expires: Date.now() + 60000,
        action: async () => {
          const ai = await this.askLocalAi(`Estou com fome agora (${new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}). Sugira 2 ou 3 opções do que comer, pensando no horário e no que você sabe dos meus gostos. Seja breve.`);
          if (ai && ai.tipo !== 'acao') return ai.reply;
          const ideas = hour < 10 ? 'pão com ovo, tapioca ou frutas com iogurte' : hour < 15 ? 'arroz, feijão e uma proteína, ou uma salada caprichada' : hour < 18 ? 'um sanduíche, frutas ou pipoca' : 'uma sopa, omelete ou um lanche leve';
          return { text: `Que tal ${ideas}?`, details: 'Me conte do que você gosta (“gosto de comida japonesa”) que eu passo a sugerir melhor.' };
        },
      };
      return { text: 'Quer que eu sugira alguma coisa para comer?', options: ['Sim', 'Não'] };
    }

    // Calor / frio → temperatura real do sensor.
    if (/\b(quente|calor|calorao|abafado|frio|friozinho|gelado|congelando)\b/.test(t) && !/\b(liga|ligar|ligue|desliga|desligar|desligue|ar condicionado)\b/.test(t)) {
      if (this.temperature === null || this.sensorsStale()) return { text: 'Ainda não tenho leitura de temperatura agora.', ok: false };
      const value = this.temperature.toFixed(1).replace('.', ',');
      const feels = this.feelsLike && this.feelsLike > this.temperature + 2 ? ` Sensação de ${this.feelsLike} °C.` : '';
      return { text: `A temperatura atual está em ${value} °C.${feels}`, details: this.humidity !== null ? `Umidade de ${this.humidity}%.` : undefined };
    }

    // "Apague tudo" → pergunta o quê, depois desliga.
    if (/^(apaga|apague|apagar|desliga|desligue|desligar)( (tudo|todos|todas|geral))( (as luzes|os dispositivos|as coisas|da casa))?$/.test(t) || /^(apaga|apague|desliga|desligue) (todas as luzes|todos os dispositivos)$/.test(t)) {
      const devices = this.tuyaDevices;
      if (!devices.length) return { text: 'Não encontrei dispositivos para desligar. Sincronize o Smart Life em Dispositivos.', ok: false };
      this.choice = {
        expires: Date.now() + 60000,
        answer: async (said) => {
          if (/^(nao|nenhum|nada|cancela|cancelar|deixa)\b/.test(said)) return { text: 'Tudo bem, não desliguei nada.' };
          const all = /\b(tudo|todos|todas|geral)\b/.test(said);
          const lightsOnly = !all && /^(as )?luzes$/.test(said);
          const picked = all ? devices
            : lightsOnly ? devices.filter((d) => /luz|lampada|interruptor|apagador|led|spot|abajur/.test(normalize(d.name)))
              : devices.filter((d) => normalize(d.name).length >= 3 && ` ${said} `.includes(` ${normalize(d.name)} `));
          if (!picked.length) return { text: `Não encontrei “${said}” entre os dispositivos.`, details: `Tenho: ${devices.map((d) => d.name).join(', ')}.`, ok: false };
          const card: CardRow[] = [];
          for (const device of picked) {
            const result = await this.tuyaVoice(device, 'off');
            card.push({ icon: result.ok === false ? 'alert-circle-outline' : 'power-outline', label: device.name, value: result.ok === false ? 'falhou' : 'desligado', tone: result.ok === false ? 'bad' : 'ok' });
          }
          const failed = card.filter((row) => row.tone === 'bad').length;
          return { text: failed ? `Desliguei ${picked.length - failed} de ${picked.length}.` : `Pronto, desliguei ${picked.length === 1 ? picked[0].name : `${picked.length} dispositivos`}.`, card, ok: !failed };
        },
      };
      return { text: 'Quais luzes ou dispositivos deseja desligar?', options: ['Tudo', 'As luzes', ...devices.slice(0, 6).map((d) => d.name), 'Nenhum'] };
    }

    // "O que aconteceu hoje?" → resumo do dia (casa + câmeras + avisos).
    if (/\b(o que|oque) (aconteceu|rolou|houve|teve)( de novo)?( hoje| no dia| por aqui| em casa)?$/.test(t) || /^(como foi o dia|resumo do dia|resumo de hoje|novidades( de hoje)?|alguma novidade)$/.test(t)) {
      const today = new Date().toDateString();
      const alerts = this.messages.filter((m) => m.from === 'event' && new Date(m.at).toDateString() === today);
      let cameras = '';
      try { cameras = (await this.execute({ type: 'cameraCount', kind: 'all', period: 'hoje' })).text; } catch { /* sem câmeras */ }
      const card = [...this.summaryCard()];
      card.push({ icon: 'notifications-outline', label: 'Avisos hoje', value: alerts.length ? `${alerts.length} (último: ${new Date(alerts[alerts.length - 1].at).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })})` : 'nenhum' });
      if (this.lastRainAt && new Date(this.lastRainAt).toDateString() === today) card.push({ icon: 'rainy-outline', label: 'Chuva', value: `choveu ${this.formatWhen(this.lastRainAt)}` });
      return { text: 'Resumo de hoje:', card, details: cameras || undefined };
    }

    // "Você lembra do que falei?" → contexto da conversa anterior + o que aprendeu.
    if (/\b(lembra|lembrou|recorda|recordar)\b/.test(t) && /\b(falei|disse|conversamos|contei|falamos|conversa)\b/.test(t)) {
      const said = this.messages.filter((m) => m.from === 'user').slice(0, -1).slice(-5);
      let facts: Array<{ question: string; answer: string }> = [];
      try { facts = ((await firstValueFrom(this.http.get<{ facts: Array<{ question: string; answer: string; at: number }> }>(`${this.cameraUrl}/learn`, { timeout: 4000 } as object))).facts ?? []).slice(-3); } catch { /* sem ponte */ }
      if (!said.length && !facts.length) return { text: 'Ainda não temos conversa guardada. Pode me contar!' };
      const card: CardRow[] = said.map((m) => ({ icon: 'chatbubble-outline', label: new Date(m.at).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }), value: `“${m.text}”` }));
      for (const fact of facts) card.push({ icon: 'bulb-outline', label: 'Aprendi', value: fact.answer });
      return { text: `Lembro sim${name}. Isto foi o que você falou por último e o que guardei:`, card };
    }

    // Pronúncia: "fale Tuya como Túia", "pronuncie Smart Life como Ismárti Láife".
    const sayMatch = /^(?:fale|falar|fala|pronuncie|pronunciar|pronuncia|diga|dizer|o certo e falar|aprenda a falar) (.{2,40}?) (?:como|assim) (.{2,60})$/i.exec(this.cleanPhrase(raw));
    if (sayMatch) {
      const [, word, say] = sayMatch;
      try {
        await firstValueFrom(this.http.post(`${this.cameraUrl}/tts/pronunciations`, { word: word.trim(), say: say.trim() }));
        return { text: `Certo! Agora falo ${word.trim()} assim.`, details: `“${word.trim()}” → “${say.trim()}”. Para mudar ou desfazer: Configurações › Pronúncia.`, ok: true };
      } catch {
        return { text: 'Não consegui guardar a pronúncia agora.', ok: false };
      }
    }

    // Conversa do dia a dia: "tudo bem?", "como vai?", "estou bem"…
    const friend = this.prefs.nickname ? `, ${this.prefs.nickname}` : '';
    if (/^((oi|ola|e ai|eai|opa|bom dia|boa tarde|boa noite)[, ]+)?(tudo bem|tudo bom|tudo certo|tudo joia|tudo tranquilo|como vai|como voce esta|como vc esta|como esta voce|como voce ta|beleza|blz|suave|de boa)( com voce| contigo| ai)?$/.test(t)) {
      const answers = [`Tudo ótimo por aqui${friend}! E com você?`, `Tudo certo${friend}, a casa está tranquila. E você, como está?`, `Estou bem, obrigado por perguntar! E você${friend}?`];
      this.choice = {
        expires: Date.now() + 45000,
        answer: async (said) => {
          if (/\b(mal|cansad|triste|doente|ruim|chatead|estressad|nao (estou|to|ta) bem)\b/.test(said)) return { text: `Poxa${friend}, sinto muito. Quer que eu deixe a casa mais tranquila ou coloque uma música?` };
          if (/\b(bem|otimo|otima|tranquilo|tranquila|joia|beleza|tudo certo|de boa|bom|boa|feliz)\b/.test(said)) return { text: 'Que bom! Precisando de algo, é só falar.' };
          return null; // não era resposta: vira pedido normal
        },
      };
      return { text: answers[Math.floor(Math.random() * answers.length)] };
    }
    if (/^(estou|to|tô|ta|tá) (bem|otimo|otima|tranquilo|tranquila|joia|de boa)$/.test(t)) return { text: 'Que bom! Precisando de algo, é só falar.' };

    // "Boa noite" à noite → oferece o modo noturno.
    if (/^((oi|ola)[, ]+)?boa noite$/.test(t) && (hour >= 18 || hour < 5)) {
      this.pending = { expires: Date.now() + 60000, action: () => this.runRoutine('good_night') };
      return { text: `Boa noite${name}! Quer que eu ative o modo noturno?`, details: `Modo noturno: ${this.routineSteps('good_night').map((s) => s.label).join(', ')}.`, options: ['Sim', 'Não'] };
    }
    return null;
  }
  /** Aula em andamento: aprender um comando novo perguntando a tela e o botão. */
  private lesson: {
    phrase: string; step: 'phrase' | 'offer' | 'screen' | 'button' | 'value' | 'confirm'; screen?: string; button?: string; buttons?: string[];
    fields?: ScreenField[]; field?: ScreenField; value?: string; expires: number;
  } | null = null;
  /** Comando "preencher campo" com valor perguntado na hora: a próxima frase é o valor. */
  private awaitingField: { screen: string; label: string; expires: number } | null = null;
  /** "Edita a cena X" sem dizer o quê: a próxima frase vira as ações. */
  private awaitingSteps: { sceneId: string; mode: 'replace' | 'add'; expires: number } | null = null;
  /** Cada pedido ganha um número; respostas de pedidos interrompidos são descartadas. */
  private requestSeq = 0;
  /** Frase que o LUCKY está falando agora (para não se interromper com o próprio nome). */
  private speakingText = '';

  // ---------- Voz ----------
  /** Ouvir pelo servidor do LUCKY (grava e transcreve na nuvem) — usado quando o reconhecimento do navegador não funciona. */
  // Online: sempre pelo servidor (o reconhecimento do Chrome falha em algumas redes e entende pior).
  cloudStt = CLOUD && typeof window !== 'undefined' && 'MediaRecorder' in window;
  readonly speechSupported = typeof window !== 'undefined' && ('SpeechRecognition' in window || 'webkitSpeechRecognition' in window || (CLOUD && 'MediaRecorder' in window));
  readonly secureContext = typeof window !== 'undefined' && window.isSecureContext;
  speakReplies = true;
  /** Voz do navegador em vez da voz do LUCKY (Piper + efeitos configurados na ponte). */
  useBrowserVoice = false;
  /** Versão online: a voz configurada (Piper + efeitos) é gerada no próprio aparelho. */
  private voiceSettings: VoiceSettings | null = null;
  private voiceWords: Record<string, string> = {};
  private voiceReady = false;
  private cloudSource?: AudioBufferSourceNode;
  /** Celular: atalhos ficam num menu suspenso (fechado até tocar). */
  quickOpen = false;

  /** Início no celular: aba mostrada (LUCKY = robô, atalhos e sensores; Conversa = histórico). */
  homeTab: 'lucky' | 'chat' = 'lucky';
  private swipeX = 0;
  private swipeY = 0;

  openChatTab(): void {
    this.homeTab = 'chat';
    setTimeout(() => {
      const history = this.hostElement.nativeElement.querySelector('.history') as HTMLElement | null;
      if (history) history.scrollTop = history.scrollHeight;
    }, 30);
  }

  onSwipeStart(event: TouchEvent): void {
    if (this.compact) return;
    this.swipeX = event.touches[0]?.clientX ?? 0;
    this.swipeY = event.touches[0]?.clientY ?? 0;
  }

  /** Deslizar o dedo para a esquerda abre a Conversa; para a direita volta ao LUCKY. */
  onSwipeEnd(event: TouchEvent): void {
    if (this.compact || !this.isMobile) return;
    const touch = event.changedTouches[0];
    if (!touch) return;
    const dx = touch.clientX - this.swipeX;
    const dy = touch.clientY - this.swipeY;
    if (Math.abs(dx) < 70 || Math.abs(dy) > 50) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest('input, textarea, .quick, .history .quick-replies')) return;
    if (dx < 0 && this.homeTab === 'lucky') this.openChatTab();
    else if (dx > 0 && this.homeTab === 'chat') this.homeTab = 'lucky';
  }

  /** Barra do LUCKY (celular): leva até a conversa. */
  scrollToChat(): void {
    if (this.isMobile) { this.openChatTab(); return; }
    this.hostElement.nativeElement.querySelector('.chat')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  closeQuickOnPick(event: Event): void {
    const target = event.target as HTMLElement | null;
    if (target?.closest('button') && !target.closest('.hide-scene')) this.quickOpen = false;
  }
  voicePanelOpen = false;
  voiceLabel = 'Robô LUCKY';
  private voiceChime = true;
  wakeMode = true;
  listening = false;
  levels: number[] = Array.from({ length: 28 }, () => 0.08);
  /** Abertura da boca (0–1) seguindo o volume real da fala. */
  talk = 0;
  micLabel = '';
  voiceProblem = '';
  private recognition?: SpeechRecognitionLike;
  private audioStream?: MediaStream;
  private audioContext?: AudioContext;
  private meterFrame = 0;
  private wakeArmed = false;
  private recorder?: MediaRecorder;
  /** O reconhecimento do navegador já entregou alguma fala nesta sessão? Até lá, o toque usa o servidor. */
  private nativeHeard = false;
  private recordChunks: Blob[] = [];
  /** iPhone/iPad: o Safari não deixa o microfone ser aberto duas vezes (onda + reconhecimento). */
  private readonly isIOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  /** Pedido feito numa escuta curta (iPhone); ao terminar volta a esperar "Lucky". */
  private resumeWakeAfter = false;
  private wakeTimer?: ReturnType<typeof setTimeout>;
  private browserVoice?: SpeechSynthesisVoice;
  private player?: HTMLAudioElement;
  private playerContext?: AudioContext;
  private talkFrame = 0;

  // ---------- Sentidos (sensores e câmeras) ----------
  arduinoOnline = false;
  private arduinoFails = 0;
  cameraBridgeOnline = false;
  /** Clima real do lugar onde você está (mostrado nos cards do Início). */
  readonly wx = inject(LocalWeatherService);
  temperature: number | null = null;
  humidity: number | null = null;
  rain: RainCondition = 'unknown';
  distance: number | null = null;
  door: 'open' | 'locked' | 'unknown' = 'unknown';
  vision: VisionSnapshot | null = null;
  private lastArduinoAt = 0;
  private doorUpdatedAt = 0;
  private ledOnUntil = 0;
  private tempHistory: Array<{ at: number; value: number }> = [];
  private lastRainAt: number | null = null;
  private labels: LayoutSnapshot['labels'] = {};
  private lastEventSeq = 0;
  private eventsPrimed = false;
  private lastAlertAt = Date.now();
  private subscriptions: Subscription[] = [];

  readonly quickActions: Array<{ label: string; icon: string; say: string }> = [
    { label: 'Resumo da casa', icon: 'pulse-outline', say: 'Como está a casa?' },
    { label: 'Temperatura', icon: 'thermometer-outline', say: 'Qual a temperatura?' },
    { label: 'Previsão de amanhã', icon: 'partly-sunny-outline', say: 'Vai chover amanhã?' },
    { label: 'Movimento nas câmeras', icon: 'videocam-outline', say: 'Tem alguém nas câmeras agora?' },
    { label: 'Quem passou hoje', icon: 'people-outline', say: 'Quantas pessoas passaram hoje?' },
    { label: 'Ligar a luz', icon: 'bulb-outline', say: 'Ligue a luz' },
    { label: 'Cotação do dólar', icon: 'cash-outline', say: 'Qual a cotação do dólar?' },
    { label: 'O que você sabe?', icon: 'help-circle-outline', say: 'O que você sabe fazer?' },
  ];

  private get arduinoUrl(): string {
    return `${arduinoBase()}`;
  }

  private get cameraUrl(): string {
    return `${luckyBase()}`;
  }

  get voiceBridgeUrl(): string {
    return this.cameraUrl;
  }

  get rainLabel(): string {
    return this.rain === 'wet' ? 'Chovendo' : this.rain === 'dry' ? 'Seco' : '—';
  }

  get movingNow(): number {
    if (!this.vision?.enabled) return 0;
    return Object.values(this.vision.channels).reduce((sum, channel) => sum + channel.objects.filter((object) => object.moving).length, 0);
  }

  get camerasOnline(): number {
    return Object.values(this.vision?.channels ?? {}).filter((channel) => channel.status === 'online').length;
  }

  get peopleToday(): number {
    return this.vision?.today['pessoa'] ?? 0;
  }

  /** Sensação térmica (índice de calor) — quando faz sentido. */
  get feelsLike(): number | null {
    if (this.temperature === null || this.humidity === null || this.temperature < 26) return null;
    const t = this.temperature;
    const h = this.humidity;
    return Math.round(-8.784695 + 1.61139411 * t + 2.338549 * h - 0.14611605 * t * h - 0.012308094 * t * t
      - 0.016424828 * h * h + 0.002211732 * t * t * h + 0.00072546 * t * h * h - 0.000003582 * t * t * h * h);
  }

  get kbVersion(): string {
    return this.kb.version;
  }

  // ---------- Música (Spotify) ----------
  /** Spotify conectado: só então "toca X" (sem dizer "música") vai para o Spotify em vez do som do Arduino. */
  private spotifyConnected = false;
  private spotifyCheckTimer?: ReturnType<typeof setInterval>;

  private async musicReply(intent: MusicIntent): Promise<Reply> {
    // pediu para pausar/trocar/tocar outra coisa: a música pausada pelo "Lucky" não volta sozinha
    if (intent.kind !== 'volume' && intent.kind !== 'now' && intent.kind !== 'screen' && intent.kind !== 'route' && intent.kind !== 'where' && intent.kind !== 'dock' && intent.kind !== 'news') this.hub.cancelDuck();
    if (intent.kind === 'where') {
      const w = this.wx.now;
      if (w?.city) return { text: `Você está em ${w.city}. Agora faz ${w.temp.toFixed(0)} °C, ${this.wx.label.toLowerCase()}.`, ok: true, source: 'Localização' };
      this.wx.refresh();
      return { text: this.wx.denied ? 'Não tenho acesso à sua localização. Permita a localização no navegador (no cadeado ao lado do endereço).' : 'Ainda estou descobrindo onde você está. Pergunte de novo em alguns segundos.', ok: false };
    }
    // "Lucky, quais as principais notícias?": fala as 3 primeiras manchetes e abre a tela de Notícias
    if (intent.kind === 'news') {
      try { localStorage.setItem('lucky.news.topic', intent.topic); } catch { /* sem armazenamento */ }
      this.hub.openTab('noticias');
      this.ui.send({ type: 'screen', id: 'apps' });
      try {
        const q = intent.topic === 'cidade' ? [this.wx.now?.city, this.wx.now?.uf].filter(Boolean).join(' ') : '';
        const items = await getNews(q ? { q } : { topic: intent.topic === 'cidade' ? 'destaques' : intent.topic });
        const top = items.slice(0, 3);
        if (!top.length) return { text: 'Abri as notícias, mas não encontrei manchetes agora.', ok: false };
        const label = { destaques: 'Principais notícias', esportes: 'Notícias de esporte', economia: 'Notícias de economia', tecnologia: 'Notícias de tecnologia', mundo: 'Notícias do mundo', brasil: 'Notícias do Brasil', entretenimento: 'Notícias de entretenimento', saude: 'Notícias de saúde', ciencia: 'Notícias de ciência', cidade: `Notícias de ${q || 'sua cidade'}` }[intent.topic] ?? 'Principais notícias';
        return { text: `${label}: ${top.map((n, i) => `${i + 1}. ${n.title}${n.source ? ` (${n.source})` : ''}`).join(' ')}`, ok: true, source: 'Notícias' };
      } catch {
        return { text: 'Abri a tela de notícias, mas não consegui buscar as manchetes agora.', ok: false };
      }
    }
    if (intent.kind === 'dock') {
      if (this.hub.dockHidden === intent.show) this.hub.toggleDock();
      return { text: intent.show ? 'Pronto, o player está aparecendo.' : 'Escondi o player. O som continua.', ok: true };
    }
    // Só a fonte ("toca YouTube", "liga o rádio"): continua o que estava nela ou abre a tela dela.
    if (intent.kind === 'control' && intent.action === 'play' && intent.source === 'youtube') {
      if (this.hub.youtubeLoaded && this.hub.youtubeControl) {
        this.hub.pauseOthers('youtube');
        this.hub.youtubeControl('play');
        return { text: 'Continuando o vídeo.', ok: true, source: 'YouTube' };
      }
      this.hub.openTab('youtube');
      this.ui.send({ type: 'screen', id: 'apps' });
      return { text: 'Abri o YouTube. O que você quer assistir?', ok: true, source: 'YouTube' };
    }
    if (intent.kind === 'control' && intent.action === 'play' && intent.source === 'radio') {
      if (this.hub.station) {
        if (!this.hub.radioPlaying && !this.hub.radioLoading) this.hub.toggleRadio();
        return { text: `Tocando a rádio ${this.hub.station.name}.`, ok: true, source: 'Rádio' };
      }
      this.hub.openTab('radios');
      this.ui.send({ type: 'screen', id: 'apps' });
      return { text: 'Abri as Rádios. Qual rádio você quer ouvir?', ok: true, source: 'Rádio' };
    }
    if (intent.kind === 'screen') {
      if (intent.tab) this.hub.openTab(intent.tab);
      this.ui.send({ type: 'screen', id: intent.screen });
      const tabNames = { spotify: 'o Spotify', youtube: 'o YouTube', mapas: 'os Mapas', radios: 'as Rádios', clima: 'o Clima', noticias: 'as Notícias', pc: 'o Monitor PC' } as const;
      const label = intent.tab ? tabNames[intent.tab] : intent.screen === 'apps' ? 'os Aplicativos' : `a tela ${this.screenLabel(intent.screen)}`;
      return { text: `Pronto, abri ${label}.`, ok: true };
    }
    // ---- Rota no mapa ----
    if (intent.kind === 'route') {
      this.hub.openTab('mapas');
      if (this.hub.mapRoute) this.hub.mapRoute(intent.to, intent.mode, intent.from);
      else { this.hub.mapQuery = intent.to; this.hub.mapMode = intent.mode; this.hub.mapFrom = intent.from ?? ''; }
      this.ui.send({ type: 'screen', id: 'apps' });
      const how = { d: '', w: ' a pé', r: ' de transporte público', b: ' de bicicleta' }[intent.mode];
      return { text: `Mostrando a rota${how}${intent.from ? ` de ${intent.from}` : ''} até ${intent.to} no mapa.`, ok: true, source: 'Mapas' };
    }
    // ---- YouTube e Rádios (tocam dentro do LUCKY) ----
    if (intent.kind === 'youtube') {
      this.hub.openTab('youtube');
      if (this.hub.youtubeSearch) this.hub.youtubeSearch(intent.query);
      else this.hub.youtubeQuery = intent.query;
      this.ui.send({ type: 'screen', id: 'apps' });
      return { text: `Procurando ${intent.query} no YouTube.`, ok: true, source: 'YouTube' };
    }
    if (intent.kind === 'radio') {
      const name = await this.hub.playRadioByName(intent.query).catch(() => null);
      return name ? { text: `Tocando a rádio ${name}.`, ok: true, source: 'Rádio' } : { text: `Não achei a rádio ${intent.query}.`, ok: false };
    }
    // Controles vão para o que estiver tocando (senão o último usado): YouTube, rádio ou Spotify
    if (intent.kind === 'control' || intent.kind === 'volume') {
      // a fonte dita na frase vence ("pausa o vídeo" com a rádio tocando pausa o vídeo)
      const target = (intent.kind === 'control' && intent.source) || this.hub.controlTarget(!!this.hub.youtubeControl);
      if (target === 'radio' && this.hub.station) {
        if (intent.kind === 'volume') {
          this.hub.setRadioVolume(intent.value ?? this.hub.radioVolume + (intent.delta ?? 0));
          return { text: `Volume da rádio em ${this.hub.radioVolume}%.`, ok: true };
        }
        if (intent.action === 'pause') { if (this.hub.radioPlaying || this.hub.radioLoading) this.hub.toggleRadio(); return { text: 'Rádio pausada.', ok: true }; }
        if (intent.action === 'play') { if (!this.hub.radioPlaying) this.hub.toggleRadio(); return { text: 'Voltando a rádio.', ok: true }; }
      }
      if (target === 'youtube' && this.hub.youtubeControl) {
        if (intent.kind === 'volume') return { text: `Volume do vídeo em ${this.hub.youtubeVolume?.(intent.value, intent.delta)}%.`, ok: true };
        this.hub.youtubeControl(intent.action);
        const saidYt = { play: 'Continuando o vídeo.', pause: 'Vídeo pausado.', next: 'Próximo vídeo.', previous: 'Voltando o vídeo.' } as const;
        return { text: saidYt[intent.action], ok: true };
      }
      if (this.hub.station && (this.hub.radioPlaying || this.hub.radioLoading)) {
        if (intent.kind === 'volume') {
          this.hub.setRadioVolume(intent.value ?? this.hub.radioVolume + (intent.delta ?? 0));
          return { text: `Volume da rádio em ${this.hub.radioVolume}%.`, ok: true };
        }
        if (intent.action === 'pause') { this.hub.toggleRadio(); return { text: 'Rádio pausada.', ok: true }; }
      }
    }
    if (!CLOUD) return { text: 'O Spotify só funciona na versão online do LUCKY.', ok: false };
    const base = luckyBase();
    this.bubble = 'Falando com o Spotify…';
    this.changeDetector.detectChanges();
    try {
      if (intent.kind === 'now') {
        const status = await firstValueFrom(this.http.get<{ connected: boolean; playing?: { title: string; artist: string; isPlaying: boolean } | null }>(`${base}/spotify/status`));
        this.spotifyConnected = status.connected;
        if (!status.connected) return { text: 'O Spotify ainda não está conectado. Conecte em Aplicativos.', ok: false };
        const p = status.playing;
        return p ? { text: `${p.isPlaying ? 'Está tocando' : 'Está pausado em'} ${p.title}, de ${p.artist}.`, ok: true } : { text: 'Nada tocando no Spotify agora.' };
      }
      // Spotify vai tocar: para o vídeo/rádio
      if (intent.kind === 'play' || (intent.kind === 'control' && intent.action !== 'pause')) this.hub.pauseOthers('spotify');
      if (intent.kind === 'play') {
        const result = await firstValueFrom(this.http.post<{ playing: string }>(`${base}/spotify/play`, { query: intent.query, type: intent.type }));
        this.spotifyConnected = true;
        return { text: `Tocando ${result.playing}.`, ok: true, source: 'Spotify' };
      }
      if (intent.kind === 'volume') {
        let value = intent.value;
        if (value === undefined) {
          const status = await firstValueFrom(this.http.get<{ device?: { volume: number | null } | null }>(`${base}/spotify/status`));
          value = Math.max(0, Math.min(100, (status.device?.volume ?? 50) + (intent.delta ?? 0)));
        }
        await firstValueFrom(this.http.post(`${base}/spotify/control`, { action: 'volume', value }));
        return { text: `Volume da música em ${value}%.`, ok: true };
      }
      await firstValueFrom(this.http.post(`${base}/spotify/control`, { action: intent.action }));
      this.spotifyConnected = true;
      const said = { play: 'Continuando a música.', pause: 'Música pausada.', next: 'Próxima música.', previous: 'Voltando a música.' } as const;
      return { text: said[intent.action], ok: true };
    } catch (error) {
      const e = error as { error?: { error?: string }; status?: number };
      if (e?.status === 409 && /Conecte|Configure|expirou/.test(e.error?.error ?? '')) this.spotifyConnected = false;
      return { text: e?.error?.error ?? 'Não consegui falar com o Spotify agora.', ok: false };
    }
  }

  ngOnInit(): void {
    this.wx.start();
    this.ui.statusText = () => this.bubble;
    this.ui.micTap = () => this.zone.run(() => this.toggleListening());
    this.ui.micOn = () => this.micActive;
    if (CLOUD) {
      const checkSpotify = () => this.http.get<{ connected: boolean }>(`${luckyBase()}/spotify/status`).subscribe({ next: (s) => { this.spotifyConnected = !!s?.connected; }, error: () => undefined });
      checkSpotify();
      // conectou depois de abrir o app? passa a valer sem recarregar
      this.spotifyCheckTimer = setInterval(() => { if (!this.spotifyConnected && !document.hidden) checkSpotify(); }, 60000);
    }
    document.addEventListener('pointerdown', this.outsideListener, true);
    document.addEventListener('pointerdown', this.unlockAudio, true);
    document.addEventListener('keydown', this.unlockAudio, true);
    this.loadChat();
    this.loadPrefs();
    this.volumeLevel = Number(localStorage.getItem('lucky.volume')) || 3;
    this.loadSensorMemory();
    this.http.get<KnowledgeBaseFile>(KB_URL).subscribe({ next: (file) => { this.kb = new LuckyKnowledgeBase(file); }, error: () => undefined });
    if (!this.messages.length) {
      this.push('lucky', 'Olá! Eu sou o LUCKY. Diga “Lucky” e o seu pedido, toque no microfone ou digite. Posso cuidar da casa, pesquisar na internet e aprender o que você me ensinar.');
    }
    this.pickBrowserVoice();
    if ('speechSynthesis' in window) window.speechSynthesis.onvoiceschanged = () => this.pickBrowserVoice();
    // iPhone/Safari: a voz só funciona depois de "liberada" dentro de um toque do usuário.
    const unlock = () => { this.unlockSpeech(); document.removeEventListener('touchend', unlock, true); document.removeEventListener('click', unlock, true); };
    document.addEventListener('touchend', unlock, true);
    document.addEventListener('click', unlock, true);
    this.watchArduino();
    this.watchCameras();
    this.loadTuyaDevices();
    this.loadPrefs2();
    this.subscriptions.push(timer(60000, 60000).subscribe(() => this.loadPrefs2()));
    this.subscriptions.push(timer(60000, 60000).subscribe(() => this.loadTuyaDevices()));
    this.loadVoiceInfo();
    this.setupVoiceLock();
    // Cenas/comandos: carrega e acompanha as edições feitas na tela Automação.
    this.subscriptions.push(this.scenesService.file$.subscribe((file) => { this.scenesFile = file; this.changeDetector.detectChanges(); }));
    // Telas enviando um pedido (ex.: "aprenda o comando …"): abre a conversa curta e trata como digitado.
    this.subscriptions.push(this.ui.prompt$.subscribe((text) => this.zone.run(() => this.send(text))));
    // Telas pedindo para falar (ex.: confirmação de exclusão): fala e já escuta a resposta.
    this.subscriptions.push(this.ui.say$.subscribe((text) => this.zone.run(() => {
      this.stopSpeaking();
      this.bubble = text;
      this.expectAnswer = true;
      this.say(text);
      if (!this.speakReplies || !this.isVoiceOwner) this.listenForAnswer();
      this.changeDetector.detectChanges();
    })));
    // "Ouvir" da tela de pronúncia: fala com a voz do LUCKY (mesmo com a resposta falada desligada).
    this.subscriptions.push(this.ui.preview$.subscribe((text) => this.zone.run(() => {
      const wasOn = this.speakReplies;
      if (!this.isVoiceOwner) this.claimVoice(false);
      this.speakReplies = true;
      this.say(text);
      this.speakReplies = wasOn;
    })));
    // Tela Configurações ligando/desligando a voz ou o "sempre ouvindo".
    this.subscriptions.push(this.ui.voiceSet$.subscribe((set) => this.zone.run(() => {
      if (set.speak !== undefined && set.speak !== this.speakReplies) this.toggleSpeak();
      if (set.wake !== undefined && set.wake !== this.wakeMode) this.toggleWakeMode();
      this.changeDetector.detectChanges();
    })));
    this.subscriptions.push(this.scenesService.runRequests.subscribe((scene) => this.zone.run(() => this.runSceneButton(scene, true))));
    void this.scenesService.load();
    void this.autoStartWake();
    // Música pausada pelo "Lucky": volta a tocar quando ele termina de ouvir/pensar/falar.
    this.duckTimer = setInterval(() => {
      if (!this.hub.ducked) return;
      const now = Date.now();
      const busy = this.mood === 'listening' || this.mood === 'thinking' || this.mood === 'speaking' || this.wakeSending || !!this.recorder || now < this.nameHeardUntil;
      if (busy) { this.duckBusyAt = now; return; }
      // folga curta (entre o fim da fala e a próxima frase); no máximo 2 min pausado
      if (now - this.duckBusyAt > 1500 || now - this.hub.duckedAt > 120000) this.zone.run(() => this.hub.unduck());
    }, 400);
  }

  /** Coluna de aplicativos da tela Início (computador). */
  readonly appButtons = [
    { tab: 'spotify', label: 'Spotify', icon: 'musical-notes', hint: 'Suas músicas e playlists' },
    { tab: 'youtube', label: 'YouTube', icon: 'logo-youtube', hint: 'Vídeos e clipes' },
    { tab: 'radios', label: 'Rádios', icon: 'radio', hint: 'Rádios ao vivo do Brasil' },
    { tab: 'mapas', label: 'Mapas', icon: 'map', hint: 'Rotas e trânsito' },
    { tab: 'clima', label: 'Clima', icon: 'partly-sunny', hint: 'Agora, 24 horas e 7 dias' },
    { tab: 'noticias', label: 'Notícias', icon: 'newspaper', hint: 'Manchetes e sua cidade' },
    { tab: 'pc', label: 'Monitor PC', icon: 'hardware-chip', hint: 'CPU, memória e discos' },
  ] as const;

  appPlaying(tab: string): boolean {
    if (tab === 'spotify') return !!this.hub.spotifyNow?.isPlaying || !!(this.hub.spotifyLocal && !this.hub.spotifyLocal.paused);
    if (tab === 'youtube') return this.hub.youtubePlaying;
    if (tab === 'radios') return this.hub.radioPlaying;
    return false;
  }

  openApp(tab: AppsTab): void {
    this.hub.openTab(tab);
    this.ui.send({ type: 'screen', id: 'apps' });
  }

  private duckTimer?: ReturnType<typeof setInterval>;
  private duckBusyAt = 0;

  ngOnDestroy(): void {
    clearInterval(this.duckTimer);
    clearInterval(this.spotifyCheckTimer);
    document.removeEventListener('pointerdown', this.outsideListener, true);
    document.removeEventListener('pointerdown', this.unlockAudio, true);
    document.removeEventListener('keydown', this.unlockAudio, true);
    this.subscriptions.forEach((subscription) => subscription.unsubscribe());
    this.stopListening();
    this.stopSpeaking();
    this.voiceChannel?.close();
    void this.playerContext?.close().catch(() => undefined);
  }

  // =====================================================================
  // Conversa
  // =====================================================================

  send(text = this.draft): void {
    const clean = text.trim();
    if (!clean) return;
    // Um pedido novo sempre assume: para a fala atual e invalida respostas em andamento.
    this.stopSpeaking();
    const seq = ++this.requestSeq;
    this.draft = '';
    this.interim = '';
    this.push('user', clean);
    this.mood = 'thinking';
    this.bubble = 'Deixa eu ver…';
    this.changeDetector.detectChanges();
    setTimeout(() => { if (seq === this.requestSeq) void this.respond(clean, seq); }, 0);
  }

  /** "LUCKY" ouvido no meio de outra coisa: cala, descarta o que estava fazendo e escuta. */
  private interrupt(): void {
    this.cancelCurrent();
    this.armWake();
  }

  /** Cala a fala atual e descarta a resposta que ainda está a caminho (pedido antigo). */
  private cancelCurrent(): void {
    this.stopSpeaking();
    this.requestSeq++;
    if (this.mood === 'thinking') this.mood = 'idle';
  }

  clearChat(): void {
    this.messages = [];
    this.lastIntent = null;
    this.pending = null;
    this.lesson = null;
    this.awaitingSteps = null;
    this.saveChat();
    this.push('lucky', 'Conversa limpa. Em que posso ajudar?');
  }

  private async respond(text: string, seq: number): Promise<void> {
    this.activeSeq = seq;
    let intent = interpret(text);
    // Pedido de confirmação expirado (1 minuto) é descartado.
    if (this.pending && this.pending.expires < Date.now()) this.pending = null;

    // Aula de comando novo em andamento: as respostas (tela, botão, sim/não) são dela.
    if (this.lesson && this.lesson.expires < Date.now()) this.lesson = null;
    if (this.lesson && !this.pending && intent.type !== 'learnCommand' && !isOnlyWakeWord(text) && await this.continueLesson(text, intent)) return;

    // Pergunta aberta ("quais deseja desligar?"): "sim"/"não" vão para ela, não para a confirmação.
    if (intent.type === 'confirm' && (this.pending || !this.ui.activeForm) && !(this.choice && !this.pending)) {
      if (!this.pending) {
        this.reply({ text: intent.yes ? 'Não há nenhuma ação esperando confirmação agora.' : 'Tudo bem.' });
        return;
      }
      const pending = this.pending;
      this.pending = null;
      if (!intent.yes) {
        this.reply({ text: 'Cancelado. Não fiz nada.' });
        return;
      }
      if (pending.action) {
        this.reply(await pending.action());
        return;
      }
      intent = pending.intent!;
      await this.run(intent, true);
      return;
    }
    // Qualquer outro pedido cancela a confirmação pendente.
    this.pending = null;

    // Música (Spotify): "toca …", "pausa a música", "próxima", "volume da música 40"…
    const music = parseMusic(text, this.spotifyConnected);
    if (music) {
      this.reply(await this.musicReply(music));
      return;
    }

    // Pergunta aberta do LUCKY ("quais deseja desligar?"): a resposta é dela.
    if (this.choice && this.choice.expires < Date.now()) this.choice = null;
    if (this.choice && !isOnlyWakeWord(text)) {
      const choice = this.choice;
      this.choice = null;
      const answered = await choice.answer(normalize(this.cleanPhrase(text)));
      // null = não era resposta à pergunta: segue como pedido normal.
      if (answered) { this.reply(answered); return; }
    }
    // Intenção (o que você quis dizer), não só palavras: fome, calor, "apague tudo", "boa noite"…
    if (!this.ui.activeForm) {
      const meant = await this.understandIntention(text);
      if (meant) { this.reply(meant); return; }
    }

    // Modal aberto (cena, comando, dispositivo…): o LUCKY preenche os campos pelo que você fala.
    const form = this.ui.activeForm;
    if (form && !isOnlyWakeWord(text)) {
      if (/^(ajuda|o que (eu )?posso (dizer|falar)|como (eu )?preencho|o que eu falo)/.test(normalize(text))) {
        this.reply({ text: `Estou preenchendo ${form.title()}. Pode dizer, por exemplo:`, card: form.hints.map((hint) => ({ icon: 'mic-outline', label: `“${hint}”`, value: '' })) });
        return;
      }
      try {
        const filled = await form.apply(text);
        if (filled) { this.reply({ text: filled, ok: true }); return; }
      } catch {
        this.reply({ text: 'Não consegui mudar esse campo.', ok: false });
        return;
      }
    }

    // Comando "preencher campo" esperando o valor.
    if (this.awaitingField && this.awaitingField.expires < Date.now()) this.awaitingField = null;
    if (this.awaitingField && !isOnlyWakeWord(text)) {
      const waiting = this.awaitingField;
      this.awaitingField = null;
      if (/^(cancela|cancelar|deixa|esquece)\b/.test(normalize(text))) { this.reply({ text: 'Tudo bem.' }); return; }
      try {
        await this.fillScreenField(waiting.label, this.cleanPhrase(text).replace(/^./, (letter) => letter.toUpperCase()));
        this.reply({ text: `Preenchi ${waiting.label}.`, ok: true });
      } catch {
        this.reply({ text: `Não achei o campo ${waiting.label} na tela.`, ok: false });
      }
      return;
    }

    // "Edita a cena X" esperando as ações.
    if (this.awaitingSteps && this.awaitingSteps.expires < Date.now()) this.awaitingSteps = null;
    if (this.awaitingSteps && !isOnlyWakeWord(text)) {
      const waiting = this.awaitingSteps;
      this.awaitingSteps = null;
      const scene = this.scenesFile?.scenes.find((item) => item.id === waiting.sceneId);
      if (scene && !/^(nao|cancela|deixa|esquece)\b/.test(normalize(text))) { this.proposeSceneEdit(scene, waiting.mode, text); return; }
    }

    // Comandos e cenas criados na tela Automação têm prioridade.
    // Aparelho do Smart Life pelo nome: "liga a tomada da sala", "desliga o ventilador".
    const tuyaHit = sceneTalkFree(intent.type) ? this.matchTuya(text) : null;
    if (tuyaHit) {
      this.reply(await this.tuyaVoice(tuyaHit.device, tuyaHit.mode));
      return;
    }

    const sceneTalk = ['createScene', 'editScene', 'renameScene', 'deleteScene', 'learnCommand', 'newEditor', 'editDevice'].includes(intent.type);
    const custom = sceneTalk ? null : matchCustom(text, this.scenesFile);
    this.recordStat(!!custom?.command || !!custom?.scene || intent.type !== 'unknown');
    if (custom?.command) {
      if (custom.command.reply) this.reply({ text: custom.command.reply });
      if (custom.scene) {
        if (custom.command.reply) await this.waitSpeech();
        await this.run({ type: 'scene', id: custom.scene.id }, false);
      }
      return;
    }
    if (custom?.scene) {
      await this.run({ type: 'scene', id: custom.scene.id }, false);
      return;
    }

    if (intent.type === 'followUp') intent = this.resolveFollowUp(intent);
    await this.run(intent, false);
  }

  /** "Cria uma cena chamada X que…": mostra o que entendeu, pede "sim" e salva na Automação. */
  private async createSceneByVoice(intent: Extract<Intent, { type: 'createScene' }>, confirmed: boolean): Promise<void> {
    const name = intent.name.replace(/[.!?]+$/, '').replace(/^./, (letter) => letter.toUpperCase()).slice(0, 30);
    if (!intent.steps) {
      this.reply({ text: `O que a cena ${name} deve fazer?`, details: 'Exemplo: “cria uma cena chamada Jantar que acende a luz, toca a campainha e diz o jantar está servido”.' });
      return;
    }
    const { actions, ignored } = parseSceneActions(intent.steps);
    if (!actions.length) {
      this.reply({ text: 'Não entendi as ações dessa cena.', details: 'Use ações como: acender a luz, tocar a sirene, trancar a porta, abrir a câmera 1, ligar os alertas, esperar 5 segundos, dizer uma frase.', ok: false });
      return;
    }
    const exists = this.scenesFile?.scenes.find((scene) => normalize(scene.name) === normalize(name));
    const names = this.actionNames();
    const card: CardRow[] = actions.map((action, index) => ({ icon: 'checkmark-outline', label: `${index + 1}. ${actionLabel(action, names)}`, value: '' }));
    if (!confirmed) {
      this.pending = { intent, expires: Date.now() + 60000 };
      this.reply({
        text: `${exists ? 'Atualizar' : 'Salvar'} a cena ${name} com ${actions.length} ${actions.length === 1 ? 'ação' : 'ações'}?`,
        card,
        details: ignored.length ? `Não entendi: “${ignored.join('”, “')}”. O resto está acima. Responda “sim” ou “não”.` : 'Responda “sim” ou “não”.',
      });
      return;
    }
    const file = structuredClone(this.scenesFile ?? (await this.scenesService.load()));
    const scene: Scene = exists
      ? { ...structuredClone(exists), actions }
      : { id: newId(), name, icon: 'sparkles-outline', phrases: [], actions, confirm: false, showButton: false };
    file.scenes = exists ? file.scenes.map((item) => (item.id === exists.id ? scene : item)) : [...file.scenes, scene];
    try {
      await this.scenesService.save(file);
      this.reply({ text: `Cena ${name} ${exists ? 'atualizada' : 'criada'}! É só dizer “Lucky, modo ${name.toLowerCase()}”.`, ok: true, details: 'Ela também aparece em Automação e como botão aqui.' });
    } catch {
      this.reply({ text: 'Não consegui salvar a cena: a ponte não respondeu.', ok: false });
    }
  }

  // =====================================================================
  // Smart Life por voz
  // =====================================================================

  /** Aparelhos que dá para ligar/desligar por voz: Smart Life (nuvem) e cadastrados com controle local. */
  private tuyaDevices: Array<{ id: string; name: string; source: 'tuya' | 'local' }> = [];

  private loadTuyaDevices(): void {
    const tuya = firstValueFrom(this.http.get<{ devices?: Array<{ id: string; name: string; switchCode: string | null }> }>(`${this.cameraUrl}/tuya/cache`)).catch(() => ({ devices: [] }));
    const local = firstValueFrom(this.http.get<{ devices?: Array<{ id: string; name: string; platform?: string }> }>(`${this.cameraUrl}/devices`)).catch(() => ({ devices: [] }));
    void Promise.all([tuya, local]).then(([cloud, home]) => {
      this.tuyaDevices = [
        ...(home.devices ?? []).filter((device) => device.platform && device.platform !== 'none').map((device) => ({ id: device.id, name: device.name, source: 'local' as const })),
        ...(cloud.devices ?? []).filter((device) => device.switchCode).map((device) => ({ id: device.id, name: device.name, source: 'tuya' as const })),
      ];
    });
  }

  /** "liga/desliga/alterna <nome do aparelho>" — o nome mais longo que aparecer na frase vence. */
  private matchTuya(text: string): { device: { id: string; name: string; source: 'tuya' | 'local' }; mode: 'on' | 'off' | 'toggle' } | null {
    if (!this.tuyaDevices.length) return null;
    const said = normalize(text).replace(/^(ei |hey )?(lucky|luke|luk|luc|luck|lucki|luki|luky|lukey|luqui|luque|look|kyro|kiro|kairo|cairo|quiro|kayro|kaíro|kyros|kiros|lucky|aurom|aurao|aaron|aurora|auro)\s*/, '');
    const mode = /^(desliga|desligar|desligue|apaga|apagar|apague|desativa|desativar|desative)\b/.test(said) ? 'off'
      : /^(liga|ligar|ligue|acende|acender|acenda|ativa|ativar|ative)\b/.test(said) ? 'on'
        : /^(alterna|alternar|inverte|aciona|acionar)\b/.test(said) ? 'toggle' : null;
    if (!mode) return null;
    const candidates = this.tuyaDevices
      .map((device) => ({ device, name: normalize(device.name) }))
      .filter(({ name }) => name.length >= 3 && ` ${said} `.includes(` ${name} `))
      .sort((a, b) => b.name.length - a.name.length);
    return candidates[0] ? { device: candidates[0].device, mode } : null;
  }

  private async tuyaVoice(device: { id: string; name: string; source: 'tuya' | 'local' }, mode: 'on' | 'off' | 'toggle'): Promise<Reply> {
    try {
      const result = device.source === 'local'
        ? await firstValueFrom(this.http.post<{ on: boolean | null }>(`${this.cameraUrl}/devices/command`, { id: device.id, action: mode }))
        : await firstValueFrom(this.http.post<{ on: boolean }>(`${this.cameraUrl}/tuya/command`, { id: device.id, value: mode === 'toggle' ? 'toggle' : mode === 'on' }));
      const on = result.on ?? (mode === 'toggle' ? null : mode === 'on');
      return { text: on === null ? `Comando enviado para ${device.name}.` : `${device.name} ${on ? 'ligado' : 'desligado'}.`, ok: true };
    } catch (error) {
      const message = (error as { error?: { error?: string } })?.error?.error;
      return { text: `Não consegui acionar ${device.name}.`, details: message || 'O Smart Life não respondeu.', ok: false };
    }
  }

  // =====================================================================
  // Aprender comandos novos (tela + botão) e editar cenas por voz
  // =====================================================================

  private cleanPhrase(text: string): string {
    return text.trim().replace(/^(ei |hey )?(lu+qu[ií]+|lúqu[ií]+|luqúi|lu+kk?[iy]|lucky|luke|luk|luc|luck|lucki|luki|luky|lukey|luqui|luque|look|kyro|kiro|kairo|cairo|quiro|kayro|kaíro|kyros|kiros|lucky|aurom|áuron|aurora|auro)[,!.\s]*/i, '').replace(/[.!?]+$/, '').trim().toLowerCase();
  }

  private screenLabel(id: string | undefined): string {
    return SCREENS.find((screen) => screen.id === id)?.label ?? id ?? '';
  }

  /** Começa a aula: "aprenda o comando testar chip leitor". */
  private startLesson(phrase: string): void {
    const clean = this.cleanPhrase(phrase);
    if (!clean) {
      this.lesson = { phrase: '', step: 'phrase', expires: Date.now() + 180000 };
      this.reply({ text: 'Claro! Qual frase você vai falar para esse comando?', details: 'Exemplo: “testar chip leitor”.' });
      return;
    }
    this.lesson = { phrase: clean, step: 'screen', expires: Date.now() + 180000 };
    this.askLessonScreen();
  }

  private askLessonScreen(): void {
    this.reply({
      text: `Em qual tela fica “${this.lesson?.phrase}”?`,
      details: 'Toque numa opção ou fale o nome da tela.',
      options: ['Esta tela', ...SCREENS.map((screen) => screen.label)],
    });
  }

  /** Responde a um passo da aula. Devolve false se a frase não era para a aula (aí segue o fluxo normal). */
  private async continueLesson(text: string, intent: Intent): Promise<boolean> {
    const lesson = this.lesson!;
    lesson.expires = Date.now() + 180000;
    const said = normalize(text);
    const yes = intent.type === 'confirm' ? intent.yes : /^(sim|claro|pode|quero|ok|bora|vamos|isso|ensinar|vou ensinar|salva|salvar|confirmo)\b/.test(said) ? true : null;
    if (/^(cancela|cancelar|esquece|deixa pra la|para de aprender|pare)\b/.test(said) || (yes === false && lesson.step !== 'confirm')) {
      this.lesson = null;
      this.reply({ text: 'Tudo bem, deixei para lá.' });
      return true;
    }
    switch (lesson.step) {
      case 'phrase':
        lesson.phrase = this.cleanPhrase(text);
        lesson.step = 'screen';
        this.askLessonScreen();
        return true;
      case 'offer':
        if (yes) { lesson.step = 'screen'; this.askLessonScreen(); return true; }
        this.lesson = null;
        return false;
      case 'screen': {
        const screen = /^(essa|esta|nessa|nesta)( tela)?$|^(aqui|tela atual|a atual|onde estou)$/.test(said) ? this.ui.currentScreen : findScreen(text);
        if (!screen) {
          if (intent.type !== 'unknown' && intent.type !== 'confirm') { this.lesson = null; return false; }
          this.reply({ text: 'Não achei essa tela. Escolha uma destas:', options: SCREENS.map((item) => item.label) });
          return true;
        }
        lesson.screen = screen;
        this.bubble = `Abrindo ${this.screenLabel(screen)}…`;
        this.changeDetector.detectChanges();
        this.ui.send({ type: 'screen', id: screen });
        await this.delay(1100);
        lesson.buttons = this.screenButtons();
        lesson.fields = this.screenFields();
        if (!lesson.buttons.length && !lesson.fields.length) {
          lesson.button = '';
          lesson.step = 'confirm';
          this.askLessonConfirm();
          return true;
        }
        lesson.step = 'button';
        this.reply({
          text: `Abri ${this.screenLabel(screen)}. O que eu faço quando você disser “${lesson.phrase}”? Aperto um botão ou mudo um campo?`,
          details: 'Botões aparecem pelo nome; campos começam com “Campo:”. Se for só para abrir a tela, escolha “Só abrir a tela”.',
          options: this.lessonOptions(lesson),
        });
        return true;
      }
      case 'button': {
        let button: string | null = null;
        if (/^(so abrir|apenas abrir|so a tela|nenhum|nenhum botao|nao apertar|so abre)/.test(said)) button = '';
        else if (/^(voltar|volta|tela anterior)/.test(said)) button = '@voltar';
        else if (/^(fechar|fecha|feche)/.test(said)) button = '@fechar';
        else {
          // Campo? ("Campo: Nome", "campo nome", ou o nome de um campo que não é botão)
          const fieldSaid = text.replace(/^campo\s*:?\s*/i, '');
          const fieldLabel = /^campo\b/i.test(text) || !bestMatch(text, lesson.buttons ?? [])
            ? bestMatch(fieldSaid, (lesson.fields ?? []).map((field) => field.label)) : null;
          const field = fieldLabel ? lesson.fields!.find((item) => item.label === fieldLabel) : undefined;
          if (field) {
            lesson.field = field;
            lesson.step = 'value';
            this.askFieldValue(field);
            return true;
          }
          button = bestMatch(text, lesson.buttons ?? []);
        }
        if (button === null) {
          if (intent.type !== 'unknown' && intent.type !== 'confirm') { this.lesson = null; return false; }
          this.reply({ text: 'Não achei esse botão ou campo nesta tela. Escolha um:', options: this.lessonOptions(lesson) });
          return true;
        }
        lesson.button = button;
        lesson.step = 'confirm';
        this.askLessonConfirm();
        return true;
      }
      case 'value': {
        const field = lesson.field!;
        if (/^(perguntar|pergunta|pergunte)( na hora| toda vez| sempre)?$/.test(said)) lesson.value = '?';
        else if (field.kind === 'check') lesson.value = /^(desmarcar|desmarca|nao|desligar|desativar|tirar)/.test(said) ? 'desmarcar' : 'marcar';
        else if (field.kind === 'select') {
          const option = bestMatch(text, field.options ?? []);
          if (!option) { this.askFieldValue(field); return true; }
          lesson.value = option;
        } else lesson.value = text.trim().replace(/^(coloca|coloque|escreve|escreva|com|o valor|valor)\s+/i, '');
        lesson.step = 'confirm';
        this.askLessonConfirm();
        return true;
      }
      case 'confirm':
        if (yes === null) { this.askLessonConfirm(); return true; }
        if (!yes) { this.lesson = null; this.reply({ text: 'Cancelado. Não salvei nada.' }); return true; }
        await this.saveLesson();
        return true;
    }
  }

  private lessonButtonLabel(button: string | undefined): string {
    if (button === '@voltar') return 'voltar à tela anterior';
    if (button === '@fechar') return 'fechar a janela aberta';
    return button || 'nenhum (só abrir)';
  }

  /** Opções da aula: abrir/voltar/fechar, botões e campos da tela (ou da janela aberta). */
  private lessonOptions(lesson: NonNullable<LuckyAssistantComponent['lesson']>): string[] {
    return ['Só abrir a tela', 'Voltar à tela anterior', 'Fechar a janela aberta', ...(lesson.buttons ?? []).slice(0, 20), ...(lesson.fields ?? []).slice(0, 16).map((field) => `Campo: ${field.label}`)];
  }

  private askFieldValue(field: ScreenField): void {
    const options = field.kind === 'check' ? ['Marcar', 'Desmarcar'] : field.kind === 'select' ? [...(field.options ?? []).slice(0, 20), 'Perguntar na hora'] : ['Perguntar na hora'];
    this.reply({
      text: field.kind === 'check' ? `Marco ou desmarco “${field.label}”?` : `O que eu coloco em “${field.label}”?`,
      details: field.kind === 'text' ? 'Fale o valor (ex.: “Jantar”) ou escolha “Perguntar na hora” para eu perguntar toda vez.' : undefined,
      options,
    });
  }

  private askLessonConfirm(): void {
    const lesson = this.lesson!;
    if (lesson.field) {
      const value = lesson.value === '?' ? 'pergunto o valor na hora' : lesson.field.kind === 'check' ? `${lesson.value} a opção` : `coloco “${lesson.value}”`;
      this.reply({
        text: `Confirma? Quando você disser “${lesson.phrase}”, eu abro ${this.screenLabel(lesson.screen)} e ${value} em “${lesson.field.label}”.`,
        card: [
          { icon: 'mic-outline', label: 'Você fala', value: `“${lesson.phrase}”` },
          { icon: 'apps-outline', label: 'Tela', value: this.screenLabel(lesson.screen) },
          { icon: 'create-outline', label: 'Campo', value: lesson.field.label },
          { icon: 'text-outline', label: 'Valor', value: lesson.value === '?' ? 'perguntar na hora' : lesson.value ?? '' },
        ],
        options: ['Sim, salvar', 'Não'],
      });
      return;
    }
    this.reply({
      text: lesson.button?.startsWith('@')
        ? `Confirma? Quando você disser “${lesson.phrase}”, eu ${lesson.button === '@voltar' ? 'volto para a tela anterior' : 'fecho a janela aberta (ou volto de tela)'}.`
        : `Confirma? Quando você disser “${lesson.phrase}”, eu abro ${this.screenLabel(lesson.screen)}${lesson.button ? ` e aperto “${lesson.button}”` : ''}.`,
      card: [
        { icon: 'mic-outline', label: 'Você fala', value: `“${lesson.phrase}”` },
        { icon: 'apps-outline', label: 'Tela', value: this.screenLabel(lesson.screen) },
        { icon: 'hand-left-outline', label: 'Botão', value: this.lessonButtonLabel(lesson.button) },
      ],
      options: ['Sim, salvar', 'Não'],
    });
  }

  private async saveLesson(): Promise<void> {
    const lesson = this.lesson!;
    this.lesson = null;
    const actions: SceneAction[] = lesson.field
      ? [{ type: 'goScreen', text: lesson.screen }, { type: 'setField', text: joinField(lesson.screen!, lesson.field.label, lesson.value ?? '?') }]
      : lesson.button?.startsWith('@')
      ? [{ type: 'goBack' }]
      : [{ type: 'goScreen', text: lesson.screen }, ...(lesson.button ? [{ type: 'pressButton' as const, text: joinButton(lesson.screen!, lesson.button) }] : [])];
    const name = lesson.phrase.charAt(0).toUpperCase() + lesson.phrase.slice(1, 30);
    const existing = this.scenesFile?.scenes.find((scene) => normalize(scene.name) === normalize(name) || scene.phrases.some((p) => normalize(p) === normalize(lesson.phrase)));
    const scene: Scene = existing
      ? { ...structuredClone(existing), actions }
      : { id: newId(), name, icon: 'school-outline', phrases: [lesson.phrase], actions, confirm: false, showButton: false };
    try {
      await this.saveScenes((file) => { file.scenes = existing ? file.scenes.map((item) => (item.id === scene.id ? scene : item)) : [...file.scenes, scene]; });
      this.pending = { intent: { type: 'scene', id: scene.id }, expires: Date.now() + 60000 };
      this.reply({ text: `Aprendi! É só dizer “Lucky, ${lesson.phrase}”. Quer que eu faça agora?`, ok: true, details: 'Fica salvo em Automação, onde você pode editar.', options: ['Sim', 'Não'] });
    } catch {
      this.reply({ text: 'Não consegui salvar: a ponte não respondeu.', ok: false });
    }
  }

  /** Onde procurar controles: a janela aberta por cima (se houver) ou a tela. */
  private controlsRoot(): HTMLElement | null {
    const dialogs = [...document.querySelectorAll<HTMLElement>('.page-content [role="dialog"]')]
      .filter((element) => !element.closest('app-lucky-assistant, .lucky-host') && element.getClientRects().length > 0 && !element.parentElement?.closest('[role="dialog"]'));
    return dialogs[dialogs.length - 1] ?? document.querySelector<HTMLElement>('.page-content');
  }

  /** Nome do campo como aparece na tela ("NOME DA CENA" → "Nome da cena"). */
  private fieldLabel(element: HTMLElement): string {
    const own = element.closest('label');
    let text = own ? (own.innerText || '').split('\n').map((line) => line.trim()).find(Boolean) ?? '' : '';
    if (!text && element.id) text = (document.querySelector<HTMLElement>(`label[for="${element.id}"]`)?.innerText ?? '').trim();
    if (!text) {
      const field = element.closest<HTMLElement>('.field');
      text = field ? (field.innerText || '').split('\n').map((line) => line.trim()).find(Boolean) ?? '' : '';
    }
    if (!text) text = element.getAttribute('aria-label') || element.getAttribute('placeholder') || element.getAttribute('name') || '';
    text = text.replace(/[↵*:]+/g, '').replace(/\s+/g, ' ').trim();
    return text === text.toUpperCase() ? text.charAt(0) + text.slice(1).toLowerCase() : text;
  }

  /** Campos visíveis (texto, número, lista, caixa de marcar), com nome e opções. */
  private screenFields(): ScreenField[] {
    const root = this.controlsRoot();
    if (!root) return [];
    const fields: ScreenField[] = [];
    root.querySelectorAll<HTMLElement>('input, select, textarea').forEach((element) => {
      if (element.closest('app-lucky-assistant, .lucky-host') || element.getClientRects().length === 0) return;
      const input = element as HTMLInputElement;
      if (input.disabled || ['hidden', 'button', 'submit', 'range', 'file', 'color'].includes(input.type)) return;
      const label = this.fieldLabel(element).slice(0, 40);
      if (label.length < 2 || fields.some((field) => field.label === label)) return;
      if (element instanceof HTMLSelectElement) {
        fields.push({ label, kind: 'select', options: [...element.options].map((option) => option.text.trim()).filter(Boolean) });
      } else if (input.type === 'checkbox' || input.type === 'radio') {
        fields.push({ label, kind: 'check' });
      } else {
        fields.push({ label, kind: 'text' });
      }
    });
    return fields;
  }

  /** Preenche um campo pelo nome (espera a tela/janela abrir, até ~4 s). */
  private async fillScreenField(label: string, value: string): Promise<void> {
    const wanted = normalize(label);
    for (let i = 0; i < 20; i++) {
      await this.delay(200);
      const root = this.controlsRoot();
      const element = [...(root?.querySelectorAll<HTMLElement>('input, select, textarea') ?? [])]
        .find((item) => !item.closest('app-lucky-assistant, .lucky-host') && item.getClientRects().length > 0 && normalize(this.fieldLabel(item)) === wanted);
      if (!element) continue;
      if (element instanceof HTMLSelectElement) {
        const option = [...element.options].find((item) => normalize(item.text) === normalize(value)) ?? [...element.options].find((item) => normalize(item.text).includes(normalize(value)));
        if (!option) throw new Error('opção não encontrada');
        element.value = option.value;
        element.dispatchEvent(new Event('change', { bubbles: true }));
        return;
      }
      const input = element as HTMLInputElement;
      if (input.type === 'checkbox' || input.type === 'radio') {
        const want = !/^(desmarcar|desmarca|nao|desligar|desativar)/.test(normalize(value));
        if (input.checked !== want) input.click();
        return;
      }
      input.focus();
      input.value = value;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
      // Campos de lista ("Ex.: hora do filme ↵") só guardam com Enter.
      if (/↵/.test(input.placeholder || '')) input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      input.blur();
      return;
    }
    throw new Error('campo não encontrado');
  }

  /** Textos dos botões visíveis na tela aberta (fora do próprio LUCKY). */
  private screenButtons(): string[] {
    const found = new Set<string>();
    const root = this.controlsRoot();
    root?.querySelectorAll<HTMLElement>('button, ion-button, [role="button"]').forEach((element) => {
      if (element.closest('app-lucky-assistant, .lucky-host')) return;
      if (element.offsetParent === null || (element as HTMLButtonElement).disabled || element.getAttribute('disabled') !== null) return;
      const label = this.buttonText(element);
      if (label.length >= 2 && label.length <= 40) found.add(label);
    });
    return [...found];
  }

  /** Nome curto do botão: 1ª linha do texto (cards grandes como "Nova cena…"), ou aria-label/title nos só-ícone. */
  private buttonText(element: HTMLElement): string {
    const firstLine = (element.innerText || '').split('\n').map((line) => line.trim()).find(Boolean) ?? '';
    return (firstLine || element.getAttribute('aria-label') || element.title || '').replace(/\s+/g, ' ').trim();
  }

  /** Fecha a janela (modal) aberta na tela, se houver. */
  private closeOpenDialog(): boolean {
    // A janela que está por cima, de verdade (a que a pessoa vê), e não uma escondida dentro dela.
    const outside = (element: Element | null | undefined) => (element && !element.closest('app-lucky-assistant, .lucky-host') ? element as HTMLElement : null);
    const top = document.elementFromPoint(window.innerWidth / 2, window.innerHeight / 2);
    const topScrim = outside(top?.closest('.scrim'));
    let dialog = outside(top?.closest('[role="dialog"]'))
      ?? outside(topScrim?.querySelector('[role="dialog"]'))
      ?? topScrim;
    if (dialog) {
      // Sobe até a janela mais externa (ex.: detalhes do dispositivo, não um painel dentro dele).
      let parent = outside(dialog.parentElement?.closest('[role="dialog"]'));
      while (parent) { dialog = parent; parent = outside(dialog.parentElement?.closest('[role="dialog"]')); }
    } else {
      const dialogs = [...document.querySelectorAll<HTMLElement>('[role="dialog"], .scrim')]
        .filter((element) => outside(element) && getComputedStyle(element).display !== 'none' && element.getClientRects().length > 0 && !element.parentElement?.closest('[role="dialog"]'));
      dialog = dialogs[dialogs.length - 1] ?? null;
    }
    if (!dialog) return false;
    // Em ordem de preferência (um seletor por vez: "Atualizar" vem antes do "Fechar" no cabeçalho).
    const close = dialog.querySelector<HTMLElement>('[aria-label^="Fechar"]')
      ?? dialog.querySelector<HTMLElement>('[title^="Fechar"]')
      ?? [...dialog.querySelectorAll<HTMLElement>('button')].find((button) => /^(fechar|cancelar|voltar|concluir)$/i.test(button.innerText.trim()))
      ?? dialog.querySelector<HTMLElement>('button.close');
    if (close) { close.click(); return true; }
    if (dialog.classList.contains('scrim')) { dialog.click(); return true; }
    return false;
  }

  /** Aperta o botão pelo texto (espera a tela abrir, até ~4 s). */
  private async pressScreenButton(label: string): Promise<void> {
    const wanted = normalize(label);
    for (let i = 0; i < 20; i++) {
      await this.delay(200);
      const candidates = [...document.querySelectorAll<HTMLElement>('.page-content button, .page-content ion-button, .page-content [role="button"]')]
        .filter((element) => !element.closest('app-lucky-assistant, .lucky-host') && element.offsetParent !== null);
      const target = candidates.find((element) => normalize(this.buttonText(element)) === wanted)
        ?? candidates.find((element) => normalize(element.innerText || '').includes(wanted));
      if (target) { target.click(); return; }
    }
    throw new Error('botão não encontrado');
  }

  private async saveScenes(change: (file: ScenesFile) => void): Promise<void> {
    const file = structuredClone(this.scenesFile ?? (await this.scenesService.load()));
    change(file);
    await this.scenesService.save(file);
  }

  /** Acha a cena pelo começo da frase ("expandir camera 1 para …") e devolve o resto. */
  private findSceneIn(rest: string): { scene: Scene; remainder: string } | null {
    const words = rest.trim().split(/\s+/);
    const said = normalize(rest).replace(/^(modo|a cena|cena)\s+/, '');
    const offset = normalize(rest).split(' ').length - said.split(' ').length;
    // Pelo número do card: "cena 2 …", "numero 2", "dois"
    const byNumber = /^(?:numero\s+|n\s+)?(\d{1,2}|um|uma|dois|duas|tres|quatro|cinco|seis|sete|oito|nove|dez|primeira|segunda|terceira|ultima)(?:\s|$)/.exec(said);
    if (byNumber) {
      const list = this.scenesFile?.scenes ?? [];
      const index = spokenIndex(byNumber[1], list.length);
      if (index !== null) {
        const extra = said.startsWith('numero ') || said.startsWith('n ') ? 2 : 1;
        return { scene: list[index], remainder: words.slice(offset + extra).join(' ').trim() };
      }
    }
    const scenes = [...(this.scenesFile?.scenes ?? [])].sort((a, b) => b.name.length - a.name.length);
    for (const scene of scenes) {
      const name = normalize(scene.name);
      if (said === name || said.startsWith(name + ' ')) {
        return { scene, remainder: words.slice(offset + name.split(' ').length).join(' ').trim() };
      }
    }
    return null;
  }

  private sceneNotFound(name: string): Reply {
    const list = (this.scenesFile?.scenes ?? []).map((scene) => scene.name);
    return { text: `Não achei a cena “${name}”.`, details: list.length ? `Suas cenas: ${list.join(', ')}.` : 'Você ainda não tem cenas.', ok: false };
  }

  /** Editar, renomear e excluir cenas por voz — sempre mostra o que muda e pede "sim". */
  private sceneByVoice(intent: Extract<Intent, { type: 'editScene' | 'renameScene' | 'deleteScene' }>): void {
    if (intent.type === 'deleteScene') {
      const found = this.findSceneIn(intent.name);
      if (!found) { this.reply(this.sceneNotFound(intent.name)); return; }
      const scene = found.scene;
      this.pending = {
        expires: Date.now() + 60000,
        action: async () => {
          await this.saveScenes((file) => {
            file.scenes = file.scenes.filter((item) => item.id !== scene.id);
            file.commands = file.commands.map((command) => (command.sceneId === scene.id ? { ...command, sceneId: undefined } : command));
          });
          return { text: `Cena ${scene.name} excluída.`, ok: true };
        },
      };
      this.reply({ text: `A cena ${scene.name} tem ${scene.actions.length} ${scene.actions.length === 1 ? 'ação' : 'ações'}. Deseja realmente excluir a cena ${scene.name}? Sim ou não?`, card: this.actionsCard(scene.actions), options: ['Sim, excluir', 'Não'] });
      return;
    }
    if (intent.type === 'renameScene') {
      const found = this.findSceneIn(intent.from);
      if (!found) { this.reply(this.sceneNotFound(intent.from)); return; }
      const scene = found.scene;
      const to = intent.to.replace(/[.!?]+$/, '').replace(/^./, (letter) => letter.toUpperCase()).slice(0, 30);
      this.pending = {
        expires: Date.now() + 60000,
        action: async () => {
          await this.saveScenes((file) => { file.scenes = file.scenes.map((item) => (item.id === scene.id ? { ...item, name: to } : item)); });
          return { text: `Pronto: a cena agora se chama ${to}. Diga “Lucky, modo ${to.toLowerCase()}”.`, ok: true };
        },
      };
      this.reply({ text: `Deseja realmente renomear a cena ${scene.name} para ${to}? Sim ou não?`, options: ['Sim', 'Não'] });
      return;
    }
    const found = this.findSceneIn(intent.rest);
    if (!found) { this.reply(this.sceneNotFound(intent.rest.split(/\s+(?:para|pra|que|com)\s+/)[0])); return; }
    const steps = found.remainder.replace(/^(?:para|pra|que|com|:|,)\s*/i, '').replace(/^(?:fazer|faca|faça|passar a|passa a)\s+/i, '').trim();
    if (!steps && intent.mode === 'replace') {
      this.ui.openEditor({ kind: 'scene', id: found.scene.id });
      this.reply({
        text: `Abri a cena ${found.scene.name}. Pode ditar o que mudar.`,
        details: 'Ex.: “nome Jantar”, “ícone lua”, “adiciona acender a luz”, “remove a ação 2”, “frase hora do jantar”, “testar”, “concluir”.',
      });
      return;
    }
    if (!steps) {
      this.awaitingSteps = { sceneId: found.scene.id, mode: intent.mode, expires: Date.now() + 120000 };
      this.reply({
        text: intent.mode === 'add' ? `O que eu adiciono na cena ${found.scene.name}?` : `O que a cena ${found.scene.name} deve fazer agora?`,
        card: this.actionsCard(found.scene.actions),
        details: 'Hoje ela faz o que está acima. Exemplo: “abrir a câmera 2 e tocar a campainha”.',
      });
      return;
    }
    this.proposeSceneEdit(found.scene, intent.mode, steps);
  }

  private actionsCard(actions: SceneAction[]): CardRow[] {
    const names = this.actionNames();
    return actions.map((action, index) => ({ icon: 'checkmark-outline', label: `${index + 1}. ${actionLabel(action, names)}`, value: '' }));
  }

  /** Mostra como a cena vai ficar e pede "sim" antes de salvar. */
  private proposeSceneEdit(scene: Scene, mode: 'replace' | 'add', steps: string): void {
    const { actions, ignored } = parseSceneActions(steps);
    if (!actions.length) {
      this.reply({ text: 'Não entendi as ações.', details: 'Use ações como: abrir a câmera 2, acender a luz, tocar a sirene, trancar a porta, esperar 5 segundos, dizer uma frase.', ok: false });
      return;
    }
    const next = mode === 'add' ? [...scene.actions, ...actions] : actions;
    this.pending = {
      expires: Date.now() + 60000,
      action: async () => {
        await this.saveScenes((file) => { file.scenes = file.scenes.map((item) => (item.id === scene.id ? { ...item, actions: next } : item)); });
        return { text: `Cena ${scene.name} atualizada! Agora ela tem ${next.length} ${next.length === 1 ? 'ação' : 'ações'}.`, ok: true };
      },
    };
    this.reply({
      text: `A cena ${scene.name} vai ficar como abaixo. Deseja realmente ${mode === 'add' ? 'adicionar' : 'trocar'} as ações? Sim ou não?`,
      card: this.actionsCard(next),
      details: ignored.length ? `Não entendi: “${ignored.join('”, “')}”. Responda “sim” ou “não”.` : 'Responda “sim” ou “não”.',
      options: ['Sim, salvar', 'Não'],
    });
  }

  /**
   * "editar dispositivo 2" / "dispositivo Relé": a mesma ordem dos cards da tela
   * (Central LUCKY, DVRs e depois os cadastrados).
   */
  private async openDeviceByVoice(ref: string): Promise<Reply> {
    let cards: Array<{ id: string; name: string }> = [{ id: 'central', name: 'Central LUCKY' }];
    try {
      const [devices, status] = await Promise.all([
        firstValueFrom(this.http.get<{ devices: Array<{ id: string; name: string }> }>(`${this.cameraUrl}/devices`, { timeout: 4000 } as object)),
        firstValueFrom(this.http.get<{ sites: Array<{ slot: number; name: string }> }>(`${this.cameraUrl}/status`, { timeout: 4000 } as object)).catch(() => ({ sites: [] })),
      ]);
      cards = [...cards, ...status.sites.map((site) => ({ id: `dvr-${site.slot}`, name: `DVR ${site.name}` })), ...devices.devices];
    } catch {
      return { text: 'Não consegui ler os dispositivos: a ponte não respondeu.', ok: false };
    }
    const said = normalize(ref).replace(/^(numero|n)\s+/, '');
    const index = spokenIndex(said.split(' ')[0], cards.length);
    const card = index !== null ? cards[index] : cards.find((item) => normalize(item.name) === said) ?? cards.find((item) => normalize(item.name).includes(said));
    if (!card) return { text: `Não achei o dispositivo ${ref}.`, details: cards.map((item, i) => `${i + 1}. ${item.name}`).join(' · '), ok: false };
    this.ui.openEditor({ kind: 'device', id: card.id });
    const fixed = card.id === 'central' || card.id.startsWith('dvr-');
    return fixed
      ? { text: `Abri os detalhes de ${card.name}.` }
      : { text: `Abri ${card.name}. Pode ditar o que mudar.`, details: 'Ex.: “nome …”, “cômodo …”, “IP …”, “componentes …”, “testar conexão”, “salvar”.' };
  }

  // =====================================================================
  // Preferências aprendidas pela conversa
  // =====================================================================

  prefs: { nickname?: string; greetTemp?: boolean; short?: boolean; quietNight?: boolean } = {};

  private loadPrefs2(): void {
    this.http.get<{ prefs?: LuckyAssistantComponent['prefs'] }>(`${this.cameraUrl}/learn`).subscribe({ next: (data) => { this.prefs = data.prefs ?? {}; }, error: () => undefined });
  }

  private async savePreference(key: 'nickname' | 'greetTemp' | 'short' | 'quietNight', value: string | boolean): Promise<Reply> {
    const result = await firstValueFrom(this.http.post<{ prefs: LuckyAssistantComponent['prefs'] }>(`${this.cameraUrl}/learn/pref`, { key, value }));
    this.prefs = result.prefs ?? {};
    if (key === 'nickname') {
      // "Qual é o meu nome?" também passa a saber.
      void firstValueFrom(this.http.post(`${this.cameraUrl}/learn`, { question: 'meu nome', answer: `Seu nome é ${value}.` })).catch(() => undefined);
    }
    const texts: Record<string, string> = {
      nickname: `Combinado, vou te chamar de ${value}.`,
      greetTemp: value ? 'Combinado: no bom dia, boa tarde e boa noite eu falo a temperatura.' : 'Combinado: não falo mais a temperatura quando você me cumprimentar.',
      short: value ? 'Combinado: vou responder de forma mais curta.' : 'Combinado: vou responder com mais detalhes.',
      quietNight: value ? 'Combinado: das 22h às 7h eu só escrevo, sem falar.' : 'Combinado: volto a falar à noite também.',
    };
    return { text: texts[key], ok: true, details: 'Fica salvo em Aprendizado → Preferências; dá para mudar lá.' };
  }

  /** Conta pedidos entendidos/não entendidos por dia (tela de IA: "Precisão"). */
  private recordStat(ok: boolean): void {
    try {
      const data = JSON.parse(localStorage.getItem('lucky.stats') || '{}') as { days?: Record<string, { ok: number; miss: number }> };
      const days = data.days ?? {};
      const key = new Date().toISOString().slice(0, 10);
      const day = days[key] ?? { ok: 0, miss: 0 };
      if (ok) day.ok++; else day.miss++;
      days[key] = day;
      const keep = Object.keys(days).sort().slice(-7);
      localStorage.setItem('lucky.stats', JSON.stringify({ days: Object.fromEntries(keep.map((k) => [k, days[k]])) }));
    } catch { /* ignorado */ }
  }

  /** Espera o LUCKY terminar de falar (para a cena começar depois da resposta). */
  private async waitSpeech(): Promise<void> {
    for (let i = 0; i < 100 && (this.mood === 'speaking' || this.player); i++) await this.delay(150);
  }

  /** Botão de cena (tela Início ou ▶ Executar na Automação). */
  /** Tira a cena da tela do Lucky IA (continua na Automação e por voz). */
  async hideSceneButton(scene: Scene): Promise<void> {
    const file = structuredClone(this.scenesFile ?? (await this.scenesService.load()));
    file.scenes = file.scenes.map((item) => (item.id === scene.id ? { ...item, showButton: false } : item));
    try {
      await this.scenesService.save(file);
      this.push('event', `“${scene.name}” saiu desta tela. Continua em Automação e por voz; para voltar, edite a cena e marque “Mostrar como botão”.`);
    } catch {
      this.push('event', 'Não consegui salvar: a ponte não respondeu.');
    }
  }

  runSceneButton(scene: Scene, confirmed = false): void {
    this.stopSpeaking();
    const seq = ++this.requestSeq;
    this.push('user', `▶ ${scene.name}`);
    this.mood = 'thinking';
    this.changeDetector.detectChanges();
    this.activeSeq = seq;
    void this.run({ type: 'scene', id: scene.id }, confirmed);
  }

  /** Executa as ações da cena em ordem e conta o que deu certo. */
  /** Executa as ações da cena em ordem e conta o que deu certo. depth evita cena chamando cena em loop. */
  private async runUserScene(scene: Scene, depth = 0): Promise<Reply> {
    const card: CardRow[] = [];
    const spoken: string[] = [];
    const names = this.actionNames();
    const vision = (body: object) => firstValueFrom(this.http.post(`${this.cameraUrl}/vision`, body));
    for (const action of scene.actions) {
      const label = actionLabel(action, names);
      try {
        switch (action.type) {
          // Casa (Arduino)
          case 'led': await this.arduino('led'); this.ledOnUntil = Date.now() + 3000; break;
          case 'sound': await this.arduino(`som${action.value ?? 0}`); await this.delay(900); break;
          case 'melody': await this.arduino('beep'); await this.delay(1500); break;
          case 'volume': await this.setVolume(action.value ?? 3); break;
          case 'doorOpen': if (this.door !== 'open') { await this.arduino('servo'); this.door = 'open'; await this.delay(900); } break;
          case 'doorClose': if (this.door !== 'locked') { await this.arduino('servo'); this.door = 'locked'; await this.delay(900); } break;
          case 'doorToggle': await this.arduino('servo'); this.door = this.door === 'open' ? 'locked' : 'open'; await this.delay(900); break;
          case 'arduinoTest': await this.arduino('selftest'); await this.delay(1500); break;
          // Câmeras e controle remoto
          case 'openCamera': this.ui.send({ type: 'openCamera', channel: action.value ?? 1 }); break;
          case 'cameraSnapshot': this.ui.send({ type: 'snapshot', channel: action.value ?? 1 }); break;
          case 'cameraLayout': this.ui.send({ type: 'layout', value: action.value ?? 0 }); break;
          case 'markMode': this.ui.send({ type: 'mark', mode: (action.text as 'off' | 'moving' | 'all') ?? 'all' }); break;
          case 'openCameras': this.ui.send({ type: 'screen', id: 'cameras' }); break;
          case 'nextCamera': this.ui.send({ type: 'nextCamera' }); break;
          case 'prevCamera': this.ui.send({ type: 'prevCamera' }); break;
          case 'closeCamera': this.ui.send({ type: 'closeCamera' }); break;
          case 'nextPage': this.ui.send({ type: 'nextPage' }); break;
          case 'prevPage': this.ui.send({ type: 'prevPage' }); break;
          case 'volumeUp': await this.setVolume(this.volumeLevel + 1); break;
          case 'volumeDown': await this.setVolume(this.volumeLevel - 1); break;
          case 'goBack': if (!this.closeOpenDialog()) this.ui.send({ type: 'back' }); break;
          case 'goScreen': this.ui.send({ type: 'screen', id: action.text ?? 'inicio' }); await this.delay(400); break;
          case 'tuyaScene': {
            const [homeId, sceneId] = (action.text ?? '').split('|');
            if (!homeId || !sceneId) throw new Error('cena não escolhida');
            await firstValueFrom(this.http.post(`${this.cameraUrl}/tuya/scene`, { homeId, sceneId }));
            break;
          }
          case 'deviceControl': {
            const [id, mode] = (action.text ?? '').split('|');
            if (!id) throw new Error('dispositivo não escolhido');
            await firstValueFrom(this.http.post(`${this.cameraUrl}/devices/command`, { id, action: mode === 'off' ? 'off' : mode === 'toggle' ? 'toggle' : 'on' }));
            break;
          }
          case 'tuyaDevice': {
            const [id, mode] = (action.text ?? '').split('|');
            if (!id) throw new Error('aparelho não escolhido');
            await firstValueFrom(this.http.post(`${this.cameraUrl}/tuya/command`, { id, value: mode === 'toggle' ? 'toggle' : mode !== 'off' }));
            break;
          }
          case 'setField': {
            const target = splitField(action.text);
            if (this.ui.currentScreen !== target.screen) this.ui.send({ type: 'screen', id: target.screen });
            if (target.value === '?') {
              this.awaitingField = { screen: target.screen, label: target.label, expires: Date.now() + 120000 };
              spoken.push(`Qual o valor para ${target.label}?`);
            } else {
              await this.fillScreenField(target.label, target.value);
            }
            break;
          }
          case 'pressButton': {
            const target = splitButton(action.text);
            this.ui.send({ type: 'screen', id: target.screen });
            await this.pressScreenButton(target.label);
            break;
          }
          // Segurança
          case 'alertsOn': await vision({ alerts: { enabled: true } }); break;
          case 'alertsOff': await vision({ alerts: { enabled: false } }); break;
          case 'detectionOn': await vision({ enabled: true }); break;
          case 'detectionOff': await vision({ enabled: false }); break;
          case 'alertCameraOn':
          case 'alertCameraOff': {
            const channel = action.value ?? 1;
            const current = new Set(this.vision?.alerts.channels ?? []);
            if (action.type === 'alertCameraOn') current.add(channel); else current.delete(channel);
            await vision({ alerts: { channels: [...current], ...(action.type === 'alertCameraOn' ? { enabled: true } : {}) } });
            break;
          }
          case 'resetCounts': await firstValueFrom(this.http.post(`${this.cameraUrl}/vision/reset`, {})); break;
          // LUCKY
          case 'say': if (action.text?.trim()) spoken.push(action.text.trim()); break;
          case 'notify': if (action.text?.trim()) this.push('event', action.text.trim()); break;
          case 'speakSummary': spoken.push(this.summarySentence()); break;
          case 'speakTemperature': spoken.push((await this.execute({ type: 'climate', focus: 'temperature' })).text); break;
          case 'speakWeather': spoken.push((await this.askKnowledge('vai chover amanhã? previsão do tempo amanhã', true)).text); break;
          case 'askWeb': if (action.text?.trim()) spoken.push((await this.askKnowledge(action.text, true)).text); break;
          case 'voicePreset': await this.applyVoicePreset(action.text ?? 'lucky'); break;
          case 'muteVoice': this.speakReplies = false; this.savePrefs(); break;
          case 'unmuteVoice': this.speakReplies = true; this.savePrefs(); break;
          // Controle
          case 'wait': await this.delay(Math.min(60, Math.max(1, action.value ?? 2)) * 1000); break;
          case 'runScene': {
            const inner = this.scenesFile?.scenes.find((item) => item.id === action.text);
            if (!inner || inner.id === scene.id || depth >= 3) throw new Error('cena inválida');
            const result = await this.runUserScene(inner, depth + 1);
            if (result.text) spoken.push(result.text);
            break;
          }
        }
        if (!['say', 'speakSummary', 'speakTemperature', 'speakWeather', 'askWeb'].includes(action.type)) {
          card.push({ icon: 'checkmark-circle-outline', label, value: 'feito', tone: 'ok' });
        }
      } catch {
        card.push({ icon: 'alert-circle-outline', label, value: 'falhou', tone: 'bad' });
      }
    }
    const failed = card.some((row) => row.tone === 'bad');
    const text = spoken.length ? spoken.join(' ') : failed ? `Cena ${scene.name}: algumas ações falharam.` : `Cena ${scene.name} pronta.`;
    return { text, card: card.length ? card : undefined, ok: !failed };
  }

  /** Nível atual do volume do Arduino (1–5), para aumentar/diminuir um passo. */
  volumeLevel = 3;

  private async setVolume(level: number): Promise<void> {
    const next = Math.min(5, Math.max(1, Math.round(level)));
    await this.arduino(`vol${next}`);
    this.volumeLevel = next;
    try { localStorage.setItem('lucky.volume', String(next)); } catch { /* ignorado */ }
  }

  /** Muda a voz mantendo a pronúncia do nome e o som de ativação já configurados. */
  private async applyVoicePreset(id: string): Promise<void> {
    const catalog = await firstValueFrom(this.http.get<{ settings: Record<string, unknown>; presets: Array<Record<string, unknown> & { id: string; label: string }> }>(`${this.cameraUrl}/tts/voices`));
    const preset = catalog.presets.find((item) => item.id === id);
    if (!preset) throw new Error('voz desconhecida');
    const { label, id: presetId, ...values } = preset;
    await firstValueFrom(this.http.post(`${this.cameraUrl}/tts/settings`, { ...catalog.settings, ...values, preset: presetId }));
    this.voiceLabel = label;
  }

  /** Resumo da casa em uma frase falada. */
  private summarySentence(): string {
    const parts: string[] = [];
    if (this.temperature !== null) parts.push(`${this.temperature.toFixed(0)} graus`);
    if (this.rain !== 'unknown') parts.push(this.rain === 'wet' ? 'chovendo' : 'sem chuva');
    if (this.door !== 'unknown') parts.push(this.door === 'open' ? 'porta aberta' : 'porta trancada');
    if (this.vision) parts.push(`${this.camerasOnline} câmeras online`);
    return parts.length ? `Resumo: ${parts.join(', ')}.` : 'Ainda não tenho leituras dos sensores.';
  }

  /** Nomes para os rótulos das ações (câmeras, vozes e cenas). */
  private actionNames() {
    return {
      camera: (channel: number) => this.cameraName(channel),
      scene: (id: string) => this.scenesFile?.scenes.find((item) => item.id === id)?.name ?? 'cena',
    };
  }
  private async run(intent: Intent, confirmed: boolean): Promise<void> {
    if (intent.type === 'createScene') {
      await this.createSceneByVoice(intent, confirmed);
      return;
    }
    if (intent.type === 'editScene' || intent.type === 'renameScene' || intent.type === 'deleteScene') {
      this.sceneByVoice(intent);
      return;
    }
    if (intent.type === 'learnCommand') {
      this.startLesson(intent.phrase);
      return;
    }
    if (intent.type === 'newEditor') {
      this.ui.openEditor({ kind: intent.kind });
      const what = intent.kind === 'scene' ? 'uma cena nova' : intent.kind === 'device' ? 'um dispositivo novo' : 'um comando de voz novo';
      const example = intent.kind === 'scene'
        ? 'Ex.: “nome Jantar”, “ícone comida”, “adiciona acender a luz e tocar a campainha”, “concluir”.'
        : intent.kind === 'device'
          ? 'Ex.: “tipo ESP32”, “nome Relé da garagem”, “cômodo Garagem”, “IP 192 ponto 168 ponto 1 ponto 50”, “componentes relé”, “salvar”.'
          : 'Ex.: “frase abre o portão”, “resposta Portão aberto”, “cena Cinema”, “concluir”.';
      this.reply({ text: `Abri ${what}. Pode ditar os campos.`, details: example });
      return;
    }
    if (intent.type === 'editDevice') {
      this.reply(await this.openDeviceByVoice(intent.ref));
      return;
    }
    let reply: Reply;
    try {
      const confirmation = confirmed ? null : this.needsConfirmation(intent);
      if (confirmation) {
        this.pending = { intent, expires: Date.now() + 60000 };
        reply = { text: confirmation, details: 'Responda “sim” ou “não”.' };
      } else {
        reply = await this.execute(intent);
      }
    } catch {
      reply = { text: this.kb.error('DEVICE_OFFLINE') ?? 'Não consegui falar com a ponte agora. Confira se o PC do LUCKY está ligado.', ok: false };
    }
    if (intent.type !== 'unknown' && intent.type !== 'confirm') this.lastIntent = intent;
    this.reply(reply);
  }

  private activeSeq = 0;

  /** Toque nos cards de clima: responde com o tempo real da sua localização. */
  sayWeather(focus: 'temp' | 'hum' | 'rain' | 'city'): void {
    const w = this.wx.now;
    if (!w) return;
    const where = w.city ? ` em ${w.city}` : ' aqui';
    if (focus === 'city') {
      const text = w.city ? `Você está em ${w.city}. Agora faz ${w.temp.toFixed(0)} °C, ${this.wx.label.toLowerCase()}.` : 'Não consegui descobrir o nome da sua cidade, mas o clima mostrado é do lugar onde você está.';
      this.push('lucky', text);
      this.say(text);
      return;
    }
    const t = w.temp.toFixed(1).replace('.', ',');
    const chance = w.rainChance !== null ? ` Chance de chuva de ${w.rainChance}% na próxima hora.` : '';
    const text = focus === 'hum'
      ? `A umidade${where} está em ${w.humidity}%. ${this.humidityTipFor(w.humidity)}`.trim()
      : focus === 'rain'
        ? `${this.wx.raining ? 'Está chovendo' : `Agora está ${this.wx.label.toLowerCase()}, sem chuva`}${where}.${chance}`
        : `Agora faz ${t} °C${where}, com sensação de ${w.feels} °C. Umidade de ${w.humidity}%.`;
    this.push('lucky', text);
    this.say(text);
  }

  private humidityTipFor(h: number): string {
    return h < 30 ? 'O ar está bem seco, beba água.' : h > 80 ? 'O ar está bem úmido.' : '';
  }

  private reply(reply: Reply): void {
    // Pedido interrompido por "LUCKY" ou por outro pedido: a resposta antiga é descartada.
    if (this.activeSeq !== this.requestSeq) return;
    if (this.prefs.short && reply.details && !reply.options?.length) reply = { ...reply, details: undefined };
    this.push('lucky', reply.text, reply.card, reply.ok, reply.source, reply.map, reply.details, reply.options);
    // Pergunta do LUCKY: depois de falar, ele continua ouvindo a resposta sem precisar dizer "LUCKY".
    this.expectAnswer = !!(reply.options?.length || /\?\s*["”]?$/.test(reply.text.trim()) || this.pending || this.lesson || this.awaitingSteps || this.ui.activeForm);
    this.questionAt = this.expectAnswer ? Date.now() : 0;
    if (this.expectAnswer && (!this.speakReplies || !this.isVoiceOwner)) this.listenForAnswer();
    // Pergunta com botões fora da tela Início: abre a conversa curta para responder.
    // Fora da tela Início a resposta aparece na barra de cima; a conversa curta só abre sozinha
    // quando há botões para responder (o resto fica oculto — abre tocando no robozinho).
    if (this.miniAuto && this.compact && !this.isMobile && reply.options?.length) { this.miniOpen = true; this.scheduleMiniClose(); }
    this.say(this.prefs.short ? (reply.text.match(/^[^.!?]+[.!?]/)?.[0] ?? reply.text) : reply.text);
  }

  /** Política de segurança da base: confirmar acesso físico, alarmes e desativar proteções. */
  private needsConfirmation(intent: Intent): string | null {
    if (intent.type === 'scene') {
      const scene = this.scenesFile?.scenes.find((item) => item.id === intent.id);
      return scene && needsConfirmation(scene) ? `Executar a cena ${scene.name}?` : null;
    }
    if (intent.type === 'door' && intent.action === 'open' && this.door !== 'open') {
      return this.kb.intent('door_open', {}, 'confirmation_response') ?? 'Confirma a abertura da porta?';
    }
    if (intent.type === 'door' && intent.action === 'toggle' && this.door !== 'open') return 'Isso vai destravar a porta. Confirma?';
    if (intent.type === 'sound' && [1, 2, 8].includes(intent.sound)) return 'Vou acionar um alarme sonoro alto no Arduino. Confirma?';
    if (intent.type === 'alerts' && !intent.on) return 'Desativar os alertas deixa as câmeras sem aviso sonoro. Confirma?';
    if (intent.type === 'routine' && intent.routine !== 'arrival_home') {
      const steps = this.routineSteps(intent.routine).map((step) => step.label).join(', ');
      return intent.routine === 'good_night'
        ? (this.kb.intent('routine_good_night', { routine_steps: steps }) ?? `Vou iniciar a rotina noturna: ${steps}. Deseja confirmar?`).replace(/\s*Deseja confirmar\?$/, '')
        : `Rotina de saída: ${steps}.`;
    }
    return null;
  }

  /** "e agora?", "e ontem?", "e na câmera 3?": repete o último pedido mudando só o que foi dito. */
  private resolveFollowUp(intent: Extract<Intent, { type: 'followUp' }>): Intent {
    const last = this.lastIntent;
    if (!last) return { type: 'unknown', text: '' };
    if (last.type === 'cameraCount') {
      return { ...last, camera: intent.camera ?? last.camera, period: intent.period ?? last.period, kind: intent.kind ?? last.kind };
    }
    if (last.type === 'cameraNow') return { ...last, camera: intent.camera ?? last.camera };
    if (intent.kind) return { type: 'cameraCount', kind: intent.kind, camera: intent.camera, period: intent.period ?? 'hoje' };
    return last;
  }

  private async execute(intent: Intent): Promise<Reply> {
    const kb = this.kb;
    switch (intent.type) {
      case 'greeting': {
        const hour = new Date().getHours();
        const hello = hour < 12 ? 'Bom dia' : hour < 18 ? 'Boa tarde' : 'Boa noite';
        // Cumprimento curto; com seu apelido e, só se você pediu, a temperatura.
        const replies = ['Em que posso ajudar?', 'Estou aqui. O que precisa?', 'Pronto para ajudar.', 'Tudo certo por aqui. Pode falar.'];
        const name = this.prefs.nickname ? `, ${this.prefs.nickname}` : '';
        const climate = this.prefs.greetTemp === true ? ` ${this.climateSentence()}` : '';
        return { text: `${hello}${name}! ${replies[Math.floor(Math.random() * replies.length)]}${climate}`.trim() };
      }
      case 'preference':
        return this.savePreference(intent.key, intent.value);
      case 'thanks':
        return { text: kb.intent('thanks') ?? 'Por nada! Estou sempre de olho.' };
      case 'goodbye':
        return { text: kb.intent('goodbye') ?? 'Até mais!' };
      case 'identity':
        return { text: kb.intent('identity') ?? 'Sou o LUCKY, seu assistente inteligente.' };
      case 'help':
        return {
          text: kb.intent('capabilities') ?? 'Veja alguns exemplos do que posso fazer:',
          card: [
            { icon: 'thermometer-outline', label: 'Casa', value: '“Qual a temperatura?” · “Está chovendo?”' },
            { icon: 'videocam-outline', label: 'Câmeras', value: '“Tem alguém na câmera 2?” · “E ontem?”' },
            { icon: 'bulb-outline', label: 'Controle', value: '“Ligue a luz” · “Abra a porta”' },
            { icon: 'moon-outline', label: 'Rotinas', value: '“Modo dormir” · “Estou saindo”' },
            { icon: 'globe-outline', label: 'Internet', value: '“Cotação do dólar” · “Quem foi Santos Dumont?”' },
            { icon: 'school-outline', label: 'Aprender', value: '“Aprenda que o lixo passa terça”' },
          ],
        };
      case 'time':
        return { text: `Agora são ${new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}.` };
      case 'date':
        return { text: `Hoje é ${new Date().toLocaleDateString('pt-BR', { weekday: 'long', day: 'numeric', month: 'long' })}.` };

      // ----- Sensores -----
      case 'climate': {
        if (this.temperature === null || this.sensorsStale()) return { text: kb.error(this.temperature === null ? 'SENSOR_UNAVAILABLE' : 'SENSOR_STALE') ?? 'Sem leitura recente de temperatura.', ok: false };
        if (intent.focus === 'humidity') {
          return { text: `A umidade está em ${this.humidity}%.`, details: this.humidityTip() || undefined };
        }
        // Curto: valor + sensação térmica só quando ela é bem diferente.
        const temperature = this.temperature.toFixed(1).replace('.', ',');
        const feels = this.feelsLike;
        const context = feels && feels > this.temperature + 2 ? `Sensação de ${feels} °C.` : '';
        return { text: `Está ${temperature} °C. ${context}`.trim(), details: `Umidade de ${this.humidity}%.` };
      }
      case 'temperatureTrend': {
        if (this.temperature === null) return { text: kb.error('SENSOR_UNAVAILABLE') ?? 'Sem leitura de temperatura.', ok: false };
        const previous = this.tempHistory.find((entry) => Date.now() - entry.at >= 30 * 60000) ?? this.tempHistory[0];
        if (!previous || previous.value === this.temperature) {
          return { text: `A temperatura se manteve estável. Agora está em ${this.temperature.toFixed(1).replace('.', ',')} graus.` };
        }
        const diff = this.temperature - previous.value;
        const trend = `${diff > 0 ? 'subiu' : 'caiu'} ${Math.abs(diff).toFixed(1).replace('.', ',')} grau${Math.abs(diff) >= 2 ? 's' : ''}`;
        const minutes = Math.round((Date.now() - previous.at) / 60000);
        return { text: `${kb.intent('temperature_trend', { trend, temperature: this.temperature.toFixed(1).replace('.', ',') }) ?? `A temperatura ${trend}.`} (comparando com ${minutes} min atrás)` };
      }
      case 'rain': {
        if (this.rain === 'unknown') return { text: kb.error('SENSOR_UNAVAILABLE') ?? 'O sensor de chuva ainda não enviou leitura.', ok: false };
        const status = this.rain === 'wet' ? 'chuva detectada' : 'sem chuva';
        const detail = this.rain === 'wet' ? 'Recolha a roupa do varal. 🌧️' : 'O sensor está seco.';
        return { text: kb.intent('rain_current', { rain_status: status, rain_detail: detail }) ?? `${status}. ${detail}` };
      }
      case 'rainHistory': {
        if (!this.lastRainAt) return { text: 'Não registrei chuva desde que comecei a monitorar.' };
        const when = this.formatWhen(this.lastRainAt);
        return { text: kb.intent('rain_history', { last_rain_time: when, rain_history_summary: this.rain === 'wet' ? 'E continua chovendo agora.' : 'Agora está seco.' }) ?? `A última chuva foi ${when}.` };
      }
      case 'distance': {
        if (this.distance === null) return { text: 'O sensor de distância não está medindo agora (sem eco). Verifique se há algo à frente dele.', ok: false };
        const distance = this.distance.toFixed(0);
        const context = this.distance < 15 ? 'Tem algo bem perto!' : this.distance < 50 ? 'Há algo a média distância.' : 'Nada próximo.';
        return { text: kb.intent('distance_current', { distance, distance_context: context }) ?? `${distance} cm. ${context}` };
      }
      case 'summary':
        return { text: 'Aqui está o resumo da casa:', card: this.summaryCard() };
      case 'systemHealth': {
        const arduino = this.arduinoOnline ? 'online' : 'offline';
        const connection = this.arduinoOnline && this.cameraBridgeOnline ? 'tudo conectado' : this.arduinoOnline || this.cameraBridgeOnline ? 'parcial' : 'sem conexão';
        const lastSeen = this.lastArduinoAt ? this.formatWhen(this.lastArduinoAt) : 'nunca';
        return {
          text: kb.intent('system_health', { connection_status: connection, arduino_status: arduino, esp32_status: 'não instalado', last_seen: lastSeen }) ?? `Arduino ${arduino}.`,
          card: [
            { icon: 'hardware-chip-outline', label: 'Arduino (USB)', value: arduino, tone: this.arduinoOnline ? 'ok' : 'bad' },
            { icon: 'videocam-outline', label: 'Ponte de câmeras', value: this.cameraBridgeOnline ? 'online' : 'offline', tone: this.cameraBridgeOnline ? 'ok' : 'bad' },
            { icon: 'wifi-outline', label: 'ESP32', value: 'não instalado', tone: 'info' },
          ],
        };
      }

      // ----- Luz, porta, som -----
      case 'led':
        await this.arduino('led');
        this.ledOnUntil = Date.now() + 3000;
        return { text: `${kb.intent('light_on', { light_name: 'a luz' }, 'success_response') ?? 'Luz ligada!'} Ela fica acesa por 3 segundos.`, ok: true };
      case 'lightOff':
        return { text: Date.now() < this.ledOnUntil ? 'A luz já vai apagar sozinha em instantes.' : 'A luz já está apagada. A luz do LUCKY acende por 3 segundos e apaga sozinha.', ok: true };
      case 'lightStatus':
        return { text: kb.intent('light_status', { light_name: 'do LUCKY', device_state: Date.now() < this.ledOnUntil ? 'ligada' : 'desligada' }) ?? 'Desligada.' };
      case 'door': {
        if (intent.action === 'status') {
          await this.arduino('doorstatus');
          await this.delay(1300);
          const state = this.door === 'open' ? 'aberta' : this.door === 'locked' ? 'trancada' : 'em posição desconhecida';
          return { text: kb.intent('door_status', { door_status: state, timestamp: this.doorUpdatedAt ? this.formatWhen(this.doorUpdatedAt) : 'agora' }) ?? `A porta está ${state}.` };
        }
        if ((intent.action === 'open' && this.door === 'open') || (intent.action === 'close' && this.door === 'locked')) {
          return { text: intent.action === 'open' ? 'A porta já está aberta.' : 'A porta já está trancada.', ok: true };
        }
        // O servo alterna a trava: o resultado esperado é o oposto do estado atual.
        const willOpen = this.door !== 'open';
        await this.arduino('servo');
        await this.delay(1300);
        const confirmedState = this.door === (willOpen ? 'open' : 'locked');
        const state = confirmedState ? (willOpen ? 'aberta' : 'trancada') : 'aguardando confirmação do sensor';
        return {
          text: willOpen
            ? kb.intent('door_open', { door_status: state }, 'success_response') ?? `Abertura acionada: ${state}.`
            : kb.intent('door_close', { door_status: state }, 'success_response') ?? `Fechamento acionado: ${state}.`,
          ok: confirmedState,
        };
      }
      case 'sound':
        await this.arduino(`som${intent.sound}`);
        return { text: kb.intent('sound_play', {}, 'success_response') ?? 'Som tocado.', ok: true };
      case 'volume':
        await this.arduino(`vol${intent.level}`);
        return { text: kb.intent('sound_volume', { volume: `${intent.level} de 5` }) ?? `Volume ${intent.level}.`, ok: true };

      // ----- Câmeras e alertas -----
      case 'cameraCount':
        return this.cameraCount(intent.kind, intent.camera, intent.period);
      case 'cameraNow':
        return this.cameraNow(intent.camera);
      case 'cameraStatus': {
        if (!this.vision) return { text: kb.error('DEVICE_OFFLINE') ?? 'A ponte de câmeras não respondeu.', ok: false };
        const total = Object.keys(this.vision.channels).length;
        const online = this.camerasOnline;
        const status = online === total ? 'todas funcionando' : online === 0 ? 'nenhuma com imagem' : `${total - online} sem sinal`;
        return { text: kb.intent('camera_status', { cameras_online: online, cameras_total: total, camera_status: status }) ?? `${online} de ${total} câmeras online.` };
      }
      case 'openCameras':
        if (intent.camera) {
          this.ui.send({ type: 'openCamera', channel: intent.camera });
          return { text: `Abrindo a ${this.cameraName(intent.camera)}.`, ok: true };
        }
        this.ui.send({ type: 'screen', id: 'cameras' });
        return { text: 'Abrindo as câmeras.', ok: true };
      case 'remote': {
        const labels: Record<string, string> = {
          nextCamera: 'Próxima câmera.', prevCamera: 'Câmera anterior.', closeCamera: 'Fechei a câmera.',
          nextPage: 'Próxima página.', prevPage: 'Página anterior.', back: 'Voltando.',
        };
        if (intent.command === 'volumeUp' || intent.command === 'volumeDown') {
          await this.setVolume(this.volumeLevel + (intent.command === 'volumeUp' ? 1 : -1));
          return { text: `Volume ${this.volumeLevel} de 5.`, ok: true };
        }
        if (intent.command === 'screen') {
          this.ui.send({ type: 'screen', id: intent.screen ?? 'inicio' });
          return { text: 'Abrindo.', ok: true };
        }
        if ((intent.command === 'back' || intent.command === 'close' || intent.command === 'closeCamera') && this.closeOpenDialog()) return { text: 'Fechei.', ok: true };
        if (intent.command === 'closeCamera' && !this.ui.cameraScreenOpen) return { text: 'Não há câmera aberta.' };
        if (intent.command === 'close') {
          if (!this.compact) return { text: 'Você já está na tela Início.' };
          this.ui.send({ type: 'screen', id: 'inicio' });
          return { text: 'Fechei a tela.', ok: true };
        }
        this.ui.send({ type: intent.command } as UiCommand);
        return { text: labels[intent.command] ?? 'Feito.', ok: true };
      }
      case 'alerts': {
        await firstValueFrom(this.http.post(`${this.cameraUrl}/vision`, { alerts: { enabled: intent.on } }));
        const armed = this.vision?.alerts.channels.length ?? 0;
        if (!intent.on) return { text: kb.intent('alerts_disable') ?? 'Alertas desativados.', ok: true };
        if (!armed) return { text: 'Alertas ativados, mas nenhuma câmera está marcada. Escolha as câmeras em Câmeras → Alertas.', ok: true };
        return { text: kb.intent('alerts_enable', { alert_types: `movimento em ${armed} câmera${armed > 1 ? 's' : ''}` }) ?? 'Alertas ativados.', ok: true };
      }
      case 'alertHistory': {
        const recent = this.vision?.alerts.recent.slice(0, 5) ?? [];
        if (!recent.length) return { text: 'Nenhum alerta sonoro foi disparado recentemente.' };
        const list = recent.map((alert) => `${this.plural(alert.kind, 1)} na ${this.cameraName(alert.channel)} às ${new Date(alert.at).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}`).join('; ');
        return { text: kb.intent('alert_history', { alert_list: list }) ?? list };
      }
      case 'detection':
        await firstValueFrom(this.http.post(`${this.cameraUrl}/vision`, { enabled: intent.on }));
        return { text: intent.on ? 'Detecção de pessoas e veículos ligada.' : 'Detecção desligada.', ok: true };

      // ----- Rotinas -----
      case 'routine':
        return this.runRoutine(intent.routine);

      // ----- Aprender e pesquisar -----
      case 'teach': {
        const result = await firstValueFrom(this.http.post<{ total: number; city?: string }>(`${this.cameraUrl}/learn`, { question: intent.question, answer: intent.answer }));
        const isCity = intent.question === 'minha cidade';
        return { text: isCity ? `Anotado: sua cidade é ${result.city ?? intent.answer}. Vou usar na previsão do tempo.` : `Aprendi! Quando você perguntar sobre “${intent.question}”, vou lembrar. Já sei ${result.total} coisa${result.total > 1 ? 's' : ''} que você me ensinou.`, ok: true };
      }
      case 'forget': {
        const result = await firstValueFrom(this.http.post<{ forgotten: number }>(`${this.cameraUrl}/forget`, { question: intent.question }));
        return { text: result.forgotten ? `Pronto, esqueci o que sabia sobre “${intent.question}”.` : `Eu não tinha nada guardado sobre “${intent.question}”.`, ok: result.forgotten > 0 };
      }
      case 'route': {
        this.bubble = 'Calculando a rota…';
        this.changeDetector.detectChanges();
        const result = await firstValueFrom(this.http.get<{ text: string; source?: string; map?: RouteMap }>(`${this.cameraUrl}/route`, { params: { from: intent.from, to: intent.to }, timeout: 20000 } as object));
        return { text: result.text, source: result.source, map: result.map, ok: !!result.map };
      }
      case 'scene': {
        const scene = this.scenesFile?.scenes.find((item) => item.id === intent.id);
        if (!scene) return { text: 'Não encontrei essa cena.', ok: false };
        this.bubble = `Executando ${scene.name}…`;
        this.changeDetector.detectChanges();
        return this.runUserScene(scene);
      }
      case 'ask':
        return this.askKnowledge(intent.text, true);
      case 'unknown':
        // Só o nome ("LUCKY"/"Aurora"): é um chamado, não uma pesquisa.
        if (isOnlyWakeWord(intent.text)) {
          if (this.listening) this.armWake();
          return { text: 'Sim? Pode falar.' };
        }
        // Pesquisa na internet só quando parece pergunta; trecho solto de conversa não vira busca.
        const strictQuestion = looksLikeQuestion(intent.text);
        // Pedidos de opinião/sugestão ("tem alguma sugestão para comer hoje"): pergunta para a IA, não aula de botão.
        const chatQuestion = !strictQuestion && /^(tem |tens |voce |qual |quais |como |quando |onde |por que |porque |quem |quanto|o que |me (da|de|diga|indica|indique|sugere|sugira|conta|fala|recomenda) |sugest|alguma (sugest|dica|ideia)|existe |ha |sabe |pode me |dica)/.test(`${normalize(this.cleanPhrase(intent.text))} `);
        if (chatQuestion || strictQuestion) {
          // Tudo ao mesmo tempo (mais rápido): o que ele aprendeu, a IA e, para cotação/tempo, a internet.
          const live = /cota[cç][aã]o|d[oó]lar|euro|bitcoin|chuv|tempo|temperatura|previs[aã]o|frio|calor/i.test(intent.text);
          const [learnedFirst, smart, web] = await Promise.all([
            this.askKnowledge(intent.text, false),
            this.askLocalAi(intent.text),
            live ? this.askKnowledge(intent.text, true) : Promise.resolve(null),
          ]);
          if (learnedFirst.source) return learnedFirst;
          if (web?.source && /AwesomeAPI|Open-Meteo/.test(web.source)) return web;
          if (smart && smart.tipo !== 'acao') return smart.reply;
          if (web?.source) return web;
          const fallback = await this.askKnowledge(intent.text, true);
          return fallback.source ? fallback : { text: 'Ainda não sei responder isso.', details: 'Me ensine: “aprenda que …”.' };
        }
        {
          // IA e o que ele aprendeu ao mesmo tempo. Pedido de ação → ofereço aprender.
          const [learned, smart] = await Promise.all([this.askKnowledge(intent.text, false), this.askLocalAi(intent.text)]);
          if (learned.source) return learned;
          if (smart && smart.tipo !== 'acao') return smart.reply;
          // Pedido que eu não conheço: ofereço aprender (pergunto a tela e o botão).
          const phrase = this.cleanPhrase(intent.text);
          if (phrase.split(' ').length >= 2 && phrase.length <= 60) {
            this.lesson = { phrase, step: 'offer', expires: Date.now() + 180000 };
            return {
              text: `Ainda não sei “${phrase}”. Quer me ensinar? Eu pergunto em qual tela fica e qual botão apertar.`,
              options: ['Sim, vou ensinar', 'Não'],
            };
          }
          return learned;
        }
      default:
        return { text: kb.template('unknown') ?? 'Não entendi.' };
    }
  }

  /** IA local no PC (Ollama). Devolve null se não estiver instalada/ligada. */
  private async askLocalAi(text: string): Promise<{ reply: Reply; tipo: 'acao' | 'conversa' } | null> {
    if (!text.trim()) return null;
    this.bubble = 'Pensando…';
    this.mood = 'thinking';
    this.changeDetector.detectChanges();
    try {
      const answer = await firstValueFrom(this.http.post<{ text: string | null; tipo?: 'acao' | 'conversa'; learned?: string[] }>(`${this.cameraUrl}/llm/ask`, { text }, { timeout: 15000 } as object));
      if (!answer?.text) return null;
      const learned = answer.learned?.length ? `Anotei: ${answer.learned.join('; ')}. Veja em IA › Fatos.` : undefined;
      return { tipo: answer.tipo === 'acao' ? 'acao' : 'conversa', reply: { text: answer.text, details: learned, source: 'IA local', ok: true } };
    } catch {
      return null;
    }
  }

  /** Conhecimento aprendido + internet (cotação, previsão, Wikipédia), via ponte. */
  private async askKnowledge(text: string, allowWeb: boolean): Promise<Reply> {
    if (!text.trim()) return { text: this.kb.intent('unknown_intent') ?? 'Pode reformular?' };
    if (allowWeb) {
      this.bubble = 'Pesquisando…';
      this.changeDetector.detectChanges();
    }
    try {
      const answer = await firstValueFrom(this.http.get<{ text: string | null; source?: string; details?: string }>(`${this.cameraUrl}/ask`, { params: { q: text, web: allowWeb ? '1' : '0' }, timeout: 9000 } as object));
      if (answer?.text) return { text: answer.text, details: answer.details, source: answer.source === 'aprendido' ? 'aprendido com você' : answer.source };
    } catch { /* sem ponte: cai no "não sei" */ }
    if (!allowWeb) return { text: 'Não entendi. Pode repetir como pergunta?', details: 'Para pesquisar, comece com “o que é”, “quem foi”, “pesquise…”. Para eu aprender: “aprenda que …”.' };
    return { text: 'Não encontrei essa informação.', details: 'Se quiser, me ensine: “aprenda que …”.' };
  }

  private routineSteps(routine: 'good_night' | 'leaving_home' | 'arrival_home'): Array<{ label: string; run: () => Promise<unknown> }> {
    const lock = { label: 'trancar a porta', run: async () => { if (this.door !== 'locked') { await this.arduino('servo'); await this.delay(900); } } };
    const alertsOn = { label: 'ativar os alertas das câmeras', run: () => firstValueFrom(this.http.post(`${this.cameraUrl}/vision`, { alerts: { enabled: true } })) };
    const detectionOn = { label: 'ligar a detecção', run: () => firstValueFrom(this.http.post(`${this.cameraUrl}/vision`, { enabled: true })) };
    if (routine === 'good_night') return [lock, alertsOn, detectionOn];
    if (routine === 'leaving_home') return [lock, alertsOn, detectionOn];
    return [{ label: 'acender a luz', run: () => this.arduino('led') }];
  }

  private async runRoutine(routine: 'good_night' | 'leaving_home' | 'arrival_home'): Promise<Reply> {
    const card: CardRow[] = [];
    for (const step of this.routineSteps(routine)) {
      try {
        await step.run();
        card.push({ icon: 'checkmark-circle-outline', label: step.label, value: 'feito', tone: 'ok' });
      } catch {
        card.push({ icon: 'alert-circle-outline', label: step.label, value: 'falhou', tone: 'bad' });
      }
    }
    const ok = card.every((row) => row.tone === 'ok');
    if (routine === 'arrival_home') {
      return { text: `${this.kb.intent('routine_arrival') ?? 'Bem-vindo!'} ${this.climateSentence()}`.trim(), card: [...card, ...this.summaryCard().slice(0, 3)], ok };
    }
    return { text: routine === 'good_night' ? 'Rotina noturna concluída. Boa noite! 🌙' : 'Rotina de saída concluída. Pode ir tranquilo, estou de olho.', card, ok };
  }

  private async cameraCount(kind: string, camera: number | undefined, period: 'hoje' | 'ontem'): Promise<Reply> {
    let scope: Record<string, number> | undefined;
    if (period === 'ontem') {
      const date = new Date(Date.now() - 86400000);
      const day = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
      const counts = await firstValueFrom(this.http.get<{ hours: Record<string, Record<string, Record<string, number>>> }>(`${this.cameraUrl}/vision/counts`, { params: { date: day } }));
      scope = {};
      for (const bucket of Object.values(counts.hours ?? {})) {
        for (const [channel, kinds] of Object.entries(bucket)) {
          if (camera && Number(channel) !== camera) continue;
          for (const [key, value] of Object.entries(kinds)) scope[key] = (scope[key] || 0) + value;
        }
      }
    } else {
      if (!this.vision) return { text: this.kb.error('DEVICE_OFFLINE') ?? 'A ponte de câmeras não está respondendo agora.', ok: false };
      if (camera && !this.vision.channels[camera]) return { text: `Não encontrei a câmera ${camera}.` };
      scope = camera ? this.vision.channels[camera]?.today : this.vision.today;
    }
    const where = camera ? ` na ${this.cameraName(camera)}` : '';
    if (kind === 'all') {
      const rows = Object.entries(scope ?? {}).filter(([, value]) => value > 0);
      if (!rows.length) return { text: `Ninguém passou${where} ${period}.` };
      return { text: `${period === 'hoje' ? 'Hoje' : 'Ontem'}${where} passaram:`, card: rows.map(([key, value]) => ({ icon: this.kindIcon(key), label: this.plural(key, 2), value: String(value) })) };
    }
    const value = scope?.[kind] ?? 0;
    if (kind === 'pessoa' && value) {
      return { text: `${period === 'hoje' ? 'Hoje' : 'Ontem'}${where}: ${value} pessoa${value > 1 ? 's' : ''} detectada${value > 1 ? 's' : ''}.`, details: 'São detecções; a mesma pessoa pode ter sido contada mais de uma vez.' };
    }
    const feminine = kind === 'pessoa' || kind === 'moto' || kind === 'bicicleta';
    return { text: value ? `${period === 'hoje' ? 'Hoje' : 'Ontem'} passaram ${value} ${this.plural(kind, value)}${where}.` : `Nenhum${feminine ? 'a' : ''} ${this.plural(kind, 1)} passou${where} ${period}.` };
  }

  private cameraNow(camera?: number): Reply {
    if (!this.vision) return { text: this.kb.error('DEVICE_OFFLINE') ?? 'A ponte de câmeras não está respondendo agora.', ok: false };
    if (!this.vision.enabled) return { text: 'A detecção está desligada. Diga “ligue a detecção” para eu começar a observar.' };
    const entries = Object.entries(this.vision.channels).filter(([id]) => !camera || Number(id) === camera);
    if (camera && !entries.length) return { text: `Não encontrei a câmera ${camera}.` };
    const rows: CardRow[] = [];
    for (const [id, channel] of entries) {
      const counts: Record<string, number> = {};
      for (const object of channel.objects) counts[object.kind] = (counts[object.kind] || 0) + 1;
      const text = Object.entries(counts).map(([kind, count]) => `${count} ${this.plural(kind, count)}`).join(', ');
      if (text) rows.push({ icon: 'videocam-outline', label: this.cameraName(Number(id)), value: text, tone: channel.objects.some((object) => object.moving) ? 'warn' : 'info' });
    }
    if (!rows.length) return { text: camera ? `Não vejo ninguém na ${this.cameraName(camera)} agora.` : 'Tudo tranquilo: não vejo pessoas nem veículos nas câmeras agora.' };
    return { text: camera ? `Na ${this.cameraName(camera)} eu vejo:` : 'Agora eu vejo:', card: rows };
  }

  private summaryCard(): CardRow[] {
    const rows: CardRow[] = [
      { icon: 'thermometer-outline', label: 'Temperatura', value: this.temperature === null ? 'sem leitura' : `${this.temperature.toFixed(1).replace('.', ',')} °C`, tone: this.temperature !== null && this.temperature >= 32 ? 'warn' : 'ok' },
      { icon: 'water-outline', label: 'Umidade', value: this.humidity === null ? 'sem leitura' : `${this.humidity}%` },
      { icon: 'rainy-outline', label: 'Chuva', value: this.rainLabel, tone: this.rain === 'wet' ? 'warn' : 'ok' },
      { icon: 'radio-outline', label: 'Distância', value: this.distance === null ? 'sem eco' : `${this.distance.toFixed(0)} cm` },
      { icon: this.door === 'open' ? 'lock-open-outline' : 'lock-closed-outline', label: 'Porta', value: this.door === 'open' ? 'aberta' : this.door === 'locked' ? 'trancada' : 'desconhecida', tone: this.door === 'open' ? 'warn' : 'ok' },
    ];
    if (this.vision) {
      rows.push({ icon: 'videocam-outline', label: 'Câmeras', value: `${this.camerasOnline} online · ${this.movingNow} em movimento` });
      rows.push({ icon: 'people-outline', label: 'Pessoas hoje', value: String(this.peopleToday) });
    }
    return rows;
  }

  private climateSentence(): string {
    if (this.temperature === null) return '';
    return `Está ${this.temperature.toFixed(0)} °C${this.rain === 'wet' ? ' e chovendo' : ''}.`;
  }

  private humidityTip(): string {
    if (this.humidity === null) return '';
    if (this.humidity < 30) return 'O ar está bem seco, beba água.';
    if (this.humidity > 80) return 'O ar está bem úmido.';
    return 'Nível confortável.';
  }

  private sensorsStale(): boolean {
    return !this.lastArduinoAt || Date.now() - this.lastArduinoAt > 15000;
  }

  private formatWhen(at: number): string {
    const minutes = Math.round((Date.now() - at) / 60000);
    if (minutes < 1) return 'agora há pouco';
    if (minutes < 60) return `há ${minutes} minuto${minutes > 1 ? 's' : ''}`;
    const sameDay = new Date(at).toDateString() === new Date().toDateString();
    return `${sameDay ? 'hoje' : 'em ' + new Date(at).toLocaleDateString('pt-BR')} às ${new Date(at).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}`;
  }

  private cameraName(channel: number): string {
    return this.labels?.[channel]?.name || `câmera ${channel % 100}`;
  }

  private plural(kind: string, count: number): string {
    const label = KIND_LABEL[kind] ?? [kind, kind];
    return count === 1 ? label[0] : label[1];
  }

  kindIcon(kind: string): string {
    return { pessoa: 'walk-outline', carro: 'car-outline', moto: 'speedometer-outline', bicicleta: 'bicycle-outline', caminhao: 'cube-outline', onibus: 'bus-outline', animal: 'paw-outline' }[kind] ?? 'ellipse-outline';
  }

  private push(from: ChatMessage['from'], text: string, card?: CardRow[], ok?: boolean, source?: string, map?: RouteMap, details?: string, options?: string[]): void {
    this.messages = [...this.messages, { id: this.nextId++, from, text, at: Date.now(), card, ok, source, map, details, options }].slice(-80);
    if (from !== 'user') {
      this.bubble = text;
      if (this.mood !== 'speaking') this.mood = from === 'event' ? 'alert' : 'idle';
    }
    this.saveChat();
    this.changeDetector.detectChanges();
    // Desce sozinho se você já estava no fim (ou acabou de enviar); senão mostra o botão "ir para o final".
    if (this.atBottom || from === 'user') setTimeout(() => this.scrollToEnd(), 30);
    else this.unread++;
    this.scheduleMiniClose();
  }

  /** Conversa rolada até o fim? (controla o botão "ir para o final"). */
  atBottom = true;
  unread = 0;

  onHistoryScroll(): void {
    const element = this.history?.nativeElement;
    if (!element) return;
    const atBottom = element.scrollHeight - element.scrollTop - element.clientHeight < 80;
    if (atBottom !== this.atBottom) {
      this.atBottom = atBottom;
      if (atBottom) this.unread = 0;
      this.changeDetector.detectChanges();
    }
  }

  scrollToEnd(): void {
    const element = this.history?.nativeElement;
    if (!element) return;
    element.scrollTo({ top: element.scrollHeight, behavior: 'smooth' });
    this.atBottom = true;
    this.unread = 0;
    // Mapas e cartões crescem depois de renderizar: garante o fim de verdade.
    setTimeout(() => element.scrollTo({ top: element.scrollHeight, behavior: 'smooth' }), 400);
  }

  private async arduino(command: string): Promise<void> {
    this.lastOwnCommandAt = Date.now();
    await firstValueFrom(this.http.get(`${this.arduinoUrl}/command?name=${command}`, { timeout: 3000 }));
  }

  private delay(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  // =====================================================================
  // Voz: falar (Piper + efeito robótico na ponte; voz do navegador como reserva)
  // =====================================================================

  /** Painel de voz salvou: atualiza o nome mostrado na doca e o som de ativação. */
  onVoiceSaved(event: { label: string; chime: boolean; browser: boolean }): void {
    this.voiceLabel = event.label;
    this.voiceChime = event.chime;
    this.useBrowserVoice = event.browser;
    this.loadVoiceInfo();
    this.voicePanelOpen = false;
    this.savePrefs();
    this.say('Pronto! Esta é a minha nova voz.');
  }

  private loadVoiceInfo(): void {
    this.http.get<{ settings: VoiceSettings; presets: Array<{ id: string; label: string }> }>(`${this.cameraUrl}/tts/voices`).subscribe({
      next: (catalog) => {
        this.voiceChime = catalog.settings.chime;
        this.voiceSettings = catalog.settings;
        if (CLOUD) {
          // Já deixa a voz carregando em segundo plano (baixa só na 1ª vez neste aparelho).
          void isVoiceCached(catalog.settings.voice).then((cached) => {
            if (cached || navigator.onLine) void loadVoice(catalog.settings.voice).then(() => { this.voiceReady = true; }).catch(() => undefined);
          });
          this.http.get<{ custom: Record<string, string>; defaults: Record<string, string> }>(`${this.cameraUrl}/tts/pronunciations`).subscribe({
            next: (data) => { this.voiceWords = { ...data.defaults, ...data.custom }; },
            error: () => undefined,
          });
        }
        this.voiceLabel = catalog.presets.find((preset) => preset.id === catalog.settings.preset)?.label ?? 'Personalizada';
        this.changeDetector.detectChanges();
      },
      error: () => undefined,
    });
  }

  toggleSpeak(): void {
    this.speakReplies = !this.speakReplies;
    if (!this.speakReplies) this.stopSpeaking();
    this.savePrefs();
  }

  /** Cada fala ganha um número: tentativas atrasadas de uma fala antiga não tocam. */
  private speechSeq = 0;

  private say(text: string, attempt = 0): void {
    const hour = new Date().getHours();
    if (this.prefs.quietNight && (hour >= 22 || hour < 7)) { this.mood = 'idle'; this.changeDetector.detectChanges(); return; }
    if (!this.speakReplies || !this.isVoiceOwner) {
      this.mood = 'idle';
      this.changeDetector.detectChanges();
      return;
    }
    this.stopSpeaking();
    // Fala exatamente o que está escrito no chat (símbolos viram palavras para soar natural).
    const spoken = spokenForm(text);
    if (!spoken) return;
    this.speakingText = spoken;
    const token = attempt ? this.speechSeq : ++this.speechSeq;
    if (this.useBrowserVoice) {
      this.sayWithBrowser(spoken);
      return;
    }
    if (CLOUD) {
      void this.sayCloud(text, spoken, token);
      return;
    }
    const audio = new Audio(withToken(`${this.cameraUrl}/tts?${new URLSearchParams({ text: spoken })}`));
    audio.crossOrigin = 'anonymous';
    this.player = audio;
    audio.onplay = () => this.zone.run(() => { this.mood = 'speaking'; this.followMouth(audio); this.changeDetector.detectChanges(); });
    audio.onended = () => this.zone.run(() => this.doneSpeaking());
    audio.onerror = () => this.zone.run(() => {
      if (this.player !== audio) return;
      this.player = undefined;
      this.voiceFailed(text, attempt, token);
    });
    // Uma voz por vez: se outra resposta começou durante o "blip", este áudio não toca mais.
    void (this.voiceChime ? this.chime() : Promise.resolve())
      .then(() => (this.player === audio ? audio.play() : undefined))
      .catch((error: unknown) => {
        // Interrompido de propósito (nova fala): não aciona a voz reserva do navegador.
        if (this.player !== audio || (error instanceof DOMException && error.name === 'AbortError')) return;
        // Chrome bloqueia som até o 1º clique/toque na página: guarda a fala e avisa.
        if (error instanceof DOMException && error.name === 'NotAllowedError') {
          this.zone.run(() => {
            this.soundBlocked = true;
            this.pendingSpeech = text;
            this.mood = 'idle';
            this.changeDetector.detectChanges();
          });
          return;
        }
        this.zone.run(() => { this.player = undefined; this.voiceFailed(text, attempt, token); });
      });
  }

  /**
   * A voz do LUCKY (Piper) falhou — ponte ocupada ou fora do ar. Nunca troca para outra voz:
   * tenta de novo uma vez e, se falhar, fica em silêncio (o texto continua no chat).
   */
  /** Online: gera a fala no aparelho e toca pelo Web Audio (funciona no iPhone depois do 1º toque). */
  private async sayCloud(text: string, spoken: string, token: number): Promise<void> {
    const settings = this.voiceSettings;
    // Voz ainda baixando (1ª vez) ou sem configuração: fala com a voz do aparelho para não ficar mudo.
    if (!settings || !this.voiceReady) {
      if (settings) void loadVoice(settings.voice).then(() => { this.voiceReady = true; }).catch(() => undefined);
      this.sayWithBrowser(spoken);
      return;
    }
    try {
      const clip = await speakClip(spoken, settings, this.voiceWords);
      if (token !== this.speechSeq) return;
      if (this.voiceChime) await this.chime();
      if (token !== this.speechSeq) return;
      const context = this.ensurePlayerContext();
      if (!context) throw new Error('sem áudio');
      if (context.state !== 'running') await context.resume().catch(() => undefined);
      if (context.state !== 'running') {
        this.zone.run(() => { this.soundBlocked = true; this.pendingSpeech = text; this.mood = 'idle'; this.changeDetector.detectChanges(); });
        return;
      }
      const buffer = context.createBuffer(1, clip.samples.length, clip.rate);
      buffer.getChannelData(0).set(clip.samples);
      const source = context.createBufferSource();
      source.buffer = buffer;
      const analyser = context.createAnalyser();
      analyser.fftSize = 256;
      source.connect(analyser);
      analyser.connect(context.destination);
      this.cloudSource = source;
      source.onended = () => this.zone.run(() => {
        if (this.cloudSource !== source) return;
        this.cloudSource = undefined;
        this.doneSpeaking();
      });
      this.zone.run(() => { this.mood = 'speaking'; this.changeDetector.detectChanges(); });
      this.followAnalyser(analyser);
      source.start();
    } catch {
      if (token === this.speechSeq) this.zone.run(() => this.sayWithBrowser(spoken));
    }
  }

  private voiceFailed(text: string, attempt: number, token: number): void {
    if (attempt === 0) {
      setTimeout(() => this.zone.run(() => { if (token === this.speechSeq && !this.player) this.say(text, 1); }), 600);
      return;
    }
    this.doneSpeaking();
  }

  // =====================================================================
  // Uma voz só: se houver outra aba/janela (ou cópia) do LUCKY, só uma fala e ouve.
  // =====================================================================

  /** Esta instância é a dona da voz e do microfone? */
  isVoiceOwner = true;
  private readonly instanceId = Math.random().toString(36).slice(2);
  private voiceChannel?: BroadcastChannel;

  private setupVoiceLock(): void {
    if (typeof BroadcastChannel === 'undefined') return;
    this.voiceChannel = new BroadcastChannel('lucky-voice');
    this.voiceChannel.onmessage = (event: MessageEvent<{ type: string; id: string }>) => this.zone.run(() => {
      if (!event.data || event.data.id === this.instanceId) return;
      // Outra instância assumiu a voz: esta fica muda (continua mostrando as mensagens).
      if (event.data.type === 'claim') this.yieldVoice();
    });
    this.claimVoice(false);
  }

  /** Assume a voz e o microfone (a instância mais recente, ou a que recebeu o clique). */
  claimVoice(startListening = true): void {
    const wasOwner = this.isVoiceOwner;
    this.isVoiceOwner = true;
    this.voiceChannel?.postMessage({ type: 'claim', id: this.instanceId });
    if (!wasOwner && startListening && this.wakeMode && !this.listening) void this.autoStartWake();
    this.changeDetector.detectChanges();
  }

  private yieldVoice(): void {
    if (!this.isVoiceOwner) return;
    this.isVoiceOwner = false;
    this.stopListening();
    this.stopSpeaking();
    this.changeDetector.detectChanges();
  }

  /** Som bloqueado pelo navegador (falta o 1º clique na página). */
  soundBlocked = false;
  private pendingSpeech = '';

  /** Primeiro clique/tecla em qualquer lugar: libera o áudio e fala o que ficou pendente. */
  @HostListener('document:pointerdown')
  @HostListener('document:keydown')
  unlockSound(): void {
    // Clicou nesta aba: ela passa a ser a dona da voz (as outras ficam mudas).
    if (!this.isVoiceOwner) this.claimVoice();
    if (!this.playerContext || this.playerContext.state !== 'running') this.ensurePlayerContext();
    if (!this.soundBlocked) return;
    this.soundBlocked = false;
    const pending = this.pendingSpeech;
    this.pendingSpeech = '';
    if (pending) setTimeout(() => this.say(pending), 50);
    this.changeDetector.detectChanges();
  }

  private speechUnlocked = false;

  /** Fala "nada" (volume 0) durante um toque: o Safari passa a aceitar as falas seguintes. */
  unlockSpeech(): void {
    if (this.speechUnlocked) return;
    this.speechUnlocked = true;
    // Web Audio (voz do LUCKY online): libera tocando um silêncio dentro do toque.
    const context = this.ensurePlayerContext();
    if (context) {
      try {
        const silence = context.createBufferSource();
        silence.buffer = context.createBuffer(1, 1, 22050);
        silence.connect(context.destination);
        silence.start();
      } catch { /* */ }
    }
    if (!('speechSynthesis' in window)) return;
    try {
      const silent = new SpeechSynthesisUtterance(' ');
      silent.volume = 0;
      silent.lang = 'pt-BR';
      window.speechSynthesis.speak(silent);
      this.pickBrowserVoice();
    } catch { /* sem voz */ }
  }

  private sayWithBrowser(text: string): void {
    if (!('speechSynthesis' in window)) return this.doneSpeaking();
    // Garante que a voz do LUCKY (Piper) não continue tocando junto.
    if (this.player) {
      this.player.onended = this.player.onerror = null;
      this.player.pause();
      this.player = undefined;
    }
    // Safari descarta a fala quando speak() vem logo depois de cancel(): só cancela se houver algo tocando e espera um instante.
    const busy = window.speechSynthesis.speaking || window.speechSynthesis.pending;
    if (busy) window.speechSynthesis.cancel();
    if (!this.browserVoice) this.pickBrowserVoice();
    const utterance = new SpeechSynthesisUtterance(text.replace(/\b(LUCKY|KYRO|LUCKY)\b/gi, 'Káiro').replace(/\bLucky\b/gi, 'Lúqui'));
    utterance.lang = 'pt-BR';
    if (this.browserVoice) utterance.voice = this.browserVoice;
    utterance.rate = 1.05;
    utterance.pitch = 0.8;
    utterance.onstart = () => this.zone.run(() => { this.mood = 'speaking'; this.changeDetector.detectChanges(); });
    utterance.onend = utterance.onerror = () => this.zone.run(() => this.doneSpeaking());
    if (busy) setTimeout(() => window.speechSynthesis.speak(utterance), 80);
    else window.speechSynthesis.speak(utterance);
    // Safari às vezes fica "pausado" depois de trocar de aba: retoma.
    if (window.speechSynthesis.paused) window.speechSynthesis.resume();
  }

  private doneSpeaking(): void {
    cancelAnimationFrame(this.talkFrame);
    this.talk = 0;
    if (this.speakingText) { this.lastSpoken = this.speakingText; this.lastSpokenAt = Date.now(); }
    this.speakingText = '';
    this.mood = this.listening && this.wakeArmed ? 'listening' : 'idle';
    if (this.expectAnswer || this.lesson || this.pending || this.choice || this.awaitingSteps) this.listenForAnswer();
    this.scheduleMiniClose();
    this.changeDetector.detectChanges();
  }

  /** Há uma pergunta do LUCKY esperando resposta (sim/não, tela, botão, ações da cena…). */
  private get awaitingAnswer(): boolean {
    return this.expectAnswer || !!this.lesson || !!this.pending || !!this.awaitingSteps || !!this.awaitingField || !!this.ui.activeForm;
  }

  /**
   * Nome ouvido torto no começo da frase ("Arom", "Ouron", "Auran"…): parecido com
   * "lucky" (até 2 letras de diferença) conta como chamado. Devolve no formato de match do regex.
   */
  private fuzzyWake(heard: string): RegExpMatchArray | null {
    const first = /^\s*([^\s,.!?]+)/.exec(heard);
    if (!first) return null;
    const word = normalize(first[1]);
    if (word.length < 3 || word.length > 7) return null;
    // Palavras comuns parecidas que não são o nome.
    if (['ouro', 'outro', 'outra', 'agora', 'aqui', 'hora', 'auto', 'arroz', 'aula', 'aura', 'ao', 'aonde', 'autor', 'autora', 'giro', 'tiro', 'ciro', 'miro', 'firo', 'viro', 'piro', 'caro', 'raro', 'kit', 'aro', 'ouro', 'quero', 'claro', 'cara', 'luca', 'lucas', 'lucy', 'luci', 'lume', 'luxe', 'lupe', 'nuke', 'duke', 'lute', 'luta', 'luva', 'lua', 'luar', 'luis', 'luiz', 'lula', 'lago', 'lata', 'laje', 'lave', 'leve', 'lixo', 'lake'].includes(word)) return null;
    const distance = (a: string, b: string) => {
      const row = Array.from({ length: b.length + 1 }, (_, i) => i);
      for (let i = 1; i <= a.length; i++) {
        let previous = row[0];
        row[0] = i;
        for (let j = 1; j <= b.length; j++) {
          const current = row[j];
          row[j] = Math.min(row[j] + 1, row[j - 1] + 1, previous + (a[i - 1] === b[j - 1] ? 0 : 1));
          previous = current;
        }
      }
      return row[b.length];
    };
    // Nome novo (LUCKY, falado "Káiro"/"Kíro"): até 1 letra de diferença. Nome antigo: até 2.
    // Palavra de chamada "Lucky" (ou como o Chrome escreve: "Luck", "Laki"…): até 1 letra de diferença.
    if (!['lucky', 'luke', 'luki', 'luqui'].some((name) => distance(word, name) <= 1)) return null;
    const match = [first[0]] as unknown as RegExpMatchArray;
    match.index = 0;
    return match;
  }

  /**
   * O microfone ouviu a própria voz do LUCKY? Compara com o que ele está falando:
   * se quase todas as palavras ouvidas estão na fala dele, é eco e não resposta.
   */
  private isOwnEcho(heard: string, speech = this.speakingText): boolean {
    const spoken = new Set(normalize(speech).split(' '));
    const words = normalize(heard).split(' ').filter((word) => word.length >= 2);
    if (!words.length) return true;
    const inSpeech = words.filter((word) => spoken.has(word)).length;
    return words.length === 1 ? inSpeech === 1 : inSpeech / words.length >= 0.6;
  }

  /** O LUCKY fez uma pergunta: escuta a resposta direto (sem "LUCKY") por alguns segundos. */
  private expectAnswer = false;
  /** Última frase que o LUCKY falou (para não tomar o eco dela como resposta logo depois). */
  private lastSpoken = '';
  private lastSpokenAt = 0;
  private listenForAnswer(): void {
    this.expectAnswer = false;
    if (!this.listening || !this.wakeMode || !this.isVoiceOwner) return;
    // Sempre ouvindo pelo servidor: normalmente só age com "Lucky". Mas o LUCKY acabou de
    // perguntar algo (sim/não, escolha…): a próxima frase vale como resposta, sem o nome.
    if (this.cloudStt) {
      if (Date.now() >= this.nameHeardUntil) {
        // pausa curta para o microfone não pegar o fim da própria fala do LUCKY
        this.nameHeardUntil = Date.now() + 12000;
      }
      if (Date.now() < this.nameHeardUntil) {
        // acabou de chamar "Lucky": a próxima frase vale sem o nome
        this.nameHeardUntil = Date.now() + 10000;
        this.mood = 'listening';
        this.bubble = 'Pode falar, estou ouvindo…';
        clearTimeout(this.wakeTimer);
        this.wakeTimer = setTimeout(() => this.zone.run(() => {
          if (this.mood !== 'listening' || Date.now() < this.nameHeardUntil) return;
          this.mood = 'idle';
          this.bubble = 'Estou aqui. É só dizer “Lucky”.';
          this.changeDetector.detectChanges();
        }), 10500);
        this.changeDetector.detectChanges();
        return;
      }
      this.bubble = 'Responda dizendo “Lucky, sim” ou toque no microfone.';
      this.changeDetector.detectChanges();
      return;
    }
    // Pequena pausa para o microfone não pegar o fim da própria fala.
    setTimeout(() => this.zone.run(() => {
      if (this.mood === 'speaking' || this.mood === 'thinking' || !this.listening) return;
      this.armWake(15000);
      this.bubble = 'Pode responder, estou ouvindo…';
      this.changeDetector.detectChanges();
    }), 350);
  }

  private stopSpeaking(): void {
    if (this.cloudSource) {
      const source = this.cloudSource;
      this.cloudSource = undefined;
      source.onended = null;
      try { source.stop(); } catch { /* já parou */ }
    }
    if (this.player) {
      this.player.onended = this.player.onerror = null;
      this.player.pause();
      this.player = undefined;
    }
    if ('speechSynthesis' in window) window.speechSynthesis.cancel();
    cancelAnimationFrame(this.talkFrame);
    this.talk = 0;
    this.speakingText = '';
    if (this.mood === 'speaking') this.mood = 'idle';
  }

  /** Som curto de "ativação" do LUCKY antes de falar. */
  private async chime(): Promise<void> {
    // chamou o LUCKY: pausa a música/vídeo até ele terminar de responder
    this.hub.duck();
    this.duckBusyAt = Date.now();
    const context = this.ensurePlayerContext();
    if (!context) return;
    const now = context.currentTime;
    for (const [index, frequency] of [880, 1320].entries()) {
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      oscillator.type = 'sine';
      oscillator.frequency.value = frequency;
      gain.gain.setValueAtTime(0, now + index * 0.09);
      gain.gain.linearRampToValueAtTime(0.12, now + index * 0.09 + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.001, now + index * 0.09 + 0.12);
      oscillator.connect(gain).connect(context.destination);
      oscillator.start(now + index * 0.09);
      oscillator.stop(now + index * 0.09 + 0.13);
    }
    await this.delay(200);
  }

  private ensurePlayerContext(): AudioContext | undefined {
    try {
      this.playerContext ??= new AudioContext();
      if (this.playerContext.state === 'suspended') void this.playerContext.resume();
      return this.playerContext;
    } catch {
      return undefined;
    }
  }

  /** A boca do rosto abre conforme o volume real do áudio que está tocando. */
  private followMouth(audio: HTMLAudioElement): void {
    const context = this.ensurePlayerContext();
    if (!context) return;
    try {
      const source = context.createMediaElementSource(audio);
      const analyser = context.createAnalyser();
      analyser.fftSize = 256;
      source.connect(analyser);
      analyser.connect(context.destination);
      this.followAnalyser(analyser);
    } catch { /* sem Web Audio: a boca usa a animação padrão */ }
  }

  private followAnalyser(analyser: AnalyserNode): void {
    try {
      const data = new Uint8Array(analyser.fftSize);
      const loop = () => {
        analyser.getByteTimeDomainData(data);
        let peak = 0;
        for (const value of data) peak = Math.max(peak, Math.abs(value - 128));
        const level = Math.min(1, peak / 60);
        if (Math.abs(level - this.talk) > 0.05) {
          this.talk = level;
          // só a boca: muda a variável CSS direto (sem redesenhar a conversa toda)
          this.hostElement.nativeElement.querySelectorAll<HTMLElement>('.avatar').forEach((el) => el.style.setProperty('--talk', level.toFixed(2)));
        }
        this.talkFrame = requestAnimationFrame(loop);
      };
      this.zone.runOutsideAngular(() => { this.talkFrame = requestAnimationFrame(loop); });
    } catch { /* sem Web Audio: a boca usa a animação padrão */ }
  }

  private pickBrowserVoice(): void {
    if (!('speechSynthesis' in window)) return;
    const voices = window.speechSynthesis.getVoices().filter((voice) => voice.lang.toLowerCase().startsWith('pt'));
    this.browserVoice = voices.find((voice) => /br/i.test(voice.lang) && /google|natural|online|francisca|antonio/i.test(voice.name))
      ?? voices.find((voice) => /br/i.test(voice.lang)) ?? voices[0];
  }

  // =====================================================================
  // Voz: ouvir (botão do microfone e ativação automática por "LUCKY")
  // =====================================================================

  toggleListening(): void {
    this.unlockSpeech();
    if (this.recorder) {
      this.finishRecording();
      return;
    }
    // Tocou no microfone com o LUCKY falando ou pensando: interrompe e já escuta o novo pedido.
    if (this.mood === 'speaking' || this.mood === 'thinking') this.cancelCurrent();
    if (this.cloudStt || (CLOUD && !this.nativeHeard && 'MediaRecorder' in window)) {
      void this.recordOnce();
      return;
    }
    if (this.listening && !this.wakeMode) {
      this.stopListening();
      return;
    }
    if (this.listening && this.wakeMode) {
      // Escutando em segundo plano: 1º toque abre o pedido, 2º toque cancela.
      if (this.wakeArmed) {
        if (this.resumeWakeAfter) this.stopListening();
        else this.disarmWake();
      } else if (this.isIOS) {
        this.listenOnce();
      } else {
        this.armWake();
      }
      return;
    }
    void this.startListening(false);
  }

  toggleWakeMode(): void {
    this.wakeMode = !this.wakeMode;
    this.savePrefs();
    this.stopListening();
    if (this.wakeMode) void this.startListening(true);
  }

  /** Liga a escuta automática ao abrir a tela, se o microfone já foi permitido antes. */
  private async autoStartWake(): Promise<void> {
    if (!this.wakeMode || !this.speechSupported || !this.secureContext || !this.isVoiceOwner) return;
    try {
      const permission = await navigator.permissions.query({ name: 'microphone' as PermissionName });
      if (permission.state === 'granted') void this.startListening(true);
      else this.bubble = 'Toque no microfone uma vez para liberar a ativação por voz. Depois é só dizer “Lucky”.';
      permission.onchange = () => { if (permission.state === 'granted' && this.wakeMode && !this.listening) void this.startListening(true); };
    } catch {
      void this.startListening(true);
    }
    this.changeDetector.detectChanges();
  }

  /** Microfone "aberto" para um pedido (botão fica vermelho com o ícone de parar). */
  get micActive(): boolean {
    return this.listening && (!this.wakeMode || this.wakeArmed);
  }

  /** iPhone: troca a escuta contínua por uma escuta curta só para o pedido. */
  private listenOnce(): void {
    this.stopListening();
    this.resumeWakeAfter = true;
    void this.startListening(false);
  }

  /** Cancela o pedido em andamento e volta a esperar a palavra "LUCKY". */
  private disarmWake(): void {
    this.wakeArmed = false;
    clearTimeout(this.wakeTimer);
    clearTimeout(this.commandTimer);
    this.commandBuffer = '';
    this.interim = '';
    if (this.mood === 'listening') this.mood = 'idle';
    this.bubble = 'Microfone desligado. É só dizer “Lucky” ou tocar de novo.';
    this.changeDetector.detectChanges();
  }

  private armWake(timeout = 8000): void {
    this.wakeArmed = true;
    this.mood = 'listening';
    this.bubble = 'Sim? Estou ouvindo…';
    if (!this.isIOS) void this.chime();
    clearTimeout(this.wakeTimer);
    // Se não vier pedido em 8 s, volta a esperar a palavra "LUCKY".
    this.wakeTimer = setTimeout(() => {
      if (!this.wakeArmed) return;
      this.wakeArmed = false;
      if (this.mood === 'listening') this.mood = 'idle';
      this.interim = '';
      this.bubble = 'Estou aqui. É só dizer “Lucky”.';
      this.changeDetector.detectChanges();
    }, timeout);
    this.changeDetector.detectChanges();
  }

  private async startListening(continuous: boolean): Promise<void> {
    if (!this.isVoiceOwner) this.claimVoice(false);
    if (!this.speechSupported) {
      this.push('lucky', 'Este navegador não reconhece voz. Use o Google Chrome ou digite sua pergunta.');
      return;
    }
    if (!this.secureContext) {
      this.push('lucky', 'O microfone só funciona em conexão segura (https ou localhost). Abra o LUCKY por https ou digite sua pergunta.');
      return;
    }
    if (this.cloudStt) {
      if (continuous) {
        void this.startCloudWake();
      } else {
        void this.recordOnce();
      }
      return;
    }
    this.stopSpeaking();
    const Recognition = ((window as unknown as Record<string, unknown>)['SpeechRecognition'] ?? (window as unknown as Record<string, unknown>)['webkitSpeechRecognition']) as new () => SpeechRecognitionLike;
    const recognition = new Recognition();
    recognition.lang = 'pt-BR';
    recognition.continuous = continuous;
    recognition.interimResults = true;
    this.wakeArmed = !continuous;
    recognition.onresult = (event) => this.zone.run(() => this.onSpeech(event, continuous));
    recognition.onerror = (event) => this.zone.run(() => {
      const messages: Record<string, string> = {
        'not-allowed': 'O navegador bloqueou o microfone. Clique no cadeado ao lado do endereço, em “Microfone”, escolha “Permitir” e recarregue a página.',
        'service-not-allowed': 'O navegador bloqueou o reconhecimento de voz. Libere o microfone no cadeado ao lado do endereço.',
        'audio-capture': 'Não consegui abrir o microfone. Confira se o headset está ligado e definido como microfone padrão do Windows.',
        'network': 'O reconhecimento de voz do Chrome precisa de internet e não conseguiu conectar.',
        'no-speech': 'Não ouvi nada. Fale mais perto do microfone.',
        'language-not-supported': 'Este navegador não reconhece português. Use o Google Chrome.',
      };
      if (CLOUD && 'MediaRecorder' in window && (event.error === 'network' || event.error === 'service-not-allowed')) {
        this.cloudStt = true;
        try { localStorage.setItem('lucky.stt', 'cloud'); } catch { /* sem armazenamento */ }
        if (this.recognition === recognition) this.stopListening();
        this.voiceProblem = '';
        this.bubble = 'Vou te ouvir pelo servidor do LUCKY. Toque no microfone e fale.';
        this.changeDetector.detectChanges();
        // Se foi um toque no microfone, já começa a gravar (sem pedir outro toque).
        if (!continuous) void this.recordOnce();
        return;
      }
      const message = messages[event.error];
      if (!message) return;
      // No modo automático, silêncio é normal: só avisa erros reais.
      if (continuous && event.error === 'no-speech') return;
      if (event.error !== 'no-speech' && event.error !== 'network') this.wakeMode = false;
      this.voiceProblem = message;
      this.push('lucky', message, undefined, false);
    });
    recognition.onend = () => this.zone.run(() => {
      // O navegador encerra a escuta contínua de tempos em tempos: reinicia sozinho.
      if (this.wakeMode && continuous && this.recognition === recognition) {
        try { recognition.start(); } catch { /* já reiniciando */ }
        return;
      }
      if (this.recognition === recognition) this.stopListening();
      if (!continuous && this.resumeWakeAfter) {
        this.resumeWakeAfter = false;
        if (this.wakeMode && !this.recognition) setTimeout(() => this.zone.run(() => { if (this.wakeMode && !this.recognition) void this.startListening(true); }), 400);
      }
    });
    this.recognition = recognition;
    try {
      recognition.start();
    } catch {
      return;
    }
    this.listening = true;
    this.voiceProblem = '';
    this.mood = continuous ? 'idle' : 'listening';
    this.bubble = continuous ? 'Estou ouvindo. É só dizer “Lucky” e o seu pedido.' : 'Pode falar, estou ouvindo…';
    if (!this.isIOS) await this.startMeter();
    this.changeDetector.detectChanges();
  }

  private onSpeech(event: Parameters<NonNullable<SpeechRecognitionLike['onresult']>>[0], continuous: boolean): void {
    let finalText = '';
    let partial = '';
    if (event.results.length) this.nativeHeard = true;
    for (let i = event.resultIndex; i < event.results.length; i++) {
      const result = event.results[i];
      if (result.isFinal) finalText += result[0].transcript;
      else partial += result[0].transcript;
    }
    const heard = (finalText || partial).trim();
    // Enquanto o LUCKY fala ou processa, só a palavra "LUCKY" é ouvida: ela interrompe tudo
    // e assume o comando. (Se a frase dele mesmo tiver "LUCKY", espera terminar para não se cortar.)
    // LUCKY perguntou algo e ainda está falando: você pode responder por cima, sem dizer "LUCKY".
    // Ele se cala na hora e pega a resposta (o eco da própria voz no microfone é ignorado).
    if (continuous && this.mood === 'speaking' && this.awaitingAnswer && heard && !WAKE_WORD.test(heard) && !this.isOwnEcho(heard)) {
      this.stopSpeaking();
      cancelAnimationFrame(this.talkFrame);
      this.talk = 0;
      this.speakingText = '';
      this.expectAnswer = false;
      this.wakeArmed = true;
      this.mood = 'listening';
      this.bubble = 'Pode falar…';
      clearTimeout(this.wakeTimer);
      // segue abaixo e trata a fala como resposta
    }
    const busy = this.mood === 'speaking' || this.mood === 'thinking';
    if (busy) {
      const wake = heard.match(WAKE_WORD);
      // só ignora se a fala dele tem "Lucky" E o que foi ouvido é a própria fala voltando
      const selfEcho = this.mood === 'speaking' && WAKE_WORD.test(normalize(this.speakingText)) && this.isOwnEcho(heard);
      if (!wake || selfEcho || !continuous) return;
      this.interrupt();
      const after = heard.slice((wake.index ?? 0) + wake[0].length).replace(/^[\s,.!]+/, '');
      this.commandBuffer = finalText ? after : '';
      this.interim = after;
      clearTimeout(this.commandTimer);
      if (after) this.commandTimer = setTimeout(() => this.zone.run(() => this.flushCommand()), this.pauseFor(finalText ? after : '', finalText ? '' : after));
      this.changeDetector.detectChanges();
      return;
    }
    if (continuous && !this.wakeArmed) {
      const match = heard.match(WAKE_WORD) ?? this.fuzzyWake(heard);
      // Só atende quando ouve o nome "LUCKY" (ou parecido: "Aurom", "Ouron"…). Sem o nome, ignora.
      if (!match) return;
      const after = heard.slice((match.index ?? 0) + match[0].length).replace(/^[\s,.!]+/, '');
      this.armWake();
      this.commandBuffer = '';
      if (!finalText) {
        this.interim = after;
        this.changeDetector.detectChanges();
        return;
      }
      finalText = after;
      partial = '';
    }
    const partialClean = partial.replace(WAKE_WORD, '').replace(/^[\s,.!]+/, '').trim();
    const command = finalText.replace(WAKE_WORD, '').replace(/^[\s,.!]+/, '').trim();
    if (!continuous) {
      this.interim = partialClean;
      if (command) {
        this.stopListening();
        this.send(command);
      }
      this.changeDetector.detectChanges();
      return;
    }
    // Modo automático: o Chrome entrega a frase em pedaços a cada pausa. Junta os pedaços e só
    // responde depois de ~1,2 s sem fala nova — assim o pedido chega completo.
    if (command) this.commandBuffer = `${this.commandBuffer} ${command}`.trim();
    this.interim = `${this.commandBuffer} ${partialClean}`.trim();
    clearTimeout(this.wakeTimer); // ainda falando: não expira a escuta
    clearTimeout(this.commandTimer);
    if (this.commandBuffer || partialClean) {
      this.commandTimer = setTimeout(() => this.zone.run(() => this.flushCommand()), this.pauseFor(this.commandBuffer, partialClean));
    }
    this.changeDetector.detectChanges();
  }

  /**
   * Quanto esperar de silêncio antes de responder: pedido já completo e reconhecido
   * ("acende a luz") responde rápido; frase cortada ("cria uma cena que…") espera mais.
   */
  private pauseFor(done: string, partial: string): number {
    if (partial) return 1500;
    const text = normalize(done);
    if (!text) return 1200;
    if (/\b(e|que|para|pra|de|do|da|com|a|o|entre|ate|quando|se|mais|tambem)$/.test(text)) return 1600;
    if (/^(cria|crie|criar|edita|edite|editar|altera|altere|muda|mude|renomeia|renomeie|aprenda|aprende|ensina|ensinar|quando)\b/.test(text)) return 1500;
    return interpret(done).type === 'unknown' ? 1000 : 600;
  }

  private commandBuffer = '';
  private commandTimer?: ReturnType<typeof setTimeout>;

  private flushCommand(): void {
    const command = this.commandBuffer.trim() || this.interim.trim();
    this.commandBuffer = '';
    this.interim = '';
    if (!command) return;
    this.wakeArmed = false;
    clearTimeout(this.wakeTimer);
    this.send(command);
  }

  stopListening(): void {
    this.wakeLoop++; // encerra o "sempre ouvindo" pelo servidor
    this.nameHeardUntil = 0;
    const recorder = this.recorder;
    this.recorder = undefined;
    if (recorder && recorder.state !== 'inactive') { try { recorder.stop(); } catch { /* já parado */ } }
    const recognition = this.recognition;
    this.recognition = undefined;
    try { recognition?.abort(); } catch { /* já parado */ }
    clearTimeout(this.wakeTimer);
    clearTimeout(this.commandTimer);
    this.commandBuffer = '';
    this.listening = false;
    this.wakeArmed = false;
    this.interim = '';
    if (this.mood === 'listening') this.mood = 'idle';
    cancelAnimationFrame(this.meterFrame);
    this.audioStream?.getTracks().forEach((track) => track.stop());
    this.audioStream = undefined;
    void this.audioContext?.close().catch(() => undefined);
    this.audioContext = undefined;
    this.levels = this.levels.map(() => 0.08);
    this.changeDetector.detectChanges();
  }

  /** Grava um pedido e transcreve no servidor do LUCKY. Para sozinho quando você para de falar. */
  private async recordOnce(): Promise<void> {
    if (this.recorder) return;
    this.stopListening();
    this.stopSpeaking();
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } });
    } catch {
      this.push('lucky', 'Não consegui abrir o microfone. Libere o microfone para este site e tente de novo.', undefined, false);
      return;
    }
    const type = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg'].find((kind) => MediaRecorder.isTypeSupported?.(kind)) || '';
    const recorder = new MediaRecorder(stream, type ? { mimeType: type } : undefined);
    this.recorder = recorder;
    this.recordChunks = [];
    this.audioStream = stream;
    recorder.ondataavailable = (event) => { if (event.data.size) this.recordChunks.push(event.data); };
    recorder.onstop = () => this.zone.run(() => {
      if (this.recorder !== recorder) return; // cancelado
      this.recorder = undefined;
      void this.transcribe(recorder.mimeType || type || 'audio/webm');
    });
    recorder.start(250);
    this.listening = true;
    this.wakeArmed = true;
    this.voiceProblem = '';
    this.mood = 'listening';
    this.interim = '';
    this.bubble = 'Pode falar… (toque de novo para enviar)';
    this.changeDetector.detectChanges();

    // onda sonora + fim automático no silêncio
    try {
      const context = new AudioContext();
      this.audioContext = context;
      if (context.state === 'suspended') void context.resume().catch(() => undefined);
      const analyser = context.createAnalyser();
      analyser.fftSize = 1024;
      context.createMediaStreamSource(stream).connect(analyser);
      const data = new Uint8Array(analyser.fftSize);
      const started = performance.now();
      let heardAt = 0;
      let lastLoud = 0;
      let lastTick = started;
      let floor = -1;
      this.recordVoiceMs = 0;
      const tick = () => {
        if (this.recorder !== recorder) return;
        analyser.getByteTimeDomainData(data);
        let peak = 0;
        for (const value of data) peak = Math.max(peak, Math.abs(value - 128));
        const level = peak / 128;
        const now = performance.now();
        // ruído de fundo (ventilador, TV): acompanha o nível mais baixo para não confundir com fala
        // sobe devagar (a própria fala não vira "ruído") e tem teto, para nunca ignorar a voz
        floor = Math.min(0.12, floor < 0 ? Math.min(level, 0.05) : level < floor ? level : floor + (level - floor) * 0.002);
        // falando: precisa de voz mais forte (evita pegar a própria fala do LUCKY)
      const voiceLevel = this.mood === 'speaking' ? Math.max(0.2, floor * 2.6 + 0.08) : Math.max(0.08, floor * 1.6 + 0.03);
        if (level > voiceLevel) { lastLoud = now; heardAt ||= now; this.recordVoiceMs += now - lastTick; }
        lastTick = now;
        this.levels = this.levels.map((_, i) => Math.max(0.08, Math.min(1, level * 2.4 * (0.55 + 0.45 * Math.abs(Math.sin(i * 0.7 + now / 120))))));
        // pausa curta no meio da frase não corta; frase comprida espera um pouco mais
        const tail = now - heardAt > 2500 ? 1300 : 1100;
        if ((heardAt && now - lastLoud > tail) || (!heardAt && now - started > 6000) || now - started > 12000) {
          this.finishRecording();
          return;
        }
        this.changeDetector.detectChanges();
        this.meterFrame = requestAnimationFrame(tick);
      };
      this.meterFrame = requestAnimationFrame(tick);
    } catch {
      this.recordVoiceMs = 1000; // sem medidor: não dá para saber, deixa o servidor decidir
      setTimeout(() => { if (this.recorder === recorder) this.finishRecording(); }, 7000);
    }
  }

  // ---------- "Sempre ouvindo" pelo servidor (sem o reconhecimento do Chrome) ----------
  // Microfone aberto; quando detecta fala, manda só aquele trecho para transcrever.
  // Age se a frase começa com "Lucky" (ou se o LUCKY acabou de perguntar algo).
  private wakeLoop = 0;
  private wakeSending = false;
  private nameHeardUntil = 0;

  private async startCloudWake(): Promise<void> {
    const loop = ++this.wakeLoop;
    cancelAnimationFrame(this.meterFrame);
    this.audioStream?.getTracks().forEach((track) => track.stop());
    void this.audioContext?.close().catch(() => undefined);
    this.audioStream = undefined;
    this.audioContext = undefined;
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } });
    } catch {
      this.bubble = 'Toque no microfone uma vez para liberar a ativação por voz. Depois é só dizer “Lucky”.';
      this.changeDetector.detectChanges();
      return;
    }
    if (loop !== this.wakeLoop) { stream.getTracks().forEach((t) => t.stop()); return; }
    this.audioStream = stream;
    this.micLabel = stream.getAudioTracks()[0]?.label.replace(/\s*\(.*?:.*?\)\s*$/, '') || 'Microfone padrão';
    this.listening = true;
    this.wakeArmed = false;
    this.voiceProblem = '';
    if (this.mood === 'listening') this.mood = 'idle';
    this.bubble = 'Estou ouvindo. É só dizer “Lucky” e o seu pedido.';
    this.changeDetector.detectChanges();

    const type = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg'].find((kind) => MediaRecorder.isTypeSupported?.(kind)) || '';
    const context = new AudioContext();
    this.audioContext = context;
    if (context.state === 'suspended') {
      void context.resume().catch(() => undefined);
      // Recarregou a página: o navegador só libera o áudio depois de um toque na tela.
      setTimeout(() => {
        if (loop === this.wakeLoop && context.state === 'suspended') {
          this.bubble = 'Toque em qualquer lugar da tela uma vez para eu começar a ouvir o “Lucky”.';
          this.changeDetector.detectChanges();
        }
      }, 800);
    }
    // O nível do microfone é lido no próprio processamento de áudio (continua funcionando com a
    // aba em segundo plano ou outra janela na frente — requestAnimationFrame parava nesses casos).
    const source = context.createMediaStreamSource(stream);
    const processor = context.createScriptProcessor(2048, 1, 1);
    const mute = context.createGain();
    mute.gain.value = 0;
    source.connect(processor);
    processor.connect(mute);
    mute.connect(context.destination);

    // O gravador fica sempre rodando (assim o começo do "Lucky" não se perde) e é renovado no silêncio.
    let recorder: MediaRecorder | null = null;
    let chunks: Blob[] = [];
    let segStart = 0;
    let seg: WakeSegment = { chimed: false, probed: false, done: false };
    const startRec = () => {
      chunks = [];
      seg = { chimed: false, probed: false, done: false };
      const rec = new MediaRecorder(stream, type ? { mimeType: type } : undefined);
      rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
      rec.start(250);
      recorder = rec;
      segStart = performance.now();
    };
    const stopRec = (keep: boolean, voiceMs: number) => {
      const rec = recorder;
      recorder = null;
      if (!rec || rec.state === 'inactive') return;
      const mine = chunks;
      const mySeg = seg;
      if (!keep) mySeg.done = true;
      rec.onstop = keep ? () => this.zone.run(() => void this.sendWakeSegment(new Blob(mine, { type: rec.mimeType || type || 'audio/webm' }), voiceMs, loop, mySeg)) : null;
      try { rec.stop(); } catch { /* já parado */ }
    };

    let floor = -1;
    let heardAt = 0;
    let lastLoud = 0;
    let voiceMs = 0;
    let lastTick = performance.now();
    let lastPaint = 0;
    const tick = (samples: Float32Array) => {
      if (loop !== this.wakeLoop || this.audioStream !== stream) {
        stopRec(false, 0);
        processor.onaudioprocess = null;
        try { source.disconnect(); processor.disconnect(); } catch { /* já desligado */ }
        return;
      }
      let peak = 0;
      for (let i = 0; i < samples.length; i++) { const v = Math.abs(samples[i]); if (v > peak) peak = v; }
      const level = Math.min(1, peak);
      const now = performance.now();
      if (this.bubble.startsWith('Toque em qualquer lugar da tela')) { this.bubble = 'Estou ouvindo. É só dizer “Lucky” e o seu pedido.'; lastPaint = 0; }
      // Com música/vídeo tocando o "barulho de fundo" sobe rápido para acompanhar o som (senão a
      // música inteira parecia fala, o trecho nunca terminava e o "Lucky" se perdia no meio).
      const music = this.hub.anyPlaying;
      const rise = music ? (heardAt ? 0.003 : 0.02) : 0.002;
      floor = Math.min(music ? 0.45 : 0.12, floor < 0 ? Math.min(level, 0.05) : level < floor ? level : floor + (level - floor) * rise);
      // falando: precisa de voz mais forte (evita pegar a própria fala do LUCKY)
      const voiceLevel = this.mood === 'speaking' ? Math.max(0.2, floor * 2.6 + 0.08) : Math.max(0.08, floor * 1.6 + 0.03);
      this.levels = this.levels.map((_, i) => Math.max(0.08, Math.min(1, level * 2.4 * (0.55 + 0.45 * Math.abs(Math.sin(i * 0.7 + now / 120))))));
      // Só para quando o pedido está sendo gravado pelo toque no microfone. Continua ouvindo
      // enquanto o LUCKY pensa ou fala: "Lucky, …" interrompe e vira o novo pedido.
      const busy = !!this.recorder;
      if (busy) {
        if (recorder) stopRec(false, 0);
        heardAt = 0; voiceMs = 0;
      } else {
        if (!recorder) startRec();
        if (level > voiceLevel) { lastLoud = now; heardAt ||= now; voiceMs += now - lastTick; }
        // Bip imediato: na primeira pausinha depois de ~1 palavra (ou após 1 s de fala), manda só
        // o começo para conferir se é "Lucky" — enquanto isso continua gravando o resto do pedido.
        const s = seg;
        const rec = recorder as MediaRecorder | null;
        if (rec && heardAt && !s.probed && voiceMs >= 200 && (now - lastLoud >= 140 || now - heardAt >= 1000) && !(Date.now() < this.nameHeardUntil)) {
          s.probed = true;
          const mine = chunks;
          rec.addEventListener('dataavailable', () => this.zone.run(() => void this.probeWake(new Blob(mine.slice(), { type: rec.mimeType || type || 'audio/webm' }), s, loop)), { once: true });
          try { rec.requestData(); } catch { s.probed = false; }
        }
        const tail = now - heardAt > 2500 ? 900 : now - heardAt < 1100 ? 500 : 750;
        if (heardAt && (now - lastLoud > tail || now - heardAt > (music ? 5000 : 10000))) {
          // fim da fala: manda o trecho
          stopRec(true, voiceMs);
          heardAt = 0; voiceMs = 0;
        } else if (!heardAt && now - segStart > 4000) {
          // só silêncio: renova o gravador
          stopRec(false, 0);
        }
      }
      lastTick = now;
      if (!document.hidden && now - lastPaint > 150) { lastPaint = now; this.changeDetector.detectChanges(); }
    };
    // fora da zona do Angular: roda ~20x por segundo e redesenha só quando precisa
    this.zone.runOutsideAngular(() => { processor.onaudioprocess = (event) => tick(event.inputBuffer.getChannelData(0)); });
  }

  /** Primeiro toque/tecla na página: libera o áudio do "sempre ouvindo" (regra do navegador). */
  private readonly unlockAudio = () => {
    if (this.audioContext?.state === 'suspended') void this.audioContext.resume().catch(() => undefined);
    // libera também o som do bip (senão o primeiro bip sai atrasado ou mudo)
    this.ensurePlayerContext();
  };

  /** Ouviu só "Lucky": bip (já tocado) e escuta a próxima frase sem precisar repetir o nome. */
  private heardName(): void {
    this.nameHeardUntil = Date.now() + 15000;
    this.activeSeq = this.requestSeq;
    this.listenForAnswer();
  }

  /** Transcreve só o começo da fala: se for "Lucky", bipa na hora (o resto continua gravando). */
  private async probeWake(audio: Blob, seg: WakeSegment, loop: number): Promise<void> {
    if (audio.size < 1500 || loop !== this.wakeLoop) return;
    const speech = this.mood === 'speaking' ? this.speakingText : '';
    try {
      const heard = await this.sttText(audio, 'probe=1');
      if (loop !== this.wakeLoop || seg.done || seg.chimed || !heard) return;
      if (this.wakeEnd(heard) < 0) return;
      // a própria voz do LUCKY dizendo "Lucky" no microfone
      if (speech && this.isOwnEcho(heard, speech)) return;
      seg.chimed = true;
      // chamou no meio de uma resposta: cala e descarta a resposta antiga
      if (this.mood === 'speaking' || this.mood === 'thinking') this.cancelCurrent();
      void this.chime();
      this.nameHeardUntil = Date.now() + 15000;
      this.wakeArmed = false;
      this.mood = 'listening';
      this.bubble = 'Pode falar, estou ouvindo…';
      this.changeDetector.detectChanges();
    } catch { /* sem internet: o trecho inteiro ainda é conferido */ }
  }

  /**
   * Onde termina o "Lucky" no texto ouvido (-1 = não chamou). Tem que ser a primeira palavra (ou
   * depois de "ei/oi"); com música tocando a letra pode vir antes, então aceita "Lucky" nas
   * primeiras palavras (só a forma certa do nome, para a letra da música não disparar sozinha).
   */
  private wakeEnd(heard: string): number {
    // "no key" / "low key": o "Lucky" transcrito como duas palavras
    const split = /^\s*(?:(?:ei|hey|oi|olá|ola)[\s,]+)?(?:no|low|lo|lou)[\s-]?key\b[\s,.!?]*/i.exec(heard);
    if (split) return split[0].length;
    const lead =/^\s*(?:(?:ei|hey|oi|olá|ola)[\s,]+)?([^\s,.!?]+)[\s,.!?]*/i.exec(heard);
    if (lead && (WAKE_WORD.test(lead[1]) || isWakeWord(lead[1]))) return lead[0].length;
    if (!this.hub.anyPlaying && !this.hub.ducked) return -1;
    const words = /([^\s,.!?]+)[\s,.!?]*/g;
    let m: RegExpExecArray | null;
    for (let n = 0; (m = words.exec(heard)) && n < 8; n++) {
      if (/^(lucky|lucki|luky|lu+qu[ií]+|lúqu[ií]+|luqúi|lu+kk?[iy])$/i.test(m[1])) return m.index + m[0].length;
    }
    return -1;
  }

  private async sttText(audio: Blob, query = ''): Promise<string> {
    const token = sessionToken();
    const response = await fetch(`${luckyBase()}/stt${query ? `?${query}` : ''}`, {
      method: 'POST',
      headers: { 'Content-Type': audio.type.split(';')[0], ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: audio,
    });
    return String(((await response.json().catch(() => ({}))) as { text?: string }).text || '').trim();
  }

  private async sendWakeSegment(audio: Blob, voiceMs: number, loop: number, seg: WakeSegment): Promise<void> {
    if (loop !== this.wakeLoop) { seg.done = true; return; }
    // Só age com "Lucky". Exceção: você disse só "Lucky" há pouco → a próxima frase é o pedido.
    const answeringAtStart = Date.now() < this.nameHeardUntil;
    // LUCKY estava falando quando você falou: pode ser para interromper
    const talkingOver = this.mood === 'speaking';
    const speechAtStart = this.speakingText;
    if (audio.size < 2000 || voiceMs < (answeringAtStart || talkingOver || seg.chimed ? 120 : 300)) { seg.done = true; return; }
    this.wakeSending = true;
    // (sem "Pensando…" aqui: só aparece quando for mesmo um pedido)
    const beep = () => { if (!seg.chimed) { seg.chimed = true; void this.chime(); } };
    try {
      const heard = await this.sttText(audio, answeringAtStart || seg.chimed ? 'short=1' : '');
      seg.done = true;
      // o bip pode ter vindo durante a transcrição
      const answering = answeringAtStart || seg.chimed || Date.now() < this.nameHeardUntil;
      if (loop !== this.wakeLoop || !heard) {
        if (seg.chimed && loop === this.wakeLoop) this.heardName();
        return;
      }
      if (talkingOver && !seg.chimed) {
        const leadWord = /^\s*(?:(?:ei|hey|oi|olá|ola)[\s,]+)?([^\s,.!?]+)[\s,.!?]*/i.exec(heard);
        const called = !!leadWord && (WAKE_WORD.test(leadWord[1]) || isWakeWord(leadWord[1]));
        // a própria voz do LUCKY voltando pelo microfone: ignora. Começou com "Lucky" e ele não
        // estava dizendo o próprio nome: é você, mesmo que o pedido repita palavras da fala dele.
        const echo = this.isOwnEcho(heard, speechAtStart) && (!called || WAKE_WORD.test(normalize(speechAtStart)));
        if (echo) return;
        // é você: para de falar na hora e atende o que você disse
        this.cancelCurrent();
        beep();
        const request = called && leadWord ? heard.slice(leadWord[0].length).trim() : heard;
        if (request.replace(/[^a-zà-ú0-9]/gi, '').length < 2) {
          this.heardName();
          return;
        }
        this.nameHeardUntil = 0;
        this.send(request);
        return;
      }
      // "Lucky" tem que ser a primeira palavra (ou depois de "ei/oi"): nada de adivinhar
      const end = this.wakeEnd(heard);
      if (end >= 0) {
        const rest = heard.slice(end).replace(/^[\s,.!?]+/, '').trim();
        // som de "estou ouvindo" assim que reconhece o nome (se ainda não bipou)
        beep();
        if (rest.replace(/[^a-zà-ú0-9]/gi, '').length < 2) {
          // Só "Lucky": responde e a próxima frase (sem o nome) já vale como pedido.
          this.heardName();
          return;
        }
        this.nameHeardUntil = 0;
        this.wakeArmed = false;
        clearTimeout(this.wakeTimer);
        this.send(rest);
        return;
      }
      if (answering) {
        // o fim da própria pergunta do LUCKY voltando pelo microfone não é resposta
        // (resposta curta como "sim"/"não" sempre vale, mesmo que a pergunta tenha essas palavras)
        if (!seg.chimed && normalize(heard).split(' ').length > 2 && Date.now() - this.lastSpokenAt < 6000 && this.isOwnEcho(heard, this.lastSpoken)) return;
        this.nameHeardUntil = 0;
        this.wakeArmed = false;
        clearTimeout(this.wakeTimer);
        this.send(heard);
      }
      // sem "Lucky": era conversa da casa, ignora
    } catch { seg.done = true; /* sem internet: tenta no próximo trecho */ }
    finally {
      this.wakeSending = false;
      this.changeDetector.detectChanges();
    }
  }

  /** Quanto tempo de voz de verdade a gravação teve (silêncio/barulho curto não vira pedido). */
  private recordVoiceMs = 0;
  /** Quando o LUCKY fez a última pergunta (sim/não…): até 2 min depois, resposta curta vale. */
  private questionAt = 0;

  private finishRecording(): void {
    const recorder = this.recorder;
    if (!recorder) return;
    cancelAnimationFrame(this.meterFrame);
    if (recorder.state !== 'inactive') { try { recorder.stop(); } catch { /* já parado */ } }
  }

  private async transcribe(type: string): Promise<void> {
    const audio = new Blob(this.recordChunks, { type });
    this.recordChunks = [];
    this.stopListening();
    // esperando resposta (sim/não): fala curtinha vale
    const answering = this.awaitingAnswer || Date.now() - this.questionAt < 120000;
    if (audio.size < 2000 || this.recordVoiceMs < (answering ? 120 : 450)) {
      this.bubble = 'Não ouvi nada. Toque no microfone e fale.';
      this.changeDetector.detectChanges();
      this.resumeWake();
      return;
    }
    this.mood = 'thinking';
    this.bubble = 'Entendendo…';
    this.changeDetector.detectChanges();
    try {
      const token = sessionToken();
      const response = await fetch(`${luckyBase()}/stt${answering ? '?short=1' : ''}`, {
        method: 'POST',
        headers: { 'Content-Type': type.split(';')[0], ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: audio,
      });
      const data = await response.json().catch(() => ({})) as { text?: string };
      const text = String(data.text || '').trim().replace(new RegExp(`^\\s*${WAKE_WORD.source}[\\s,.!?]*`, 'i'), '').trim();
      if (this.mood === 'thinking') this.mood = 'idle';
      if (!response.ok || !text) {
        this.bubble = 'Não entendi. Toque no microfone e fale de novo.';
      } else {
        this.send(text);
      }
    } catch {
      if (this.mood === 'thinking') this.mood = 'idle';
      this.bubble = 'Não consegui falar com o servidor. Confira a internet e tente de novo.';
    }
    this.resumeWake();
    this.changeDetector.detectChanges();
  }

  /** Depois de um pedido pelo botão: volta ao "sempre ouvindo", se estiver ligado. */
  private resumeWake(): void {
    if (!this.wakeMode || !this.isVoiceOwner) return;
    setTimeout(() => this.zone.run(() => {
      if (this.wakeMode && !this.recognition && !this.recorder && !(this.cloudStt && this.listening)) void this.startListening(true);
    }), 600);
  }

  /** Onda sonora real do microfone (Web Audio) enquanto escuta. */
  private async startMeter(): Promise<void> {
    try {
      this.audioStream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
      this.micLabel = this.audioStream.getAudioTracks()[0]?.label.replace(/\s*\(.*?:.*?\)\s*$/, '') || 'Microfone padrão';
      this.voiceProblem = '';
      this.audioContext = new AudioContext();
      // o Chrome pode criar o contexto "suspenso" (a onda ficava parada)
      if (this.audioContext.state === 'suspended') void this.audioContext.resume().catch(() => undefined);
      const analyser = this.audioContext.createAnalyser();
      analyser.fftSize = 128;
      this.audioContext.createMediaStreamSource(this.audioStream).connect(analyser);
      const data = new Uint8Array(analyser.frequencyBinCount);
      let lastPaint = 0;
      const draw = (now: number) => {
        this.meterFrame = requestAnimationFrame(draw);
        if (now - lastPaint < 60) return;
        lastPaint = now;
        analyser.getByteFrequencyData(data);
        const step = Math.floor(data.length / this.levels.length) || 1;
        // raiz quadrada: realça voz baixa para a onda sempre mexer quando você fala.
        // Mexe direto nas barrinhas (sem redesenhar a conversa inteira: isso deixava a tela lenta).
        const bars = this.waveRef?.nativeElement.children;
        for (let index = 0; index < this.levels.length; index++) {
          const level = Math.max(0.1, Math.min(1, Math.sqrt(data[index * step] / 255) * 1.25));
          this.levels[index] = level;
          const bar = bars?.[index] as HTMLElement | undefined;
          if (bar) bar.style.transform = `scaleY(${level.toFixed(2)})`;
        }
      };
      this.zone.runOutsideAngular(() => { this.meterFrame = requestAnimationFrame(draw); });
    } catch (error) {
      const name = (error as DOMException)?.name;
      this.voiceProblem = name === 'NotAllowedError'
        ? 'Microfone bloqueado no navegador: clique no cadeado ao lado do endereço e permita o microfone.'
        : name === 'NotFoundError' ? 'Nenhum microfone encontrado. Ligue o headset e defina como padrão no Windows.'
          : name === 'NotReadableError' ? 'O microfone está em uso por outro programa (Discord, Teams…) ou desligado.'
            : 'Não consegui abrir o microfone.';
      this.push('lucky', this.voiceProblem, undefined, false);
    }
  }

  // =====================================================================
  // Sentidos (polling das pontes)
  // =====================================================================

  private watchArduino(): void {
    if (!ARDUINO_ENABLED) return; // nuvem: sem Arduino
    this.subscriptions.push(timer(0, 1000).pipe(
      exhaustMap(() => this.http.get<{ cm?: number | null; status?: string }>(`${this.arduinoUrl}/reading`, { timeout: 4000 }).pipe(catchError(() => of(null)))),
    ).subscribe((reading) => {
      // Só mostra offline depois de 3 falhas seguidas (uma leitura lenta não derruba o status).
      if (reading !== null && reading.status !== 'waiting') { this.arduinoFails = 0; this.arduinoOnline = true; this.lastArduinoAt = Date.now(); }
      else if (++this.arduinoFails >= 3) this.arduinoOnline = false;
      this.distance = reading && typeof reading.cm === 'number' ? reading.cm : null;
      this.changeDetector.detectChanges();
    }));

    this.subscriptions.push(timer(0, 1000).pipe(
      exhaustMap(() => this.http.get<{ last: number; events: ArduinoEvent[] }>(`${this.arduinoUrl}/events?after=${this.lastEventSeq}`, { timeout: 2000 }).pipe(catchError(() => of(null)))),
    ).subscribe((batch) => {
      if (!batch) return;
      if (batch.last < this.lastEventSeq) this.lastEventSeq = 0;
      else this.lastEventSeq = batch.last;
      for (const { event } of batch.events) this.handleArduinoEvent(event, this.eventsPrimed);
      this.eventsPrimed = true;
      this.changeDetector.detectChanges();
    }));
    void firstValueFrom(this.http.get(`${this.arduinoUrl}/command?name=doorstatus`, { timeout: 3000 })).catch(() => undefined);
  }

  /** Atualiza os sentidos e, quando algo muda de verdade, o LUCKY avisa por conta própria. */
  private handleArduinoEvent(event: ArduinoEvent['event'], live: boolean): void {
    if (event.type === 'climate' && validClimateReading(event)) {
      const wasHot = this.temperature !== null && this.temperature >= 32;
      this.temperature = event.temperature;
      this.humidity = event.humidity;
      this.recordTemperature(event.temperature);
      if (live && !wasHot && event.temperature >= 32) this.notify(`Está ficando quente: ${event.temperature.toFixed(1).replace('.', ',')} °C. 🌡️`);
    } else if (event.type === 'rain' && validRainReading(event.value)) {
      const before = this.rain;
      this.rain = rainCondition(event.value, this.rain);
      if (this.rain === 'wet') {
        this.lastRainAt = Date.now();
        this.saveSensorMemory();
      }
      if (live && before === 'dry' && this.rain === 'wet') this.notify('Começou a chover! 🌧️ Recolha a roupa do varal.');
      if (live && before === 'wet' && this.rain === 'dry') this.notify('A chuva parou. ☀️');
    } else if (event.name === 'door') {
      const before = this.door;
      this.door = event.status === 'open' ? 'open' : event.status === 'closed' ? 'locked' : 'unknown';
      this.doorUpdatedAt = Date.now();
      // Mudança feita fora do LUCKY (botão na tela Sensores, cartão RFID…): anuncia só a porta,
      // sem avisar o cartão em si.
      if (live && before !== this.door && this.door !== 'unknown' && !this.ownCommandRecently()) {
        this.notify(this.door === 'open' ? 'A porta foi aberta. 🔓' : 'A porta foi trancada. 🔒');
      }
    } else if (event.name === 'led' && event.status === 'done' && live && !this.ownCommandRecently()) {
      this.notify('A luz foi acionada.');
    }
  }

  /** O próprio LUCKY mandou um comando há pouco? (evita anunciar duas vezes a mesma ação). */
  private lastOwnCommandAt = 0;

  private ownCommandRecently(): boolean {
    return Date.now() - this.lastOwnCommandAt < 6000;
  }

  private recordTemperature(value: number): void {
    const now = Date.now();
    const last = this.tempHistory[this.tempHistory.length - 1];
    if (!last || now - last.at > 60000) {
      this.tempHistory.push({ at: now, value });
      try {
        const day = JSON.parse(localStorage.getItem('lucky.tempDay') || '{"temps":[]}') as { temps?: Array<{ at: number; value: number }> };
        const temps = (day.temps ?? []).filter((entry) => now - entry.at < 24 * 3600000);
        if (!temps.length || now - temps[temps.length - 1].at > 10 * 60000) localStorage.setItem('lucky.tempDay', JSON.stringify({ temps: [...temps, { at: now, value }] }));
      } catch { /* ignorado */ }
      this.tempHistory = this.tempHistory.filter((entry) => now - entry.at < 6 * 3600000);
      this.saveSensorMemory();
    }
  }

  private watchCameras(): void {
    // Nuvem: não há análise de movimento; só carrega os nomes das câmeras.
    if (CLOUD) {
      this.cameraBridgeOnline = true;
      this.http.get<LayoutSnapshot>(`${this.cameraUrl}/layout`).subscribe({ next: (layout) => { this.labels = layout.labels ?? {}; }, error: () => undefined });
      return;
    }
    this.subscriptions.push(timer(0, 3000).pipe(
      exhaustMap(() => this.http.get<VisionSnapshot>(`${this.cameraUrl}/vision`, { timeout: 2500 }).pipe(catchError(() => of(null)))),
    ).subscribe((vision) => {
      this.vision = vision;
      this.cameraBridgeOnline = vision !== null;
      for (const alert of [...(vision?.alerts.recent ?? [])].reverse()) {
        if (alert.at <= this.lastAlertAt) continue;
        this.lastAlertAt = alert.at;
        this.cameraAlert(alert.channel, `Movimento: ${this.plural(alert.kind, 1)} na ${this.cameraName(alert.channel)}.`);
      }
      this.changeDetector.detectChanges();
    }));
    this.http.get<LayoutSnapshot>(`${this.cameraUrl}/layout`).subscribe({ next: (layout) => { this.labels = layout.labels ?? {}; }, error: () => undefined });
  }

  /**
   * Movimento numa câmera: avisa e pergunta se abre. "Sim" abre a câmera expandida.
   * Não atrapalha uma conversa em andamento (pergunta, aula ou formulário abertos): aí só avisa.
   */
  private cameraAlert(channel: number, text: string): void {
    const busy = !!(this.pending || this.lesson || this.awaitingSteps || this.ui.activeForm) || this.mood === 'thinking';
    if (busy) {
      this.notify(`${text} 🔔`);
      return;
    }
    const name = this.cameraName(channel);
    this.pending = {
      expires: Date.now() + 45000,
      action: async () => {
        this.ui.send({ type: 'openCamera', channel });
        return { text: `Abrindo a ${name}.`, ok: true };
      },
    };
    const question = `${text} Deseja abrir a câmera?`;
    this.messages = [...this.messages, { id: this.nextId++, from: 'event' as const, text: `${question} 🔔`, at: Date.now(), options: ['Sim, abrir', 'Não'] }].slice(-80);
    this.bubble = question;
    this.saveChat();
    if (this.miniAuto && this.compact && !this.isMobile) this.miniOpen = true;
    if (this.atBottom) setTimeout(() => this.scrollToEnd(), 30); else this.unread++;
    this.expectAnswer = true;
    this.say(question);
    this.changeDetector.detectChanges();
  }

  private notify(text: string, speak = true): void {
    this.push('event', text);
    if (speak) this.say(text);
  }

  // =====================================================================
  // Persistência
  // =====================================================================

  private loadChat(): void {
    try {
      const stored = JSON.parse(localStorage.getItem(CHAT_KEY) || '[]') as ChatMessage[];
      this.messages = Array.isArray(stored) ? stored.slice(-80) : [];
      this.nextId = Math.max(0, ...this.messages.map((message) => message.id)) + 1;
    } catch {
      this.messages = [];
    }
  }

  private saveChat(): void {
    try { localStorage.setItem(CHAT_KEY, JSON.stringify(this.messages)); } catch { /* armazenamento cheio */ }
  }

  private loadPrefs(): void {
    try {
      const stored = JSON.parse(localStorage.getItem(VOICE_KEY) || '{}') as { speak?: boolean; browser?: boolean; wake?: boolean };
      this.speakReplies = stored.speak !== false;
      this.useBrowserVoice = stored.browser === true;
      this.wakeMode = stored.wake !== false;
    } catch { /* padrão */ }
    this.ui.voiceState$.next({ speak: this.speakReplies, wake: this.wakeMode });
  }

  private savePrefs(): void {
    try { localStorage.setItem(VOICE_KEY, JSON.stringify({ speak: this.speakReplies, browser: this.useBrowserVoice, wake: this.wakeMode })); } catch { /* ignorado */ }
    this.ui.voiceState$.next({ speak: this.speakReplies, wake: this.wakeMode });
  }

  private loadSensorMemory(): void {
    try {
      const stored = JSON.parse(localStorage.getItem(MEMORY_KEY) || '{}') as { temps?: Array<{ at: number; value: number }>; lastRainAt?: number };
      this.tempHistory = (stored.temps ?? []).filter((entry) => Date.now() - entry.at < 6 * 3600000);
      this.lastRainAt = stored.lastRainAt ?? null;
    } catch { /* padrão */ }
  }

  private saveSensorMemory(): void {
    try { localStorage.setItem(MEMORY_KEY, JSON.stringify({ temps: this.tempHistory, lastRainAt: this.lastRainAt })); } catch { /* ignorado */ }
  }
}
