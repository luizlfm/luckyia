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
export type AppsTab = 'spotify' | 'youtube' | 'mapas' | 'radios';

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
  private bump(): void { this.zone.run(() => this.changed$.next(this.changed$.value + 1)); }

  // ---------- Navegação da tela Aplicativos ----------
  tab: AppsTab = 'spotify';
  openTab(tab: AppsTab): void { this.tab = tab; this.bump(); }
  /** Pedido pendente para o YouTube (ex.: voz "toca no YouTube …" antes da tela abrir). */
  youtubeQuery = '';
  mapQuery = '';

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
      player.addListener('ready', (data) => { this.spotifyDeviceId = (data as { device_id: string }).device_id; this.spotifyReady = true; this.spotifyError = ''; this.bump(); });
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

  /** Só uma coisa toca por vez. */
  pauseOthers(source: 'radio' | 'spotify' | 'youtube'): void {
    if (source !== 'radio' && this.audio && !this.audio.paused) this.audio.pause();
    if (source !== 'spotify') void this.pauseSpotifyLocal();
    if (source !== 'youtube' && this.youtubePlaying) this.stopYoutube?.();
  }

  private read<T>(key: string, fallback: T): T {
    try { const raw = localStorage.getItem(key); return raw === null ? fallback : JSON.parse(raw) as T; } catch { return fallback; }
  }

  private write(key: string, value: unknown): void {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* sem armazenamento */ }
  }
}
