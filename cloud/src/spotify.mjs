// Spotify no LUCKY: login (OAuth com PKCE, sem segredo do app), música tocando agora,
// controle (play, pausa, próxima, volume, aparelho) e "tocar <algo>" por busca.
// O token de renovação fica cifrado no banco (AES-GCM com DATA_KEY).
import { getJson, putJson, delKey, seal, open, randomHex } from './store.mjs';

const ACCOUNTS = 'https://accounts.spotify.com';
const API = 'https://api.spotify.com/v1';
// streaming + user-read-email: tocar no próprio LUCKY (Web Playback SDK no navegador)
const SCOPES = 'user-read-playback-state user-modify-playback-state user-read-currently-playing playlist-read-private playlist-read-collaborative user-read-private user-read-email user-read-recently-played user-library-read streaming';

/** spotify:playlist_v2:ID e spotify:user:x:playlist:ID → spotify:playlist:ID (o formato que a API aceita para tocar) */
const normUri = (u) => String(u || '').trim().replace(/^spotify:playlist_v2:/, 'spotify:playlist:').replace(/^spotify:user:[^:]+:playlist:/, 'spotify:playlist:');
const img = (images) => (Array.isArray(images) ? (images.find((i) => i?.width && i.width <= 320) ?? images[0])?.url : '') || '';
const trackView = (t) => t && ({ uri: t.uri, id: t.id, title: t.name, artist: (t.artists ?? []).map((a) => a.name).join(', '), album: t.album?.name || '', image: img(t.album?.images), duration: t.duration_ms ?? 0 });

const b64url = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const fail = (status, message) => Object.assign(new Error(message), { status });

export function createSpotify(env) {
  const getConfig = () => getJson(env, 'spotify.config', {});

  async function saveTokens(config, data) {
    const next = { ...config, access: data.access_token, exp: Date.now() + (Number(data.expires_in || 3600) - 60) * 1000, ...(data.scope ? { scopes: data.scope } : {}) };
    if (data.refresh_token) next.refresh = await seal(env, data.refresh_token);
    await putJson(env, 'spotify.config', next);
    return next;
  }

  async function token() {
    const config = await getConfig();
    if (!config.clientId) throw fail(409, 'Configure o Client ID do Spotify em Aplicativos.');
    if (!config.refresh) throw fail(409, 'Conecte sua conta do Spotify em Aplicativos.');
    if (config.access && config.exp > Date.now()) return config.access;
    const response = await fetch(`${ACCOUNTS}/api/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: await open(env, config.refresh), client_id: config.clientId }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      if (data.error === 'invalid_grant') { await putJson(env, 'spotify.config', { clientId: config.clientId }); throw fail(409, 'A conexão com o Spotify expirou. Conecte de novo em Aplicativos.'); }
      throw fail(502, 'O Spotify não respondeu. Tente de novo.');
    }
    return (await saveTokens(config, data)).access;
  }

  async function api(method, path, body) {
    // endereços antigos/novos do Spotify que a própria API não aceita para tocar: playlist_v2 e user:x:playlist
    if (body?.context_uri) body = { ...body, context_uri: normUri(body.context_uri) };
    const response = await fetch(`${API}${path}`, {
      method,
      headers: { Authorization: `Bearer ${await token()}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (response.status === 204 || response.status === 202) return null;
    const data = await response.json().catch(() => null);
    if (!response.ok) {
      const reason = data?.error?.reason || '';
      if (reason === 'NO_ACTIVE_DEVICE' || response.status === 404) throw fail(409, 'Nenhum aparelho com Spotify aberto. Abra o Spotify no celular, PC ou TV e tente de novo.');
      if (reason === 'PREMIUM_REQUIRED' || response.status === 403) throw fail(403, 'O Spotify só deixa controlar a música com o plano Premium.');
      throw fail(502, data?.error?.message || 'O Spotify recusou o pedido.');
    }
    return data;
  }

  /** Aparelho para tocar: o ativo; se não houver, o escolhido antes ou o primeiro disponível. */
  async function targetDevice() {
    const { devices = [] } = (await api('GET', '/me/player/devices')) ?? {};
    if (devices.some((d) => d.is_active)) return null;
    const config = await getConfig();
    const device = devices.find((d) => d.id === config.lastDevice) ?? devices[0];
    if (!device) throw fail(409, 'Nenhum aparelho com Spotify aberto. Abra o Spotify no celular, PC ou TV e tente de novo.');
    return device.id;
  }
  const withDevice = (path, id) => (id ? `${path}${path.includes('?') ? '&' : '?'}device_id=${encodeURIComponent(id)}` : path);

  return {
    async loginUrl(origin) {
      const config = await getConfig();
      if (!config.clientId) throw fail(409, 'Informe primeiro o Client ID do app do Spotify.');
      const verifier = b64url(crypto.getRandomValues(new Uint8Array(48)));
      const challenge = b64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
      const state = randomHex(16);
      await putJson(env, 'spotify.pkce', { state, verifier, exp: Date.now() + 10 * 60 * 1000 });
      const params = new URLSearchParams({ response_type: 'code', client_id: config.clientId, scope: SCOPES, redirect_uri: `${origin}/spotify/callback`, state, code_challenge_method: 'S256', code_challenge: challenge });
      return { url: `${ACCOUNTS}/authorize?${params}` };
    },

    /** Volta do login do Spotify (abre no navegador, sem sessão do LUCKY: protegido pelo "state"). */
    async callback(url) {
      const pkce = await getJson(env, 'spotify.pkce', null);
      await delKey(env, 'spotify.pkce');
      const config = await getConfig();
      if (url.searchParams.get('error')) throw fail(400, 'Login no Spotify cancelado.');
      if (!pkce || pkce.exp < Date.now() || pkce.state !== url.searchParams.get('state')) throw fail(400, 'Link de login vencido. Volte ao LUCKY e toque em Conectar de novo.');
      const response = await fetch(`${ACCOUNTS}/api/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ grant_type: 'authorization_code', code: String(url.searchParams.get('code') || ''), redirect_uri: `${url.origin}/spotify/callback`, client_id: config.clientId, code_verifier: pkce.verifier }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data.refresh_token) throw fail(400, 'O Spotify não aceitou o login. Confira o Client ID e o endereço de retorno no app do Spotify.');
      const saved = await saveTokens(config, data);
      try {
        const me = await api('GET', '/me');
        await putJson(env, 'spotify.config', { ...saved, user: me?.display_name || me?.id || '', premium: me?.product === 'premium' });
      } catch { /* nome é só enfeite */ }
    },

    async setup(input) {
      const clientId = String(input.clientId || '').trim();
      if (!/^[a-f0-9]{32}$/i.test(clientId)) throw fail(400, 'Client ID inválido: são 32 letras e números, copiados do painel do Spotify.');
      const config = await getConfig();
      await putJson(env, 'spotify.config', config.clientId === clientId ? config : { clientId });
      return { ok: true };
    },

    async disconnect() {
      const config = await getConfig();
      await putJson(env, 'spotify.config', { clientId: config.clientId });
      return { ok: true };
    },

    async status() {
      const config = await getConfig();
      const base = { configured: !!config.clientId, connected: !!config.refresh, user: config.user || '', premium: config.premium !== false, scopes: config.scopes || '' };
      if (!config.refresh) return base;
      const [player, devices] = await Promise.all([api('GET', '/me/player?additional_types=episode'), api('GET', '/me/player/devices').catch(() => ({ devices: [] }))]);
      const item = player?.item;
      return {
        ...base,
        playing: item ? {
          title: item.name,
          artist: (item.artists ?? []).map((a) => a.name).join(', ') || item.show?.name || '',
          album: item.album?.name || '',
          image: item.album?.images?.[0]?.url || item.images?.[0]?.url || '',
          url: item.external_urls?.spotify || '',
          isPlaying: !!player.is_playing,
          progress: player.progress_ms ?? 0,
          duration: item.duration_ms ?? 0,
          shuffle: !!player.shuffle_state,
          repeat: player.repeat_state || 'off',
          uri: item.uri,
          context: player.context?.uri || '',
        } : null,
        device: player?.device ? { id: player.device.id, name: player.device.name, type: player.device.type, volume: player.device.volume_percent } : null,
        devices: (devices?.devices ?? []).map((d) => ({ id: d.id, name: d.name, type: d.type, active: d.is_active, volume: d.volume_percent })),
      };
    },

    /** Token curto para o player do navegador (Web Playback SDK). */
    async playerToken() {
      const access = await token();
      const config = await getConfig();
      return { token: access, expiresAt: config.exp ?? Date.now() + 50 * 60 * 1000 };
    },

    /** Biblioteca: suas playlists, tocadas recentemente e músicas curtidas. */
    async library() {
      const [playlists, recent, saved] = await Promise.all([
        api('GET', '/me/playlists?limit=50').catch(() => null),
        api('GET', '/me/player/recently-played?limit=20').catch(() => null),
        api('GET', '/me/tracks?limit=30').catch(() => null),
      ]);
      const seen = new Set();
      return {
        playlists: (playlists?.items ?? []).filter(Boolean).map((p) => ({ uri: p.uri, id: p.id, name: p.name, image: img(p.images), owner: p.owner?.display_name || '', count: p.tracks?.total ?? p.items?.total ?? 0 })),
        recent: (recent?.items ?? []).map((i) => trackView(i.track)).filter((t) => t && !seen.has(t.uri) && seen.add(t.uri)),
        saved: (saved?.items ?? []).map((i) => trackView(i.track)).filter(Boolean),
      };
    },

    async playlist(id) {
      if (!/^[A-Za-z0-9]{10,40}$/.test(id)) throw fail(400, 'Playlist inválida');
      const data = await api('GET', `/playlists/${id}?fields=name,uri,images,owner(display_name),tracks.items(track(uri,id,name,duration_ms,artists(name),album(name,images)))`);
      return { name: data?.name || '', uri: data?.uri || '', image: img(data?.images), owner: data?.owner?.display_name || '', tracks: (data?.tracks?.items ?? []).map((i) => trackView(i.track)).filter(Boolean) };
    },

    async search(q) {
      const query = String(q || '').trim().slice(0, 120);
      if (!query) return { tracks: [], artists: [], albums: [], playlists: [] };
      const r = await api('GET', `/search?q=${encodeURIComponent(query)}&type=track,artist,album,playlist&limit=10&market=from_token`);
      return {
        tracks: (r?.tracks?.items ?? []).filter(Boolean).map(trackView),
        artists: (r?.artists?.items ?? []).filter(Boolean).map((a) => ({ uri: a.uri, id: a.id, name: a.name, image: img(a.images) })),
        albums: (r?.albums?.items ?? []).filter(Boolean).map((a) => ({ uri: a.uri, id: a.id, name: a.name, artist: (a.artists ?? []).map((x) => x.name).join(', '), image: img(a.images) })),
        playlists: (r?.playlists?.items ?? []).filter(Boolean).map((p) => ({ uri: p.uri, id: p.id, name: p.name, image: img(p.images), owner: p.owner?.display_name || '' })),
      };
    },

    async queue() {
      const q = await api('GET', '/me/player/queue').catch(() => null);
      return { tracks: (q?.queue ?? []).slice(0, 15).map(trackView).filter(Boolean) };
    },

    /** Toca algo pelo endereço do Spotify (música, álbum, artista, playlist). `offset` = música dentro da playlist/álbum. */
    async playUri(input) {
      const uri = normUri(input.uri);
      if (!/^spotify:(track|album|artist|playlist|show|episode):[A-Za-z0-9]+$/.test(uri)) throw fail(400, 'Item inválido');
      const context = normUri(input.context);
      const device = input.deviceId ? String(input.deviceId) : await targetDevice();
      let body;
      if (context && /^spotify:(album|playlist|artist):[A-Za-z0-9]+$/.test(context)) body = { context_uri: context, offset: { uri } };
      else if (/^spotify:(track|episode):/.test(uri)) body = { uris: Array.isArray(input.list) ? input.list.filter((u) => /^spotify:track:[A-Za-z0-9]+$/.test(u)).slice(0, 50) : [uri], offset: { uri } };
      else body = { context_uri: uri };
      if (body.uris && !body.uris.includes(uri)) body = { uris: [uri] };
      await api('PUT', withDevice('/me/player/play', device), body);
      return { ok: true };
    },

    async control(input) {
      const action = String(input.action || '');
      if (action === 'seek') { await api('PUT', `/me/player/seek?position_ms=${Math.max(0, Math.round(Number(input.value) || 0))}`); return { ok: true }; }
      if (action === 'repeat') { const v = ['off', 'context', 'track'].includes(input.value) ? input.value : 'off'; await api('PUT', `/me/player/repeat?state=${v}`); return { ok: true }; }
      if (action === 'play') { await api('PUT', withDevice('/me/player/play', await targetDevice())); return { ok: true }; }
      if (action === 'pause') { await api('PUT', '/me/player/pause'); return { ok: true }; }
      if (action === 'next') { await api('POST', '/me/player/next'); return { ok: true }; }
      if (action === 'previous') { await api('POST', '/me/player/previous'); return { ok: true }; }
      if (action === 'shuffle') { await api('PUT', `/me/player/shuffle?state=${input.value ? 'true' : 'false'}`); return { ok: true }; }
      if (action === 'volume') {
        const volume = Math.max(0, Math.min(100, Math.round(Number(input.value))));
        if (!Number.isFinite(volume)) throw fail(400, 'Volume inválido');
        await api('PUT', `/me/player/volume?volume_percent=${volume}`);
        return { ok: true, volume };
      }
      if (action === 'transfer') {
        const id = String(input.value || '');
        if (!id) throw fail(400, 'Escolha o aparelho');
        await api('PUT', '/me/player', { device_ids: [id], play: true });
        const config = await getConfig();
        await putJson(env, 'spotify.config', { ...config, lastDevice: id });
        return { ok: true };
      }
      throw fail(400, 'Ação desconhecida');
    },

    /** "Tocar <algo>": primeiro nas suas playlists, depois busca geral (música, artista, playlist, álbum). */
    async play(input) {
      const query = String(input.query || '').trim().slice(0, 120);
      if (!query) throw fail(400, 'Diga o que tocar');
      const kind = ['track', 'artist', 'playlist', 'album'].includes(input.type) ? input.type : '';
      const device = await targetDevice();
      const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').trim();
      if (!kind || kind === 'playlist') {
        const mine = (await api('GET', '/me/playlists?limit=50'))?.items ?? [];
        const found = mine.find((p) => p && norm(p.name) === norm(query)) ?? mine.find((p) => p && norm(p.name).includes(norm(query)));
        if (found) {
          await api('PUT', withDevice('/me/player/play', device), { context_uri: found.uri });
          return { ok: true, playing: found.name, kind: 'playlist' };
        }
      }
      const types = kind || 'track,artist,playlist';
      const result = await api('GET', `/search?q=${encodeURIComponent(query)}&type=${types}&limit=5&market=from_token`);
      const artist = result?.artists?.items?.find(Boolean);
      const track = result?.tracks?.items?.find(Boolean);
      const playlist = result?.playlists?.items?.find(Boolean);
      const album = result?.albums?.items?.find(Boolean);
      // nome do artista igual ao pedido → toca o artista; senão a música mais parecida
      if (artist && (kind === 'artist' || (!kind && norm(artist.name) === norm(query)))) {
        await api('PUT', withDevice('/me/player/play', device), { context_uri: artist.uri });
        return { ok: true, playing: artist.name, kind: 'artist' };
      }
      if (track && (!kind || kind === 'track')) {
        await api('PUT', withDevice('/me/player/play', device), { uris: [track.uri] });
        return { ok: true, playing: `${track.name} — ${(track.artists ?? []).map((a) => a.name).join(', ')}`, kind: 'track' };
      }
      const context = playlist ?? album ?? artist;
      if (!context) throw fail(404, `Não achei “${query}” no Spotify.`);
      await api('PUT', withDevice('/me/player/play', device), { context_uri: context.uri });
      return { ok: true, playing: context.name, kind: context.type };
    },
  };
}
