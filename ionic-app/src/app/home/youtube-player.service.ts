import { Injectable, NgZone, inject } from '@angular/core';
import { MediaHubService } from './media-hub.service';

export interface Video { id: string; title: string; channel: string; image: string; published?: string; live?: boolean; duration?: number; views?: number }

const HISTORY_KEY = 'lucky.youtube.history';
const SESSION_KEY = 'lucky.youtube.session';

/**
 * Player do YouTube do LUCKY, fora das telas: o vídeo continua tocando ao trocar de tela.
 * O iframe fica no "dock" global (rodapé); a tela do YouTube só reserva o espaço (slot) onde ele aparece.
 * Fala com o player oficial pela API de iframe do YouTube (postMessage).
 */
@Injectable({ providedIn: 'root' })
export class YoutubePlayerService {
  private readonly zone = inject(NgZone);
  private readonly hub = inject(MediaHubService);

  current: Video | null = null;
  /** URL do embed (o dock transforma em SafeResourceUrl). */
  embedUrl = '';
  /** Lista de onde o vídeo veio (para próximo/anterior). */
  list: Video[] = [];
  history: Video[] = this.read<Video[]>(HISTORY_KEY, []);

  state = -1; // -1 sem iniciar, 0 fim, 1 tocando, 2 pausado, 3 carregando
  time = 0;
  duration = 0;
  /** Volume e "sem som" ficam guardados: cada vídeo novo abre um player novo (que começaria em 100%). */
  volume = this.read<number>('lucky.youtube.volume', 100);
  muted = this.read<boolean>('lucky.youtube.muted', false);
  /** Vídeo novo: até aplicar o volume guardado, ignora o volume que o player informa. */
  private applyUntil = 0;
  autoNext = this.read<boolean>('lucky.youtube.autonext', true);
  captions = false;
  speed = 1;
  theater = false;
  private readonly speeds = [1, 1.25, 1.5, 2, 0.75];

  /** Iframe (registrado pelo dock) e o espaço reservado na tela do YouTube (quando ela está aberta). */
  frame: HTMLIFrameElement | null = null;
  box: HTMLElement | null = null;
  slot: HTMLElement | null = null;

  constructor() {
    window.addEventListener('message', this.onMessage);
    this.hub.stopYoutube = () => this.pause();
    this.restore();
  }

  /** Página recarregada: volta o último vídeo de onde parou (tocando, se estava tocando). */
  private restore(): void {
    const saved = this.read<{ video: Video; list: Video[]; time: number; playing: boolean } | null>(SESSION_KEY, null);
    if (!saved?.video || !/^[\w-]{11}$/.test(saved.video.id)) return;
    this.current = saved.video;
    this.list = saved.list ?? [];
    this.time = saved.time || 0;
    this.duration = saved.video.duration || 0;
    this.state = 2;
    this.embedUrl = this.urlFor(saved.video.id, saved.playing, Math.floor(this.time));
    this.hub.youtubeLoaded = true;
    if (saved.playing) this.hub.lastSource = 'youtube';
    this.registerVoice();
    if (saved.playing) {
      // navegador bloqueou o som automático: continua no 1º toque na tela (e não esquece que estava tocando)
      this.resuming = true;
      this.hub.onFirstGesture(() => setTimeout(() => {
        // só se ainda não começou sozinho (o 1º toque pode ser você pausando)
        if (this.resuming && this.current?.id === saved.video.id && !this.playing) this.hub.youtubeControl?.('play');
        setTimeout(() => { this.resuming = false; }, 3000);
      }, 150));
    }
  }

  private resuming = false;

  private savedAt = 0;
  /** Guarda o vídeo atual (para voltar nele se a página recarregar). */
  private saveSession(force = false): void {
    if (!force && Date.now() - this.savedAt < 4000) return;
    this.savedAt = Date.now();
    if (!this.current) { try { localStorage.removeItem(SESSION_KEY); } catch { /* ok */ } return; }
    this.write(SESSION_KEY, { video: this.current, list: this.list.slice(0, 30), time: Math.floor(this.time), playing: this.playing || this.resuming });
  }

  private urlFor(id: string, autoplay: boolean, start = 0): string {
    // youtube-nocookie: player oficial sem cookies de rastreio até tocar; enablejsapi: controles do LUCKY
    const from = start > 3 ? `&start=${start}` : '';
    return `https://www.youtube-nocookie.com/embed/${id}?autoplay=${autoplay ? 1 : 0}${from}&rel=0&modestbranding=1&playsinline=1&controls=0&iv_load_policy=3&cc_lang_pref=pt&enablejsapi=1&origin=${encodeURIComponent(location.origin)}`;
  }

  get playing(): boolean { return this.state === 1 || this.state === 3; }
  /** O vídeo já começou alguma vez (no celular o 1º play tem que ser um toque no próprio vídeo). */
  started = false;

  private readonly onMessage = (event: MessageEvent) => {
    if (!/^https:\/\/www\.youtube(-nocookie)?\.com$/.test(event.origin)) return;
    if (!this.frame || event.source !== this.frame.contentWindow) return;
    let data: { event?: string; info?: unknown };
    try { data = typeof event.data === 'string' ? JSON.parse(event.data) : event.data; } catch { return; }
    if (data?.event === 'onStateChange' && typeof data.info === 'number') this.applyState(data.info);
    if (data?.event === 'infoDelivery' && data.info && typeof data.info === 'object') {
      const info = data.info as { currentTime?: number; duration?: number; playerState?: number; volume?: number; muted?: boolean };
      if (typeof info.currentTime === 'number') { this.time = info.currentTime; this.saveSession(); }
      if (typeof info.duration === 'number' && info.duration > 0) this.duration = info.duration;
      if (Date.now() < this.applyUntil) {
        // player recém-aberto: se ele está diferente do guardado, corrige
        if ((typeof info.volume === 'number' && Math.abs(info.volume - this.volume) > 1) || (typeof info.muted === 'boolean' && info.muted !== this.muted)) this.applySavedVolume();
      } else {
        if (typeof info.volume === 'number' && info.volume !== this.volume) { this.volume = info.volume; this.write('lucky.youtube.volume', this.volume); }
        if (typeof info.muted === 'boolean' && info.muted !== this.muted) { this.muted = info.muted; this.write('lucky.youtube.muted', this.muted); }
      }
      if (typeof info.playerState === 'number') this.applyState(info.playerState);
    }
    this.hub.tick();
  };

  private applyState(state: number): void {
    const was = this.state;
    this.state = state;
    this.hub.youtubePlaying = this.playing;
    if (state === 1) { this.started = true; this.resuming = false; }
    if (state !== was) this.saveSession(true);
    if (state === 1 && was !== 1) this.hub.pauseOthers('youtube');
    if (state === 0 && was !== 0 && this.autoNext) setTimeout(() => this.zone.run(() => this.next()), 600);
    this.hub.tick(true);
  }

  /** O iframe carregou: pede para receber tempo/estado. */
  onFrameLoad(): void {
    this.applyUntil = Date.now() + 6000;
    this.post({ event: 'listening', id: 'lucky', channel: 'widget' });
    this.applySavedVolume();
    for (const ms of [400, 1200, 2500]) setTimeout(() => { this.post({ event: 'listening', id: 'lucky', channel: 'widget' }); this.applySavedVolume(); }, ms);
  }

  private applySavedVolume(): void {
    this.command('setVolume', [this.volume]);
    this.command(this.muted ? 'mute' : 'unMute');
  }

  private post(message: unknown): void {
    this.frame?.contentWindow?.postMessage(JSON.stringify(message), '*');
  }

  private command(func: string, args: unknown[] = []): void {
    this.post({ event: 'command', func, args, id: 'lucky', channel: 'widget' });
  }

  play(video: Video, list?: Video[]): void {
    if (!/^[\w-]{11}$/.test(video.id)) return;
    this.hub.pauseOthers('youtube');
    if (list?.length) this.list = list;
    this.current = video;
    this.started = false;
    this.state = 3; this.time = 0; this.duration = video.duration || 0; this.speed = 1; this.captions = false;
    this.embedUrl = this.urlFor(video.id, true);
    this.hub.youtubePlaying = true;
    this.hub.youtubeLoaded = true;
    this.history = [video, ...this.history.filter((v) => v.id !== video.id)].slice(0, 20);
    this.write(HISTORY_KEY, this.history);
    this.registerVoice();
    this.saveSession(true);
    this.hub.tick(true);
  }

  togglePlay(): void {
    if (this.playing) this.pause();
    else this.resume();
  }

  pause(): void {
    if (!this.current) return;
    this.command('pauseVideo');
    this.state = 2;
    this.hub.youtubePlaying = false;
    this.hub.tick(true);
  }

  resume(): void {
    if (!this.current) return;
    this.hub.pauseOthers('youtube');
    this.command('playVideo');
    this.state = 1;
    this.hub.youtubePlaying = true;
    this.hub.tick(true);
  }

  seekTo(seconds: number): void {
    const t = Math.max(0, Math.min(this.duration || Infinity, seconds));
    this.command('seekTo', [t, true]);
    this.time = t;
  }

  seekBy(seconds: number): void { this.seekTo(this.time + seconds); }

  setVolume(value: number): void {
    this.volume = Math.max(0, Math.min(100, Math.round(value)));
    this.command('setVolume', [this.volume]);
    if (this.volume > 0 && this.muted) { this.command('unMute'); this.muted = false; }
    this.applyUntil = 0;
    this.write('lucky.youtube.volume', this.volume);
    this.write('lucky.youtube.muted', this.muted);
    this.hub.tick(true);
  }

  toggleMute(): void {
    this.command(this.muted ? 'unMute' : 'mute');
    this.muted = !this.muted;
    this.applyUntil = 0;
    this.write('lucky.youtube.muted', this.muted);
    this.hub.tick(true);
  }

  toggleAutoNext(): void {
    this.autoNext = !this.autoNext;
    this.write('lucky.youtube.autonext', this.autoNext);
    this.hub.tick(true);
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

  private get queue(): Video[] { return this.list.length ? this.list : this.history; }

  next(): void {
    const list = this.queue;
    const i = list.findIndex((v) => v.id === this.current?.id);
    const next = list[i + 1] ?? list[0];
    if (next) this.play(next);
  }

  previous(): void {
    if (this.time > 5) { this.seekTo(0); return; }
    const list = this.queue;
    const i = list.findIndex((v) => v.id === this.current?.id);
    const prev = i > 0 ? list[i - 1] : null;
    if (prev) this.play(prev); else this.seekTo(0);
  }

  get upNext(): Video[] {
    const list = this.queue;
    const i = list.findIndex((v) => v.id === this.current?.id);
    return (i >= 0 ? [...list.slice(i + 1), ...list.slice(0, i)] : list).slice(0, 12);
  }

  close(): void {
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
    this.current = null;
    this.embedUrl = '';
    this.state = -1;
    this.theater = false;
    this.hub.youtubePlaying = false;
    this.hub.youtubeLoaded = false;
    this.hub.youtubeControl = undefined;
    this.hub.youtubeVolume = undefined;
    this.saveSession(true);
    if (this.hub.lastSource === 'youtube') this.hub.lastSource = null;
    this.hub.tick(true);
  }

  /** Tela cheia do player (vídeo + controles do LUCKY). */
  fullscreen(): void {
    if (document.fullscreenElement) { void document.exitFullscreen().catch(() => undefined); return; }
    void (this.box ?? this.frame)?.requestFullscreen?.().catch(() => undefined);
  }

  clearHistory(): void {
    this.history = [];
    this.write(HISTORY_KEY, []);
  }

  /** Comandos de voz ("pausa", "próximo", "volume 50") valem em qualquer tela enquanto há vídeo. */
  private registerVoice(): void {
    this.hub.youtubeControl = (action) => this.zone.run(() => {
      if (action === 'pause') this.pause();
      else if (action === 'play') this.resume();
      else if (action === 'next') this.next();
      else this.previous();
    });
    this.hub.youtubeVolume = (value, delta) => {
      const v = Math.max(0, Math.min(100, value ?? (this.volume + (delta ?? 0))));
      this.zone.run(() => this.setVolume(v));
      return v;
    };
  }

  private read<T>(key: string, fallback: T): T {
    try { return JSON.parse(localStorage.getItem(key) || 'null') ?? fallback; } catch { return fallback; }
  }

  private write(key: string, value: unknown): void {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* sem armazenamento */ }
  }
}
