import { provideHttpClient } from '@angular/common/http';
import { CommonModule } from '@angular/common';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { vi } from 'vitest';
import { DashboardComponent } from './dashboard.component';
import { rainCondition } from './rain-reading';

describe('Dashboard readings', () => {
  let component: DashboardComponent;
  let http: HttpTestingController;

  function start(): void {
    const fixture = TestBed.createComponent(DashboardComponent);
    component = fixture.componentInstance;
    http = TestBed.inject(HttpTestingController);
    fixture.detectChanges();
    http.expectOne((request) => request.url.includes('doorstatus')).flush({});
    vi.advanceTimersByTime(0);
    http.expectOne((request) => request.url.includes('/reading')).flush({ cm: 10 });
  }

  beforeEach(() => {
    vi.useFakeTimers();
    TestBed.configureTestingModule({
      imports: [CommonModule],
      declarations: [DashboardComponent],
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
  });

  afterEach(() => {
    component.ngOnDestroy();
    http.verify({ ignoreCancelled: true });
    vi.useRealTimers();
  });

  it('ignores historical climate data and displays a fresh reading', () => {
    start();
    http.expectOne((request) => request.url.includes('/events?after=0')).flush({
      last: 1, events: [{ seq: 1, event: { type: 'climate', status: 'ok', temperature: 99, humidity: 10 } }],
    });
    expect(component.temperature).toBeNull();
    vi.advanceTimersByTime(600);
    http.expectOne((request) => request.url.includes('/events?after=1')).flush({
      last: 2, events: [{ seq: 2, event: { type: 'climate', status: 'ok', temperature: 24, humidity: 55 } }],
    });
    expect(component.temperature).toBe(24);
    expect(component.humidity).toBe(55);
  });

  it('clears the reading when the climate sensor reports an error', () => {
    start();
    http.expectOne((request) => request.url.includes('/events?after=0')).flush({ last: 0, events: [] });
    vi.advanceTimersByTime(600);
    http.expectOne((request) => request.url.includes('/events?after=0')).flush({
      last: 1, events: [{ seq: 1, event: { type: 'climate', status: 'error' } }],
    });
    expect(component.temperature).toBeNull();
    expect(component.climateMessage).toContain('Erro de leitura');
  });

  it('clears the climate reading when the bridge is unavailable', () => {
    start();
    http.expectOne((request) => request.url.includes('/events?after=0')).flush(
      'erro', { status: 503, statusText: 'Service Unavailable' },
    );
    expect(component.temperature).toBeNull();
    expect(component.climateMessage).toBe('Ponte sem resposta');
  });

  it('ignores old rain events, displays a new value and clears on disconnect', () => {
    start();
    http.expectOne((request) => request.url.includes('/events?after=0')).flush({
      last: 1, events: [{ seq: 1, event: { type: 'rain', value: 500 } }],
    });
    expect(component.rainCondition).toBe('unknown');
    vi.advanceTimersByTime(600);
    http.expectOne((request) => request.url.includes('/events?after=1')).flush({
      last: 2, events: [{ seq: 2, event: { type: 'rain', value: 500 } }],
    });
    expect(component.rainCondition).toBe('wet');
    vi.advanceTimersByTime(600);
    http.expectOne((request) => request.url.includes('/events?after=2')).flush(
      'erro', { status: 503, statusText: 'Service Unavailable' },
    );
    expect(component.rainCondition).toBe('unknown');
  });

  it('reports dry automatically without calibration', () => {
    start();
    http.expectOne((request) => request.url.includes('/events?after=0')).flush({ last: 0, events: [] });
    vi.advanceTimersByTime(600);
    http.expectOne((request) => request.url.includes('/events?after=0')).flush({
      last: 1, events: [{ seq: 1, event: { type: 'rain', value: 0 } }],
    });
    expect(component.rainCondition).toBe('dry');
  });

  it('clears invalid rain values instead of reporting dry', () => {
    start();
    http.expectOne((request) => request.url.includes('/events?after=0')).flush({ last: 0, events: [] });
    vi.advanceTimersByTime(600);
    http.expectOne((request) => request.url.includes('/events?after=0')).flush({
      last: 1, events: [{ seq: 1, event: { type: 'rain', value: 1200 } }],
    });
    expect(component.rainCondition).toBe('unknown');
    expect(component.rainMessage).toBe('Leitura inválida');
  });

  it('clears the rain reading when the bridge restarts', () => {
    start();
    http.expectOne((request) => request.url.includes('/events?after=0')).flush({ last: 10, events: [] });
    vi.advanceTimersByTime(600);
    http.expectOne((request) => request.url.includes('/events?after=10')).flush({
      last: 11, events: [{ seq: 11, event: { type: 'rain', value: 500 } }],
    });
    vi.advanceTimersByTime(600);
    http.expectOne((request) => request.url.includes('/events?after=11')).flush({ last: 1, events: [] });
    expect(component.rainCondition).toBe('unknown');
  });
});

describe('Rain automatic detection', () => {
  it('uses the thresholds with hysteresis', () => {
    expect(rainCondition(49, 'unknown')).toBe('dry');
    expect(rainCondition(50, 'unknown')).toBe('wet');
    expect(rainCondition(49, 'wet')).toBe('wet');
    expect(rainCondition(31, 'wet')).toBe('wet');
    expect(rainCondition(30, 'wet')).toBe('dry');
    expect(rainCondition(49, 'dry')).toBe('dry');
    expect(rainCondition(50, 'dry')).toBe('wet');
  });
});
