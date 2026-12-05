import { HttpClient } from '@angular/common/http';
import { ChangeDetectorRef, Component, OnDestroy, OnInit, inject } from '@angular/core';
import { Subscription, firstValueFrom } from 'rxjs';
import { CLOUD_API, luckyBase } from './bridge-config';
import { AuthService } from './auth.service';
import { MediaHubService } from './media-hub.service';

interface Track { uri: string; id: string; title: string; artist: string; album: string; image: string; duration: number }
interface Playlist { uri: string; id: string; name: string; image: string; owner: string; count?: number }
interface Artist { uri: string; id: string; name: string; image: string }
interface Album { uri: string; id: string; name: string; artist: string; image: string }
interface Device { id: string; name: string; type: string; active: boolean; volume: number | null }
interface Status {
  configured: boolean; connected: boolean; user?: string; premium?: boolean; scopes?: string;
  playing?: { title: string; artist: string; album: string; image: string; url: string; isPlaying: boolean; progress: number; duration: number; shuffle: boolean; repeat: 'off' | 'context' | 'track'; uri: string; context: string } | null;
  device?: { id: string; name: string; type: string; volume: number | null } | null;
  devices?: Device[];
}
type View = 'home' | 'playlist' | 'search' | 'liked' | 'recent';

/** Spotify dentro do LUCKY: biblioteca, busca, playlist, player completo, fila e aparelhos. */
@Component({
  selector: 'app-apps-spotify',
  templateUrl: 'apps-spotify.component.html',
  styleUrls: ['apps-spotify.component.scss'],
  standalone: false,
})
export class AppsSpotifyComponent implements OnInit, OnDestroy {
  private readonly http = inject(HttpClient);
  private readonly cd = inject(ChangeDetectorRef);
  readonly auth = inject(AuthService);
  readonly hub = inject(MediaHubService);
  readonly redirectUri = `${CLOUD_API}/spotify/callback`;

  status: Status | null = null;
  loading = true;
  error = '';
  notice = '';
  busy = '';
  clientId = '';

  view: View = 'home';
  playlists: Playlist[] = [];
  recent: Track[] = [];
  liked: Track[] = [];
  openList: { name: string; uri: string; image: string; owner: string; tracks: Track[] } | null = null;
  query = '';
  results: { tracks: Track[]; artists: Artist[]; albums: Album[]; playlists: Playlist[] } | null = null;
  queue: Track[] = [];
  showDevices = false;
  volume = 70;
  seeking: number | null = null;

  private fetchedAt = 0;
  private timers: Array<ReturnType<typeof setInterval>> = [];
  private volumeTimer?: ReturnType<typeof setTimeout>;
  private sub?: Subscription;
  private libraryLoaded = false;

  ngOnInit(): void {
    this.hub.spotifyScreenOpen = true;
    void this.refresh();
    this.timers.push(setInterval(() => { if (!document.hidden) void this.refresh(true); }, 4000));
    this.timers.push(setInterval(() => { if (this.status?.playing?.isPlaying && this.seeking === null) this.cd.detectChanges(); }, 1000));
    this.timers.push(setInterval(() => { if (!document.hidden && this.status?.connected) void this.loadQueue(); }, 12000));
    this.sub = this.hub.changed$.subscribe(() => this.cd.detectChanges());
    window.addEventListener('focus', this.onFocus);
  }

  /** Voltou para o LUCKY (ex.: depois do login na janelinha): confere a conexão na hora. */
  private readonly onFocus = () => { if (!this.status?.connected) void this.refresh(true); };

  ngOnDestroy(): void {
    this.hub.spotifyScreenOpen = false;
    this.timers.forEach(clearInterval);
    clearTimeout(this.volumeTimer);
    this.sub?.unsubscribe();
    this.popupCleanup?.();
    window.removeEventListener('focus', this.onFocus);
  }

  // ---------- dados ----------
  async refresh(quiet = false): Promise<void> {
    try {
      const status = await firstValueFrom(this.http.get<Status>(`${luckyBase()}/spotify/status`));
      this.status = status;
      this.fetchedAt = Date.now();
      this.hub.setSpotifyStatus(status);
      if (status.device?.volume != null && !this.volumeTimer) this.volume = status.device.volume;
      if (!quiet) this.error = '';
      if (status.connected && !this.libraryLoaded) { this.libraryLoaded = true; void this.loadLibrary(); void this.loadQueue(); }
      if (status.connected && this.canPlayHere) void this.hub.startSpotifyPlayer();
    } catch (error) {
      if (!quiet || !this.status) this.error = this.msg(error);
    } finally {
      this.loading = false;
      this.cd.detectChanges();
    }
  }

  async loadLibrary(): Promise<void> {
    try {
      const lib = await firstValueFrom(this.http.get<{ playlists: Playlist[]; recent: Track[]; saved: Track[] }>(`${luckyBase()}/spotify/library`));
      this.playlists = lib.playlists;
      this.recent = lib.recent;
      this.liked = lib.saved;
    } catch (error) { this.error = this.msg(error); }
    this.cd.detectChanges();
  }

  async loadQueue(): Promise<void> {
    try { this.queue = (await firstValueFrom(this.http.get<{ tracks: Track[] }>(`${luckyBase()}/spotify/queue`))).tracks; } catch { /* sem fila */ }
    this.cd.detectChanges();
  }

  async openPlaylist(p: Playlist): Promise<void> {
    this.view = 'playlist';
    this.openList = { name: p.name, uri: p.uri, image: p.image, owner: p.owner, tracks: [] };
    this.busy = 'list';
    this.cd.detectChanges();
    try {
      this.openList = await firstValueFrom(this.http.get<{ name: string; uri: string; image: string; owner: string; tracks: Track[] }>(`${luckyBase()}/spotify/playlist/${p.id}`));
    } catch (error) { this.error = this.msg(error); }
    this.busy = '';
    this.cd.detectChanges();
  }

  async search(): Promise<void> {
    const q = this.query.trim();
    if (!q) return;
    this.view = 'search';
    this.busy = 'search';
    this.results = null;
    this.cd.detectChanges();
    try { this.results = await firstValueFrom(this.http.get<{ tracks: Track[]; artists: Artist[]; albums: Album[]; playlists: Playlist[] }>(`${luckyBase()}/spotify/search`, { params: { q } })); }
    catch (error) { this.error = this.msg(error); }
    this.busy = '';
    this.cd.detectChanges();
  }

  // ---------- tocar ----------
  /** Tocar no LUCKY quando nenhum aparelho está tocando (e o navegador consegue). */
  get canPlayHere(): boolean {
    return this.hub.spotifySdkSupported && !!this.status?.premium && /streaming/.test(this.status?.scopes || '');
  }

  get needsReconnect(): boolean {
    return !!this.status?.connected && this.hub.spotifySdkSupported && !/streaming/.test(this.status?.scopes || 'streaming');
  }

  async play(uri: string, context = '', list: Track[] = []): Promise<void> {
    this.hub.pauseOthers('spotify');
    await this.hub.unlockSpotify();
    const active = this.status?.devices?.some((d) => d.active);
    const deviceId = !active && this.hub.spotifyReady ? this.hub.spotifyDeviceId : undefined;
    await this.run('play', () => firstValueFrom(this.http.post(`${luckyBase()}/spotify/play-uri`, { uri, context: context || undefined, list: list.map((t) => t.uri), deviceId })));
    void this.loadQueue();
  }

  control(action: string, value?: unknown): Promise<void> {
    if (action === 'play') { this.hub.pauseOthers('spotify'); void this.hub.unlockSpotify(); }
    return this.run(action, () => firstValueFrom(this.http.post(`${luckyBase()}/spotify/control`, { action, value })));
  }

  async togglePlay(): Promise<void> {
    const playing = this.status?.playing;
    if (!playing && this.hub.spotifyReady) {
      // nada tocando: começa pelas curtidas/recentes aqui no LUCKY
      const first = this.liked[0] ?? this.recent[0];
      if (first) return this.play(first.uri, '', this.liked.length ? this.liked : this.recent);
    }
    return this.control(playing?.isPlaying ? 'pause' : 'play');
  }

  cycleRepeat(): Promise<void> {
    const next = { off: 'context', context: 'track', track: 'off' } as const;
    return this.control('repeat', next[this.status?.playing?.repeat ?? 'off']);
  }

  transfer(id: string): Promise<void> {
    this.showDevices = false;
    return this.control('transfer', id);
  }

  playHere(): Promise<void> {
    void this.hub.unlockSpotify();
    return this.transfer(this.hub.spotifyDeviceId);
  }

  onVolume(value: number): void {
    this.volume = value;
    clearTimeout(this.volumeTimer);
    this.volumeTimer = setTimeout(() => { this.volumeTimer = undefined; void this.control('volume', value); }, 300);
  }

  onSeekInput(value: number): void { this.seeking = value; }

  onSeekDone(value: number): void {
    const duration = this.status?.playing?.duration ?? 0;
    this.seeking = null;
    if (this.status?.playing) { this.status.playing.progress = Math.round((value / 1000) * duration); this.fetchedAt = Date.now(); }
    void this.control('seek', Math.round((value / 1000) * duration));
  }

  // ---------- configuração ----------
  async saveClientId(): Promise<void> {
    await this.run('setup', () => firstValueFrom(this.http.post(`${luckyBase()}/spotify/setup`, { clientId: this.clientId.trim() })), 'Client ID salvo. Agora toque em Conectar.');
  }

  /**
   * Login do Spotify numa janelinha por cima do LUCKY (o Spotify não deixa abrir dentro de iframe).
   * O app nunca sai da tela: a janela fecha sozinha e o LUCKY atualiza.
   */
  async connect(): Promise<void> {
    this.busy = 'connect';
    this.error = '';
    // abre já no clique (senão o navegador bloqueia a janela)
    const popup = this.openPopup('about:blank', 'lucky-spotify-login');
    try {
      const { url } = await firstValueFrom(this.http.get<{ url: string }>(`${luckyBase()}/spotify/login`));
      if (!popup) { window.location.href = url; return; } // janela bloqueada: usa o jeito antigo
      popup.location.href = url;
      this.waitPopup(popup);
    } catch (error) {
      popup?.close();
      this.error = this.msg(error);
      this.busy = '';
      this.cd.detectChanges();
    }
  }

  /** Abre páginas do Spotify (login e painel de desenvolvedor) numa janela por cima do app. */
  openPopup(url: string, name = 'lucky-spotify'): Window | null {
    const w = Math.min(520, window.screen.availWidth);
    const h = Math.min(760, window.screen.availHeight);
    const left = Math.max(0, (window.screen.availWidth - w) / 2);
    const top = Math.max(0, (window.screen.availHeight - h) / 2);
    return window.open(url, name, `popup=yes,width=${w},height=${h},left=${left},top=${top}`);
  }

  openDashboard(event: Event): void {
    if (this.openPopup('https://developer.spotify.com/dashboard', 'lucky-spotify-dev')) event.preventDefault();
  }

  private popupCleanup?: () => void;

  private waitPopup(popup: Window): void {
    this.popupCleanup?.();
    const finish = (ok?: boolean) => {
      this.popupCleanup?.();
      this.busy = '';
      if (ok) this.notice = 'Spotify conectado!';
      void this.refresh();
    };
    const onMessage = (e: MessageEvent) => {
      if (e.source === popup && (e.data as { type?: string })?.type === 'lucky-spotify') finish(!!(e.data as { ok?: boolean }).ok);
    };
    const timer = setInterval(() => { if (popup.closed) finish(); }, 700);
    window.addEventListener('message', onMessage);
    this.popupCleanup = () => { clearInterval(timer); window.removeEventListener('message', onMessage); this.popupCleanup = undefined; };
    this.cd.detectChanges();
  }

  async disconnect(): Promise<void> {
    await this.run('disconnect', () => firstValueFrom(this.http.post(`${luckyBase()}/spotify/disconnect`, {})), 'Spotify desconectado.');
    this.libraryLoaded = false;
  }

  copyRedirect(): void {
    void navigator.clipboard?.writeText(this.redirectUri).then(() => { this.notice = 'Endereço copiado.'; this.cd.detectChanges(); });
  }

  // ---------- ajudantes de tela ----------
  get elapsed(): number {
    const p = this.status?.playing;
    if (!p) return 0;
    if (this.seeking !== null) return (this.seeking / 1000) * p.duration;
    return Math.min(p.duration, p.progress + (p.isPlaying ? Date.now() - this.fetchedAt : 0));
  }

  get seekValue(): number {
    const p = this.status?.playing;
    if (this.seeking !== null) return this.seeking;
    return p?.duration ? Math.round((this.elapsed / p.duration) * 1000) : 0;
  }

  get greeting(): string {
    const h = new Date().getHours();
    return h < 12 ? 'Bom dia' : h < 18 ? 'Boa tarde' : 'Boa noite';
  }

  /** O próprio LUCKY é o aparelho tocando agora. */
  get localActive(): boolean {
    return !!this.status?.devices?.some((d) => d.id === this.hub.spotifyDeviceId && d.active);
  }

  isCurrent(uri: string): boolean { return this.status?.playing?.uri === uri; }

  time(ms: number): string {
    const s = Math.max(0, Math.floor(ms / 1000));
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  }

  deviceIcon(type: string): string {
    const t = (type || '').toLowerCase();
    if (t === 'smartphone') return 'phone-portrait-outline';
    if (t === 'computer') return 'laptop-outline';
    if (t === 'tv' || t === 'castvideo') return 'tv-outline';
    if (t === 'speaker' || t === 'castaudio' || t === 'avr') return 'volume-high-outline';
    return 'hardware-chip-outline';
  }

  private async run(kind: string, task: () => Promise<unknown>, done = ''): Promise<void> {
    this.busy = kind;
    this.error = '';
    this.cd.detectChanges();
    try {
      await task();
      if (done) this.notice = done;
      setTimeout(() => void this.refresh(true), 500);
    } catch (error) { this.error = this.msg(error); }
    finally { this.busy = ''; this.cd.detectChanges(); }
  }

  private msg(error: unknown): string {
    const e = error as { error?: { error?: string }; status?: number };
    if (e?.error?.error) return e.error.error;
    if (e?.status === 0) return 'Sem conexão com o servidor do LUCKY.';
    return 'Algo deu errado. Tente de novo.';
  }
}
