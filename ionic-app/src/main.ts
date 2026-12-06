import { platformBrowserDynamic } from '@angular/platform-browser-dynamic';

import { AppModule } from './app/app.module';

/**
 * O sistema se chamava AURON: passa o que ficou salvo com o nome antigo ("auron.chat", "auron.voice"…)
 * para o nome novo ("lucky.…"), uma vez só, sem perder conversa, voz e preferências.
 */
function migrateOldName(store: Storage): void {
  try {
    for (const key of Object.keys(store)) {
      if (!/^auron/i.test(key)) continue;
      const next = key.replace(/^auron/i, 'lucky');
      const value = store.getItem(key) ?? '';
      if (store.getItem(next) === null) store.setItem(next, value.replace(/"(from|preset)":"auron"/g, '"$1":"lucky"'));
      store.removeItem(key);
    }
  } catch { /* sem armazenamento */ }
}
migrateOldName(localStorage);
migrateOldName(sessionStorage);

platformBrowserDynamic().bootstrapModule(AppModule)
  .catch(err => console.log(err));
