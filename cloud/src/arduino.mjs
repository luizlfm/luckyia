// Arduino pela internet (Ethernet Shield W5100): a placa chama POST /device/arduino a cada ~3 s,
// manda as leituras e os eventos e recebe os comandos pendentes. O app usa as mesmas rotas da ponte do PC.
import { getJson, putJson } from './store.mjs';

const COMMANDS = {
  ping: 'i', lcd: 'l', pulse: 'p', selftest: 't', scan: 'c', stopscan: 's', next: 'n', prev: 'b', busy: 'r', reset: 'x',
  rfidversion: 'v', espat: 'a', beep: 'z', led: 'd', servo: 'm', doorstatus: 'q',
  vol1: '1', vol2: '2', vol3: '3', vol4: '4', vol5: '5',
  som0: 'y0', som1: 'y1', som2: 'y2', som3: 'y3', som4: 'y4', som5: 'y5', som6: 'y6', som7: 'y7', som8: 'y8', som9: 'y9',
};
const ONLINE_MS = 35000;   // sem notícias da placa por mais que isso = desligada
const SAVE_EVERY = 20000;  // grava pelo menos a cada 20 s (mostra que está viva)
const MAX_EVENTS = 40;

const EMPTY = { seen: 0, savedAt: 0, reading: null, last: 0, events: [], climate: null, climateAt: 0, rain: null, rainAt: 0 };

export function createArduino(env) {
  const load = async () => ({ ...EMPTY, ...(await getJson(env, 'arduino.state', EMPTY)) });
  const online = (state) => Date.now() - state.seen < ONLINE_MS;

  function push(state, event) {
    state.last += 1;
    state.events.push({ seq: state.last, event });
    if (state.events.length > MAX_EVENTS) state.events.splice(0, state.events.length - MAX_EVENTS);
  }

  return {
    online,
    load,

    /** Chamado pela placa. Devolve "CMD:<comandos>". */
    async devicePoll(request, url) {
      const key = String(env.ARDUINO_KEY || '').trim();
      if (!key || String(request.headers.get('x-lucky-key') || '').trim() !== key) return new Response('CMD:\n', { status: 401 });
      const now = Date.now();
      const state = await load();
      let changed = false;
      const q = url.searchParams;

      // eventos (as mesmas linhas JSON que a placa manda pelo USB)
      const text = (await request.text()).slice(0, 1500);
      for (const line of text.split('\n')) {
        const clean = line.trim();
        if (!clean.startsWith('{') || !clean.endsWith('}')) continue;
        try {
          const event = JSON.parse(clean);
          if (event && typeof event.type === 'string') { push(state, event); changed = true; }
        } catch { /* linha cortada */ }
      }

      // distância
      const d = q.get('d');
      const cm = d && d !== 'n' && Number.isFinite(Number(d)) ? Math.round(Number(d) * 10) / 10 : null;
      const before = state.reading?.cm ?? null;
      if (cm === null ? before !== null : before === null || Math.abs(cm - before) >= 2) changed = true;
      state.reading = { type: 'distance', cm };

      // temperatura e umidade
      const t = Number(q.get('t'));
      const h = Number(q.get('h'));
      if (q.get('t') === 'e') {
        if (now - state.climateAt > 60000) { push(state, { type: 'climate', status: 'error' }); state.climateAt = now; changed = true; }
      } else if (Number.isFinite(t) && Number.isFinite(h) && q.get('h')) {
        const prev = state.climate;
        if (!prev || Math.abs(prev.temperature - t) >= 0.3 || Math.abs(prev.humidity - h) >= 2 || now - state.climateAt > 60000) {
          state.climate = { temperature: t, humidity: h };
          state.climateAt = now;
          push(state, { type: 'climate', status: 'ok', temperature: t, humidity: h });
          changed = true;
        }
      }

      // chuva
      const r = Number(q.get('r'));
      if (q.get('r') && Number.isFinite(r) && r >= 0) {
        if (state.rain === null || Math.abs(state.rain - r) >= 30 || now - state.rainAt > 60000) {
          state.rain = r;
          state.rainAt = now;
          push(state, { type: 'rain', value: r });
          changed = true;
        }
      }

      const wasOffline = !online(state);
      if (changed || wasOffline || now - state.savedAt > SAVE_EVERY) {
        state.seen = now;
        state.savedAt = now;
        await putJson(env, 'arduino.state', state);
      }

      const queue = await getJson(env, 'arduino.queue', []);
      if (queue.length) await putJson(env, 'arduino.queue', []);
      return new Response(`CMD:${queue.join('')}\n`, { headers: { 'content-type': 'text/plain', 'cache-control': 'no-store' } });
    },

    /** Tudo de uma vez para o app (uma consulta só a cada poucos segundos). */
    async view() {
      const state = await load();
      if (!online(state)) return null;
      return { reading: state.reading ?? { status: 'waiting' }, last: state.last, events: state.events, seen: state.seen };
    },

    async command(name, level) {
      const state = await load();
      if (!online(state)) return { status: 503, body: { error: 'O Arduino está desligado ou sem internet.' } };
      let code = COMMANDS[name];
      if (name === 'contrast' && /^[0-9]$/.test(String(level ?? ''))) code = String(level);
      if (!code) return { status: 400, body: { error: 'Comando desconhecido' } };
      const queue = await getJson(env, 'arduino.queue', []);
      queue.push(code);
      await putJson(env, 'arduino.queue', queue.slice(-10));
      return { status: 200, body: { sent: name, after: state.last } };
    },
  };
}
