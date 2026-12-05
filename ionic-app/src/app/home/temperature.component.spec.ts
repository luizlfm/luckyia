import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { vi } from 'vitest';
import { TemperatureComponent } from './temperature.component';
import { validClimateReading } from './climate-reading';

describe('DHT11 readings', () => {
  it('accepts finite temperature and humidity readings including zero', () => {
    expect(validClimateReading({ status: 'ok', temperature: 0, humidity: 50 })).toBe(true);
  });

  describe('DHT11 test button', () => {
    let component: TemperatureComponent;
    let http: HttpTestingController;

    beforeEach(() => {
      vi.useFakeTimers();
      TestBed.configureTestingModule({
        declarations: [TemperatureComponent],
        providers: [provideHttpClient(), provideHttpClientTesting()],
      });
      component = TestBed.createComponent(TemperatureComponent).componentInstance;
      http = TestBed.inject(HttpTestingController);
    });

    afterEach(() => {
      component.ngOnDestroy();
      http.verify();
      vi.useRealTimers();
    });

    it('waits for a fresh reading and reports success', () => {
      component.testSensor();
      http.expectOne((request) => request.url.includes('/events?after=0')).flush({ last: 12, events: [] });
      vi.advanceTimersByTime(0);
      http.expectOne((request) => request.url.includes('/events?after=12')).flush({
        last: 13,
        events: [{ seq: 13, event: { type: 'climate', status: 'ok', temperature: 24, humidity: 50 } }],
      });
      expect(component.testing).toBe(false);
      expect(component.testState).toBe('ok');
      expect(component.testMessage).toContain('24 °C');
    });

    it('reports a sensor failure from a fresh reading', () => {
      component.testSensor();
      http.expectOne((request) => request.url.includes('/events?after=0')).flush({ last: 3, events: [] });
      vi.advanceTimersByTime(0);
      http.expectOne((request) => request.url.includes('/events?after=3')).flush({
        last: 4, events: [{ seq: 4, event: { type: 'climate', status: 'error' } }],
      });
      expect(component.testing).toBe(false);
      expect(component.testState).toBe('error');
      expect(component.testMessage).toContain('Teste falhou');
    });

    it('reports when the bridge is unavailable', () => {
      component.testSensor();
      http.expectOne((request) => request.url.includes('/events?after=0')).flush(
        'erro', { status: 503, statusText: 'Service Unavailable' },
      );
      expect(component.testing).toBe(false);
      expect(component.testMessage).toContain('sem resposta');
    });
  });

  it('rejects sensor errors and incomplete or invalid readings', () => {
    expect(validClimateReading({ status: 'error' })).toBe(false);
    expect(validClimateReading({ status: 'ok', temperature: 20 })).toBe(false);
    expect(validClimateReading({ status: 'ok', temperature: NaN, humidity: 50 })).toBe(false);
    expect(validClimateReading({ status: 'ok', temperature: 20, humidity: Infinity })).toBe(false);
  });
});
