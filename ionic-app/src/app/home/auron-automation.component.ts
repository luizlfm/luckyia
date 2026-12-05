import { ChangeDetectorRef, Component, EventEmitter, OnDestroy, OnInit, Output, inject, HostListener } from '@angular/core';
import { Subscription } from 'rxjs';
import { HttpClient } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';
import {
  ACTION_CATALOG, ACTION_GROUPS, ActionNames, CustomCommand, LAYOUTS, MARK_MODES, SCENE_ICONS, SCREENS, SOUND_NAMES,
  Scene, SceneAction, SceneActionType, ScenesFile, actionLabel, defaultAction, joinButton, joinField, needsConfirmation, newId, parseSceneActions, splitButton, splitField,
} from './auron-scenes';
import { AuronScenesService } from './auron-scenes.service';
import { AuronUiService } from './auron-ui.service';
import { ICON_HINT, VoiceForm, capitalize, fieldValue, iconFor, spokenIndex, stripFill } from './auron-voice-form';
import { isCloseCommand, normalize } from './auron-brain';
import { savedAddress } from './bridge-config';

/** Tela Automação: cenas e comandos de voz do LUCKY (salva sozinho na ponte). */
@Component({
  selector: 'app-auron-automation',
  templateUrl: 'auron-automation.component.html',
  styleUrls: ['auron-automation.component.scss'],
  standalone: false,
})
export class AuronAutomationComponent implements OnInit, OnDestroy {
  private readonly scenesService = inject(AuronScenesService);
  private readonly changeDetector = inject(ChangeDetectorRef);
  /** Abrir outra tela (teste da trava). */
  @Output() readonly navigate = new EventEmitter<'servo'>();
  /** Cards por linha (0 = automático), guardado neste navegador. */
  /** Recalcula as opções de "por linha" ao girar/redimensionar a tela. */
  @HostListener('window:resize') onResize(): void { /* dispara a detecção de mudanças */ }

  private readonly allPerRow = [0, 2, 3, 4, 5, 6];
  /** Máximo de cards por linha que cabe nesta largura de tela (mesmos limites do CSS). */
  get maxPerRow(): number {
    const w = typeof window === 'undefined' ? 1920 : window.innerWidth;
    return w <= 760 ? 1 : w <= 900 ? 2 : w <= 1100 ? 3 : w <= 1400 ? 4 : 6;
  }
  /** Só mostra opções que realmente funcionam nesta tela. */
  get perRowOptions(): number[] { return this.allPerRow.filter((n) => n <= this.maxPerRow && (n !== 2 || this.maxPerRow <= 3)); }
  /** Valor que está valendo de fato (o escolhido, limitado ao que cabe). */
  get perRowEffective(): number { return this.perRow ? Math.min(this.perRow, this.maxPerRow) : 0; }
  perRow = Number(localStorage.getItem('auron.perRow.automacao')) || 0;
  setPerRow(value: number): void {
    this.perRow = value;
    try { localStorage.setItem('auron.perRow.automacao', String(value)); } catch { /* armazenamento indisponível */ }
  }


  private readonly http = inject(HttpClient);
  readonly actions = ACTION_CATALOG;
  readonly groups = ACTION_GROUPS;
  readonly icons = SCENE_ICONS;
  readonly soundNames = SOUND_NAMES;
  readonly layouts = LAYOUTS;
  readonly markModes = MARK_MODES;
  readonly screens = SCREENS;
  readonly needsConfirmation = needsConfirmation;
  /** Opções vindas da ponte: câmeras (com nomes) e vozes. */
  cameraOptions: Array<{ channel: number; label: string }> = [];
  presetOptions: Array<{ id: string; label: string }> = [];
  actionFilter = '';

  get names(): ActionNames {
    return {
      camera: (channel) => this.cameraOptions.find((camera) => camera.channel === channel)?.label ?? `Câmera ${channel % 100}`,
      preset: (id) => this.presetOptions.find((preset) => preset.id === id)?.label ?? id,
      scene: (id) => this.file.scenes.find((scene) => scene.id === id)?.name ?? '(escolha a cena)',
    };
  }

  actionLabel(action: SceneAction): string {
    return actionLabel(action, this.names);
  }

  actionsIn(group: string) {
    const filter = this.actionFilter.trim().toLowerCase();
    return this.actions.filter((item) => item.group === group && (!filter || item.label.toLowerCase().includes(filter)));
  }

  /** Cenas que podem ser chamadas por esta (não ela mesma). */
  otherScenes(scene: Scene): Scene[] {
    return this.file.scenes.filter((item) => item.id !== scene.id);
  }

  private async loadOptions(): Promise<void> {
    const base = `http://${savedAddress()}:8766`;
    try {
      const [status, layout] = await Promise.all([
        firstValueFrom(this.http.get<{ sites: Array<{ slot: number; name: string }>; channels: Array<{ channel: number; site: number; local: number }> }>(`${base}/status`)),
        firstValueFrom(this.http.get<{ labels?: Record<string, { name: string }> }>(`${base}/layout`))
          .catch(() => ({ labels: {} as Record<string, { name: string }> })),
      ]);
      const multiSite = status.sites.length > 1;
      this.cameraOptions = status.channels.map((camera) => {
        const name = layout.labels?.[camera.channel]?.name || `Câmera ${String(camera.local).padStart(2, '0')}`;
        const site = multiSite ? `${status.sites.find((item) => item.slot === camera.site)?.name ?? ''} · ` : '';
        return { channel: camera.channel, label: `${site}${name}` };
      });
    } catch { /* ponte offline: usa números */ }
    try {
      const voices = await firstValueFrom(this.http.get<{ presets: Array<{ id: string; label: string }> }>(`${base}/tts/voices`));
      this.presetOptions = voices.presets.map((preset) => ({ id: preset.id, label: preset.label }));
    } catch { /* sem vozes */ }
    try {
      const status = await firstValueFrom(this.http.get<{ configured: boolean }>(`${base}/tuya/status`));
      this.smartLifeOn = !!status.configured;
    } catch { this.smartLifeOn = false; }
    try {
      const tuya = await firstValueFrom(this.http.get<{ devices: Array<{ id: string; name: string; room: string }>; scenes: Array<{ homeId: string; id: string; name: string }> }>(`${base}/tuya/cache`));
      this.tuyaDevices = tuya.devices ?? [];
      this.tuyaScenes = tuya.scenes ?? [];
    } catch { /* sem Smart Life */ }
    try {
      const home = await firstValueFrom(this.http.get<{ devices: Array<{ id: string; name: string; room: string; platform?: string }> }>(`${base}/devices`));
      this.localDevices = (home.devices ?? []).filter((device) => device.platform && device.platform !== 'none');
    } catch { /* sem dispositivos */ }
    if (!this.cameraOptions.length) this.cameraOptions = Array.from({ length: 10 }, (_, index) => ({ channel: index + 1, label: `Câmera ${index + 1}` }));
    this.changeDetector.detectChanges();
  }

  file: ScenesFile = { scenes: [], commands: [] };
  view: 'scenes' | 'commands' = 'scenes';
  editingSceneId: string | null = null;
  editingCommandId: string | null = null;
  saveState: 'idle' | 'saving' | 'saved' | 'error' = 'idle';
  isExample = false;
  newPhrase = '';
  addingAction = false;
  ranId: string | null = null;
  private saveTimer?: ReturnType<typeof setTimeout>;
  private subscription?: Subscription;

  get editingScene(): Scene | undefined {
    return this.file.scenes.find((scene) => scene.id === this.editingSceneId);
  }

  get editingCommand(): CustomCommand | undefined {
    return this.file.commands.find((command) => command.id === this.editingCommandId);
  }

  private readonly ui = inject(AuronUiService);

  async ngOnInit(): Promise<void> {
    this.ui.registerForm(this.sceneVoiceForm);
    this.ui.registerForm(this.commandVoiceForm);
    void this.loadOptions();
    this.file = structuredClone(await this.scenesService.load());
    this.isExample = this.scenesService.isExample;
    this.subscription = this.ui.edit$.subscribe(() => this.applyEditRequest());
    // O LUCKY criou/editou/excluiu algo por voz: atualiza a tela na hora (mantém o modal aberto).
    this.subscription.add(this.scenesService.external$.subscribe((file) => {
      clearTimeout(this.saveTimer);
      this.saveTimer = undefined;
      this.file = structuredClone(file);
      if (this.editingSceneId && !this.editingScene) this.editingSceneId = null;
      if (this.editingCommandId && !this.editingCommand) this.editingCommandId = null;
      this.isExample = false;
      this.saveState = 'saved';
      this.changeDetector.detectChanges();
    }));
    this.applyEditRequest();
    this.changeDetector.detectChanges();
  }

  ngOnDestroy(): void {
    this.ui.unregisterForm(this.sceneVoiceForm);
    this.ui.unregisterForm(this.commandVoiceForm);
    // Garante que nada fica sem salvar ao sair da tela.
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      void this.scenesService.save(this.file, 'screen').catch(() => undefined);
    }
    this.subscription?.unsubscribe();
  }

  /** Salva sozinho (pequena espera para juntar várias mudanças seguidas). */
  changed(): void {
    this.saveState = 'saving';
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(async () => {
      this.saveTimer = undefined;
      try {
        await this.scenesService.save(this.file, 'screen');
        this.isExample = false;
        this.saveState = 'saved';
      } catch {
        this.saveState = 'error';
      }
      this.changeDetector.detectChanges();
    }, 600);
  }

  // ---------- Cenas ----------

  newScene(): void {
    const scene: Scene = { id: newId(), name: 'Nova cena', icon: 'sparkles-outline', phrases: [], actions: [{ type: 'led' }], confirm: false, showButton: false };
    this.file.scenes = [...this.file.scenes, scene];
    this.editingSceneId = scene.id;
    this.changed();
  }

  editScene(scene: Scene): void {
    this.editingSceneId = scene.id;
    this.editingCommandId = null;
    this.addingAction = false;
    this.newPhrase = '';
  }

  /** Pergunta "Deseja excluir…?" antes de apagar (botões da tela). */
  confirmAsk: { question: string; detail: string; run: () => void; silent?: boolean } | null = null;

  /** Exclusão pedida por voz: abre a janela de confirmação e devolve a pergunta (o LUCKY fala). */
  private askByVoice(question: string, detail: string, run: () => void): string {
    this.confirmAsk = { question, detail: detail || 'Responda “sim” ou “não”.', run, silent: true };
    this.changeDetector.detectChanges();
    return question;
  }

  answerConfirm(yes: boolean): void {
    const ask = this.confirmAsk;
    this.confirmAsk = null;
    if (yes) ask?.run();
    this.changeDetector.detectChanges();
  }

  deleteScene(scene: Scene): void {
    this.confirmAsk = {
      question: `Deseja realmente excluir a cena ${scene.name}?`,
      detail: `Ela tem ${scene.actions.length} ${scene.actions.length === 1 ? 'ação' : 'ações'}. Isso não pode ser desfeito.`,
      run: () => this.deleteSceneNow(scene),
    };
  }

  private deleteSceneNow(scene: Scene): void {
    this.file.scenes = this.file.scenes.filter((item) => item.id !== scene.id);
    // Comandos que usavam essa cena continuam, só sem a cena.
    for (const command of this.file.commands) if (command.sceneId === scene.id) command.sceneId = undefined;
    if (this.editingSceneId === scene.id) this.editingSceneId = null;
    this.changed();
  }

  duplicateScene(scene: Scene): void {
    const copy: Scene = { ...structuredClone(scene), id: newId(), name: `${scene.name} (cópia)`, phrases: [] };
    this.file.scenes = [...this.file.scenes, copy];
    this.editingSceneId = copy.id;
    this.changed();
  }

  runScene(scene: Scene): void {
    this.scenesService.run(scene);
    this.ranId = scene.id;
    setTimeout(() => { this.ranId = null; this.changeDetector.detectChanges(); }, 1800);
  }

  addAction(type: SceneActionType): void {
    const scene = this.editingScene;
    if (!scene) return;
    const action = defaultAction(type);
    if (action.type === 'runScene') action.text = this.otherScenes(scene)[0]?.id ?? '';
    if (action.type === 'openCamera' || action.type === 'cameraSnapshot' || action.type === 'alertCameraOn' || action.type === 'alertCameraOff') {
      action.value = this.cameraOptions[0]?.channel ?? 1;
    }
    scene.actions = [...scene.actions, action];
    this.addingAction = false;
    this.actionFilter = '';
    this.changed();
  }

  moveAction(scene: Scene, index: number, delta: number): void {
    const target = index + delta;
    if (target < 0 || target >= scene.actions.length) return;
    const actions = [...scene.actions];
    [actions[index], actions[target]] = [actions[target], actions[index]];
    scene.actions = actions;
    this.changed();
  }

  removeAction(scene: Scene, index: number): void {
    const action = scene.actions[index];
    if (!action) return;
    this.confirmAsk = {
      question: 'Deseja realmente excluir esta ação?',
      detail: `${index + 1}. ${this.actionLabel(action)}`,
      run: () => {
        scene.actions = scene.actions.filter((_, i) => i !== index);
        this.changed();
      },
    };
  }

  confirmRemovePhrase(owner: { phrases: string[] }, index: number): void {
    const phrase = owner.phrases[index];
    if (phrase === undefined) return;
    this.confirmAsk = {
      question: 'Deseja realmente excluir esta frase?',
      detail: `“${phrase}”`,
      run: () => { owner.phrases = this.removePhrase(owner.phrases, index); },
    };
  }

  actionIcon(type: SceneActionType): string {
    return this.actions.find((item) => item.type === type)?.icon ?? 'ellipse-outline';
  }

  closeEditor(): void {
    this.editingSceneId = null;
    this.editingCommandId = null;
    this.addingAction = false;
    this.actionFilter = '';
  }

  actionParam(type: SceneActionType): string | undefined {
    return this.actions.find((item) => item.type === type)?.param;
  }

  /** Smart Life (cache da ponte): para as ações "cena"/"aparelho" do Smart Life. */
  tuyaScenes: Array<{ homeId: string; id: string; name: string }> = [];
  tuyaDevices: Array<{ id: string; name: string; room: string }> = [];

  /** Dispositivos cadastrados com controle pela rede (para a ação "Ligar/desligar dispositivo"). */
  localDevices: Array<{ id: string; name: string; room: string }> = [];

  setLocalDevice(action: SceneAction, id: string | null, mode: string | null): void {
    const [oldId = '', oldMode = 'on'] = (action.text ?? '').split('|');
    const newId = id ?? oldId;
    const name = this.localDevices.find((item) => item.id === newId)?.name ?? '';
    action.text = `${newId}|${mode ?? oldMode}|${name}`;
    this.changed();
  }

  setTuyaDevice(action: SceneAction, id: string | null, mode: string | null): void {
    const [oldId = '', oldMode = 'on'] = (action.text ?? '').split('|');
    const newId = id ?? oldId;
    const name = this.tuyaDevices.find((item) => item.id === newId)?.name ?? '';
    action.text = `${newId}|${mode ?? oldMode}|${name}`;
    this.changed();
  }

  /** Smart Life conectado? (mostra o botão de sincronizar) */
  smartLifeOn = false;
  syncing = false;
  syncNote = '';

  async syncSmartLife(): Promise<void> {
    this.syncing = true;
    this.syncNote = '';
    this.changeDetector.detectChanges();
    try {
      const data = await firstValueFrom(this.http.post<{ result?: { scenesAdded: number; scenesRenamed: number; scenesRemoved: number; scenes: number } }>(`http://${savedAddress()}:8766/tuya/sync`, {}, { timeout: 120000 } as object));
      await this.scenesService.reloadFromBridge();
      void this.loadOptions();
      const r = data.result;
      const parts = r ? [r.scenesAdded && `${r.scenesAdded} nova(s)`, r.scenesRenamed && `${r.scenesRenamed} renomeada(s)`, r.scenesRemoved && `${r.scenesRemoved} apagada(s)`].filter(Boolean) : [];
      this.syncNote = parts.length ? `Cenas do Smart Life: ${parts.join(', ')}.` : `Cenas em dia com o Smart Life (${r?.scenes ?? 0}).`;
    } catch (error) {
      this.syncNote = (error as { error?: { error?: string } })?.error?.error || 'A ponte não respondeu.';
    } finally {
      this.syncing = false;
      this.changeDetector.detectChanges();
      setTimeout(() => { this.syncNote = ''; this.changeDetector.detectChanges(); }, 8000);
    }
  }

  // ---------- Grupos de cenas ----------
  groupFilter = '';

  get sceneGroups(): Array<{ name: string; count: number }> {
    const counts = new Map<string, number>();
    for (const scene of this.file.scenes) if (scene.group) counts.set(scene.group, (counts.get(scene.group) ?? 0) + 1);
    return [...counts].map(([name, count]) => ({ name, count })).sort((a, b) => a.name.localeCompare(b.name));
  }

  get ungroupedCount(): number {
    return this.file.scenes.filter((scene) => !scene.group).length;
  }

  get visibleScenes(): Scene[] {
    if (!this.groupFilter) return this.file.scenes;
    if (this.groupFilter === '__none') return this.file.scenes.filter((scene) => !scene.group);
    return this.file.scenes.filter((scene) => scene.group === this.groupFilter);
  }

  /** Número do card (posição na lista completa), para "editar cena 2" continuar valendo com filtro. */
  sceneNumber(scene: Scene): number {
    return this.file.scenes.indexOf(scene) + 1;
  }

  /** Agrupa pelo cômodo que aparece no nome ("Ligar luz escada" → Escada). Só cenas sem grupo. */
  organizeByRoom(): void {
    const rooms: Array<[RegExp, string]> = [
      [/area de lazer|lazer|gourmet/, 'Área de lazer'], [/escada/, 'Escada'], [/jardim|planta|grama/, 'Jardim'], [/lavanderia/, 'Lavanderia'],
      [/escritorio/, 'Escritório'], [/quarto/, 'Quarto'], [/cozinha/, 'Cozinha'], [/sala/, 'Sala'], [/banheiro/, 'Banheiro'],
      [/garagem|portao/, 'Garagem'], [/varanda|sacada/, 'Varanda'], [/corredor|hall/, 'Corredor'], [/camera|seguranca|alarme|porta/, 'Segurança'],
      [/dormir|amanheceu|bom dia|boa noite|cinema|filme/, 'Rotinas'],
    ];
    let moved = 0;
    for (const scene of this.file.scenes) {
      if (scene.group) continue;
      const name = normalize(scene.name);
      const hit = rooms.find(([pattern]) => pattern.test(name));
      if (hit) { scene.group = hit[1]; moved++; }
    }
    if (moved) this.changed();
    this.syncNote = moved ? `${moved} cena(s) organizadas por cômodo.` : 'Nenhuma cena sem grupo para organizar pelo nome.';
    this.changeDetector.detectChanges();
    setTimeout(() => { this.syncNote = ''; this.changeDetector.detectChanges(); }, 6000);
  }

  readonly splitButton = splitButton;
  readonly splitField = splitField;
  readonly joinField = joinField;
  readonly joinButton = joinButton;

  // ---------- Frases (cenas e comandos) ----------

  addPhrase(list: string[], input: HTMLInputElement): string[] {
    const phrase = input.value.trim().replace(/[?!.]+$/, '');
    input.value = '';
    if (!phrase || list.some((item) => item.toLowerCase() === phrase.toLowerCase())) return list;
    this.changed();
    return [...list, phrase];
  }

  removePhrase(list: string[], index: number): string[] {
    this.changed();
    return list.filter((_, i) => i !== index);
  }

  // ---------- Comandos ----------

  newCommand(): void {
    const command: CustomCommand = { id: newId(), phrases: [], reply: '', sceneId: undefined };
    this.file.commands = [...this.file.commands, command];
    this.editingCommandId = command.id;
    this.changed();
  }

  editCommand(command: CustomCommand): void {
    this.editingCommandId = command.id;
    this.editingSceneId = null;
  }

  deleteCommand(command: CustomCommand): void {
    const phrase = command.phrases[0] ? `“${command.phrases[0]}”` : 'sem frase';
    this.confirmAsk = {
      question: 'Deseja realmente excluir este comando de voz?',
      detail: `Comando ${phrase}. Isso não pode ser desfeito.`,
      run: () => this.deleteCommandNow(command),
    };
  }

  private deleteCommandNow(command: CustomCommand): void {
    this.file.commands = this.file.commands.filter((item) => item.id !== command.id);
    if (this.editingCommandId === command.id) this.editingCommandId = null;
    this.changed();
  }

  sceneName(id?: string): string {
    return this.file.scenes.find((scene) => scene.id === id)?.name ?? '';
  }

  /** "editar cena 2", "nova cena", "novo comando" (vindo do LUCKY). */
  private applyEditRequest(): void {
    const request = this.ui.takeEdit(['scene', 'command']);
    if (!request) return;
    if (request.kind === 'scene') {
      this.view = 'scenes';
      const scene = request.id ? this.file.scenes.find((item) => item.id === request.id) : undefined;
      if (scene) this.editScene(scene); else this.newScene();
    } else {
      this.view = 'commands';
      const command = request.id ? this.file.commands.find((item) => item.id === request.id) : undefined;
      if (command) this.editCommand(command); else this.newCommand();
    }
    this.changeDetector.detectChanges();
  }

  // ---------- Preencher por voz (o LUCKY edita o modal aberto) ----------

  /** Muda algo no modal pelo LUCKY: salva e redesenha. */
  private voiceChanged(reply: string): string {
    this.changed();
    this.changeDetector.detectChanges();
    return reply;
  }

  readonly sceneVoiceForm: VoiceForm = {
    active: () => !!this.editingScene,
    title: () => `cena ${this.editingScene?.name ?? ''}`,
    hints: ['nome Jantar', 'ícone lua', 'adiciona acender a luz e tocar a campainha', 'remove a ação 2', 'frase hora do jantar', 'pedir confirmação', 'testar', 'concluir'],
    apply: (raw) => {
      const scene = this.editingScene;
      if (!scene) return null;
      const text = stripFill(raw);
      const said = normalize(text);
      let value: string | null;
      if ((value = fieldValue(text, 'nome', 't[ií]tulo'))) {
        scene.name = capitalize(value.replace(/[.!?]+$/, '')).slice(0, 30);
        return this.voiceChanged(`Nome: ${scene.name}.`);
      }
      if ((value = fieldValue(text, '[íi]cone', 's[íi]mbolo', 'desenho'))) {
        const icon = iconFor(value);
        if (!icon) return `Não tenho ícone de ${value}. Tenho: ${ICON_HINT}.`;
        scene.icon = icon;
        return this.voiceChanged('Ícone trocado.');
      }
      // Frases que ativam a cena
      const removePhrase = /^(?:remove|remova|tira|tire|apaga|apague|exclui|exclua)\s+(?:a\s+)?frase\s+(.+)$/i.exec(text);
      if (removePhrase) {
        const index = spokenIndex(removePhrase[1], scene.phrases.length) ?? scene.phrases.findIndex((phrase) => normalize(phrase) === normalize(removePhrase[1]));
        if (index === null || index < 0) return 'Não achei essa frase.';
        return this.askByVoice('Deseja realmente excluir a frase “' + scene.phrases[index] + '”?', '', () => { scene.phrases = scene.phrases.filter((_, i) => i !== index); this.changed(); });
      }
      const phrase = /^(?:adiciona|adicione|acrescenta|acrescente|nova)?\s*(?:a\s+)?frase(?:\s+de\s+ativa[cç][aã]o)?\s*(?:é|e|:)?\s+(.+)$/i.exec(text);
      if (phrase) {
        const p = phrase[1].trim().replace(/^["“]|["”]$/g, '').replace(/[.!?]+$/, '');
        if (!scene.phrases.some((item) => normalize(item) === normalize(p))) scene.phrases = [...scene.phrases, p];
        return this.voiceChanged(`Frase “${p}” adicionada.`);
      }
      // Opções
      if (/\b(sem|nao|nunca)\s+(pedir\s+)?confirmacao\b|nao pedir confirmacao|nao precisa confirmar/.test(said)) { scene.confirm = false; return this.voiceChanged('Sem confirmação.'); }
      if (/\b(pedir|pede|com|exigir)\s+confirmacao\b|^confirmacao$/.test(said)) { scene.confirm = true; return this.voiceChanged('Vou pedir confirmação antes de executar.'); }
      if (/\b(nao mostrar|esconder|esconde|tirar|sem)\s+(o\s+)?botao\b/.test(said)) { scene.showButton = false; return this.voiceChanged('Sem botão na tela Início.'); }
      if (/\b(mostrar|mostra|mostre|com)\s+(como\s+)?(o\s+)?botao\b/.test(said)) { scene.showButton = true; return this.voiceChanged('Vai aparecer como botão.'); }
      // Ações
      if (/^(limpa|limpar|apaga|apagar|remove|remover)\s+(todas\s+)?(as\s+)?acoes$/.test(said)) { return this.askByVoice('Deseja realmente excluir todas as ' + scene.actions.length + ' ações da cena?', '', () => { scene.actions = []; this.changed(); }); }
      const removeAction = /^(?:remove|remova|remover|tira|tire|apaga|apague|exclui|exclua)\s+(?:a\s+)?(?:acao\s+)?(\S+)(?:\s+acao)?$/.exec(said);
      if (removeAction && (said.includes('acao') || spokenIndex(removeAction[1], scene.actions.length) !== null)) {
        const index = spokenIndex(removeAction[1], scene.actions.length);
        if (index === null) return `A cena tem ${scene.actions.length} ações. Diga o número.`;
        const label = this.actionLabel(scene.actions[index]);
        return this.askByVoice('Deseja realmente excluir a ação ' + (index + 1) + ': ' + label + '?', '', () => { scene.actions = scene.actions.filter((_, i) => i !== index); this.changed(); });
      }
      const move = /^(sobe|subir|suba|desce|descer|desca)\s+(?:a\s+)?(?:acao\s+)?(\S+)$/.exec(said);
      if (move) {
        const index = spokenIndex(move[2], scene.actions.length);
        if (index === null) return 'Qual ação? Diga o número.';
        this.moveAction(scene, index, move[1].startsWith('s') ? -1 : 1);
        return this.voiceChanged('Ordem trocada.');
      }
      const replace = /^(?:as\s+)?(?:acoes|a cena faz|ela faz|faz|fazer|trocar as acoes por|troca as acoes por)\s*(?:sao|e|:)?\s+(.+)$/i.exec(normalize(text) === said ? text : text);
      const add = /^(?:adiciona|adicione|adicionar|acrescenta|acrescente|inclui|inclua|mais|tamb[eé]m|e tamb[eé]m|depois)\s+(?:a\s+|uma\s+)?(?:a[cç][aã]o\s+(?:de\s+|para\s+|pra\s+)?)?(.+)$/i.exec(text);
      const steps = add?.[1] ?? (replace && /^(as\s+)?(acoes|a cena faz|ela faz|trocar|troca)/.test(said) ? replace[1] : null);
      if (steps) {
        const parsed = parseSceneActions(steps);
        if (!parsed.actions.length) return `Não entendi a ação “${steps}”.`;
        scene.actions = add ? [...scene.actions, ...parsed.actions] : parsed.actions;
        const labels = parsed.actions.map((action) => this.actionLabel(action)).join(', ');
        return this.voiceChanged(`${add ? 'Adicionei' : 'Ações'}: ${labels}.${parsed.ignored.length ? ` Não entendi: ${parsed.ignored.join(', ')}.` : ''}`);
      }
      if (/^(testa|testar|teste|executa|executar|execute|roda|rodar)(\s+a\s+cena)?$/.test(said)) { this.runScene(scene); return 'Testando a cena.'; }
      if (isCloseCommand(said) || /^(concluir|conclui|concluido|pronto|salvar|salva|salve|terminei|finalizar|finaliza|ok pode fechar)$/.test(said)) {
        const name = scene.name;
        this.closeEditor();
        this.changeDetector.detectChanges();
        return `Cena ${name} salva.`;
      }
      return null;
    },
  };

  readonly commandVoiceForm: VoiceForm = {
    active: () => !!this.editingCommand,
    title: () => 'comando de voz',
    hints: ['frase abre o portão', 'resposta Portão aberto', 'cena Cinema', 'sem cena', 'concluir'],
    apply: (raw) => {
      const command = this.editingCommand;
      if (!command) return null;
      const text = stripFill(raw);
      const said = normalize(text);
      let value: string | null;
      const removePhrase = /^(?:remove|remova|tira|tire|apaga|apague)\s+(?:a\s+)?frase\s+(.+)$/i.exec(text);
      if (removePhrase) {
        const index = spokenIndex(removePhrase[1], command.phrases.length) ?? command.phrases.findIndex((phrase) => normalize(phrase) === normalize(removePhrase[1]));
        if (index === null || index < 0) return 'Não achei essa frase.';
        return this.askByVoice('Deseja realmente excluir a frase “' + command.phrases[index] + '”?', '', () => { command.phrases = command.phrases.filter((_, i) => i !== index); this.changed(); });
      }
      const phrase = /^(?:adiciona|adicione|nova)?\s*(?:a\s+)?frase\s*(?:é|e|:)?\s+(.+)$/i.exec(text);
      if (phrase) {
        const p = phrase[1].trim().replace(/[.!?]+$/, '');
        if (!command.phrases.some((item) => normalize(item) === normalize(p))) command.phrases = [...command.phrases, p];
        return this.voiceChanged(`Frase “${p}” adicionada.`);
      }
      if ((value = fieldValue(text, 'resposta', 'responder', 'responde', 'ele diz', 'falar'))) {
        command.reply = capitalize(value);
        return this.voiceChanged('Resposta definida.');
      }
      if (/^(sem cena|nenhuma cena|tira a cena|tirar a cena)$/.test(said)) { command.sceneId = undefined; return this.voiceChanged('Sem cena.'); }
      if ((value = fieldValue(text, 'cena', 'executar a cena', 'executa a cena', 'rodar a cena'))) {
        const target = this.file.scenes.find((scene) => normalize(scene.name) === normalize(value!)) ?? this.file.scenes.find((scene) => normalize(scene.name).includes(normalize(value!)));
        if (!target) return `Não achei a cena ${value}. Cenas: ${this.file.scenes.map((scene) => scene.name).join(', ')}.`;
        command.sceneId = target.id;
        return this.voiceChanged(`Vai executar a cena ${target.name}.`);
      }
      if (isCloseCommand(said) || /^(concluir|conclui|pronto|salvar|salva|terminei|finalizar)$/.test(said)) {
        this.closeEditor();
        this.changeDetector.detectChanges();
        return 'Comando salvo.';
      }
      return null;
    },
  };

  trackById(_: number, item: { id: string }): string {
    return item.id;
  }
}
