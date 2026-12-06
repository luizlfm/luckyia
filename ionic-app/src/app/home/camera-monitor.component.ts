import { HttpClient } from '@angular/common/http';
import { AfterViewChecked, ChangeDetectorRef, Component, ElementRef, HostListener, OnDestroy, OnInit, QueryList, ViewChild, ViewChildren, inject } from '@angular/core';
import Hls from 'hls.js';
import { Subscription, firstValueFrom } from 'rxjs';
import { LuckyUiService, UiCommand } from './lucky-ui.service';
import { CLOUD, cameraBase, cameraBridge, cameraBridgeAddress, cleanCameraBridge, luckyBase, saveCameraBridge } from './bridge-config';
import { LivePlayer } from './live-player';
import { CameraRecord, MAX_CHANNELS_PER_SITE, SiteInfo, defaultCamera } from './camera-data';
import { withToken } from './auth.service';

type CameraFilter = 'all' | 'online' | 'offline';
type StreamQuality = 'sd' | 'hd';
type FitMode = 'cover' | 'contain';
/** 0 = automático (todas as câmeras, grade responsiva). */
type LayoutSize = 0 | 1 | 4 | 9 | 16;
type CameraChannel = CameraRecord & { status: 'online' | 'offline'; error?: string };

interface CameraBridgeStatus {
  configured: boolean;
  /** Só na nuvem: celular da ponte (túnel até o DVR). */
  bridge?: { online: boolean; at: number } | null;
  /** Só na nuvem: ponte de vídeo ao vivo do celular de casa (https://….trycloudflare.com). */
  live?: string;
  sites: SiteInfo[];
  channels: Array<{ channel: number; site: number; local: number; status: string; error: string }>;
}

/** Formulário de local (casa): sem `slot` = novo; senha vazia ao editar = mantém a salva. */
interface SiteForm {
  slot?: number;
  name: string;
  host: string;
  rtspPort: number;
  username: string;
  password: string;
  channelCount: number;
  streamType: 'sub' | 'main';
}

interface CameraPreferences {
  layout: LayoutSize;
  fit: FitMode;
  order: number[];
  tileQuality: Record<number, StreamQuality>;
  detailQuality: StreamQuality;
  labels: Record<number, { name: string; location: string }>;
  countsExpanded: boolean;
  markMode: MarkMode;
  /** endereço do celular das câmeras (vale para todos os aparelhos) */
  cameraBridge?: string;
}

type Box = [number, number, number, number];

interface VisionObject {
  id: number;
  kind: string;
  moving: boolean;
  score: number;
  box: Box;
  trail?: Array<[number, number]>;
}

/** O que marcar na imagem: nada, só o que se move, ou tudo que for identificado. */
type MarkMode = 'off' | 'moving' | 'all';

interface VisionChannel {
  enabled: boolean;
  status: string;
  error: string;
  at: number;
  objects: VisionObject[];
  moving: Record<string, number>;
  today: Record<string, number>;
}

interface AlertSettings {
  enabled: boolean;
  channels: number[];
  kinds: string[];
  cooldownSec: number;
  beeps: number;
  sound: number;
  channelSounds: Record<number, number>;
  schedule: { mode: 'always' | 'window'; start: string; end: string };
}

/** Os 10 sons gravados no firmware do Arduino (comando 'y' + número). */
export const ALERT_SOUNDS = [
  { id: 0, name: 'Bipe duplo', hint: 'Curto e discreto', icon: 'radio-button-on-outline' },
  { id: 1, name: 'Sirene', hint: 'Sobe e desce, chama atenção', icon: 'megaphone-outline' },
  { id: 2, name: 'Alarme rápido', hint: '5 bipes agudos', icon: 'flash-outline' },
  { id: 3, name: 'Campainha', hint: 'Dim-dom de porta', icon: 'notifications-outline' },
  { id: 4, name: 'Subida', hint: '4 notas ascendentes', icon: 'trending-up-outline' },
  { id: 5, name: 'Descida', hint: '4 notas descendentes', icon: 'trending-down-outline' },
  { id: 6, name: 'Alerta grave', hint: '3 tons baixos e longos', icon: 'warning-outline' },
  { id: 7, name: 'Pássaro', hint: 'Trinado agudo', icon: 'musical-notes-outline' },
  { id: 8, name: 'Viatura', hint: 'Uí-ú alternado', icon: 'car-sport-outline' },
  { id: 9, name: 'Bipe longo', hint: 'Um tom contínuo', icon: 'remove-outline' },
] as const;

interface AlertStatus extends AlertSettings {
  active: boolean;
  arduinoOnline: boolean;
  arduinoError: string;
  recent: Array<{ at: number; channel: number; kind: string; sent: boolean; error: string; sound?: number }>;
}

interface VisionStatus {
  enabled: boolean;
  available: boolean;
  error: string;
  inferenceMs: number;
  analyzedPerSecond: number;
  serverNow: number;
  /** Horário real do instante 0 de cada stream ao vivo ("canal-qualidade" → ms). */
  clocks?: Record<string, number>;
  today: Record<string, number>;
  channels: Record<string, VisionChannel>;
  alerts: AlertStatus;
}

export const VISION_KINDS = [
  { key: 'pessoa', label: 'Pessoas', short: 'Pessoa', icon: 'walk-outline' },
  { key: 'carro', label: 'Carros', short: 'Carro', icon: 'car-outline' },
  { key: 'bicicleta', label: 'Bicicletas', short: 'Bicicleta', icon: 'bicycle-outline' },
  { key: 'moto', label: 'Motos', short: 'Moto', icon: 'speedometer-outline' },
  { key: 'caminhao', label: 'Caminhões', short: 'Caminhão', icon: 'cube-outline' },
  { key: 'onibus', label: 'Ônibus', short: 'Ônibus', icon: 'bus-outline' },
  { key: 'animal', label: 'Animais', short: 'Animal', icon: 'paw-outline' },
] as const;

interface ConfirmOptions {
  title: string;
  message: string;
  detail?: string;
  confirmLabel: string;
  icon: string;
  danger?: boolean;
}

interface AttachedPlayer {
  url: string;
  hls?: Hls;
  live?: LivePlayer;
}

const PREFERENCES_KEY = 'lucky.cameraPreferences';

export const LAYOUT_OPTIONS: Array<{ size: LayoutSize; label: string; columns: number }> = [
  { size: 0, label: 'Auto', columns: 0 },
  { size: 1, label: '1', columns: 1 },
  { size: 4, label: '4', columns: 2 },
  { size: 9, label: '9', columns: 3 },
  { size: 16, label: '16', columns: 4 },
];

@Component({
  selector: 'app-camera-monitor',
  templateUrl: 'camera-monitor.component.html',
  styleUrls: ['camera-monitor.component.scss'],
  standalone: false,
})
export class CameraMonitorComponent implements OnInit, AfterViewChecked, OnDestroy {
  private readonly http = inject(HttpClient);
  private readonly changeDetector = inject(ChangeDetectorRef);
  private readonly bridgePort = 8766;
  private readonly players = new Map<HTMLVideoElement, AttachedPlayer>();
  @ViewChildren('cameraPlayer') private cameraPlayers?: QueryList<ElementRef<HTMLVideoElement>>;
  @ViewChild('detailStage') private detailStage?: ElementRef<HTMLElement>;
  @ViewChild('detailPlayer') private detailPlayer?: ElementRef<HTMLVideoElement>;

  readonly layoutOptions = LAYOUT_OPTIONS;
  readonly visionKinds = VISION_KINDS;
  vision: VisionStatus | null = null;
  visionBusy = false;
  alertsOpen = false;
  alertForm: AlertSettings | null = null;
  alertNotice = '';
  testingAlert = false;
  readonly cooldownOptions = [5, 10, 15, 30, 60, 120, 300];
  readonly beepOptions = [1, 2, 3, 5];
  private visionTimer?: ReturnType<typeof setInterval>;
  private visionRequest = false;
  cameras: CameraChannel[] = [];
  labels: Record<number, { name: string; location: string }> = {};
  editing = false;
  editName = '';
  editLocation = '';
  filter: CameraFilter = 'all';
  query = '';
  layout: LayoutSize = 0;
  fit: FitMode = 'cover';
  page = 0;
  order: number[] = [];
  tileQuality: Record<number, StreamQuality> = {};
  detailQuality: StreamQuality = 'hd';
  selectedChannel: number | null = null;
  detailResolution = '';
  snapshotNotice = '';
  draggingChannel: number | null = null;
  dropTarget: number | null = null;

  bridgeOnline = false;
  configured = false;
  settingsOpen = false;
  /** Celular: menu suspenso com os controles do mosaico e contagem recolhível. */
  toolsOpen = false;
  statsOpen = false;
  connecting = false;
  showPassword = false;
  message = '';
  sites: SiteInfo[] = [];
  /** Local exibido no mosaico: um específico ou todos juntos. */
  siteFilter: number | 'all' = 'all';
  siteForm: SiteForm | null = null;
  siteFormError = '';
  readonly channelOptions = Array.from({ length: MAX_CHANNELS_PER_SITE }, (_, index) => index + 1);
  private statusTimer?: ReturnType<typeof setInterval>;
  private noticeTimer?: ReturnType<typeof setTimeout>;

  private get bridgeUrl(): string {
    return `${luckyBase()}`;
  }

  /** Vídeo, situação e cadastro do DVR: celular das câmeras (Tailscale) se configurado; senão nuvem/PC. */
  private get videoUrl(): string {
    return cameraBase();
  }

  /** Celular das câmeras (formulário em Configurações da tela). */
  phoneAddress = cameraBridgeAddress();
  phoneError = '';

  savePhoneBridge(): void {
    const value = this.phoneAddress.trim();
    if (value && !cleanCameraBridge(value)) { this.phoneError = 'Endereço inválido. Use o IP do Tailscale (100.x.x.x) ou o nome .ts.net.'; return; }
    this.phoneError = '';
    saveCameraBridge(value);
    // grava também na organização compartilhada: os outros aparelhos passam a usar o mesmo celular
    void this.savePreferences(true).then(() => location.reload());
  }

  /** Nuvem: celular da ponte (túnel Cloudflare até o DVR). Some se ficar 30 min sem sinal. */
  tunnelPhone: { online: boolean; at: number } | null = null;
  pairCommand = '';
  pairError = '';
  pairing = false;
  pairCopied = false;

  get tunnelPhoneText(): string {
    if (!this.tunnelPhone) return 'Nenhum celular instalado ainda';
    if (!this.tunnelPhone.online) return 'Sem sinal há mais de 30 min';
    const minutes = Math.max(0, Math.round((Date.now() - this.tunnelPhone.at) / 60000));
    return minutes < 1 ? 'Ligado · sinal agora' : `Ligado · sinal há ${minutes} min`;
  }

  /** Gera o código (vale 48 h) e o comando para colar no Termux do celular de casa. */
  async generatePairCode(): Promise<void> {
    this.pairing = true;
    this.pairError = '';
    this.pairCopied = false;
    try {
      const response = await firstValueFrom(this.http.post<{ code: string; command: string }>(`${luckyBase()}/cameras/pair`, {}));
      this.pairCommand = response.command;
    } catch {
      this.pairError = 'Não consegui gerar o código. Só o administrador pode instalar o celular da ponte.';
    } finally {
      this.pairing = false;
      this.changeDetector.detectChanges();
    }
  }

  async copyPairCommand(): Promise<void> {
    try { await navigator.clipboard.writeText(this.pairCommand); this.pairCopied = true; } catch { this.pairCopied = false; }
    this.changeDetector.detectChanges();
  }

  /** Câmeras do local selecionado (ou de todos). */
  get scopedCameras(): CameraChannel[] {
    return this.siteFilter === 'all' ? this.cameras : this.cameras.filter((camera) => camera.site === this.siteFilter);
  }

  get onlineCount(): number {
    return this.scopedCameras.filter((camera) => camera.status === 'online').length;
  }

  get offlineCount(): number {
    return this.scopedCameras.filter((camera) => camera.status === 'offline').length;
  }

  get orderedCameras(): CameraChannel[] {
    const position = new Map(this.order.map((channel, index) => [channel, index]));
    return [...this.cameras].sort((a, b) => (position.get(a.channel) ?? 999 + a.channel) - (position.get(b.channel) ?? 999 + b.channel));
  }

  get filteredCameras(): CameraChannel[] {
    const query = this.query.trim().toLocaleLowerCase();
    return this.orderedCameras.filter((camera) => {
      const matchesSite = this.siteFilter === 'all' || camera.site === this.siteFilter;
      const matchesQuery = !query || `${camera.id} ${camera.name} ${camera.location} ${this.siteName(camera.site)}`.toLocaleLowerCase().includes(query);
      const matchesFilter = this.filter === 'all' || camera.status === this.filter;
      return matchesSite && matchesQuery && matchesFilter;
    });
  }

  get pageCount(): number {
    if (!this.layout) return 1;
    return Math.max(1, Math.ceil(this.filteredCameras.length / this.layout));
  }

  get visibleCameras(): CameraChannel[] {
    const cameras = this.filteredCameras;
    if (!this.layout) return cameras;
    const page = Math.min(this.page, this.pageCount - 1);
    return cameras.slice(page * this.layout, page * this.layout + this.layout);
  }

  /** Posições vazias para completar o mosaico fixo (visual de central de monitoramento). */
  get emptySlots(): number[] {
    if (!this.layout || this.filteredCameras.length === 0) return [];
    return Array.from({ length: this.layout - this.visibleCameras.length }, (_, index) => index);
  }

  get layoutColumns(): number {
    return this.layoutOptions.find((option) => option.size === this.layout)?.columns ?? 0;
  }

  get selectedCamera(): CameraChannel | null {
    return this.cameras.find((camera) => camera.channel === this.selectedChannel) ?? null;
  }

  // ---------- Controle remoto (comandos do LUCKY por voz ou cena) ----------

  private readonly ui = inject(LuckyUiService);
  private uiSubscription?: Subscription;

  private applyUiCommand(command: UiCommand): void {
    const find = (channel: number) => this.cameras.find((camera) => camera.channel === channel);
    switch (command.type) {
      case 'openCamera': {
        const camera = find(command.channel);
        if (camera) this.openDetails(camera);
        break;
      }
      case 'snapshot': {
        const camera = find(command.channel);
        if (!camera) break;
        this.openDetails(camera);
        // Espera a imagem chegar para fotografar.
        let tries = 0;
        const wait = setInterval(() => {
          const video = this.detailPlayer?.nativeElement;
          if ((video && video.readyState >= 2 && video.videoWidth) || ++tries > 40) {
            clearInterval(wait);
            this.takeSnapshot();
            this.changeDetector.detectChanges();
          }
        }, 250);
        break;
      }
      case 'layout': if (this.layoutOptions.some((option) => option.size === command.value)) this.setLayout(command.value as LayoutSize); break;
      case 'mark': this.setMarkMode(command.mode); break;
      case 'closeCamera': this.closeDetails(); break;
      case 'nextCamera':
      case 'prevCamera':
        if (this.selectedChannel === null) {
          const list = this.filteredCameras;
          if (list.length) this.openDetails(command.type === 'nextCamera' ? list[0] : list[list.length - 1]);
        } else {
          this.stepDetails(command.type === 'nextCamera' ? 1 : -1);
        }
        break;
      case 'nextPage': if (this.pageCount > 1) this.changePage(1); break;
      case 'prevPage': if (this.pageCount > 1) this.changePage(-1); break;
    }
    this.changeDetector.detectChanges();
  }

  /** Aplica pedidos que chegaram antes da tela abrir, assim que as câmeras estiverem carregadas. */
  private applyPendingUi(): void {
    let tries = 0;
    const check = setInterval(() => {
      if (this.cameras.length || ++tries > 40) {
        clearInterval(check);
        for (const command of this.ui.takePending()) this.applyUiCommand(command);
      }
    }, 150);
  }

  ngOnInit(): void {
    this.ui.cameraScreenOpen = true;
    this.uiSubscription = this.ui.camera$.subscribe((command) => this.applyUiCommand(command));
    this.applyPendingUi();
    this.loadPreferences();
    this.cameras = [];
    this.loadSharedPreferences();
    this.refreshBridgeStatus();
    // Nuvem: status a cada 30 s e sem análise de movimento (não existe online).
    this.statusTimer = setInterval(() => this.refreshBridgeStatus(), this.cloud ? 30000 : 3000);
    if (!CLOUD) this.visionTimer = setInterval(() => this.refreshVision(), 250);
    // Redesenha as caixas ~12x/s seguindo o relógio do vídeo.
    this.renderTimer = setInterval(() => {
      if (!this.visionOn) return;
      this.renderTick++;
      this.changeDetector.detectChanges();
    }, 80);
  }

  // ---------- Detecção de movimento ----------

  get visionOn(): boolean {
    return !!this.vision?.enabled && this.configured;
  }

  countsExpanded = false;
  markMode: MarkMode = 'all';
  readonly markOptions: Array<{ mode: MarkMode; label: string; title: string }> = [
    { mode: 'off', label: 'Nada', title: 'Não desenhar caixas' },
    { mode: 'moving', label: 'Movimento', title: 'Marcar só o que está se movendo' },
    { mode: 'all', label: 'Tudo', title: 'Marcar todas as pessoas e veículos identificados' },
  ];

  setMarkMode(mode: MarkMode): void {
    this.markMode = mode;
    this.savePreferences();
  }

  // ---------- Sincronia caixa × vídeo ----------
  // A IA lê a câmera em tempo real; o vídeo HLS chega segundos depois. Guardamos as
  // análises recentes e desenhamos a que corresponde ao horário do quadro exibido
  // (EXT-X-PROGRAM-DATE-TIME), interpolando entre duas análises para a caixa deslizar.

  private readonly visionHistory = new Map<number, Array<{ at: number; objects: VisionObject[] }>>();
  private serverOffset = 0;          // relógio da ponte − relógio deste navegador
  private renderTick = 0;
  private readonly syncCache = new Map<string, VisionObject[]>();
  private syncCacheTick = -1;
  private renderTimer?: ReturnType<typeof setInterval>;
  private static readonly FALLBACK_DELAY_MS = 4500;
  private static readonly HISTORY_MS = 20000;

  private recordVisionHistory(status: VisionStatus): void {
    this.serverOffset = status.serverNow - Date.now();
    for (const [key, channel] of Object.entries(status.channels)) {
      if (!channel.at) continue;
      const list = this.visionHistory.get(Number(key)) ?? [];
      if (list.length && list[list.length - 1].at === channel.at) continue;
      list.push({ at: channel.at, objects: channel.objects });
      while (list.length && channel.at - list[0].at > CameraMonitorComponent.HISTORY_MS) list.shift();
      this.visionHistory.set(Number(key), list);
    }
  }

  /** Horário real (relógio da ponte) do quadro que este <video> está mostrando. */
  private playingClock(channel: number, role: 'tile' | 'detail'): number {
    for (const [video, player] of this.players) {
      if (Number(video.dataset['channel']) !== channel || video.dataset['role'] !== role) continue;
      // Ao vivo (MP4 fragmentado): horário do instante 0 do stream + posição do vídeo.
      const origin = player.live?.key ? this.vision?.clocks?.[player.live.key] : undefined;
      if (origin !== undefined && video.readyState >= 2) return origin + video.currentTime * 1000;
      const date = player.hls?.playingDate;
      if (date) return date.getTime();
    }
    return Date.now() + this.serverOffset - CameraMonitorComponent.FALLBACK_DELAY_MS;
  }

  /** Objetos a desenhar sobre o vídeo, conforme o modo "Marcar". */
  syncedObjects(camera: CameraRecord, role: 'tile' | 'detail'): VisionObject[] {
    const all = this.syncedAll(camera, role);
    if (this.markMode === 'off') return [];
    return this.markMode === 'moving' ? all.filter((object) => object.moving) : all;
  }

  /** Todos os objetos no instante exato que o vídeo exibe (interpolados). */
  private syncedAll(camera: CameraRecord, role: 'tile' | 'detail'): VisionObject[] {
    if (this.syncCacheTick !== this.renderTick) {
      this.syncCache.clear();
      this.syncCacheTick = this.renderTick;
    }
    const key = `${camera.channel}-${role}`;
    const cached = this.syncCache.get(key);
    if (cached) return cached;

    let result: VisionObject[] = [];
    const list = this.visionHistory.get(camera.channel);
    if (this.visionOn && list?.length) {
      const t = this.playingClock(camera.channel, role);
      let index = -1;
      for (let i = list.length - 1; i >= 0; i--) if (list[i].at <= t) { index = i; break; }
      const before = list[index];
      const after = list[index + 1];
      // Sem análise próxima do quadro (ex.: canal parado), não desenha nada antigo.
      if (before && t - before.at < 1200) {
        const ratio = after ? Math.min(1, (t - before.at) / Math.max(1, after.at - before.at)) : 0;
        const next = new Map(after?.objects.map((object) => [object.id, object]) ?? []);
        result = before.objects.map((object) => {
          const target = next.get(object.id);
          if (!target || ratio === 0) return object;
          const box = object.box.map((value, i) => value + (target.box[i] - value) * ratio) as Box;
          return { ...object, box };
        });
      }
    }
    this.syncCache.set(key, result);
    return result;
  }

  confirmDialog: (ConfirmOptions & { resolve: (value: boolean) => void }) | null = null;

  /** Confirmação no visual do app (substitui o confirm() do navegador). */
  askConfirm(options: ConfirmOptions): Promise<boolean> {
    this.confirmDialog?.resolve(false);
    return new Promise((resolve) => {
      this.confirmDialog = { ...options, resolve };
      this.changeDetector.detectChanges();
    });
  }

  answerConfirm(value: boolean): void {
    const dialog = this.confirmDialog;
    if (!dialog) return;
    this.confirmDialog = null;
    dialog.resolve(value);
  }

  toggleCounts(): void {
    this.countsExpanded = !this.countsExpanded;
    this.savePreferences();
  }

  get visionTotal(): number {
    return Object.values(this.vision?.today ?? {}).reduce((sum, value) => sum + value, 0);
  }

  visionFor(camera: CameraRecord): VisionChannel | undefined {
    return this.visionOn ? this.vision?.channels[camera.channel] : undefined;
  }

  movingChips(camera: CameraRecord): Array<{ key: string; icon: string; count: number }> {
    if (!this.visionOn) return [];
    const moving: Record<string, number> = {};
    for (const object of this.syncedAll(camera, 'tile')) if (object.moving) moving[object.kind] = (moving[object.kind] || 0) + 1;
    return this.visionKinds.filter((kind) => moving[kind.key]).map((kind) => ({ key: kind.key, icon: kind.icon, count: moving[kind.key] }));
  }

  todayFor(camera: CameraRecord, kind: string): number {
    return this.vision?.channels[camera.channel]?.today[kind] ?? 0;
  }

  /** Rastro em coordenadas 0–100 para o SVG (viewBox 0 0 100 100, esticado no quadro). */
  trailPoints(object: VisionObject): string {
    return (object.trail ?? []).map(([x, y]) => `${(x * 100).toFixed(2)},${(y * 100).toFixed(2)}`).join(' ');
  }

  kindLabel(kind: string): string {
    return this.visionKinds.find((item) => item.key === kind)?.short ?? kind;
  }

  async toggleVision(): Promise<void> {
    if (!this.vision) return;
    this.visionBusy = true;
    try {
      this.vision = await firstValueFrom(this.http.post<VisionStatus>(`${this.bridgeUrl}/vision`, { enabled: !this.vision.enabled }));
    } catch {
      this.message = 'Não foi possível alterar a detecção na ponte de vídeo.';
    } finally {
      this.visionBusy = false;
      this.changeDetector.detectChanges();
    }
  }

  // ---------- Alertas sonoros (Arduino) ----------

  alertArmed(camera: CameraRecord): boolean {
    const alerts = this.vision?.alerts;
    return !!alerts?.enabled && alerts.channels.includes(camera.channel);
  }

  get alertsArmed(): boolean {
    return !!this.vision?.alerts.enabled && this.vision.alerts.channels.length > 0;
  }

  get alertsSummary(): string {
    const alerts = this.vision?.alerts;
    if (!alerts?.enabled || !alerts.channels.length) return 'Desligado';
    return `${alerts.channels.length} câmera${alerts.channels.length > 1 ? 's' : ''}`;
  }

  openAlerts(): void {
    const alerts = this.vision?.alerts;
    if (!alerts) return;
    this.alertForm = {
      enabled: alerts.enabled,
      channels: [...alerts.channels],
      kinds: [...alerts.kinds],
      cooldownSec: alerts.cooldownSec,
      beeps: alerts.beeps,
      sound: alerts.sound ?? 0,
      channelSounds: { ...(alerts.channelSounds ?? {}) },
      schedule: { ...alerts.schedule },
    };
    this.alertNotice = '';
    this.alertsOpen = true;
  }

  closeAlerts(): void {
    this.alertsOpen = false;
  }

  toggleAlertChannel(channel: number): void {
    if (!this.alertForm) return;
    const set = new Set(this.alertForm.channels);
    if (set.has(channel)) set.delete(channel); else set.add(channel);
    this.alertForm.channels = [...set].sort((a, b) => a - b);
    void this.saveAlerts();
  }

  setAllAlertChannels(all: boolean): void {
    if (!this.alertForm) return;
    this.alertForm.channels = all ? this.cameras.map((camera) => camera.channel) : [];
    void this.saveAlerts();
  }

  toggleAlertKind(kind: string): void {
    if (!this.alertForm) return;
    const set = new Set(this.alertForm.kinds);
    if (set.has(kind)) set.delete(kind); else set.add(kind);
    this.alertForm.kinds = this.visionKinds.map((item) => item.key).filter((key) => set.has(key));
    void this.saveAlerts();
  }

  /** Cada alteração é salva na hora na ponte (vale mesmo com o app fechado). */
  async saveAlerts(): Promise<void> {
    if (!this.alertForm) return;
    try {
      this.vision = await firstValueFrom(this.http.post<VisionStatus>(`${this.bridgeUrl}/vision`, { alerts: this.alertForm }));
      this.alertNotice = 'Salvo';
    } catch {
      this.alertNotice = 'Não foi possível salvar na ponte de vídeo.';
    }
    this.changeDetector.detectChanges();
  }

  readonly alertSounds = ALERT_SOUNDS;
  previewingSound: number | null = null;

  setDefaultSound(sound: number): void {
    if (!this.alertForm) return;
    this.alertForm.sound = sound;
    void this.saveAlerts();
  }

  /** null = usa o som padrão. */
  channelSound(channel: number): number | null {
    return this.alertForm?.channelSounds[channel] ?? null;
  }

  setChannelSound(channel: number, value: string): void {
    if (!this.alertForm) return;
    const sounds = { ...this.alertForm.channelSounds };
    if (value === '') delete sounds[channel];
    else sounds[channel] = Number(value);
    this.alertForm.channelSounds = sounds;
    void this.saveAlerts();
  }

  soundName(sound: number | undefined): string {
    return this.alertSounds.find((item) => item.id === sound)?.name ?? '';
  }

  async previewSound(sound: number, event?: Event): Promise<void> {
    event?.stopPropagation();
    if (this.previewingSound !== null) return;
    this.previewingSound = sound;
    try {
      await firstValueFrom(this.http.post<VisionStatus>(`${this.bridgeUrl}/vision/alert-test?sound=${sound}`, {}));
    } catch {
      this.alertNotice = 'O Arduino não respondeu. Verifique a ponte do Arduino e o cabo USB.';
    } finally {
      this.previewingSound = null;
      this.changeDetector.detectChanges();
    }
  }

  async testAlert(): Promise<void> {
    this.testingAlert = true;
    this.alertNotice = '';
    try {
      this.vision = await firstValueFrom(this.http.post<VisionStatus>(`${this.bridgeUrl}/vision/alert-test`, {}));
      this.alertNotice = 'Som enviado ao Arduino.';
    } catch {
      this.alertNotice = 'O Arduino não respondeu. Verifique a ponte do Arduino e o cabo USB.';
    } finally {
      this.testingAlert = false;
      this.changeDetector.detectChanges();
    }
  }

  cameraName(channel: number): string {
    return this.cameras.find((camera) => camera.channel === channel)?.name ?? `Canal ${channel}`;
  }

  cameraTotal(camera: CameraRecord): number {
    return Object.values(this.vision?.channels[camera.channel]?.today ?? {}).reduce((sum, value) => sum + value, 0);
  }

  async resetCounts(camera?: CameraRecord): Promise<void> {
    const confirmed = await this.askConfirm({
      title: camera ? 'Zerar contagem da câmera' : 'Zerar contagem de hoje',
      message: camera ? `A contagem de hoje de "${camera.name}" volta para zero.` : 'A contagem de hoje de todas as câmeras volta para zero.',
      detail: 'Essa ação não pode ser desfeita.',
      confirmLabel: 'Zerar',
      icon: 'refresh-outline',
      danger: true,
    });
    if (!confirmed) return;
    const query = camera ? `?channel=${camera.channel}` : '';
    try {
      this.vision = await firstValueFrom(this.http.post<VisionStatus>(`${this.bridgeUrl}/vision/reset${query}`, {}));
    } catch {
      this.message = 'Não foi possível zerar a contagem.';
    }
    this.changeDetector.detectChanges();
  }

  private refreshVision(): void {
    if (!this.bridgeOnline || !this.configured || this.visionRequest) return;
    this.visionRequest = true;
    this.http.get<VisionStatus>(`${this.bridgeUrl}/vision`).subscribe({
      next: (status) => {
        this.vision = status;
        this.recordVisionHistory(status);
        this.visionRequest = false;
      },
      error: () => {
        this.vision = null;
        this.visionRequest = false;
      },
    });
  }

  ngAfterViewChecked(): void {
    this.syncPlayers();
  }

  ngOnDestroy(): void {
    this.ui.cameraScreenOpen = false;
    this.uiSubscription?.unsubscribe();
    if (this.statusTimer) clearInterval(this.statusTimer);
    if (this.snapshotTimer) clearInterval(this.snapshotTimer);
    if (this.visionTimer) clearInterval(this.visionTimer);
    if (this.renderTimer) clearInterval(this.renderTimer);
    if (this.toastTimer) clearTimeout(this.toastTimer);
    if (this.noticeTimer) clearTimeout(this.noticeTimer);
    for (const video of [...this.players.keys()]) this.detachPlayer(video);
  }

  // ---------- Organizador ----------

  range(count: number): number[] {
    return Array.from({ length: count }, (_, index) => index);
  }

  setFilter(filter: CameraFilter): void {
    this.filter = filter;
    this.page = 0;
  }

  setLayout(size: LayoutSize): void {
    this.layout = size;
    this.page = 0;
    this.savePreferences();
  }

  setFit(fit: FitMode): void {
    this.fit = fit;
    this.savePreferences();
  }

  changePage(delta: number): void {
    this.page = (this.page + delta + this.pageCount) % this.pageCount;
  }

  /** Cada HD é convertido de H.265 no PC (caro); a ponte aguenta até 4 ao mesmo tempo. */
  readonly maxTileHd = 4;
  toast = '';
  private toastTimer?: ReturnType<typeof setTimeout>;

  get tileHdCount(): number {
    return this.cameras.filter((camera) => this.tileQuality[camera.channel] === 'hd').length;
  }

  qualityOf(camera: CameraRecord): StreamQuality {
    return this.tileQuality[camera.channel] ?? 'sd';
  }

  toggleTileQuality(camera: CameraRecord, event: Event): void {
    event.stopPropagation();
    const next: StreamQuality = this.qualityOf(camera) === 'sd' ? 'hd' : 'sd';
    if (next === 'hd' && this.tileHdCount >= this.maxTileHd) {
      this.showToast(`Máximo de ${this.maxTileHd} câmeras em HD ao mesmo tempo. Volte alguma para SD antes.`);
      return;
    }
    this.tileQuality = { ...this.tileQuality, [camera.channel]: next };
    this.savePreferences();
  }

  private showToast(text: string): void {
    this.toast = text;
    if (this.toastTimer) clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => {
      this.toast = '';
      this.changeDetector.detectChanges();
    }, 3500);
  }

  resetOrganizer(): void {
    this.order = this.cameras.map((camera) => camera.channel).sort((a, b) => a - b);
    this.tileQuality = {};
    this.layout = 0;
    this.fit = 'cover';
    this.page = 0;
    this.savePreferences();
  }

  onDragStart(camera: CameraRecord, event: DragEvent): void {
    this.draggingChannel = camera.channel;
    event.dataTransfer?.setData('text/plain', String(camera.channel));
    if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
  }

  onDragOver(camera: CameraRecord, event: DragEvent): void {
    if (this.draggingChannel === null) return;
    event.preventDefault();
    this.dropTarget = camera.channel;
  }

  onDrop(camera: CameraRecord, event: DragEvent): void {
    event.preventDefault();
    const from = this.draggingChannel;
    this.onDragEnd();
    if (from === null || from === camera.channel) return;
    const order = this.orderedCameras.map((item) => item.channel);
    const a = order.indexOf(from);
    const b = order.indexOf(camera.channel);
    [order[a], order[b]] = [order[b], order[a]];
    this.order = order;
    this.savePreferences();
  }

  /** Janela "Ordenar câmeras" (funciona no celular, onde não dá para arrastar). */
  sorting = false;
  /** Informações abaixo da imagem na janela da câmera (celular deitado começa escondido). */
  showInfo = typeof window === 'undefined' || window.innerHeight >= 520;

  resetOrder(): void {
    this.order = this.cameras.map((camera) => camera.channel).sort((a, b) => a - b);
    this.savePreferences();
  }

  moveCamera(camera: CameraRecord, step: number): void {
    const order = this.orderedCameras.map((item) => item.channel);
    const from = order.indexOf(camera.channel);
    const to = from + step;
    if (from < 0 || to < 0 || to >= order.length) return;
    [order[from], order[to]] = [order[to], order[from]];
    this.order = order;
    this.savePreferences();
  }

  onDragEnd(): void {
    this.draggingChannel = null;
    this.dropTarget = null;
  }

  // ---------- Detalhes ----------

  openDetails(camera: CameraRecord, edit = false): void {
    this.selectedChannel = camera.channel;
    this.detailResolution = '';
    this.editing = false;
    if (edit) this.startEdit();
  }

  closeDetails(): void {
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
    this.selectedChannel = null;
    this.editing = false;
  }

  startEdit(): void {
    const camera = this.selectedCamera;
    if (!camera) return;
    this.editName = camera.name;
    this.editLocation = camera.location;
    this.editing = true;
  }

  saveEdit(): void {
    const camera = this.selectedCamera;
    if (!camera) return;
    const fallback = defaultCamera(camera.channel);
    const name = this.editName.trim().slice(0, 40) || fallback.name;
    const location = this.editLocation.trim().slice(0, 40);
    camera.name = name;
    camera.location = location;
    if (name === fallback.name && !location) {
      const { [camera.channel]: _removed, ...rest } = this.labels;
      this.labels = rest;
    } else {
      this.labels = { ...this.labels, [camera.channel]: { name, location } };
    }
    this.editing = false;
    this.savePreferences();
  }

  cancelEdit(): void {
    this.editing = false;
  }

  private buildCameras(channels: number[]): CameraChannel[] {
    return channels.map((channel) => {
      const base = defaultCamera(channel);
      const label = this.labels[base.channel];
      return { ...base, name: label?.name || base.name, location: label?.location ?? '' };
    });
  }

  stepDetails(delta: number): void {
    const list = this.filteredCameras;
    if (!list.length || this.selectedChannel === null) return;
    const index = list.findIndex((camera) => camera.channel === this.selectedChannel);
    this.openDetails(list[(index + delta + list.length) % list.length]);
  }

  setDetailQuality(quality: StreamQuality): void {
    this.detailQuality = quality;
    this.detailResolution = '';
    this.savePreferences();
  }

  onDetailMetadata(video: HTMLVideoElement): void {
    this.detailResolution = video.videoWidth ? `${video.videoWidth} × ${video.videoHeight}` : '';
  }

  async toggleFullscreen(): Promise<void> {
    const stage = this.detailStage?.nativeElement;
    if (!stage) return;
    if (document.fullscreenElement) await document.exitFullscreen().catch(() => undefined);
    else await stage.requestFullscreen().catch(() => undefined);
  }

  takeSnapshot(): void {
    if (this.cloud) {
      const shot = this.selectedCamera;
      if (!shot) return;
      const link = document.createElement('a');
      link.href = withToken(`${luckyBase()}/cam/${shot.channel}/snapshot`);
      link.target = '_blank';
      link.rel = 'noopener';
      link.click();
      return;
    }
    const video = this.detailPlayer?.nativeElement;
    const camera = this.selectedCamera;
    if (!video || !camera || !video.videoWidth) {
      this.showNotice('Aguarde a imagem carregar para capturar.');
      return;
    }
    try {
      const canvas = document.createElement('canvas');
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
      canvas.getContext('2d')!.drawImage(video, 0, 0);
      const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
      const link = document.createElement('a');
      link.href = canvas.toDataURL('image/jpeg', 0.92);
      link.download = `${camera.id.replace(/\s+/g, '')}_${stamp}.jpg`;
      link.click();
      this.showNotice('Foto salva em Downloads.');
    } catch {
      this.showNotice('Este navegador não permitiu capturar a imagem.');
    }
  }

  @HostListener('document:keydown', ['$event'])
  onKeydown(event: KeyboardEvent): void {
    if (this.confirmDialog) {
      if (event.key === 'Escape') this.answerConfirm(false);
      return;
    }
    if (this.alertsOpen) {
      if (event.key === 'Escape') this.closeAlerts();
      return;
    }
    if (this.selectedChannel === null) return;
    if (this.editing) {
      if (event.key === 'Escape') this.cancelEdit();
      return;
    }
    if (event.key === 'Escape' && !document.fullscreenElement) this.closeDetails();
    else if (event.key === 'ArrowRight') this.stepDetails(1);
    else if (event.key === 'ArrowLeft') this.stepDetails(-1);
  }

  // ---------- Stream / ponte ----------

  /** Ao vivo de baixa latência quando o navegador suporta MSE; senão, HLS. */
  /** Versão online: vídeo MJPEG que a nuvem busca no DVR (abre direto numa imagem). */
  /** Imagem pela nuvem (MJPEG). Com o celular das câmeras o vídeo é ao vivo de verdade. */
  readonly cloud = CLOUD && !cameraBridge();

  /**
   * Pela nuvem: fotos atualizadas (snapshot) em rodízio. O MJPEG não serve: muitos DVRs
   * (Intelbras/Dahua com stream extra em H.264) abrem o fluxo e nunca mandam quadro,
   * e 10 fluxos presos sobrecarregam o DVR.
   */
  readonly cloudSnapshots = this.cloud;

  /** Nuvem: endereço da ponte de vídeo ao vivo do celular de casa (vazio = só fotos). */
  liveUrl = '';

  /** Vídeo ao vivo pelo celular de casa em vez das fotos da nuvem. */
  get useLive(): boolean {
    return this.cloud && !!this.liveUrl;
  }
  /** Foto atual de cada canal (muda só quando aquele canal é atualizado). */
  private snapshotTicks = new Map<number, number>();
  /** Canais com foto pedida e ainda não chegada: nunca pede de novo antes (não acumula no DVR). */
  private snapshotPending = new Map<number, number>();
  /** Quando a foto do canal falhou por último (câmera sem sinal no DVR). */
  private snapshotFailedAt = new Map<number, number>();
  private static readonly SNAPSHOT_RETRY_MS = 30000;
  private snapshotCursor = 0;
  private snapshotBeat = 0;
  private snapshotTimer?: ReturnType<typeof setInterval>;
  /** Rodízio: uma câmera do mosaico por vez (10 câmeras ≈ cada uma a cada 6 s); a aberta, a cada ~1,2 s. */
  private static readonly SNAPSHOT_STEP_MS = 600;

  mjpegUrl(camera: CameraRecord, quality: StreamQuality): string {
    if (this.cloudSnapshots) {
      const tick = this.snapshotTicks.get(camera.channel);
      // sem vez no rodízio ainda: nenhuma imagem pedida (não dispara 10 pedidos juntos)
      return tick ? withToken(`${luckyBase()}/cam/${camera.channel}/snapshot?n=${tick}`) : '';
    }
    return withToken(`${luckyBase()}/cam/${camera.channel}/${quality}`);
  }

  private refreshSnapshot(channel: number): void {
    const since = this.snapshotPending.get(channel);
    // pedido sem resposta há 15 s (imagem saiu da tela, rede caiu): libera
    if (since !== undefined && Date.now() - since < 15000) return;
    this.snapshotPending.set(channel, Date.now());
    this.snapshotTicks.set(channel, (this.snapshotTicks.get(channel) ?? 0) + 1);
  }

  /** Pausa geral: para vídeo e fotos sem apagar nada (fica salva neste aparelho). */
  camerasPaused = (() => { try { return localStorage.getItem('lucky.cameras.paused') === '1'; } catch { return false; } })();

  toggleCamerasPaused(): void {
    this.camerasPaused = !this.camerasPaused;
    try { this.camerasPaused ? localStorage.setItem('lucky.cameras.paused', '1') : localStorage.removeItem('lucky.cameras.paused'); } catch { /* sem armazenamento */ }
    if (this.camerasPaused) {
      // fecha os fluxos já abertos; as telas mostram "Câmeras pausadas"
      for (const video of [...this.players.keys()]) this.detachPlayer(video);
      this.playing.clear();
      this.snapshotPending.clear();
    }
    this.changeDetector.detectChanges();
  }

  private snapshotStep(): void {
    if (document.visibilityState !== 'visible' || this.camerasPaused || this.useLive) return;
    const before = [...this.snapshotTicks.values()].reduce((sum, tick) => sum + tick, 0);
    const open = this.selectedCamera;
    // a câmera aberta em tela cheia tem prioridade (um passo sim, outro não)
    if (open && this.snapshotBeat++ % 2 === 0) this.refreshSnapshot(open.channel);
    else if (!open) {
      // só as câmeras da página na tela; a que falhou (sem sinal) espera 30 s para tentar de novo
      const now = Date.now();
      const list = this.visibleCameras.filter((camera) => now - (this.snapshotFailedAt.get(camera.channel) ?? 0) > CameraMonitorComponent.SNAPSHOT_RETRY_MS);
      if (list.length) {
        this.snapshotCursor = (this.snapshotCursor + 1) % list.length;
        this.refreshSnapshot(list[this.snapshotCursor].channel);
      }
    }
    const after = [...this.snapshotTicks.values()].reduce((sum, tick) => sum + tick, 0);
    if (after !== before) this.changeDetector.detectChanges();
  }

  /** A foto chegou (ou falhou): libera o canal para o próximo pedido. */
  onSnapshotDone(channel: number, failed = false): void {
    this.snapshotPending.delete(channel);
    if (failed) this.snapshotFailedAt.set(channel, Date.now());
    else this.snapshotFailedAt.delete(channel);
  }

  /** Nuvem: liga o rodízio de fotos (a primeira foto de cada câmera também entra na fila). */
  private watchCloudStream(): void {
    if (!this.cloudSnapshots || this.snapshotTimer) return;
    this.snapshotTimer = setInterval(() => this.snapshotStep(), CameraMonitorComponent.SNAPSHOT_STEP_MS);
  }

  onDetailImage(image: HTMLImageElement): void {
    this.detailResolution = image.naturalWidth ? `${image.naturalWidth} × ${image.naturalHeight}` : '';
  }

  streamUrl(camera: CameraRecord, quality: StreamQuality): string {
    const base = this.useLive ? this.liveUrl : this.videoUrl;
    if (LivePlayer.supported()) return withToken(`${base.replace(/^http/, 'ws')}/live/${camera.channel}/${quality}`);
    return withToken(`${base}/hls/${camera.channel}/${quality}/index.m3u8`);
  }

  // ---------- Locais (casas) ----------

  /** Abre o formulário para um local novo ou para editar um existente. */
  openSiteForm(site?: SiteInfo): void {
    this.siteForm = site
      ? { slot: site.slot, name: site.name, host: site.host, rtspPort: site.rtspPort, username: site.username, password: '', channelCount: site.channelCount, streamType: site.defaultQuality === 'hd' ? 'main' : 'sub' }
      : { name: this.sites.length ? `Casa ${this.sites.length + 1}` : 'Minha casa', host: this.cloud && this.tunnelPhone?.online ? '192.168.1.12' : '', rtspPort: this.cloud ? (this.tunnelPhone?.online ? 3389 : 8080) : 554, username: 'admin', password: '', channelCount: 4, streamType: 'sub' };
    this.siteFormError = '';
    this.showPassword = false;
    this.settingsOpen = true;
  }

  get editingSite(): SiteInfo | undefined {
    return this.siteForm?.slot === undefined ? undefined : this.sites.find((site) => site.slot === this.siteForm!.slot);
  }

  async saveSite(): Promise<void> {
    const form = this.siteForm;
    if (!form) return;
    this.connecting = true;
    this.siteFormError = '';
    try {
      const response = await firstValueFrom(this.http.post<CameraBridgeStatus & { site: SiteInfo }>(`${this.videoUrl}/configure`, {
        slot: form.slot,
        name: form.name.trim(),
        host: form.host.trim(),
        rtspPort: Number(form.rtspPort) || 554,
        username: form.username.trim(),
        password: form.password,
        channelCount: form.channelCount,
        streamType: form.streamType,
      }));
      for (const video of [...this.players.keys()]) this.detachPlayer(video);
      this.applyBridgeStatus(response);
      this.siteFilter = response.site.slot;
      this.page = 0;
      this.closeSettings();
      this.showToast(`${response.site.name}: ${response.site.channelCount} câmeras conectando…`);
    } catch (error) {
      const message = (error as { error?: { error?: string } })?.error?.error;
      this.siteFormError = message || 'Não foi possível salvar. Confira a ponte de vídeo.';
    } finally {
      this.connecting = false;
      this.changeDetector.detectChanges();
    }
  }

  async removeSite(site: SiteInfo): Promise<void> {
    const confirmed = await this.askConfirm({
      title: `Remover "${site.name}"`,
      message: `As ${site.channelCount} câmeras deste local saem do mosaico e a senha salva do DVR ${site.host} é apagada deste PC.`,
      detail: 'A contagem já registrada continua guardada.',
      confirmLabel: 'Remover local',
      icon: 'trash-outline',
      danger: true,
    });
    if (!confirmed) return;
    this.connecting = true;
    try {
      const response = await firstValueFrom(this.http.post<CameraBridgeStatus>(`${this.videoUrl}/disconnect?site=${site.slot}`, {}));
      for (const video of [...this.players.keys()]) this.detachPlayer(video);
      this.closeDetails();
      if (this.siteFilter === site.slot) this.siteFilter = 'all';
      this.applyBridgeStatus(response);
      if (this.siteForm?.slot === site.slot) this.closeSettings();
      this.showToast(`Local "${site.name}" removido.`);
    } catch {
      this.showToast('Não foi possível falar com a ponte de vídeo.');
    } finally {
      this.connecting = false;
      this.changeDetector.detectChanges();
    }
  }

  setSiteFilter(filter: number | 'all'): void {
    this.siteFilter = filter;
    this.page = 0;
  }

  siteName(slot: number): string {
    return this.sites.find((site) => site.slot === slot)?.name ?? '';
  }

  siteOnline(site: SiteInfo): number {
    return this.cameras.filter((camera) => camera.site === site.slot && camera.status === 'online').length;
  }

  get multiSite(): boolean {
    return this.sites.length > 1;
  }

  /** "CAM 03", ou "Casa da praia · CAM 03" quando há mais de um local. */
  cameraTag(camera: CameraRecord): string {
    return this.multiSite ? `${this.siteName(camera.site)} · ${camera.id}` : camera.id;
  }

  /** Canais com imagem já na tela (some o "Carregando…"). */
  readonly playing = new Set<number>();

  onFrameStart(camera: CameraChannel): void {
    this.playing.delete(camera.channel);
  }

  onFrameLoaded(camera: CameraChannel): void {
    this.playing.add(camera.channel);
    this.setStatus(camera.channel, 'online');
  }

  onFrameError(camera: CameraChannel): void {
    this.playing.delete(camera.channel);
    this.setStatus(camera.channel, 'offline');
  }

  private refreshBridgeStatus(): void {
    this.http.get<CameraBridgeStatus>(`${this.videoUrl}/status`).subscribe({
      next: (status) => {
        this.applyBridgeStatus(status);
        this.changeDetector.detectChanges();
      },
      error: () => {
        this.bridgeOnline = false;
        this.markDisconnected();
        this.changeDetector.detectChanges();
      },
    });
  }

  closeSettings(): void {
    this.settingsOpen = false;
    this.siteForm = null;
    this.siteFormError = '';
    this.showPassword = false;
  }

  private markDisconnected(): void {
    this.configured = false;
    for (const camera of this.cameras) {
      camera.status = 'offline';
      camera.error = '';
    }
  }

  private applyBridgeStatus(status: CameraBridgeStatus): void {
    this.bridgeOnline = true;
    this.tunnelPhone = status.bridge ?? null;
    // a ponte ao vivo do celular mudou de endereço (túnel novo) ou caiu: refaz os players
    const live = /^https:\/\/[a-z0-9-]+\.trycloudflare\.com$/.test(status.live ?? '') ? status.live! : '';
    if (this.cloud && live !== this.liveUrl) {
      for (const video of [...this.players.keys()]) this.detachPlayer(video);
      this.playing.clear();
      this.liveUrl = live;
    }
    this.sites = status.sites ?? [];
    if (this.siteFilter !== 'all' && !this.sites.some((site) => site.slot === this.siteFilter)) this.siteFilter = 'all';
    if (!status.configured) {
      this.markDisconnected();
      this.cameras = [];
      return;
    }
    this.configured = true;
    this.watchCloudStream();
    const states = new Map(status.channels.map((channel) => [channel.channel, channel]));
    // Recria só se o conjunto de câmeras mudou (novo local, canais); senão atualiza no lugar
    // para não perder ordem, players e seleção a cada consulta.
    const signature = status.channels.map((channel) => channel.channel).join(',');
    if (signature !== this.cameras.map((camera) => camera.channel).join(',')) {
      this.cameras = this.buildCameras(status.channels.map((channel) => channel.channel));
    }
    for (const camera of this.cameras) {
      const state = states.get(camera.channel);
      if (!state) continue;
      if (state.status === 'online') camera.status = 'online';
      else if (state.status === 'error') camera.status = 'offline';
      camera.error = state.status === 'online' ? '' : state.error;
    }
    this.message = '';
  }

  private setStatus(channel: number, status: 'online' | 'offline'): void {
    const camera = this.cameras.find((item) => item.channel === channel);
    if (!camera || camera.status === status) return;
    camera.status = status;
    if (status === 'online') camera.error = '';
    this.changeDetector.detectChanges();
  }

  /** Mantém um player HLS por <video>, recriando quando a URL (canal/qualidade) muda. */
  private syncPlayers(): void {
    const elements = new Set<HTMLVideoElement>(this.cameraPlayers?.map((ref) => ref.nativeElement) ?? []);
    if (this.detailPlayer) elements.add(this.detailPlayer.nativeElement);

    for (const video of [...this.players.keys()]) {
      if (!elements.has(video) || this.players.get(video)!.url !== video.dataset['src']) this.detachPlayer(video);
    }
    if (!this.configured) return;
    for (const video of elements) {
      const url = video.dataset['src'];
      if (url && !this.players.has(video)) this.attachPlayer(video, url, Number(video.dataset['channel']));
    }
  }

  private attachPlayer(video: HTMLVideoElement, url: string, channel: number): void {
    if (url.startsWith('ws://') || url.startsWith('wss://')) {
      const live = new LivePlayer(video, url);
      live.onError = () => this.setStatus(channel, 'offline');
      video.addEventListener('playing', () => this.setStatus(channel, 'online'));
      live.start();
      this.players.set(video, { url, live });
      return;
    }
    if (!Hls.isSupported()) {
      if (video.canPlayType('application/vnd.apple.mpegurl')) video.src = url;
      this.players.set(video, { url });
      return;
    }
    // Buffer curto e sem histórico: ao vivo não precisa guardar vídeo antigo na memória.
    const hls = new Hls({
      // Toca colado no "ao vivo": ~1 s atrás do fim da lista e acelera se ficar para trás.
      liveSyncDuration: 1,
      liveMaxLatencyDuration: 4,
      maxLiveSyncPlaybackRate: 1.3,
      maxBufferLength: 4,
      maxMaxBufferLength: 6,
      backBufferLength: 0,
      maxBufferSize: 8 * 1000 * 1000,
      enableWorker: true,
      manifestLoadingMaxRetry: 6,
      manifestLoadingRetryDelay: 1500,
    });
    hls.loadSource(url);
    hls.attachMedia(video);
    hls.on(Hls.Events.MANIFEST_PARSED, () => { void video.play().catch(() => undefined); });
    hls.on(Hls.Events.FRAG_LOADED, () => this.setStatus(channel, 'online'));
    hls.on(Hls.Events.ERROR, (_event, data) => {
      if (!data.fatal) return;
      if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
        hls.recoverMediaError();
        return;
      }
      this.setStatus(channel, 'offline');
      // Nova tentativa automática em alguns segundos.
      this.detachPlayer(video);
      setTimeout(() => this.syncPlayers(), 5000);
    });
    this.players.set(video, { url, hls });
  }

  private detachPlayer(video: HTMLVideoElement): void {
    const player = this.players.get(video);
    player?.hls?.destroy();
    player?.live?.destroy();
    if (player && !player.hls && !player.live) {
      video.removeAttribute('src');
      video.load();
    }
    this.players.delete(video);
  }

  private showNotice(text: string): void {
    this.snapshotNotice = text;
    if (this.noticeTimer) clearTimeout(this.noticeTimer);
    this.noticeTimer = setTimeout(() => {
      this.snapshotNotice = '';
      this.changeDetector.detectChanges();
    }, 2600);
  }

  private loadPreferences(): void {
    try {
      this.applyPreferences(JSON.parse(localStorage.getItem(PREFERENCES_KEY) || '{}') as Partial<CameraPreferences>);
    } catch {}
  }

  /** A organização salva na ponte (PC) vale para qualquer navegador/dispositivo e prevalece. */
  private loadSharedPreferences(): void {
    this.http.get<Partial<CameraPreferences>>(`${this.bridgeUrl}/layout`).subscribe({
      next: (stored) => {
        if (!stored || !Object.keys(stored).length) {
          // Ponte ainda sem organização: envia a deste navegador, se houver.
          if (localStorage.getItem(PREFERENCES_KEY)) void this.savePreferences(true);
          return;
        }
        this.applyPreferences(stored);
        for (const camera of this.cameras) {
          const label = this.labels[camera.channel];
          const base = defaultCamera(camera.channel);
          camera.name = label?.name || base.name;
          camera.location = label?.location ?? '';
        }
        try { localStorage.setItem(PREFERENCES_KEY, JSON.stringify(this.currentPreferences())); } catch {}
        this.changeDetector.detectChanges();
      },
      error: () => undefined,
    });
  }

  private applyPreferences(stored: Partial<CameraPreferences>): void {
    try {
      if (this.layoutOptions.some((option) => option.size === stored.layout)) this.layout = stored.layout!;
      if (stored.fit === 'cover' || stored.fit === 'contain') this.fit = stored.fit;
      if (Array.isArray(stored.order)) this.order = stored.order.filter((value) => Number.isInteger(value));
      if (stored.tileQuality && typeof stored.tileQuality === 'object') {
        // Respeita o limite de HD simultâneos mesmo em preferências antigas.
        const hd = Object.entries(stored.tileQuality).filter(([, quality]) => quality === 'hd').slice(0, this.maxTileHd);
        this.tileQuality = Object.fromEntries(hd) as Record<number, StreamQuality>;
      }
      if (stored.detailQuality === 'sd' || stored.detailQuality === 'hd') this.detailQuality = stored.detailQuality;
      if (stored.labels && typeof stored.labels === 'object') this.labels = stored.labels;
      this.countsExpanded = stored.countsExpanded === true;
      if (stored.markMode === 'off' || stored.markMode === 'moving' || stored.markMode === 'all') this.markMode = stored.markMode;
      // celular das câmeras escolhido em outro aparelho: passa a usar o mesmo (recarrega uma vez)
      if (typeof stored.cameraBridge === 'string' && cleanCameraBridge(stored.cameraBridge) !== cleanCameraBridge(cameraBridgeAddress())) {
        saveCameraBridge(stored.cameraBridge);
        location.reload();
      }
    } catch { /* preferência inválida: mantém o padrão */ }
  }

  private currentPreferences(): CameraPreferences {
    return {
      layout: this.layout,
      fit: this.fit,
      order: this.order,
      tileQuality: this.tileQuality,
      detailQuality: this.detailQuality,
      labels: this.labels,
      countsExpanded: this.countsExpanded,
      markMode: this.markMode,
      cameraBridge: cameraBridgeAddress(),
    };
  }

  private saveTimer?: ReturnType<typeof setTimeout>;

  /** Salva automaticamente no navegador e na ponte (PC), valendo para qualquer dispositivo. */
  private savePreferences(force = false): Promise<boolean> {
    const preferences = this.currentPreferences();
    try { localStorage.setItem(PREFERENCES_KEY, JSON.stringify(preferences)); } catch {}
    if (this.saveTimer) clearTimeout(this.saveTimer);
    return new Promise((resolve) => {
      this.saveTimer = setTimeout(() => {
        this.http.post(`${this.bridgeUrl}/layout`, preferences).subscribe({
          next: () => resolve(true),
          error: () => resolve(false),
        });
      }, force ? 0 : 400);
    });
  }

}
