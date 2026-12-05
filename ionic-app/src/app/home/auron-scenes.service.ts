import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { BehaviorSubject, Subject, firstValueFrom } from 'rxjs';
import { EXAMPLE_SCENES, Scene, ScenesFile } from './auron-scenes';
import { savedAddress } from './bridge-config';

/**
 * Ponte entre a tela Automação (edita) e o LUCKY (executa por voz/botão).
 * As cenas ficam salvas na ponte de vídeo, valendo para qualquer aparelho.
 */
@Injectable({ providedIn: 'root' })
export class AuronScenesService {
  private readonly http = inject(HttpClient);

  /** Cenas e comandos atuais (null = ainda carregando). */
  readonly file$ = new BehaviorSubject<ScenesFile | null>(null);
  /** Pedido de execução vindo da tela Automação: o LUCKY executa e fala. */
  readonly runRequests = new Subject<Scene>();
  /** Mudanças feitas pelo LUCKY (voz): a tela Automação recarrega na hora. */
  readonly external$ = new Subject<ScenesFile>();
  /** true quando ainda não há nada salvo (mostrando os exemplos). */
  isExample = false;

  private get url(): string {
    return `http://${savedAddress()}:8766/scenes`;
  }

  async load(): Promise<ScenesFile> {
    try {
      const data = await firstValueFrom(this.http.get<Partial<ScenesFile> & { firstRun?: boolean }>(this.url));
      this.isExample = !!data.firstRun;
      const file = data.firstRun ? structuredClone(EXAMPLE_SCENES) : { scenes: data.scenes ?? [], commands: data.commands ?? [] };
      this.file$.next(file);
      return file;
    } catch {
      const fallback = this.file$.value ?? structuredClone(EXAMPLE_SCENES);
      this.file$.next(fallback);
      return fallback;
    }
  }

  /** source: quem salvou — 'screen' (tela Automação) ou 'auron' (voz/assistente). */
  async save(file: ScenesFile, source: 'screen' | 'auron' = 'auron'): Promise<void> {
    await firstValueFrom(this.http.post(this.url, file));
    this.isExample = false;
    this.file$.next(structuredClone(file));
    if (source === 'auron') this.external$.next(structuredClone(file));
  }

  /** A ponte mudou as cenas (ex.: sincronização do Smart Life): recarrega e avisa a tela Automação. */
  async reloadFromBridge(): Promise<void> {
    const file = await this.load();
    this.external$.next(structuredClone(file));
  }

  run(scene: Scene): void {
    this.runRequests.next(scene);
  }
}
