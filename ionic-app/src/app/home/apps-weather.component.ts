import { ChangeDetectorRef, Component, HostListener, NgZone, OnDestroy, OnInit, inject } from '@angular/core';
import { DomSanitizer, SafeResourceUrl } from '@angular/platform-browser';
import { LuckyUiService } from './lucky-ui.service';
import { LocalWeatherService, wxLabel } from './local-weather.service';
import { WxKind, wxKind } from './wx-icon.component';
import { LuckyGear } from './lucky-face.component';

interface Place { name: string; region: string; lat: number; lon: number; here?: boolean }
interface Hour { at: number; temp: number; rain: number; code: number; isDay: boolean }
interface Day { at: number; code: number; max: number; min: number; rain: number; rainMm: number; uv: number; wind: number; sunrise: number; sunset: number }
interface Now { temp: number; feels: number; humidity: number; precip: number; code: number; isDay: boolean; wind: number; windDir: number; gust: number; pressure: number; clouds: number; uv: number; visibility: number }
interface Alert { level: 'warn' | 'bad'; icon: string; title: string; text: string }

const PLACE_KEY = 'lucky.weather.place';

/** Clima completo no estilo do LUCKY: agora, 7 dias, 24 horas, radar, sol e lua, ventos, alertas e perguntas ao LUCKY. */
@Component({
  selector: 'app-apps-weather',
  templateUrl: 'apps-weather.component.html',
  styleUrls: ['apps-weather.component.scss'],
  standalone: false,
})
export class AppsWeatherComponent implements OnInit, OnDestroy {
  private readonly cd = inject(ChangeDetectorRef);
  private readonly ui = inject(LuckyUiService);
  private readonly wx = inject(LocalWeatherService);
  private readonly zone = inject(NgZone);

  place: Place | null = this.read<Place | null>(PLACE_KEY, null);
  now: Now | null = null;
  hours: Hour[] = [];
  days: Day[] = [];
  /** índice europeu de qualidade do ar (0–100+) */
  aqi: number | null = null;
  loading = false;
  error = '';
  query = '';
  results: Place[] = [];
  selected = 0;
  radarBig = false;
  /** "Ver previsão completa": detalhes dos 7 dias */
  full = false;
  /** barras das ondas de áudio ao lado do microfone (atraso de cada uma) */
  readonly bars = [0, 120, 240, 60, 180, 300, 30];
  /** gotas da chuva animada no card de agora (posição, atraso e velocidade de cada uma) */
  readonly drops = Array.from({ length: 28 }, (_, i) => ({ x: (i * 37 + 7) % 100, delay: (i * 173) % 1400, dur: 650 + ((i * 61) % 500) }));
  answer = '';
  asked = '';
  private searchTimer?: ReturnType<typeof setTimeout>;
  private refresh?: ReturnType<typeof setInterval>;
  readonly label = wxLabel;
  readonly kind = wxKind;
  readonly questions = ['Vai chover hoje?', 'Preciso de guarda-chuva?', 'Como fica amanhã?', 'E o fim de semana?'];

  private readonly sanitizer = inject(DomSanitizer);

  /** mapa de chuva ao vivo (Windy, sem chave) centrado no lugar escolhido */
  private radarFor = '';
  private radarSafe: SafeResourceUrl | null = null;
  get radarUrl(): SafeResourceUrl | null {
    const p = this.place;
    if (!p) return null;
    const key = `${p.lat.toFixed(2)},${p.lon.toFixed(2)},${this.radarBig}`;
    if (key !== this.radarFor) {
      this.radarFor = key;
      const zoom = this.radarBig ? 7 : 5;
      const lat = p.lat.toFixed(3);
      const lon = p.lon.toFixed(3);
      this.radarSafe = this.sanitizer.bypassSecurityTrustResourceUrl(
        `https://embed.windy.com/embed2.html?lat=${lat}&lon=${lon}&detailLat=${lat}&detailLon=${lon}&zoom=${zoom}&level=surface&overlay=rain&product=ecmwf&menu=&message=&marker=true&calendar=now&pressure=&type=map&location=coordinates&detail=&metricWind=km%2Fh&metricTemp=%C2%B0C&radarRange=-1`,
      );
    }
    return this.radarSafe;
  }

  ngOnInit(): void {
    this.wx.start();
    if (this.place && !this.place.here) void this.load();
    else this.useHere();
    this.refresh = setInterval(() => { if (!document.hidden && this.place) void this.load(true); }, 15 * 60000);
  }

  ngOnDestroy(): void { clearInterval(this.refresh); clearTimeout(this.searchTimer); clearTimeout(this.talkTimer); }

  // ---------- lugar ----------
  useHere(): void {
    this.results = [];
    this.query = '';
    const c = this.wx.coordsNow;
    const done = (lat: number, lon: number) => {
      this.place = { name: this.wx.now?.city || 'Sua localização', region: '', lat, lon, here: true };
      this.write(PLACE_KEY, this.place);
      void this.load();
    };
    // sempre pede a posição atual ao aparelho (com "Localizando…"); a guardada só entra se negar/falhar
    if (!navigator.geolocation) { if (c) done(c.lat, c.lon); else this.error = 'Este aparelho não informa a localização. Busque uma cidade.'; return; }
    this.locating = true;
    this.error = '';
    this.cd.detectChanges();
    navigator.geolocation.getCurrentPosition(
      (p) => { this.locating = false; done(p.coords.latitude, p.coords.longitude); },
      () => {
        this.locating = false;
        if (c) done(c.lat, c.lon);
        else this.error = 'Permita a localização no navegador (cadeado ao lado do endereço) ou busque uma cidade.';
        this.cd.detectChanges();
      },
      { enableHighAccuracy: false, timeout: 10000, maximumAge: 60000 },
    );
  }
  locating = false;

  onSearch(): void {
    clearTimeout(this.searchTimer);
    const q = this.query.trim();
    if (q.length < 2) { this.results = []; return; }
    this.searchTimer = setTimeout(async () => {
      try {
        const r = await fetch(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(q)}&count=6&language=pt&format=json`).then((x) => x.json()) as { results?: Array<{ name: string; admin1?: string; country?: string; latitude: number; longitude: number }> };
        this.results = (r.results ?? []).map((p) => ({ name: p.name, region: [p.admin1, p.country].filter(Boolean).join(', '), lat: p.latitude, lon: p.longitude }));
      } catch { this.results = []; }
      this.cd.detectChanges();
    }, 250);
  }

  choose(p: Place): void {
    this.place = p;
    this.results = [];
    this.query = '';
    this.write(PLACE_KEY, p);
    void this.load();
  }

  /** "Arcos - MG" (sigla do estado quando der) */
  get placeTitle(): string {
    const p = this.place;
    if (!p) return '';
    // minha localização: o estado vem da leitura do clima ("MG"); cidade buscada: do nome do estado
    const uf = (p.here ? this.wx.now?.uf : '') || UF[p.region.split(',')[0]?.trim()] || '';
    return uf ? `${p.name} - ${uf}` : p.name;
  }

  // ---------- dados ----------
  async load(quiet = false): Promise<void> {
    const p = this.place;
    if (!p) return;
    if (!quiet) { this.loading = true; this.error = ''; this.cd.detectChanges(); }
    const at = `latitude=${p.lat.toFixed(3)}&longitude=${p.lon.toFixed(3)}`;
    const url = `https://api.open-meteo.com/v1/forecast?${at}`
      + '&current=temperature_2m,apparent_temperature,relative_humidity_2m,precipitation,weather_code,is_day,wind_speed_10m,wind_direction_10m,wind_gusts_10m,pressure_msl,cloud_cover,uv_index,visibility'
      + '&hourly=temperature_2m,precipitation_probability,weather_code,is_day&forecast_hours=25'
      + '&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,precipitation_sum,uv_index_max,wind_speed_10m_max,sunrise,sunset&forecast_days=7'
      + '&timezone=auto&timeformat=unixtime';
    try {
      const [r, air] = await Promise.all([
        fetch(url).then((x) => x.json()),
        fetch(`https://air-quality-api.open-meteo.com/v1/air-quality?${at}&current=european_aqi`).then((x) => x.json()).catch(() => null),
      ]);
      const c = r.current;
      this.now = {
        temp: c.temperature_2m, feels: c.apparent_temperature, humidity: c.relative_humidity_2m, precip: c.precipitation ?? 0, code: c.weather_code,
        isDay: c.is_day !== 0, wind: c.wind_speed_10m, windDir: c.wind_direction_10m, gust: c.wind_gusts_10m, pressure: c.pressure_msl,
        clouds: c.cloud_cover, uv: c.uv_index ?? 0, visibility: c.visibility ?? 0,
      };
      const h = r.hourly;
      this.hours = (h.time as number[]).slice(1, 25).map((t, i) => ({ at: t * 1000, temp: h.temperature_2m[i + 1], rain: h.precipitation_probability[i + 1] ?? 0, code: h.weather_code[i + 1], isDay: h.is_day[i + 1] !== 0 }));
      const d = r.daily;
      this.days = (d.time as number[]).map((t, i) => ({
        at: t * 1000, code: d.weather_code[i], max: d.temperature_2m_max[i], min: d.temperature_2m_min[i], rain: d.precipitation_probability_max[i] ?? 0,
        rainMm: d.precipitation_sum[i] ?? 0, uv: d.uv_index_max[i] ?? 0, wind: d.wind_speed_10m_max[i] ?? 0, sunrise: d.sunrise[i] * 1000, sunset: d.sunset[i] * 1000,
      }));
      this.aqi = typeof air?.current?.european_aqi === 'number' ? air.current.european_aqi : null;
      if (p.here && this.wx.now?.city && p.name !== this.wx.now.city) { p.name = this.wx.now.city; this.write(PLACE_KEY, p); }
      this.error = '';
      this.answer = '';
    } catch {
      if (!this.now) this.error = 'Sem conexão com a previsão do tempo agora.';
    }
    this.loading = false;
    this.cd.detectChanges();
  }

  /** Esc fecha o radar ampliado */
  @HostListener('document:keydown.escape')
  closeRadar(): void { if (this.radarBig) this.toggleRadar(); }

  toggleRadar(): void { this.radarBig = !this.radarBig; }

  // ---------- gráfico das 24 horas ----------
  // A linha ocupa a largura toda (as 24 colunas dividem o espaço); faixa da linha: 0–100 de altura
  private y(t: number): number {
    const temps = this.hours.map((h) => h.temp);
    const lo = Math.min(...temps);
    const hi = Math.max(...temps);
    // 40%–88% da faixa: a temperatura (escrita acima do ponto) nunca encosta no horário
    return 88 - ((t - lo) / Math.max(1, hi - lo)) * 48;
  }
  /** pontos da linha em 0–1000 × 0–100 (o SVG estica para a largura disponível) */
  get linePoints(): string {
    const n = Math.max(1, this.hours.length);
    return this.hours.map((h, i) => `${(((i + 0.5) / n) * 1000).toFixed(1)},${this.y(h.temp).toFixed(1)}`).join(' ');
  }
  /** altura do ponto dentro da faixa, em % */
  dotY(h: Hour): number { return this.y(h.temp); }

  // ---------- sol e lua ----------
  get sunProgress(): number {
    const d = this.days[0];
    if (!d) return 0;
    return Math.min(100, Math.max(0, ((Date.now() - d.sunrise) / (d.sunset - d.sunrise)) * 100));
  }

  /** fase da lua pela data (ciclo de 29,53 dias a partir de uma lua nova conhecida) */
  get moon(): { name: string; img: string; lit: number } {
    const days = (Date.now() - Date.UTC(2000, 0, 6, 18, 14)) / 86400000;
    const age = ((days % 29.530588) + 29.530588) % 29.530588;
    const phases = [
      ['Lua nova', 'New moon'], ['Crescente', 'Waxing crescent moon'], ['Quarto crescente', 'First quarter moon'], ['Crescente gibosa', 'Waxing gibbous moon'],
      ['Lua cheia', 'Full moon'], ['Minguante gibosa', 'Waning gibbous moon'], ['Quarto minguante', 'Last quarter moon'], ['Minguante', 'Waning crescent moon'],
    ];
    const [name, img] = phases[Math.round((age / 29.530588) * 8) % 8];
    return { name, img, lit: Math.round(((1 - Math.cos((age / 29.530588) * 2 * Math.PI)) / 2) * 100) };
  }

  // ---------- alertas (calculados da previsão) ----------
  get alerts(): Alert[] {
    const n = this.now;
    const t = this.days[0];
    if (!n || !t) return [];
    const list: Alert[] = [];
    const storm = this.hours.slice(0, 12).find((h) => h.code >= 95);
    if (n.code >= 95 || storm) list.push({ level: 'bad', icon: 'thunderstorm', title: 'Tempestade', text: storm ? `Raios e chuva forte por volta das ${this.hour(storm.at)}.` : 'Tempestade agora na região.' });
    if (t.rainMm >= 20) list.push({ level: 'bad', icon: 'rainy', title: 'Chuva forte', text: `Até ${Math.round(t.rainMm)} mm hoje.` });
    else if (t.rain >= 70) list.push({ level: 'warn', icon: 'umbrella', title: 'Chuva provável', text: `${t.rain}% de chance hoje. Leve guarda-chuva.` });
    if (Math.max(n.gust, t.wind) >= 50) list.push({ level: Math.max(n.gust, t.wind) >= 70 ? 'bad' : 'warn', icon: 'flag', title: 'Ventania', text: `Rajadas de até ${Math.round(Math.max(n.gust, t.wind))} km/h.` });
    if (t.uv >= 8) list.push({ level: t.uv >= 11 ? 'bad' : 'warn', icon: 'sunny', title: 'UV muito alto', text: `Índice ${Math.round(t.uv)}: evite sol das 10h às 16h.` });
    if (t.max >= 35) list.push({ level: 'warn', icon: 'thermometer', title: 'Calor forte', text: `Máxima de ${Math.round(t.max)}°C. Beba água.` });
    if (t.min <= 5) list.push({ level: 'warn', icon: 'snow', title: 'Frio intenso', text: `Mínima de ${Math.round(t.min)}°C.` });
    if (n.humidity <= 30) list.push({ level: 'warn', icon: 'water', title: 'Ar seco', text: `Umidade de ${n.humidity}%. Hidrate-se.` });
    return list;
  }

  // ---------- LUCKY meteorológico ----------
  /** boca mexendo enquanto ele fala a resposta */
  talking = false;
  private talkTimer?: ReturnType<typeof setTimeout>;

  /** acessório do LUCKY: guarda-chuva (chuva), óculos (sol forte), cachecol (frio) */
  get gear(): LuckyGear {
    const n = this.now;
    const t = this.days[0];
    if (!n || !t) return 'none';
    if (n.code >= 51 || t.rain >= 60) return 'umbrella';
    if (n.temp <= 14) return 'scarf';
    if (n.isDay && n.code <= 2) return 'sunglasses';
    return 'none';
  }

  private mouth(text: string): void {
    this.talking = true;
    clearTimeout(this.talkTimer);
    // ~14 caracteres por segundo, como a voz do LUCKY
    this.talkTimer = setTimeout(() => { this.talking = false; this.cd.detectChanges(); }, Math.min(15000, 900 + text.length * 70));
  }
  ask(q: string): void {
    this.asked = q;
    this.answer = this.answerFor(q);
    this.ui.previewVoice(this.answer);
    this.mouth(this.answer);
  }

  private answerFor(q: string): string {
    const t = this.days[0];
    const a = this.days[1];
    const where = this.place?.name ? ` em ${this.place.name}` : '';
    if (!t) return 'Ainda estou buscando a previsão.';
    const nextRain = this.hours.find((h) => h.rain >= 50);
    if (/amanh/i.test(q) && a) return `Amanhã${where}: ${wxLabel(a.code).toLowerCase()}, entre ${this.round(a.min)} e ${this.round(a.max)} graus${a.rain >= 30 ? `, com ${a.rain}% de chance de chuva` : ', sem previsão de chuva'}.`;
    if (/fim de semana/i.test(q)) {
      const wk = this.days.filter((d) => [0, 6].includes(new Date(d.at).getDay()));
      if (!wk.length) return 'O fim de semana ainda não entrou na previsão de 7 dias.';
      return wk.map((d) => `${this.dayName(d.at, this.days.indexOf(d))}: ${wxLabel(d.code).toLowerCase()}, até ${this.round(d.max)} graus${d.rain >= 30 ? `, chuva ${d.rain}%` : ''}`).join('. ') + '.';
    }
    if (/guarda/i.test(q)) return t.rain >= 40 ? `Sim! Leve o guarda-chuva: ${t.rain}% de chance de chuva hoje${nextRain ? `, principalmente perto das ${this.hour(nextRain.at)}` : ''}.` : `Pode deixar em casa. A chance de chuva hoje é de ${t.rain}%.`;
    return t.rain >= 40 ? `Sim! Existe previsão de chuva para hoje${where}: ${t.rain}%${nextRain ? `, a partir das ${this.hour(nextRain.at)}` : ''}.` : `Não deve chover hoje${where}. Chance de ${t.rain}%.`;
  }

  /** microfone do LUCKY (o mesmo da barra do topo) */
  talk(): void { this.ui.micTap?.(); }

  speak(): void {
    const n = this.now;
    const t = this.days[0];
    const a = this.days[1];
    if (!n || !t) return;
    const where = this.place?.name ? ` em ${this.place.name}` : '';
    let text = `Agora${where} faz ${this.round(n.temp)} graus, ${wxLabel(n.code, n.isDay).toLowerCase()}, sensação de ${this.round(n.feels)}. Hoje a máxima é ${this.round(t.max)} e a mínima ${this.round(t.min)}`;
    text += t.rain >= 30 ? `, com ${t.rain}% de chance de chuva.` : ', sem previsão de chuva.';
    if (a) text += ` Amanhã: ${wxLabel(a.code).toLowerCase()}, entre ${this.round(a.min)} e ${this.round(a.max)} graus${a.rain >= 30 ? `, chuva ${a.rain}%` : ''}.`;
    this.ui.previewVoice(text);
    this.mouth(text);
  }

  // ---------- textos ----------
  clock(ms: number): string { return new Date(ms).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }); }
  hour(ms: number): string { return `${String(new Date(ms).getHours()).padStart(2, '0')}h`; }
  dayName(ms: number, i: number): string {
    if (i === 0) return 'Hoje';
    if (i === 1) return 'Amanhã';
    const s = new Date(ms).toLocaleDateString('pt-BR', { weekday: 'long' }).replace('-feira', '');
    return s.charAt(0).toUpperCase() + s.slice(1);
  }
  round(n: number): number { return Math.round(n); }
  /** pás do aerogerador: quanto mais vento, mais rápido (segundos por volta) */
  spin(kmh: number): number { return Math.max(0.6, Math.min(8, 24 / Math.max(1, kmh))); }
  windDir(deg: number): string { return ['N', 'NE', 'L', 'SE', 'S', 'SO', 'O', 'NO'][Math.round(deg / 45) % 8]; }
  uvText(uv: number): string { return uv < 3 ? 'Baixo' : uv < 6 ? 'Moderado' : uv < 8 ? 'Alto' : uv < 11 ? 'Muito alto' : 'Extremo'; }
  aqiText(v: number): string { return v <= 20 ? 'Boa' : v <= 40 ? 'Razoável' : v <= 60 ? 'Moderada' : v <= 80 ? 'Ruim' : v <= 100 ? 'Muito ruim' : 'Péssima'; }
  aqiLevel(v: number): string { return v <= 40 ? 'ok' : v <= 60 ? 'warn' : 'bad'; }
  visibility(m: number): string { return m >= 10000 ? '10 km' : m >= 1000 ? `${Math.round(m / 1000)} km` : `${Math.round(m)} m`; }
  sky(n: Now): WxKind { return wxKind(n.code, n.isDay); }

  private read<T>(key: string, fallback: T): T { try { return JSON.parse(localStorage.getItem(key) || 'null') ?? fallback; } catch { return fallback; } }
  private write(key: string, value: unknown): void { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* sem armazenamento */ } }
}

const UF: Record<string, string> = {
  Acre: 'AC', Alagoas: 'AL', Amapá: 'AP', Amazonas: 'AM', Bahia: 'BA', Ceará: 'CE', 'Distrito Federal': 'DF', 'Espírito Santo': 'ES', Goiás: 'GO',
  Maranhão: 'MA', 'Mato Grosso': 'MT', 'Mato Grosso do Sul': 'MS', 'Minas Gerais': 'MG', Pará: 'PA', Paraíba: 'PB', Paraná: 'PR', Pernambuco: 'PE',
  Piauí: 'PI', 'Rio de Janeiro': 'RJ', 'Rio Grande do Norte': 'RN', 'Rio Grande do Sul': 'RS', Rondônia: 'RO', Roraima: 'RR', 'Santa Catarina': 'SC',
  'São Paulo': 'SP', Sergipe: 'SE', Tocantins: 'TO',
};
