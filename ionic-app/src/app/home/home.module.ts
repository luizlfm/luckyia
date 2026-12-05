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
import { AuronAssistantComponent } from './auron-assistant.component';
import { AuronRouteMapComponent } from './auron-route-map.component';
import { AuronVoiceSettingsComponent } from './auron-voice-settings.component';
import { AuronAutomationComponent } from './auron-automation.component';
import { AuronDevicesComponent } from './auron-devices.component';
import { AuronConfirmComponent } from './auron-confirm.component';
import { AuronLearningComponent } from './auron-learning.component';
import { AuronSettingsComponent } from './auron-settings.component';
import { AuronAboutComponent } from './auron-about.component';
import { AuronLoginComponent } from './auron-login.component';
import { AuronAppsComponent } from './auron-apps.component';
import { AppsSpotifyComponent } from './apps-spotify.component';
import { AppsYoutubeComponent } from './apps-youtube.component';
import { MediaDockComponent } from './media-dock.component';
import { AppsMapsComponent } from './apps-maps.component';
import { AppsRadioComponent } from './apps-radio.component';

import { HomePageRoutingModule } from './home-routing.module';


@NgModule({
  imports: [
    CommonModule,
    FormsModule,
    IonicModule,
    HomePageRoutingModule
  ],
  declarations: [HomePage, LcdWiringPanelComponent, HardwareTestsComponent, RfidTestComponent, EspTestComponent, ServoTestComponent, DashboardComponent, TemperatureComponent, PcAudioComponent, RainComponent, CameraMonitorComponent, AuronAssistantComponent, AuronRouteMapComponent, AuronVoiceSettingsComponent, AuronAutomationComponent, AuronDevicesComponent, AuronConfirmComponent, AuronLearningComponent, AuronSettingsComponent, AuronAboutComponent, AuronLoginComponent, AuronAppsComponent, AppsSpotifyComponent, AppsYoutubeComponent, MediaDockComponent, AppsMapsComponent, AppsRadioComponent]
})
export class HomePageModule {}
