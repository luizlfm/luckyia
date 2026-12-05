import { HttpClient } from '@angular/common/http';
import { ChangeDetectorRef, Component, OnDestroy, OnInit, inject } from '@angular/core';
import { Subscription, catchError, exhaustMap, of, timer } from 'rxjs';
import { BRIDGE_PORT, savedAddress } from './bridge-config';

interface EspEvent {
  seq: number;
  event: { name?: string; status?: string; baud?: number; info?: string };
}

export const ESP_WIRING = [
  { module: 'VCC', arduino: '3,3V', color: '#ef5350' },
  { module: 'CH_PD', arduino: '3,3V', color: '#ff8a65' },
  { module: 'GND', arduino: 'GND', color: '#9e9e9e' },
  { module: 'TXD', arduino: 'D6', color: '#4fc3f7' },
  { module: 'RXD', arduino: 'D7 (divisor)', color: '#ffd54f' },
  { module: 'RST', arduino: 'sem fio', color: '' },
  { module: 'GPIO0', arduino: 'sem fio', color: '' },
  { module: 'GPIO2', arduino: 'sem fio', color: '' },
];

@Component({
  selector: 'app-esp-test',
  templateUrl: 'esp-test.component.html',
  styleUrls: ['esp-test.component.scss'],
  standalone: false,
})
export class EspTestComponent implements OnInit, OnDestroy {
  private readonly http = inject(HttpClient);
  private readonly changeDetector = inject(ChangeDetectorRef);

  readonly wiring = ESP_WIRING;
  readonly positions = [
    { name: 'GND', x: 140, y: 205, color: '#9e9e9e' },
    { name: 'IO2', x: 175, y: 205, color: '#37474f' },
    { name: 'IO0', x: 210, y: 205, color: '#37474f' },
    { name: 'RX', x: 245, y: 205, color: '#ffd54f' },
    { name: 'TX', x: 140, y: 238, color: '#4fc3f7' },
    { name: 'CH_PD', x: 175, y: 238, color: '#ff8a65' },
    { name: 'RST', x: 210, y: 238, color: '#37474f' },
    { name: 'VCC', x: 245, y: 238, color: '#ef5350' },
  ];
  tone: 'wait' | 'good' | 'bad' = 'wait';
  message = 'Ligue o módulo e toque em "Testar o ESP-01".';
  info = '';
  private last = 0;
  private polling?: Subscription;

  private get base(): string {
    return `http://${savedAddress()}:${BRIDGE_PORT}`;
  }

  y(index: number): number {
    return 62 + index * 34;
  }

  ngOnInit(): void {
    this.polling = timer(0, 800)
      .pipe(
        exhaustMap(() =>
          this.http
            .get<{ last: number; events: EspEvent[] }>(`${this.base}/events?after=${this.last}`, { timeout: 2000 })
            .pipe(catchError(() => of(null))),
        ),
      )
      .subscribe((batch) => {
        if (!batch) return;
        this.last = batch.last;
        for (const { event } of batch.events) {
          if (event.name !== 'esp') continue;
          if (event.status === 'ok') {
            this.tone = 'good';
            this.message = `ESP-01 respondeu "OK" a ${event.baud} baud.`;
            this.info = event.info ?? '';
          } else {
            this.tone = 'bad';
            this.message = 'ESP-01 não respondeu. Confira VCC, CH_PD, GND, TXD e RXD.';
            this.info = '';
          }
        }
        this.changeDetector.markForCheck();
      });
  }

  ngOnDestroy(): void {
    this.polling?.unsubscribe();
  }

  test(): void {
    this.tone = 'wait';
    this.message = 'Testando (leva uns 5 segundos)...';
    this.http.get(`${this.base}/command?name=espat`, { timeout: 3000 }).subscribe({
      error: () => {
        this.tone = 'bad';
        this.message = 'Ponte LUCKY inacessível.';
        this.changeDetector.markForCheck();
      },
    });
  }
}
