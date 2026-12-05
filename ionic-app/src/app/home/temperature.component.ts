import { HttpClient } from '@angular/common/http';
import { ChangeDetectorRef, Component, OnDestroy, OnInit, inject } from '@angular/core';
import { Subscription, catchError, exhaustMap, filter, map, of, switchMap, take, timeout, timer } from 'rxjs';
import { BRIDGE_PORT, savedAddress } from './bridge-config';
import { ClimateEvent, validClimateReading } from './climate-reading';

interface EventBatch {
  last: number;
  events: { seq: number; event: ClimateEvent }[];
}

@Component({
  selector: 'app-temperature',
  templateUrl: './temperature.component.html',
  styleUrls: ['./temperature.component.scss'],
  standalone: false,
})
export class TemperatureComponent implements OnInit, OnDestroy {
  private readonly http = inject(HttpClient);
  private readonly changeDetector = inject(ChangeDetectorRef);
  private polling?: Subscription;
  private testSubscription?: Subscription;
  private last: number | null = null;
  private lastReadingAt = Date.now();

  temperature: number | null = null;
  humidity: number | null = null;
  message = 'Aguardando uma nova leitura do DHT11...';
  state: 'waiting' | 'ok' | 'error' = 'waiting';
  testing = false;
  testMessage = '';
  testState: 'waiting' | 'ok' | 'error' = 'waiting';

  ngOnInit(): void {
    this.polling = timer(0, 1000).pipe(
      exhaustMap(() => this.http.get<EventBatch>(
        `http://${savedAddress()}:${BRIDGE_PORT}/events?after=${this.last ?? 0}`,
        { timeout: 2500 },
      ).pipe(catchError(() => of(null)))),
    ).subscribe((batch) => {
      if (!batch) {
        this.clear('Ponte sem resposta. Confira a conexão com o computador.');
      } else {
        if (this.last !== null && batch.last >= this.last) {
          for (const { event } of batch.events) this.handle(event);
        }
        this.last = batch.last;
        if (Date.now() - this.lastReadingAt > 10000) {
          this.clear('Sem leituras recentes. Confira o sketch central e a ligação do DHT11.');
        }
      }
      this.changeDetector.markForCheck();
    });
  }

  ngOnDestroy(): void {
    this.polling?.unsubscribe();
    this.testSubscription?.unsubscribe();
  }

  testSensor(): void {
    if (this.testing) return;
    this.testing = true;
    this.testState = 'waiting';
    this.testMessage = 'Aguardando uma nova leitura do sensor...';
    const base = `http://${savedAddress()}:${BRIDGE_PORT}`;

    this.testSubscription = this.http.get<EventBatch>(`${base}/events?after=0`, { timeout: 2500 }).pipe(
      switchMap(({ last }) => timer(0, 1000).pipe(
        exhaustMap(() => this.http.get<EventBatch>(`${base}/events?after=${last}`, { timeout: 2500 })),
        map((batch) => {
          if (batch.last < last) throw new Error('bridge restarted');
          return batch.events.find(({ seq, event }) => seq > last && event.type === 'climate')?.event;
        }),
        filter((event): event is ClimateEvent => event !== undefined),
        take(1),
      )),
      timeout({ first: 12000 }),
    ).subscribe({
      next: (event) => {
        this.testing = false;
        if (validClimateReading(event)) {
          this.testState = 'ok';
          this.testMessage = `Teste OK: ${event.temperature} °C e ${event.humidity}% de umidade.`;
        } else {
          this.testState = 'error';
          this.testMessage = 'Teste falhou: confira o DHT11, os fios e o resistor de 10 kΩ.';
        }
        this.changeDetector.markForCheck();
      },
      error: () => {
        this.testing = false;
        this.testState = 'error';
        this.testMessage = 'Teste sem resposta. Confira a ponte, o Arduino e o sketch central.';
        this.changeDetector.markForCheck();
      },
    });
  }

  private handle(event: ClimateEvent): void {
    if (event.type !== 'climate') return;
    this.lastReadingAt = Date.now();
    if (validClimateReading(event)) {
      this.temperature = event.temperature;
      this.humidity = event.humidity;
      this.state = 'ok';
      this.message = 'Leitura recebida do DHT11.';
    } else {
      this.clear('Não foi possível ler o DHT11. Confira os fios e o resistor de 10 kΩ.');
    }
  }

  private clear(message: string): void {
    this.temperature = null;
    this.humidity = null;
    this.message = message;
    this.state = 'error';
  }
}
