import { AfterViewChecked, AfterViewInit, ChangeDetectorRef, Component, ElementRef, NgZone, OnDestroy, OnInit, QueryList, ViewChild, ViewChildren, inject } from '@angular/core';
import * as L from 'leaflet';
import { DomSanitizer, SafeResourceUrl } from '@angular/platform-browser';
import { MediaHubService } from './media-hub.service';
import { LatLon, Profile, RouteOption, RouteStep, findRoutes, geocode } from './route-planner';

interface Place { name: string; address: string; icon: string }
type Mode = 'd' | 'w' | 'r' | 'b';
interface Recent { to: string; from: string; mode?: Mode; at: number }
const PLACES_KEY = 'lucky.maps.places';
const RECENT_KEY = 'lucky.maps.recent';
const SAT_KEY = 'lucky.maps.satellite';
const STYLE_KEY = 'lucky.maps.style';

/** campo de endereço: origem, destino ou uma parada extra (índice) */
type Field = 'origin' | 'destination' | number;
interface Suggestion { label: string; detail: string; value: string; icon: string; lat?: number; lon?: number }
interface PhotonFeature { geometry?: { coordinates?: [number, number] }; properties?: { name?: string; street?: string; housenumber?: string; district?: string; city?: string; county?: string; state?: string; country?: string; osm_key?: string; osm_value?: string; type?: string } }

/** minúsculas e sem acento, para comparar */
const fold = (s: string) => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').trim();

/** Resultado do Photon (OpenStreetMap) → linha da lista: "Rua X, 120" / "Bairro · Cidade - UF". */
function toSuggestion(f: PhotonFeature): Suggestion | null {
  const p = f.properties;
  if (!p) return null;
  const street = p.street ? `${p.street}${p.housenumber ? `, ${p.housenumber}` : ''}` : '';
  const label = p.name || street || p.city || '';
  if (!label) return null;
  const city = p.type === 'city' ? '' : p.city || p.county || '';
  const where = [p.name && street && street !== p.name ? street : '', p.district, city, p.state].filter((x, i, all) => !!x && x !== label && all.indexOf(x) === i);
  const icon = p.type === 'city' || p.osm_value === 'city' || p.osm_value === 'town' || p.osm_value === 'village' ? 'business-outline'
    : p.osm_key === 'highway' || p.type === 'street' ? 'navigate-outline'
      : p.osm_key === 'amenity' || p.osm_key === 'shop' || p.osm_key === 'tourism' ? 'storefront-outline' : 'location-outline';
  const c = f.geometry?.coordinates;
  return { label, detail: where.join(' · ') || p.country || '', value: [label, ...where.slice(-2)].join(', '), icon, lon: c?.[0], lat: c?.[1] };
}

/** Mapas dentro do LUCKY: mapa próprio (OpenStreetMap + Leaflet) com rotas interativas, e o Waze ao vivo. */
@Component({
  selector: 'app-apps-maps',
  templateUrl: 'apps-maps.component.html',
  styleUrls: ['apps-maps.component.scss'],
  standalone: false,
})
export class AppsMapsComponent implements OnInit, OnDestroy, AfterViewChecked, AfterViewInit {
  private readonly zone = inject(NgZone);
  private readonly cd = inject(ChangeDetectorRef);
  private readonly sanitizer = inject(DomSanitizer);
  private readonly hub = inject(MediaHubService);

  readonly modes: Array<{ id: Mode; label: string; icon: string }> = [
    { id: 'd', label: 'Carro', icon: 'car-sport' }, { id: 'r', label: 'Transporte', icon: 'bus' },
    { id: 'w', label: 'A pé', icon: 'walk' }, { id: 'b', label: 'Bicicleta', icon: 'bicycle' },
  ];
  readonly placeIcons = ['home', 'briefcase', 'school', 'cart', 'restaurant', 'fitness', 'medkit', 'heart', 'star'];

  provider: 'lucky' | 'waze' = 'lucky';
  /** visual do mapa próprio */
  style: 'map' | 'dark' = this.read<'map' | 'dark'>(STYLE_KEY, 'map');
  origin = '';
  destination = '';
  mode: Mode = 'd';
  url: SafeResourceUrl | null = null;
  coords: { lat: number; lon: number } | null = null;
  locating = false;
  summary = '';
  error = '';
  places: Place[] = this.read<Place[]>(PLACES_KEY, []);
  saving = false;
  newPlaceName = '';
  newPlaceIcon = 'home';
  readonly fixedTiles = [
    { name: 'Casa', label: 'Minha Casa', icon: 'home' },
    { name: 'Trabalho', label: 'Trabalho', icon: 'briefcase' },
  ];
  panel: '' | 'fav' | 'hist' = '';
  tileHint = '';
  recent: Recent[] = this.read<Recent[]>(RECENT_KEY, []);
  satellite = this.read<boolean>(SAT_KEY, false);
  menu = false;
  routeMin: number | null = null;
  routeKm: number | null = null;
  arrival = '';
  private hintTimer?: ReturnType<typeof setTimeout>;

  findPlace(name: string): Place | undefined {
    return this.places.find((p) => p.name.toLowerCase() === name.toLowerCase());
  }

  /** Casa/Trabalho: abre a rota; se ainda não salvo, salva o destino digitado. */
  tapFixed(tile: { name: string; label: string; icon: string }): void {
    const saved = this.findPlace(tile.name);
    if (saved) { this.pick(saved); return; }
    const address = this.destination.trim();
    if (!address) { this.flash(`Digite o endereço de ${tile.label} em Destino e toque de novo para salvar.`); return; }
    this.places = [...this.places, { name: tile.name, address, icon: tile.icon }];
    this.write(PLACES_KEY, this.places);
    this.flash(`${tile.label} salvo: ${address}`);
  }

  private flash(text: string): void {
    this.tileHint = text;
    clearTimeout(this.hintTimer);
    this.hintTimer = setTimeout(() => { this.tileHint = ''; this.cd.detectChanges(); }, 5000);
  }

  togglePanel(p: 'fav' | 'hist'): void { this.panel = this.panel === p ? '' : p; this.saving = false; }

  openRecent(r: Recent): void {
    this.provider = 'lucky';
    this.origin = r.from;
    this.destination = r.to;
    this.mode = r.mode ?? 'd';
    if (this.coords || this.origin) this.go(); else this.locate(() => this.go());
  }

  clearRecent(): void { this.recent = []; this.write(RECENT_KEY, []); }

  private remember(): void {
    const to = this.destination.trim();
    if (!to) return;
    const from = this.origin.trim();
    this.recent = [{ to, from, mode: this.mode, at: Date.now() }, ...this.recent.filter((r) => r.to.toLowerCase() !== to.toLowerCase() || r.from !== from)].slice(0, 12);
    this.write(RECENT_KEY, this.recent);
  }

  ago(at: number): string {
    const min = Math.round((Date.now() - at) / 60000);
    if (min < 1) return 'agora';
    if (min < 60) return `há ${min} min`;
    const h = Math.round(min / 60);
    if (h < 24) return `há ${h} h`;
    return new Date(at).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' });
  }

  /** menu do mapa: claro, escuro, satélite ou Waze ao vivo */
  pickLayer(kind: 'map' | 'dark' | 'sat' | 'waze'): void {
    this.menu = false;
    if (kind === 'waze') { this.setProvider('waze'); return; }
    this.provider = 'lucky';
    this.satellite = kind === 'sat';
    if (kind !== 'sat') { this.style = kind; this.write(STYLE_KEY, kind); }
    this.write(SAT_KEY, this.satellite);
    this.setBase();
    this.render();
  }

  toggleSatellite(): void { this.satellite = !this.satellite; this.write(SAT_KEY, this.satellite); this.setBase(); this.render(); }

  zoomBy(step: number): void { if (step > 0) this.map?.zoomIn(); else this.map?.zoomOut(); }

  fullscreen(el: HTMLElement): void {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void el.requestFullscreen?.().catch(() => undefined);
    setTimeout(() => this.map?.invalidateSize(), 300);
  }

  get layerLabel(): { title: string; sub: string } {
    if (this.provider === 'waze') return { title: 'Waze', sub: 'Ao vivo' };
    if (this.transitView) return { title: 'Ônibus', sub: 'Google' };
    return { title: this.satellite ? 'Satélite' : this.style === 'dark' ? 'Escuro' : 'Mapa', sub: 'LUCKY' };
  }

  // ---------- Mapa próprio (Leaflet) ----------
  @ViewChild('lmap', { static: true }) private lmapEl!: ElementRef<HTMLElement>;
  private map?: L.Map;
  private baseLayers: L.TileLayer[] = [];
  private readonly routeLayer = L.layerGroup();
  private readonly pinLayer = L.layerGroup();
  private readonly meLayer = L.layerGroup();
  private resize?: ResizeObserver;
  /** pontos do trajeto (origem, destino e paradas) já com coordenadas */
  private points: LatLon[] = [];

  /** transporte público: horários vêm do Google (mostrado por cima do mapa) */
  get transitView(): boolean { return this.provider === 'lucky' && this.mode === 'r' && !!this.destination.trim(); }

  ngAfterViewInit(): void {
    this.zone.runOutsideAngular(() => {
      const map = L.map(this.lmapEl.nativeElement, { zoomControl: false, attributionControl: true, worldCopyJump: true });
      map.attributionControl.setPrefix(false);
      map.setView(this.coords ? [this.coords.lat, this.coords.lon] : [-15.8, -47.9], this.coords ? 14 : 4);
      this.routeLayer.addTo(map);
      this.pinLayer.addTo(map);
      this.meLayer.addTo(map);
      map.on('click', (e: L.LeafletMouseEvent) => this.zone.run(() => this.mapClick(e.latlng)));
      this.map = map;
      this.setBase();
      this.resize = new ResizeObserver(() => map.invalidateSize());
      this.resize.observe(this.lmapEl.nativeElement);
    });
    this.drawMe();
    this.draw(true);
  }

  private setBase(): void {
    const map = this.map;
    if (!map) return;
    this.baseLayers.forEach((l) => l.remove());
    const osm = '© OpenStreetMap';
    this.baseLayers = this.satellite
      ? [
        L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', { maxZoom: 19, attribution: 'Imagens © Esri' }),
        L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}', { maxZoom: 19 }),
      ]
      : [L.tileLayer(`https://{s}.basemaps.cartocdn.com/rastertiles/${this.style === 'dark' ? 'dark_all' : 'voyager'}/{z}/{x}/{y}{r}.png`, { maxZoom: 20, subdomains: 'abcd', attribution: `${osm} · © CARTO` })];
    this.baseLayers.forEach((l) => l.addTo(map).bringToBack());
  }

  /** Desenha as rotas (a escolhida por cima, as outras clicáveis) e os pinos do trajeto. */
  private draw(fit = false): void {
    const map = this.map;
    if (!map) return;
    this.routeLayer.clearLayers();
    this.pinLayer.clearLayers();
    const showRoute = this.provider === 'lucky' && this.mode !== 'r' && !!this.destination.trim();
    const order = this.options.map((_, i) => i).filter((i) => i !== this.chosen).concat(showRoute && this.options[this.chosen] ? [this.chosen] : []);
    if (showRoute) {
      for (const i of order) {
        const o = this.options[i];
        if (!o?.path.length) continue;
        const on = i === this.chosen;
        L.polyline(o.path, { color: on ? '#0b3d91' : '#5b7aa8', weight: on ? 10 : 8, opacity: on ? 0.9 : 0.7, bubblingMouseEvents: false, interactive: false }).addTo(this.routeLayer);
        const line = L.polyline(o.path, { color: on ? '#3b82f6' : '#9fbfe8', weight: on ? 6 : 5, opacity: 1, bubblingMouseEvents: false, className: 'rt-line' }).addTo(this.routeLayer);
        line.on('click', () => this.zone.run(() => this.choose(i)));
        // balão com o tempo (como no Google): toque também escolhe a rota
        line.bindTooltip(`${this.fmtMin(o.minutes)}<small>${this.fmtKm(o.km)}</small>`, { permanent: true, direction: 'center', className: `rt-tip${on ? ' on' : ''}`, interactive: true });
        const mid = o.path[Math.floor(o.path.length * (on ? 0.5 : 0.62))];
        line.openTooltip(mid);
      }
    }
    // pinos: origem (círculo) e destinos (pino vermelho numerado se houver paradas)
    if (this.provider === 'lucky' && this.points.length >= 2) {
      const [from, ...dests] = this.points;
      L.circleMarker([from.lat, from.lon], { radius: 7, color: '#0f172a', weight: 3, fillColor: '#fff', fillOpacity: 1, bubblingMouseEvents: false }).addTo(this.pinLayer);
      dests.forEach((d, i) => L.marker([d.lat, d.lon], { icon: pinIcon(dests.length > 1 ? String(i + 1) : ''), bubblingMouseEvents: false, keyboard: false }).addTo(this.pinLayer));
    }
    if (fit) {
      const path = showRoute ? this.options[this.chosen]?.path : undefined;
      const bounds = path?.length ? L.latLngBounds(path) : this.points.length >= 2 ? L.latLngBounds(this.points.map((p) => [p.lat, p.lon] as [number, number])) : null;
      if (bounds) map.fitBounds(bounds, { paddingTopLeft: [40, 80], paddingBottomRight: [80, 90], maxZoom: 16 });
    }
  }

  /** bolinha azul: onde você está */
  private drawMe(): void {
    this.meLayer.clearLayers();
    if (!this.coords) return;
    const at: [number, number] = [this.coords.lat, this.coords.lon];
    L.circleMarker(at, { radius: 16, stroke: false, fillColor: '#3b82f6', fillOpacity: 0.18, interactive: false }).addTo(this.meLayer);
    L.circleMarker(at, { radius: 7, color: '#fff', weight: 3, fillColor: '#2563eb', fillOpacity: 1, interactive: false }).addTo(this.meLayer);
  }

  /** Toque no mapa: "Ir até aqui" / "Sair daqui" (com o endereço do ponto). */
  private mapClick(at: L.LatLng): void {
    if (!this.map || this.provider !== 'lucky') return;
    const coord = `${at.lat.toFixed(5)},${at.lng.toFixed(5)}`;
    const box = document.createElement('div');
    box.className = 'mp-pop';
    const title = document.createElement('strong');
    title.textContent = 'Ponto no mapa';
    const sub = document.createElement('small');
    sub.textContent = coord;
    const row = document.createElement('div');
    const button = (label: string, run: () => void) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = label;
      b.onclick = () => this.zone.run(() => { this.map?.closePopup(); run(); });
      row.appendChild(b);
    };
    let name = coord;
    const use = (field: 'origin' | 'destination') => {
      this.setVal(field, name);
      this.known.set(fold(name), { lat: at.lat, lon: at.lng });
      if (this.destination.trim()) { if (this.coords || this.origin) this.go(); else this.locate(() => this.go()); }
    };
    button('Ir até aqui', () => use('destination'));
    button('Sair daqui', () => use('origin'));
    box.append(title, sub, row);
    L.popup({ closeButton: true, className: 'mp-popup', offset: [0, -4] }).setLatLng(at).setContent(box).openOn(this.map);
    // nome do lugar (rua, bairro, cidade)
    void fetch(`https://photon.komoot.io/reverse?lat=${at.lat.toFixed(5)}&lon=${at.lng.toFixed(5)}&limit=1`).then((x) => x.json()).then((r: { features?: PhotonFeature[] }) => {
      const s = r.features?.[0] ? toSuggestion(r.features[0]) : null;
      if (!s) return;
      name = s.value;
      title.textContent = s.label;
      sub.textContent = s.detail || coord;
    }).catch(() => undefined);
  }

  /** Toque num passo do "Detalhes": o mapa vai até ele. */
  focusStep(step: RouteStep): void {
    if (step.at) this.map?.flyTo([step.at.lat, step.at.lon], 17, { duration: 0.6 });
  }

  fmtMin(m: number): string {
    if (m < 60) return `${m} min`;
    const h = Math.floor(m / 60);
    const r = m % 60;
    return r ? `${h} h ${r} min` : `${h} h`;
  }

  fmtKm(km: number): string { return km < 10 ? `${km.toFixed(1).replace('.', ',')} km` : `${Math.round(km)} km`; }

  ngOnInit(): void {
    const pending = this.hub.mapQuery;
    this.hub.mapQuery = '';
    if (pending) { this.destination = this.placeAddress(pending); this.mode = this.hub.mapMode; this.origin = this.hub.mapFrom ? this.placeAddress(this.hub.mapFrom) : ''; this.hub.mapFrom = ''; }
    this.locate(() => (pending ? this.go() : this.render()));
    this.render();
    // voz: "Lucky, rota até o shopping" com a tela já aberta
    this.hub.mapRoute = (to, mode, from) => {
      this.provider = 'lucky';
      this.origin = from ? this.placeAddress(from) : '';
      this.destination = this.placeAddress(to);
      this.mode = mode;
      if (this.coords || this.origin) this.go(); else this.locate(() => this.go());
    };
  }

  ngOnDestroy(): void { this.hub.mapRoute = undefined; clearTimeout(this.acTimer); this.resize?.disconnect(); this.map?.remove(); }

  // ---------- Autocomplete de endereços (lugares salvos, recentes e busca do OpenStreetMap) ----------
  ac: { field: Field; items: Suggestion[]; active: number } | null = null;
  private acTimer?: ReturnType<typeof setTimeout>;
  private acSeq = 0;

  /** Digitou no campo: mostra na hora os lugares salvos/recentes e, logo depois, endereços de verdade. */
  onType(field: Field): void {
    const q = this.val(field).trim();
    clearTimeout(this.acTimer);
    const seq = ++this.acSeq;
    if (q.length < 2) { this.ac = null; return; }
    const local = this.localSuggestions(q);
    this.ac = { field, items: local, active: -1 };
    if (q.length < 3) return;
    this.acTimer = setTimeout(() => void this.searchAddress(q, field, seq, local), 280);
  }

  private localSuggestions(q: string): Suggestion[] {
    const n = fold(q);
    const saved = this.places
      .filter((p) => fold(p.name).includes(n) || fold(p.address).includes(n))
      .map((p) => ({ label: p.name, detail: p.address, value: p.address, icon: p.icon }));
    const seen = new Set(saved.map((s) => fold(s.value)));
    const recent = this.recent
      .filter((r) => fold(r.to).includes(n) && !seen.has(fold(r.to)) && seen.add(fold(r.to)))
      .slice(0, 3)
      .map((r) => ({ label: r.to, detail: 'Recente', value: r.to, icon: 'time-outline' }));
    return [...saved.slice(0, 3), ...recent];
  }

  private async searchAddress(q: string, field: Field, seq: number, local: Suggestion[]): Promise<void> {
    const near = this.coords ? `&lat=${this.coords.lat.toFixed(2)}&lon=${this.coords.lon.toFixed(2)}` : '';
    try {
      const r = await fetch(`https://photon.komoot.io/api/?q=${encodeURIComponent(q)}&limit=7${near}`).then((x) => x.json()) as { features?: PhotonFeature[] };
      if (seq !== this.acSeq) return;
      const seen = new Set(local.map((s) => fold(s.value)));
      const found = (r.features ?? []).map(toSuggestion).filter((s): s is Suggestion => !!s && !seen.has(fold(s.value)) && !!seen.add(fold(s.value)));
      this.ac = { field, items: [...local, ...found].slice(0, 8), active: -1 };
    } catch { /* sem internet: ficam só os locais */ }
    this.cd.detectChanges();
  }

  /** Setas para escolher, Enter confirma, Esc fecha. */
  onAcKey(event: KeyboardEvent, field: Field): void {
    const ac = this.ac;
    // campo de várias linhas: Enter não quebra linha — escolhe a sugestão marcada ou traça a rota
    if (event.key === 'Enter' && !(ac && ac.field === field && ac.active >= 0)) {
      event.preventDefault();
      this.ac = null;
      if (this.destination.trim()) this.go();
      return;
    }
    if (!ac || ac.field !== field || !ac.items.length) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      ac.active = (ac.active + step + ac.items.length) % ac.items.length;
    } else if (event.key === 'Enter' && ac.active >= 0) {
      event.preventDefault();
      this.pickSuggestion(ac.items[ac.active]);
    } else if (event.key === 'Escape') {
      this.ac = null;
    }
  }

  pickSuggestion(s: Suggestion): void {
    const field = this.ac?.field ?? 'destination';
    this.setVal(field, s.value);
    if (s.lat !== undefined && s.lon !== undefined) this.known.set(fold(s.value), { lat: s.lat, lon: s.lon });
    this.ac = null;
    clearTimeout(this.acTimer);
    this.acSeq++;
    // escolheu o destino: já traça a rota
    if (field !== 'origin') { if (this.coords || this.origin) this.go(); else this.locate(() => this.go()); }
  }

  /** X dentro do campo: apaga e deixa o cursor nele para digitar outro. */
  clearField(field: Field, el: HTMLTextAreaElement): void {
    this.setVal(field, '');
    this.ac = null;
    this.acSeq++;
    clearTimeout(this.acTimer);
    el.value = '';
    this.fit(el);
    el.focus();
  }

  /** O campo cresce com o texto (nome longo quebra em até 3 linhas em vez de sumir). */
  fit(el: HTMLTextAreaElement): void {
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight + 2, 92)}px`;
  }

  /** Texto trocado sem digitar (sugestão, inverter, voz, histórico): reajusta a altura. */
  @ViewChildren('fo, fd, fs') private fields?: QueryList<ElementRef<HTMLTextAreaElement>>;
  private fitted = '';
  ngAfterViewChecked(): void {
    const key = [this.origin, this.destination, ...this.stops].join('\u0000');
    if (key === this.fitted || !this.fields) return;
    this.fitted = key;
    // depois do ngModel escrever o valor no campo
    queueMicrotask(() => this.fields?.forEach((f) => this.fit(f.nativeElement)));
  }

  closeAc(): void { setTimeout(() => { this.ac = null; this.cd.detectChanges(); }, 120); }

  // ---------- Paradas extras ("Adicionar destino") ----------
  stops: string[] = [];
  /** coordenadas dos endereços escolhidos na lista (não precisa procurar de novo) */
  private readonly known = new Map<string, LatLon>();

  val(field: Field): string { return field === 'origin' ? this.origin : field === 'destination' ? this.destination : this.stops[field] ?? ''; }
  setVal(field: Field, value: string): void {
    if (field === 'origin') this.origin = value;
    else if (field === 'destination') this.destination = value;
    else this.stops = this.stops.map((s, i) => (i === field ? value : s));
  }
  setStop(i: number, value: string): void { this.setVal(i, value); }
  addStop(): void { if (this.stops.length < 3) this.stops = [...this.stops, '']; }
  removeStop(i: number): void { this.stops = this.stops.filter((_, k) => k !== i); if (this.byMode.d) this.go(); }

  // ---------- Rotas (tempo de cada modo, alternativas e passo a passo) ----------
  /** tempo da rota mais rápida em cada modo (para as abas do topo) */
  times: Partial<Record<Mode, number>> = {};
  options: RouteOption[] = [];
  chosen = 0;
  details = -1;
  routing = false;
  routeError = '';
  private byMode: Partial<Record<Mode, RouteOption[]>> = {};
  private routeSeq = 0;

  get modeIcon(): string { return this.modes.find((m) => m.id === this.mode)?.icon ?? 'car-sport'; }

  get hasRoute(): boolean { return this.routing || this.options.length > 0 || !!this.routeError || Object.keys(this.times).length > 0; }

  private async plan(): Promise<void> {
    const seq = ++this.routeSeq;
    this.routing = true;
    this.routeError = '';
    this.options = [];
    this.byMode = {};
    this.times = {};
    this.chosen = 0;
    this.details = -1;
    this.cd.detectChanges();
    const texts = [this.origin.trim() || this.here, this.destination.trim(), ...this.stops.map((s) => s.trim()).filter(Boolean)];
    if (!texts[0]) { this.routing = false; this.routeError = 'Digite a origem ou permita a localização.'; this.cd.detectChanges(); return; }
    try {
      const points = await Promise.all(texts.map((t) => this.known.get(fold(t)) ?? geocode(t, this.coords)));
      if (seq !== this.routeSeq) return;
      const missing = points.findIndex((p) => !p);
      if (missing >= 0) throw new Error(`Não encontrei “${texts[missing]}”. Escolha um endereço da lista.`);
      const pts = points as LatLon[];
      this.points = pts;
      const profiles: Array<[Mode, Profile]> = [['d', 'car'], ['w', 'foot'], ['b', 'bike']];
      await Promise.all(profiles.map(async ([mode, profile]) => {
        const list = await findRoutes(profile, pts).catch(() => [] as RouteOption[]);
        if (seq !== this.routeSeq) return;
        this.byMode[mode] = list;
        if (list[0]) this.times[mode] = list[0].minutes;
        if (mode === this.mode) { this.options = list; this.applyChosen(); this.draw(true); }
        this.cd.detectChanges();
      }));
      if (seq !== this.routeSeq) return;
      if (this.mode !== 'r' && !this.options.length) this.routeError = 'Não achei rota para esse trajeto.';
    } catch (e) {
      if (seq === this.routeSeq) this.routeError = (e as Error)?.message?.startsWith('Não') ? (e as Error).message : 'Sem conexão com o serviço de rotas agora.';
    }
    if (seq === this.routeSeq) { this.routing = false; this.cd.detectChanges(); }
  }

  private applyChosen(): void {
    const o = this.options[this.chosen];
    this.routeMin = o?.minutes ?? null;
    this.routeKm = o?.km ?? null;
    this.arrival = o ? new Date(Date.now() + o.minutes * 60000).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }) : '';
  }

  /** Toque numa alternativa: mostra ela no mapa. */
  choose(i: number): void {
    if (i === this.chosen) return;
    this.chosen = i;
    this.details = -1;
    this.applyChosen();
    this.render();
  }

  toggleDetails(i: number): void { this.choose(i); this.details = this.details === i ? -1 : i; }

  optionNote(i: number): string {
    if (i === 0) return this.options.length > 1 ? 'Rota mais rápida (estimativa sem trânsito)' : 'Estimativa sem trânsito';
    const extra = this.options[i].minutes - this.options[0].minutes;
    return extra > 0 ? `${extra} min a mais que a mais rápida` : 'Tempo parecido, outro caminho';
  }

  fmtStep(m: number): string { return m >= 1000 ? `${(m / 1000).toFixed(1).replace('.', ',')} km` : m >= 50 ? `${Math.round(m / 10) * 10} m` : ''; }

  /** X do topo: fecha a rota e volta ao mapa. */
  closeRoute(): void {
    this.routeSeq++;
    this.destination = '';
    this.stops = [];
    this.options = [];
    this.byMode = {};
    this.times = {};
    this.routing = false;
    this.routeError = '';
    this.routeMin = this.routeKm = null;
    this.arrival = '';
    this.points = [];
    this.render();
  }

  /** Link da rota no Google Maps (copiar ou abrir no celular). */
  private googleLink(): string {
    const enc = encodeURIComponent;
    const travel = { d: 'driving', w: 'walking', b: 'bicycling', r: 'transit' }[this.mode];
    const all = [this.destination.trim(), ...this.stops.map((s) => s.trim()).filter(Boolean)];
    const dest = all.pop() ?? '';
    const origin = this.origin.trim() || this.here;
    return `https://www.google.com/maps/dir/?api=1${origin ? `&origin=${enc(origin)}` : ''}&destination=${enc(dest)}${all.length ? `&waypoints=${enc(all.join('|'))}` : ''}&travelmode=${travel}`;
  }

  copyLink(): void {
    const link = this.googleLink();
    void navigator.clipboard?.writeText(link).then(() => this.flash('Link da rota copiado.'), () => window.prompt('Copie o link:', link));
  }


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
      (pos) => { this.coords = { lat: pos.coords.latitude, lon: pos.coords.longitude }; this.locating = false; this.drawMe(); then?.(); this.cd.detectChanges(); },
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
    this.routeMin = null;
    this.routeKm = null;
    this.arrival = '';
    this.menu = false;
    if (this.provider === 'waze') { this.render(); return; }
    this.remember();
    if (this.destination.trim()) void this.plan();
    this.render();
  }

  /**
   * Atualiza a tela do mapa. O mapa é o do LUCKY; por cima dele só entram o Waze (alertas ao
   * vivo) e, na aba Transporte, as linhas de ônibus do Google (o OpenStreetMap não tem horários).
   */
  render(fit = false): void {
    const enc = encodeURIComponent;
    let src = '';
    if (this.provider === 'waze') {
      const c = this.coords ?? { lat: -15.7942, lon: -47.8822 };
      src = `https://embed.waze.com/iframe?zoom=${this.coords ? 14 : 5}&lat=${c.lat}&lon=${c.lon}&ct=livemap&pin=1`;
    } else if (this.transitView) {
      const from = this.origin.trim() || this.here;
      const dests = [this.destination.trim(), ...this.stops.map((s) => s.trim()).filter(Boolean)].map(enc);
      src = `https://maps.google.com/maps?${from ? `saddr=${enc(from)}&` : ''}daddr=${dests.join('+to:')}&dirflg=r&output=embed`;
    }
    this.url = src ? this.sanitizer.bypassSecurityTrustResourceUrl(src) : null;
    this.draw(fit);
    this.cd.detectChanges();
  }

  /** Aba do topo: troca o modo usando as rotas já calculadas (sem procurar de novo). */
  setMode(mode: Mode): void {
    if (mode === this.mode) return;
    this.mode = mode;
    if (!this.destination.trim()) { this.render(); return; }
    if (this.routing || Object.keys(this.byMode).length) {
      this.options = this.byMode[mode] ?? [];
      this.chosen = 0;
      this.details = -1;
      this.applyChosen();
      this.routeError = mode !== 'r' && !this.routing && !this.options.length ? 'Não achei rota para esse trajeto.' : '';
      this.render(true);
      return;
    }
    this.go();
  }
  setProvider(p: 'lucky' | 'waze'): void {
    this.provider = p;
    if (p === 'waze' && !this.coords) this.locate(() => this.render());
    this.render();
  }

  swap(): void {
    // origem vazia = "minha localização": vira a coordenada para não perder o ponto
    const from = this.origin.trim() || this.here;
    this.origin = this.destination;
    this.destination = from;
    this.go();
  }

  centerOnMe(): void { this.locate(() => { if (this.coords) this.map?.flyTo([this.coords.lat, this.coords.lon], 16, { duration: 0.6 }); }); }

  useHere(): void {
    this.origin = '';
    this.locate(() => this.go());
  }

  pick(place: Place): void {
    this.destination = place.address;
    this.provider = 'lucky';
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

/** pino vermelho do destino (com número quando há paradas) */
function pinIcon(label: string): L.DivIcon {
  return L.divIcon({
    className: 'mp-pin',
    html: `<svg viewBox="0 0 24 34" width="28" height="40" aria-hidden="true"><path d="M12 0C5.4 0 0 5.3 0 11.9 0 20.8 12 34 12 34s12-13.2 12-22.1C24 5.3 18.6 0 12 0z" fill="#ea4335" stroke="#a50e0e" stroke-width="1"/><circle cx="12" cy="12" r="${label ? 7 : 4.5}" fill="${label ? '#fff' : '#a50e0e'}"/>${label ? `<text x="12" y="15.5" text-anchor="middle" font-size="10" font-weight="700" fill="#a50e0e">${label}</text>` : ''}</svg>`,
    iconSize: [28, 40],
    iconAnchor: [14, 40],
  });
}
