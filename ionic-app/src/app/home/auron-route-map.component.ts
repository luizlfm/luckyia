import { AfterViewInit, Component, ElementRef, Input, OnDestroy, ViewChild } from '@angular/core';
import * as L from 'leaflet';

export interface RouteMap {
  from: { name: string; region: string; lat: number; lon: number };
  to: { name: string; region: string; lat: number; lon: number };
  path: Array<[number, number]>;
  roadKm: number | null;
  straightKm: number;
  minutes: number | null;
}

/** Mapa da rota dentro do chat do LUCKY (OpenStreetMap + Leaflet). */
@Component({
  selector: 'app-auron-route-map',
  template: `
    <div class="route-map" #map></div>
    <div class="route-legend">
      <span><i class="dot a"></i>{{ route.from.name }}</span>
      <span class="arrow">→</span>
      <span><i class="dot b"></i>{{ route.to.name }}</span>
      @if (route.roadKm) { <strong>{{ route.roadKm | number }} km</strong><small>{{ duration }}</small> }
      @else { <strong>{{ route.straightKm | number }} km</strong><small>em linha reta</small> }
    </div>
  `,
  styles: [`
    :host { display: block; margin-top: 9px; overflow: hidden; border: 1px solid rgba(80, 170, 255, 0.3); border-radius: 10px; background: #061019; }
    .route-map { width: 100%; height: 210px; background: #0b1622; }
    .route-legend { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 10px; padding: 8px 10px; font-size: 0.78rem; color: #cfe0f2; }
    .route-legend strong { margin-left: auto; color: #22d3ee; font-size: 0.95rem; }
    .route-legend small { color: #8fa6bd; }
    .arrow { color: #5f7a95; }
    .dot { display: inline-block; width: 9px; height: 9px; margin-right: 5px; border-radius: 50%; vertical-align: -1px; }
    .dot.a { background: #34d399; } .dot.b { background: #f87171; }
  `],
  standalone: false,
})
export class AuronRouteMapComponent implements AfterViewInit, OnDestroy {
  @Input({ required: true }) route!: RouteMap;
  @ViewChild('map', { static: true }) private element!: ElementRef<HTMLElement>;
  private map?: L.Map;

  get duration(): string {
    const minutes = this.route.minutes ?? 0;
    const hours = Math.floor(minutes / 60);
    const rest = minutes % 60;
    return `de carro · ${hours ? `${hours} h ` : ''}${rest} min`;
  }

  ngAfterViewInit(): void {
    const map = L.map(this.element.nativeElement, { zoomControl: false, attributionControl: true, scrollWheelZoom: false });
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 18,
      attribution: '© OpenStreetMap',
    }).addTo(map);
    const line = L.polyline(this.route.path, {
      color: '#22d3ee', weight: 4, opacity: 0.9, dashArray: this.route.roadKm ? undefined : '8 8',
    }).addTo(map);
    const pin = (lat: number, lon: number, color: string, label: string) => L.circleMarker([lat, lon], {
      radius: 7, color: '#fff', weight: 2, fillColor: color, fillOpacity: 1,
    }).bindTooltip(label, { direction: 'top', offset: [0, -6] }).addTo(map);
    pin(this.route.from.lat, this.route.from.lon, '#34d399', this.route.from.name);
    pin(this.route.to.lat, this.route.to.lon, '#f87171', this.route.to.name);
    map.fitBounds(line.getBounds(), { padding: [24, 24] });
    this.map = map;
    // O balão do chat termina de se ajustar depois: recalcula o tamanho.
    setTimeout(() => map.invalidateSize(), 150);
  }

  ngOnDestroy(): void {
    this.map?.remove();
  }
}
