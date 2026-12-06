import { ChangeDetectorRef, Component, inject } from '@angular/core';
import { AuthService } from './auth.service';

/** Tela de entrada: nada do LUCKY aparece (nem funciona) sem login. */
@Component({
  selector: 'app-lucky-login',
  templateUrl: 'lucky-login.component.html',
  styleUrls: ['lucky-login.component.scss'],
  standalone: false,
})
export class LuckyLoginComponent {
  readonly auth = inject(AuthService);
  private readonly changeDetector = inject(ChangeDetectorRef);

  login = '';
  /** Primeiro acesso (nuvem sem contas): código de instalação e nome do administrador. */
  code = '';
  name = '';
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
    if (this.auth.needsSetup && !this.code.trim()) {
      this.error = 'Informe o código de instalação.';
      return;
    }
    this.busy = true;
    try {
      if (this.auth.needsSetup) await this.auth.setup(this.code.trim().toUpperCase(), this.login.trim(), this.name.trim(), this.password);
      else await this.auth.login(this.login.trim(), this.password);
      this.password = '';
    } catch (error) {
      const status = (error as { status?: number }).status;
      this.error = status === undefined || status === 0
        ? 'Não consegui falar com o LUCKY. Confira sua internet e tente de novo.'
        : (error as Error).message || 'Não foi possível entrar.';
    } finally {
      this.busy = false;
      this.changeDetector.detectChanges();
    }
  }
}
