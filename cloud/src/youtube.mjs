// YouTube no LUCKY: busca de vídeos pela YouTube Data API v3 (chave do Google guardada cifrada).
// O vídeo toca no app pelo player oficial (youtube-nocookie.com/embed).
import { getJson, putJson, seal, open } from './store.mjs';

const fail = (status, message) => Object.assign(new Error(message), { status });
const decode = (s) => String(s || '').replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>');

/** "PT4M13S" → segundos */
function seconds(iso) {
  const m = /PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/.exec(String(iso || ''));
  return m ? (Number(m[1] || 0) * 3600) + (Number(m[2] || 0) * 60) + Number(m[3] || 0) : 0;
}

export function createYoutube(env) {
  const getConfig = () => getJson(env, 'youtube.config', {});

  async function key() {
    const config = await getConfig();
    if (!config.key) throw fail(409, 'Configure a chave do YouTube em Aplicativos → YouTube.');
    return open(env, config.key);
  }

  async function call(path, params) {
    const response = await fetch(`https://www.googleapis.com/youtube/v3/${path}?${new URLSearchParams({ ...params, key: await key() })}`);
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const reason = data?.error?.errors?.[0]?.reason || '';
      if (reason === 'quotaExceeded') throw fail(429, 'Limite diário de buscas do YouTube atingido. Volta amanhã.');
      if (response.status === 400 || response.status === 403) throw fail(400, 'A chave do YouTube foi recusada. Confira se a "YouTube Data API v3" está ativada.');
      throw fail(502, 'O YouTube não respondeu.');
    }
    return data;
  }

  async function withDetails(ids) {
    if (!ids.length) return {};
    const data = await call('videos', { part: 'contentDetails,statistics', id: ids.join(',') });
    return Object.fromEntries((data.items ?? []).map((v) => [v.id, { duration: seconds(v.contentDetails?.duration), views: Number(v.statistics?.viewCount || 0) }]));
  }

  const view = (item, details) => {
    const id = item.id?.videoId ?? item.id;
    return {
      id,
      title: decode(item.snippet?.title),
      channel: decode(item.snippet?.channelTitle),
      image: item.snippet?.thumbnails?.medium?.url || item.snippet?.thumbnails?.default?.url || '',
      published: item.snippet?.publishedAt || '',
      live: item.snippet?.liveBroadcastContent === 'live',
      ...(details?.[id] ?? {}),
    };
  };

  return {
    async status() {
      const config = await getConfig();
      return { configured: !!config.key };
    },

    async setup(input) {
      const value = String(input.key || '').trim();
      if (!value) { await putJson(env, 'youtube.config', {}); return { ok: true, configured: false }; }
      if (!/^AIza[0-9A-Za-z_-]{30,}$/.test(value)) throw fail(400, 'Chave inválida: ela começa com "AIza" e vem do Google Cloud.');
      // testa antes de salvar
      const test = await fetch(`https://www.googleapis.com/youtube/v3/videos?part=id&id=dQw4w9WgXcQ&key=${encodeURIComponent(value)}`);
      if (!test.ok) throw fail(400, 'O Google recusou essa chave. Confira se ativou a "YouTube Data API v3" no projeto.');
      await putJson(env, 'youtube.config', { key: await seal(env, value) });
      return { ok: true, configured: true };
    },

    async search(q, pageToken) {
      const query = String(q || '').trim().slice(0, 120);
      if (!query) return { items: [], next: '' };
      const data = await call('search', { part: 'snippet', type: 'video', maxResults: '20', q: query, regionCode: 'BR', relevanceLanguage: 'pt', safeSearch: 'moderate', videoEmbeddable: 'true', ...(pageToken ? { pageToken: String(pageToken).slice(0, 100) } : {}) });
      const items = (data.items ?? []).filter((i) => i.id?.videoId);
      const details = await withDetails(items.map((i) => i.id.videoId)).catch(() => ({}));
      return { items: items.map((i) => view(i, details)), next: data.nextPageToken || '' };
    },

    /** Em alta no Brasil (página inicial do YouTube no app). */
    async trending(category) {
      const params = { part: 'snippet,contentDetails,statistics', chart: 'mostPopular', regionCode: 'BR', maxResults: '24' };
      if (/^\d{1,3}$/.test(String(category || ''))) params.videoCategoryId = String(category);
      const data = await call('videos', params);
      return { items: (data.items ?? []).map((v) => ({ ...view(v), duration: seconds(v.contentDetails?.duration), views: Number(v.statistics?.viewCount || 0) })) };
    },
  };
}
