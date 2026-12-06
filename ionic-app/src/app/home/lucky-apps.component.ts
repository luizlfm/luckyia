import { ChangeDetectorRef, Component, OnDestroy, OnInit, inject } from '@angular/core';
import { Subscription } from 'rxjs';
import { AppsTab, MediaHubService } from './media-hub.service';

interface AppTab { id: AppsTab; label: string; logo: string; icon?: string; color?: string }

/** Tela Aplicativos: Spotify, YouTube, Mapas e Rádios funcionando dentro do LUCKY (sem atalhos externos). */
@Component({
  selector: 'app-lucky-apps',
  templateUrl: 'lucky-apps.component.html',
  styleUrls: ['lucky-apps.component.scss'],
  standalone: false,
})
export class LuckyAppsComponent implements OnInit, OnDestroy {
  readonly hub = inject(MediaHubService);
  private readonly cd = inject(ChangeDetectorRef);
  private sub?: Subscription;

  readonly tabs: AppTab[] = [
    { id: 'spotify', label: 'Spotify', logo: 'https://cdn.simpleicons.org/spotify/1db954' },
    { id: 'youtube', label: 'YouTube', logo: 'https://cdn.simpleicons.org/youtube/ff0000' },
    { id: 'mapas', label: 'Mapas', logo: 'https://cdn.simpleicons.org/googlemaps' },
    { id: 'radios', label: 'Rádios', logo: '', icon: 'radio', color: '#f59e0b' },
    { id: 'clima', label: 'Clima', logo: '', icon: 'partly-sunny', color: '#facc15' },
    { id: 'noticias', label: 'Notícias', logo: '', icon: 'newspaper', color: '#f472b6' },
    { id: 'pc', label: 'Monitor PC', logo: '', icon: 'hardware-chip', color: '#34d399' },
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
