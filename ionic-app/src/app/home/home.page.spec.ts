import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { RouterModule } from '@angular/router';

import { HomePageModule } from './home.module';
import { HomePage } from './home.page';
import { addressForHost, DEFAULT_ADDRESS } from './bridge-config';

describe('HomePage', () => {
  let component: HomePage;
  let fixture: ComponentFixture<HomePage>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [HomePageModule, RouterModule.forRoot([])],
      providers: [provideHttpClient(), provideHttpClientTesting()],
    }).compileComponents();

    fixture = TestBed.createComponent(HomePage);
    component = fixture.componentInstance;
    component.tab = 'sensor';
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  it('keeps the existing live LUCKY dashboard as the home screen', () => {
    component.tab = 'inicio';
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('app-dashboard')).not.toBeNull();
  });

  it('uses the page host as the bridge address and falls back on localhost', () => {
    expect(addressForHost('192.168.1.42', '192.168.1.75')).toBe('192.168.1.42');
    expect(addressForHost('localhost', '192.168.1.20')).toBe('192.168.1.20');
    expect(addressForHost('localhost', null)).toBe(DEFAULT_ADDRESS);
  });

  it('shows the LUCKY navigation and opens the camera and sensor screens', () => {
    const buttons = Array.from(fixture.nativeElement.querySelectorAll('.side-nav button')) as HTMLButtonElement[];
    expect(buttons.map((button) => button.textContent?.trim().replace(/\s+/g, ' '))).toEqual([
      'Início', 'Câmeras', 'Dispositivos', 'Automação', 'Relatórios', 'Configurações', 'Sobre',
    ]);
    buttons[1].click();
    expect(component.tab).toBe('cameras');
    buttons[2].click();
    expect(component.tab).toBe('system');
  });

  it('shows camera previews and filters them by location', () => {
    component.tab = 'cameras';
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelectorAll('.camera-card')).toHaveLength(10);

    const search = fixture.nativeElement.querySelector('.camera-search input') as HTMLInputElement;
    search.value = 'Entrada';
    search.dispatchEvent(new Event('input'));
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelectorAll('.camera-card')).toHaveLength(1);
    expect(fixture.nativeElement.querySelector('.camera-info h2').textContent.trim()).toBe('Entrada principal');
  });

  it('updates the displayed distance when new readings arrive', async () => {
    component.tab = 'sensor';
    fixture.detectChanges();
    const http = TestBed.inject(HttpTestingController);

    await new Promise((resolve) => setTimeout(resolve, 50));
    http.expectOne((request) => request.url.endsWith('/reading')).flush({ type: 'distance', cm: 20 });
    expect(fixture.nativeElement.querySelector('.sensor .reading span').textContent.trim()).toBe('20.0');

    await new Promise((resolve) => setTimeout(resolve, 1050));
    http.expectOne((request) => request.url.endsWith('/reading')).flush({ type: 'distance', cm: 40 });
    expect(fixture.nativeElement.querySelector('.sensor .reading span').textContent.trim()).toBe('40.0');
    component.disconnect();
    http.verify({ ignoreCancelled: true });
  });
});
