import { HttpClient } from '@angular/common/http';
import { ChangeDetectorRef, Component, EventEmitter, OnDestroy, OnInit, Output, inject, HostListener } from '@angular/core';
import { Subscription, catchError, exhaustMap, firstValueFrom, of, timer } from 'rxjs';
import { ARDUINO_ENABLED, CLOUD, luckyBase, arduinoBase } from './bridge-config';
import { ClimateEvent, validClimateReading } from './climate-reading';
import { RainCondition, rainCondition, validRainReading } from './rain-reading';
import { DashboardTarget } from './dashboard.component';
import { AuronUiService } from './auron-ui.service';
import { VoiceForm, capitalize, fieldValue, matchItems, spokenAddress, stripFill } from './auron-voice-form';
import { isCloseCommand, normalize } from './auron-brain';
import { AuronScenesService } from './auron-scenes.service';
import { Scene, newId } from './auron-scenes';
import { TuyaStatusItem, TuyaView, describeTuya } from './tuya-ui';

export type DeviceKind = 'arduino' | 'esp32' | 'esp8266' | 'wifi' | 'camera' | 'other';
export type Connection = 'usb' | 'wifi' | 'ethernet' | 'bluetooth';

export interface Device {
  id: string;
  name: string;
  kind: DeviceKind;
  connection: Connection;
  /** IP/host (Wi-Fi, rede) ou porta COM (USB). */
  address: string;
  port?: number;
  room: string;
  components: string[];
  notes: string;
  /** Controle pela rede: tasmota, shelly, wled, esphome, http (endereços próprios) ou none. */
  platform?: Platform;
  channel?: number;
  switchId?: string;
  onUrl?: string;
  offUrl?: string;
  statusUrl?: string;
  commands?: Array<{ label: string; url: string }>;
  /** MAC (para achar de novo se o IP mudar). */
  mac?: string;
  /** ID do aparelho na conta Smart Life (é o mesmo "gwId" que ele anuncia na rede). */
  tuyaId?: string;
}

export type Platform = 'none' | 'tuya' | 'tasmota' | 'shelly' | 'wled' | 'esphome' | 'http';

export const PLATFORMS: Array<{ id: Platform; label: string; hint: string }> = [
  { id: 'none', label: 'Nenhum', hint: 'Só monitorar se está online.' },
  { id: 'tuya', label: 'Smart Life', hint: 'Tomadas, lâmpadas e interruptores do app Smart Life/Tuya: ligam e desligam pela sua conta (aba Smart Life).' },
  { id: 'tasmota', label: 'Tasmota', hint: 'Tomadas e relés com firmware Tasmota (Sonoff, etc.).' },
  { id: 'shelly', label: 'Shelly', hint: 'Shelly 1/Plus/Pro (Gen1 e Gen2). Canal 0 = primeiro relé.' },
  { id: 'wled', label: 'WLED', hint: 'Fitas de LED com WLED.' },
  { id: 'esphome', label: 'ESPHome', hint: 'Placa com ESPHome e web_server ligado. Informe o ID do switch.' },
  { id: 'http', label: 'Comandos HTTP', hint: 'Qualquer ESP/Arduino Wi-Fi: informe o endereço que liga e o que desliga.' },
];

interface ProbeResult {
  online: boolean | null;
  latency?: number;
  detail: string;
  on?: boolean | null;
}

export interface TuyaDevice { id: string; name: string; online: boolean; category: string; product: string; room: string; ip: string; switchCode: string | null; on: boolean | null; status?: TuyaStatusItem[]; names?: Record<string, string> }
export interface TuyaScene { homeId: string; id: string; name: string; home: string }
export interface TuyaAutomation { homeId: string; id: string; name: string; enabled: boolean; home: string }
export interface TuyaGroup { id: string; name: string; room: string; members: Array<{ deviceId: string; code: string }> }
interface TuyaLocal { rooms: Record<string, string>; groups: TuyaGroup[] }
interface TuyaCache { devices: TuyaDevice[]; scenes: TuyaScene[]; automations: TuyaAutomation[]; syncedAt: number }
interface SyncResult { at: number; reason: string; devices: number; devicesAdded: number; devicesRemoved: number; devicesRenamed: number; scenes: number; scenesAdded: number; scenesRenamed: number; scenesRemoved: number }
interface TuyaStatus { configured: boolean; accessId: string; region: string; syncedAt: number; regions: Array<{ id: string; label: string }>; canRestore?: boolean; autoSync?: boolean; lastSyncResult?: SyncResult | null }
export interface FoundDevice { ip: string; mac: string; vendor: string; ports: number[]; label: string; kind: DeviceKind; name: string; port: number; tuya?: { gwId: string; version: string } }

interface Card {
  id: string;
  name: string;
  kind: DeviceKind;
  connection: Connection;
  address: string;
  room: string;
  components: Array<{ name: string; value?: string; tone?: 'ok' | 'warn' }>;
  online: boolean | null;
  detail: string;
  latency?: number;
  builtIn?: 'central' | 'dvr' | 'tuya' | 'group';
  group?: TuyaGroup;
  on?: boolean | null;
  /** Ícone e tipo próprios (ex.: Smart Life: "Interruptor 3 teclas"). */
  icon?: string;
  typeLabel?: string;
  view?: TuyaView;
  tuya?: TuyaDevice;
  device?: Device;
}

export const KINDS: Array<{ id: DeviceKind; label: string; icon: string; hint: string }> = [
  { id: 'arduino', label: 'Arduino', icon: 'hardware-chip-outline', hint: 'Uno, Mega, Nano (USB)' },
  { id: 'esp32', label: 'ESP32', icon: 'wifi-outline', hint: 'Wi-Fi + Bluetooth' },
  { id: 'esp8266', label: 'ESP8266', icon: 'radio-outline', hint: 'NodeMCU, Wemos (Wi-Fi)' },
  { id: 'wifi', label: 'Dispositivo Wi-Fi', icon: 'globe-outline', hint: 'Tomada, lâmpada, relé de rede' },
  { id: 'camera', label: 'Câmera IP', icon: 'videocam-outline', hint: 'Câmera direta na rede' },
  { id: 'other', label: 'Outro', icon: 'cube-outline', hint: 'Qualquer outro aparelho' },
];

export const CONNECTIONS: Array<{ id: Connection; label: string; icon: string }> = [
  { id: 'usb', label: 'USB', icon: 'logo-usb' },
  { id: 'wifi', label: 'Wi-Fi', icon: 'wifi-outline' },
  { id: 'ethernet', label: 'Cabo de rede', icon: 'git-network-outline' },
  { id: 'bluetooth', label: 'Bluetooth', icon: 'bluetooth-outline' },
];

export const COMPONENT_CATALOG = [
  'Temperatura', 'Umidade', 'Chuva', 'Distância', 'Movimento (PIR)', 'Luz (LDR)', 'Gás/fumaça', 'Porta/janela (magnético)',
  'Relé', 'LED', 'Buzzer', 'Servo/trava', 'RFID', 'LCD', 'Câmera', 'Tomada inteligente', 'Lâmpada', 'Som/alto-falante',
];

const FILTERS = [
  { id: 'all', label: 'Todos' },
  { id: 'smartlife', label: 'Smart Life' },
  { id: 'arduino', label: 'Central e Arduino' },
  { id: 'wifi', label: 'Placas Wi-Fi' },
  { id: 'camera', label: 'Câmeras' },
  { id: 'other', label: 'Outros' },
  { id: 'group', label: 'Grupos' },
] as const;

/** Em qual filtro o card aparece (nomes fáceis para quem usa). */
function filterOf(card: { builtIn?: string; kind: string }): string {
  if (card.builtIn === 'group') return 'group';
  if (card.builtIn === 'tuya') return 'smartlife';
  if (card.kind === 'esp32' || card.kind === 'esp8266' || card.kind === 'wifi') return 'wifi';
  return card.kind;
}

/** Tela Dispositivos: tudo que o LUCKY controla, organizado, com status ao vivo. */
@Component({
  selector: 'app-auron-devices',
  templateUrl: 'auron-devices.component.html',
  styleUrls: ['auron-devices.component.scss'],
  standalone: false,
})
export class AuronDevicesComponent implements OnInit, OnDestroy {
  private readonly http = inject(HttpClient);
  private readonly changeDetector = inject(ChangeDetectorRef);
  /** Abrir a tela de câmeras ou uma tela de teste do Arduino. */
  @Output() readonly navigate = new EventEmitter<'cameras' | 'automacao' | DashboardTarget>();
  /** Aviso rápido no rodapé (ex.: cenas importadas). */
  toast: { text: string; action?: { label: string; target: 'automacao' } } | null = null;
  private toastTimer?: ReturnType<typeof setTimeout>;

  showToast(text: string, action?: { label: string; target: 'automacao' }): void {
    this.toast = { text, action };
    clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => { this.toast = null; this.changeDetector.detectChanges(); }, 7000);
    this.changeDetector.detectChanges();
  }
  /** Card aberto no modal de detalhes (sempre com dados ao vivo). */
  detailId: string | null = null;
  lastCheck: Date | null = null;

  get detailCard(): Card | null {
    return this.detailId ? this.cards.find((card) => card.id === this.detailId) ?? null : null;
  }

  openDetails(card: Card): void {
    this.detailId = card.id;
    if (card.device) void this.refreshStatus();
  }

  /** Do modal para outra tela (teste do Arduino ou câmeras): fecha antes. */
  go(target: 'cameras' | DashboardTarget): void {
    this.detailId = null;
    this.navigate.emit(target);
  }
  /** Cards por linha (0 = automático), guardado neste navegador. */
  /** Recalcula as opções de "por linha" ao girar/redimensionar a tela. */
  @HostListener('window:resize') onResize(): void { /* dispara a detecção de mudanças */ }

  private readonly allPerRow = [0, 2, 3, 4, 5, 6];
  /** Máximo de cards por linha que cabe nesta largura de tela (mesmos limites do CSS). */
  get maxPerRow(): number {
    const w = typeof window === 'undefined' ? 1920 : window.innerWidth;
    return w <= 760 ? 1 : w <= 900 ? 2 : w <= 1100 ? 3 : w <= 1400 ? 4 : 6;
  }
  /** Só mostra opções que realmente funcionam nesta tela. */
  get perRowOptions(): number[] { return this.allPerRow.filter((n) => n <= this.maxPerRow && (n !== 2 || this.maxPerRow <= 3)); }
  /** Valor que está valendo de fato (o escolhido, limitado ao que cabe). */
  get perRowEffective(): number { return this.perRow ? Math.min(this.perRow, this.maxPerRow) : 0; }
  perRow = Number(localStorage.getItem('auron.perRow.dispositivos')) || 0;
  setPerRow(value: number): void {
    this.perRow = value;
    try { localStorage.setItem('auron.perRow.dispositivos', String(value)); } catch { /* armazenamento indisponível */ }
  }


  readonly kinds = KINDS;
  readonly connections = CONNECTIONS;
  readonly componentCatalog = COMPONENT_CATALOG;
  readonly filters = FILTERS;

  devices: Device[] = [];
  status: Record<string, ProbeResult> = {};
  serialPorts: string[] = [];
  dvrs: Array<{ slot: number; name: string; host: string; channelCount: number; online: number }> = [];
  filter: (typeof FILTERS)[number]['id'] = 'all';
  query = '';
  room = '';
  form: Device | null = null;
  formIsNew = false;
  testing = false;
  testResult: ProbeResult | null = null;
  saveError = '';

  // Leituras ao vivo da Central LUCKY (Arduino na ponte USB).
  arduinoOnline = false;
  temperature: number | null = null;
  humidity: number | null = null;
  rain: RainCondition = 'unknown';
  distance: number | null = null;
  door: 'open' | 'locked' | 'unknown' = 'unknown';
  private lastEventSeq = 0;
  private subscriptions: Subscription[] = [];

  private get bridge(): string {
    return `${luckyBase()}`;
  }

  private get arduinoBridge(): string {
    return `${arduinoBase()}`;
  }

  get rooms(): string[] {
    return [...new Set([
      ...this.devices.map((device) => device.room),
      ...this.tuya.devices.map((device) => this.local.rooms[device.id] || device.room),
      ...this.local.groups.map((group) => group.room),
    ].filter(Boolean))].sort();
  }

  /** Central LUCKY + DVRs + dispositivos cadastrados, já como cards. */
  get cards(): Card[] {
    const central: Card = {
      id: 'central', name: 'Central LUCKY', kind: 'arduino', connection: 'usb', address: 'COM5 · Arduino Uno R3', room: 'Central', builtIn: 'central',
      online: this.arduinoOnline, detail: this.arduinoOnline ? 'conectado pela ponte USB' : 'ponte do Arduino sem dados',
      components: [
        { name: 'Temperatura', value: this.temperature === null ? '—' : `${this.temperature.toFixed(1).replace('.', ',')} °C` },
        { name: 'Umidade', value: this.humidity === null ? '—' : `${this.humidity}%` },
        { name: 'Chuva', value: this.rain === 'wet' ? 'chovendo' : this.rain === 'dry' ? 'seco' : '—', tone: this.rain === 'wet' ? 'warn' : undefined },
        { name: 'Distância', value: this.distance === null ? '—' : `${this.distance.toFixed(0)} cm` },
        { name: 'Porta', value: this.door === 'open' ? 'aberta' : this.door === 'locked' ? 'trancada' : '—', tone: this.door === 'open' ? 'warn' : undefined },
        { name: 'RFID' }, { name: 'LED' }, { name: 'Buzzer' },
      ],
    };
    const dvrCards: Card[] = this.dvrs.map((dvr) => ({
      id: `dvr-${dvr.slot}`, name: `DVR · ${dvr.name}`, kind: 'camera', connection: 'ethernet', address: dvr.host, room: dvr.name, builtIn: 'dvr',
      online: dvr.online > 0, detail: `${dvr.online} de ${dvr.channelCount} câmeras com imagem`,
      components: [{ name: `${dvr.channelCount} canais` }, { name: 'Detecção por IA' }],
    }));
    const cloudIds = new Set(this.tuya.devices.map((device) => device.id));
    const userCards: Card[] = this.devices.filter((device) => !(device.platform === 'tuya' && device.tuyaId && cloudIds.has(device.tuyaId))).map((device) => {
      const probe = this.status[device.id];
      return {
        id: device.id, name: device.name, kind: device.kind, connection: device.connection, room: device.room, device,
        address: device.address ? `${device.address}${device.port && device.port !== 80 && !/^com/i.test(device.address) ? ':' + device.port : ''}` : 'sem endereço',
        online: probe?.online ?? null, detail: probe?.detail ?? 'verificando…', latency: probe?.latency, on: probe?.on ?? null,
        components: [
          ...(device.platform && device.platform !== 'none' ? [{ name: 'Ligado', value: probe?.on === true ? 'sim' : probe?.on === false ? 'não' : '—', tone: probe?.on ? ('ok' as const) : undefined }] : []),
          ...device.components.map((name) => ({ name })),
        ],
      };
    });
    const groupCards: Card[] = this.local.groups.map((group) => {
      const states = this.groupStates(group);
      const on = states.some((state) => state.on);
      return {
        id: `group-${group.id}`, name: group.name, kind: 'other', connection: 'wifi', room: group.room, builtIn: 'group', group, on,
        address: 'Grupo', online: states.some((state) => state.online), detail: `${group.members.length} ${group.members.length === 1 ? 'item' : 'itens'} · ${states.filter((state) => state.on).length} ligado(s)`,
        icon: 'apps-outline', typeLabel: 'Grupo',
        components: states.slice(0, 8).map((state) => ({ name: state.label, value: state.on ? 'ligado' : 'desligado', tone: state.on ? 'ok' as const : undefined })),
      };
    });
    const tuyaCards: Card[] = this.tuya.devices.map((device) => {
      const view = describeTuya(device.category, device.status, device.on, device.names);
      return {
        id: `tuya-${device.id}`, name: device.name, kind: 'wifi', connection: 'wifi', room: this.local.rooms[device.id] || device.room, builtIn: 'tuya', tuya: device, on: device.on,
        address: 'Smart Life', online: device.online, detail: device.online ? (device.product || view.type) : 'offline no app Smart Life',
        icon: view.icon, typeLabel: view.type, view,
        components: view.readings.map((reading) => ({ name: reading.label, value: reading.value, tone: reading.tone === 'warn' ? 'warn' as const : reading.tone === 'ok' ? 'ok' as const : undefined })),
      };
    });
    return [central, ...dvrCards, ...userCards, ...groupCards, ...tuyaCards];
  }

  get filteredCards(): Card[] {
    const query = this.query.trim().toLowerCase();
    return this.cards.filter((card) => {
      const kind = card.kind === 'esp32' || card.kind === 'esp8266' ? 'wifi' : card.kind;
      const matchesFilter = this.filter === 'all' || filterOf(card) === this.filter;
      const matchesRoom = !this.room || card.room === this.room;
      const matchesQuery = !query || `${card.name} ${card.room} ${card.address} ${card.components.map((item) => item.name).join(' ')}`.toLowerCase().includes(query);
      return matchesFilter && matchesRoom && matchesQuery;
    });
  }

  get onlineCount(): number {
    return this.cards.filter((card) => card.online === true).length;
  }

  get offlineCount(): number {
    return this.cards.filter((card) => card.online === false).length;
  }

  /** Número fixo do card (ordem de todos os cards), usado por voz: "editar dispositivo 3". */
  cardNumber(card: Card): number {
    return this.cards.findIndex((item) => item.id === card.id) + 1;
  }

  countFor(filter: string): number {
    if (filter === 'all') return this.cards.length;
    return this.cards.filter((card) => filterOf(card) === filter).length;
  }

  kindInfo(kind: DeviceKind) {
    return this.kinds.find((item) => item.id === kind) ?? this.kinds[this.kinds.length - 1];
  }

  connectionInfo(connection: Connection) {
    return this.connections.find((item) => item.id === connection) ?? this.connections[0];
  }

  private readonly ui = inject(AuronUiService);
  private readonly scenesService = inject(AuronScenesService);

  // ---------- Adicionar: abas Manual / Procurar na rede / Smart Life ----------
  addTab: 'manual' | 'scan' | 'tuya' = 'manual';
  readonly platforms = PLATFORMS;
  powerError = '';

  platformInfo(id: Platform | undefined) {
    return PLATFORMS.find((item) => item.id === (id || 'none')) ?? PLATFORMS[0];
  }

  // ---------- Procurar na rede ----------
  scanOpen = false;
  scanning = false;
  scanError = '';
  scanResult: { at: number; subnets: string[]; devices: FoundDevice[] } | null = null;

  async openScan(fresh = false): Promise<void> {
    if (!this.form) this.openNew();
    this.addTab = 'scan';
    if (this.scanResult && !fresh) { this.changeDetector.detectChanges(); return; }
    this.scanning = true;
    this.scanError = '';
    this.changeDetector.detectChanges();
    try {
      this.scanResult = await firstValueFrom(this.http.get<{ at: number; subnets: string[]; devices: FoundDevice[] }>(`${this.bridge}/network/scan`, { params: fresh ? { fresh: '1' } : {}, timeout: 60000 } as object));
    } catch {
      this.scanError = 'A ponte não respondeu. Confira se o LUCKY está ligado no PC.';
    } finally {
      this.scanning = false;
      this.changeDetector.detectChanges();
    }
  }

  /** "Sincronizar tudo": cadastra de uma vez o que foi achado (menos roteador e já cadastrados). */
  syncMessage = '';

  get syncCandidates(): FoundDevice[] {
    return (this.scanResult?.devices ?? []).filter((found) => !this.alreadyAdded(found) && !/roteador|mqtt/i.test(found.label));
  }

  /** Nome do aparelho na conta Smart Life (quando já sincronizado). */
  tuyaName(id: string | undefined): string {
    return this.tuya.devices.find((device) => device.id === id)?.name ?? '';
  }

  async syncAll(): Promise<void> {
    const list = this.syncCandidates;
    if (!list.length) { this.syncMessage = 'Tudo já está sincronizado.'; this.changeDetector.detectChanges(); return; }
    const counters = new Map<string, number>();
    const created: Device[] = list.map((found) => {
      const tuyaish = /tuya/i.test(found.label);
      const cloudName = this.tuyaName(found.tuya?.gwId);
      const base = cloudName ? cloudName : tuyaish ? 'Smart Life' : found.name && !/^(aparelho|placa esp|câmera ip)/i.test(found.name) ? found.name : found.label.replace(/\s*\(.*\)$/, '');
      const n = (counters.get(base) ?? 0) + 1;
      counters.set(base, n);
      return {
        id: Math.random().toString(36).slice(2, 10), name: `${base} ${!cloudName && (tuyaish || n > 1) ? found.ip.split('.').pop() : ''}`.trim().slice(0, 40),
        kind: found.kind, connection: found.kind === 'camera' ? 'ethernet' : 'wifi', address: found.ip,
        port: tuyaish ? 6668 : found.port || 80, room: '', mac: found.mac || undefined,
        components: found.kind === 'camera' ? ['Câmera'] : [],
        tuyaId: found.tuya?.gwId || undefined,
        platform: tuyaish ? 'tuya' : /tasmota/i.test(found.label) ? 'tasmota' : /shelly/i.test(found.label) ? 'shelly' : /wled/i.test(found.label) ? 'wled' : /esphome/i.test(found.label) ? 'esphome' : 'none',
        notes: [found.label, found.mac && `MAC ${found.mac}`, found.vendor].filter(Boolean).join(' · '),
      };
    });
    if (await this.persist([...this.devices, ...created])) {
      this.syncMessage = `${created.length} ${created.length === 1 ? 'aparelho adicionado' : 'aparelhos adicionados'}. A lista se mantém atualizada sozinha (a cada 10 min).`;
      void this.refreshStatus();
    }
    this.changeDetector.detectChanges();
  }

  /** Já está cadastrado (pelo IP) ou já vem do Smart Life? */
  alreadyAdded(found: FoundDevice): string {
    if (this.devices.some((device) => device.address === found.ip || (found.mac && device.mac === found.mac))) return 'Já cadastrado';
    if (this.tuya.devices.some((device) => device.ip === found.ip)) return 'No Smart Life';
    if (this.dvrs.some((dvr) => dvr.host === found.ip)) return 'DVR em Câmeras';
    return '';
  }

  /** Abre o formulário já preenchido com o que foi achado (você confere e salva). */
  addFound(found: FoundDevice): void {
    if (!this.form) this.openNew(found.kind);
    this.addTab = 'manual';
    if (!this.form) return;
    this.setKind(found.kind);
    this.form.tuyaId = found.tuya?.gwId || undefined;
    this.form.platform = /tuya/i.test(found.label) ? 'tuya' : /tasmota/i.test(found.label) ? 'tasmota' : /shelly/i.test(found.label) ? 'shelly' : /wled/i.test(found.label) ? 'wled' : /esphome/i.test(found.label) ? 'esphome' : 'none';
    this.form.name = found.name && !/^(aparelho|placa esp|câmera ip)/i.test(found.name) ? found.name : `${found.label} ${found.ip.split('.').pop()}`;
    this.form.connection = 'wifi';
    this.form.address = found.ip;
    this.form.port = found.port || 80;
    if (found.kind === 'camera' && !this.form.components.includes('Câmera')) this.form.components = [...this.form.components, 'Câmera'];
    this.form.mac = found.mac || undefined;
    if (/tuya/i.test(found.label)) this.form.port = 6668;
    this.form.notes = [found.label, found.mac && `MAC ${found.mac}`, found.vendor, found.tuya && 'controle pelo Smart Life'].filter(Boolean).join(' · ');
    this.changeDetector.detectChanges();
  }

  // ---------- Smart Life (Tuya) ----------
  tuya: TuyaCache = { devices: [], scenes: [], automations: [], syncedAt: 0 };
  tuyaStatus: TuyaStatus | null = null;
  tuyaOpen = false;
  tuyaBusy = '';
  tuyaError = '';
  tuyaMessage = '';
  tuyaForm = { accessId: '', accessSecret: '', region: 'us' };
  /** Olho do Access Secret: mostrar/esconder. */
  showSecret = false;

  private async loadTuya(): Promise<void> {
    try {
      const [status, cache] = await Promise.all([
        firstValueFrom(this.http.get<TuyaStatus>(`${this.bridge}/tuya/status`)),
        firstValueFrom(this.http.get<TuyaCache>(`${this.bridge}/tuya/cache`)),
      ]);
      this.tuyaStatus = status;
      this.tuya = { devices: cache.devices ?? [], scenes: cache.scenes ?? [], automations: cache.automations ?? [], syncedAt: cache.syncedAt ?? 0 };
      this.tuyaForm.region = status.region || 'us';
    } catch { /* ponte offline */ }
    this.changeDetector.detectChanges();
  }

  openTuya(): void {
    if (!this.form) this.openNew();
    this.addTab = 'tuya';
    this.tuyaOpen = true;
    this.tuyaError = '';
    this.tuyaMessage = '';
    void this.loadTuya();
    void this.loadLocal();
  }

  async connectTuya(): Promise<void> {
    this.tuyaBusy = 'Conectando…';
    this.tuyaError = '';
    this.changeDetector.detectChanges();
    try {
      await firstValueFrom(this.http.post(`${this.bridge}/tuya/config`, this.tuyaForm));
      this.tuyaForm.accessSecret = '';
      await this.loadTuya();
      await this.syncTuya();
    } catch (error) {
      this.tuyaError = this.errorText(error);
    } finally {
      this.tuyaBusy = '';
      this.changeDetector.detectChanges();
    }
  }

  async syncTuya(): Promise<void> {
    this.tuyaBusy = 'Sincronizando com o Smart Life…';
    this.tuyaError = '';
    this.changeDetector.detectChanges();
    try {
      const cache = await firstValueFrom(this.http.post<TuyaCache & { result?: SyncResult }>(`${this.bridge}/tuya/sync`, {}, { timeout: 120000 } as object));
      this.tuya = cache;
      this.tuyaMessage = this.describeSync(cache.result);
      this.showToast(this.tuyaMessage, cache.result && (cache.result.scenesAdded || cache.result.scenesRenamed || cache.result.scenesRemoved) ? { label: 'Abrir Automação', target: 'automacao' } : undefined);
      await this.scenesService.reloadFromBridge();
      await this.loadTuya();
      this.lastSeenSync = this.tuyaStatus?.syncedAt ?? 0;
    } catch (error) {
      this.tuyaError = this.errorText(error);
    } finally {
      this.tuyaBusy = '';
      this.changeDetector.detectChanges();
    }
  }

  /** Reconectar com as chaves guardadas (sem colar de novo). */
  async restoreTuya(): Promise<void> {
    this.tuyaBusy = 'Reconectando…';
    this.tuyaError = '';
    this.changeDetector.detectChanges();
    try {
      await firstValueFrom(this.http.post(`${this.bridge}/tuya/restore`, {}));
      await this.loadTuya();
      await this.syncTuya();
    } catch (error) {
      this.tuyaError = this.errorText(error);
    } finally {
      this.tuyaBusy = '';
      this.changeDetector.detectChanges();
    }
  }

  /** Exclui as chaves deste PC de vez (para reconectar, cole de novo). */
  forgetTuya(): void {
    this.confirmAsk = {
      clickOnly: true,
      question: 'Deseja realmente excluir as chaves do Smart Life?',
      detail: 'O LUCKY esquece o Access ID e o Access Secret deste PC. Para usar de novo, será preciso colar as chaves. Na Tuya, nada muda.',
      run: async () => {
        await firstValueFrom(this.http.post(`${this.bridge}/tuya/forget`, {})).catch(() => undefined);
        this.tuyaForm = { accessId: '', accessSecret: '', region: 'us' };
        this.tuyaMessage = 'Chaves excluídas deste PC.';
        await this.loadTuya();
      },
    };
  }

  // ---------- Cômodos (no LUCKY) e grupos ----------
  local: TuyaLocal = { rooms: {}, groups: [] };
  roomEdit: { deviceId: string; value: string; custom: string } | null = null;
  groupForm: { id: string | null; name: string; room: string; members: Array<{ deviceId: string; code: string }> } | null = null;

  private async loadLocal(): Promise<void> {
    try { this.local = await firstValueFrom(this.http.get<TuyaLocal>(`${this.bridge}/tuya/local`)); } catch { /* sem dados */ }
    this.changeDetector.detectChanges();
  }

  private async saveLocal(): Promise<boolean> {
    try {
      this.local = await firstValueFrom(this.http.post<TuyaLocal>(`${this.bridge}/tuya/local`, this.local));
      this.changeDetector.detectChanges();
      return true;
    } catch {
      this.showToast('Não consegui salvar: a ponte não respondeu.');
      return false;
    }
  }

  startRoomEdit(device: TuyaDevice): void {
    const current = this.local.rooms[device.id] || device.room || '';
    this.roomEdit = { deviceId: device.id, value: current, custom: '' };
  }

  async saveRoom(): Promise<void> {
    const edit = this.roomEdit;
    if (!edit) return;
    const room = (edit.value === '__new' ? edit.custom : edit.value).trim();
    const device = this.tuya.devices.find((item) => item.id === edit.deviceId);
    const rooms = { ...this.local.rooms };
    if (!room || room === device?.room) delete rooms[edit.deviceId]; else rooms[edit.deviceId] = room;
    this.local = { ...this.local, rooms };
    if (await this.saveLocal()) { this.roomEdit = null; this.showToast(`Cômodo: ${room || device?.room || 'sem cômodo'}.`); }
  }

  /** Todas as teclas/saídas liga-desliga do Smart Life, para montar grupos. */
  get groupableKeys(): Array<{ deviceId: string; code: string; label: string; device: string; room: string }> {
    const list: Array<{ deviceId: string; code: string; label: string; device: string; room: string }> = [];
    for (const device of this.tuya.devices) {
      const view = describeTuya(device.category, device.status, device.on, device.names);
      for (const sw of view.switches) list.push({ deviceId: device.id, code: sw.code, label: view.switches.length > 1 ? sw.label : device.name, device: device.name, room: this.local.rooms[device.id] || device.room });
    }
    return list;
  }

  groupStates(group: TuyaGroup): Array<{ label: string; on: boolean; online: boolean }> {
    return group.members.map((member) => {
      const device = this.tuya.devices.find((item) => item.id === member.deviceId);
      const value = device?.status?.find((item) => item.code === member.code)?.value;
      const key = this.groupableKeys.find((item) => item.deviceId === member.deviceId && item.code === member.code);
      return { label: key?.label ?? device?.name ?? 'item', on: value === true, online: !!device?.online };
    });
  }

  newGroup(seed?: { deviceId: string; code: string }): void {
    this.groupForm = { id: null, name: '', room: '', members: seed ? [seed] : [] };
  }

  editGroup(group: TuyaGroup): void {
    this.groupForm = { id: group.id, name: group.name, room: group.room, members: structuredClone(group.members) };
  }

  inGroup(key: { deviceId: string; code: string }): boolean {
    return !!this.groupForm?.members.some((member) => member.deviceId === key.deviceId && member.code === key.code);
  }

  toggleGroupMember(key: { deviceId: string; code: string }): void {
    const form = this.groupForm;
    if (!form) return;
    form.members = this.inGroup(key) ? form.members.filter((member) => !(member.deviceId === key.deviceId && member.code === key.code)) : [...form.members, { deviceId: key.deviceId, code: key.code }];
  }

  groupError = '';

  async saveGroup(): Promise<void> {
    const form = this.groupForm;
    if (!form) return;
    if (!form.name.trim()) { this.groupError = 'Dê um nome ao grupo.'; return; }
    if (!form.members.length) { this.groupError = 'Escolha pelo menos uma tecla.'; return; }
    const group: TuyaGroup = { id: form.id ?? Math.random().toString(36).slice(2, 10), name: form.name.trim(), room: form.room.trim(), members: form.members };
    this.local = { ...this.local, groups: form.id ? this.local.groups.map((item) => (item.id === form.id ? group : item)) : [...this.local.groups, group] };
    if (await this.saveLocal()) { this.groupForm = null; this.groupError = ''; this.showToast(`Grupo “${group.name}” salvo. Diga “Lucky, liga ${group.name.toLowerCase()}”.`); }
  }

  removeGroup(group: TuyaGroup): void {
    this.confirmAsk = {
      question: `Deseja realmente excluir o grupo “${group.name}”?`,
      detail: 'Os aparelhos continuam funcionando; só o grupo deixa de existir.',
      run: async () => {
        this.local = { ...this.local, groups: this.local.groups.filter((item) => item.id !== group.id) };
        if (await this.saveLocal()) { this.detailId = null; this.showToast('Grupo excluído.'); }
      },
    };
  }

  /** Liga/desliga todas as teclas do grupo (um comando por aparelho). */
  async groupPower(group: TuyaGroup, on: boolean): Promise<void> {
    const byDevice = new Map<string, Array<{ code: string; value: boolean }>>();
    for (const member of group.members) byDevice.set(member.deviceId, [...(byDevice.get(member.deviceId) ?? []), { code: member.code, value: on }]);
    for (const [deviceId, commands] of byDevice) {
      const device = this.tuya.devices.find((item) => item.id === deviceId);
      if (device) device.status = (device.status ?? []).filter((item) => !commands.some((command) => command.code === item.code)).concat(commands);
    }
    this.changeDetector.detectChanges();
    const errors: string[] = [];
    await Promise.all([...byDevice].map(async ([deviceId, commands]) => {
      try { await firstValueFrom(this.http.post(`${this.bridge}/tuya/command`, { id: deviceId, commands })); } catch (error) { errors.push(this.errorText(error)); }
    }));
    if (errors.length) this.showToast(`Parte do grupo não respondeu: ${errors[0]}`);
    void this.refreshTuya();
  }

  /** Texto curto do que mudou na sincronização. */
  describeSync(result: SyncResult | null | undefined): string {
    if (!result) return 'Sincronizado com o Smart Life.';
    const parts: string[] = [];
    if (result.devicesAdded) parts.push(`${result.devicesAdded} aparelho(s) novo(s)`);
    if (result.devicesRemoved) parts.push(`${result.devicesRemoved} removido(s)`);
    if (result.devicesRenamed) parts.push(`${result.devicesRenamed} renomeado(s)`);
    if (result.scenesAdded) parts.push(`${result.scenesAdded} cena(s) nova(s)`);
    if (result.scenesRenamed) parts.push(`${result.scenesRenamed} cena(s) renomeada(s)`);
    if (result.scenesRemoved) parts.push(`${result.scenesRemoved} cena(s) apagada(s)`);
    return parts.length ? `Sincronizado: ${parts.join(', ')}.` : `Tudo em dia com o Smart Life (${result.devices} aparelhos, ${result.scenes} cenas).`;
  }

  async setAutoSync(enabled: boolean): Promise<void> {
    try {
      await firstValueFrom(this.http.post(`${this.bridge}/tuya/settings`, { autoSync: enabled }));
      if (this.tuyaStatus) this.tuyaStatus.autoSync = enabled;
    } catch (error) {
      this.tuyaError = this.errorText(error);
    }
    this.changeDetector.detectChanges();
  }

  /** A ponte sincronizou sozinha? Atualiza a tela e a Automação. */
  private lastSeenSync = 0;
  private async watchAutoSync(): Promise<void> {
    if (!this.tuyaStatus?.configured) return;
    try {
      const status = await firstValueFrom(this.http.get<TuyaStatus>(`${this.bridge}/tuya/status`));
      if (!this.lastSeenSync) { this.lastSeenSync = status.syncedAt; return; }
      if (status.syncedAt && status.syncedAt !== this.lastSeenSync) {
        this.lastSeenSync = status.syncedAt;
        await this.loadTuya();
        await this.scenesService.reloadFromBridge();
        const r = status.lastSyncResult;
        if (r && (r.devicesAdded || r.devicesRemoved || r.devicesRenamed || r.scenesAdded || r.scenesRenamed || r.scenesRemoved)) this.showToast(this.describeSync(r));
      }
    } catch { /* tenta depois */ }
  }

  disconnectTuya(): void {
    this.confirmAsk = {
      clickOnly: true,
      question: 'Deseja realmente desconectar o Smart Life?',
      detail: 'Os aparelhos do Smart Life saem desta tela. As chaves ficam guardadas para você reconectar com 1 clique.',
      run: async () => {
        await firstValueFrom(this.http.post(`${this.bridge}/tuya/disconnect`, {})).catch(() => undefined);
        await this.loadTuya();
      },
    };
  }

  /** Envia um comando do Smart Life (tecla, brilho, cortina…) e atualiza o card na hora. */
  async tuyaSet(device: TuyaDevice, code: string, value: unknown): Promise<void> {
    const before = structuredClone(device.status ?? []);
    if (code) device.status = (device.status ?? []).filter((item) => item.code !== code).concat({ code, value: value === 'toggle' ? !(before.find((item) => item.code === code)?.value === true) : value });
    this.changeDetector.detectChanges();
    try {
      const result = await firstValueFrom(this.http.post<{ code: string; value: unknown; on: boolean | null }>(`${this.bridge}/tuya/command`, { id: device.id, code: code || undefined, value }));
      device.status = (device.status ?? []).filter((item) => item.code !== result.code).concat({ code: result.code, value: result.value });
      if (result.code === device.switchCode) device.on = result.value === true;
    } catch (error) {
      device.status = before;
      this.powerError = this.errorText(error);
      this.detailId = `tuya-${device.id}`;
    }
    this.changeDetector.detectChanges();
  }

  /** Ligar tudo / Desligar tudo (todas as teclas de uma vez). */
  async tuyaAll(device: TuyaDevice, view: TuyaView, on: boolean): Promise<void> {
    const commands = view.switches.filter((sw) => sw.code).map((sw) => ({ code: sw.code, value: on }));
    if (!commands.length) return;
    const before = structuredClone(device.status ?? []);
    device.status = (device.status ?? []).filter((item) => !commands.some((command) => command.code === item.code)).concat(commands);
    this.changeDetector.detectChanges();
    try {
      const result = await firstValueFrom(this.http.post<{ status: TuyaStatusItem[] }>(`${this.bridge}/tuya/command`, { id: device.id, commands }));
      if (result.status?.length) device.status = result.status;
    } catch (error) {
      device.status = before;
      this.powerError = this.errorText(error);
    }
    this.changeDetector.detectChanges();
  }

  /** Temporizador do Smart Life: desliga/liga a tecla depois de N minutos (0 cancela). */
  timerKey = '';
  timerMinutes = 30;

  async setTimer(device: TuyaDevice, view: TuyaView): Promise<void> {
    const sw = view.switches.find((item) => item.code === this.timerKey) ?? view.switches.find((item) => item.timer);
    if (!sw?.timer) { this.powerError = 'Esse aparelho não tem temporizador.'; return; }
    await this.tuyaSet(device, sw.timer, Math.max(0, Math.round(this.timerMinutes)) * 60);
    if (!this.powerError) this.tuyaMessage = this.timerMinutes > 0 ? `Temporizador: “${sw.label}” vai ${sw.on ? 'desligar' : 'ligar'} em ${this.timerMinutes} min.` : `Temporizador de “${sw.label}” cancelado.`;
    this.changeDetector.detectChanges();
  }

  /** Primeira tecla com temporizador (já vem escolhida no seletor). */
  firstTimer(view: TuyaView): string {
    return view.switches.find((sw) => sw.timer)?.code ?? '';
  }

  hasTimer(view: TuyaView): boolean {
    return view.switches.some((sw) => sw.timer);
  }

  /** Alguma tecla ligada? (botão geral verde, como no app) */
  anyOn(view: TuyaView): boolean {
    return view.switches.some((sw) => sw.on);
  }

  brightnessPercent(view: TuyaView): number {
    const b = view.brightness!;
    return Math.round(((b.value - b.min) / (b.max - b.min)) * 100);
  }

  setBrightness(device: TuyaDevice, view: TuyaView, percent: number): void {
    const b = view.brightness!;
    void this.tuyaSet(device, b.code, Math.round(b.min + ((b.max - b.min) * Math.min(100, Math.max(1, Number(percent)))) / 100));
  }

  /** Estado do Smart Life a cada 30 s (quando conectado). */
  private async refreshTuya(): Promise<void> {
    if (!this.tuyaStatus?.configured || !this.tuya.devices.length) return;
    try {
      const cache = await firstValueFrom(this.http.post<TuyaCache>(`${this.bridge}/tuya/refresh`, {}));
      this.tuya = { ...this.tuya, devices: cache.devices ?? this.tuya.devices };
      this.changeDetector.detectChanges();
    } catch { /* tenta de novo depois */ }
  }

  /** Liga/desliga pelo card. */
  async toggleTuya(device: TuyaDevice): Promise<void> {
    try {
      const result = await firstValueFrom(this.http.post<{ on: boolean }>(`${this.bridge}/tuya/command`, { id: device.id, value: 'toggle' }));
      device.on = result.on;
    } catch (error) {
      this.tuyaError = this.errorText(error);
      this.openTuya();
    }
    this.changeDetector.detectChanges();
  }

  async runTuyaScene(scene: TuyaScene): Promise<void> {
    try {
      await firstValueFrom(this.http.post(`${this.bridge}/tuya/scene`, { homeId: scene.homeId, sceneId: scene.id }));
      this.tuyaMessage = `Cena “${scene.name}” executada.`;
    } catch (error) {
      this.tuyaError = this.errorText(error);
    }
    this.changeDetector.detectChanges();
  }

  async setTuyaAutomation(automation: TuyaAutomation, enabled: boolean): Promise<void> {
    try {
      await firstValueFrom(this.http.post(`${this.bridge}/tuya/automation`, { homeId: automation.homeId, automationId: automation.id, enabled }));
      automation.enabled = enabled;
    } catch (error) {
      this.tuyaError = this.errorText(error);
    }
    this.changeDetector.detectChanges();
  }

  /** Cenas do Smart Life viram cenas do LUCKY (falar "LUCKY, modo …" ou botão). */
  async importTuyaScenes(): Promise<void> {
    const file = structuredClone(await this.scenesService.load());
    let added = 0;
    for (const scene of this.tuya.scenes) {
      const text = `${scene.homeId}|${scene.id}|${scene.name}`;
      if (file.scenes.some((item) => item.actions.some((action) => action.type === 'tuyaScene' && action.text?.split('|')[1] === scene.id))) continue;
      const imported: Scene = { id: newId(), name: scene.name.slice(0, 30), icon: 'flash-outline', phrases: [], actions: [{ type: 'tuyaScene', text }], confirm: false, showButton: false };
      file.scenes = [...file.scenes, imported];
      added++;
    }
    if (!added) { this.showToast('Todas as cenas do Smart Life já estão na Automação.', { label: 'Abrir Automação', target: 'automacao' }); return; }
    try {
      await this.scenesService.save(file);
      const text = `${added} ${added === 1 ? 'cena importada' : 'cenas importadas'} para a Automação. Diga “Lucky, modo <nome>”.`;
      this.showToast(text, { label: 'Abrir Automação', target: 'automacao' });
      this.ui.speak(`${added} ${added === 1 ? 'cena importada' : 'cenas importadas'} do Smart Life.`);
    } catch {
      this.tuyaError = 'Não consegui salvar as cenas: a ponte não respondeu.';
    }
    this.changeDetector.detectChanges();
  }

  private errorText(error: unknown): string {
    const body = (error as { error?: { error?: string } })?.error;
    return body?.error || 'A ponte não respondeu.';
  }

  ngOnInit(): void {
    void this.loadTuya();
    void this.loadLocal();
    this.ui.registerForm(this.deviceVoiceForm);
    this.subscriptions.push(this.ui.edit$.subscribe(() => this.applyEditRequest()));
    void this.load().then(() => this.applyEditRequest());
    this.subscriptions.push(timer(0, CLOUD ? 60000 : 15000).subscribe(() => void this.refreshStatus()));
    this.subscriptions.push(timer(10 * 60000 + 30000, 10 * 60000).subscribe(() => void this.load()));
    this.subscriptions.push(timer(30000, 30000).subscribe(() => void this.refreshTuya()));
    this.subscriptions.push(timer(20000, 60000).subscribe(() => void this.watchAutoSync()));
    this.watchArduino();
  }

  ngOnDestroy(): void {
    this.ui.unregisterForm(this.deviceVoiceForm);
    this.subscriptions.forEach((subscription) => subscription.unsubscribe());
  }

  private async load(): Promise<void> {
    try {
      const data = await firstValueFrom(this.http.get<{ devices: Device[] }>(`${this.bridge}/devices`));
      this.devices = data.devices ?? [];
    } catch { /* ponte offline */ }
    this.changeDetector.detectChanges();
    void this.refreshStatus();
  }

  async refreshStatus(): Promise<void> {
    try {
      const [probe, cameras] = await Promise.all([
        firstValueFrom(this.http.get<{ status: Record<string, ProbeResult>; serialPorts: string[] }>(`${this.bridge}/devices/status`)),
        firstValueFrom(this.http.get<{ sites: Array<{ slot: number; name: string; host: string; channelCount: number }>; channels: Array<{ site: number; status: string }> }>(`${this.bridge}/status`)).catch(() => null),
      ]);
      this.status = probe.status;
      this.lastCheck = new Date();
      this.serialPorts = probe.serialPorts;
      this.dvrs = (cameras?.sites ?? []).map((site) => ({
        ...site, online: cameras!.channels.filter((channel) => channel.site === site.slot && channel.status === 'online').length,
      }));
    } catch { /* ponte offline */ }
    this.changeDetector.detectChanges();
  }

  private watchArduino(): void {
    if (!ARDUINO_ENABLED) return; // nuvem: sem Arduino
    this.subscriptions.push(timer(0, 1500).pipe(
      exhaustMap(() => this.http.get<{ cm?: number | null; status?: string }>(`${this.arduinoBridge}/reading`, { timeout: 2000 }).pipe(catchError(() => of(null)))),
    ).subscribe((reading) => {
      this.arduinoOnline = reading !== null && reading.status !== 'waiting';
      this.distance = reading && typeof reading.cm === 'number' ? reading.cm : null;
      this.changeDetector.detectChanges();
    }));
    this.subscriptions.push(timer(0, 1500).pipe(
      exhaustMap(() => this.http.get<{ last: number; events: Array<{ event: ClimateEvent & { name?: string; value?: number } }> }>(`${this.arduinoBridge}/events?after=${this.lastEventSeq}`, { timeout: 2000 }).pipe(catchError(() => of(null)))),
    ).subscribe((batch) => {
      if (!batch) return;
      this.lastEventSeq = batch.last < this.lastEventSeq ? 0 : batch.last;
      for (const { event } of batch.events) {
        if (event.type === 'climate' && validClimateReading(event)) {
          this.temperature = event.temperature;
          this.humidity = event.humidity;
        } else if (event.type === 'rain' && validRainReading(event.value)) {
          this.rain = rainCondition(event.value, this.rain);
        } else if (event.name === 'door') {
          this.door = event.status === 'open' ? 'open' : event.status === 'closed' ? 'locked' : 'unknown';
        }
      }
      this.changeDetector.detectChanges();
    }));
    void firstValueFrom(this.http.get(`${this.arduinoBridge}/command?name=doorstatus`, { timeout: 3000 })).catch(() => undefined);
  }

  // ---------- Cadastro ----------

  openNew(kind: DeviceKind = 'esp32'): void {
    this.formIsNew = true;
    this.addTab = 'manual';
    this.form = {
      id: Math.random().toString(36).slice(2, 10), name: '', kind, connection: kind === 'arduino' ? 'usb' : 'wifi',
      address: '', port: 80, room: '', components: [], notes: '', platform: 'none',
    };
    this.testResult = null;
    this.saveError = '';
  }

  edit(device: Device): void {
    this.formIsNew = false;
    this.form = structuredClone(device);
    this.testResult = null;
    this.saveError = '';
  }

  setKind(kind: DeviceKind): void {
    if (!this.form) return;
    this.form.kind = kind;
    this.form.connection = kind === 'arduino' ? 'usb' : kind === 'camera' ? 'ethernet' : 'wifi';
    if (kind === 'camera' && !this.form.components.includes('Câmera')) this.form.components = [...this.form.components, 'Câmera'];
  }

  toggleComponent(name: string): void {
    if (!this.form) return;
    this.form.components = this.form.components.includes(name) ? this.form.components.filter((item) => item !== name) : [...this.form.components, name];
  }

  addCustomComponent(input: HTMLInputElement): void {
    const name = input.value.trim();
    input.value = '';
    if (this.form && name && !this.form.components.includes(name)) this.form.components = [...this.form.components, name];
  }

  async testConnection(): Promise<void> {
    if (!this.form?.address.trim()) {
      this.testResult = { online: false, detail: 'Informe o IP ou a porta COM.' };
      return;
    }
    this.testing = true;
    this.testResult = null;
    try {
      const params = { address: this.form.address.trim(), port: String(this.form.port || 80) };
      const result = await firstValueFrom(this.http.get<{ status: Record<string, ProbeResult>; serialPorts: string[] }>(`${this.bridge}/devices/status`, { params }));
      this.testResult = result.status['test'];
      this.serialPorts = result.serialPorts;
    } catch {
      this.testResult = { online: false, detail: 'A ponte não respondeu.' };
    } finally {
      this.testing = false;
      this.changeDetector.detectChanges();
    }
  }

  /** Liga/desliga pela ponte (direto na rede de casa). */
  async powerDevice(device: Device, action: 'on' | 'off' | 'toggle'): Promise<void> {
    this.powerError = '';
    try {
      const result = await firstValueFrom(this.http.post<{ on: boolean | null }>(`${this.bridge}/devices/command`, { id: device.id, action }));
      this.status = { ...this.status, [device.id]: { ...(this.status[device.id] ?? { online: true, detail: '' }), online: true, on: result.on, detail: result.on === null ? 'comando enviado' : result.on ? 'ligado' : 'desligado' } };
    } catch (error) {
      this.powerError = this.errorText(error);
      if (!this.detailId) { this.detailId = device.id; }
    }
    this.changeDetector.detectChanges();
  }

  async runCommand(device: Device, index: number): Promise<void> {
    this.powerError = '';
    try {
      await firstValueFrom(this.http.post(`${this.bridge}/devices/command`, { id: device.id, custom: index }));
    } catch (error) {
      this.powerError = this.errorText(error);
    }
    this.changeDetector.detectChanges();
  }

  /** No formulário: salva e testa ligar → desligar (precisa estar salvo para a ponte achar). */
  async tryPower(form: Device): Promise<void> {
    if (!form.name.trim()) { this.saveError = 'Dê um nome antes de testar.'; return; }
    this.testing = true;
    this.testResult = null;
    this.changeDetector.detectChanges();
    const devices = this.formIsNew ? [...this.devices.filter((item) => item.id !== form.id), structuredClone(form)] : this.devices.map((item) => (item.id === form.id ? structuredClone(form) : item));
    try {
      await firstValueFrom(this.http.post(`${this.bridge}/devices`, { devices }));
      this.devices = devices;
      this.formIsNew = false;
      const first = await firstValueFrom(this.http.post<{ on: boolean | null }>(`${this.bridge}/devices/command`, { id: form.id, action: 'toggle' }));
      await new Promise((resolve) => setTimeout(resolve, 1200));
      const second = await firstValueFrom(this.http.post<{ on: boolean | null }>(`${this.bridge}/devices/command`, { id: form.id, action: 'toggle' }));
      this.testResult = { online: true, detail: `alternou duas vezes (agora: ${second.on === null ? 'estado desconhecido' : second.on ? 'ligado' : 'desligado'}; antes: ${first.on === null ? '—' : first.on ? 'ligado' : 'desligado'})` };
    } catch (error) {
      this.testResult = { online: false, detail: this.errorText(error) };
    } finally {
      this.testing = false;
      this.changeDetector.detectChanges();
    }
  }

  async saveForm(): Promise<void> {
    const form = this.form;
    if (!form) return;
    if (!form.name.trim()) {
      this.saveError = 'Dê um nome ao dispositivo.';
      return;
    }
    form.name = form.name.trim();
    form.room = form.room.trim();
    form.address = form.address.trim();
    const devices = this.formIsNew ? [...this.devices, form] : this.devices.map((device) => (device.id === form.id ? form : device));
    if (await this.persist(devices)) {
      this.form = null;
      void this.refreshStatus();
    }
  }

  confirmAsk: { question: string; detail: string; run: () => void | Promise<void>; clickOnly?: boolean } | null = null;

  answerConfirm(yes: boolean): void {
    const ask = this.confirmAsk;
    this.confirmAsk = null;
    if (yes) void ask?.run();
    this.changeDetector.detectChanges();
  }

  /** Botão Excluir: pergunta antes. */
  remove(device: Device): void {
    this.confirmAsk = {
      question: `Deseja realmente excluir o dispositivo ${device.name}?`,
      detail: 'Ele sai da lista do LUCKY. Isso não pode ser desfeito.',
      run: () => void this.removeNow(device),
    };
  }

  private async removeNow(device: Device): Promise<void> {
    await this.persist(this.devices.filter((item) => item.id !== device.id));
  }

  /** "editar dispositivo 2", "novo dispositivo" (vindo do LUCKY). Fixos (Central, DVR) abrem os detalhes. */
  private applyEditRequest(): void {
    const request = this.ui.takeEdit(['device']);
    if (!request) return;
    const device = request.id ? this.devices.find((item) => item.id === request.id) : undefined;
    if (device) this.edit(device);
    else if (request.id) this.detailId = request.id;
    else this.openNew();
    this.changeDetector.detectChanges();
  }

  // ---------- Preencher por voz ----------

  private voiceChanged(reply: string): string {
    this.changeDetector.detectChanges();
    return reply;
  }

  private kindFromSpeech(text: string): DeviceKind | null {
    const t = normalize(text);
    if (/esp ?8266|nodemcu|node mcu|wemos/.test(t)) return 'esp8266';
    if (/esp ?32|esp/.test(t)) return 'esp32';
    if (/arduino|uno|mega|nano/.test(t)) return 'arduino';
    if (/camera/.test(t)) return 'camera';
    if (/smart ?life|tuya/.test(t)) return 'wifi';
    if (/wi ?fi|tomada|lampada|rele|smart|inteligente/.test(t)) return 'wifi';
    if (/outro|outra/.test(t)) return 'other';
    return null;
  }

  private connectionFromSpeech(text: string): Connection | null {
    const t = normalize(text);
    if (/usb|serial|cabo usb/.test(t)) return 'usb';
    if (/bluetooth|blue tooth/.test(t)) return 'bluetooth';
    if (/cabo|ethernet|rede cabeada|rj ?45/.test(t)) return 'ethernet';
    if (/wi ?fi|wireless|sem fio/.test(t)) return 'wifi';
    return null;
  }

  readonly deviceVoiceForm: VoiceForm = {
    active: () => !!this.form,
    title: () => (this.formIsNew ? 'novo dispositivo' : `dispositivo ${this.form?.name ?? ''}`),
    hints: ['tipo ESP32', 'nome Relé da garagem', 'cômodo Garagem', 'conexão Wi-Fi', 'IP 192 ponto 168 ponto 1 ponto 50', 'porta 80', 'componentes relé e temperatura', 'testar conexão', 'salvar'],
    apply: async (raw) => {
      const form = this.form;
      if (!form) return null;
      const text = stripFill(raw);
      const said = normalize(text);
      let value: string | null;
      if ((value = fieldValue(text, 'tipo', '[ée] um', '[ée] uma'))) {
        const kind = this.kindFromSpeech(value);
        if (!kind) return 'Tipos: Arduino, ESP32, ESP8266, dispositivo Wi-Fi, câmera IP ou outro.';
        this.setKind(kind);
        return this.voiceChanged(`Tipo: ${this.kindInfo(kind).label}.`);
      }
      if ((value = fieldValue(text, 'nome'))) { form.name = capitalize(value).slice(0, 40); return this.voiceChanged(`Nome: ${form.name}.`); }
      if ((value = fieldValue(text, 'c[ôo]modo', 'local', 'lugar', 'ambiente', 'fica n[ao]'))) { form.room = capitalize(value).slice(0, 30); return this.voiceChanged(`Cômodo: ${form.room}.`); }
      if ((value = fieldValue(text, 'conex[ãa]o', 'liga[çc][ãa]o', 'conecta por', 'conectado por', 'via'))) {
        const connection = this.connectionFromSpeech(value);
        if (!connection) return 'Conexões: USB, Wi-Fi, cabo de rede ou Bluetooth.';
        form.connection = connection;
        return this.voiceChanged(`Conexão: ${this.connectionInfo(connection).label}.`);
      }
      if ((value = fieldValue(text, 'ip', 'endere[çc]o', 'endere[çc]o ip', 'host'))) {
        form.address = spokenAddress(value);
        if (/^COM\d+$/.test(form.address)) form.connection = 'usb';
        return this.voiceChanged(`Endereço: ${form.address}.`);
      }
      const comPort = /^porta\s+(com\s*\d{1,2})$/i.exec(text);
      if (comPort) { form.address = spokenAddress(comPort[1]); form.connection = 'usb'; return this.voiceChanged(`Porta USB: ${form.address}.`); }
      if ((value = fieldValue(text, 'porta'))) {
        const port = Number(value.replace(/\D/g, ''));
        if (!port || port > 65535) return 'Diga um número de porta, por exemplo 80.';
        form.port = port;
        return this.voiceChanged(`Porta ${port}.`);
      }
      const removeComponent = /^(?:remove|remova|tira|tire|desmarca|desmarque)\s+(?:o\s+|a\s+)?(?:componente\s+|sensor\s+)?(.+)$/i.exec(text);
      if (removeComponent) {
        const { found } = matchItems(removeComponent[1], form.components);
        if (!found.length) return 'Esse componente não está marcado.';
        form.components = form.components.filter((item) => !found.includes(item));
        return this.voiceChanged(`Removi: ${found.join(', ')}.`);
      }
      const components = fieldValue(text, 'componentes?', 'sensor(?:es)?', 'tem', 'adiciona(?:r)?', 'adicione', 'inclui', 'inclua');
      if (components) {
        const { found, missing } = matchItems(components, this.componentCatalog);
        if (!found.length && !missing.length) return null;
        // O que não está no catálogo entra como componente personalizado.
        const extra = missing.map((item) => capitalize(item.trim())).filter((item) => item.length > 1);
        form.components = [...new Set([...form.components, ...found, ...extra])];
        return this.voiceChanged(`Componentes: ${[...found, ...extra].join(', ')}.`);
      }
      if ((value = fieldValue(text, 'observa[çc][ãa]o', 'observa[çc][õo]es', 'nota', 'anota[çc][ãa]o', 'obs'))) {
        form.notes = capitalize(value);
        return this.voiceChanged('Observação anotada.');
      }
      if (/^(testa|testar|teste)(\s+a)?(\s+conexao)?$/.test(said)) {
        await this.testConnection();
        const result = this.testResult;
        return result ? `${result.online ? 'Encontrado' : 'Não respondeu'}: ${result.detail}.` : 'Testei.';
      }
      if (/^(cancela|cancelar|descarta|descartar)$/.test(said) || isCloseCommand(said)) { this.form = null; return this.voiceChanged(said.startsWith('cancel') || said.startsWith('descart') ? 'Cancelado.' : 'Fechei sem salvar. Para guardar, diga “salvar”.'); }
      if (/^(salvar|salva|salve|adicionar|adiciona|concluir|conclui|pronto|terminei|finalizar)$/.test(said)) {
        const name = form.name;
        await this.saveForm();
        if (this.form) return this.saveError || 'Não consegui salvar.';
        return this.voiceChanged(`Dispositivo ${name} salvo.`);
      }
      return null;
    },
  };

  private async persist(devices: Device[]): Promise<boolean> {
    try {
      await firstValueFrom(this.http.post(`${this.bridge}/devices`, { devices }));
      this.devices = devices;
      this.saveError = '';
      this.changeDetector.detectChanges();
      return true;
    } catch {
      this.saveError = 'Não consegui salvar: a ponte não respondeu.';
      this.changeDetector.detectChanges();
      return false;
    }
  }
}
