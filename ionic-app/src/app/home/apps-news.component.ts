import { ChangeDetectorRef, Component, ElementRef, OnDestroy, OnInit, inject } from '@angular/core';
import { LuckyUiService } from './lucky-ui.service';
import { LocalWeatherService } from './local-weather.service';
import { MediaHubService } from './media-hub.service';
import { NewsItem, cachedNews, getNews } from './news-client';

interface Topic { id: string; label: string; icon: string }

const TOPIC_KEY = 'lucky.news.topic';

/** Notícias com foto dos portais (g1, ge, CNN, BBC, UOL…) + Google Notícias: categorias, sua cidade e busca. */
@Component({
  selector: 'app-apps-news',
  templateUrl: 'apps-news.component.html',
  styleUrls: ['apps-news.component.scss'],
  standalone: false,
})
export class AppsNewsComponent implements OnInit, OnDestroy {
  private readonly cd = inject(ChangeDetectorRef);
  private readonly ui = inject(LuckyUiService);
  private readonly wx = inject(LocalWeatherService);
  private readonly hub = inject(MediaHubService);
  private readonly host = inject(ElementRef<HTMLElement>);

  readonly topics: Topic[] = [
    { id: 'destaques', label: 'Destaques', icon: 'flame-outline' },
    { id: 'cidade', label: 'Sua cidade', icon: 'location-outline' },
    { id: 'brasil', label: 'Brasil', icon: 'flag-outline' },
    { id: 'mundo', label: 'Mundo', icon: 'globe-outline' },
    { id: 'economia', label: 'Economia', icon: 'trending-up-outline' },
    { id: 'tecnologia', label: 'Tecnologia', icon: 'hardware-chip-outline' },
    { id: 'esportes', label: 'Esportes', icon: 'football-outline' },
    { id: 'entretenimento', label: 'Entretenimento', icon: 'film-outline' },
    { id: 'ciencia', label: 'Ciência', icon: 'flask-outline' },
    { id: 'saude', label: 'Saúde', icon: 'medkit-outline' },
  ];
  topic = this.read(TOPIC_KEY, 'destaques');
  query = '';
  searched = '';
  items: NewsItem[] = [];
  loading = false;
  error = '';
  updatedAt = 0;
  private seq = 0;
  private timer?: ReturnType<typeof setInterval>;

  get city(): string { return this.wx.now?.city ?? ''; }

  ngOnInit(): void {
    this.wx.start();
    void this.load();
    // atualiza sozinho a cada 10 min enquanto a tela está aberta
    this.timer = setInterval(() => { if (!document.hidden) void this.load(true); }, 10 * 60000);
  }

  ngOnDestroy(): void { clearInterval(this.timer); }

  pick(id: string): void {
    this.topic = id;
    this.searched = '';
    this.query = '';
    this.write(TOPIC_KEY, id);
    void this.load();
    // "Ver mais" lá embaixo: volta para o topo das notícias
    (this.host.nativeElement as HTMLElement).scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  search(): void {
    const q = this.query.trim();
    if (!q) return;
    this.searched = q;
    void this.load();
  }

  clearSearch(): void { this.query = ''; this.searched = ''; void this.load(); }

  async load(quiet = false, fresh = false): Promise<void> {
    const seq = ++this.seq;
    let q = this.searched;
    if (!q && this.topic === 'cidade') {
      if (!this.city) { this.loading = false; this.items = []; this.error = this.wx.denied ? 'Permita a localização para ver as notícias da sua cidade.' : 'Descobrindo sua cidade… tente de novo em alguns segundos.'; this.cd.detectChanges(); return; }
      // cidade + estado ("Arcos MG"): sem o estado vinham Arcos de Valdevez, arcos de Canela…
      q = [this.city, this.wx.now?.uf].filter(Boolean).join(' ');
    }
    // já abriu esta aba nesta sessão: mostra na hora e atualiza por trás
    const known = !fresh ? cachedNews({ topic: this.topic, q }) : null;
    if (known && !quiet) {
      this.items = known;
      this.error = '';
      this.loading = false;
      this.columns = [];
      void this.buildColumns(seq);
      quiet = true;
    } else if (!quiet) {
      // aba nova: mostra o carregando na hora (não a lista antiga)
      this.loading = true; this.error = ''; this.items = [];
    }
    this.cd.detectChanges();
    try {
      const list = await getNews({ topic: this.topic, q, fresh });
      if (seq !== this.seq) return;
      this.items = list;
      this.updatedAt = Date.now();
      this.error = list.length ? '' : 'Nenhuma notícia encontrada.';
    } catch {
      if (seq !== this.seq) return;
      if (!quiet || !this.items.length) this.error = 'Não consegui buscar as notícias agora. Verifique a internet e tente de novo.';
    }
    this.loading = false;
    this.cd.detectChanges();
    if (!quiet) this.columns = [];
    void this.buildColumns(seq);
    // pedido de voz ("Lucky, quais as principais notícias?"): lê as manchetes quando chegarem
    if (this.hub.newsSpeak && this.items.length) { this.hub.newsSpeak = false; this.readHeadlines(); }
  }

  open(item: NewsItem): void { window.open(item.link, '_blank', 'noopener'); }

  /**
   * Colunas numeradas no fim (estilo "mais lidas"): em Destaques são Brasil, Esporte e
   * Entretenimento; nas outras categorias, as notícias sem foto divididas em três colunas.
   */
  columns: Array<{ title: string; tone: string; start: number; items: NewsItem[] }> = [];

  private async buildColumns(seq: number): Promise<void> {
    if (!this.searched && this.topic === 'destaques') {
      const groups: Array<[string, string, string]> = [['brasil', 'Brasil', 'red'], ['esportes', 'Esporte', 'green'], ['entretenimento', 'Entretenimento', 'orange']];
      const shown = new Set(this.items.map((n) => n.title));
      const lists = await Promise.all(groups.map(([topic]) => getNews({ topic }).catch(() => [] as NewsItem[])));
      if (seq !== this.seq) return;
      this.columns = groups.map(([, title, tone], i) => ({ title, tone, start: 1, items: lists[i].filter((n) => !shown.has(n.title)).slice(0, 5) })).filter((c) => c.items.length);
    } else {
      const rest = this.noPhoto.slice(0, 15);
      const size = Math.max(1, Math.ceil(rest.length / 3));
      const tones = ['pink', 'cyan', 'amber'];
      this.columns = [0, 1, 2].map((i) => ({ title: '', tone: tones[i], start: i * size + 1, items: rest.slice(i * size, (i + 1) * size) })).filter((c) => c.items.length);
    }
    this.cd.detectChanges();
  }

  /** cor de cada categoria (aba) — a mesma usada nas notícias dessa editoria */
  readonly TONES: Record<string, string> = {
    destaques: '#f472b6', cidade: '#f472b6', brasil: '#f87171', mundo: '#38bdf8', economia: '#fbbf24', tecnologia: '#a78bfa',
    esportes: '#4ade80', entretenimento: '#fb923c', ciencia: '#22d3ee', saude: '#2dd4bf',
  };

  topicTone(id: string): string { return this.TONES[id] ?? '#f472b6'; }

  /** editoria da notícia ("Basquete", "Política", "Minas Gerais"…) → segmento (categoria) */
  segmentOf(section?: string): string {
    const s = (section || '').toLowerCase();
    if (!s) return this.topic === 'destaques' || this.topic === 'cidade' ? 'brasil' : this.topic;
    if (/futebol|basquete|v[oô]lei|t[eê]nis|f[oó]rmula|automobilismo|combate|esporte/.test(s)) return 'esportes';
    if (/economia|agro|neg[oó]cio|carros/.test(s)) return 'economia';
    if (/tecnologia|games/.test(s)) return 'tecnologia';
    if (/mundo/.test(s)) return 'mundo';
    if (/entretenimento|cultura|comportamento/.test(s)) return 'entretenimento';
    if (/ci[eê]ncia|meio ambiente|educa/.test(s)) return 'ciencia';
    if (/sa[uú]de/.test(s)) return 'saude';
    // Brasil, Política, Justiça, Eleições e estados
    return 'brasil';
  }

  /** cor da editoria = cor do segmento */
  toneOf(section?: string): string { return this.TONES[this.segmentOf(section)] ?? this.topicTone(this.topic); }

  /** Destaques: notícias com foto (depois dos 3 do topo) separadas por segmento, na ordem das abas. */
  private groupsCache: { items: NewsItem[]; value: Array<{ id: string; label: string; icon: string; tone: string; items: NewsItem[] }> } | null = null;
  get segments(): Array<{ id: string; label: string; icon: string; tone: string; items: NewsItem[] }> {
    if (this.groupsCache?.items === this.items) return this.groupsCache.value;
    const rest = this.withPhoto.slice(3);
    const value = this.topics
      .filter((t) => t.id !== 'destaques' && t.id !== 'cidade')
      .map((t) => ({ id: t.id, label: t.label, icon: t.icon, tone: this.topicTone(t.id), items: rest.filter((n) => this.segmentOf(n.section) === t.id).slice(0, 6) }))
      .filter((g) => g.items.length);
    this.groupsCache = { items: this.items, value };
    return value;
  }

  /** em Destaques organiza por segmento; nas outras categorias, grade única */
  get bySegment(): boolean { return !this.searched && this.topic === 'destaques'; }

  /** notícias com foto (cards), na ordem: mais nova primeiro */
  get withPhoto(): NewsItem[] { return this.items.filter((n) => !!n.image); }
  /** sem foto: lista compacta no fim */
  get noPhoto(): NewsItem[] { return this.items.filter((n) => !n.image); }

  /** foto que não abriu: a notícia passa para a lista sem foto */
  dropPhoto(n: NewsItem): void { n.image = ''; this.groupsCache = null; this.cd.detectChanges(); }

  /** O LUCKY lê as 3 primeiras manchetes. */
  readHeadlines(): void {
    const top = [...this.withPhoto, ...this.noPhoto].slice(0, 3).map((n, i) => `${i + 1}. ${n.title}${n.source ? `, ${n.source}` : ''}.`);
    if (top.length) this.ui.previewVoice(`Principais notícias. ${top.join(' ')}`);
  }

  readOne(item: NewsItem, event: Event): void {
    event.stopPropagation();
    this.ui.previewVoice(`${item.title}${item.source ? `. Fonte: ${item.source}` : ''}.`);
  }

  ago(at: number | null): string {
    if (!at) return '';
    const min = Math.round((Date.now() - at) / 60000);
    if (min < 1) return 'agora';
    if (min < 60) return `há ${min} min`;
    const h = Math.round(min / 60);
    if (h < 24) return `há ${h} h`;
    const d = Math.round(h / 24);
    return d === 1 ? 'ontem' : `há ${d} dias`;
  }

  get title(): string {
    if (this.searched) return `“${this.searched}”`;
    if (this.topic === 'cidade') return this.city ? `Notícias de ${this.city}` : 'Sua cidade';
    return this.topics.find((t) => t.id === this.topic)?.label ?? 'Notícias';
  }

  private read(key: string, fallback: string): string { try { return localStorage.getItem(key) || fallback; } catch { return fallback; } }
  private write(key: string, value: string): void { try { localStorage.setItem(key, value); } catch { /* sem armazenamento */ } }
}
