import { HttpClient } from '@angular/common/http';
import { ChangeDetectorRef, Component, ElementRef, OnDestroy, OnInit, ViewChild, inject } from '@angular/core';
import { DomSanitizer, SafeResourceUrl } from '@angular/platform-browser';
import { firstValueFrom } from 'rxjs';
import { luckyBase } from './bridge-config';
import { AuthService } from './auth.service';
import { MediaHubService } from './media-hub.service';

export interface Video { id: string; title: string; channel: string; image: string; published?: string; live?: boolean; duration?: number; views?: number }

const HISTORY_KEY = 'lucky.youtube.history';

/** YouTube dentro do LUCKY: em alta, busca, player oficial embutido, fila e histórico. */
@Component({
  selector: 'app-apps-youtube',
  templateUrl: 'apps-youtube.component.html',
  styleUrls: ['apps-youtube.component.scss'],
  standalone: false,
})
export class AppsYoutubeComponent implements OnInit, OnDestroy {
  private readonly http = inject(HttpClient);
  private readonly cd = inject(ChangeDetectorRef);
  private readonly sanitizer = inject(DomSanitizer);
  readonly auth = inject(AuthService);
  readonly hub = inject(MediaHubService);

  readonly categories = [
    { id: '', label: 'Em alta' }, { id: '10', label: 'Música' }, { id: '20', label: 'Games' }, { id: '17', label: 'Esportes' },
    { id: '25', label: 'Notícias' }, { id: '23', label: 'Comédia' }, { id: '24', label: 'Entretenimento' }, { id: '1', label: 'Filmes e animação' }, { id: '28', label: 'Ciência e tecnologia' },
  ];

  configured: boolean | null = null;
  apiKey = '';
  query = '';
  category = '';
  videos: Video[] = [];
  next = '';
  lastQuery = '';
  loading = false;
  error = '';
  notice = '';
  busy = '';
  current: Video | null = null;
  playerUrl: SafeResourceUrl | null = null;
  theater = false;
  history: Video[] = this.read<Video[]>(HISTORY_KEY, []);

  // ---------- controles próprios (falam com o player oficial pela API do YouTube) ----------
  @ViewChild('ytFrame') frame?: ElementRef<HTMLIFrameElement>;
  ytState = -1; // -1 sem iniciar, 0 fim, 1 tocando, 2 pausado, 3 carregando
  ytTime = 0;
  ytDuration = 0;
  ytVolume = 100;
  ytMuted = false;
  seekingTo: number | null = null;
  autoNext = this.read<boolean>('lucky.youtube.autonext', true);
  private lastPaint = 0;

  private readonly onMessage = (event: MessageEvent) => {
    if (!/^https:\/\/www\.youtube(-nocookie)?\.com$/.test(event.origin)) return;
    if (event.source !== this.frame?.nativeElement.contentWindow) return;
    let data: { event?: string; info?: unknown };
    try { data = typeof event.data === 'string' ? JSON.parse(event.data) : event.data; } catch { return; }
    if (data?.event === 'onStateChange' && typeof data.info === 'number') this.applyState(data.info);
    if (data?.event === 'infoDelivery' && data.info && typeof data.info === 'object') {
      const info = data.info as { currentTime?: number; duration?: number; playerState?: number; volume?: number; muted?: boolean };
      if (typeof info.currentTime === 'number') this.ytTime = info.currentTime;
      if (typeof info.duration === 'number' && info.duration > 0) this.ytDuration = info.duration;
      if (typeof info.volume === 'number') this.ytVolume = info.volume;
      if (typeof info.muted === 'boolean') this.ytMuted = info.muted;
      if (typeof info.playerState === 'number') this.applyState(info.playerState);
    }
    const now = performance.now();
    if (now - this.lastPaint > 250) { this.lastPaint = now; this.cd.detectChanges(); }
  };

  private applyState(state: number): void {
    const was = this.ytState;
    this.ytState = state;
    if (state === 1) this.hub.pauseOthers('youtube');
    if (state === 0 && was !== 0 && this.autoNext) setTimeout(() => this.playNext(), 600);
    this.cd.detectChanges();
  }

  /** O player carregou: pede para receber o tempo/estado (protocolo da API de iframe do YouTube). */
  onFrameLoad(): void {
    this.post({ event: 'listening', id: 'lucky', channel: 'widget' });
    // o player às vezes só responde depois de pronto
    setTimeout(() => this.post({ event: 'listening', id: 'lucky', channel: 'widget' }), 1200);
  }

  private post(message: unknown): void {
    this.frame?.nativeElement.contentWindow?.postMessage(JSON.stringify(message), '*');
  }

  private command(func: string, args: unknown[] = []): void {
    this.post({ event: 'command', func, args, id: 'lucky', channel: 'widget' });
  }

  get ytPlaying(): boolean { return this.ytState === 1 || this.ytState === 3; }

  togglePlay(): void {
    if (this.ytPlaying) { this.command('pauseVideo'); this.ytState = 2; }
    else { this.hub.pauseOthers('youtube'); this.command('playVideo'); this.ytState = 1; }
  }

  seekBy(seconds: number): void {
    const t = Math.max(0, Math.min(this.ytDuration || Infinity, this.ytTime + seconds));
    this.command('seekTo', [t, true]);
    this.ytTime = t;
  }

  seekPreview(value: number): void { this.seekingTo = value; }

  seekCommit(value: number): void {
    const t = (value / 1000) * this.ytDuration;
    this.command('seekTo', [t, true]);
    this.ytTime = t;
    this.seekingTo = null;
  }

  get seekValue(): number {
    if (this.seekingTo !== null) return this.seekingTo;
    return this.ytDuration ? Math.round((this.ytTime / this.ytDuration) * 1000) : 0;
  }

  get timeLabel(): string {
    const t = this.seekingTo !== null ? (this.seekingTo / 1000) * this.ytDuration : this.ytTime;
    return this.duration(Math.floor(t)) || '0:00';
  }

  get durationLabel(): string { return this.duration(Math.floor(this.ytDuration)) || '--:--'; }

  setVolume(value: number): void {
    this.ytVolume = value;
    this.command('setVolume', [value]);
    if (value > 0 && this.ytMuted) { this.command('unMute'); this.ytMuted = false; }
  }

  toggleMute(): void {
    this.command(this.ytMuted ? 'unMute' : 'mute');
    this.ytMuted = !this.ytMuted;
  }

  toggleAutoNext(): void {
    this.autoNext = !this.autoNext;
    this.write('lucky.youtube.autonext', this.autoNext);
  }

  playPrevious(): void {
    if (this.ytTime > 5) { this.command('seekTo', [0, true]); this.ytTime = 0; return; }
    const list = this.videos.length ? this.videos : this.history;
    const i = list.findIndex((v) => v.id === this.current?.id);
    const prev = i > 0 ? list[i - 1] : null;
    if (prev) this.play(prev); else { this.command('seekTo', [0, true]); this.ytTime = 0; }
  }

  @ViewChild('playerBox') playerBox?: ElementRef<HTMLElement>;
  readonly isTouch = typeof window !== 'undefined' && window.matchMedia('(hover: none)').matches;
  captions = false;
  speed = 1;
  private readonly speeds = [1, 1.25, 1.5, 2, 0.75];

  /** Tela cheia do player inteiro (vídeo + controles do LUCKY). */
  fullscreen(): void {
    if (document.fullscreenElement) { void document.exitFullscreen().catch(() => undefined); return; }
    const box = this.playerBox?.nativeElement ?? this.frame?.nativeElement;
    void box?.requestFullscreen?.().catch(() => undefined);
  }

  toggleCaptions(): void {
    this.captions = !this.captions;
    if (this.captions) { this.command('loadModule', ['captions']); this.command('setOption', ['captions', 'track', { languageCode: 'pt' }]); }
    else this.command('unloadModule', ['captions']);
  }

  cycleSpeed(): void {
    this.speed = this.speeds[(this.speeds.indexOf(this.speed) + 1) % this.speeds.length];
    this.command('setPlaybackRate', [this.speed]);
  }

  ngOnInit(): void {
    this.hub.stopYoutube = () => this.closePlayer();
    // comandos de voz do LUCKY ("pausa", "próximo", "volume 50"…) quando há vídeo aberto
    this.hub.youtubeControl = (action) => {
      if (action === 'pause') { if (this.ytPlaying) this.togglePlay(); }
      else if (action === 'play') { if (!this.ytPlaying) this.togglePlay(); }
      else if (action === 'next') this.playNext();
      else this.playPrevious();
      this.cd.detectChanges();
    };
    this.hub.youtubeSearch = (query) => { this.query = query; void this.search(true); };
    this.hub.youtubeVolume = (value, delta) => {
      const v = Math.max(0, Math.min(100, value ?? (this.ytVolume + (delta ?? 0))));
      this.setVolume(v);
      this.cd.detectChanges();
      return v;
    };
    window.addEventListener('message', this.onMessage);
    void this.init();
  }

  ngOnDestroy(): void {
    window.removeEventListener('message', this.onMessage);
    this.hub.youtubePlaying = false;
    this.hub.stopYoutube = undefined;
    this.hub.youtubeControl = undefined;
    this.hub.youtubeVolume = undefined;
    this.hub.youtubeSearch = undefined;
  }

  private async init(): Promise<void> {
    try { this.configured = (await firstValueFrom(this.http.get<{ configured: boolean }>(`${luckyBase()}/youtube/status`))).configured; }
    catch { this.configured = false; }
    const pending = this.hub.youtubeQuery;
    this.hub.youtubeQuery = '';
    if (pending) { this.query = pending; await this.search(true); }
    else if (this.configured) await this.loadTrending('');
    this.cd.detectChanges();
  }

  async loadTrending(category: string): Promise<void> {
    this.category = category;
    this.lastQuery = '';
    this.next = '';
    await this.load(() => firstValueFrom(this.http.get<{ items: Video[] }>(`${luckyBase()}/youtube/trending`, { params: category ? { cat: category } : {} })), false);
  }

  /** Busca; se o texto for um link do YouTube, toca direto (funciona sem chave). */
  async search(autoplay = false): Promise<void> {
    const q = this.query.trim();
    if (!q) return;
    const linkId = this.idFromLink(q);
    if (linkId) { this.play({ id: linkId, title: 'Vídeo do YouTube', channel: '', image: `https://i.ytimg.com/vi/${linkId}/mqdefault.jpg` }); this.query = ''; return; }
    if (!this.configured) { this.error = 'Para buscar, configure a chave do YouTube abaixo. Enquanto isso, cole um link do YouTube.'; return; }
    this.lastQuery = q;
    this.category = 'search';
    await this.load(() => firstValueFrom(this.http.get<{ items: Video[]; next: string }>(`${luckyBase()}/youtube/search`, { params: { q } })), false);
    if (autoplay && this.videos[0]) this.play(this.videos[0]);
  }

  async more(): Promise<void> {
    if (!this.next || !this.lastQuery) return;
    await this.load(() => firstValueFrom(this.http.get<{ items: Video[]; next: string }>(`${luckyBase()}/youtube/search`, { params: { q: this.lastQuery, page: this.next } })), true);
  }

  private async load(task: () => Promise<{ items: Video[]; next?: string }>, append: boolean): Promise<void> {
    this.loading = true;
    this.error = '';
    this.cd.detectChanges();
    try {
      const r = await task();
      this.videos = append ? [...this.videos, ...r.items] : r.items;
      this.next = r.next || '';
    } catch (error) { this.error = this.msg(error); }
    this.loading = false;
    this.cd.detectChanges();
  }

  play(video: Video): void {
    if (!/^[\w-]{11}$/.test(video.id)) return;
    this.hub.pauseOthers('youtube');
    this.current = video;
    // youtube-nocookie: player oficial sem cookies de rastreio até tocar
    // enablejsapi: deixa os botões do LUCKY (pausar, avançar, volume…) controlarem o player
    this.ytState = 3; this.ytTime = 0; this.ytDuration = video.duration || 0; this.speed = 1; this.captions = false;
    this.playerUrl = this.sanitizer.bypassSecurityTrustResourceUrl(`https://www.youtube-nocookie.com/embed/${video.id}?autoplay=1&rel=0&modestbranding=1&playsinline=1&controls=0&iv_load_policy=3&cc_lang_pref=pt&enablejsapi=1&origin=${encodeURIComponent(location.origin)}`);
    this.hub.youtubePlaying = true;
    this.history = [video, ...this.history.filter((v) => v.id !== video.id)].slice(0, 20);
    this.write(HISTORY_KEY, this.history);
    this.cd.detectChanges();
    // volta a lista para o topo: player inteiro (com os controles) fica visível
    document.querySelector('.yt .body')?.scrollTo({ top: 0, behavior: 'smooth' });
  }

  closePlayer(): void {
    this.current = null;
    this.playerUrl = null;
    this.hub.youtubePlaying = false;
    this.cd.detectChanges();
  }

  /** Próximo da lista (botão "próximo"). */
  playNext(): void {
    const list = this.videos.length ? this.videos : this.history;
    const i = list.findIndex((v) => v.id === this.current?.id);
    const next = list[i + 1] ?? list[0];
    if (next) this.play(next);
  }

  get upNext(): Video[] {
    const list = this.videos.length ? this.videos : this.history;
    const i = list.findIndex((v) => v.id === this.current?.id);
    return (i >= 0 ? [...list.slice(i + 1), ...list.slice(0, i)] : list).slice(0, 12);
  }

  clearHistory(): void {
    this.history = [];
    this.write(HISTORY_KEY, []);
  }

  async saveKey(): Promise<void> {
    this.busy = 'key';
    this.error = '';
    try {
      await firstValueFrom(this.http.post(`${luckyBase()}/youtube/setup`, { key: this.apiKey.trim() }));
      this.configured = true;
      this.apiKey = '';
      this.notice = 'Chave salva! A busca do YouTube já funciona.';
      await this.loadTrending('');
    } catch (error) { this.error = this.msg(error); }
    this.busy = '';
    this.cd.detectChanges();
  }

  idFromLink(text: string): string {
    const m = /(?:youtu\.be\/|youtube(?:-nocookie)?\.com\/(?:watch\?(?:.*&)?v=|embed\/|shorts\/|live\/))([\w-]{11})/.exec(text);
    return m?.[1] ?? '';
  }

  duration(s?: number): string {
    if (!s) return '';
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const sec = String(s % 60).padStart(2, '0');
    return h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
  }

  views(n?: number): string {
    if (!n) return '';
    if (n >= 1e9) return `${(n / 1e9).toFixed(1).replace('.', ',')} bi de visualizações`;
    if (n >= 1e6) return `${(n / 1e6).toFixed(1).replace('.', ',')} mi de visualizações`;
    if (n >= 1e3) return `${Math.round(n / 1e3)} mil visualizações`;
    return `${n} visualizações`;
  }

  ago(iso?: string): string {
    if (!iso) return '';
    const days = Math.floor((Date.now() - Date.parse(iso)) / 86400000);
    if (!Number.isFinite(days) || days < 0) return '';
    if (days < 1) return 'hoje';
    if (days < 30) return `há ${days} dia${days > 1 ? 's' : ''}`;
    if (days < 365) { const m = Math.floor(days / 30); return `há ${m} ${m > 1 ? 'meses' : 'mês'}`; }
    const y = Math.floor(days / 365);
    return `há ${y} ano${y > 1 ? 's' : ''}`;
  }

  private msg(error: unknown): string {
    const e = error as { error?: { error?: string }; status?: number };
    if (e?.error?.error) return e.error.error;
    if (e?.status === 0) return 'Sem conexão com o servidor do LUCKY.';
    return 'Algo deu errado. Tente de novo.';
  }

  private read<T>(key: string, fallback: T): T {
    try { return JSON.parse(localStorage.getItem(key) || 'null') ?? fallback; } catch { return fallback; }
  }

  private write(key: string, value: unknown): void {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* sem armazenamento */ }
  }
}
