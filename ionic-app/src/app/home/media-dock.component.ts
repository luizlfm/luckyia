import { HttpClient } from '@angular/common/http';
import { ChangeDetectorRef, Component, ElementRef, NgZone, OnDestroy, OnInit, ViewChild, inject } from '@angular/core';
import { DomSanitizer, SafeResourceUrl } from '@angular/platform-browser';
import { Subscription, firstValueFrom } from 'rxjs';
import { AuthService } from './auth.service';
import { LuckyUiService } from './lucky-ui.service';
import { CLOUD, luckyBase } from './bridge-config';
import { AppsTab, MediaHubService } from './media-hub.service';
import { YoutubePlayerService } from './youtube-player.service';

type Source = 'youtube' | 'radio' | 'spotify';

/**
 * Player global do LUCKY (fica fora das telas):
 * - rodapé "tocando agora" para YouTube, rádio ou Spotify (o que estiver tocando);
 * - o vídeo do YouTube: em cima do espaço da tela do YouTube, ou num mini player flutuante nas outras telas.
 */
@Component({
  selector: 'app-media-dock',
  templateUrl: 'media-dock.component.html',
  styleUrls: ['media-dock.component.scss'],
  standalone: false,
})
export class MediaDockComponent implements OnInit, OnDestroy {
  readonly hub = inject(MediaHubService);
  readonly yt = inject(YoutubePlayerService);
  private readonly ui = inject(LuckyUiService);
  private readonly auth = inject(AuthService);
  private readonly http = inject(HttpClient);
  private readonly sanitizer = inject(DomSanitizer);
  private readonly cd = inject(ChangeDetectorRef);
  private readonly zone = inject(NgZone);

  readonly isTouch = typeof window !== 'undefined' && window.matchMedia('(hover: none)').matches;
  /** Vídeo fora da tela do YouTube: mini player no canto. */
  mini = true;
  /** Mini vídeo escondido: o som continua (fica guardado). */
  videoHidden = localStorage.getItem('lucky.video.hidden') === '1';
  /** Celular: botões do mini vídeo visíveis (some sozinho depois de 3 s). */
  ovShown = false;
  private ovTimer?: ReturnType<typeof setTimeout>;

  setVideoHidden(hidden: boolean): void {
    this.videoHidden = hidden;
    try { localStorage.setItem('lucky.video.hidden', hidden ? '1' : '0'); } catch { /* sem armazenamento */ }
    this.ovShown = false;
    this.cd.detectChanges();
  }

  showOverlay(): void {
    this.ovShown = true;
    clearTimeout(this.ovTimer);
    this.ovTimer = setTimeout(() => { this.ovShown = false; this.cd.detectChanges(); }, 3000);
    this.cd.detectChanges();
  }
  url: SafeResourceUrl | null = null;
  private urlFor = '';
  seekingTo: number | null = null;
  private sub?: Subscription;
  private frameReq = 0;
  private pollTimer?: ReturnType<typeof setInterval>;
  private polls = 0;
  private volTimer?: ReturnType<typeof setTimeout>;
  private lastBox = '';
  private frames = 0;

  @ViewChild('frame') set frameRef(ref: ElementRef<HTMLIFrameElement> | undefined) { this.yt.frame = ref?.nativeElement ?? null; }
  @ViewChild('box') set boxRef(ref: ElementRef<HTMLElement> | undefined) { this.yt.box = ref?.nativeElement ?? null; this.lastBox = ''; }

  ngOnInit(): void {
    this.sub = this.hub.changed$.subscribe(() => { this.syncUrl(); this.cd.detectChanges(); });
    // Spotify tocando em qualquer aparelho aparece no rodapé (a tela do Spotify já atualiza sozinha quando aberta)
    if (CLOUD) {
      this.pollTimer = setInterval(() => void this.pollSpotify(), 5000);
      setTimeout(() => void this.pollSpotify(true), 300);
      document.addEventListener('visibilitychange', this.onVisible);
    }
    this.zone.runOutsideAngular(() => { const loop = () => { this.place(); this.frameReq = requestAnimationFrame(loop); }; this.frameReq = requestAnimationFrame(loop); });
  }

  ngOnDestroy(): void {
    this.sub?.unsubscribe();
    cancelAnimationFrame(this.frameReq);
    clearInterval(this.pollTimer);
    clearTimeout(this.volTimer);
    document.removeEventListener('visibilitychange', this.onVisible);
    document.documentElement.style.removeProperty('--dock-h');
  }

  private syncUrl(): void {
    if (this.yt.embedUrl === this.urlFor) return;
    this.urlFor = this.yt.embedUrl;
    this.url = this.urlFor ? this.sanitizer.bypassSecurityTrustResourceUrl(this.urlFor) : null;
  }

  private async pollSpotify(force = false): Promise<void> {
    if (!this.auth.user || this.hub.spotifyScreenOpen || document.hidden) return;
    this.polls++;
    // sem Spotify conectado: confere só de vez em quando
    // (até a 1ª resposta chegar, tenta a cada 5 s — no iPhone o login às vezes ainda não terminou no começo)
    if (!force && this.spotifyChecked && !this.hub.spotifyConnected && this.polls % 6) return;
    try {
      this.hub.setSpotifyStatus(await firstValueFrom(this.http.get<Parameters<MediaHubService['setSpotifyStatus']>[0]>(`${luckyBase()}/spotify/status`)));
      this.spotifyChecked = true;
    } catch { /* sem conexão: tenta depois */ }
  }

  private spotifyChecked = false;
  /** Voltou para a aba/app (iPhone pausa a página em segundo plano): atualiza o rodapé na hora. */
  private readonly onVisible = () => { if (!document.hidden && CLOUD) void this.pollSpotify(true); };

  // ---------- posição do vídeo (roda a cada quadro, fora do Angular) ----------
  private place(): void {
    const box = this.yt.box;
    // espaço do rodapé (as telas encolhem para não ficar atrás dele)
    const dockH = this.visible ? (window.innerWidth <= 760 ? 82 : 98) : 0;
    const want = `${dockH}px`;
    const root = document.documentElement.style;
    if (root.getPropertyValue('--dock-h') !== want) root.setProperty('--dock-h', want);
    // celular: a barra do LUCKY fica embaixo — o player sobe e fica logo acima dela
    if (++this.frames % 15 === 0) {
      let lift = 0;
      for (const el of Array.from(document.querySelectorAll<HTMLElement>('.lucky-host.compact, .home-mini'))) {
        const r = el.getBoundingClientRect();
        if (r.height > 0 && r.top > window.innerHeight * 0.55 && getComputedStyle(el).position === 'fixed') lift = Math.max(lift, window.innerHeight - r.top);
      }
      const liftPx = `${Math.round(lift)}px`;
      if (root.getPropertyValue('--dock-lift') !== liftPx) root.setProperty('--dock-lift', liftPx);
    }
    if (!box) return;
    if (document.fullscreenElement === box) { if (this.lastBox !== 'fs') { box.removeAttribute('style'); this.lastBox = 'fs'; } return; }
    const slot = this.yt.slot;
    const rect = slot?.isConnected ? slot.getBoundingClientRect() : null;
    const docked = !!rect && rect.width > 40 && rect.height > 30;
    if (docked === this.mini) this.zone.run(() => { this.mini = !docked; this.cd.detectChanges(); });
    if (!docked || !rect || !slot) { if (this.lastBox !== 'mini') { box.removeAttribute('style'); this.lastBox = 'mini'; } return; }
    // recorta o que estiver fora da área visível (lista rolada para cima, cabeçalho…)
    let top = 0, left = 0, right = window.innerWidth, bottom = window.innerHeight - dockH;
    for (let el = slot.parentElement; el && el !== document.body; el = el.parentElement) {
      const s = getComputedStyle(el);
      if (s.overflowY !== 'visible' || s.overflowX !== 'visible') {
        const r = el.getBoundingClientRect();
        top = Math.max(top, r.top); left = Math.max(left, r.left); right = Math.min(right, r.right); bottom = Math.min(bottom, r.bottom);
      }
    }
    const clip = `inset(${Math.max(0, top - rect.top)}px ${Math.max(0, rect.right - right)}px ${Math.max(0, rect.bottom - bottom)}px ${Math.max(0, left - rect.left)}px round 14px)`;
    const key = `${rect.left}|${rect.top}|${rect.width}|${rect.height}|${clip}`;
    if (key === this.lastBox) return;
    this.lastBox = key;
    const hidden = rect.bottom <= top || rect.top >= bottom;
    box.setAttribute('style', `left:${rect.left}px;top:${rect.top}px;width:${rect.width}px;height:${rect.height}px;clip-path:${clip};${hidden ? 'visibility:hidden;' : ''}`);
  }

  // ---------- o que o rodapé mostra ----------
  get source(): Source | null {
    const has: Record<Source, boolean> = { youtube: !!this.yt.current, radio: !!this.hub.station, spotify: !!this.hub.spotifyNow };
    if (this.hub.youtubePlaying && has.youtube) return 'youtube';
    if ((this.hub.radioPlaying || this.hub.radioLoading) && has.radio) return 'radio';
    if (this.hub.spotifyNow?.isPlaying) return 'spotify';
    if (this.hub.lastSource && has[this.hub.lastSource]) return this.hub.lastSource;
    return has.youtube ? 'youtube' : has.radio ? 'radio' : has.spotify ? 'spotify' : null;
  }

  private readonly tabOf: Record<Source, AppsTab> = { youtube: 'youtube', radio: 'radios', spotify: 'spotify' };

  /** Some quando a própria tela daquele player está aberta (ela já tem o player completo) — menos o YouTube. */
  get visible(): boolean {
    const s = this.source;
    if (!s || this.hub.dockHidden) return false;
    // (só em tela larga: no tablet/celular o player da própria tela fica lá embaixo, então o rodapé continua)
    if (s !== 'youtube' && window.innerWidth > 1250 && this.ui.currentScreen === 'apps' && this.hub.tab === this.tabOf[s]) return false;
    return true;
  }

  get title(): string {
    const s = this.source;
    return s === 'youtube' ? this.yt.current?.title ?? '' : s === 'radio' ? this.hub.station?.name ?? '' : this.hub.spotifyNow?.title ?? '';
  }

  get subtitle(): string {
    const s = this.source;
    if (s === 'youtube') return this.yt.current?.channel || 'YouTube';
    if (s === 'radio') return this.hub.radioLoading ? 'Conectando…' : this.hub.station?.tags || 'Rádio ao vivo';
    return this.hub.spotifyNow?.artist ?? '';
  }

  get image(): string {
    const s = this.source;
    return (s === 'youtube' ? this.yt.current?.image : s === 'radio' ? this.hub.station?.image : this.hub.spotifyNow?.image) || '';
  }

  get playing(): boolean {
    const s = this.source;
    return s === 'youtube' ? this.yt.playing : s === 'radio' ? this.hub.radioPlaying || this.hub.radioLoading : !!this.hub.spotifyNow?.isPlaying;
  }

  get sourceLabel(): string { return { youtube: 'YouTube', radio: 'Rádio', spotify: 'Spotify' }[this.source ?? 'youtube']; }
  get sourceIcon(): string { return { youtube: 'https://cdn.simpleicons.org/youtube/ff0000', radio: '', spotify: 'https://cdn.simpleicons.org/spotify/1ed760' }[this.source ?? 'youtube']; }

  /** Progresso 0–1000 (rádio ao vivo não tem). */
  get progress(): number {
    if (this.seekingTo !== null) return this.seekingTo;
    const s = this.source;
    if (s === 'youtube') return this.yt.duration ? Math.round((this.yt.time / this.yt.duration) * 1000) : 0;
    const p = this.hub.spotifyNow;
    if (s === 'spotify' && p?.duration) {
      const pos = Math.min(p.duration, p.progress + (p.isPlaying ? Date.now() - p.at : 0));
      return Math.round((pos / p.duration) * 1000);
    }
    return 0;
  }

  get hasProgress(): boolean { return this.source === 'youtube' ? this.yt.duration > 0 : this.source === 'spotify' && !!this.hub.spotifyNow?.duration; }

  get volume(): number {
    const s = this.source;
    if (s === 'youtube') return this.yt.muted ? 0 : this.yt.volume;
    if (s === 'radio') return this.hub.radioVolume;
    return this.hub.spotifyVolume ?? 50;
  }

  // ---------- ações ----------
  togglePlay(): void {
    const s = this.source;
    if (s === 'youtube') this.yt.togglePlay();
    else if (s === 'radio') this.hub.toggleRadio();
    else if (s === 'spotify') void this.hub.spotifyControl(this.playing ? 'pause' : 'play');
  }

  next(): void {
    const s = this.source;
    if (s === 'youtube') this.yt.next();
    else if (s === 'spotify') void this.hub.spotifyControl('next');
  }

  previous(): void {
    const s = this.source;
    if (s === 'youtube') this.yt.previous();
    else if (s === 'spotify') void this.hub.spotifyControl('previous');
  }

  get shuffleOn(): boolean { return !!this.hub.spotifyNow?.shuffle; }
  get repeatOn(): boolean { return this.source === 'youtube' ? this.yt.autoNext : this.hub.spotifyNow?.repeat !== 'off' && !!this.hub.spotifyNow; }

  toggleShuffle(): void { if (this.source === 'spotify') void this.hub.spotifyControl('shuffle', !this.shuffleOn); }

  toggleRepeat(): void {
    if (this.source === 'youtube') { this.yt.toggleAutoNext(); return; }
    const next = { off: 'context', context: 'track', track: 'off' } as const;
    void this.hub.spotifyControl('repeat', next[this.hub.spotifyNow?.repeat ?? 'off']);
  }

  setVolume(value: number): void {
    const s = this.source;
    if (s === 'youtube') this.yt.setVolume(value);
    else if (s === 'radio') this.hub.setRadioVolume(value);
    else {
      this.hub.spotifyVolume = value;
      clearTimeout(this.volTimer);
      this.volTimer = setTimeout(() => void this.hub.spotifyControl('volume', value), 300);
    }
  }

  toggleMute(): void {
    if (this.source === 'youtube') this.yt.toggleMute();
    else this.setVolume(this.volume > 0 ? 0 : 60);
  }

  seekCommit(value: number): void {
    this.seekingTo = null;
    if (this.source === 'youtube') this.yt.seekTo((value / 1000) * this.yt.duration);
    else if (this.source === 'spotify' && this.hub.spotifyNow) {
      const ms = Math.round((value / 1000) * this.hub.spotifyNow.duration);
      this.hub.spotifyNow.progress = ms;
      this.hub.spotifyNow.at = Date.now();
      void this.hub.spotifyControl('seek', ms);
    }
  }

  /** Abre a tela do player (Aplicativos → aba certa). */
  openSource(): void {
    const s = this.source;
    if (!s) return;
    this.hub.openTab(this.tabOf[s]);
    this.ui.send({ type: 'screen', id: 'apps' });
  }

  stop(): void {
    const s = this.source;
    if (s === 'youtube') this.yt.close();
    else if (s === 'radio') this.hub.stopRadio();
    else if (s === 'spotify') { void this.hub.spotifyControl('pause'); this.hub.spotifyNow = null; this.hub.lastSource = null; }
  }

  expandVideo(): void {
    this.hub.openTab('youtube');
    this.ui.send({ type: 'screen', id: 'apps' });
  }

  // ---------- controles por cima do vídeo ----------
  get seekValue(): number {
    if (this.seekingTo !== null) return this.seekingTo;
    return this.yt.duration ? Math.round((this.yt.time / this.yt.duration) * 1000) : 0;
  }

  get timeLabel(): string {
    const t = this.seekingTo !== null ? (this.seekingTo / 1000) * this.yt.duration : this.yt.time;
    return this.fmt(t) || '0:00';
  }

  get durationLabel(): string { return this.fmt(this.yt.duration) || '--:--'; }

  ytSeekCommit(value: number): void {
    this.seekingTo = null;
    this.yt.seekTo((value / 1000) * this.yt.duration);
  }

  fmt(seconds: number): string {
    const s = Math.floor(seconds || 0);
    if (!s) return '';
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = String(s % 60).padStart(2, '0');
    return h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
  }
}
