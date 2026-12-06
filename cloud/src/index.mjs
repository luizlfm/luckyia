// LUCKY na nuvem (Cloudflare Worker): substitui a ponte do PC.
// Tudo exige login, exceto /health e as rotas de entrar.
import { createAuth } from './auth.mjs';
import { createTuya, syncSmartLife } from './tuya.mjs';
import { createKnowledge, createLlm } from './brain.mjs';
import { createCameras } from './cameras.mjs';
import { getJson, putJson } from './store.mjs';
import { catalog, sanitizeVoice, DEFAULT_SAY } from './voice.mjs';
import { fetchNews } from './news.mjs';
import { createArduino } from './arduino.mjs';
import { createSpotify } from './spotify.mjs';
import { createYoutube } from './youtube.mjs';

const APP_URL = 'https://lucky.placarproapp.workers.dev/';
const page = (title, text, ok) => new Response(`<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>${ok ? `<meta http-equiv="refresh" content="2;url=${APP_URL}">` : ''}<style>body{margin:0;display:grid;place-items:center;min-height:100vh;background:#07111d;color:#e6f1fb;font:16px system-ui,sans-serif;text-align:center}main{padding:28px;max-width:420px}h1{color:${ok ? '#34d399' : '#f87171'};font-size:1.4rem}a{color:#22d3ee}</style></head><body><main><h1>${title}</h1><p>${text}</p><p><a href="${APP_URL}">Voltar ao LUCKY</a></p></main><script>try{window.opener&&window.opener.postMessage({type:'lucky-spotify',ok:${ok ? 'true' : 'false'}},'*')}catch(e){}${ok ? 'setTimeout(function(){window.close()},900)' : ''}</script></body></html>`, { status: ok ? 200 : 400, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } });
const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

const ADMIN_ONLY = ['/spotify/setup', '/spotify/disconnect', '/youtube/setup', '/configure', '/disconnect', '/tuya/config', '/tuya/disconnect', '/tuya/forget', '/tuya/restore', '/tuya/settings', '/llm/settings', '/tts/settings', '/tts/pronunciations', '/vision', '/vision/reset', '/layout'];

function allowedOrigin(origin) {
  if (!origin) return '';
  try {
    const { hostname, protocol } = new URL(origin);
    if (protocol === 'https:' && /^luckyia-8898f\.(web\.app|firebaseapp\.com)$/.test(hostname)) return origin;
    // site do LUCKY na Cloudflare (Worker só de arquivos)
    if (protocol === 'https:' && hostname === 'lucky.placarproapp.workers.dev') return origin;
    if (protocol === 'capacitor:' || hostname === 'localhost' || hostname === '127.0.0.1') return origin;
    if (/^192\.168\.\d+\.\d+$/.test(hostname)) return origin;
  } catch { /* */ }
  return '';
}

function cors(request) {
  const origin = allowedOrigin(request.headers.get('origin'));
  return origin ? {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  } : { Vary: 'Origin' };
}

const json = (status, data) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } });

async function body(request, limit = 65536) {
  const text = await request.text();
  if (text.length > limit) throw Object.assign(new Error('Pedido muito grande'), { status: 413 });
  try { return text ? JSON.parse(text) : {}; } catch { throw Object.assign(new Error('JSON inválido'), { status: 400 }); }
}

const VISION_OFF = () => ({
  enabled: false, available: false, error: 'A análise de movimento só funciona com a ponte do PC de casa.',
  inferenceMs: 0, analyzedPerSecond: 0, serverNow: Date.now(), clocks: {}, today: {}, channels: {},
  alerts: { enabled: false, channels: [], kinds: [], cooldownSec: 60, beeps: 1, sound: 0, channelSounds: {}, schedule: { mode: 'always', start: '22:00', end: '06:00' }, active: false, arduinoOnline: false, arduinoError: 'Sem Arduino na versão online.', recent: [] },
  cloud: true,
});

async function route(request, env, ctx) {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method;
  const auth = createAuth(env);

  if (method === 'GET' && path === '/health') return json(200, { service: 'lucky-cloud', ok: true });

  // Celular da ponte das câmeras: registra o endereço do túnel (chave própria, sem login).
  if (method === 'POST' && path === '/device/tunnel') {
    // kind=pc: túnel do Monitor PC (chave própria do computador)
    const isPc = url.searchParams.get('kind') === 'pc';
    const key = String((isPc ? env.PC_KEY : env.TUNNEL_KEY) || '').trim();
    if (!key || String(request.headers.get('x-lucky-key') || '').trim() !== key) return json(401, { ok: false });
    const tunnelUrl = String(url.searchParams.get('url') || '');
    if (isPc) {
      if (!/^https:\/\/[a-z0-9-]+\.trycloudflare\.com$/.test(tunnelUrl)) return json(400, { ok: false });
      await putJson(env, 'pc.tunnel', { url: tunnelUrl, at: Date.now() });
      return json(200, { ok: true });
    }
    if (!/^https:\/\/[a-z0-9-]+\.trycloudflare\.com$/.test(tunnelUrl)) return json(400, { ok: false, error: 'Endereço de túnel inválido' });
    // kind=live: túnel da ponte de vídeo ao vivo do celular; sem kind: túnel direto até o DVR (fotos)
    await putJson(env, url.searchParams.get('kind') === 'live' ? 'cameras.live' : 'cameras.tunnel', { url: tunnelUrl, at: Date.now() });
    return json(200, { ok: true });
  }
  // Ponte de vídeo do celular: busca os DVRs cadastrados (com senha) para ler o RTSP. Só com a chave da ponte.
  if (method === 'GET' && path === '/device/sites') {
    const key = String(env.TUNNEL_KEY || '').trim();
    if (!key || String(request.headers.get('x-lucky-key') || '').trim() !== key) return json(401, { ok: false });
    return json(200, { ok: true, sites: await createCameras(env).deviceSites() });
  }
  // Instalador do celular: só com o código de pareamento (vale 48 h).
  if (method === 'GET' && path === '/device/phone-setup') {
    const pair = await getJson(env, 'tunnel.pair', null);
    const code = String(url.searchParams.get('code') || '').trim().toUpperCase();
    if (!pair || pair.exp < Date.now() || code !== pair.code || !env.TUNNEL_KEY) return new Response('echo "Código inválido ou vencido. Peça um novo."\n', { status: 403, headers: { 'content-type': 'text/plain; charset=utf-8' } });
    return new Response(phoneScript(String(env.TUNNEL_KEY).trim(), url.origin, String(url.searchParams.get('dvr') || 'http://192.168.1.12:3389')), { headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' } });
  }

  // Volta do login do Spotify (o navegador chega aqui sem a sessão do LUCKY; o "state" protege).
  if (method === 'GET' && path === '/spotify/callback') {
    try {
      await createSpotify(env).callback(url);
      return page('Spotify conectado!', 'Voltando ao LUCKY…', true);
    } catch (error) {
      return page('Não deu certo', escapeHtml(error.message || 'Falha no login do Spotify.'), false);
    }
  }

  // Placa Arduino (Ethernet Shield): autentica pela chave própria, sem login.
  if (method === 'POST' && path === '/device/arduino') return createArduino(env).devicePoll(request, url);

  // ---------- Contas ----------
  if (path.startsWith('/auth/')) {
    const me = await auth.userFrom(request, url);
    const fail = (status, error) => json(status, { ok: false, error });
    try {
      if (method === 'GET' && path === '/auth/me') {
        if (me) return json(200, { ok: true, user: me });
        return json(401, { ok: false, error: 'Entre novamente.', setup: await auth.needsSetup() });
      }
      if (method === 'POST' && path === '/auth/login') {
        const input = await body(request, 4096);
        const result = await auth.login(input.login, input.password);
        return json(result.ok ? 200 : 401, result);
      }
      if (method === 'POST' && path === '/auth/setup') {
        const input = await body(request, 4096);
        return json(200, await auth.setup(input));
      }
      if (method === 'POST' && path === '/auth/logout') return json(200, await auth.logout(request, url));
      if (!me) return fail(401, 'Entre novamente.');
      if (method === 'POST' && path === '/auth/password') {
        const input = await body(request, 4096);
        return json(200, { ok: true, user: await auth.changePassword(me.id, input.current, input.next) });
      }
      if (me.role !== 'admin') return fail(403, 'Só o administrador pode gerenciar contas.');
      if (method === 'GET' && path === '/auth/users') return json(200, { ok: true, users: await auth.list() });
      if (method === 'POST' && path === '/auth/users') return json(200, { ok: true, user: await auth.upsert(await body(request, 4096)) });
      if (method === 'POST' && path === '/auth/users/remove') {
        const input = await body(request, 4096);
        return json(200, await auth.remove(String(input.id), me.id));
      }
      return fail(404, 'Rota desconhecida');
    } catch (error) {
      return fail(error.status || 400, error.message || 'Falha');
    }
  }

  // ---------- Daqui para baixo: só com login ----------
  const user = await auth.userFrom(request, url);
  if (!user) return json(401, { ok: false, error: 'Entre novamente.' });
  if (user.role !== 'admin' && method === 'POST' && ADMIN_ONLY.some((p) => path === p || path.startsWith(`${p}/`))) {
    return json(403, { ok: false, error: 'Só o administrador pode mudar isso.' });
  }

  // Monitor PC de fora de casa: a nuvem repassa ao túnel da ponte do PC (com a chave do PC)
  if (path === '/pc/stats' || path === '/pc/icon' || path === '/pc/action') {
    if (path === '/pc/action' && (method !== 'POST' || user.role !== 'admin')) return json(403, { ok: false, error: 'Só o administrador usa o Controle Rápido.' });
    const info = await getJson(env, 'pc.tunnel', null);
    const key = String(env.PC_KEY || '').trim();
    if (!key || !info?.url || Date.now() - info.at > 12 * 60000) return json(503, { ok: false, error: 'O PC está desligado ou a ponte do LUCKY não está aberta nele.' });
    const target = `${info.url}${path}${path === '/pc/icon' ? `?v=2&n=${encodeURIComponent(url.searchParams.get('n') || '')}` : ''}`;
    try {
      const r = await fetch(target, {
        method: method === 'POST' ? 'POST' : 'GET',
        headers: { 'X-Lucky-Key': key, 'Content-Type': 'application/json' },
        body: method === 'POST' ? JSON.stringify({ action: String((await body(request, 1024).catch(() => ({})))?.action || '') }) : undefined,
        signal: AbortSignal.timeout(path === '/pc/action' ? 75000 : 8000),
      });
      return new Response(r.body, { status: r.status, headers: { 'Content-Type': r.headers.get('content-type') || 'application/json', 'Cache-Control': path === '/pc/icon' ? 'private, max-age=3600' : 'no-store' } });
    } catch {
      return json(504, { ok: false, error: 'O PC não respondeu.' });
    }
  }

  const tuya = createTuya(env);
  const knowledge = createKnowledge(env);
  const cameras = createCameras(env);

  try {
    // Arduino: só existe com a ponte do PC.
    if (path === '/arduino' || path.startsWith('/arduino/')) {
      const arduino = createArduino(env);
      const sub = path.slice('/arduino'.length) || '/';
      if (sub === '/command') {
        const result = await arduino.command(String(url.searchParams.get('name') || ''), url.searchParams.get('level'));
        return json(result.status, result.body);
      }
      if (sub === '/reconnect') return json(200, { status: 'reconnecting' });
      const view = await arduino.view();
      if (!view) return json(503, { error: 'O Arduino está desligado ou sem internet.' });
      if (sub === '/state') return json(200, view);
      if (sub === '/health') return json(200, { status: 'ok', seen: view.seen });
      if (sub === '/reading') return json(200, view.reading);
      if (sub === '/events') {
        const after = Number(url.searchParams.get('after') || 0);
        return json(200, { last: view.last, events: view.events.filter((item) => item.seq > after) });
      }
      return json(404, { error: 'Use /reading, /health, /events ou /command' });
    }

    // ---------- Notícias (Google Notícias em português) ----------
    if (method === 'GET' && path === '/news') {
      try { return json(200, await fetchNews({ topic: url.searchParams.get('topic') || 'destaques', q: url.searchParams.get('q') || '', fresh: url.searchParams.has('fresh') })); }
      catch (error) { return json(502, { ok: false, error: error.message || 'Notícias indisponíveis agora.' }); }
    }

    if (method === 'GET' && path === '/system/info') {
      return json(200, { cloud: true, host: 'Cloudflare', platform: 'nuvem', uptime: 0, clients: [] });
    }

    // ---------- Câmeras ----------
    if (method === 'GET' && path === '/status') return json(200, await cameras.status());
    if (method === 'POST' && path === '/configure') return json(200, await cameras.configure(await body(request, 8192)));
    if (method === 'POST' && path === '/disconnect') return json(200, await cameras.disconnect(url.searchParams.has('site') ? Number(url.searchParams.get('site')) : undefined));
    const camMatch = method === 'GET' && path.match(/^\/cam\/(\d+)\/(sd|hd|snapshot)$/);
    if (camMatch) {
      const channel = Number(camMatch[1]);
      return camMatch[2] === 'snapshot' ? cameras.snapshot(channel) : cameras.mjpeg(channel, camMatch[2]);
    }

    // ---------- Spotify ----------
    if (path.startsWith('/spotify/')) {
      const spotify = createSpotify(env);
      try {
        if (method === 'GET' && path === '/spotify/status') return json(200, await spotify.status());
        if (method === 'GET' && path === '/spotify/login') {
          if (user.role !== 'admin') return json(403, { ok: false, error: 'Só o administrador conecta o Spotify.' });
          return json(200, await spotify.loginUrl(url.origin));
        }
        if (method === 'POST' && path === '/spotify/setup') return json(200, await spotify.setup(await body(request, 2048)));
        if (method === 'POST' && path === '/spotify/disconnect') return json(200, await spotify.disconnect());
        if (method === 'POST' && path === '/spotify/control') return json(200, await spotify.control(await body(request, 2048)));
        if (method === 'POST' && path === '/spotify/play') return json(200, await spotify.play(await body(request, 2048)));
        if (method === 'POST' && path === '/spotify/play-uri') return json(200, await spotify.playUri(await body(request, 8192)));
        if (method === 'GET' && path === '/spotify/token') return json(200, await spotify.playerToken());
        if (method === 'GET' && path === '/spotify/library') return json(200, await spotify.library());
        if (method === 'GET' && path === '/spotify/search') return json(200, await spotify.search(url.searchParams.get('q')));
        if (method === 'GET' && path === '/spotify/queue') return json(200, await spotify.queue());
        const pl = method === 'GET' && path.match(/^\/spotify\/playlist\/([A-Za-z0-9]+)$/);
        if (pl) return json(200, await spotify.playlist(pl[1]));
        return json(404, { ok: false, error: 'Rota desconhecida' });
      } catch (error) {
        return json(error.status || 400, { ok: false, error: error.message || 'Falha no Spotify' });
      }
    }

    // ---------- YouTube ----------
    if (path.startsWith('/youtube/')) {
      const youtube = createYoutube(env);
      try {
        if (method === 'GET' && path === '/youtube/status') return json(200, await youtube.status());
        if (method === 'POST' && path === '/youtube/setup') return json(200, await youtube.setup(await body(request, 2048)));
        if (method === 'GET' && path === '/youtube/search') return json(200, await youtube.search(url.searchParams.get('q'), url.searchParams.get('page')));
        if (method === 'GET' && path === '/youtube/trending') return json(200, await youtube.trending(url.searchParams.get('cat')));
        return json(404, { ok: false, error: 'Rota desconhecida' });
      } catch (error) {
        return json(error.status || 400, { ok: false, error: error.message || 'Falha no YouTube' });
      }
    }

    // ---------- Análise de movimento (não existe na nuvem) ----------
    if (path === '/vision' || path.startsWith('/vision/')) {
      if (path === '/vision/counts') return json(200, { date: url.searchParams.get('date') || '', channels: {}, total: {} });
      return json(200, VISION_OFF());
    }

    // ---------- IA ----------
    const llm = createLlm(env, knowledge);
    if (method === 'GET' && path === '/llm/status') return json(200, await llm.status());
    if (method === 'POST' && path.startsWith('/llm/')) {
      const input = await body(request, 16384);
      try {
        if (path === '/llm/ask') return json(200, await llm.ask(input.text));
        if (path === '/llm/settings') return json(200, await llm.settings(input));
        if (path === '/llm/suggest') {
          const scenes = ((await getJson(env, 'scenes', {})).scenes ?? []).map((scene) => scene.name);
          const devices = new Set(Array.isArray(input.devices) ? input.devices.map(String) : []);
          for (const d of (await getJson(env, 'devices', {})).devices ?? []) if (d?.name) devices.add(d.name);
          for (const d of (await tuya.cached()).devices ?? []) if (d?.name) devices.add(d.name);
          return json(200, await llm.suggest({ scenes, devices: [...devices] }));
        }
      } catch (error) {
        return json(503, { text: null, error: error.message || 'Falha na IA' });
      }
      return json(404, { error: 'Rota desconhecida' });
    }

    // ---------- Conhecimento ----------
    if (method === 'GET' && path === '/ask') {
      const question = (url.searchParams.get('q') || '').slice(0, 300);
      const answer = question ? await knowledge.ask(question, url.searchParams.get('web') !== '0') : null;
      return json(200, answer ?? { text: null });
    }
    if (method === 'GET' && path === '/route') {
      const from = (url.searchParams.get('from') || '').slice(0, 80);
      const to = (url.searchParams.get('to') || '').slice(0, 80);
      if (!from || !to) return json(400, { error: 'Informe origem e destino' });
      try { return json(200, await knowledge.route(from, to)); } catch { return json(502, { text: 'Não consegui calcular a rota agora. Tente de novo em instantes.' }); }
    }
    if (method === 'POST' && path === '/learn/pref') {
      const input = await body(request, 4096);
      return json(200, await knowledge.setPref(String(input.key), input.value));
    }
    if (method === 'POST' && (path === '/learn/remove' || path === '/learn/update')) {
      const input = await body(request, 4096);
      return json(200, path === '/learn/remove' ? await knowledge.remove(input.at) : await knowledge.update(input.at, input.question, input.answer));
    }
    if (method === 'GET' && path === '/forecast/today') {
      try { return json(200, await knowledge.hourly()); } catch { return json(200, { city: '', points: [] }); }
    }
    if (method === 'GET' && path === '/learn') return json(200, await knowledge.list());
    if (method === 'POST' && (path === '/learn' || path === '/forget')) {
      const input = await body(request, 4096);
      return json(200, path === '/learn' ? await knowledge.learn(input.question, input.answer) : await knowledge.forget(String(input.question || '')));
    }

    // ---------- Celular da ponte das câmeras: código para instalar ----------
    if (method === 'POST' && path === '/cameras/pair' && user.role === 'admin') {
      const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
      const code = Array.from(crypto.getRandomValues(new Uint8Array(8)), (n) => alphabet[n % alphabet.length]).join('');
      await putJson(env, 'tunnel.pair', { code, exp: Date.now() + 48 * 3600000 });
      return json(200, { code, command: `curl -fsSL "${url.origin}/device/phone-setup?code=${code}" | sh` });
    }

    // ---------- Diagnóstico temporário: o servidor alcança o DVR? ----------
    if (method === 'GET' && path === '/diag/reach' && user.role === 'admin') {
      const host = url.searchParams.get('host') || '';
      const out = [];
      for (const port of (url.searchParams.get('ports') || '80').split(',')) {
        const started = Date.now();
        try {
          const res = await fetch(`http://${host}:${port}/cgi-bin/snapshot.cgi?channel=1`, { signal: AbortSignal.timeout(8000), redirect: 'manual' });
          out.push({ port, status: res.status, auth: res.headers.get('www-authenticate')?.slice(0, 40) || null, server: res.headers.get('server'), ms: Date.now() - started });
        } catch (error) {
          out.push({ port, error: String(error?.message || error).slice(0, 160), ms: Date.now() - started });
        }
      }
      return json(200, { host, out });
    }

    // ---------- Ouvir: transcreve a fala (quando o reconhecimento do navegador não funciona) ----------
    if (method === 'POST' && path === '/stt') {
      const audio = new Uint8Array(await request.arrayBuffer());
      if (audio.length < 1000) return json(400, { ok: false, error: 'Áudio vazio.' });
      if (audio.length > 4_000_000) return json(413, { ok: false, error: 'Fala longa demais.' });
      let bin = '';
      for (let i = 0; i < audio.length; i += 0x8000) bin += String.fromCharCode(...audio.subarray(i, i + 0x8000));
      // probe=1: só o começo da fala, para o app bipar rápido quando ouvir "Lucky"
      const shortAnswer = url.searchParams.get('short') === '1' || url.searchParams.get('probe') === '1';
      // sem initial_prompt: com barulho ele "inventava" pedidos usando os nomes dos aparelhos
      const input = shortAnswer
        ? { audio: btoa(bin), language: 'pt', task: 'transcribe' }
        : { audio: btoa(bin), language: 'pt', task: 'transcribe', vad_filter: true };
      let result;
      try { result = await env.AI.run('@cf/openai/whisper-large-v3-turbo', input); }
      catch { result = await env.AI.run('@cf/openai/whisper-large-v3-turbo', { audio: input.audio, language: 'pt', task: 'transcribe' }); }
      let text = String(result?.text || '').trim();
      // o Whisper "inventa" estas frases quando só há silêncio
      if (/amara\.org|legendas? (pela|por)|obrigad[oa] por assistir|inscreva-se|se inscreva|deixe seu like|ative o sininho/i.test(text) || !/[a-zà-ú0-9]/i.test(text)) text = '';
      // frases curtinhas que ele "ouve" no silêncio ou num barulho
      const bare = text.toLowerCase().replace(/[^a-zà-ú ]/g, '').trim();
      // short=1: o app está esperando resposta curta (sim/não/ok), então essas valem
      if (shortAnswer) {
        if (/^(obrigad[oa] por assistir|música|aplausos|risos|silêncio|thank you|you)$/.test(bare)) text = '';
      } else if (/^(obrigad[oa]|muito obrigad[oa]|tchau|tchau tchau|valeu|ok|okay|tá|ta|e aí|eai|oi|ah|é|hum|hmm|sim|não|nao|música|aplausos|risos|silêncio|thank you|thanks|bye|you)$/.test(bare)) text = '';
      // todos os trechos com cara de "sem fala"
      const segments = Array.isArray(result?.segments) ? result.segments : [];
      if (segments.length && segments.every((s) => Number(s?.no_speech_prob) > (shortAnswer ? 0.8 : 0.6))) text = '';
      if (/conversa com o lucky/i.test(text)) text = '';
      return json(200, { ok: true, text });
    }

    // ---------- Voz: na nuvem quem fala é o próprio aparelho ----------
    // A fala é gerada no próprio aparelho (Piper no navegador); aqui ficam as escolhas.
    if (method === 'GET' && path === '/tts') return json(503, { error: 'Na versão online a voz é gerada no próprio aparelho.' });
    if (method === 'GET' && path === '/tts/voices') return json(200, catalog(await getJson(env, 'tts.settings', null)));
    if (method === 'POST' && path === '/tts/settings') {
      const settings = sanitizeVoice(await body(request, 4096));
      await putJson(env, 'tts.settings', settings);
      return json(200, settings);
    }
    if (path === '/tts/pronunciations') {
      const list = await getJson(env, 'tts.pronunciations', {});
      if (method === 'GET') return json(200, { custom: list, defaults: DEFAULT_SAY });
      const input = await body(request, 4096);
      const word = String(input.word ?? '').trim().slice(0, 40);
      if (!word) throw new Error('Escreva a palavra');
      const say = String(input.say ?? '').trim().slice(0, 60);
      if (say) list[word] = say; else delete list[word];
      await putJson(env, 'tts.pronunciations', list);
      return json(200, { custom: list, defaults: DEFAULT_SAY });
    }

    // ---------- Dispositivos cadastrados ----------
    if (method === 'GET' && path === '/devices') return json(200, await getJson(env, 'devices', { devices: [] }));
    if (method === 'POST' && path === '/devices') {
      const data = await body(request);
      if (!Array.isArray(data.devices) || data.devices.length > 200) return json(400, { error: 'Dispositivos inválidos' });
      await putJson(env, 'devices', { devices: data.devices, savedAt: Date.now() });
      return json(200, { saved: true });
    }
    if (method === 'GET' && path === '/devices/status') {
      const devices = (await getJson(env, 'devices', {})).devices ?? [];
      const cloud = (await tuya.cached()).devices ?? [];
      const status = {};
      for (const device of devices) {
        const item = device.platform === 'tuya' && device.tuyaId ? cloud.find((entry) => entry.id === device.tuyaId) : null;
        status[device.id] = item
          ? { id: device.id, online: item.online, on: item.on, detail: item.on === null ? (item.online ? 'online' : 'offline') : item.on ? 'ligado' : 'desligado' }
          : { id: device.id, online: null, detail: 'só na rede de casa' };
      }
      return json(200, { status, serialPorts: [] });
    }
    if (method === 'POST' && path === '/devices/command') {
      const input = await body(request, 8192);
      const devices = (await getJson(env, 'devices', {})).devices ?? [];
      const device = devices.find((item) => item.id === String(input.id));
      if (!device) throw new Error('Dispositivo não encontrado');
      if (device.platform !== 'tuya') throw new Error('Esse aparelho só é controlado pela rede de casa (com a ponte do PC).');
      if (!device.tuyaId) throw new Error('Escolha qual aparelho do Smart Life é este (Editar → Controle).');
      const action = ['on', 'off', 'toggle'].includes(input.action) ? input.action : 'toggle';
      const result = await tuya.command(device.tuyaId, action === 'toggle' ? 'toggle' : action === 'on');
      return json(200, { id: device.id, on: result.on });
    }
    if (method === 'GET' && path === '/network/scan') {
      return json(200, { devices: [], scannedAt: Date.now(), ipFixed: 0, cloud: true, error: 'A busca na rede de casa só funciona com a ponte do PC.' });
    }

    // ---------- Smart Life ----------
    if (path === '/tuya/local') {
      if (method === 'GET') return json(200, await getJson(env, 'tuya.local', { rooms: {}, groups: [] }));
      const input = await body(request);
      const rooms = Object.fromEntries(Object.entries(input.rooms ?? {}).filter(([id, room]) => /^[a-z0-9]{6,40}$/i.test(id) && typeof room === 'string').map(([id, room]) => [id, room.trim().slice(0, 30)]));
      const groups = (Array.isArray(input.groups) ? input.groups : []).slice(0, 50).map((group) => ({
        id: String(group.id || Math.random().toString(36).slice(2, 10)).slice(0, 20),
        name: String(group.name || 'Grupo').trim().slice(0, 40),
        room: String(group.room || '').trim().slice(0, 30),
        members: (Array.isArray(group.members) ? group.members : []).slice(0, 40)
          .filter((member) => /^[a-z0-9]{6,40}$/i.test(String(member.deviceId)) && /^[a-z0-9_]{0,40}$/i.test(String(member.code ?? '')))
          .map((member) => ({ deviceId: String(member.deviceId), code: String(member.code ?? '') })),
      }));
      await putJson(env, 'tuya.local', { rooms, groups, savedAt: Date.now() });
      return json(200, { rooms, groups });
    }
    if (path.startsWith('/tuya/')) {
      if (method === 'GET' && path === '/tuya/status') return json(200, { ...(await tuya.status()), regions: tuya.regions() });
      if (method === 'GET' && path === '/tuya/cache') return json(200, await tuya.cached());
      if (method === 'POST' && path === '/tuya/config') return json(200, await tuya.configure(await body(request, 4096)));
      if (method === 'POST' && path === '/tuya/disconnect') { await tuya.disconnect(); return json(200, { ok: true }); }
      if (method === 'POST' && path === '/tuya/forget') { await tuya.forget(); return json(200, { ok: true }); }
      if (method === 'POST' && path === '/tuya/restore') return json(200, await tuya.restore());
      if (method === 'POST' && path === '/tuya/sync') { const result = await syncSmartLife(env, tuya, 'manual'); return json(200, { ...(await tuya.cached()), result }); }
      if (method === 'POST' && path === '/tuya/settings') { const input = await body(request, 4096); return json(200, await tuya.setAutoSync(input.autoSync === true)); }
      if (method === 'POST' && path === '/tuya/refresh') return json(200, await tuya.refresh());
      if (method === 'POST' && path === '/tuya/command') {
        const input = await body(request, 8192);
        if (!/^[a-z0-9]{6,40}$/i.test(String(input.id))) throw new Error('Aparelho inválido');
        const raw = input.value;
        const value = raw === 'toggle' ? 'toggle'
          : typeof raw === 'boolean' || (typeof raw === 'number' && Number.isFinite(raw)) ? raw
            : typeof raw === 'string' && /^[a-z0-9_]{1,24}$/i.test(raw) ? raw : raw === true;
        if (input.code && !/^[a-z0-9_]{1,40}$/i.test(String(input.code))) throw new Error('Código inválido');
        if (Array.isArray(input.commands)) {
          const commands = input.commands.slice(0, 12).filter((item) => /^[a-z0-9_]{1,40}$/i.test(String(item?.code)) && ['boolean', 'number', 'string'].includes(typeof item.value))
            .map((item) => ({ code: String(item.code), value: typeof item.value === 'string' ? item.value.slice(0, 24) : item.value }));
          if (!commands.length) throw new Error('Nenhum comando válido');
          return json(200, await tuya.commandMany(String(input.id), commands));
        }
        return json(200, await tuya.command(String(input.id), value, input.code ? String(input.code) : undefined));
      }
      if (method === 'POST' && path === '/tuya/scene') { const input = await body(request, 4096); return json(200, await tuya.runScene(String(input.homeId), String(input.sceneId))); }
      if (method === 'POST' && path === '/tuya/automation') { const input = await body(request, 4096); return json(200, await tuya.setAutomation(String(input.homeId), String(input.automationId), input.enabled === true)); }
      return json(404, { error: 'Rota Smart Life desconhecida' });
    }

    // ---------- Cenas e organização das telas ----------
    if (method === 'GET' && path === '/scenes') return json(200, await getJson(env, 'scenes', { firstRun: true }));
    if (method === 'POST' && path === '/scenes') {
      const data = await body(request);
      if (!Array.isArray(data.scenes) || !Array.isArray(data.commands) || data.scenes.length > 50 || data.commands.length > 100) return json(400, { error: 'Cenas inválidas' });
      await putJson(env, 'scenes', { scenes: data.scenes, commands: data.commands, savedAt: Date.now() });
      return json(200, { saved: true });
    }
    if (method === 'GET' && path === '/layout') return json(200, await getJson(env, 'layout', {}));
    if (method === 'POST' && path === '/layout') {
      const layout = await body(request, 32768);
      if (!layout || typeof layout !== 'object' || Array.isArray(layout)) return json(400, { error: 'Organização inválida' });
      await putJson(env, 'layout', { ...layout, savedAt: Date.now() });
      return json(200, { saved: true });
    }

    return json(404, { error: 'Rota desconhecida' });
  } catch (error) {
    return json(error.status || 400, { error: error.message || 'Falha' });
  }
}

export default {
  async fetch(request, env, ctx) {
    const headers = cors(request);
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers });
    let response;
    try {
      response = await route(request, env, ctx);
    } catch (error) {
      response = json(500, { error: error.message || 'Erro interno' });
    }
    const out = new Response(response.body, response);
    for (const [key, value] of Object.entries(headers)) out.headers.set(key, value);
    return out;
  },

  /** Sincronização automática do Smart Life (a cada 10 min). */
  async scheduled(event, env, ctx) {
    const tuya = createTuya(env);
    const status = await tuya.status();
    if (status.configured && status.autoSync) ctx.waitUntil(syncSmartLife(env, tuya, 'automática').catch(() => undefined));
  },
};

/** Script do Termux: instala o cloudflared, abre o túnel até o DVR e avisa o LUCKY (com reinício automático). */
function phoneScript(key, api, dvr) {
  if (!/^http:\/\/[0-9.]+(:\d+)?$/.test(dvr)) dvr = 'http://192.168.1.12:3389';
  return `#!/data/data/com.termux/files/usr/bin/sh
# LUCKY — ponte das câmeras (túnel Cloudflare até o DVR)
echo "LUCKY: instalando (pode demorar uns minutos)..."
export DEBIAN_FRONTEND=noninteractive
# atualiza tudo (não só a lista): curl novo com biblioteca SSL antiga quebra o aviso ao LUCKY
yes | pkg upgrade -y -o Dpkg::Options::=--force-confnew >/dev/null 2>&1
pkg install -y cloudflared curl termux-tools >/dev/null 2>&1 || { echo "Falhou a instalação. Confira a internet e rode de novo."; exit 1; }
curl --version >/dev/null 2>&1 || { echo "O curl do Termux não abre. Rode: pkg upgrade -y  e tente de novo."; exit 1; }
cat > ~/lucky-ponte.sh <<'EOF'
#!/data/data/com.termux/files/usr/bin/sh
KEY='${key}'
API='${api}'
DVR='${dvr}'
termux-wake-lock 2>/dev/null
pkill -f "cloudflared tunnel" 2>/dev/null
# avisa o LUCKY a cada 5 min que a ponte está viva
( while true; do sleep 300; [ -s ~/.lucky-url ] && curl -fsS -m 20 -X POST -H "X-Lucky-Key: $KEY" "$API/device/tunnel?url=$(cat ~/.lucky-url)" >/dev/null 2>&1; done ) &
while true; do
  cloudflared tunnel --no-autoupdate --url "$DVR" 2>&1 | while IFS= read -r line; do
    u=$(echo "$line" | grep -o 'https://[a-z0-9-]*\\.trycloudflare\\.com' | head -n1)
    if [ -n "$u" ]; then
      echo "$u" > ~/.lucky-url
      curl -fsS -m 20 -X POST -H "X-Lucky-Key: $KEY" "$API/device/tunnel?url=$u" >/dev/null 2>&1 && echo "LUCKY: ponte das câmeras ligada."
    fi
  done
  echo "LUCKY: túnel caiu, religando em 10 s..."
  sleep 10
done
EOF
chmod +x ~/lucky-ponte.sh
mkdir -p ~/.termux/boot
printf '#!/data/data/com.termux/files/usr/bin/sh\\nnohup ~/lucky-ponte.sh > ~/lucky-ponte.log 2>&1 &\\n' > ~/.termux/boot/lucky-ponte
chmod +x ~/.termux/boot/lucky-ponte
nohup ~/lucky-ponte.sh > ~/lucky-ponte.log 2>&1 &
sleep 15
if grep -q "ponte das câmeras ligada" ~/lucky-ponte.log; then echo "PRONTO! As câmeras já aparecem no LUCKY."; else echo "Ligando... confira em 1 minuto com: tail ~/lucky-ponte.log"; fi
`;
}
