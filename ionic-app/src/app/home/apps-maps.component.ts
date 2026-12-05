import { HttpClient } from '@angular/common/http';
import { ChangeDetectorRef, Component, OnDestroy, OnInit, inject } from '@angular/core';
import { DomSanitizer, SafeResourceUrl } from '@angular/platform-browser';
import { firstValueFrom } from 'rxjs';
import { luckyBase } from './bridge-config';
import { MediaHubService } from './media-hub.service';

interface Place { name: string; address: string; icon: string }
type Mode = 'd' | 'w' | 'r' | 'b';
const PLACES_KEY = 'lucky.maps.places';

/** Mapas dentro do LUCKY: Google Maps (busca e rotas) e o trânsito ao vivo do Waze. */
@Component({
  selector: 'app-apps-maps',
  templateUrl: 'apps-maps.component.html',
  styleUrls: ['apps-maps.component.scss'],
  standalone: false,
})
export class AppsMapsComponent implements OnInit, OnDestroy {
  private readonly http = inject(HttpClient);
  private readonly cd = inject(ChangeDetectorRef);
  private readonly sanitizer = inject(DomSanitizer);
  private readonly hub = inject(MediaHubService);

  readonly modes: Array<{ id: Mode; label: string; icon: string }> = [
    { id: 'd', label: 'Carro', icon: 'car-sport' }, { id: 'r', label: 'Transporte', icon: 'bus' },
    { id: 'w', label: 'A pé', icon: 'walk' }, { id: 'b', label: 'Bicicleta', icon: 'bicycle' },
  ];
  readonly placeIcons = ['home', 'briefcase', 'school', 'cart', 'restaurant', 'fitness', 'medkit', 'heart', 'star'];

  provider: 'google' | 'waze' = 'google';
  origin = '';
  destination = '';
  mode: Mode = 'd';
  traffic = true;
  url: SafeResourceUrl | null = null;
  coords: { lat: number; lon: number } | null = null;
  locating = false;
  summary = '';
  error = '';
  places: Place[] = this.read<Place[]>(PLACES_KEY, []);
  saving = false;
  newPlaceName = '';
  newPlaceIcon = 'home';

  ngOnInit(): void {
    const pending = this.hub.mapQuery;
    this.hub.mapQuery = '';
    if (pending) { this.destination = this.placeAddress(pending); this.mode = this.hub.mapMode; this.origin = this.hub.mapFrom ? this.placeAddress(this.hub.mapFrom) : ''; this.hub.mapFrom = ''; }
    this.locate(() => (pending ? this.go() : this.render()));
    this.render();
    // voz: "Lucky, rota até o shopping" com a tela já aberta
    this.hub.mapRoute = (to, mode, from) => {
      this.provider = 'google';
      this.origin = from ? this.placeAddress(from) : '';
      this.destination = this.placeAddress(to);
      this.mode = mode;
      if (this.coords || this.origin) this.go(); else this.locate(() => this.go());
    };
  }

  ngOnDestroy(): void { this.hub.mapRoute = undefined; }

  /** "casa", "trabalho": usa o endereço do lugar salvo com esse nome. */
  private placeAddress(name: string): string {
    const n = name.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/^(minha|meu|a|o) /, '').trim();
    const place = this.places.find((p) => p.name.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '') === n);
    return place?.address ?? name;
  }

  /** Pega a posição atual (o navegador pergunta uma vez). */
  locate(then?: () => void): void {
    if (!navigator.geolocation) { then?.(); return; }
    this.locating = true;
    navigator.geolocation.getCurrentPosition(
      (pos) => { this.coords = { lat: pos.coords.latitude, lon: pos.coords.longitude }; this.locating = false; then?.(); this.cd.detectChanges(); },
      () => { this.locating = false; then?.(); this.cd.detectChanges(); },
      { enableHighAccuracy: false, timeout: 8000, maximumAge: 300000 },
    );
  }

  private get here(): string {
    return this.coords ? `${this.coords.lat.toFixed(5)},${this.coords.lon.toFixed(5)}` : '';
  }

  go(): void {
    this.error = '';
    this.summary = '';
    if (this.provider === 'waze') { this.render(); return; }
    if (this.destination.trim() && (this.origin.trim() || this.here)) void this.estimate();
    this.render();
  }

  render(): void {
    const enc = encodeURIComponent;
    let src: string;
    if (this.provider === 'waze') {
      const c = this.coords ?? { lat: -15.7942, lon: -47.8822 };
      src = `https://embed.waze.com/iframe?zoom=${this.coords ? 14 : 5}&lat=${c.lat}&lon=${c.lon}&ct=livemap&pin=1`;
    } else {
      const to = this.destination.trim();
      const from = this.origin.trim() || this.here;
      const layer = this.traffic ? '&layer=t' : '';
      if (to && from) src = `https://maps.google.com/maps?saddr=${enc(from)}&daddr=${enc(to)}&dirflg=${this.mode}${layer}&output=embed`;
      else if (to) src = `https://maps.google.com/maps?q=${enc(to)}${layer}&z=15&output=embed`;
      else if (this.here) src = `https://maps.google.com/maps?q=${enc(this.here)}${layer}&z=15&output=embed`;
      else src = `https://maps.google.com/maps?q=Brasil${layer}&z=4&output=embed`;
    }
    this.url = this.sanitizer.bypassSecurityTrustResourceUrl(src);
    this.cd.detectChanges();
  }

  /** Tempo e distância pela rota do LUCKY (a mesma do "Lucky, quanto tempo até…"). */
  private async estimate(): Promise<void> {
    if (this.mode !== 'd') return;
    const from = this.origin.trim() || this.here;
    try {
      const r = await firstValueFrom(this.http.get<{ text?: string }>(`${luckyBase()}/route`, { params: { from, to: this.destination.trim() }, timeout: 15000 } as object));
      this.summary = r?.text || '';
    } catch { /* sem resumo */ }
    this.cd.detectChanges();
  }

  setMode(mode: Mode): void { this.mode = mode; this.go(); }
  setProvider(p: 'google' | 'waze'): void {
    this.provider = p;
    if (p === 'waze' && !this.coords) this.locate(() => this.render());
    this.render();
  }

  swap(): void {
    const from = this.origin;
    this.origin = this.destination;
    this.destination = from;
    this.go();
  }

  centerOnMe(): void { this.locate(() => this.render()); }

  useHere(): void {
    this.origin = '';
    this.locate(() => this.go());
  }

  pick(place: Place): void {
    this.destination = place.address;
    this.provider = 'google';
    this.go();
  }

  savePlace(): void {
    const name = this.newPlaceName.trim().slice(0, 24);
    const address = this.destination.trim();
    if (!name || !address) return;
    this.places = [...this.places.filter((p) => p.name.toLowerCase() !== name.toLowerCase()), { name, address, icon: this.newPlaceIcon }];
    this.write(PLACES_KEY, this.places);
    this.saving = false;
    this.newPlaceName = '';
  }

  removePlace(place: Place): void {
    this.places = this.places.filter((p) => p !== place);
    this.write(PLACES_KEY, this.places);
  }

  private read<T>(key: string, fallback: T): T {
    try { return JSON.parse(localStorage.getItem(key) || 'null') ?? fallback; } catch { return fallback; }
  }

  private write(key: string, value: unknown): void {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* sem armazenamento */ }
  }
}
