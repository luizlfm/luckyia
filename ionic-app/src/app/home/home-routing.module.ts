import { NgModule, isDevMode } from '@angular/core';
import { RouterModule, Routes } from '@angular/router';
import { HomePage } from './home.page';
import { DevPreviewComponent } from './dev-preview.component';

const routes: Routes = [
  // só em desenvolvimento: uma tela de Aplicativos sozinha para conferir o layout (/home/preview/pc)
  { path: 'preview/:app', component: DevPreviewComponent, canMatch: [() => isDevMode()] },
  {
    path: '',
    component: HomePage,
  }
];

@NgModule({
  imports: [RouterModule.forChild(routes)],
  exports: [RouterModule]
})
export class HomePageRoutingModule {}
