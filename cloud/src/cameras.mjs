// Câmeras pela nuvem: a Cloudflare busca no DVR (Intelbras/Dahua) pela internet
// (porta HTTP aberta no roteador + DDNS) e entrega ao app só para quem fez login.
// Vídeo: MJPEG (abre direto numa <img>). Foto: snapshot.cgi.
import { getJson, putJson, seal, open, hex } from './store.mjs';

export const SITE_STRIDE = 100;
const MAX_SITES = 5;
const MAX_CHANNELS = 32;

const enc = new TextEncoder();
const md5 = async (text) => hex(await crypto.subtle.digest('MD5', enc.encode(text)));

const publicSite = (site) => {
  const { password, ...rest } = site;
  return { ...rest, rtspPort: site.httpPort, firstChannel: site.slot * SITE_STRIDE + 1 };
};

function parseChallenge(header) {
  const out = {};
  for (const match of String(header).matchAll(/(\w+)="?([^",]*)"?/g)) out[match[1].toLowerCase()] = match[2];
  return out;
}

/**
 * Desafio Digest do DVR guardado por origem+usuário (vale enquanto o Worker estiver quente).
 * Reaproveitar o nonce (com nc crescente) evita a viagem extra do 401 a cada foto.
 */
const challenges = new Map();

async function digestHeader(url, username, password, entry) {
  const { pathname, search } = new URL(url);
  const uri = pathname + search;
  const { challenge } = entry;
  entry.nc += 1;
  const nc = entry.nc.toString(16).padStart(8, '0');
  const cnonce = hex(crypto.getRandomValues(new Uint8Array(8)));
  const ha1 = await md5(`${username}:${challenge.realm}:${password}`);
  const ha2 = await md5(`GET:${uri}`);
  const qop = challenge.qop ? 'auth' : '';
  const response = qop
    ? await md5(`${ha1}:${challenge.nonce}:${nc}:${cnonce}:${qop}:${ha2}`)
    : await md5(`${ha1}:${challenge.nonce}:${ha2}`);
  let auth = `Digest username="${username}", realm="${challenge.realm}", nonce="${challenge.nonce}", uri="${uri}", response="${response}"`;
  if (qop) auth += `, qop=${qop}, nc=${nc}, cnonce="${cnonce}"`;
  if (challenge.opaque) auth += `, opaque="${challenge.opaque}"`;
  return auth;
}

/** GET com autenticação Digest (o DVR responde 401 com o desafio; repetimos com a resposta). */
async function digestFetch(url, username, password, signal) {
  const key = `${new URL(url).origin}|${username}`;
  const cached = challenges.get(key);
  if (cached) {
    const quick = await fetch(url, { headers: { Authorization: await digestHeader(url, username, password, cached) }, signal });
    if (quick.status !== 401) return quick;
    // nonce vencido: usa o desafio novo que veio nesta resposta
    challenges.delete(key);
    const header = quick.headers.get('www-authenticate') || '';
    try { await quick.body?.cancel(); } catch { /* */ }
    if (!/digest/i.test(header)) return fetch(url, { signal });
    const entry = { challenge: parseChallenge(header), nc: 0 };
    challenges.set(key, entry);
    return fetch(url, { headers: { Authorization: await digestHeader(url, username, password, entry) }, signal });
  }
  const first = await fetch(url, { signal });
  if (first.status !== 401) return first;
  const entry = { challenge: parseChallenge(first.headers.get('www-authenticate') || ''), nc: 0 };
  try { await first.body?.cancel(); } catch { /* */ }
  challenges.set(key, entry);
  return fetch(url, { headers: { Authorization: await digestHeader(url, username, password, entry) }, signal });
}

export function createCameras(env) {
  const sites = () => getJson(env, 'cameras.sites', []);

  async function status() {
    const list = await sites();
    const info = await getJson(env, 'cameras.tunnel', null);
    const live = await getJson(env, 'cameras.live', null);
    return {
      configured: list.length > 0,
      cloud: true,
      bridge: info?.at ? { online: Date.now() - info.at < 30 * 60000, at: info.at } : null,
      // vídeo ao vivo: ponte do celular de casa (túnel próprio); vale enquanto ela mandar sinal
      live: live?.url && Date.now() - live.at < 12 * 60000 ? live.url : '',
      sites: list.map(publicSite),
      channels: list.flatMap((site) => Array.from({ length: site.channelCount }, (_, i) => ({
        channel: site.slot * SITE_STRIDE + i + 1, site: site.slot, local: i + 1, status: 'online', error: '',
      }))),
    };
  }

  async function locate(channel) {
    const list = await sites();
    const site = list.find((item) => item.slot === Math.floor((channel - 1) / SITE_STRIDE));
    const local = ((channel - 1) % SITE_STRIDE) + 1;
    if (!site || local > site.channelCount) return null;
    return { site, local, password: await open(env, site.password) };
  }

  const direct = (site) => `http://${site.host}${site.httpPort && site.httpPort !== 80 ? `:${site.httpPort}` : ''}`;
  /** Túnel aberto pelo celular de casa (trycloudflare). Vale enquanto o celular mandar sinal (até 30 min). */
  const tunnel = async () => {
    const info = await getJson(env, 'cameras.tunnel', null);
    return info?.url && Date.now() - info.at < 30 * 60000 ? info.url : '';
  };
  const base = async (site) => (await tunnel()) || direct(site);

  return {
    status,

    /** Para a ponte de vídeo do celular de casa (chave da ponte): DVRs com senha, para ler o RTSP. */
    async deviceSites() {
      const list = await sites();
      return Promise.all(list.map(async (site) => ({
        slot: site.slot, name: site.name, host: site.host, rtspPort: site.rtspPort || 554,
        username: site.username, password: await open(env, site.password),
        channelCount: site.channelCount, defaultQuality: site.defaultQuality || 'sd',
      })));
    },

    async configure(input) {
      const list = await sites();
      const existing = Number.isInteger(input.slot) ? list.find((site) => site.slot === input.slot) : undefined;
      const host = String(input.host || '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
      const httpPort = input.rtspPort === undefined || input.rtspPort === '' ? 80 : Number(input.rtspPort);
      const username = String(input.username || '').trim();
      const newPassword = String(input.password || '');
      const channelCount = Number(input.channelCount);
      const validHost = /^(\d{1,3}(\.\d{1,3}){3}|[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+)$/.test(host) && host.length <= 253;
      if (!(await tunnel()) && /^(10\.|127\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host)) throw new Error('Esse é o endereço de dentro de casa. Use o endereço DDNS do DVR (ex.: minhacasa.ddns-intelbras.com.br).');
      if (!validHost || !username || (!newPassword && !existing) || !Number.isInteger(httpPort) || httpPort < 1 || httpPort > 65535
        || !Number.isInteger(channelCount) || channelCount < 1 || channelCount > MAX_CHANNELS) {
        throw new Error(`Informe endereço DDNS, porta HTTP, usuário, senha e de 1 a ${MAX_CHANNELS} canais`);
      }
      let slot = existing?.slot;
      if (slot === undefined) {
        slot = Array.from({ length: MAX_SITES }, (_, i) => i).find((candidate) => !list.some((site) => site.slot === candidate));
        if (slot === undefined) throw new Error(`Limite de ${MAX_SITES} locais atingido`);
      }
      const site = {
        slot, name: String(input.name || '').trim().slice(0, 40) || existing?.name || `Local ${slot + 1}`,
        host, httpPort, username, password: newPassword ? await seal(env, newPassword) : existing.password,
        channelCount, defaultQuality: input.streamType === 'main' ? 'hd' : 'sd',
      };
      // Testa antes de salvar: pega uma foto do canal 1.
      const test = await digestFetch(`${await base(site)}/cgi-bin/snapshot.cgi?channel=1`, username, newPassword || await open(env, existing.password), AbortSignal.timeout(10000))
        .catch(() => null);
      if (!test) throw new Error((await tunnel()) ? 'O celular da ponte está ligado, mas não alcançou o DVR. Confira se o DVR está ligado.' : 'Não consegui alcançar o DVR pela internet. Ligue o celular da ponte das câmeras (ou abra a porta no roteador).');
      if (test.status === 401) throw new Error('O DVR recusou o usuário ou a senha.');
      if (!test.ok) throw new Error(`O DVR respondeu com erro (${test.status}).`);
      try { await test.body?.cancel(); } catch { /* */ }
      await putJson(env, 'cameras.sites', [...list.filter((item) => item.slot !== slot), site].sort((a, b) => a.slot - b.slot));
      return { ...(await status()), site: publicSite(site) };
    },

    async disconnect(slot) {
      const list = await sites();
      await putJson(env, 'cameras.sites', slot === undefined ? [] : list.filter((site) => site.slot !== slot));
      return status();
    },

    /** Foto atual do canal. */
    async snapshot(channel) {
      const found = await locate(channel);
      if (!found) return new Response('Câmera não configurada', { status: 404 });
      const upstream = await digestFetch(`${await base(found.site)}/cgi-bin/snapshot.cgi?channel=${found.local}`, found.site.username, found.password, AbortSignal.timeout(10000));
      if (!upstream.ok) return new Response('O DVR não respondeu', { status: 502 });
      return new Response(upstream.body, { headers: { 'Content-Type': upstream.headers.get('content-type') || 'image/jpeg', 'Cache-Control': 'no-store' } });
    },

    /** Vídeo ao vivo MJPEG (sd = substream, hd = principal). Repassa o fluxo sem processar. */
    async mjpeg(channel, quality) {
      const found = await locate(channel);
      if (!found) return new Response('Câmera não configurada', { status: 404 });
      const subtype = quality === 'hd' ? 0 : 1;
      const upstream = await digestFetch(`${await base(found.site)}/cgi-bin/mjpg/video.cgi?channel=${found.local}&subtype=${subtype}`, found.site.username, found.password);
      if (!upstream.ok) return new Response('O DVR não respondeu', { status: 502 });
      return new Response(upstream.body, {
        headers: { 'Content-Type': upstream.headers.get('content-type') || 'multipart/x-mixed-replace', 'Cache-Control': 'no-store' },
      });
    },
  };
}
