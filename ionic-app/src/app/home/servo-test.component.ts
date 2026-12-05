import { HttpClient } from '@angular/common/http';
import { ChangeDetectorRef, Component, OnDestroy, OnInit, inject } from '@angular/core';
import { Subscription, catchError, exhaustMap, of, timer } from 'rxjs';
import { BRIDGE_PORT, savedAddress } from './bridge-config';

interface ServoEvent {
  seq: number;
  event: { name?: string; status?: string };
}

@Component({
  selector: 'app-servo-test',
  templateUrl: 'servo-test.component.html',
  styleUrls: ['servo-test.component.scss'],
  standalone: false,
})
export class ServoTestComponent implements OnInit, OnDestroy {
  private readonly http = inject(HttpClient);
  private readonly changeDetector = inject(ChangeDetectorRef);

  tone: 'wait' | 'good' | 'bad' = 'wait';
  message = 'Ligue o servo e toque em "Testar o servo".';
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
            .get<{ last: number; events: ServoEvent[] }>(`${this.base}/events?after=${this.last}`, { timeout: 2000 })
            .pipe(catchError(() => of(null))),
        ),
      )
      .subscribe((batch) => {
        if (!batch) return;
        this.last = batch.last;
        for (const { event } of batch.events) {
          if (event.name === 'servo' && event.status === 'done') {
            this.tone = 'good';
            this.message = 'Comando concluído. No programa central, cada toque alterna a posição da trava.';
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
    this.message = 'Movendo o servo...';
    this.http.get(`${this.base}/command?name=servo`, { timeout: 3000 }).subscribe({
      error: () => {
        this.tone = 'bad';
        this.message = 'Ponte LUCKY inacessível.';
        this.changeDetector.markForCheck();
      },
    });
  }
}
