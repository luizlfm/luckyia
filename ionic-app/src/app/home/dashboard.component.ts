import { HttpClient } from '@angular/common/http';
import { ChangeDetectorRef, Component, EventEmitter, OnDestroy, OnInit, Output, inject } from '@angular/core';
import { Subscription, catchError, exhaustMap, of, timer } from 'rxjs';
import { BRIDGE_PORT, savedAddress } from './bridge-config';
import { ClimateEvent, validClimateReading } from './climate-reading';
import { RainCondition, rainCondition, validRainReading } from './rain-reading';

interface CentralEvent {
  seq: number;
  event: ClimateEvent & { name?: string; ok?: boolean; version?: string; uid?: string; value?: number };
}

interface LogEntry {
  at: Date;
  text: string;
  kind: 'ok' | 'info';
}

export type DashboardTarget = 'rfid' | 'sensor' | 'servo' | 'lcd' | 'esp' | 'temperatura' | 'chuva';

type DeviceKey = 'distance' | 'rfid' | 'door' | 'output';

const STORAGE_KEY = 'auron.devices';
const DEVICE_NAMES: Record<DeviceKey, string> = {
  distance: 'Sensor de distância',
  rfid: 'Leitor RFID',
  door: 'Trava da porta',
  output: 'LED e som',
};

function loadEnabled(): Record<DeviceKey, boolean> {
  const all = { distance: true, rfid: true, door: true, output: true };
  try {
    return { ...all, ...JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}') };
  } catch {
    return all;
  }
}

@Component({
  selector: 'app-dashboard',
  templateUrl: 'dashboard.component.html',
  styleUrls: ['dashboard.component.scss'],
  standalone: false,
})
export class DashboardComponent implements OnInit, OnDestroy {
  private readonly http = inject(HttpClient);
  private readonly changeDetector = inject(ChangeDetectorRef);

  @Output() readonly open = new EventEmitter<DashboardTarget>();

  online = false;
  distance: number | null = null;
  temperature: number | null = null;
  humidity: number | null = null;
  climateMessage = 'Aguardando nova leitura';
  rainCondition: RainCondition = 'unknown';
  rainMessage = 'Aguardando nova leitura';
  chipOk: boolean | null = null;
  chipVersion = '';
  lastCard = '';
  cardCount = 0;
  door: 'locked' | 'open' | 'unknown' = 'unknown';
  busy = '';
  volume = 3;
  reconnecting = false;
  enabled: Record<DeviceKey, boolean> = loadEnabled();
  log: LogEntry[] = [];
  readonly maxRange = 100;
  private last = 0;
  private climateInitialized = false;
  private lastClimateAt = Date.now();
  private lastRainAt = Date.now();
  private polling?: Subscription;
  private reading?: Subscription;

  private get base(): string {
    return `http://${savedAddress()}:${BRIDGE_PORT}`;
  }

  get percent(): number {
    if (this.distance === null) return 0;
    return Math.max(4, Math.min(100, (this.distance / this.maxRange) * 100));
  }

  get zone(): 'near' | 'mid' | 'far' | 'none' {
    if (this.distance === null) return 'none';
    if (this.distance < 15) return 'near';
    return this.distance < 50 ? 'mid' : 'far';
  }

  ngOnInit(): void {
    this.http.get(`${this.base}/command?name=doorstatus`, { timeout: 3000 }).subscribe({
      error: () => {
        this.door = 'unknown';
        this.add('Não foi possível consultar a trava.', 'info');
        this.changeDetector.markForCheck();
      },
    });
    this.reading = timer(0, 700)
      .pipe(
        exhaustMap(() =>
          this.http
            .get<{ cm?: number | null; status?: string }>(`${this.base}/reading`, { timeout: 2000 })
            .pipe(catchError(() => of(null))),
        ),
      )
      .subscribe((reading) => {
        this.online = reading !== null && reading.status !== 'waiting';
        this.distance = reading && typeof reading.cm === 'number' ? reading.cm : null;
        this.changeDetector.markForCheck();
      });

    this.polling = timer(0, 600)
      .pipe(
        exhaustMap(() =>
          this.http
            .get<{ last: number; events: CentralEvent[] }>(`${this.base}/events?after=${this.last}`, { timeout: 2000 })
            .pipe(catchError(() => of(null))),
        ),
      )
      .subscribe((batch) => {
        if (!batch) {
          this.clearClimate('Ponte sem resposta');
          this.clearRain('Ponte sem resposta');
          this.changeDetector.detectChanges();
          return;
        }
        if (batch.last < this.last) {
          this.last = 0;
          this.door = 'unknown';
          this.climateInitialized = false;
          this.lastClimateAt = Date.now();
          this.lastRainAt = Date.now();
          this.clearClimate('Aguardando nova leitura');
          this.clearRain('Aguardando nova leitura');
          this.changeDetector.detectChanges();
          return;
        }
        this.last = batch.last;
        for (const { event } of batch.events) {
          if ((event.type !== 'climate' && event.type !== 'rain') || this.climateInitialized) this.handle(event);
        }
        this.climateInitialized = true;
        if (Date.now() - this.lastClimateAt > 10000) this.clearClimate('Sem leituras recentes');
        if (Date.now() - this.lastRainAt > 10000) this.clearRain('Sem leituras recentes');
        this.changeDetector.detectChanges();
      });
  }

  ngOnDestroy(): void {
    this.polling?.unsubscribe();
    this.reading?.unsubscribe();
  }

  toggle(device: DeviceKey): void {
    this.enabled = { ...this.enabled, [device]: !this.enabled[device] };
    localStorage.setItem(STORAGE_KEY, JSON.stringify(this.enabled));
    this.add(`${DEVICE_NAMES[device]} ${this.enabled[device] ? 'ligado' : 'desligado'}`, 'info');
  }

  private handle(event: CentralEvent['event']): void {
    if (event.type === 'rain') {
      if (!validRainReading(event.value)) {
        this.clearRain('Leitura inválida');
      } else {
        this.lastRainAt = Date.now();
        this.rainCondition = rainCondition(event.value, this.rainCondition);
        this.rainMessage = 'Indicação automática aproximada';
      }
      return;
    }
    if (event.type === 'climate') {
      this.lastClimateAt = Date.now();
      if (validClimateReading(event)) {
        this.temperature = event.temperature;
        this.humidity = event.humidity;
        this.climateMessage = 'Leitura atualizada';
      } else {
        this.clearClimate('Erro de leitura: confira o DHT11');
      }
      return;
    }
    if (event.name === 'rfid' && event.status === 'card' && !this.enabled.rfid) {
      return;
    }
    if (event.name === 'rfid' && event.status === 'version') {
      this.chipOk = !!event.ok;
      this.chipVersion = event.version ?? '';
    } else if (event.name === 'rfid' && event.status === 'card') {
      this.lastCard = event.uid ?? '';
      this.cardCount++;
      this.add(`Cartão ${this.lastCard} lido`, 'ok');
    } else if (event.name === 'door') {
      if (event.status === 'open') {
        this.door = 'open';
        this.add('Comando de abertura concluído', 'info');
      } else if (event.status === 'closed') {
        this.door = 'locked';
        this.add('Comando de fechamento concluído', 'info');
      } else if (event.status === 'unknown') {
        this.door = 'unknown';
        this.add('Posição da trava desconhecida', 'info');
      }
    } else if (event.name === 'beep' || event.name === 'led') {
      this.busy = '';
    } else if (event.name === 'servo') {
      this.busy = '';
    }
  }

  private clearClimate(message: string): void {
    this.temperature = null;
    this.humidity = null;
    this.climateMessage = message;
  }

  private clearRain(message: string): void {
    this.rainCondition = 'unknown';
    this.rainMessage = message;
  }

  private add(text: string, kind: LogEntry['kind']): void {
    this.log = [{ at: new Date(), text, kind }, ...this.log].slice(0, 8);
  }

  reconnect(): void {
    this.reconnecting = true;
    this.add('Reconectando ao Arduino...', 'info');
    const done = (): void => {
      setTimeout(() => {
        this.reconnecting = false;
        this.changeDetector.markForCheck();
      }, 3000);
    };
    this.http.get(`${this.base}/reconnect`, { timeout: 4000 }).subscribe({
      next: done,
      error: () => {
        this.add('Ponte sem resposta: confira se o auron-bridge está rodando no PC', 'info');
        done();
      },
    });
  }

  setVolume(event: Event): void {
    this.volume = Number((event.target as HTMLInputElement).value);
    this.http.get(`${this.base}/command?name=vol${this.volume}`, { timeout: 3000 }).subscribe({
      error: () => {
        this.online = false;
        this.changeDetector.markForCheck();
      },
    });
    this.add(`Volume ${this.volume}/5`, 'info');
  }

  run(command: 'servo' | 'beep' | 'led' | 'rfidversion'): void {
    this.busy = command;
    this.http.get(`${this.base}/command?name=${command}`, { timeout: 3000 }).subscribe({
      error: () => {
        this.busy = '';
        this.online = false;
        this.changeDetector.markForCheck();
      },
    });
    if (command === 'beep' || command === 'led') {
      this.add(command === 'beep' ? 'Som enviado ao buzzer' : 'LED ligado por 3 s', 'info');
    }
  }
}
