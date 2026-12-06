import { MediaHubService } from './media-hub.service';
import { HttpClient } from '@angular/common/http';
import { ChangeDetectorRef, Component, OnDestroy, OnInit, inject } from '@angular/core';
import { Subscription, catchError, exhaustMap, of, timer } from 'rxjs';
import { ADDRESS_KEY, ARDUINO_ENABLED, DEFAULT_ADDRESS, savedAddress, arduinoBase } from './bridge-config';
import { LuckyUiService } from './lucky-ui.service';
import { SCREENS } from './lucky-scenes';
import { AuthService } from './auth.service';

interface SensorReading {
  type?: string;
  cm?: number | null;
  status?: string;
}

type HomeTab = 'inicio' | 'cameras' | 'apps' | 'automacao' | 'lcd' | 'rfid' | 'esp' | 'sensor' | 'servo' | 'temperatura' | 'sompc' | 'chuva' | 'system' | 'painel' | 'aprendizado' | 'sobre';

@Component({
  selector: 'app-home',
  templateUrl: 'home.page.html',
  standalone: false,
})
export class HomePage implements OnInit, OnDestroy {
  private readonly http = inject(HttpClient);
  private readonly changeDetector = inject(ChangeDetectorRef);

  tab: HomeTab = 'inicio';
  menuOpen = false;
  computerAddress = DEFAULT_ADDRESS;
  connected = false;
  /** Arduino já mandou dados alguma vez neste aparelho. Sem isso, nada de Arduino aparece na tela. */
  arduinoLinked = ARDUINO_ENABLED && (() => { try { return localStorage.getItem('lucky.arduinoLinked') === '1'; } catch { return false; } })();
  statusMessage = 'Desconectado';
  distance: number | null = null;
  lastUpdate: Date | null = null;
  private polling?: Subscription;
  readonly ui = inject(LuckyUiService);
  /** Texto digitado na barra do LUCKY do topo (tela Início). */
  quickText = '';
  sendQuick(): void { const text = this.quickText.trim(); if (!text) return; this.quickText = ''; this.ui.prompt(text); }
  private uiSubscription?: Subscription;
  private authSubscription?: Subscription;
  readonly auth = inject(AuthService);
  /** Player global: botão do topo mostra/esconde o rodapé. */
  readonly hub = inject(MediaHubService);
  /** Telas que o morador pode abrir (o resto é só do administrador). */
  private static readonly RESIDENT_TABS: HomeTab[] = ['inicio', 'apps', 'system', 'automacao', 'sobre'];

  can(tab: HomeTab): boolean {
    return this.auth.isAdmin || HomePage.RESIDENT_TABS.includes(tab);
  }

  get roleLabel(): string {
    return this.auth.user?.role === 'admin' ? 'Administrador' : 'Morador';
  }

  async logout(): Promise<void> {
    this.menuOpen = false;
    await this.auth.logout();
  }
  /** Telas visitadas, para o "voltar" do controle remoto. */
  private history: HomeTab[] = [];
  private static readonly TABS: HomeTab[] = ['inicio', 'cameras', 'apps', 'automacao', 'lcd', 'rfid', 'esp', 'sensor', 'servo', 'temperatura', 'sompc', 'chuva', 'system', 'painel', 'aprendizado', 'sobre'];

  ngOnInit(): void {
    // Sem login não aparece nada: confere se esta aba ainda tem sessão válida.
    void this.auth.restore().then(() => this.changeDetector.detectChanges());
    this.authSubscription = this.auth.user$.subscribe((user) => {
      if (!user) { this.tab = 'inicio'; this.detail = null; this.history = []; this.menuOpen = false; }
      this.changeDetector.detectChanges();
    });
    this.computerAddress = savedAddress();
    // Na nuvem não há Arduino: nada de consultar a ponte dele a cada segundo.
    if (ARDUINO_ENABLED) this.toggleConnection();
    // Controle remoto: o LUCKY (voz/cena) troca de tela ou volta.
    this.uiSubscription = this.ui.screen$.subscribe((command) => {
      if (command.type === 'back') this.goBack();
      else if (command.type === 'screen' && HomePage.TABS.includes(command.id as HomeTab)) this.setTab(command.id as HomeTab);
      this.changeDetector.detectChanges();
    });
  }

  /** Logo do player que está tocando (ou o último usado) para o botão do topo. */
  get playerLogo(): string {
    const h = this.hub;
    const src = h.youtubePlaying ? 'youtube' : h.radioPlaying || h.radioLoading ? 'radio' : h.spotifyNow?.isPlaying ? 'spotify'
      : h.lastSource ?? (h.youtubeLoaded ? 'youtube' : h.station ? 'radio' : h.spotifyNow ? 'spotify' : '');
    return ({ youtube: 'https://cdn.simpleicons.org/youtube/ff0000', spotify: 'https://cdn.simpleicons.org/spotify/1ed760', radio: '' } as Record<string, string>)[src] ?? '';
  }

  get playerIsRadio(): boolean {
    const h = this.hub;
    return !h.youtubePlaying && !h.spotifyNow?.isPlaying && (h.radioPlaying || h.radioLoading || (h.lastSource === 'radio' && !!h.station));
  }

  get title(): string {
    return SCREENS.find((screen) => screen.id === this.tab)?.label ?? 'Painel de equipamentos';
  }

  goTo(id: string): void {
    document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  /** Telas de teste/detalhe abrem em janela por cima da tela atual. */
  detail: HomeTab | null = null;
  private static readonly DETAIL_TABS: HomeTab[] = ['lcd', 'rfid', 'esp', 'servo', 'temperatura', 'sompc', 'chuva', 'painel'];
  private static readonly DETAIL_TITLES: Partial<Record<HomeTab, string>> = {
    lcd: 'Teste do LCD', rfid: 'Leitor RFID (cartão)', esp: 'Módulo ESP / Wi-Fi', servo: 'Trava da porta (servo)',
    temperatura: 'Temperatura e umidade', sompc: 'Som do PC', chuva: 'Sensor de chuva', painel: 'Painel de equipamentos',
  };

  get detailTitle(): string {
    return (this.detail && HomePage.DETAIL_TITLES[this.detail]) || '';
  }

  setTab(tab: HomeTab): void {
    if (!this.can(tab)) return; // morador não abre telas do administrador
    if (HomePage.DETAIL_TABS.includes(tab)) {
      this.detail = tab;
      this.ui.currentScreen = tab;
      this.menuOpen = false;
      return;
    }
    this.detail = null;
    if (tab !== this.tab) this.history = [...this.history, this.tab].slice(-20);
    this.tab = tab;
    this.ui.currentScreen = tab;
    this.menuOpen = false;
  }

  goBack(): void {
    if (this.detail) { this.closeDetail(); return; }
    const previous = this.history.pop();
    this.tab = previous ?? 'inicio';
    this.ui.currentScreen = this.tab;
    this.menuOpen = false;
  }

  closeDetail(): void {
    this.detail = null;
    this.ui.currentScreen = this.tab;
  }

  /** Falhas seguidas da ponte do Arduino (só mostra "offline" depois de 3). */
  private failures = 0;

  toggleConnection(): void {
    if (this.connected) {
      this.disconnect();
      return;
    }
    // "Conectar" com a tentativa automática já rodando: recomeça do zero.
    this.polling?.unsubscribe();
    this.failures = 0;

    const address = this.computerAddress.trim();
    if (!/^[\da-zA-Z.-]+$/.test(address)) {
      this.statusMessage = 'Digite o IP ou nome do computador.';
      return;
    }

    this.computerAddress = address;
    try {
      localStorage.setItem(ADDRESS_KEY, address);
    } catch {
      // armazenamento indisponível
    }
    this.distance = null;
    this.statusMessage = 'Conectando...';
    this.connected = true;

    // Continua tentando para sempre: Arduino desligado/USB solto não derruba o app,
    // e quando ele volta o status volta sozinho para "online".
    this.polling = timer(0, 1000)
      .pipe(
        exhaustMap(() =>
          this.http
            .get<SensorReading>(`${arduinoBase(address)}/reading`, { timeout: 4000 })
            .pipe(
              catchError(() => {
                this.failures++;
                if (this.failures >= 3 && this.connected) {
                  this.connected = false;
                  this.distance = null;
                  this.statusMessage = 'Arduino offline; tentando reconectar sozinho…';
                  this.changeDetector.detectChanges();
                }
                return of(null);
              }),
            ),
        ),
      )
      .subscribe((reading) => {
        if (reading === null) {
          return;
        }
        this.failures = 0;
        this.connected = true;
        if (!this.arduinoLinked && reading.status !== 'waiting') {
          this.arduinoLinked = true;
          try { localStorage.setItem('lucky.arduinoLinked', '1'); } catch { /* sem armazenamento */ }
        }

        if (reading.status === 'waiting') {
          this.distance = null;
          this.statusMessage = 'Conectado; aguardando dados do Arduino';
          this.changeDetector.detectChanges();
          return;
        }

        if (typeof reading.cm === 'number' && Number.isFinite(reading.cm)) {
          this.distance = reading.cm;
          this.lastUpdate = new Date();
          this.statusMessage = 'Arduino conectado';
        } else {
          this.distance = null;
          this.lastUpdate = new Date();
          this.statusMessage = 'Sem eco do sensor; confira alvo e fios';
        }
        this.changeDetector.detectChanges();
      });
  }

  disconnect(message = 'Desconectado'): void {
    this.polling?.unsubscribe();
    this.polling = undefined;
    this.connected = false;
    this.distance = null;
    this.statusMessage = message;
    this.changeDetector.detectChanges();
  }

  ngOnDestroy(): void {
    this.polling?.unsubscribe();
    this.uiSubscription?.unsubscribe();
    this.authSubscription?.unsubscribe();
  }
}
