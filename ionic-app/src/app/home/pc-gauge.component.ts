import { ChangeDetectionStrategy, ChangeDetectorRef, Component, Input, NgZone, OnChanges, OnDestroy, inject } from '@angular/core';

let uid = 0;

/**
 * Medidor premium (CPU/Memória): anel grosso com degradê e brilho, marcações que acendem até o
 * valor, bolinha luminosa na ponta, disco central com profundidade e número que conta até o valor.
 */
@Component({
  selector: 'app-pc-gauge',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="g" [style.--c1]="from" [style.--c2]="to">
      <svg viewBox="0 0 200 200" aria-hidden="true">
        <defs>
          <linearGradient [attr.id]="id + 'a'" x1="0" y1="0" x2="1" y2="1"><stop offset="0" [attr.stop-color]="from"/><stop offset="1" [attr.stop-color]="to"/></linearGradient>
          <radialGradient [attr.id]="id + 'd'" cx="50%" cy="38%" r="65%"><stop offset="0" stop-color="#16365e"/><stop offset="0.6" stop-color="#0a1a33"/><stop offset="1" stop-color="#030912"/></radialGradient>
          <radialGradient [attr.id]="id + 'h'" cx="50%" cy="20%" r="55%"><stop offset="0" stop-color="#ffffff" stop-opacity="0.18"/><stop offset="1" stop-color="#ffffff" stop-opacity="0"/></radialGradient>
          <filter [attr.id]="id + 'g'" x="-30%" y="-30%" width="160%" height="160%"><feGaussianBlur stdDeviation="4" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge></filter>
        </defs>
        <!-- trilho e arco -->
        <circle cx="100" cy="100" r="94" fill="none" stroke="rgba(56,189,248,0.18)" stroke-width="1.5"/>
        <circle cx="100" cy="100" r="74" fill="none" stroke="rgba(30,58,95,0.55)" stroke-width="18"/>
        <circle cx="100" cy="100" r="74" fill="none" [attr.stroke]="'url(#' + id + 'a)'" stroke-width="18" stroke-linecap="round"
                [attr.stroke-dasharray]="dash" transform="rotate(-90 100 100)" [attr.filter]="'url(#' + id + 'g)'" class="arc"/>
        <!-- disco central 3D -->
        <circle cx="100" cy="100" r="62" [attr.fill]="'url(#' + id + 'd)'" stroke="rgba(56,189,248,0.25)" stroke-width="1"/>
        <circle cx="100" cy="100" r="62" [attr.fill]="'url(#' + id + 'h)'"/>
      </svg>
      <div class="v">
        <strong>{{ shown }}<em>%</em></strong>
        <small>{{ label }}</small>
      </div>
    </div>
  `,
  styles: [`
    :host { display: block; container-type: size; }
    .g { position: relative; width: 100%; height: 100%; filter: drop-shadow(0 10px 22px rgba(0, 0, 0, 0.55)); }
    svg { width: 100%; height: 100%; overflow: visible; }
    .arc { transition: stroke-dasharray 0.7s cubic-bezier(.2,.8,.2,1); }
    .sheen { transform-origin: 100px 100px; animation: sheen 5s linear infinite; }
    @keyframes sheen { to { transform: rotate(360deg); } }
    .v { position: absolute; inset: 0; display: grid; place-content: center; justify-items: center; pointer-events: none; }
    strong { color: #fff; font-size: 27cqh; font-weight: 800; line-height: 1; text-shadow: 0 0 18px var(--c1); }
    strong em { font-size: 0.5em; font-style: normal; }
    small { margin-top: 4px; color: #cfe3f5; font-size: 9cqh; letter-spacing: 0.02em; white-space: nowrap; }
  `],
  standalone: false,
})
export class PcGaugeComponent implements OnChanges, OnDestroy {
  private readonly cd = inject(ChangeDetectorRef);
  private readonly zone = inject(NgZone);
  @Input() value = 0;
  @Input() label = '';
  @Input() from = '#67e8f9';
  @Input() to = '#2563eb';
  readonly id = `pcg${++uid}`;
  readonly ticks = Array.from({ length: 60 }, (_, i) => i * 6);
  shown = 0;
  private frame = 0;

  /** comprimento do arco para o valor mostrado (raio 74) */
  get dash(): string { const c = 2 * Math.PI * 74; return `${(this.shown / 100) * c} ${c}`; }
  get knob(): { x: number; y: number } {
    const a = (this.shown / 100) * 2 * Math.PI - Math.PI / 2;
    return { x: 100 + 74 * Math.cos(a), y: 100 + 74 * Math.sin(a) };
  }

  /** número conta até o valor novo */
  ngOnChanges(): void {
    const target = Math.max(0, Math.min(100, Math.round(this.value)));
    cancelAnimationFrame(this.frame);
    const start = this.shown;
    const t0 = performance.now();
    this.zone.runOutsideAngular(() => {
      const step = (t: number) => {
        // o relógio do quadro pode vir um pouco antes de t0: sem limitar, o número ia para valores absurdos
        const k = Math.max(0, Math.min(1, (t - t0) / 600));
        this.shown = Math.round(start + (target - start) * (1 - Math.pow(1 - k, 3)));
        this.cd.detectChanges();
        if (k < 1) this.frame = requestAnimationFrame(step);
      };
      this.frame = requestAnimationFrame(step);
    });
  }

  ngOnDestroy(): void { cancelAnimationFrame(this.frame); }
}
