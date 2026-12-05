import { HttpClient } from '@angular/common/http';
import { ChangeDetectorRef, Component, inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { BRIDGE_PORT, savedAddress } from './bridge-config';
import {
  DeviceEvent,
  TESTS,
  TestName,
  describeEvent,
  isTestDone,
  selfTestFailures,
} from './hardware-tests';

type TestState = 'idle' | 'running' | 'ok' | 'fail';
type Answer = 'yes' | 'no' | null;

const STORAGE_KEY = 'auron.hardwareAnswers.v1';

@Component({
  selector: 'app-hardware-tests',
  templateUrl: 'hardware-tests.component.html',
  styleUrls: ['hardware-tests.component.scss'],
  standalone: false,
})
export class HardwareTestsComponent {
  private readonly http = inject(HttpClient);
  private readonly changeDetector = inject(ChangeDetectorRef);

  readonly tests = TESTS;
  readonly testNames: TestName[] = ['ping', 'selftest', 'lcd', 'pulse'];
  states: Record<TestName, TestState> = { ping: 'idle', selftest: 'idle', lcd: 'idle', pulse: 'idle' };
  messages: Record<TestName, string> = { ping: '', selftest: '', lcd: '', pulse: '' };
  selfTestProblems: string[] = [];
  log: string[] = [];
  textAnswer: Answer = null;
  backlightAnswer: Answer = null;
  busy = false;
  contrast = 2;
  contrastMessage = '';
  scanMessage = '';
  scanActive = false;
  masterReport: { label: string; ok: boolean | null; detail: string }[] = [];

  async scanCommand(name: 'scan' | 'stopscan' | 'next' | 'prev' | 'busy' | 'reset'): Promise<void> {
    const base = `http://${savedAddress()}:${BRIDGE_PORT}`;
    try {
      const sent = await firstValueFrom(
        this.http.get<{ after: number }>(`${base}/command?name=${name}`, { timeout: 3000 }),
      );
      this.scanActive = name === 'scan';
      await new Promise((resolve) => setTimeout(resolve, name === 'scan' ? 1500 : name === 'busy' ? 2500 : name === 'reset' ? 3200 : 1200));
      const batch = await firstValueFrom(
        this.http.get<{ events: DeviceEvent[] }>(`${base}/events?after=${sent.after}`, {
          timeout: 3000,
        }),
      );
      const busy = batch.events.find(({ event }) => event.name === 'busy')?.event;
      if (name === 'reset') {
        const done = batch.events.some(({ event }) => event.name === 'reset' && event.status === 'done');
        this.scanMessage = done
          ? 'Reset enviado. Se o VDD (pino 2) estiver no D2, o LCD foi desligado e religado; veja se o texto apareceu.'
          : 'Sem resposta do Arduino (o reset leva cerca de 2 s).';
        this.log = [this.scanMessage, ...this.log].slice(0, 30);
        return;
      }
      if (name === 'busy') {
        this.scanMessage = busy ? (describeEvent(busy) ?? '') : 'Sem resposta do Arduino.';
        this.log = [this.scanMessage, ...this.log].slice(0, 30);
        return;
      }
      const perms = batch.events.filter(({ event }) => event.name === 'scan' && event.map);
      const last = perms.at(-1)?.event;
      if (last) {
        this.scanMessage = `Combinação #${last.idx}: ${last.map}`;
        this.log = [`Combinação #${last.idx}: ${last.map}`, ...this.log].slice(0, 30);
      } else if (name === 'scan') {
        this.scanMessage = 'Varredura rodando. Quando o texto aparecer, toque em "Apareceu texto".';
      } else {
        this.scanMessage = 'Sem resposta do Arduino.';
      }
    } catch {
      this.scanMessage = 'Ponte LUCKY inacessível.';
    } finally {
      this.changeDetector.markForCheck();
    }
  }

  constructor() {
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null');
      this.textAnswer = saved?.text ?? null;
      this.backlightAnswer = saved?.backlight ?? null;
    } catch {
      this.textAnswer = null;
      this.backlightAnswer = null;
    }
  }

  get verdict(): { tone: 'good' | 'bad' | 'wait'; text: string } {
    if (this.states.ping === 'fail') {
      return {
        tone: 'bad',
        text: 'Sem resposta do Arduino. Grave o sketch auron_teste_lcd e mantenha a ponte aberta.',
      };
    }
    if (this.states.selftest === 'fail' && this.selfTestProblems.length) {
      return {
        tone: 'bad',
        text: `Autoteste achou problema na fiação: ${this.selfTestProblems.join('; ')}.`,
      };
    }
    if (this.backlightAnswer === 'no') {
      return {
        tone: 'bad',
        text: 'Luz de fundo apagada: confira A→5V e K→GND (pinos 15 e 16) com a corrente medida.',
      };
    }
    if (this.textAnswer === 'no' && this.states.lcd === 'ok') {
      return {
        tone: 'bad',
        text: 'Texto enviado, mas não apareceu: confira VO (contraste), RS, E e D4–D7.',
      };
    }
    if (
      this.states.ping === 'ok' &&
      this.states.lcd === 'ok' &&
      this.textAnswer === 'yes' &&
      this.backlightAnswer === 'yes'
    ) {
      return { tone: 'good', text: 'LCD funcionando: comunicação, texto e luz de fundo OK.' };
    }
    return { tone: 'wait', text: 'Execute os testes e responda as perguntas abaixo.' };
  }

  async run(name: TestName): Promise<void> {
    if (this.busy) {
      return;
    }
    this.busy = true;
    try {
      await this.execute(name);
    } finally {
      this.busy = false;
      this.changeDetector.markForCheck();
    }
  }

  async runAll(): Promise<void> {
    if (this.busy) {
      return;
    }
    this.busy = true;
    try {
      for (const name of this.testNames.filter((test) => test !== 'pulse')) {
        await this.execute(name);
        if (this.states[name] === 'fail' && name === 'ping') {
          break;
        }
      }
    } finally {
      this.busy = false;
      this.changeDetector.markForCheck();
    }
  }

  async runMaster(): Promise<void> {
    if (this.busy) {
      return;
    }
    this.busy = true;
    this.masterReport = [];
    const add = (label: string, ok: boolean | null, detail: string) => {
      this.masterReport = [...this.masterReport, { label, ok, detail }];
      this.changeDetector.markForCheck();
    };
    try {
      await this.execute('ping');
      add('Arduino responde (ping)', this.states.ping === 'ok', this.messages.ping);
      if (this.states.ping !== 'ok') {
        return;
      }

      await this.execute('selftest');
      add(
        'Pinos de sinal e curtos',
        this.states.selftest === 'ok',
        this.messages.selftest,
      );

      let contrastOk = true;
      for (const level of [0, 3, 6, 9, this.contrast]) {
        await this.setContrast(level);
        contrastOk = contrastOk && this.contrastMessage.startsWith('Arduino aplicou');
      }
      add('Contraste (D3, níveis 0 a 9)', contrastOk, contrastOk ? 'Arduino aplicou todos os níveis' : this.contrastMessage);

      await this.execute('lcd');
      add('Texto enviado ao LCD', this.states.lcd === 'ok', this.messages.lcd);

      const base = `http://${savedAddress()}:${BRIDGE_PORT}`;
      try {
        const sent = await firstValueFrom(
          this.http.get<{ after: number }>(`${base}/command?name=busy`, { timeout: 3000 }),
        );
        await new Promise((resolve) => setTimeout(resolve, 2500));
        const batch = await firstValueFrom(
          this.http.get<{ events: DeviceEvent[] }>(`${base}/events?after=${sent.after}`, { timeout: 3000 }),
        );
        const busy = batch.events.find(({ event }) => event.name === 'busy')?.event;
        const alive = busy?.status === 'alive';
        add(
          'LCD responde à leitura (RW no A2)',
          alive ? true : null,
          alive ? 'LCD respondeu' : 'Sem resposta. Só vale com o RW ligado ao A2; com o RW no GND ignore.',
        );
      } catch {
        add('LCD responde à leitura (RW no A2)', null, 'Ponte inacessível.');
      }

      add(
        'Luz de fundo',
        this.backlightAnswer === null ? null : this.backlightAnswer === 'yes',
        this.backlightAnswer === null ? 'Responda a pergunta abaixo.' : 'Resposta sua',
      );
      add(
        'Texto visível no LCD',
        this.textAnswer === null ? null : this.textAnswer === 'yes',
        this.textAnswer === null ? 'Responda a pergunta abaixo.' : 'Resposta sua',
      );
    } finally {
      this.busy = false;
      this.changeDetector.markForCheck();
    }
  }

  private async execute(name: TestName): Promise<void> {
    this.states[name] = 'running';
    this.messages[name] = 'Executando...';
    const base = `http://${savedAddress()}:${BRIDGE_PORT}`;

    try {
      const sent = await firstValueFrom(
        this.http.get<{ after: number }>(`${base}/command?name=${name}`, { timeout: 3000 }),
      );
      const received: DeviceEvent[] = [];
      let after = sent.after;
      const deadline = Date.now() + TESTS[name].timeoutMs;

      while (Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 500));
        const batch = await firstValueFrom(
          this.http.get<{ last: number; events: DeviceEvent[] }>(`${base}/events?after=${after}`, {
            timeout: 3000,
          }),
        );
        for (const item of batch.events) {
          received.push(item);
          const line = describeEvent(item.event);
          if (line) {
            this.log = [line, ...this.log].slice(0, 30);
          }
        }
        after = batch.last;
        this.changeDetector.markForCheck();

        if (isTestDone(name, received)) {
          if (name === 'selftest') {
            this.selfTestProblems = selfTestFailures(received);
            const failed = this.selfTestProblems.length > 0;
            this.states[name] = failed ? 'fail' : 'ok';
            this.messages[name] = failed ? this.selfTestProblems.join('; ') : 'Todos os pinos respondem';
          } else {
            this.states[name] = 'ok';
            this.messages[name] = 'Concluído';
          }
          return;
        }
      }

      this.states[name] = 'fail';
      this.messages[name] = 'O Arduino não respondeu a tempo.';
    } catch {
      this.states[name] = 'fail';
      this.messages[name] = 'Ponte LUCKY inacessível. Confira o IP e se a ponte está aberta.';
    }
  }

  onSlider(event: Event): void {
    void this.setContrast(Number((event.target as HTMLInputElement).value));
  }

  async setContrast(level: number): Promise<void> {
    const next = Math.min(9, Math.max(0, Math.round(level)));
    this.contrast = next;
    this.contrastMessage = 'Enviando...';
    const base = `http://${savedAddress()}:${BRIDGE_PORT}`;
    try {
      const sent = await firstValueFrom(
        this.http.get<{ after: number }>(`${base}/command?name=contrast&level=${next}`, {
          timeout: 3000,
        }),
      );
      for (let attempt = 0; attempt < 6; attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 400));
        const batch = await firstValueFrom(
          this.http.get<{ events: DeviceEvent[] }>(`${base}/events?after=${sent.after}`, {
            timeout: 3000,
          }),
        );
        if (batch.events.some(({ event }) => event.name === 'contrast' && event.level === next)) {
          this.contrastMessage = `Arduino aplicou o nível ${next}. Se o LCD ficou sem quadradinhos, rode o teste de LCD.`;
          return;
        }
      }
      this.contrastMessage = 'O Arduino não confirmou. Grave o sketch atualizado e ligue o VO ao D3.';
    } catch {
      this.contrastMessage = 'Ponte LUCKY inacessível.';
    } finally {
      this.changeDetector.markForCheck();
    }
  }

  answer(question: 'text' | 'backlight', value: Exclude<Answer, null>): void {
    if (question === 'text') {
      this.textAnswer = value;
    } else {
      this.backlightAnswer = value;
    }
    try {
      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({ text: this.textAnswer, backlight: this.backlightAnswer }),
      );
    } catch {
      // armazenamento indisponível
    }
  }

  stateLabel(name: TestName): string {
    switch (this.states[name]) {
      case 'running':
        return 'Executando';
      case 'ok':
        return 'OK';
      case 'fail':
        return 'Falhou';
      default:
        return 'Não executado';
    }
  }
}
