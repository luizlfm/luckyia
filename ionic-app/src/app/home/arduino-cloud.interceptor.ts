import { HttpEvent, HttpInterceptorFn, HttpResponse } from '@angular/common/http';
import { Observable, filter, finalize, map, of, shareReplay, tap } from 'rxjs';
import { CLOUD, CLOUD_API } from './bridge-config';

/**
 * Na nuvem, as telas perguntam pelo Arduino várias vezes por segundo (/reading e /events).
 * Aqui todas essas perguntas viram UMA consulta a /arduino/state a cada ~2,5 s (20 s com a aba escondida),
 * para não estourar o limite grátis de requisições da Cloudflare.
 */
interface ArduinoState { reading: unknown; last: number; events: Array<{ seq: number; event: unknown }> }

let cache: { at: number; state: ArduinoState } | null = null;
let inflight: Observable<ArduinoState> | null = null;

const freshFor = (): number => (typeof document !== 'undefined' && document.hidden ? 20000 : 2500);

export const arduinoCloudInterceptor: HttpInterceptorFn = (request, next) => {
  if (!CLOUD || request.method !== 'GET' || !request.url.startsWith(`${CLOUD_API}/arduino/`)) return next(request);
  const url = new URL(request.url);
  const path = url.pathname.replace(/^\/arduino/, '');
  if (path === '/command') { cache = null; return next(request); }
  if (path !== '/reading' && path !== '/events') return next(request);

  const answer = (state: ArduinoState): HttpEvent<unknown> => {
    if (path === '/reading') return new HttpResponse({ status: 200, url: request.url, body: state.reading });
    const after = Number(url.searchParams.get('after') || 0);
    return new HttpResponse({ status: 200, url: request.url, body: { last: state.last, events: state.events.filter((item) => item.seq > after) } });
  };

  if (cache && Date.now() - cache.at < freshFor()) return of(answer(cache.state));
  inflight ??= next(request.clone({ url: `${CLOUD_API}/arduino/state` })).pipe(
    filter((event): event is HttpResponse<ArduinoState> => event instanceof HttpResponse),
    map((response) => response.body as ArduinoState),
    tap((state) => { cache = { at: Date.now(), state }; }),
    finalize(() => { inflight = null; }),
    shareReplay(1),
  );
  return inflight.pipe(map(answer));
};

/** Depois de mandar um comando, a próxima pergunta já busca o resultado novo. */
export function invalidateArduinoCache(): void {
  cache = null;
}
