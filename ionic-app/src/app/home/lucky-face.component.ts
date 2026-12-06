import { ChangeDetectionStrategy, ChangeDetectorRef, Component, ElementRef, HostListener, Input, inject } from '@angular/core';

/** Acessório que o LUCKY usa conforme o tempo. */
export type LuckyGear = 'none' | 'sunglasses' | 'umbrella' | 'scarf';

/**
 * Rosto animado do LUCKY (mesmo visual do Início): flutua, pisca, os olhos seguem o mouse,
 * a boca mexe quando ele fala e ele usa acessórios do tempo (óculos, guarda-chuva, cachecol).
 */
@Component({
  selector: 'app-lucky-face',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="lf" [class.talking]="talking" [class.happy]="happy" [style.--s]="size / 120" [style.--lx.px]="look.x" [style.--ly.px]="look.y">
      <span class="glow"></span>
      @if (gear === 'umbrella') {
        <svg class="umbrella" viewBox="0 0 120 80" aria-hidden="true">
          <path d="M10 46 Q60 -14 110 46 Q97 36 85 46 Q72 36 60 46 Q48 36 35 46 Q23 36 10 46z" fill="#38bdf8" stroke="#0369a1" stroke-width="2"/>
          <path d="M60 46 V74 a6 6 0 0 1 -12 0" fill="none" stroke="#e2e8f0" stroke-width="4" stroke-linecap="round"/>
          <g class="drops" fill="#7dd3fc"><circle cx="18" cy="60" r="2.5"/><circle cx="100" cy="64" r="2.5"/><circle cx="8" cy="72" r="2"/><circle cx="112" cy="76" r="2"/></g>
        </svg>
      }
      <div class="head">
        <span class="antenna"><i></i></span>
        <span class="ear l"></span><span class="ear r"></span>
        <div class="visor">
          <span class="eye l"></span><span class="eye r"></span>
          @if (gear === 'sunglasses') { <span class="shades"><i></i><i></i></span> }
          <span class="smile"></span>
          <span class="mouth"><i></i><i></i><i></i><i></i><i></i></span>
        </div>
        <span class="chin"></span>
        @if (gear === 'scarf') { <span class="scarf"><i></i></span> }
      </div>
    </div>
  `,
  styles: [`
    :host { display: inline-grid; place-items: center; cursor: pointer; }
    .lf { position: relative; width: calc(120px * var(--s)); height: calc(120px * var(--s)); animation: float 3.2s ease-in-out infinite; }
    .glow { position: absolute; inset: 10%; border-radius: 50%; background: radial-gradient(circle, rgba(34, 211, 238, 0.45), transparent 65%); filter: blur(calc(8px * var(--s))); animation: pulse 2.6s ease-in-out infinite; }
    .head { position: absolute; left: 16%; top: 22%; width: 68%; height: 62%; border-radius: 42% 42% 38% 38%; background: linear-gradient(180deg, #ffffff, #cfd8e3); box-shadow: inset 0 calc(-6px * var(--s)) 0 rgba(15, 23, 42, 0.12), 0 calc(6px * var(--s)) calc(14px * var(--s)) rgba(0, 0, 0, 0.45); }
    .antenna { position: absolute; left: 50%; top: -26%; width: calc(4px * var(--s)); height: 26%; background: #94a3b8; transform: translateX(-50%); }
    .antenna i { position: absolute; top: calc(-7px * var(--s)); left: 50%; width: calc(11px * var(--s)); height: calc(11px * var(--s)); border-radius: 50%; background: radial-gradient(circle at 35% 35%, #bae6fd, #0ea5e9); transform: translateX(-50%); box-shadow: 0 0 calc(10px * var(--s)) #38bdf8; animation: blinkLed 1.8s infinite; }
    .ear { position: absolute; top: 28%; width: 16%; height: 44%; border-radius: 40%; background: linear-gradient(180deg, #60a5fa, #1d4ed8); box-shadow: inset 0 0 0 calc(3px * var(--s)) #bfdbfe, 0 0 calc(10px * var(--s)) rgba(59, 130, 246, 0.7); }
    .ear.l { left: -12%; } .ear.r { right: -12%; }
    .visor { position: absolute; left: 11%; top: 18%; width: 78%; height: 56%; overflow: hidden; border-radius: 34%; background: radial-gradient(120% 90% at 50% 20%, #1e293b, #020617); box-shadow: inset 0 0 calc(10px * var(--s)) rgba(34, 211, 238, 0.25); }
    .eye { position: absolute; top: 28%; width: 22%; height: 26%; border: calc(3.5px * var(--s)) solid #22d3ee; border-bottom: 0; border-radius: 50% 50% 0 0; filter: drop-shadow(0 0 calc(4px * var(--s)) #22d3ee); transform: translate(var(--lx), var(--ly)); transition: transform 0.15s; animation: blink 4.2s infinite; }
    .eye.l { left: 20%; } .eye.r { right: 20%; }
    .smile { position: absolute; left: 50%; bottom: 18%; width: 18%; height: 12%; border: calc(3px * var(--s)) solid #22d3ee; border-top: 0; border-radius: 0 0 50% 50%; filter: drop-shadow(0 0 calc(4px * var(--s)) #22d3ee); transform: translateX(-50%); transition: opacity 0.15s; }
    .happy .smile { width: 26%; height: 18%; }
    .mouth { position: absolute; left: 50%; bottom: 16%; display: flex; gap: calc(2px * var(--s)); align-items: center; height: 16%; transform: translateX(-50%); opacity: 0; transition: opacity 0.15s; }
    .mouth i { width: calc(3.5px * var(--s)); height: 30%; border-radius: 2px; background: #22d3ee; box-shadow: 0 0 calc(4px * var(--s)) #22d3ee; }
    .talking .mouth { opacity: 1; } .talking .smile { opacity: 0; }
    .talking .mouth i { animation: talk 0.42s ease-in-out infinite; }
    .talking .mouth i:nth-child(2) { animation-delay: 0.08s; } .talking .mouth i:nth-child(3) { animation-delay: 0.16s; } .talking .mouth i:nth-child(4) { animation-delay: 0.1s; } .talking .mouth i:nth-child(5) { animation-delay: 0.04s; }
    .chin { position: absolute; left: 50%; bottom: 7%; width: 22%; height: 7%; border-radius: 6px; background: linear-gradient(90deg, #0ea5e9, #67e8f9); box-shadow: 0 0 calc(8px * var(--s)) #22d3ee; transform: translateX(-50%); }
    .shades { position: absolute; top: 24%; left: 12%; right: 12%; display: flex; justify-content: space-between; height: 30%; }
    .shades::before { content: ''; position: absolute; top: 30%; left: 30%; right: 30%; height: calc(3px * var(--s)); background: #0f172a; }
    .shades i { width: 40%; border-radius: 30% 30% 45% 45%; background: linear-gradient(180deg, #0f172a, #334155); box-shadow: inset 0 calc(2px * var(--s)) 0 rgba(255, 255, 255, 0.35), 0 0 0 calc(1.5px * var(--s)) #facc15; }
    .scarf { position: absolute; left: -4%; right: -4%; bottom: -12%; height: 18%; border-radius: 10px; background: repeating-linear-gradient(90deg, #ef4444 0 10%, #f8fafc 10% 20%); box-shadow: 0 calc(3px * var(--s)) calc(6px * var(--s)) rgba(0, 0, 0, 0.4); }
    .scarf i { position: absolute; right: 18%; top: 60%; width: 16%; height: 160%; border-radius: 0 0 8px 8px; background: repeating-linear-gradient(180deg, #ef4444 0 25%, #f8fafc 25% 50%); }
    .umbrella { position: absolute; left: -6%; top: -30%; width: 112%; animation: sway 3s ease-in-out infinite; }
    .drops circle { animation: drop 1.2s linear infinite; }
    .drops circle:nth-child(2) { animation-delay: 0.4s; } .drops circle:nth-child(3) { animation-delay: 0.8s; }
    @keyframes float { 50% { transform: translateY(calc(-6px * var(--s))); } }
    @keyframes pulse { 50% { opacity: 0.55; transform: scale(1.08); } }
    @keyframes blink { 0%, 92%, 100% { scale: 1 1; } 95% { scale: 1 0.1; } }
    @keyframes blinkLed { 50% { opacity: 0.45; } }
    @keyframes talk { 50% { height: 100%; } }
    @keyframes sway { 50% { transform: rotate(-4deg); } }
    @keyframes drop { from { transform: translateY(-6px); opacity: 1; } to { transform: translateY(10px); opacity: 0; } }
  `],
  standalone: false,
})
export class LuckyFaceComponent {
  private readonly el = inject(ElementRef<HTMLElement>);
  private readonly cd = inject(ChangeDetectorRef);
  @Input() size = 120;
  @Input() gear: LuckyGear = 'none';
  @Input() talking = false;
  @Input() happy = false;
  look = { x: 0, y: 0 };

  /** os olhos acompanham o mouse (até 3 px para cada lado) */
  @HostListener('document:mousemove', ['$event'])
  follow(e: MouseEvent): void {
    const r = (this.el.nativeElement as HTMLElement).getBoundingClientRect();
    if (!r.width) return;
    const dx = e.clientX - (r.left + r.width / 2);
    const dy = e.clientY - (r.top + r.height / 2);
    const d = Math.max(1, Math.hypot(dx, dy));
    const max = 3 * (this.size / 120);
    const next = { x: Math.round((dx / d) * Math.min(max, d / 40) * 10) / 10, y: Math.round((dy / d) * Math.min(max, d / 40) * 10) / 10 };
    if (next.x !== this.look.x || next.y !== this.look.y) { this.look = next; this.cd.markForCheck(); }
  }
}
