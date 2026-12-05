import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { HomePageModule } from './home.module';
import { RainComponent } from './rain.component';

describe('RainComponent', () => {
  let fixture: ComponentFixture<RainComponent>;
  let http: HttpTestingController;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [HomePageModule],
      providers: [provideHttpClient(), provideHttpClientTesting()],
    }).compileComponents();
    fixture = TestBed.createComponent(RainComponent);
    http = TestBed.inject(HttpTestingController);
    fixture.detectChanges();
  });

  it('ignores old events and displays a fresh reading', async () => {
    await new Promise((resolve) => setTimeout(resolve, 50));
    http.expectOne((request) => request.urlWithParams.endsWith('/events?after=0')).flush({
      last: 1, events: [{ seq: 1, event: { type: 'rain', value: 100 } }],
    });
    expect(fixture.componentInstance.value).toBeNull();
    await new Promise((resolve) => setTimeout(resolve, 1050));
    http.expectOne((request) => request.urlWithParams.endsWith('/events?after=1')).flush({
      last: 2, events: [{ seq: 2, event: { type: 'rain', value: 734 } }],
    });
    expect(fixture.nativeElement.querySelector('.reading strong').textContent.trim()).toBe('734');
    expect(fixture.componentInstance.condition).toBe('wet');
    fixture.destroy();
    http.verify();
  });

  it('reports an invalid reading instead of displaying it', async () => {
    await new Promise((resolve) => setTimeout(resolve, 50));
    http.expectOne((request) => request.urlWithParams.endsWith('/events?after=0')).flush({ last: 0, events: [] });
    await new Promise((resolve) => setTimeout(resolve, 1050));
    http.expectOne((request) => request.urlWithParams.endsWith('/events?after=0')).flush({
      last: 1, events: [{ seq: 1, event: { type: 'rain', value: 1024 } }],
    });
    expect(fixture.componentInstance.value).toBeNull();
    expect(fixture.componentInstance.message).toContain('inválida');
    fixture.destroy();
    http.verify();
  });

  it('clears the condition on connection failure', async () => {
    await new Promise((resolve) => setTimeout(resolve, 50));
    http.expectOne((request) => request.urlWithParams.endsWith('/events?after=0')).flush({ last: 0, events: [] });
    await new Promise((resolve) => setTimeout(resolve, 1000));
    http.expectOne((request) => request.urlWithParams.endsWith('/events?after=0')).flush({
      last: 1, events: [{ seq: 1, event: { type: 'rain', value: 100 } }],
    });
    const component = fixture.componentInstance;
    expect(component.condition).toBe('wet');
    await new Promise((resolve) => setTimeout(resolve, 1000));
    http.expectOne((request) => request.urlWithParams.endsWith('/events?after=1')).error(new ProgressEvent('error'));
    expect(component.condition).toBe('unknown');
    expect(component.value).toBeNull();
    fixture.destroy();
    http.verify({ ignoreCancelled: true });
  });
});
