import { HttpClient } from '@angular/common/http';
import { ChangeDetectorRef, Component, OnDestroy, OnInit, inject } from '@angular/core';
import { Subscription, catchError, exhaustMap, of, timer } from 'rxjs';
import { BRIDGE_PORT, savedAddress } from './bridge-config';

interface RfidEvent {
  seq: number;
  event: { name?: string; status?: string; ok?: boolean; version?: string; uid?: string; kind?: string };
}

export const RFID_WIRING = [
  { module: 'SDA', arduino: 'D9', color: '#4fc3f7' },
  { module: 'SCK', arduino: 'D13', color: '#ffd54f' },
  { module: 'MOSI', arduino: 'D11', color: '#ff8a65' },
  { module: 'MISO', arduino: 'D12', color: '#ba68c8' },
  { module: 'IRQ', arduino: 'sem fio', color: '' },
  { module: 'GND', arduino: 'GND', color: '#9e9e9e' },
  { module: 'RST', arduino: 'D8', color: '#81c784' },
  { module: '3.3V', arduino: '3,3V', color: '#ef5350' },
];

export const BUZZER_WIRING = [
  { module: 'Buzzer + (fio longo)', arduino: 'D3' },
  { module: 'Buzzer − (fio curto)', arduino: 'GND' },
];

@Component({
  selector: 'app-rfid-test',
  templateUrl: 'rfid-test.component.html',
  styleUrls: ['rfid-test.component.scss'],
  standalone: false,
})
export class RfidTestComponent implements OnInit, OnDestroy {
  private readonly http = inject(HttpClient);
  private readonly changeDetector = inject(ChangeDetectorRef);

  readonly wiring = RFID_WIRING;
  readonly buzzer = BUZZER_WIRING;
  chip: { ok: boolean; version: string } | null = null;
  cards: { uid: string; kind: string; at: Date }[] = [];
  message = 'Ligue o módulo e toque em "Testar o chip".';
  private last = 0;
  private polling?: Subscription;

  private get base(): string {
    return `http://${savedAddress()}:${BRIDGE_PORT}`;
  }

  ngOnInit(): void {
    this.polling = timer(0, 800)
      .pipe(
        exhaustMap(() =>
          this.http
            .get<{ last: number; events: RfidEvent[] }>(`${this.base}/events?after=${this.last}`, { timeout: 2000 })
            .pipe(catchError(() => of(null))),
        ),
      )
      .subscribe((batch) => {
        if (!batch) return;
        this.last = batch.last;
        for (const { event } of batch.events) {
          if (event.name !== 'rfid') continue;
          if (event.status === 'version') {
            this.chip = { ok: !!event.ok, version: event.version ?? '?' };
            this.message = event.ok
              ? 'Chip RC522 respondeu. Aproxime um cartão ou chaveiro.'
              : 'Chip não respondeu. Confira os fios, a alimentação de 3,3 V e o RST.';
          } else if (event.status === 'card') {
            this.cards = [{ uid: event.uid ?? '', kind: event.kind ?? '', at: new Date() }, ...this.cards].slice(0, 8);
            this.message = 'Cartão lido com sucesso.';
          }
        }
        this.changeDetector.markForCheck();
      });
  }

  ngOnDestroy(): void {
    this.polling?.unsubscribe();
  }

  y(index: number): number {
    return 62 + index * 34;
  }

  ledTest(): void {
    this.message = 'D3 ligado por 3 s. O LED (com resistor) deve ficar aceso.';
    this.changeDetector.markForCheck();
    this.http.get(`${this.base}/command?name=led`, { timeout: 3000 }).subscribe({
      error: () => {
        this.message = 'Ponte LUCKY inacessível.';
        this.changeDetector.markForCheck();
      },
    });
  }

  beepTest(): void {
    this.message = 'Tom de 3 s enviado ao buzzer do Arduino (D3).';
    this.changeDetector.markForCheck();
    this.http.get(`${this.base}/command?name=beep`, { timeout: 3000 }).subscribe({
      error: () => {
        this.message = 'Ponte LUCKY inacessível.';
        this.changeDetector.markForCheck();
      },
    });
  }

  testChip(): void {
    this.message = 'Testando o chip...';
    this.http.get(`${this.base}/command?name=rfidversion`, { timeout: 3000 }).subscribe({
      error: () => {
        this.message = 'Ponte LUCKY inacessível.';
        this.changeDetector.markForCheck();
      },
    });
  }
}
