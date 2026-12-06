/**
 * Rotas calculadas no próprio LUCKY (OpenStreetMap): endereço → coordenada (Photon) e
 * coordenadas → rotas com alternativas e passo a passo (OSRM). Tempos são sem trânsito.
 */

export type Profile = 'car' | 'bike' | 'foot';
export interface LatLon { lat: number; lon: number }
export interface RouteStep { text: string; meters: number; icon: string; at?: LatLon }
export interface RouteOption {
  minutes: number;
  km: number;
  /** principal via do trajeto ("BR-354") */
  via: string;
  /** ponto no meio do trajeto (onde fica o balão com o tempo) */
  mid: LatLon;
  /** traçado completo [lat, lon] para desenhar no mapa */
  path: Array<[number, number]>;
  steps: RouteStep[];
}

const OSRM: Record<Profile, string> = {
  car: 'https://routing.openstreetmap.de/routed-car/route/v1/driving',
  bike: 'https://routing.openstreetmap.de/routed-bike/route/v1/driving',
  foot: 'https://routing.openstreetmap.de/routed-foot/route/v1/driving',
};

/** "lat,lon" digitado (ou a posição do aparelho) já é coordenada. */
export function parseLatLon(text: string): LatLon | null {
  const m = /^\s*(-?\d{1,2}(?:\.\d+)?)\s*,\s*(-?\d{1,3}(?:\.\d+)?)\s*$/.exec(text);
  return m ? { lat: Number(m[1]), lon: Number(m[2]) } : null;
}

/** Endereço → coordenada (o resultado mais provável, perto de você). */
export async function geocode(text: string, near?: LatLon | null): Promise<LatLon | null> {
  const direct = parseLatLon(text);
  if (direct) return direct;
  const bias = near ? `&lat=${near.lat.toFixed(2)}&lon=${near.lon.toFixed(2)}` : '';
  const r = await fetch(`https://photon.komoot.io/api/?q=${encodeURIComponent(text)}&limit=1${bias}`).then((x) => x.json()) as { features?: Array<{ geometry?: { coordinates?: [number, number] } }> };
  const c = r.features?.[0]?.geometry?.coordinates;
  return c ? { lon: c[0], lat: c[1] } : null;
}

interface OsrmStep { distance: number; name?: string; ref?: string; maneuver: { type: string; modifier?: string; exit?: number; location?: [number, number] } }
interface OsrmRoute { duration: number; distance: number; geometry: { coordinates: Array<[number, number]> }; legs: Array<{ summary?: string; steps?: OsrmStep[] }> }

/** Rotas (a mais rápida primeiro, até 3 alternativas) passando pelos pontos em ordem. */
export async function findRoutes(profile: Profile, points: LatLon[]): Promise<RouteOption[]> {
  const path = points.map((p) => `${p.lon.toFixed(5)},${p.lat.toFixed(5)}`).join(';');
  // alternativas só existem para trajeto de 2 pontos
  const alt = points.length === 2 ? '&alternatives=3' : '';
  const r = await fetch(`${OSRM[profile]}/${path}?steps=true&overview=full&geometries=geojson${alt}`).then((x) => x.json()) as { code?: string; routes?: OsrmRoute[] };
  if (r.code !== 'Ok' || !r.routes?.length) return [];
  return r.routes.map((route) => {
    const coords = route.geometry.coordinates;
    const [lon, lat] = coords[Math.floor(coords.length / 2)] ?? coords[0];
    const legs = route.legs;
    const steps = legs.flatMap((leg, i) => (leg.steps ?? []).map((s) => withPlace(stepText(s, i === legs.length - 1), s))).filter((s): s is RouteStep => !!s);
    return {
      minutes: Math.max(1, Math.round(route.duration / 60)),
      km: Math.round(route.distance / 100) / 10,
      via: mainRoad(legs.map((l) => l.summary ?? '').join(', ')),
      mid: { lat, lon },
      path: coords.map(([x, y]) => [y, x] as [number, number]),
      steps,
    };
  });
}

/** "BR-354, Avenida X" → "BR-354" (rodovia com sigla vence; senão o primeiro nome). */
function mainRoad(summary: string): string {
  const parts = summary.split(',').map((s) => s.trim()).filter(Boolean);
  return parts.find((p) => /^[A-Z]{2,3}-\d+/.test(p)) ?? parts[0] ?? '';
}

const SIDE: Record<string, string> = { left: 'à esquerda', right: 'à direita', 'slight left': 'levemente à esquerda', 'slight right': 'levemente à direita', 'sharp left': 'acentuadamente à esquerda', 'sharp right': 'acentuadamente à direita', straight: 'em frente', uturn: 'o retorno' };

/** Passo do OSRM → instrução em português, com ícone. */
function stepText(s: OsrmStep, lastLeg: boolean): RouteStep | null {
  const road = s.ref && s.name ? `${s.name} (${s.ref})` : s.ref || s.name || '';
  const on = road ? ` na ${road}` : '';
  const to = road ? ` para ${road}` : '';
  const mod = s.maneuver.modifier ?? '';
  const side = SIDE[mod] ?? '';
  const left = mod.includes('left');
  const turnIcon = mod === 'uturn' ? 'arrow-undo' : mod.includes('left') ? 'return-up-back' : mod.includes('right') ? 'return-up-forward' : 'arrow-up';
  const m = s.distance;
  switch (s.maneuver.type) {
    case 'depart': return { text: road ? `Siga pela ${road}` : 'Comece o trajeto', meters: m, icon: 'navigate' };
    case 'arrive': return { text: lastLeg ? 'Você chegou ao destino' : 'Você chegou à parada', meters: 0, icon: 'flag' };
    case 'turn':
    case 'end of road':
      if (mod === 'uturn') return { text: `Faça o retorno${on}`, meters: m, icon: 'arrow-undo' };
      if (mod === 'straight' || !mod) return { text: `Siga em frente${on}`, meters: m, icon: 'arrow-up' };
      return { text: `${s.maneuver.type === 'end of road' ? 'No fim da via, vire' : 'Vire'} ${side}${on}`, meters: m, icon: turnIcon };
    case 'new name':
    case 'continue':
      if (!road) return null;
      return { text: mod && mod !== 'straight' ? `Mantenha-se ${left ? 'à esquerda' : 'à direita'}${on}` : `Continue${on}`, meters: m, icon: turnIcon };
    case 'merge': return { text: `Entre${on}`, meters: m, icon: turnIcon };
    case 'on ramp': return { text: `Pegue o acesso${to}`, meters: m, icon: turnIcon };
    case 'off ramp': return { text: `Pegue a saída${to}`, meters: m, icon: turnIcon };
    case 'fork': return { text: `Na bifurcação, mantenha-se ${left ? 'à esquerda' : 'à direita'}${to}`, meters: m, icon: turnIcon };
    case 'roundabout':
    case 'rotary':
    case 'roundabout turn': return { text: `Na rotatória, pegue a ${s.maneuver.exit ?? 1}ª saída${to}`, meters: m, icon: 'sync' };
    default: return road ? { text: `Siga${on}`, meters: m, icon: 'arrow-up' } : null;
  }
}

/** guarda onde o passo acontece (tocar no passo leva o mapa até lá) */
function withPlace(step: RouteStep | null, s: OsrmStep): RouteStep | null {
  const at = s.maneuver.location;
  return step && at ? { ...step, at: { lon: at[0], lat: at[1] } } : step;
}
