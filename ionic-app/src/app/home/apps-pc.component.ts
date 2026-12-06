import { ChangeDetectorRef, Component, OnDestroy, OnInit, inject } from '@angular/core';
import { sessionToken, withToken } from './auth.service';
import { pcBridge } from './bridge-config';
import { LocalWeatherService } from './local-weather.service';
import { wxKind } from './wx-icon.component';

interface Proc { name: string; mem: number; count: number; pct?: number }
interface PcStats {
  name: string; system: string; cpu: string; gpu?: string; ghz?: number | null; tempC?: number | null;
  cores: number; cpuPct: number; perCore: number[];
  memory: { total: number; used: number; pct: number };
  uptimeSec: number;
  disks: Array<{ id: string; name: string; size: number; used: number; pct: number }>;
  procs: Proc[];
  procsCpu?: Proc[];
  /** um por app (como o Gerenciador de Tarefas): proc = processo (para o ícone), count = janelas abertas */
  windows?: Array<{ name: string; proc?: string; title: string; mem: number; count?: number }>;
  temps?: { cpu: number | null; gpu: number | null; board: number | null; ssd: number | null; source: string };
  gpus?: Array<{ name: string; vramMb: number | null }>;
  board?: string;
  gpuPct?: number | null;
  pingMs?: number | null;
  lan?: { ip: string; type: string; adapter: string };
  power?: { name: string; performance: boolean } | null;
  battery: { pct: number; charging: boolean } | null;
  net: { rxBps: number | null; txBps: number | null };
  at: number;
}

const HISTORY = 60;

/** Ícone de cada programa (Simple Icons); os do Windows usam o logo do Windows. */
const APP_ICONS: Array<[RegExp, string]> = [
  [/^chrome$/i, 'googlechrome'], [/^code$/i, 'visualstudiocode'], [/^node$/i, 'nodedotjs'], [/^claude$/i, 'claude'],
  [/^(msedge|msedgewebview2)$/i, 'microsoftedge'], [/^firefox$/i, 'firefoxbrowser'], [/^spotify$/i, 'spotify'], [/^discord$/i, 'discord'],
  [/^(whatsapp|whatsapp\.root)$/i, 'whatsapp'], [/^steam(webhelper)?$/i, 'steam'], [/^obs64$/i, 'obsstudio'], [/^(python|pythonw)$/i, 'python'],
  [/^java(w)?$/i, 'openjdk'], [/^docker/i, 'docker'], [/^telegram$/i, 'telegram'], [/^opera$/i, 'opera'], [/^brave$/i, 'brave'], [/^ffmpeg$/i, 'ffmpeg'],
];

/** Monitor PC: uso ao vivo do computador onde roda a ponte do LUCKY. */
@Component({
  selector: 'app-apps-pc',
  templateUrl: 'apps-pc.component.html',
  styleUrls: ['apps-pc.component.scss'],
  standalone: false,
})
export class AppsPcComponent implements OnInit, OnDestroy {
  private readonly cd = inject(ChangeDetectorRef);
  readonly wx = inject(LocalWeatherService);
  stats: PcStats | null = null;
  error = '';
  loading = true;
  paused = false;
  cpuHist: number[] = [];
  memHist: number[] = [];
  rxHist: number[] = [];
  gpuHist: number[] = [];
  /** ícones originais que não vieram (cai no logo genérico) */
  readonly noOriginal = new Set<string>();
  txHist: number[] = [];
  /** Processos em destaque: por CPU (padrão) ou por memória ("Ver por memória") */
  procView: 'cpu' | 'mem' | 'open' = 'cpu';
  busy = '';
  actionMsg = '';
  private msgTimer?: ReturnType<typeof setTimeout>;
  private timer?: ReturnType<typeof setInterval>;
  readonly bridge = pcBridge();
  readonly brokenIcons = new Set<string>();
  readonly Math = Math;
  readonly wxKind = wxKind;

  readonly actions = [
    { id: 'temp', label: 'Limpar Temporários', icon: 'rocket-outline', hint: 'Remover arquivos desnecessários' },
    { id: 'optimize', label: 'Otimizar Desempenho', icon: 'flash-outline', hint: 'Ajustar configurações do sistema' },
    { id: 'resmon', label: 'Memória RAM', icon: 'hardware-chip-outline', hint: 'Visualizar consumo de memória' },
    { id: 'taskmgr', label: 'Gerenciar Processos', icon: 'list-outline', hint: 'Abrir processos do Windows' },
    { id: 'performance', label: 'Modo Desempenho', icon: 'game-controller-outline', hint: 'Ajustar plano de energia' },
    { id: 'cleanmgr', label: 'Limpeza de Disco', icon: 'trash-bin-outline', hint: 'Liberar espaço de armazenamento' },
    { id: 'speedtest', label: 'Testar Internet', icon: 'wifi-outline', hint: 'Verificar velocidade e conexão' },
    { id: 'temps', label: 'Temperaturas', icon: 'thermometer-outline', hint: 'Consultar CPU e GPU' },
    { id: 'startup', label: 'Inicialização', icon: 'refresh-outline', hint: 'Programas que iniciam com o Windows' },
    { id: 'snip', label: 'Captura de Tela', icon: 'camera-outline', hint: 'Tirar screenshot' },
    { id: 'security', label: 'Segurança', icon: 'shield-checkmark-outline', hint: 'Verificar proteção do Windows' },
    { id: 'diagnostic', label: 'Diagnóstico PC', icon: 'analytics-outline', hint: 'Análise geral do computador' },
  ];

  ngOnInit(): void {
    this.wx.start();
    void this.load();
    this.timer = setInterval(() => { if (!this.paused && !document.hidden) void this.load(); }, 2000);
  }

  ngOnDestroy(): void { clearInterval(this.timer); clearTimeout(this.msgTimer); }

  private headers(): Record<string, string> {
    const token = sessionToken();
    return token ? { Authorization: `Bearer ${token}` } : {};
  }

  async load(): Promise<void> {
    try {
      const r = await fetch(`${this.bridge}/pc/stats`, { headers: this.headers(), signal: AbortSignal.timeout(6000) });
      const data = await r.json() as PcStats & { error?: string };
      if (!r.ok) throw new Error(data.error || `Erro ${r.status}`);
      this.stats = data;
      this.error = '';
      this.cpuHist = [...this.cpuHist, data.cpuPct].slice(-HISTORY);
      this.memHist = [...this.memHist, data.memory.pct].slice(-HISTORY);
      if (typeof data.gpuPct === 'number') this.gpuHist = [...this.gpuHist, data.gpuPct].slice(-HISTORY);
      if (data.net.rxBps !== null) this.rxHist = [...this.rxHist, data.net.rxBps].slice(-HISTORY);
      if (data.net.txBps !== null) this.txHist = [...this.txHist, data.net.txBps ?? 0].slice(-HISTORY);
    } catch (e) {
      const msg = (e as Error)?.message || '';
      this.error = /PC (está|não)/.test(msg) ? `${msg} Para ver de fora de casa, o computador precisa estar ligado com a ponte do LUCKY aberta.`
        : /401|Entre no LUCKY/.test(msg) ? 'Entre no LUCKY deste computador para ver pelo celular.' : 'A ponte do LUCKY não respondeu. Ela está ligada neste computador?';
    }
    this.loading = false;
    this.cd.detectChanges();
  }

  /** Controle Rápido: abre ferramentas do Windows ou alterna o plano de energia */
  async act(id: string): Promise<void> {
    if (this.busy) return;
    if (id === 'diagnostic') { this.flash(this.diagnostic(), 2000); return; }
    this.busy = id;
    if (id === 'speedtest') this.flash('Testando a internet…', 30000);
    if (id === 'temp') this.flash('Limpando arquivos temporários…', 60000);
    this.cd.detectChanges();
    try {
      const r = await fetch(`${this.bridge}/pc/action`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...this.headers() }, body: JSON.stringify({ action: id }), signal: AbortSignal.timeout(70000) });
      const data = await r.json() as { message?: string; error?: string };
      this.flash(r.ok ? data.message || 'Pronto.' : data.error || 'Não consegui fazer isso.', 2000);
      if (id === 'performance') void this.load();
    } catch { this.flash('A ponte do LUCKY não respondeu.'); }
    this.busy = '';
    this.cd.detectChanges();
  }

  private flash(text: string, ms = 2000): void {
    this.actionMsg = text;
    clearTimeout(this.msgTimer);
    this.msgTimer = setTimeout(() => { this.actionMsg = ''; this.cd.detectChanges(); }, ms);
    this.cd.detectChanges();
  }

  /** Diagnóstico PC: resumo da saúde com os dados ao vivo (sem pedir nada à ponte) */
  private diagnostic(): string {
    const s = this.stats;
    if (!s) return 'Sem dados do PC ainda.';
    const h = this.health;
    const disks = s.disks.map((d) => `${d.id} ${d.pct}%`).join(', ');
    const top = this.procList[0]?.name;
    const issues = this.problems.length ? `Atenção: ${this.problems.join(', ')}.` : 'Nenhum problema encontrado.';
    return `Diagnóstico: saúde ${h.score}/100 (${h.label}). CPU ${s.cpuPct}%, RAM ${s.memory.pct}%, discos ${disks}${top ? `, mais pesado: ${this.prettyName(top)}` : ''}. ${issues}`;
  }

  togglePause(): void { this.paused = !this.paused; if (!this.paused) void this.load(); }

  // ---------- saúde do sistema ----------
  get health(): { score: number; label: string; text: string; level: 'ok' | 'good' | 'warn' | 'bad' } {
    const s = this.stats;
    if (!s) return { score: 0, label: '—', text: '', level: 'ok' };
    let score = 100;
    score -= Math.max(0, s.cpuPct - 70) * 1.2;
    score -= Math.max(0, s.memory.pct - 75) * 1.4;
    for (const d of s.disks) score -= Math.max(0, d.pct - 85) * 2;
    if (s.battery && !s.battery.charging && s.battery.pct < 20) score -= 15;
    score = Math.max(0, Math.round(score));
    if (score >= 85) return { score, label: 'Excelente', text: 'Seu PC está ótimo!', level: 'ok' };
    if (score >= 65) return { score, label: 'Boa', text: 'Tudo funcionando bem.', level: 'good' };
    if (score >= 40) return { score, label: 'Atenção', text: this.problems[0] || 'Uso alto no momento.', level: 'warn' };
    return { score, label: 'Crítica', text: this.problems[0] || 'O PC está sobrecarregado.', level: 'bad' };
  }

  get problems(): string[] {
    const s = this.stats;
    if (!s) return [];
    const list: string[] = [];
    if (s.cpuPct >= 90) list.push('CPU no limite');
    if (s.memory.pct >= 90) list.push('Memória quase cheia');
    for (const d of s.disks) if (d.pct >= 92) list.push(`Disco ${d.id} quase cheio`);
    if (s.battery && s.battery.pct <= 15 && !s.battery.charging) list.push('Bateria fraca');
    return list;
  }

  get disksOk(): boolean { return !!this.stats && this.stats.disks.every((d) => d.pct < 90); }

  /** anel da saúde: comprimento do traço para a nota (raio 44) */
  healthDash(score: number): string { const c = 2 * Math.PI * 44; return `${(score / 100) * c} ${c}`; }

  /** ventoinhas do gabinete: giram mais rápido quanto mais a CPU trabalha (segundos por volta) */
  get fanSpeed(): number { return Math.max(0.35, 2.4 - ((this.stats?.cpuPct ?? 0) / 100) * 2); }

  // ---------- processos ----------
  get procList(): Proc[] {
    const s = this.stats;
    if (!s) return [];
    if (this.procView === 'cpu' && s.procsCpu?.length) return s.procsCpu.slice(0, 5);
    return s.procs.slice(0, 5);
  }
  private get byCpu(): boolean { return this.procView === 'cpu' && !!this.stats?.procsCpu?.length; }
  procWidth(p: Proc): number {
    const list = this.procList;
    const max = this.byCpu ? Math.max(1, ...list.map((x) => x.pct ?? 0)) : Math.max(1, ...list.map((x) => x.mem));
    return Math.max(4, Math.round(((this.byCpu ? p.pct ?? 0 : p.mem) / max) * 100));
  }
  procValue(p: Proc): string { return this.byCpu ? `${(p.pct ?? 0).toFixed((p.pct ?? 0) < 10 ? 1 : 0).replace('.', ',')}%` : this.mb(p.mem); }

  // ---------- gráficos ----------
  /**
   * linha do gráfico (0–100 × 0–40). Sem max: a escala acompanha a faixa recente dos valores
   * (memória entre 79% e 82% vira uma linha que sobe e desce, não um traço reto).
   */
  spark(values: number[], max?: number): string {
    if (values.length < 2) return '';
    let lo = 0;
    let hi = max ?? 100;
    if (max === undefined) {
      const mn = Math.min(...values);
      const mx = Math.max(...values);
      const pad = Math.max(3, (mx - mn) * 0.25);
      lo = Math.max(0, mn - pad);
      hi = Math.min(100, mx + pad);
      if (hi - lo < 6) { const mid = (hi + lo) / 2; lo = Math.max(0, mid - 3); hi = lo + 6; }
    }
    const span = Math.max(hi - lo, 1);
    const step = 100 / (values.length - 1);
    return values.map((v, i) => `${(i * step).toFixed(1)},${(38 - ((Math.min(Math.max(v, lo), hi) - lo) / span) * 32).toFixed(1)}`).join(' ');
  }
  area(values: number[], max?: number): string {
    const line = this.spark(values, max);
    if (!line) return '';
    const first = line.split(' ')[0].split(',')[0];
    return `${first},40 ${line} 100,40`;
  }
  netMax(values: number[]): number { return Math.max(1, ...values) * 1.15; }
  level(pct: number): 'ok' | 'warn' | 'bad' { return pct >= 90 ? 'bad' : pct >= 75 ? 'warn' : 'ok'; }

  // ---------- textos ----------
  gb(bytes: number): string {
    const g = bytes / 1073741824;
    return g >= 100 ? `${Math.round(g)} GB` : `${g.toFixed(1).replace('.', ',')} GB`;
  }
  mb(bytes: number): string { return bytes >= 1073741824 ? this.gb(bytes) : `${Math.round(bytes / 1048576)} MB`; }
  speed(bps: number | null | undefined): string {
    if (bps === null || bps === undefined) return '—';
    const bits = bps * 8;
    if (bits >= 1e6) return `${(bits / 1e6).toFixed(1).replace('.', ',')} Mb/s`;
    if (bits >= 1e3) return `${Math.round(bits / 1e3)} kb/s`;
    return `${Math.round(bits)} b/s`;
  }
  uptime(sec: number): string {
    const d = Math.floor(sec / 86400);
    const h = Math.floor((sec % 86400) / 3600);
    const m = Math.floor((sec % 3600) / 60);
    return d ? `${d} d ${h} h` : h ? `${h} h ${m} min` : `${m} min`;
  }
  appIcon(name: string, title = ''): string {
    // WebView com título de app conhecido (WhatsApp, Teams…): usa o ícone do app
    if (/^msedgewebview2$/i.test(name) && /whatsapp/i.test(title)) return 'https://cdn.simpleicons.org/whatsapp';
    const hit = APP_ICONS.find(([re]) => re.test(name));
    return hit && !this.brokenIcons.has(name) ? `https://cdn.simpleicons.org/${hit[1]}` : '';
  }
  isWindows(name: string): boolean { return /^(svchost|memory compression|system|dwm|explorer|searchhost|msmpeng|runtimebroker|lsass|csrss|wininit|services|registry|taskmgr|ctfmon|smss|sihost|textinputhost|startmenuexperiencehost|shellexperiencehost|widgets|phoneexperiencehost|audiodg|wmiprvse|conhost)$/i.test(name); }
  /** ícone original do programa (a ponte tira do .exe dele) */
  iconUrl(name: string): string { return withToken(`${this.bridge}/pc/icon?v=2&n=${encodeURIComponent(name)}`); }

  /** total de memória em GB (para a faixa do topo) */
  get ramTotal(): string { return this.stats ? `${Math.round(this.stats.memory.total / 1073741824)} GB RAM` : ''; }

  /** "NVIDIA GeForce G210 (1 GB)" — placa principal para o card da GPU */
  get gpuMain(): { name: string; vram: string } {
    const g = this.stats?.gpus?.[0];
    return { name: g?.name.replace(/^NVIDIA\s+/i, '') || '—', vram: g?.vramMb ? (g.vramMb >= 1024 ? `${Math.round(g.vramMb / 1024)} GB` : `${g.vramMb} MB`) : '' };
  }

  /** linhas do gráfico de desempenho (CPU e memória na mesma escala 0–100) */
  perfLine(values: number[]): string {
    if (values.length < 2) return '';
    const step = 100 / (values.length - 1);
    return values.map((v, i) => `${(i * step).toFixed(1)},${(100 - Math.min(100, Math.max(0, v))).toFixed(1)}`).join(' ');
  }

  /** nome amigável da janela aberta (WebView do WhatsApp → "WhatsApp") */
  windowName(w: { name: string; title: string }): string {
    if (/^msedgewebview2$/i.test(w.name)) return w.title.split(' - ')[0] || 'App';
    const map: Record<string, string> = { Photos: 'Fotos', SnippingTool: 'Ferramenta de Captura', explorer: 'Explorador de Arquivos', notepad: 'Bloco de Notas', WINWORD: 'Word', EXCEL: 'Excel', POWERPNT: 'PowerPoint', Spotify: 'Spotify', Discord: 'Discord', Code: 'VS Code', chrome: 'Google Chrome', claude: 'Claude' };
    return map[w.name] ?? this.prettyName(w.name);
  }

  prettyName(name: string): string {
    const map: Record<string, string> = { chrome: 'Google Chrome', Code: 'VS Code', node: 'Node.js', msedgewebview2: 'Edge WebView', svchost: 'Serviços do Windows', 'Memory Compression': 'Compressão de Memória', explorer: 'Explorador de Arquivos', msedge: 'Microsoft Edge', 'WhatsApp.Root': 'WhatsApp', Taskmgr: 'Gerenciador de Tarefas', SnippingTool: 'Ferramenta de Captura', SystemSettings: 'Configurações', MsMpEng: 'Antimalware Service', claude: 'Claude', audiodg: 'Áudio do Windows', ffmpeg: 'FFmpeg (câmeras)' };
    return map[name] ?? name;
  }
}
