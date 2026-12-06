import { HttpClient } from '@angular/common/http';
import { ChangeDetectorRef, Component, EventEmitter, Input, OnDestroy, OnInit, Output, inject } from '@angular/core';
import { Subscription, firstValueFrom } from 'rxjs';
import { LuckyUiService } from './lucky-ui.service';
import { CLOUD, luckyBase } from './bridge-config';
import { AuthService, LuckyUser, Role, withToken } from './auth.service';

interface Client { ip: string; thisPc: boolean; kind: string; system: string; browser: string; model: string; lastAt: number; active: boolean }
interface SystemInfo {
  pc: { name: string; system: string; cpu: string; cores: number; memoryGb: number; freeGb: number; uptimeHours: number };
  network: { type: 'wifi' | 'cabo' | 'desconhecido'; adapter: string; ip: string; gateway: string; name: string; signal: number | null; band: string; channel: string; radio: string; speed: string; wifiAvailable: boolean; wifiConnected: boolean; wifiName: string };
  internet: { online: boolean; ms: number | null };
  services: {
    arduinoBridge: boolean; arduinoBoard: boolean;
    dvr: { online: boolean; host: string; name: string; channels: number } | null;
    smartLife: { configured: boolean; devices: number; scenes: number; autoSync: boolean; syncedAt?: number };
    ai: { online: boolean; ready: boolean; model: string; enabled: boolean };
    vision: { enabled: boolean; alerts: boolean } | null;
    ffmpeg: boolean;
  };
  clients: Client[];
  at: number;
}

/** Mesma leitura do "user agent" da ponte: computador, celular ou tablet. */
function describeAgent(ua: string): { kind: string; system: string; browser: string } {
  const kind = /iPad|Tablet|SM-T/i.test(ua) ? 'tablet' : /Android|iPhone|Mobile/i.test(ua) ? 'celular' : /Windows|Macintosh|Linux|CrOS/i.test(ua) ? 'computador' : 'outro';
  const system = /Windows/i.test(ua) ? 'Windows' : /Android/i.test(ua) ? 'Android' : /iPhone|iPad/i.test(ua) ? 'iPhone/iPad' : /Macintosh/i.test(ua) ? 'Mac' : /Linux/i.test(ua) ? 'Linux' : '';
  const browser = /Edg\//.test(ua) ? 'Edge' : /OPR\//.test(ua) ? 'Opera' : /SamsungBrowser/.test(ua) ? 'Samsung Internet' : /Chrome\//.test(ua) ? 'Chrome' : /Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : '';
  return { kind, system, browser };
}

/** Tela Configurações: sistema, rede/Wi-Fi, aparelho conectado, módulos (liga/desliga) e serviços. */
@Component({
  selector: 'app-lucky-settings',
  templateUrl: 'lucky-settings.component.html',
  styleUrls: ['lucky-settings.component.scss'],
  standalone: false,
})
export class LuckySettingsComponent implements OnInit, OnDestroy {
  private readonly http = inject(HttpClient);
  private readonly changeDetector = inject(ChangeDetectorRef);
  private readonly ui = inject(LuckyUiService);

  /** Conexão com a ponte do Arduino (vem da página principal). */
  @Input() arduinoConnected = false;
  @Input() arduinoStatus = '';
  @Output() readonly toggleArduino = new EventEmitter<void>();

  /** Aba aberta. */
  tab: 'geral' | 'rede' | 'voz' | 'servicos' | 'contas' = 'geral';

  // ---------- Contas ----------
  readonly auth = inject(AuthService);
  accounts: LuckyUser[] = [];
  accountForm: { id?: string; name: string; login: string; role: Role; password: string } | null = null;
  accountError = '';
  accountBusy = false;
  passwordForm = { current: '', next: '', confirm: '' };
  passwordError = '';

  openAccounts(): void {
    this.tab = 'contas';
    if (this.auth.isAdmin) void this.loadAccounts();
  }

  async loadAccounts(): Promise<void> {
    try {
      this.accounts = (await this.auth.users()).users;
    } catch (error) {
      this.accountError = (error as Error).message;
    }
    this.changeDetector.detectChanges();
  }

  editAccount(user?: LuckyUser): void {
    this.accountError = '';
    this.accountForm = user
      ? { id: user.id, name: user.name, login: user.login, role: user.role, password: '' }
      : { name: '', login: '', role: 'morador', password: '' };
  }

  async saveAccount(): Promise<void> {
    const form = this.accountForm;
    if (!form || this.accountBusy) return;
    this.accountBusy = true;
    this.accountError = '';
    try {
      await this.auth.saveUser({ id: form.id, name: form.name, login: form.login, role: form.role, password: form.password || undefined });
      this.say(form.id ? 'Conta atualizada.' : 'Conta criada.');
      this.accountForm = null;
      await this.loadAccounts();
    } catch (error) {
      this.accountError = (error as Error).message;
    } finally {
      this.accountBusy = false;
      this.changeDetector.detectChanges();
    }
  }

  async removeAccount(user: LuckyUser): Promise<void> {
    if (!confirm(`Apagar a conta de ${user.name}? Essa pessoa não conseguirá mais entrar.`)) return;
    try {
      await this.auth.removeUser(user.id);
      this.say('Conta apagada.');
      await this.loadAccounts();
    } catch (error) {
      this.accountError = (error as Error).message;
      this.changeDetector.detectChanges();
    }
  }

  async changeMyPassword(): Promise<void> {
    this.passwordError = '';
    const f = this.passwordForm;
    if (f.next !== f.confirm) { this.passwordError = 'A confirmação não é igual à nova senha.'; return; }
    try {
      await this.auth.changePassword(f.current, f.next);
      this.passwordForm = { current: '', next: '', confirm: '' };
      this.say('Senha trocada.');
    } catch (error) {
      this.passwordError = (error as Error).message;
    }
    this.changeDetector.detectChanges();
  }
  testPhrase = 'Olá! Eu sou o LUCKY. A luz da sala está ligada e o Smart Life está online.';

  info: SystemInfo | null = null;
  loading = true;
  error = '';
  toast = '';
  busy = new Set<string>();
  voice = { speak: true, wake: true };
  prefs: { short?: boolean; quietNight?: boolean; greetTemp?: boolean; nickname?: string } = {};

  readonly me = describeAgent(navigator.userAgent);
  readonly local = ['localhost', '127.0.0.1', '::1', '[::1]'].includes(location.hostname);
  readonly screenSize = `${screen.width} × ${screen.height}`;

  private subscription?: Subscription;
  private timer?: ReturnType<typeof setInterval>;
  private toastTimer?: ReturnType<typeof setTimeout>;

  private get bridge(): string {
    return `${luckyBase()}`;
  }

  ngOnInit(): void {
    this.subscription = this.ui.voiceState$.subscribe((state) => { this.voice = { ...state }; this.changeDetector.detectChanges(); });
    void this.load();
    void this.loadPronunciations();
    this.timer = setInterval(() => void this.load(false, true), 20000);
  }

  ngOnDestroy(): void {
    this.subscription?.unsubscribe();
    clearInterval(this.timer);
  }

  async load(force = false, quiet = false): Promise<void> {
    if (!quiet) { this.loading = true; this.changeDetector.detectChanges(); }
    try {
      const [info, learn] = await Promise.all([
        firstValueFrom(this.http.get<SystemInfo>(`${this.bridge}/system/info${force ? '?force=1' : ''}`, { timeout: 15000 } as object)),
        firstValueFrom(this.http.get<{ prefs?: LuckySettingsComponent['prefs'] }>(`${this.bridge}/learn`)).catch(() => ({ prefs: {} })),
      ]);
      this.info = info;
      this.prefs = learn.prefs ?? {};
      this.error = '';
    } catch {
      this.error = 'A central (ponte do PC) não respondeu. Confira se o LUCKY está ligado no computador.';
    } finally {
      this.loading = false;
      this.changeDetector.detectChanges();
    }
  }

  /** Aparelhos sem repetição (mesmo IP + tipo + navegador = um só). */
  get clients(): Client[] {
    const seen = new Map<string, Client>();
    for (const client of this.info?.clients ?? []) {
      const key = [client.ip, client.kind, client.system, client.browser].join('|');
      const previous = seen.get(key);
      if (!previous || client.lastAt > previous.lastAt) seen.set(key, client);
    }
    return [...seen.values()];
  }

  /** Resumo do topo: o que está funcionando. */
  get summary(): Array<{ icon: string; label: string; state: 'ok' | 'warn' | 'bad' }> {
    const s = this.info?.services;
    if (!s) return [];
    return [
      { icon: 'globe-outline', label: this.info!.internet.online ? 'Internet' : 'Sem internet', state: this.info!.internet.online ? 'ok' : 'bad' },
      { icon: 'hardware-chip-outline', label: 'Arduino', state: s.arduinoBoard ? 'ok' : s.arduinoBridge ? 'warn' : 'bad' },
      { icon: 'videocam-outline', label: 'Câmeras', state: !s.dvr ? 'warn' : s.dvr.online ? 'ok' : 'bad' },
      { icon: 'home-outline', label: 'Smart Life', state: s.smartLife.configured ? 'ok' : 'warn' },
      { icon: 'sparkles-outline', label: 'IA local', state: s.ai.ready && s.ai.enabled ? 'ok' : s.ai.ready ? 'warn' : 'bad' },
    ];
  }

  get okCount(): number {
    return this.summary.filter((item) => item.state === 'ok').length;
  }

  // ---------- Este aparelho / aparelhos conectados ----------
  icon(kind: string): string {
    return kind === 'celular' ? 'phone-portrait-outline' : kind === 'tablet' ? 'tablet-portrait-outline' : kind === 'computador' ? 'desktop-outline' : 'hardware-chip-outline';
  }

  label(client: { kind: string; system: string; browser: string; model?: string }): string {
    const kind = client.kind === 'computador' ? 'Computador' : client.kind === 'celular' ? 'Celular' : client.kind === 'tablet' ? 'Tablet' : 'Aparelho';
    return [kind, client.model || client.system].filter(Boolean).join(' · ');
  }

  ago(at: number): string {
    const seconds = Math.round((Date.now() - at) / 1000);
    return seconds < 30 ? 'agora' : seconds < 90 ? 'há 1 min' : `há ${Math.round(seconds / 60)} min`;
  }

  get signalBars(): number {
    const signal = this.info?.network.signal ?? 0;
    return signal >= 80 ? 4 : signal >= 60 ? 3 : signal >= 40 ? 2 : signal > 0 ? 1 : 0;
  }

  // ---------- Liga / desliga ----------
  private say(text: string): void {
    this.toast = text;
    clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => { this.toast = ''; this.changeDetector.detectChanges(); }, 3500);
    this.changeDetector.detectChanges();
  }

  private async run(key: string, task: () => Promise<unknown>, done: string): Promise<void> {
    this.busy.add(key);
    this.changeDetector.detectChanges();
    try {
      await task();
      this.say(done);
      await this.load(true, true);
    } catch (error) {
      this.say((error as { error?: { error?: string } })?.error?.error || 'Não consegui mudar agora.');
    } finally {
      this.busy.delete(key);
      this.changeDetector.detectChanges();
    }
  }

  setVoice(key: 'speak' | 'wake', value: boolean): void {
    this.ui.voiceSet$.next({ [key]: value });
    this.say(key === 'speak' ? (value ? 'Voz do LUCKY ligada.' : 'LUCKY só vai escrever.') : (value ? 'Sempre ouvindo “Lucky”.' : 'Só ouve quando você toca no microfone.'));
  }

  setPref(key: 'short' | 'quietNight' | 'greetTemp', value: boolean): void {
    void this.run(key, () => firstValueFrom(this.http.post(`${this.bridge}/learn/pref`, { key, value })), 'Preferência salva.');
  }

  setAi(enabled: boolean): void {
    void this.run('ai', () => firstValueFrom(this.http.post(`${this.bridge}/llm/settings`, { enabled })), enabled ? 'IA local ligada.' : 'IA local desligada.');
  }

  setVision(enabled: boolean): void {
    void this.run('vision', () => firstValueFrom(this.http.post(`${this.bridge}/vision`, { enabled })), enabled ? 'Detecção nas câmeras ligada.' : 'Detecção nas câmeras desligada.');
  }

  setAlerts(enabled: boolean): void {
    void this.run('alerts', () => firstValueFrom(this.http.post(`${this.bridge}/vision`, { alerts: { enabled } })), enabled ? 'Alertas das câmeras ligados.' : 'Alertas das câmeras desligados.');
  }

  // ---------- Pronúncia ----------
  sayCustom: Record<string, string> = {};
  sayDefaults: Record<string, string> = {};
  sayWord = '';
  saySpoken = '';
  showDefaults = false;
  private audio?: HTMLAudioElement;

  get sayList(): Array<[string, string]> {
    return Object.entries(this.sayCustom).sort((a, b) => a[0].localeCompare(b[0]));
  }

  get defaultList(): Array<[string, string]> {
    return Object.entries(this.sayDefaults).filter(([word]) => !(word in this.sayCustom)).sort((a, b) => a[0].localeCompare(b[0]));
  }

  /**
   * Uma lista só ("Já vêm prontas"): as de fábrica + as que o administrador criou (valem para
   * todos). mine = criada/mudada aqui (pode remover); builtIn = existe de fábrica (remover = voltar ao padrão).
   */
  get allSay(): Array<{ word: string; say: string; mine: boolean; builtIn: boolean }> {
    const words = new Set([...Object.keys(this.sayDefaults), ...Object.keys(this.sayCustom)]);
    return [...words]
      .map((word) => ({ word, say: this.sayCustom[word] ?? this.sayDefaults[word], mine: word in this.sayCustom, builtIn: word in this.sayDefaults }))
      .sort((a, b) => a.word.localeCompare(b.word, 'pt-BR', { sensitivity: 'base' }));
  }

  async loadPronunciations(): Promise<void> {
    try {
      const data = await firstValueFrom(this.http.get<{ custom: Record<string, string>; defaults: Record<string, string> }>(`${this.bridge}/tts/pronunciations`));
      this.sayCustom = data.custom ?? {};
      this.sayDefaults = data.defaults ?? {};
    } catch { /* sem ponte */ }
    this.changeDetector.detectChanges();
  }

  /** Toca uma frase com a voz do LUCKY (para conferir a pronúncia). */
  listen(text: string): void {
    if (!text.trim()) return;
    if (CLOUD) {
      // online a voz é gerada no próprio aparelho (o servidor não fala): usa a voz do LUCKY daqui
      const word = text.trim();
      this.ui.previewVoice(this.sayCustom[word] ?? this.sayDefaults[word] ?? word);
      return;
    }
    this.audio?.pause();
    this.audio = new Audio(withToken(`${this.bridge}/tts?${new URLSearchParams({ text })}`));
    void this.audio.play().catch(() => this.say('Clique na página e tente de novo (o navegador bloqueou o som).'));
  }

  async savePronunciation(word = this.sayWord, say = this.saySpoken): Promise<void> {
    if (!word.trim()) { this.say('Escreva a palavra.'); return; }
    try {
      const data = await firstValueFrom(this.http.post<{ custom: Record<string, string> }>(`${this.bridge}/tts/pronunciations`, { word, say }));
      this.sayCustom = data.custom ?? {};
      this.say(say.trim() ? `Agora falo “${word.trim()}” como “${say.trim()}”.` : `“${word.trim()}” voltou ao normal.`);
      if (say.trim()) { this.listen(word.trim()); this.sayWord = ''; this.saySpoken = ''; }
    } catch (error) {
      this.say((error as { error?: { error?: string } })?.error?.error || 'Não consegui salvar.');
    }
    this.changeDetector.detectChanges();
  }

  editPronunciation(word: string, say: string): void {
    this.sayWord = word;
    this.saySpoken = say;
  }

  setAutoSync(autoSync: boolean): void {
    void this.run('sync', () => firstValueFrom(this.http.post(`${this.bridge}/tuya/settings`, { autoSync })), autoSync ? 'Sincronização automática ligada.' : 'Sincronização automática desligada.');
  }
}
