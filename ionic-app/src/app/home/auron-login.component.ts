import { ChangeDetectorRef, Component, inject } from '@angular/core';
import { AuthService } from './auth.service';

/** Tela de entrada: nada do LUCKY aparece (nem funciona) sem login. */
@Component({
  selector: 'app-auron-login',
  templateUrl: 'auron-login.component.html',
  styleUrls: ['auron-login.component.scss'],
  standalone: false,
})
export class AuronLoginComponent {
  private readonly auth = inject(AuthService);
  private readonly changeDetector = inject(ChangeDetectorRef);

  login = '';
  password = '';
  showPassword = false;
  busy = false;
  error = '';
  readonly year = new Date().getFullYear();

  async submit(): Promise<void> {
    if (this.busy) return;
    this.error = '';
    if (!this.login.trim() || !this.password) {
      this.error = 'Preencha o login e a senha.';
      return;
    }
    this.busy = true;
    try {
      await this.auth.login(this.login.trim(), this.password);
      this.password = '';
    } catch (error) {
      const status = (error as { status?: number }).status;
      this.error = status === undefined || status === 0
        ? 'Não consegui falar com o computador do LUCKY. Ele está ligado e na mesma rede?'
        : (error as Error).message || 'Não foi possível entrar.';
    } finally {
      this.busy = false;
      this.changeDetector.detectChanges();
    }
  }
}
