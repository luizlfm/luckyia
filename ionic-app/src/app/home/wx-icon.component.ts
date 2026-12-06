import { ChangeDetectionStrategy, Component, Input } from '@angular/core';

export type WxKind = 'sun' | 'moon' | 'partly' | 'mostly' | 'partly-night' | 'cloud' | 'drizzle' | 'rain' | 'storm' | 'fog' | 'snow';

/** Código do tempo (Open-Meteo / WMO) → desenho. */
export function wxKind(code: number, isDay = true): WxKind {
  if (code >= 95) return 'storm';
  if (code >= 71 && code <= 77) return 'snow';
  if ((code >= 61 && code <= 67) || (code >= 80 && code <= 82)) return 'rain';
  if (code >= 51 && code <= 57) return 'drizzle';
  if (code === 45 || code === 48) return 'fog';
  if (code === 3) return 'cloud';
  if (code === 2) return isDay ? 'mostly' : 'partly-night';
  if (code === 1) return isDay ? 'partly' : 'partly-night';
  return isDay ? 'sun' : 'moon';
}

/** Ícones 3D (Fluent Emoji da Microsoft, licença MIT). */
const FLUENT = 'https://cdn.jsdelivr.net/gh/microsoft/fluentui-emoji@main/assets/';
export function fluent(name: string): string {
  return `${FLUENT}${encodeURIComponent(name)}/3D/${name.toLowerCase().replace(/ /g, '_')}_3d.png`;
}

const KIND_IMG: Record<WxKind, string> = {
  sun: 'Sun', moon: 'Crescent moon', partly: 'Sun behind small cloud', mostly: 'Sun behind large cloud', 'partly-night': 'Cloud',
  cloud: 'Cloud', drizzle: 'Sun behind rain cloud', rain: 'Cloud with rain', storm: 'Cloud with lightning and rain', fog: 'Fog', snow: 'Cloud with snow',
};

/** Ícone 3D do tempo (sol, nuvem, chuva, raio…). Sem internet, cai no desenho simples. */
@Component({
  selector: 'app-wx-icon',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (!failed) {
      <img [src]="src" alt="" [style.width.px]="size" [style.height.px]="size" (error)="failed = true" draggable="false" />
    } @else {
      <svg [attr.width]="size" [attr.height]="size" viewBox="0 0 64 64" aria-hidden="true">
        @switch (kind) {
          @case ('sun') { <circle cx="32" cy="32" r="14" fill="#facc15"/> }
          @case ('moon') { <path d="M40 10a22 22 0 1 0 14 34A18 18 0 0 1 40 10z" fill="#e2e8f0"/> }
          @default {
            <path d="M14 40h32a11 11 0 0 0 0-22 14 14 0 0 0-27-3 10 10 0 0 0-5 25z" fill="#e2e8f0"/>
            @if (kind === 'rain' || kind === 'drizzle' || kind === 'storm') { <g fill="#38bdf8"><circle cx="22" cy="50" r="3"/><circle cx="34" cy="54" r="3"/><circle cx="44" cy="50" r="3"/></g> }
          }
        }
      </svg>
    }
  `,
  styles: [':host { display: inline-grid; place-items: center; line-height: 0; } img { object-fit: contain; filter: drop-shadow(0 6px 12px rgba(0, 0, 0, 0.45)); user-select: none; }'],
  standalone: false,
})
export class WxIconComponent {
  @Input() kind: WxKind = 'sun';
  @Input() size = 48;
  /** nome de outro ícone 3D (ex.: 'Thermometer'); sem ele usa o do tempo */
  @Input() name = '';
  failed = false;
  get src(): string { return fluent(this.name || KIND_IMG[this.kind] || 'Sun'); }
}
