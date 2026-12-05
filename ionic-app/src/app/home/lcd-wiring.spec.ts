import { validateWiring } from './lcd-wiring';

describe('validateWiring', () => {
  it('starts incomplete', () => {
    const report = validateWiring({}, {});
    expect(report.required).toBe(12);
    expect(report.complete).toBe(false);
  });

  it('allows repeated color for the same destination', () => {
    const report = validateWiring({ 1: 'preto', 5: 'preto', 16: 'preto' }, {});
    expect(report.warnings).toEqual([]);
  });

  it('notes (without blocking) one color used for different destinations', () => {
    const report = validateWiring({ 4: 'azul', 6: 'azul' }, {});
    expect(report.statuses[4]).toBe('pending');
    expect(report.warnings).toEqual([]);
    expect(report.notes.length).toBe(1);
  });

  it('flags a wire on an unused pin', () => {
    const report = validateWiring({ 7: 'verde' }, {});
    expect(report.statuses[7]).toBe('error');
  });

  it('completes when all required wires are assigned and confirmed', () => {
    const assignments: Record<number, string> = {
      1: 'preto', 3: 'preto', 5: 'preto', 16: 'preto',
      2: 'vermelho', 15: 'vermelho',
      4: 'laranja', 6: 'amarelo',
      11: 'verde', 12: 'azul', 13: 'roxo', 14: 'cinza',
    };
    const confirmations: Record<number, boolean> = {};
    Object.keys(assignments).forEach((pin) => (confirmations[Number(pin)] = true));
    const report = validateWiring(assignments, confirmations);
    expect(report.warnings).toEqual([]);
    expect(report.complete).toBe(true);
  });
});
