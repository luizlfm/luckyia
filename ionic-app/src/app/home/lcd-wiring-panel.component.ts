import { HttpClient } from '@angular/common/http';
import { ChangeDetectorRef, Component, OnDestroy, inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { BRIDGE_PORT, savedAddress } from './bridge-config';
import { DeviceEvent, isTestDone, selfTestPinResults } from './hardware-tests';
import {
  ColorAssignments,
  Confirmations,
  LCD_PINS,
  LcdPin,
  USER_COLORS,
  WIRE_COLORS,
  WireColor,
  WiringReport,
  validateWiring,
} from './lcd-wiring';

const STORAGE_KEY = 'auron.lcdWiring.v3';
const DESKTOP_QUERY = '(min-width: 900px)';
const AUTO_PINS = new Set([4, 6, 11, 12, 13, 14]);

type AutoStatus = 'ok' | 'fail';

@Component({
  selector: 'app-lcd-wiring-panel',
  templateUrl: 'lcd-wiring-panel.component.html',
  styleUrls: ['lcd-wiring-panel.component.scss'],
  standalone: false,
})
export class LcdWiringPanelComponent implements OnDestroy {
  private readonly http = inject(HttpClient);
  private readonly changeDetector = inject(ChangeDetectorRef);
  private readonly media = window.matchMedia(DESKTOP_QUERY);
  private readonly onMediaChange = (event: MediaQueryListEvent): void => {
    this.isDesktop = event.matches;
    this.changeDetector.markForCheck();
  };

  readonly pins = LCD_PINS;
  readonly colors = WIRE_COLORS;

  isDesktop = this.media.matches;
  assignments: ColorAssignments = { ...USER_COLORS };
  confirmations: Confirmations = {};
  report: WiringReport = validateWiring({}, {});
  autoStatus: Record<number, AutoStatus | undefined> = {};
  autoRunning = false;
  autoMessage = '';

  constructor() {
    this.media.addEventListener('change', this.onMediaChange);
    this.restore();
    this.refresh();
  }

  ngOnDestroy(): void {
    this.media.removeEventListener('change', this.onMediaChange);
  }

  get autoChecked(): number {
    return [...AUTO_PINS].filter((pin) => this.autoStatus[pin] === 'ok').length;
  }

  get autoTotal(): number {
    return AUTO_PINS.size;
  }

  hasAutoCheck(pin: LcdPin): boolean {
    return AUTO_PINS.has(pin.pin);
  }

  autoLabel(pin: LcdPin): string {
    if (!pin.connected) {
      return '—';
    }
    if (!AUTO_PINS.has(pin.pin)) {
      return 'Manual';
    }
    const status = this.autoStatus[pin.pin];
    return status === 'ok' ? 'Arduino OK' : status === 'fail' ? 'Falhou' : 'Não testado';
  }

  async runAutoCheck(): Promise<void> {
    if (this.autoRunning) {
      return;
    }
    this.autoRunning = true;
    this.autoMessage = 'Testando os pinos do Arduino...';
    const base = `http://${savedAddress()}:${BRIDGE_PORT}`;
    try {
      const sent = await firstValueFrom(
        this.http.get<{ after: number }>(`${base}/command?name=selftest`, { timeout: 3000 }),
      );
      const received: DeviceEvent[] = [];
      const deadline = Date.now() + 8000;
      let after = sent.after;
      let finished = false;
      while (Date.now() < deadline && !finished) {
        await new Promise((resolve) => setTimeout(resolve, 400));
        const batch = await firstValueFrom(
          this.http.get<{ last: number; events: DeviceEvent[] }>(`${base}/events?after=${after}`, {
            timeout: 3000,
          }),
        );
        received.push(...batch.events);
        after = batch.last;
        finished = isTestDone('selftest', received);
      }

      if (!finished) {
        this.autoMessage = 'O Arduino não respondeu. Confira a ponte e o sketch auron_teste_lcd.';
        return;
      }

      const results = selfTestPinResults(received);
      this.autoStatus = {};
      for (const pin of AUTO_PINS) {
        this.autoStatus[pin] = results[pin] === true ? 'ok' : 'fail';
      }
      const failed = [...AUTO_PINS].filter((pin) => this.autoStatus[pin] === 'fail');
      this.autoMessage = failed.length
        ? `Falha nos pinos do LCD: ${failed.join(', ')}. Confira curto ou fio no lugar errado.`
        : 'Os 6 pinos de sinal respondem e não há curto entre eles. Fio solto, GND e 5V só se confere com o multímetro.';
    } catch {
      this.autoMessage = 'Ponte LUCKY inacessível. Confira o IP e se a ponte está aberta.';
    } finally {
      this.autoRunning = false;
      this.changeDetector.markForCheck();
    }
  }

  colorOf(pin: LcdPin): WireColor | undefined {
    return this.colors.find((color) => color.id === this.assignments[pin.pin]);
  }

  chooseColor(pin: LcdPin, colorId: string): void {
    if (this.assignments[pin.pin] === colorId) {
      delete this.assignments[pin.pin];
      delete this.confirmations[pin.pin];
    } else {
      this.assignments[pin.pin] = colorId;
    }
    this.refresh();
  }

  toggleConfirmed(pin: LcdPin): void {
    if (!this.assignments[pin.pin]) {
      return;
    }
    this.confirmations[pin.pin] = !this.confirmations[pin.pin];
    this.refresh();
  }

  reset(): void {
    this.assignments = { ...USER_COLORS };
    this.confirmations = {};
    this.autoStatus = {};
    this.autoMessage = '';
    this.refresh();
  }

  statusLabel(pin: LcdPin): string {
    switch (this.report.statuses[pin.pin]) {
      case 'ok':
        return pin.connected ? 'Conferido' : 'Livre';
      case 'error':
        return 'Revisar';
      default:
        return 'Pendente';
    }
  }

  private refresh(): void {
    this.report = validateWiring(this.assignments, this.confirmations);
    try {
      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({ assignments: this.assignments, confirmations: this.confirmations }),
      );
    } catch {
      // armazenamento indisponível; o painel continua funcionando em memória
    }
  }

  private restore(): void {
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null');
      if (saved && typeof saved === 'object') {
        this.assignments = saved.assignments ?? {};
        this.confirmations = saved.confirmations ?? {};
      }
    } catch {
      this.assignments = {};
      this.confirmations = {};
    }
  }
}
