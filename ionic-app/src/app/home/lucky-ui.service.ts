import { Injectable } from '@angular/core';
import { BehaviorSubject, Subject } from 'rxjs';
import { VoiceForm } from './lucky-voice-form';

/**
 * "Controle remoto" do app: o LUCKY (voz ou cena) manda comandos de tela.
 * Se a tela de Câmeras ainda não está aberta, o pedido fica guardado e é
 * aplicado assim que ela abrir (ex.: "expandir câmera 1").
 */
export type UiCommand =
  | { type: 'openCamera'; channel: number }
  | { type: 'snapshot'; channel: number }
  | { type: 'layout'; value: number }
  | { type: 'mark'; mode: 'off' | 'moving' | 'all' }
  | { type: 'nextCamera' } | { type: 'prevCamera' } | { type: 'closeCamera' }
  | { type: 'nextPage' } | { type: 'prevPage' }
  | { type: 'screen'; id: string }
  | { type: 'back' };

/** Abrir um formulário pelo LUCKY: editar (id) ou criar (sem id). */
export interface EditRequest {
  kind: 'scene' | 'command' | 'device';
  id?: string;
}

@Injectable({ providedIn: 'root' })
export class LuckyUiService {
  /** Comandos para a tela de Câmeras. */
  readonly camera$ = new Subject<UiCommand>();
  /** Navegação entre telas (tratada pela página principal). */
  readonly screen$ = new Subject<UiCommand>();
  /** Voz do LUCKY (falar respostas / sempre ouvindo): estado atual e pedidos de mudança (tela Configurações). */
  readonly voiceState$ = new BehaviorSubject<{ speak: boolean; wake: boolean }>({ speak: true, wake: true });
  readonly voiceSet$ = new Subject<{ speak?: boolean; wake?: boolean }>();

  /** Frases que as telas pedem para o LUCKY falar (ex.: "Deseja excluir…?"). */
  readonly say$ = new Subject<string>();

  speak(text: string): void {
    this.say$.next(text);
  }

  /** Só tocar uma frase com a voz do LUCKY (ex.: "Ouvir" da pronúncia), sem esperar resposta. */
  readonly preview$ = new Subject<string>();

  previewVoice(text: string): void {
    this.preview$.next(text);
  }

  /** Frase enviada ao Lucky como se você tivesse digitado (ex.: "aprenda o comando …"). */
  readonly prompt$ = new Subject<string>();

  prompt(text: string): void {
    this.prompt$.next(text);
  }

  /** Tela aberta agora (id da aba), mantida pela página principal. */
  currentScreen = 'inicio';
  /** Barra do LUCKY no topo da tela Início: lê o status e aciona o microfone do assistente. */
  statusText?: () => string;
  micTap?: () => void;
  micOn?: () => boolean;
  /** Tela de Câmeras está aberta agora? */
  cameraScreenOpen = false;
  private pending: UiCommand[] = [];

  send(command: UiCommand): void {
    if (command.type === 'screen' || command.type === 'back') {
      this.screen$.next(command);
      return;
    }
    if (this.cameraScreenOpen) this.camera$.next(command);
    else {
      this.pending.push(command);
      this.screen$.next({ type: 'screen', id: 'cameras' });
    }
  }

  /** Pedidos de abrir formulário; ficam guardados até a tela certa abrir. */
  readonly edit$ = new Subject<EditRequest>();
  private pendingEdit: EditRequest | null = null;

  openEditor(request: EditRequest): void {
    this.pendingEdit = request;
    this.screen$.next({ type: 'screen', id: request.kind === 'device' ? 'system' : 'automacao' });
    // Se a tela já está aberta, ela recebe na hora; senão pega em takeEdit() ao abrir.
    setTimeout(() => { if (this.pendingEdit === request) this.edit$.next(request); }, 50);
  }

  /** A tela chama ao abrir (ou ao receber edit$): pega o pedido do seu tipo. */
  takeEdit(kinds: Array<EditRequest['kind']>): EditRequest | null {
    const request = this.pendingEdit;
    if (!request || !kinds.includes(request.kind)) return null;
    this.pendingEdit = null;
    return request;
  }

  /** Formulários que aceitam ditado (registrados pelas telas). */
  private forms: VoiceForm[] = [];

  registerForm(form: VoiceForm): void {
    this.forms = [...this.forms.filter((item) => item !== form), form];
  }

  unregisterForm(form: VoiceForm): void {
    this.forms = this.forms.filter((item) => item !== form);
  }

  /** Formulário aberto agora (o mais recente), ou null. */
  get activeForm(): VoiceForm | null {
    return [...this.forms].reverse().find((form) => form.active()) ?? null;
  }

  /** A tela de Câmeras chama ao abrir: recebe o que ficou pendente. */
  takePending(): UiCommand[] {
    const list = this.pending;
    this.pending = [];
    return list;
  }
}
