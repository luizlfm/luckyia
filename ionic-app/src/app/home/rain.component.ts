import { HttpClient } from '@angular/common/http';
import { ChangeDetectorRef, Component, OnDestroy, OnInit, inject } from '@angular/core';
import { Subscription, catchError, exhaustMap, of, timer } from 'rxjs';
import { BRIDGE_PORT, savedAddress } from './bridge-config';
import { RainCondition, rainCondition, validRainReading } from './rain-reading';

interface RainEvent {
  type?: string;
  value?: number;
}

interface EventBatch {
  last: number;
  events: { seq: number; event: RainEvent }[];
}

@Component({
  selector: 'app-rain',
  templateUrl: './rain.component.html',
  styleUrls: ['./rain.component.scss'],
  standalone: false,
})
export class RainComponent implements OnInit, OnDestroy {
  private readonly http = inject(HttpClient);
  private readonly changeDetector = inject(ChangeDetectorRef);
  private polling?: Subscription;
  private last: number | null = null;
  private lastReadingAt = Date.now();
  condition: RainCondition = 'unknown';
  value: number | null = null;
  message = 'Aguardando uma nova leitura. É necessário gravar o programa central atualizado no Arduino.';

  ngOnInit(): void {
    this.polling = timer(0, 1000).pipe(
      exhaustMap(() => this.http.get<EventBatch>(
        `http://${savedAddress()}:${BRIDGE_PORT}/events?after=${this.last ?? 0}`,
        { timeout: 2500 },
      ).pipe(catchError(() => of(null)))),
    ).subscribe((batch) => {
      if (!batch) {
        this.clearReading('Ponte sem resposta. Confira a conexão com o computador.');
      } else {
        if (this.last !== null && batch.last >= this.last) {
          for (const { event } of batch.events) {
            if (event.type !== 'rain') continue;
            if (validRainReading(event.value)) {
              this.value = event.value;
              this.lastReadingAt = Date.now();
              this.message = 'Leitura atualizada.';
              this.condition = rainCondition(event.value, this.condition);
            } else {
              this.clearReading('Leitura inválida. Confira o programa central e a ligação.');
            }
          }
        } else if (this.last !== null) {
          this.lastReadingAt = Date.now();
          this.clearReading('Ponte reiniciada. Aguardando nova leitura.');
        }
        this.last = batch.last;
        if (Date.now() - this.lastReadingAt > 10000) {
          this.clearReading('Sem leitura recente. Confira a ponte e se o programa central atualizado foi gravado.');
        }
      }
      this.changeDetector.detectChanges();
    });
  }

  private clearReading(message: string): void {
    this.value = null;
    this.condition = 'unknown';
    this.message = message;
  }

  ngOnDestroy(): void {
    this.polling?.unsubscribe();
  }
}
