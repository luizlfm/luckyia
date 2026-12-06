import { Component, EventEmitter, HostListener, Input, OnDestroy, OnInit, Output, inject } from '@angular/core';
import { normalize } from './lucky-brain';
import { LuckyUiService } from './lucky-ui.service';
import { VoiceForm } from './lucky-voice-form';

/**
 * Janela "Deseja excluir…? Sim / Não". O LUCKY fala a pergunta e aceita a resposta por voz.
 * Uso: <app-lucky-confirm [question]="…" [detail]="…" (answer)="…" />
 */
@Component({
  selector: 'app-lucky-confirm',
  template: `
    <div class="scrim" (click)="reply(false)">
      <section class="confirm" role="alertdialog" aria-modal="true" [attr.aria-label]="question" (click)="$event.stopPropagation()">
        <span class="icon" aria-hidden="true"><ion-icon name="trash-outline"></ion-icon></span>
        <h2>{{ question }}</h2>
        @if (detail) { <p>{{ detail }}</p> }
        <small><ion-icon name="mic-outline" aria-hidden="true"></ion-icon>Pode responder falando: “sim” ou “não”.</small>
        <div class="actions">
          <button type="button" class="no" (click)="reply(false)">Não</button>
          <button type="button" class="yes" (click)="reply(true)" autofocus>Sim, excluir</button>
        </div>
      </section>
    </div>
  `,
  styles: [`
    .scrim { position: fixed; inset: 0; z-index: 400; display: grid; place-items: center; padding: 18px; background: rgba(2, 7, 12, 0.8); backdrop-filter: blur(3px); }
    .confirm { display: grid; justify-items: center; gap: 10px; width: min(100%, 420px); padding: 26px 24px 20px; border: 1px solid rgba(248, 113, 113, 0.45); border-radius: 18px; background: linear-gradient(170deg, #1a1016, #0b0f17); color: #e6f1fb; text-align: center; box-shadow: 0 30px 80px rgba(0, 0, 0, 0.6); font-family: 'DM Sans', sans-serif; }
    .icon { display: grid; place-items: center; width: 52px; height: 52px; border: 1.5px solid #f87171; border-radius: 50%; background: rgba(248, 113, 113, 0.12); color: #fca5a5; font-size: 24px; }
    h2 { margin: 4px 0 0; font: 700 1.15rem 'Space Grotesk', sans-serif; }
    p { margin: 0; color: #a9b8c8; font-size: 0.88rem; }
    small { display: inline-flex; align-items: center; gap: 6px; color: #7f95ab; font-size: 0.76rem; }
    .actions { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; width: 100%; margin-top: 8px; }
    button { height: 42px; border-radius: 11px; font: 700 0.9rem 'DM Sans', sans-serif; cursor: pointer; }
    .no { border: 1px solid rgba(80, 170, 255, 0.25); background: transparent; color: #dbeafe; }
    .yes { border: 0; background: linear-gradient(135deg, #f87171, #dc2626); color: #fff; box-shadow: 0 0 16px rgba(248, 113, 113, 0.3); }
  `],
  standalone: false,
})
export class LuckyConfirmComponent implements OnInit, OnDestroy {
  private readonly ui = inject(LuckyUiService);
  @Input() question = 'Deseja excluir?';
  @Input() detail = '';
  /** false quando quem abriu já fala a pergunta (pedido por voz). */
  @Input() speak = true;
  /** false = só responde por clique (ações sérias, ex.: desconectar o Smart Life). */
  @Input() voice = true;
  @Output() readonly answer = new EventEmitter<boolean>();
  private answered = false;

  /** Enquanto aberta, "sim"/"não" falados respondem esta janela. */
  private readonly voiceForm: VoiceForm = {
    active: () => !this.answered,
    title: () => 'confirmação',
    hints: ['sim', 'não'],
    apply: (raw) => {
      const said = normalize(raw).replace(/^(lucky|luke|luk|luc|luck|lucki|luki|luky|lukey|luqui|luque|look|kyro|kiro|kairo|cairo|lucky|aurora)\s*/, '');
      if (/^(sim|s|pode|pode excluir|exclui|excluir|confirmo|confirma|isso|ok|claro|sim excluir|sim pode)\b/.test(said)) { this.reply(true); return 'Excluído.'; }
      if (/^(nao|n|cancela|cancelar|deixa|melhor nao|nao exclui|esquece)\b/.test(said)) { this.reply(false); return 'Tudo bem, não excluí.'; }
      return 'Responda “sim” para excluir ou “não” para cancelar.';
    },
  };

  ngOnInit(): void {
    if (this.voice) this.ui.registerForm(this.voiceForm);
    if (this.speak) this.ui.speak(`${this.question} Sim ou não?`);
  }

  ngOnDestroy(): void {
    this.ui.unregisterForm(this.voiceForm);
  }

  @HostListener('document:keydown.escape')
  onEscape(): void {
    this.reply(false);
  }

  reply(yes: boolean): void {
    if (this.answered) return;
    this.answered = true;
    this.ui.unregisterForm(this.voiceForm);
    this.answer.emit(yes);
  }
}
