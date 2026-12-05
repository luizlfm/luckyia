import {
  DeviceEvent,
  describeEvent,
  isTestDone,
  selfTestFailures,
  selfTestPinResults,
} from './hardware-tests';

const ev = (seq: number, event: DeviceEvent['event']): DeviceEvent => ({ seq, event });

describe('hardware tests', () => {
  it('detects completion of each test', () => {
    expect(isTestDone('ping', [ev(1, { type: 'test', name: 'ping', status: 'ok' })])).toBe(true);
    expect(isTestDone('lcd', [ev(1, { type: 'test', name: 'lcd', status: 'sent' })])).toBe(true);
    expect(isTestDone('pulse', [ev(1, { type: 'test', name: 'pulse', status: 'start' })])).toBe(false);
    expect(isTestDone('pulse', [ev(2, { type: 'test', name: 'pulse', status: 'done' })])).toBe(true);
  });

  it('ignores unrelated events', () => {
    expect(isTestDone('ping', [ev(1, { type: 'distance' })])).toBe(false);
  });

  it('describes pulse events with the LCD pin', () => {
    const text = describeEvent({
      type: 'test',
      name: 'pulse',
      status: 'high',
      arduino: 'D8',
      lcd: 'RS',
      lcdPin: 4,
    });
    expect(text).toContain('D8');
    expect(text).toContain('RS');
    expect(text).toContain('5 V');
  });

  it('returns null for non-test events', () => {
    expect(describeEvent({ type: 'distance' })).toBeNull();
  });

  it('maps self-test results to LCD pins, including shorts between pins', () => {
    const events = [
      ev(1, { type: 'test', name: 'selftest', status: 'pin', arduino: 'D8', lcd: 'RS', lcdPin: 4, ok: true }),
      ev(2, { type: 'test', name: 'selftest', status: 'pin', arduino: 'D9', lcd: 'E', lcdPin: 6, ok: false }),
      ev(3, { type: 'test', name: 'selftest', status: 'bridge', arduino: 'D5', lcd: 'D6', ok: false }),
    ];
    expect(selfTestPinResults(events)).toEqual({ 4: true, 6: false, 11: false, 12: false });
  });

  it('collects self-test failures', () => {
    const events = [
      ev(1, { type: 'test', name: 'selftest', status: 'pin', arduino: 'D8', lcd: 'RS', lcdPin: 4, ok: true }),
      ev(2, { type: 'test', name: 'selftest', status: 'pin', arduino: 'D9', lcd: 'E', lcdPin: 6, ok: false }),
      ev(3, { type: 'test', name: 'selftest', status: 'bridge', arduino: 'D5', lcd: 'D6', ok: false }),
      ev(4, { type: 'test', name: 'selftest', status: 'done', ok: false }),
    ];
    const failures = selfTestFailures(events);
    expect(failures.length).toBe(2);
    expect(failures[0]).toContain('D9');
    expect(failures[1]).toContain('D5 e D6');
    expect(isTestDone('selftest', events)).toBe(true);
  });
});
