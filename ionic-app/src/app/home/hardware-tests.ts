export type TestName = 'ping' | 'selftest' | 'lcd' | 'pulse';

export interface DeviceEventBody {
  type?: string;
  name?: string;
  status?: string;
  arduino?: string;
  lcd?: string;
  lcdPin?: number;
  ok?: boolean;
  level?: number;
  idx?: number;
  map?: string;
  hi?: number;
  lo?: number;
}

export interface DeviceEvent {
  seq: number;
  event: DeviceEventBody;
}

export interface TestDefinition {
  label: string;
  timeoutMs: number;
  doneName: string;
  doneStatus: string;
}

export const TESTS: Record<TestName, TestDefinition> = {
  ping: { label: 'Comunicação com o Arduino', timeoutMs: 4000, doneName: 'ping', doneStatus: 'ok' },
  selftest: { label: 'Autoteste elétrico dos pinos', timeoutMs: 8000, doneName: 'selftest', doneStatus: 'done' },
  lcd: { label: 'Texto no LCD', timeoutMs: 4000, doneName: 'lcd', doneStatus: 'sent' },
  pulse: { label: 'Pulsos nos pinos', timeoutMs: 25000, doneName: 'pulse', doneStatus: 'done' },
};

export function isTestDone(test: TestName, events: DeviceEvent[]): boolean {
  const { doneName, doneStatus } = TESTS[test];
  return events.some(
    ({ event }) => event.type === 'test' && event.name === doneName && event.status === doneStatus,
  );
}

export const ARDUINO_TO_LCD_PIN: Record<string, number> = {
  A3: 4,
  A4: 6,
  D5: 11,
  D6: 12,
  D7: 13,
  A0: 14,
};

// Resultado do autoteste por pino do LCD: true = o pino do Arduino responde; false = curto ou falha.
export function selfTestPinResults(events: DeviceEvent[]): Record<number, boolean> {
  const results: Record<number, boolean> = {};
  for (const { event } of events) {
    if (event.type !== 'test' || event.name !== 'selftest') {
      continue;
    }
    if (event.status === 'pin' && event.lcdPin !== undefined) {
      results[event.lcdPin] = results[event.lcdPin] !== false && event.ok === true;
    } else if (event.status === 'bridge') {
      for (const name of [event.arduino, event.lcd]) {
        const lcdPin = name ? ARDUINO_TO_LCD_PIN[name] : undefined;
        if (lcdPin !== undefined) {
          results[lcdPin] = false;
        }
      }
    }
  }
  return results;
}

export function selfTestFailures(events: DeviceEvent[]): string[] {
  const failures: string[] = [];
  for (const { event } of events) {
    if (event.type !== 'test' || event.name !== 'selftest' || event.ok !== false) {
      continue;
    }
    if (event.status === 'pin') {
      failures.push(
        `${event.arduino} (LCD ${event.lcd}, pino ${event.lcdPin}) não segue o comando: curto ou fio no lugar errado`,
      );
    } else if (event.status === 'bridge') {
      failures.push(`${event.arduino} e ${event.lcd} estão ligados entre si`);
    }
  }
  return failures;
}

export function describeEvent(body: DeviceEventBody): string | null {
  if (body.type !== 'test') {
    return null;
  }
  if (body.name === 'boot') {
    return 'Arduino reiniciou e está pronto';
  }
  if (body.name === 'ping') {
    return 'Arduino respondeu ao ping';
  }
  if (body.name === 'scan') {
    if (body.status === 'perm') {
      return `Combinação #${body.idx}: ${body.map}`;
    }
    return body.status === 'start' ? 'Varredura iniciada' : `Varredura: ${body.status}`;
  }
  if (body.name === 'contrast') {
    return `Contraste ajustado para o nível ${body.level}`;
  }
  if (body.name === 'selftest') {
    if (body.status === 'start') {
      return 'Autoteste iniciado';
    }
    if (body.status === 'done') {
      return body.ok ? 'Autoteste concluído: sem problemas' : 'Autoteste concluído: com problemas';
    }
    if (body.status === 'bridge') {
      return `Curto entre ${body.arduino} e ${body.lcd}`;
    }
    return `${body.arduino} → LCD ${body.lcd}: ${body.ok ? 'OK' : 'FALHOU'}`;
  }
  if (body.name === 'reset') {
    return 'LCD reiniciado (alimentação desligada e religada)';
  }
  if (body.name === 'busy') {
    if (body.status === 'alive') {
      return 'LCD RESPONDEU: o módulo está vivo e os fios de dados funcionam';
    }
    if (body.status === 'mute') {
      return 'LCD MUDO: não respondeu. Confira RW no A2, D4–D7, E, RS, ou o módulo está com defeito';
    }
    return `Resposta estranha do LCD (${body.hi}/${body.lo}): fio de dados trocado ou mau contato`;
  }
  if (body.name === 'lcd') {
    return 'Texto enviado ao LCD';
  }
  if (body.name === 'pulse') {
    if (body.status === 'start') {
      return 'Pulsos iniciados';
    }
    if (body.status === 'done') {
      return 'Pulsos concluídos';
    }
    const level = body.status === 'high' ? '5 V (ligado)' : '0 V (desligado)';
    return `${body.arduino} → LCD ${body.lcd} (pino ${body.lcdPin}): ${level}`;
  }
  return null;
}
