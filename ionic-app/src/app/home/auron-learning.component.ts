import { HttpClient } from '@angular/common/http';
import { ChangeDetectorRef, Component, EventEmitter, OnDestroy, OnInit, Output, inject } from '@angular/core';
import { Subscription, firstValueFrom } from 'rxjs';
import { normalize } from './auron-brain';
import { Scene, ScenesFile, actionLabel } from './auron-scenes';
import { AuronScenesService } from './auron-scenes.service';
import { AuronUiService } from './auron-ui.service';
import { savedAddress } from './bridge-config';

interface Fact { question: string; answer: string; at: number }

/** Tela Aprendizado: o que o Lucky aprendeu (fatos) e os comandos que você ensinou. */
@Component({
  selector: 'app-auron-learning',
  templateUrl: 'auron-learning.component.html',
  styleUrls: ['auron-learning.component.scss'],
  standalone: false,
})
export class AuronLearningComponent implements OnInit, OnDestroy {
  private readonly http = inject(HttpClient);
  private readonly changeDetector = inject(ChangeDetectorRef);
  private readonly scenesService = inject(AuronScenesService);
  private readonly ui = inject(AuronUiService);
  @Output() readonly navigate = new EventEmitter<'automacao'>();

  view: 'facts' | 'commands' = 'facts';
  /** Janela de gerenciamento (fatos, comandos, preferências, sugestões). */
  manage: 'facts' | 'commands' | 'prefs' | 'tips' | null = null;
  openManage(tab: 'facts' | 'commands' | 'prefs' | 'tips'): void { this.manage = tab; }
  /** Pedidos entendidos x não entendidos (hoje e ontem), contados pelo Lucky. */
  stats = { today: { ok: 0, miss: 0 }, yesterday: { ok: 0, miss: 0 } };
  private refreshTimer?: ReturnType<typeof setInterval>;

  private loadStats(): void {
    try {
      const days = (JSON.parse(localStorage.getItem('auron.stats') || '{}') as { days?: Record<string, { ok: number; miss: number }> }).days ?? {};
      const key = (d: Date) => d.toISOString().slice(0, 10);
      const y = new Date(); y.setDate(y.getDate() - 1);
      this.stats = { today: days[key(new Date())] ?? { ok: 0, miss: 0 }, yesterday: days[key(y)] ?? { ok: 0, miss: 0 } };
    } catch { /* sem dados */ }
  }

  /** % de pedidos entendidos hoje (null sem pedidos). */
  get precision(): number | null {
    const t = this.stats.today, n = t.ok + t.miss;
    return n ? (t.ok / n) * 100 : null;
  }

  get precisionTrend(): number | null {
    const y = this.stats.yesterday, n = y.ok + y.miss;
    if (!n || this.precision === null) return null;
    return this.precision - (y.ok / n) * 100;
  }
  /** Preferências aprendidas pela conversa. */
  prefs: { nickname?: string; greetTemp?: boolean; short?: boolean; quietNight?: boolean } = {};
  nickDraft = '';
  /** Painel de IA: análises das câmeras hoje, ritmo e alertas. */
  vision: { enabled: boolean; fps: number; today: number; alerts: boolean } | null = null;
  facts: Fact[] = [];
  city = '';
  query = '';
  loading = true;
  error = '';
  file: ScenesFile = { scenes: [], commands: [] };
  form: { at: number | null; question: string; answer: string } | null = null;
  formError = '';
  confirmAsk: { question: string; detail: string; run: () => void | Promise<void> } | null = null;
  toast = '';
  private toastTimer?: ReturnType<typeof setTimeout>;
  private subscription?: Subscription;

  private get bridge(): string {
    return `http://${savedAddress()}:8766`;
  }

  /** Fatos que parecem instruções ("não falar…", "seu nome é…") e não informação: o Lucky não segue ordens guardadas como fato. */
  suspicious(fact: Fact): boolean {
    const q = normalize(fact.question);
    return /^(a |nao |quando |sempre |seu nome|o seu nome|voce |responder|falar|dizer)/.test(q) || /(nao falar|sem falar|quando eu falar)/.test(q);
  }

  get filteredFacts(): Fact[] {
    const q = normalize(this.query);
    return [...this.facts].sort((a, b) => b.at - a.at).filter((fact) => !q || normalize(`${fact.question} ${fact.answer}`).includes(q));
  }

  /** Comandos ensinados pela "aula" (tela + botão/campo) ou criados por voz. */
  get taught(): Scene[] {
    const q = normalize(this.query);
    return this.file.scenes
      .filter((scene) => scene.icon === 'school-outline' || scene.actions.some((action) => action.type === 'pressButton' || action.type === 'setField'))
      .filter((scene) => !q || normalize(`${scene.name} ${scene.phrases.join(' ')}`).includes(q));
  }

  get suspiciousCount(): number {
    return this.facts.filter((fact) => this.suspicious(fact)).length;
  }

  label(scene: Scene): string {
    return scene.actions.map((action) => actionLabel(action)).join(' → ');
  }

  async ngOnInit(): Promise<void> {
    this.subscription = this.scenesService.file$.subscribe((file) => { if (file) { this.file = file; this.changeDetector.detectChanges(); } });
    void this.scenesService.load();
    this.loadStats();
    await this.load();
    this.refreshTimer = setInterval(() => { this.loadStats(); void this.loadVision(); void this.loadChart(); this.changeDetector.detectChanges(); }, 30000);
  }

  ngOnDestroy(): void {
    this.subscription?.unsubscribe();
    clearInterval(this.refreshTimer);
  }

  async load(): Promise<void> {
    this.loading = true;
    try {
      const data = await firstValueFrom(this.http.get<{ facts: Fact[]; city?: string; prefs?: AuronLearningComponent['prefs'] }>(`${this.bridge}/learn`));
      this.facts = data.facts ?? [];
      this.city = data.city ?? '';
      this.prefs = data.prefs ?? {};
      this.nickDraft = this.prefs.nickname ?? '';
      void this.loadVision();
      void this.loadChart();
      void this.loadAi();
      this.error = '';
    } catch {
      this.error = 'A ponte não respondeu. Confira se o Lucky está ligado no PC.';
    } finally {
      this.loading = false;
      this.changeDetector.detectChanges();
    }
  }

  private showToast(text: string): void {
    this.toast = text;
    clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => { this.toast = ''; this.changeDetector.detectChanges(); }, 5000);
    this.changeDetector.detectChanges();
  }

  private async loadVision(): Promise<void> {
    try {
      const v = await firstValueFrom(this.http.get<{ enabled: boolean; fps?: number; analyzedPerSecond?: number; stats?: { fps?: number }; today?: Record<string, number>; alerts?: { enabled: boolean } }>(`${this.bridge}/vision`));
      const today = Object.values(v.today ?? {}).reduce((sum, n) => sum + (Number(n) || 0), 0);
      this.vision = { enabled: !!v.enabled, fps: Number(v.analyzedPerSecond ?? v.fps ?? 0), today, alerts: !!v.alerts?.enabled };
    } catch { this.vision = null; }
    this.changeDetector.detectChanges();
  }

  async setPref(key: 'nickname' | 'greetTemp' | 'short' | 'quietNight', value: string | boolean | null): Promise<void> {
    try {
      const result = await firstValueFrom(this.http.post<{ prefs: AuronLearningComponent['prefs'] }>(`${this.bridge}/learn/pref`, { key, value }));
      this.prefs = result.prefs ?? {};
      this.showToast('Preferência salva.');
    } catch (error) {
      this.error = (error as { error?: { error?: string } })?.error?.error || 'Não consegui salvar.';
      this.changeDetector.detectChanges();
    }
  }

  /** Sugestões do Lucky a partir do que ele sabe. */
  get suggestions(): Array<{ icon: string; text: string; action?: { label: string; run: () => void } }> {
    const list: Array<{ icon: string; text: string; action?: { label: string; run: () => void } }> = [];
    if (this.suspiciousCount) list.push({ icon: 'warning-outline', text: `${this.suspiciousCount} aprendizado(s) parecem ordens e não mudam o meu jeito de agir.`, action: { label: 'Revisar', run: () => { this.manage = 'facts'; } } });
    if (!this.prefs.nickname) list.push({ icon: 'person-outline', text: 'Me diga como te chamar: “Lucky, me chame de …”.' });
    const onScreen = this.file.scenes.filter((scene) => scene.showButton).length;
    if (onScreen > 8) list.push({ icon: 'apps-outline', text: `${onScreen} cenas aparecem como botão na tela do Lucky IA. Esconda as que usa pouco (ícone de olho no botão).` });
    if (this.vision && !this.vision.alerts) list.push({ icon: 'notifications-off-outline', text: 'Os alertas das câmeras estão desligados.', action: { label: 'Abrir Automação', run: () => this.navigate.emit('automacao') } });
    if (!this.city) list.push({ icon: 'location-outline', text: 'Diga “minha cidade é …” para eu acertar a previsão do tempo.' });
    if (!this.taught.length) list.push({ icon: 'school-outline', text: 'Ensine um comando: “Lucky, aprenda o comando …” e eu pergunto a tela e o botão.' });
    return list.slice(0, 4);
  }

  // ---------- IA local (Ollama): status e sugestões geradas ----------
  ai: { online: boolean; ready: boolean; model: string; enabled: boolean } | null = null;
  aiTips: Array<{ title: string; reason: string; command: string }> = [];
  aiTipsLoading = false;
  aiTipsError = '';

  private async loadAi(): Promise<void> {
    try { this.ai = await firstValueFrom(this.http.get<{ online: boolean; ready: boolean; model: string; enabled: boolean }>(`${this.bridge}/llm/status`)); } catch { this.ai = null; }
    try { this.aiTips = JSON.parse(localStorage.getItem('auron.aiTips') || '[]'); } catch { this.aiTips = []; }
    this.changeDetector.detectChanges();
  }

  async generateTips(): Promise<void> {
    this.aiTipsLoading = true;
    this.aiTipsError = '';
    this.changeDetector.detectChanges();
    try {
      const result = await firstValueFrom(this.http.post<{ suggestions: Array<{ title: string; reason: string; command: string }> }>(`${this.bridge}/llm/suggest`, {}, { timeout: 95000 } as object));
      this.aiTips = result.suggestions ?? [];
      localStorage.setItem('auron.aiTips', JSON.stringify(this.aiTips));
      if (!this.aiTips.length) this.aiTipsError = 'A IA não trouxe sugestões agora. Tente de novo.';
    } catch (error) {
      this.aiTipsError = (error as { error?: { error?: string } })?.error?.error || 'IA local indisponível. Instale/abra o Ollama no PC.';
    } finally {
      this.aiTipsLoading = false;
      this.changeDetector.detectChanges();
    }
  }

  /** Usa a sugestão: manda o comando para o Lucky (ele monta a cena e pede confirmação). */
  useTip(tip: { command: string }): void {
    this.ui.prompt(tip.command);
    this.showToast('Enviei para o Lucky. Confirme na conversa.');
  }

  async toggleAi(enabled: boolean): Promise<void> {
    try { await firstValueFrom(this.http.post(`${this.bridge}/llm/settings`, { enabled })); } catch { /* */ }
    await this.loadAi();
  }

  // ---------- Painel de IA: gráfico de temperatura, voz e IA em tempo real ----------
  forecast: { city: string; points: Array<{ hour: number; temp: number }> } = { city: '', points: [] };
  real: Array<{ hour: number; temp: number }> = [];
  showAllTips = false;
  readonly voiceReady = typeof window !== 'undefined' && ('SpeechRecognition' in window || 'webkitSpeechRecognition' in window);
  readonly bars = Array.from({ length: 34 }, (_, i) => 0.25 + Math.abs(Math.sin(i * 1.7)) * 0.75);

  private async loadChart(): Promise<void> {
    try { this.forecast = await firstValueFrom(this.http.get<{ city: string; points: Array<{ hour: number; temp: number }> }>(`${this.bridge}/forecast/today`)); } catch { /* sem previsão */ }
    try {
      const memory = JSON.parse(localStorage.getItem('auron.sensorMemory') || '{}') as { temps?: Array<{ at: number; value: number }> };
      const day = JSON.parse(localStorage.getItem('auron.tempDay') || '{}') as { temps?: Array<{ at: number; value: number }> };
      memory.temps = [...(day.temps ?? []), ...(memory.temps ?? [])];
      const today = new Date().toDateString();
      // Uma leitura por hora (a última de cada hora), só de hoje.
      const byHour = new Map<number, number>();
      for (const entry of memory.temps ?? []) { const d = new Date(entry.at); if (d.toDateString() === today) byHour.set(d.getHours() + d.getMinutes() / 60, entry.value); }
      this.real = [...byHour].map(([hour, temp]) => ({ hour, temp })).sort((a, b) => a.hour - b.hour);
    } catch { this.real = []; }
    this.changeDetector.detectChanges();
  }

  /** Escalas do gráfico (00h–24h; temperatura com folga de 2 °C). */
  private get tempRange(): [number, number] {
    const values = [...this.forecast.points.map((p) => p.temp), ...this.real.map((p) => p.temp)];
    if (!values.length) return [10, 40];
    return [Math.floor(Math.min(...values) - 2), Math.ceil(Math.max(...values) + 2)];
  }
  cx(hour: number): number { return 44 + (hour / 24) * 436; }
  cy(temp: number): number { const [lo, hi] = this.tempRange; return 170 - ((temp - lo) / (hi - lo)) * 140; }
  path(points: Array<{ hour: number; temp: number }>): string {
    return points.map((p, i) => `${i ? 'L' : 'M'}${this.cx(p.hour).toFixed(1)} ${this.cy(p.temp).toFixed(1)}`).join(' ');
  }
  area(points: Array<{ hour: number; temp: number }>): string {
    if (points.length < 2) return '';
    return `${this.path(points)} L${this.cx(points.at(-1)!.hour).toFixed(1)} 170 L${this.cx(points[0].hour).toFixed(1)} 170 Z`;
  }
  get yTicks(): number[] {
    const [lo, hi] = this.tempRange;
    const step = Math.max(2, Math.round((hi - lo) / 3));
    const ticks: number[] = [];
    for (let t = Math.ceil(lo / step) * step; t <= hi; t += step) ticks.push(t);
    return ticks;
  }
  get nowPoint(): { hour: number; temp: number } | null {
    const last = this.real.at(-1);
    if (last) return last;
    const h = new Date().getHours();
    return this.forecast.points.find((p) => p.hour === h) ?? null;
  }
  get realtimePercent(): number {
    return Math.min(100, Math.round(((this.vision?.fps ?? 0) / 30) * 100));
  }

  newFact(): void {
    this.form = { at: null, question: '', answer: '' };
    this.formError = '';
  }

  editFact(fact: Fact): void {
    this.form = { at: fact.at, question: fact.question, answer: fact.answer };
    this.formError = '';
  }

  async saveFact(): Promise<void> {
    const form = this.form;
    if (!form) return;
    if (!form.question.trim() || !form.answer.trim()) { this.formError = 'Preencha a pergunta e a resposta.'; return; }
    try {
      if (form.at === null) await firstValueFrom(this.http.post(`${this.bridge}/learn`, { question: form.question, answer: form.answer }));
      else await firstValueFrom(this.http.post(`${this.bridge}/learn/update`, { at: form.at, question: form.question, answer: form.answer }));
      this.form = null;
      this.showToast(form.at === null ? 'Aprendido!' : 'Fato atualizado.');
      await this.load();
    } catch (error) {
      this.formError = (error as { error?: { error?: string } })?.error?.error || 'Não consegui salvar.';
      this.changeDetector.detectChanges();
    }
  }

  removeFact(fact: Fact): void {
    this.confirmAsk = {
      question: 'Deseja realmente excluir este aprendizado?',
      detail: `“${fact.question}” → “${fact.answer}”`,
      run: () => {
        // Some na hora; a ponte apaga em segundo plano.
        this.facts = this.facts.filter((item) => item.at !== fact.at);
        this.showToast('Aprendizado excluído.');
        firstValueFrom(this.http.post(`${this.bridge}/learn/remove`, { at: fact.at })).catch(() => { this.showToast('A ponte não respondeu; recarregando.'); void this.load(); });
      },
    };
  }

  /** Ensinar um comando: começa a "aula" na conversa do Lucky. */
  commandForm: { phrase: string } | null = null;

  newCommand(): void {
    this.commandForm = { phrase: '' };
  }

  startCommand(): void {
    const phrase = this.commandForm?.phrase.trim();
    if (!phrase) return;
    this.commandForm = null;
    this.ui.prompt(`aprenda o comando ${phrase}`);
    this.showToast('Responda as perguntas do Lucky na conversa (no topo).');
  }

  removeSuspicious(): void {
    const list = this.facts.filter((fact) => this.suspicious(fact));
    this.confirmAsk = {
      question: `Deseja excluir os ${list.length} aprendizados que parecem ordens?`,
      detail: 'São frases como “não falar a temperatura” ou “seu nome é…”, que ficaram guardadas como fato e não mudam o comportamento do Lucky.',
      run: () => {
        const ids = new Set(list.map((fact) => fact.at));
        this.facts = this.facts.filter((fact) => !ids.has(fact.at));
        this.showToast(`${list.length} aprendizados excluídos.`);
        void Promise.all(list.map((fact) => firstValueFrom(this.http.post(`${this.bridge}/learn/remove`, { at: fact.at })).catch(() => undefined)));
      },
    };
  }

  runCommand(scene: Scene): void {
    this.scenesService.run(scene);
    this.showToast(`Executando “${scene.name}”.`);
  }

  editCommand(scene: Scene): void {
    this.ui.openEditor({ kind: 'scene', id: scene.id });
  }

  removeCommand(scene: Scene): void {
    this.confirmAsk = {
      question: `Deseja realmente excluir o comando “${scene.name}”?`,
      detail: 'O Lucky esquece esse comando. Para usar de novo, será preciso ensinar outra vez.',
      run: () => {
        const file = structuredClone(this.file);
        file.scenes = file.scenes.filter((item) => item.id !== scene.id);
        this.file = file;
        this.showToast('Comando excluído.');
        this.scenesService.save(file).catch(() => this.showToast('A ponte não respondeu.'));
      },
    };
  }

  answerConfirm(yes: boolean): void {
    const ask = this.confirmAsk;
    this.confirmAsk = null;
    if (yes) void ask?.run();
    this.changeDetector.detectChanges();
  }
}
