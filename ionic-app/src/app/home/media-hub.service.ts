import { HttpClient } from '@angular/common/http';
import { Injectable, NgZone, inject } from '@angular/core';
import { BehaviorSubject, firstValueFrom } from 'rxjs';
import { luckyBase } from './bridge-config';

export interface RadioStation {
  id: string;
  name: string;
  url: string;
  image: string;
  tags: string;
  city: string;
  codec: string;
  bitrate: number;
}

/** Aba aberta na tela Aplicativos (o LUCKY pode trocar por voz). */
export type AppsTab = 'spotify' | 'youtube' | 'mapas' | 'radios' | 'clima' | 'noticias' | 'pc';

interface SpotifyPlayerLike {
  connect(): Promise<boolean>;
  disconnect(): void;
  addListener(event: string, cb: (data: unknown) => void): void;
  pause(): Promise<void>;
  resume(): Promise<void>;
  togglePlay(): Promise<void>;
  setVolume(v: number): Promise<void>;
  activateElement?(): Promise<void>;
}

const RADIO_SERVERS = ['https://de1.api.radio-browser.info', 'https://fi1.api.radio-browser.info', 'https://de2.api.radio-browser.info'];
const FAV_KEY = 'lucky.radio.favorites';
const VOL_KEY = 'lucky.radio.volume';
const RESUME_KEY = 'lucky.media.resume';

/**
 * Mídia do LUCKY que continua tocando ao trocar de tela: rádio (áudio do navegador) e o
 * player do Spotify dentro do app (Web Playback SDK). Quando um começa, os outros param.
 */
@Injectable({ providedIn: 'root' })
export class MediaHubService {
  private readonly http = inject(HttpClient);
  private readonly zone = inject(NgZone);

  /** Avisa as telas que algo mudou (para redesenhar). */
  readonly changed$ = new BehaviorSubject<number>(0);
  private bump(): void { this.saveResume(); this.zone.run(() => this.changed$.next(this.changed$.value + 1)); }

  // ---------- Continuar tocando depois de atualizar a página ----------
  private resumeSnap = '';
  private leaving = false;
  /** Guarda o que está tocando agora (rádio ou Spotify neste aparelho). O YouTube guarda a própria sessão. */
  private saveResume(): void {
    if (this.leaving) return;
    const spotifyHere = !!this.spotifyLocal && !this.spotifyLocal.paused;
    // restaurando (navegador ainda não deixou tocar): não apaga o que estava guardado
    if (this.holdSave) {
      if (!(this.radioPlaying || spotifyHere || this.youtubePlaying)) return;
      this.holdSave = false;
    }
    const snap = this.radioPlaying || this.radioLoading ? { source: 'radio', station: this.station }
      : spotifyHere ? { source: 'spotify' }
        : this.youtubePlaying ? { source: 'youtube' } : { source: null };
    const text = JSON.stringify(snap);
    if (text === this.resumeSnap) return;
    this.resumeSnap = text;
    this.write(RESUME_KEY, { ...snap, at: Date.now() });
  }

  /** Ao abrir: se a rádio estava tocando, volta a tocar (se o navegador bloquear, volta no 1º toque na tela). */
  private restorePlaying(): void {
    const saved = this.read<{ source: string | null; station?: RadioStation | null; at: number } | null>(RESUME_KEY, null);
    if (typeof window !== 'undefined') window.addEventListener('pagehide', () => { this.leaving = true; });
    if (!saved || Date.now() - saved.at > 12 * 60 * 60 * 1000) return;
    if (saved.source === 'radio' || saved.source === 'spotify') {
      this.holdSave = true;
      // depois do 1º toque o usuário já está no controle: volta a guardar normalmente
      this.onFirstGesture(() => setTimeout(() => { this.holdSave = false; this.saveResume(); }, 3000));
    }
    if (saved.source === 'radio' && saved.station?.url) {
      const station = saved.station;
      this.station = station;
      this.lastSource = 'radio';
      setTimeout(() => void this.playRadio(station).then(() => { if (!this.radioPlaying && !this.radioLoading) this.onFirstGesture(() => { if (this.station?.id === station.id && !this.radioPlaying) void this.playRadio(station); }); }), 400);
    } else if (saved.source === 'spotify') {
      this.resumeSpotifyHere = true;
      this.lastSource = 'spotify';
      setTimeout(() => void this.startSpotifyPlayer(), 1500);
    }
  }

  private holdSave = false;

  /** Spotify tocava NESTE aparelho: quando o player "LUCKY" ficar pronto, a música volta para ele. */
  private resumeSpotifyHere = false;

  onFirstGesture(run: () => void): void {
    const once = () => { document.removeEventListener('pointerdown', once, true); document.removeEventListener('keydown', once, true); run(); };
    document.addEventListener('pointerdown', once, true);
    document.addEventListener('keydown', once, true);
  }
  private lastTick = 0;
  /** Avisa mudanças frequentes (tempo do vídeo) no máximo 4x por segundo; force = na hora. */
  tick(force = false): void {
    const now = performance.now();
    if (!force && now - this.lastTick < 250) return;
    this.lastTick = now;
    this.bump();
  }

  /** Rodapé "tocando agora" escondido pelo usuário (fica guardado). */
  dockHidden = this.read<boolean>('lucky.dock.hidden', false);
  toggleDock(): void { this.dockHidden = !this.dockHidden; this.write('lucky.dock.hidden', this.dockHidden); this.bump(); }
  /** Há vídeo carregado no player do YouTube. */
  youtubeLoaded = false;
  /** Tem algo no player (para mostrar o botão de mostrar/esconder). */
  get hasMedia(): boolean { return this.youtubeLoaded || !!this.station || !!this.spotifyNow; }

  /** Último player que começou a tocar (o rodapé e os comandos de voz usam). */
  private last: 'youtube' | 'radio' | 'spotify' | null = this.read<'youtube' | 'radio' | 'spotify' | null>('lucky.media.last', null);
  /** (fica guardado: ao recarregar a página o rodapé continua no último player usado) */
  get lastSource(): 'youtube' | 'radio' | 'spotify' | null { return this.last; }
  set lastSource(value: 'youtube' | 'radio' | 'spotify' | null) {
    if (value === this.last) return;
    this.last = value;
    this.write('lucky.media.last', value);
  }

  /** Quem recebe "pausa/próximo/volume" agora: o que está tocando; senão o último usado. */
  controlTarget(youtubeLoaded: boolean): 'youtube' | 'radio' | 'spotify' {
    if (this.youtubePlaying) return 'youtube';
    if (this.radioPlaying || this.radioLoading) return 'radio';
    if (this.spotifyNow?.isPlaying) return 'spotify';
    if (this.lastSource === 'youtube' && youtubeLoaded) return 'youtube';
    if (this.lastSource === 'radio' && this.station) return 'radio';
    return youtubeLoaded && this.lastSource !== 'spotify' ? 'youtube' : 'spotify';
  }

  // ---------- Navegação da tela Aplicativos ----------
  tab: AppsTab = 'spotify';
  /** pedido de voz "principais notícias": a tela de Notícias lê as manchetes quando carregar */
  newsSpeak = false;
  openTab(tab: AppsTab): void { this.tab = tab; this.bump(); }
  /** Pedido pendente para o YouTube (ex.: voz "toca no YouTube …" antes da tela abrir). */
  youtubeQuery = '';
  mapQuery = '';
  mapMode: 'd' | 'w' | 'r' | 'b' = 'd';
  /** Voz "rota até X": a tela de Mapas (quando aberta) traça na hora. */
  mapRoute?: (to: string, mode: 'd' | 'w' | 'r' | 'b', from?: string) => void;
  mapFrom = '';

  // ---------- Rádio ----------
  readonly audio: HTMLAudioElement | null = typeof Audio !== 'undefined' ? new Audio() : null;
  station: RadioStation | null = null;
  radioPlaying = false;
  radioLoading = false;
  radioError = '';
  radioVolume = Number(this.read(VOL_KEY, 80));
  favorites: RadioStation[] = this.read<RadioStation[]>(FAV_KEY, []);

  constructor() {
    const audio = this.audio;
    if (!audio) return;
    audio.preload = 'none';
    audio.volume = this.radioVolume / 100;
    audio.addEventListener('playing', () => { this.radioPlaying = true; this.radioLoading = false; this.radioError = ''; this.bump(); });
    audio.addEventListener('pause', () => { this.radioPlaying = false; this.bump(); });
    audio.addEventListener('waiting', () => { this.radioLoading = true; this.bump(); });
    audio.addEventListener('error', () => {
      if (!this.station) return;
      this.radioPlaying = false;
      this.radioLoading = false;
      this.radioError = 'Essa rádio não abriu agora. Tente outra.';
      this.bump();
    });
    this.restorePlaying();
  }

  private async radioApi<T>(path: string): Promise<T> {
    let last: unknown;
    for (const server of RADIO_SERVERS) {
      try {
        const response = await fetch(`${server}${path}`, { headers: { Accept: 'application/json' } });
        if (response.ok) return await response.json() as T;
      } catch (error) { last = error; }
    }
    throw last ?? new Error('Rádios fora do ar');
  }

  private toStation(raw: Record<string, unknown>): RadioStation | null {
    const url = String(raw['url_resolved'] || raw['url'] || '');
    // site é https: rádio só em http seria bloqueada pelo navegador; HLS não toca no Chrome
    if (!url.startsWith('https://') || Number(raw['hls']) === 1 || /\.m3u8(\?|$)/i.test(url)) return null;
    return {
      id: String(raw['stationuuid'] || url),
      name: String(raw['name'] || 'Rádio').trim().slice(0, 60),
      url,
      image: String(raw['favicon'] || '').startsWith('https://') ? String(raw['favicon']) : '',
      tags: String(raw['tags'] || '').split(',').slice(0, 3).join(' · '),
      city: String(raw['state'] || ''),
      codec: String(raw['codec'] || ''),
      bitrate: Number(raw['bitrate'] || 0),
    };
  }

  /** Mais ouvidas do Brasil, ou busca por nome/estilo. */
  async searchRadios(query = '', tag = ''): Promise<RadioStation[]> {
    const params = new URLSearchParams({ countrycode: 'BR', hidebroken: 'true', order: 'clickcount', reverse: 'true', limit: '80' });
    if (query.trim()) params.set('name', query.trim());
    if (tag) params.set('tag', tag);
    const list = await this.radioApi<Array<Record<string, unknown>>>(`/json/stations/search?${params}`);
    const seen = new Set<string>();
    return list.map((raw) => this.toStation(raw)).filter((s): s is RadioStation => !!s && !seen.has(s.name.toLowerCase()) && !!seen.add(s.name.toLowerCase())).slice(0, 48);
  }

  async playRadio(station: RadioStation): Promise<void> {
    const audio = this.audio;
    if (!audio) return;
    this.pauseOthers('radio');
    this.station = station;
    this.radioError = '';
    this.radioLoading = true;
    audio.src = station.url;
    this.bump();
    try { await audio.play(); } catch {
      this.radioLoading = false;
      this.radioError = 'Toque em play para começar (o navegador pediu um toque).';
      this.bump();
    }
  }

  /** Voz: "toca a rádio Jovem Pan". Devolve o nome da rádio ou null. */
  async playRadioByName(query: string): Promise<string | null> {
    const found = (await this.searchRadios(query))[0];
    if (!found) return null;
    await this.playRadio(found);
    return found.name;
  }

  toggleRadio(): void {
    const audio = this.audio;
    if (!audio || !this.station) return;
    if (this.radioPlaying || this.radioLoading) { audio.pause(); this.radioLoading = false; }
    else { this.pauseOthers('radio'); void this.playRadio(this.station); }
    this.bump();
  }

  stopRadio(): void {
    if (!this.audio) return;
    this.audio.pause();
    this.audio.removeAttribute('src');
    this.audio.load();
    this.station = null;
    this.radioPlaying = false;
    this.radioLoading = false;
    this.bump();
  }

  setRadioVolume(value: number): void {
    this.radioVolume = Math.max(0, Math.min(100, Math.round(value)));
    if (this.audio) this.audio.volume = this.radioVolume / 100;
    this.write(VOL_KEY, this.radioVolume);
  }

  isFavorite(station: RadioStation | null): boolean {
    return !!station && this.favorites.some((s) => s.id === station.id);
  }

  toggleFavorite(station: RadioStation): void {
    this.favorites = this.isFavorite(station) ? this.favorites.filter((s) => s.id !== station.id) : [station, ...this.favorites].slice(0, 30);
    this.write(FAV_KEY, this.favorites);
    this.bump();
  }

  // ---------- Spotify dentro do app (Web Playback SDK) ----------
  spotifyDeviceId = '';
  spotifyReady = false;
  spotifyError = '';
  /** Estado do player local (quando está tocando NESTE aparelho). */
  spotifyLocal: { paused: boolean; position: number; duration: number; at: number; uri: string } | null = null;
  private spotifyPlayer?: SpotifyPlayerLike;
  private sdkLoading?: Promise<void>;

  /** Navegador de celular não roda o player do Spotify (limite do próprio Spotify). */
  get spotifySdkSupported(): boolean {
    if (typeof window === 'undefined') return false;
    return !/Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent);
  }

  private loadSdk(): Promise<void> {
    const w = window as unknown as { Spotify?: unknown; onSpotifyWebPlaybackSDKReady?: () => void };
    if (w.Spotify) return Promise.resolve();
    this.sdkLoading ??= new Promise<void>((resolve, reject) => {
      w.onSpotifyWebPlaybackSDKReady = () => resolve();
      const script = document.createElement('script');
      script.src = 'https://sdk.scdn.co/spotify-player.js';
      script.async = true;
      script.onerror = () => { this.sdkLoading = undefined; reject(new Error('Não carregou o player do Spotify.')); };
      document.head.appendChild(script);
    });
    return this.sdkLoading;
  }

  /** Cria o aparelho "LUCKY" no Spotify (só uma vez por abertura do app). */
  async startSpotifyPlayer(): Promise<void> {
    if (this.spotifyPlayer || !this.spotifySdkSupported) return;
    try {
      await this.loadSdk();
      const Spotify = (window as unknown as { Spotify: { Player: new (o: object) => SpotifyPlayerLike } }).Spotify;
      const player = new Spotify.Player({
        name: 'LUCKY',
        volume: 0.8,
        getOAuthToken: (cb: (t: string) => void) => {
          firstValueFrom(this.http.get<{ token: string }>(`${luckyBase()}/spotify/token`)).then((r) => cb(r.token)).catch(() => undefined);
        },
      });
      player.addListener('ready', (data) => {
        this.spotifyDeviceId = (data as { device_id: string }).device_id; this.spotifyReady = true; this.spotifyError = '';
        // atualizou a página com o Spotify tocando aqui: puxa a música de volta para este aparelho
        // (não olha o "tocando" do Spotify: logo depois de atualizar ele ainda diz que está tocando
        // no aparelho antigo — que era esta mesma página — e a música nunca voltava)
        const otherPlaying = () => this.youtubePlaying || this.radioPlaying || this.radioLoading;
        if (this.resumeSpotifyHere && !otherPlaying()) {
          this.resumeSpotifyHere = false;
          const go = () => { void this.unlockSpotify(); void this.spotifyControl('transfer', this.spotifyDeviceId); };
          go();
          // navegador bloqueou o som até um toque: no 1º toque libera o áudio e dá play aqui
          this.onFirstGesture(() => {
            if (otherPlaying() || (this.spotifyLocal && !this.spotifyLocal.paused)) return;
            void this.unlockSpotify().then(() => {
              if (this.spotifyLocal) void this.spotifyPlayer?.resume().catch(() => go());
              else go();
            });
          });
        }
        this.bump();
      });
      player.addListener('not_ready', () => { this.spotifyReady = false; this.bump(); });
      player.addListener('player_state_changed', (state) => {
        const s = state as { paused: boolean; position: number; duration: number; track_window?: { current_track?: { uri: string } } } | null;
        this.spotifyLocal = s ? { paused: s.paused, position: s.position, duration: s.duration, at: Date.now(), uri: s.track_window?.current_track?.uri || '' } : null;
        if (s && !s.paused) this.pauseOthers('spotify');
        this.bump();
      });
      const problem = (msg: string) => () => { this.spotifyError = msg; this.spotifyReady = false; this.bump(); };
      player.addListener('initialization_error', problem('Este navegador não consegue tocar o Spotify aqui dentro.'));
      player.addListener('authentication_error', problem('Reconecte o Spotify (falta permissão para tocar no app).'));
      player.addListener('account_error', problem('Tocar dentro do app exige Spotify Premium.'));
      player.addListener('playback_error', problem('O Spotify não conseguiu tocar essa música.'));
      this.spotifyPlayer = player;
      await player.connect();
    } catch (error) {
      this.spotifyError = (error as Error)?.message || 'Não carregou o player do Spotify.';
      this.bump();
    }
  }

  /** Primeiro toque: libera o áudio do navegador para o player do Spotify. */
  async unlockSpotify(): Promise<void> {
    try { await this.spotifyPlayer?.activateElement?.(); } catch { /* ok */ }
  }

  async pauseSpotifyLocal(): Promise<void> {
    if (this.spotifyLocal && !this.spotifyLocal.paused) { try { await this.spotifyPlayer?.pause(); } catch { /* ok */ } }
  }

  // ---------- YouTube ----------
  /** O player do YouTube avisa aqui quando começa a tocar (para parar a rádio/Spotify). */
  youtubePlaying = false;
  stopYoutube?: () => void;
  /** Comandos de voz para o vídeo aberto (pausar, próximo, volume…). Existe só com um vídeo aberto. */
  youtubeControl?: (action: 'play' | 'pause' | 'next' | 'previous', ) => void;
  youtubeVolume?: (value?: number, delta?: number) => number;
  /** Busca e toca no YouTube já aberto (voz: "toca no YouTube …"). */
  youtubeSearch?: (query: string) => void;

  // ---------- Spotify: o que está tocando (em qualquer aparelho) ----------
  spotifyNow: { title: string; artist: string; image: string; isPlaying: boolean; progress: number; duration: number; shuffle: boolean; repeat: 'off' | 'context' | 'track'; at: number } | null = null;
  spotifyVolume: number | null = null;
  spotifyConnected = false;
  /** A tela do Spotify está aberta (ela mesma atualiza o status; o rodapé não precisa consultar). */
  spotifyScreenOpen = false;

  /** Atualiza o "tocando agora" do Spotify. Se começou a tocar (ex.: pelo celular), para os outros. */
  setSpotifyStatus(status: { connected: boolean; playing?: { title: string; artist: string; image: string; isPlaying: boolean; progress: number; duration: number; shuffle: boolean; repeat: 'off' | 'context' | 'track' } | null; device?: { volume: number | null } | null } | null): void {
    const wasPlaying = !!this.spotifyNow?.isPlaying;
    this.spotifyConnected = !!status?.connected;
    const p = status?.playing;
    this.spotifyNow = p ? { title: p.title, artist: p.artist, image: p.image, isPlaying: p.isPlaying, progress: p.progress, duration: p.duration, shuffle: p.shuffle, repeat: p.repeat, at: Date.now() } : null;
    if (status?.device?.volume != null) this.spotifyVolume = status.device.volume;
    if (!wasPlaying && this.spotifyNow?.isPlaying && Date.now() - this.ownStartAt > 4000) this.pauseOthers('spotify');
    this.bump();
  }

  /** Comando para o Spotify (qualquer aparelho) pela API do LUCKY. */
  async spotifyControl(action: string, value?: unknown): Promise<void> {
    if (action === 'play') { this.pauseOthers('spotify'); void this.unlockSpotify(); }
    if (this.spotifyNow) {
      if (action === 'play') this.spotifyNow.isPlaying = true;
      if (action === 'pause') this.spotifyNow.isPlaying = false;
      if (action === 'shuffle') this.spotifyNow.shuffle = !!value;
      if (action === 'repeat') this.spotifyNow.repeat = value as 'off' | 'context' | 'track';
    }
    if (action === 'volume') this.spotifyVolume = Number(value);
    this.bump();
    try { await firstValueFrom(this.http.post(`${luckyBase()}/spotify/control`, { action, value })); } catch { /* o próximo status corrige */ }
  }

  private ownStartAt = 0;

  /** Só uma coisa toca por vez: quem começou para os outros (inclusive o Spotify em outro aparelho). */
  pauseOthers(source: 'radio' | 'spotify' | 'youtube'): void {
    this.lastSource = source;
    if (source === 'spotify') this.ownStartAt = Date.now();
    if (source !== 'radio' && this.audio && !this.audio.paused) this.audio.pause();
    if (source !== 'spotify') {
      void this.pauseSpotifyLocal();
      // Spotify tocando em outro aparelho (celular, caixa): pausa pela API
      if (this.spotifyNow?.isPlaying && !(this.spotifyLocal && !this.spotifyLocal.paused)) {
        this.spotifyNow.isPlaying = false;
        firstValueFrom(this.http.post(`${luckyBase()}/spotify/control`, { action: 'pause' })).catch(() => undefined);
      } else if (this.spotifyNow) this.spotifyNow.isPlaying = false;
    }
    if (source !== 'youtube' && this.youtubePlaying) this.stopYoutube?.();
    this.bump();
  }

  /** Alguma música/vídeo tocando agora (aqui ou no Spotify de outro aparelho). */
  get anyPlaying(): boolean {
    return this.youtubePlaying || this.radioPlaying || this.radioLoading || !!(this.spotifyLocal && !this.spotifyLocal.paused) || !!this.spotifyNow?.isPlaying;
  }

  // ---------- Pausa durante a conversa com o LUCKY ----------
  /** Quem foi pausado porque você chamou o LUCKY (volta a tocar quando ele termina de responder). */
  ducked: 'youtube' | 'radio' | 'spotify' | null = null;
  duckedAt = 0;
  private duckLocal = false;

  /** "Lucky": pausa o que estiver tocando para ouvir o pedido e responder. */
  duck(): void {
    if (this.ducked) { this.duckedAt = Date.now(); return; }
    this.duckLocal = false;
    const source = this.youtubePlaying ? 'youtube' : this.radioPlaying || this.radioLoading ? 'radio' : (this.spotifyLocal && !this.spotifyLocal.paused) || this.spotifyNow?.isPlaying ? 'spotify' : null;
    if (!source) return;
    this.ducked = source;
    this.duckedAt = Date.now();
    if (source === 'youtube') this.stopYoutube?.();
    else if (source === 'radio') { this.audio?.pause(); this.radioLoading = false; }
    else if (this.spotifyLocal && !this.spotifyLocal.paused) { this.duckLocal = true; void this.pauseSpotifyLocal(); }
    else {
      if (this.spotifyNow) this.spotifyNow.isPlaying = false;
      firstValueFrom(this.http.post(`${luckyBase()}/spotify/control`, { action: 'pause' })).catch(() => undefined);
    }
    this.bump();
  }

  /** O pedido mexeu no player (pausar, trocar, tocar outra coisa): não volta sozinho. */
  cancelDuck(): void { this.ducked = null; }

  /** Terminou a conversa: volta a tocar o que foi pausado (se nada mais começou). */
  unduck(): void {
    const source = this.ducked;
    this.ducked = null;
    if (!source || this.anyPlaying) return;
    if (source === 'youtube') this.youtubeControl?.('play');
    else if (source === 'radio' && this.station) void this.playRadio(this.station);
    else if (source === 'spotify') {
      if (this.duckLocal) { this.ownStartAt = Date.now(); void this.spotifyPlayer?.resume().catch(() => undefined); }
      else void this.spotifyControl('play');
    }
  }

  private read<T>(key: string, fallback: T): T {
    try { const raw = localStorage.getItem(key); return raw === null ? fallback : JSON.parse(raw) as T; } catch { return fallback; }
  }

  private write(key: string, value: unknown): void {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* sem armazenamento */ }
  }
}
