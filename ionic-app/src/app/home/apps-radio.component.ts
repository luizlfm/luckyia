import { ChangeDetectorRef, Component, OnDestroy, OnInit, inject } from '@angular/core';
import { Subscription } from 'rxjs';
import { MediaHubService, RadioStation } from './media-hub.service';

/** Rádios do Brasil dentro do LUCKY (Radio Browser): mais ouvidas, estilos, busca e favoritas. */
@Component({
  selector: 'app-apps-radio',
  templateUrl: 'apps-radio.component.html',
  styleUrls: ['apps-radio.component.scss'],
  standalone: false,
})
export class AppsRadioComponent implements OnInit, OnDestroy {
  readonly hub = inject(MediaHubService);
  private readonly cd = inject(ChangeDetectorRef);
  private sub?: Subscription;

  readonly genres = [
    { tag: '', label: 'Mais ouvidas' }, { tag: 'sertanejo', label: 'Sertanejo' }, { tag: 'pop', label: 'Pop' }, { tag: 'rock', label: 'Rock' },
    { tag: 'gospel', label: 'Gospel' }, { tag: 'mpb', label: 'MPB' }, { tag: 'pagode', label: 'Pagode' }, { tag: 'funk', label: 'Funk' },
    { tag: 'news', label: 'Notícias' }, { tag: 'sports', label: 'Esportes' }, { tag: 'jazz', label: 'Jazz' }, { tag: 'electronic', label: 'Eletrônica' },
  ];
  genre = '';
  query = '';
  stations: RadioStation[] = [];
  loading = false;
  error = '';
  brokenImg = new Set<string>();

  ngOnInit(): void {
    this.sub = this.hub.changed$.subscribe(() => this.cd.detectChanges());
    void this.load();
  }

  ngOnDestroy(): void { this.sub?.unsubscribe(); }

  async load(tag = this.genre, query = ''): Promise<void> {
    this.genre = tag;
    this.loading = true;
    this.error = '';
    this.cd.detectChanges();
    try { this.stations = await this.hub.searchRadios(query, tag); }
    catch { this.error = 'Não consegui carregar as rádios agora. Tente de novo.'; this.stations = []; }
    this.loading = false;
    this.cd.detectChanges();
  }

  get genreLabel(): string { return this.genres.find((g) => g.tag === this.genre)?.label || 'Rádios'; }

  search(): void { void this.load('', this.query.trim()); }

  isCurrent(s: RadioStation): boolean { return this.hub.station?.id === s.id; }

  tap(s: RadioStation): void {
    if (this.isCurrent(s)) this.hub.toggleRadio();
    else void this.hub.playRadio(s);
  }

  initials(name: string): string {
    return name.replace(/[^A-Za-zÀ-ú0-9 ]/g, '').split(' ').filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase() || 'FM';
  }

  hue(name: string): number {
    let h = 0;
    for (const c of name) h = (h * 31 + c.charCodeAt(0)) % 360;
    return h;
  }
}
