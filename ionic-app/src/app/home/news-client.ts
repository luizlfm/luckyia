import { sessionToken } from './auth.service';
import { CLOUD_API, pcBridge } from './bridge-config';

export interface NewsItem { title: string; source: string; link: string; at: number | null; image?: string; summary?: string; section?: string; related: Array<{ title: string; source: string }> }

/**
 * Busca notícias: primeiro no servidor do LUCKY na nuvem (não depende do PC ligado); se ele ainda
 * não tiver notícias, usa a ponte do PC. topic = categoria; q = busca (ex.: a cidade).
 */
/** última lista de cada aba nesta sessão: trocar de aba mostra na hora e atualiza por trás */
const memory = new Map<string, { at: number; items: NewsItem[] }>();

export function cachedNews(opts: { topic?: string; q?: string }): NewsItem[] | null {
  const hit = memory.get(opts.q ? `q:${opts.q}` : `t:${opts.topic || 'destaques'}`);
  return hit && Date.now() - hit.at < 30 * 60000 ? hit.items : null;
}

export async function getNews(opts: { topic?: string; q?: string; fresh?: boolean }): Promise<NewsItem[]> {
  const items = await fetchNews(opts);
  memory.set(opts.q ? `q:${opts.q}` : `t:${opts.topic || 'destaques'}`, { at: Date.now(), items });
  return items;
}

async function fetchNews(opts: { topic?: string; q?: string; fresh?: boolean }): Promise<NewsItem[]> {
  const params = new URLSearchParams();
  if (opts.fresh) params.set('fresh', '1');
  if (opts.q) params.set('q', opts.q);
  else params.set('topic', opts.topic || 'destaques');
  const token = sessionToken();
  for (const base of [CLOUD_API, pcBridge()]) {
    try {
      const r = await fetch(`${base}/news?${params}`, { headers: token ? { Authorization: `Bearer ${token}` } : {}, signal: AbortSignal.timeout(10000) });
      if (!r.ok) continue;
      const data = await r.json() as { items?: NewsItem[] };
      if (Array.isArray(data.items)) return data.items;
    } catch { /* tenta o próximo */ }
  }
  throw new Error('Notícias indisponíveis agora.');
}
