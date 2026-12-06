import { Component, inject } from '@angular/core';
import { ActivatedRoute } from '@angular/router';

/**
 * SÓ EM DESENVOLVIMENTO (não existe na versão publicada): mostra uma tela de Aplicativos sozinha,
 * do tamanho da área real da tela, para conferir o layout. /home/preview/pc?dock=1 simula o player aberto.
 */
@Component({
  selector: 'app-dev-preview',
  template: `
    <div class="pv" [class.dock]="dock">
      @switch (app) {
        @case ('pc') { <app-apps-pc></app-apps-pc> }
        @case ('clima') { <app-apps-weather></app-apps-weather> }
        @case ('noticias') { <app-apps-news></app-apps-news> }
      }
    </div>
    @if (dock) { <div class="fake-dock">player (simulado)</div> }
  `,
  styles: [`
    :host { display: block; min-height: 100vh; background: radial-gradient(ellipse at 95% 100%, rgba(0, 92, 176, 0.12), transparent 34%), #020a15; }
    .pv { box-sizing: border-box; height: calc(100vh - 112px - 30px); margin: 0 auto; padding: 20px 24px 10px; max-width: 1600px; }
    .pv.dock { height: calc(100vh - 112px - 98px); }
    .fake-dock { position: fixed; right: 0; bottom: 0; left: 0; height: 88px; display: grid; place-items: center; border-top: 1px solid rgba(56, 189, 248, 0.4); background: #06111d; color: #64748b; font: 600 0.85rem 'DM Sans', sans-serif; }
  `],
  standalone: false,
})
export class DevPreviewComponent {
  private readonly route = inject(ActivatedRoute);
  readonly app = this.route.snapshot.paramMap.get('app') ?? 'pc';
  readonly dock = this.route.snapshot.queryParamMap.has('dock');
}
