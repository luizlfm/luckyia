import { ChangeDetectorRef, Component, OnDestroy, OnInit, inject } from '@angular/core';
import { Subscription } from 'rxjs';
import { AppsTab, MediaHubService } from './media-hub.service';

interface AppTab { id: AppsTab; label: string; logo: string }

/** Tela Aplicativos: Spotify, YouTube, Mapas e Rádios funcionando dentro do LUCKY (sem atalhos externos). */
@Component({
  selector: 'app-auron-apps',
  templateUrl: 'auron-apps.component.html',
  styleUrls: ['auron-apps.component.scss'],
  standalone: false,
})
export class AuronAppsComponent implements OnInit, OnDestroy {
  readonly hub = inject(MediaHubService);
  private readonly cd = inject(ChangeDetectorRef);
  private sub?: Subscription;

  readonly tabs: AppTab[] = [
    { id: 'spotify', label: 'Spotify', logo: 'https://cdn.simpleicons.org/spotify/1db954' },
    { id: 'youtube', label: 'YouTube', logo: 'https://cdn.simpleicons.org/youtube/ff0000' },
    { id: 'mapas', label: 'Mapas', logo: 'https://cdn.simpleicons.org/googlemaps' },
    { id: 'radios', label: 'Rádios', logo: '' },
  ];
  readonly brokenLogos = new Set<string>();

  ngOnInit(): void {
    this.sub = this.hub.changed$.subscribe(() => this.cd.detectChanges());
  }

  ngOnDestroy(): void { this.sub?.unsubscribe(); }

  open(tab: AppsTab): void {
    this.hub.tab = tab;
    this.cd.detectChanges();
  }

  /** Mini player da rádio aparece nas outras abas enquanto ela toca. */
  get showRadioBar(): boolean {
    return this.hub.tab !== 'radios' && !!this.hub.station && (this.hub.radioPlaying || this.hub.radioLoading);
  }
}
