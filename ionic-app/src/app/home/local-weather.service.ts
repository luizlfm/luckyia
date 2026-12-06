import { Injectable, NgZone, inject } from '@angular/core';

export interface LocalWeather {
  temp: number;
  feels: number;
  humidity: number;
  precip: number;
  rainChance: number | null;
  code: number;
  isDay: boolean;
  city: string;
  /** sigla do estado ("MG") */
  uf?: string;
  at: number;
}

const KEY = 'lucky.weather.local';

/** Código do tempo (Open-Meteo / WMO) → nome em português. */
export function wxLabel(c: number, isDay = true): string {
  if (c >= 95) return 'Tempestade';
  if (c >= 80 && c <= 82) return 'Pancadas de chuva';
  if (c >= 61 && c <= 67) return 'Chuva';
  if (c >= 51 && c <= 57) return 'Garoa';
  if (c >= 71 && c <= 77) return 'Neve';
  if (c === 45 || c === 48) return 'Neblina';
  if (c === 3) return 'Nublado';
  if (c === 2) return 'Parcialmente nublado';
  if (c === 1) return 'Poucas nuvens';
  return isDay ? 'Ensolarado' : 'Céu limpo';
}

/** Código do tempo → ícone. */
export function wxIcon(c: number, isDay = true): string {
  if (c >= 95) return 'thunderstorm-outline';
  if ((c >= 51 && c <= 67) || (c >= 80 && c <= 82)) return 'rainy-outline';
  if (c >= 71 && c <= 77) return 'snow-outline';
  if (c === 3 || c === 45 || c === 48) return 'cloud-outline';
  if (c === 1 || c === 2) return isDay ? 'partly-sunny-outline' : 'cloudy-night-outline';
  return isDay ? 'sunny-outline' : 'moon-outline';
}
const EVERY = 10 * 60 * 1000;

/** Clima atual do lugar onde o usuário está (localização do navegador + Open-Meteo). */
@Injectable({ providedIn: 'root' })
export class LocalWeatherService {
  private readonly zone = inject(NgZone);
  now: LocalWeather | null = this.cached();
  denied = false;
  private timer?: ReturnType<typeof setInterval>;
  private coords: { lat: number; lon: number } | null = null;
  private city = this.now?.city ?? '';
  private uf = this.now?.uf ?? '';

  start(): void {
    if (this.timer) return;
    this.refresh();
    this.timer = setInterval(() => this.refresh(), EVERY);
  }

  get raining(): boolean { return !!this.now && (this.now.precip > 0.05 || (this.now.code >= 51 && this.now.code <= 67) || (this.now.code >= 80 && this.now.code <= 99)); }

  get label(): string { return this.now ? wxLabel(this.now.code, this.now.isDay) : '—'; }

  get icon(): string {
    if (this.raining && (this.now?.code ?? 0) < 95) return 'rainy-outline';
    return wxIcon(this.now?.code ?? 0, this.now?.isDay ?? true);
  }

  /** posição usada na última leitura (a tela Clima começa por ela) */
  get coordsNow(): { lat: number; lon: number } | null { return this.coords; }

  refresh(): void {
    const run = () => void this.load();
    if (this.coords) { run(); return; }
    if (!navigator.geolocation) return;
    navigator.geolocation.getCurrentPosition(
      (p) => { this.coords = { lat: p.coords.latitude, lon: p.coords.longitude }; this.denied = false; run(); },
      () => { this.zone.run(() => { this.denied = true; }); },
      { enableHighAccuracy: false, timeout: 10000, maximumAge: 30 * 60 * 1000 },
    );
  }

  private async load(): Promise<void> {
    const c = this.coords;
    if (!c) return;
    const lat = c.lat.toFixed(3);
    const lon = c.lon.toFixed(3);
    try {
      const url = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&current=temperature_2m,relative_humidity_2m,apparent_temperature,precipitation,weather_code,is_day&hourly=precipitation_probability&forecast_hours=1&timezone=auto`;
      const r = await fetch(url).then((x) => x.json());
      const cur = r?.current;
      if (!cur || typeof cur.temperature_2m !== 'number') return;
      if (!this.city || !this.uf) { const place = await this.findCity(lat, lon); this.city = place.city || this.city; this.uf = place.uf; }
      const w: LocalWeather = {
        temp: cur.temperature_2m, feels: Math.round(cur.apparent_temperature), humidity: Math.round(cur.relative_humidity_2m),
        precip: cur.precipitation ?? 0, rainChance: r?.hourly?.precipitation_probability?.[0] ?? null,
        code: cur.weather_code ?? 0, isDay: cur.is_day !== 0, city: this.city, uf: this.uf, at: Date.now(),
      };
      this.zone.run(() => { this.now = w; });
      try { localStorage.setItem(KEY, JSON.stringify(w)); } catch { /* sem armazenamento */ }
    } catch { /* sem rede: mantém a última leitura */ }
  }

  /** cidade e sigla do estado ("Arcos", "MG") — o estado evita confundir cidades de mesmo nome */
  private async findCity(lat: string, lon: string): Promise<{ city: string; uf: string }> {
    try {
      const r = await fetch(`https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${lat}&longitude=${lon}&localityLanguage=pt`).then((x) => x.json());
      const code = String(r?.principalSubdivisionCode || '');
      return { city: String(r?.city || r?.locality || '').slice(0, 40), uf: /^BR-[A-Z]{2}$/.test(code) ? code.slice(3) : '' };
    } catch { return { city: '', uf: '' }; }
  }

  private cached(): LocalWeather | null {
    try {
      const w = JSON.parse(localStorage.getItem(KEY) || 'null') as LocalWeather | null;
      return w && Date.now() - w.at < 3 * 60 * 60 * 1000 ? w : null;
    } catch { return null; }
  }
}
