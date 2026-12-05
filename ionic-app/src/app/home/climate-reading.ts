export interface ClimateEvent {
  type?: string;
  status?: string;
  temperature?: number;
  humidity?: number;
}

export function validClimateReading(event: ClimateEvent): event is ClimateEvent & { temperature: number; humidity: number } {
  return event.status === 'ok' && typeof event.temperature === 'number' && Number.isFinite(event.temperature)
    && typeof event.humidity === 'number' && Number.isFinite(event.humidity);
}
