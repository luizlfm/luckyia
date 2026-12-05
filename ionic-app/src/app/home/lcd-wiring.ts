export interface WireColor {
  id: string;
  label: string;
  hex: string;
}

export interface LcdPin {
  pin: number;
  name: string;
  destination: string;
  connected: boolean;
  note?: string;
}

export const WIRE_COLORS: WireColor[] = [
  { id: 'preto', label: 'Preto', hex: '#1b1b1b' },
  { id: 'marrom', label: 'Marrom', hex: '#8a5a32' },
  { id: 'vermelho', label: 'Vermelho', hex: '#e5303b' },
  { id: 'laranja', label: 'Laranja', hex: '#ff7a1a' },
  { id: 'amarelo', label: 'Amarelo', hex: '#ffd60a' },
  { id: 'verde', label: 'Verde', hex: '#1fb35a' },
  { id: 'azul', label: 'Azul', hex: '#2f7bff' },
  { id: 'roxo', label: 'Roxo', hex: '#a24bd6' },
  { id: 'rosa', label: 'Rosa', hex: '#ff5fa2' },
  { id: 'cinza', label: 'Cinza', hex: '#8d99a6' },
  { id: 'branco', label: 'Branco', hex: '#f4f4f4' },
];

export const LCD_PINS: LcdPin[] = [
  { pin: 1, name: 'VSS', destination: 'GND', connected: true },
  { pin: 2, name: 'VDD', destination: 'D2', connected: true },
  {
    pin: 3,
    name: 'VO',
    destination: 'D3',
    connected: true,
    note: 'Ligado ao D3 para o app ajustar o contraste (PWM). Nunca ligar ao 5V.',
  },
  { pin: 4, name: 'RS', destination: 'A3', connected: true },
  { pin: 5, name: 'RW', destination: 'GND', connected: true },
  { pin: 6, name: 'E', destination: 'A4', connected: true },
  { pin: 7, name: 'D0', destination: 'Sem fio', connected: false },
  { pin: 8, name: 'D1', destination: 'Sem fio', connected: false },
  { pin: 9, name: 'D2', destination: 'Sem fio', connected: false },
  { pin: 10, name: 'D3', destination: 'Sem fio', connected: false },
  { pin: 11, name: 'D4', destination: 'D5', connected: true },
  { pin: 12, name: 'D5', destination: 'D6', connected: true },
  { pin: 13, name: 'D6', destination: 'D7', connected: true },
  { pin: 14, name: 'D7', destination: 'A0', connected: true },
  {
    pin: 15,
    name: 'A / LED+',
    destination: '5V',
    connected: true,
    note: 'Luz de fundo; confirme o resistor R8 no verso.',
  },
  { pin: 16, name: 'K / LED−', destination: 'GND', connected: true },
];

export type PinStatus = 'pending' | 'ok' | 'error';

// Cores reais dos fios do usuário, por número de pino do LCD.
export const USER_COLORS: ColorAssignments = {
  1: 'laranja',
  2: 'vermelho',
  3: 'laranja',
  4: 'roxo',
  5: 'laranja',
  6: 'amarelo',
  11: 'verde',
  12: 'azul',
  13: 'roxo',
  14: 'amarelo',
  15: 'cinza',
  16: 'laranja',
};

export interface WireGroup {
  color: WireColor;
  pins: LcdPin[];
  destinations: string[];
  ambiguous: boolean;
}

export interface WiringReport {
  groups: WireGroup[];
  statuses: Record<number, PinStatus>;
  assigned: number;
  required: number;
  confirmed: number;
  warnings: string[];
  notes: string[];
  complete: boolean;
}

export type ColorAssignments = Record<number, string | undefined>;
export type Confirmations = Record<number, boolean | undefined>;

// Cor repetida em destinos diferentes não é erro: o número do pino no LCD identifica o fio.
export function validateWiring(
  assignments: ColorAssignments,
  confirmations: Confirmations,
): WiringReport {
  const statuses: Record<number, PinStatus> = {};
  const warnings: string[] = [];
  const notes: string[] = [];
  const byColor = new Map<string, LcdPin[]>();

  for (const pin of LCD_PINS) {
    const colorId = assignments[pin.pin];
    if (!pin.connected) {
      statuses[pin.pin] = colorId ? 'error' : 'ok';
      if (colorId) {
        warnings.push(`Pino ${pin.pin} (${pin.name}) deve ficar sem fio.`);
      }
      continue;
    }

    if (!colorId) {
      statuses[pin.pin] = 'pending';
      continue;
    }

    byColor.set(colorId, [...(byColor.get(colorId) ?? []), pin]);
    statuses[pin.pin] = confirmations[pin.pin] ? 'ok' : 'pending';
  }

  const groups: WireGroup[] = [];
  for (const color of WIRE_COLORS) {
    const pins = byColor.get(color.id);
    if (!pins) {
      continue;
    }
    const destinations = [...new Set(pins.map((pin) => pin.destination))];
    const ambiguous = destinations.length > 1;
    if (ambiguous) {
      notes.push(
        `${color.label} aparece em ${pins.map((pin) => `LCD ${pin.pin} → ${pin.destination}`).join(' e ')}. Acompanhe cada fio até a placa pelo número do pino.`,
      );
    }
    groups.push({ color, pins, destinations, ambiguous });
  }

  const required = LCD_PINS.filter((pin) => pin.connected).length;
  const assigned = LCD_PINS.filter((pin) => pin.connected && assignments[pin.pin]).length;
  const confirmed = LCD_PINS.filter((pin) => pin.connected && confirmations[pin.pin]).length;
  const complete = warnings.length === 0 && assigned === required && confirmed === required;

  return { groups, statuses, assigned, required, confirmed, warnings, notes, complete };
}
