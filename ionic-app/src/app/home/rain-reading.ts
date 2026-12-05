export type RainCondition = 'unknown' | 'dry' | 'wet';

export function validRainReading(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 1023;
}

export function rainCondition(value: number, previous: RainCondition): RainCondition {
  if (previous === 'wet') return value <= 30 ? 'dry' : 'wet';
  return value >= 50 ? 'wet' : 'dry';
}
