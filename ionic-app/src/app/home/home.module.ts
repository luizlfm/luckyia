import { NgModule } from '@angular/core';
import { CommonModule } from '@angular/common';
import { IonicModule } from '@ionic/angular/lazy';
import { FormsModule } from '@angular/forms';
import { HomePage } from './home.page';
import { LcdWiringPanelComponent } from './lcd-wiring-panel.component';
import { HardwareTestsComponent } from './hardware-tests.component';
import { RfidTestComponent } from './rfid-test.component';
import { EspTestComponent } from './esp-test.component';
import { ServoTestComponent } from './servo-test.component';
import { DashboardComponent } from './dashboard.component';
import { TemperatureComponent } from './temperature.component';
import { PcAudioComponent } from './pc-audio.component';
import { RainComponent } from './rain.component';
import { CameraMonitorComponent } from './camera-monitor.component';
import { LuckyAssistantComponent } from './lucky-assistant.component';
import { LuckyRouteMapComponent } from './lucky-route-map.component';
import { LuckyVoiceSettingsComponent } from './lucky-voice-settings.component';
import { LuckyAutomationComponent } from './lucky-automation.component';
import { LuckyDevicesComponent } from './lucky-devices.component';
import { LuckyConfirmComponent } from './lucky-confirm.component';
import { LuckyLearningComponent } from './lucky-learning.component';
import { LuckySettingsComponent } from './lucky-settings.component';
import { LuckyAboutComponent } from './lucky-about.component';
import { LuckyLoginComponent } from './lucky-login.component';
import { LuckyAppsComponent } from './lucky-apps.component';
import { AppsSpotifyComponent } from './apps-spotify.component';
import { AppsYoutubeComponent } from './apps-youtube.component';
import { MediaDockComponent } from './media-dock.component';
import { AppsMapsComponent } from './apps-maps.component';
import { AppsRadioComponent } from './apps-radio.component';
import { AppsWeatherComponent } from './apps-weather.component';
import { AppsNewsComponent } from './apps-news.component';
import { AppsPcComponent } from './apps-pc.component';
import { WxIconComponent } from './wx-icon.component';
import { LuckyFaceComponent } from './lucky-face.component';
import { PcGaugeComponent } from './pc-gauge.component';
import { DevPreviewComponent } from './dev-preview.component';

import { HomePageRoutingModule } from './home-routing.module';


@NgModule({
  imports: [
    CommonModule,
    FormsModule,
    IonicModule,
    HomePageRoutingModule
  ],
  declarations: [HomePage, LcdWiringPanelComponent, HardwareTestsComponent, RfidTestComponent, EspTestComponent, ServoTestComponent, DashboardComponent, TemperatureComponent, PcAudioComponent, RainComponent, CameraMonitorComponent, LuckyAssistantComponent, LuckyRouteMapComponent, LuckyVoiceSettingsComponent, LuckyAutomationComponent, LuckyDevicesComponent, LuckyConfirmComponent, LuckyLearningComponent, LuckySettingsComponent, LuckyAboutComponent, LuckyLoginComponent, LuckyAppsComponent, AppsSpotifyComponent, AppsYoutubeComponent, MediaDockComponent, AppsMapsComponent, AppsRadioComponent, AppsWeatherComponent, AppsNewsComponent, AppsPcComponent, WxIconComponent, LuckyFaceComponent, PcGaugeComponent, DevPreviewComponent]
})
export class HomePageModule {}
