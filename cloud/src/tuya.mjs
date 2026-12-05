// Smart Life / Tuya pela API oficial, rodando na nuvem (mesma lógica da ponte do PC).
// Access Secret fica cifrado no banco (AES-GCM com DATA_KEY).
import { getJson, putJson, delKey, seal, open, hex } from './store.mjs';

export const REGIONS = {
  us: { label: 'América (inclui Brasil)', url: 'https://openapi.tuyaus.com' },
  eu: { label: 'Europa', url: 'https://openapi.tuyaeu.com' },
  cn: { label: 'China', url: 'https://openapi.tuyacn.com' },
  in: { label: 'Índia', url: 'https://openapi.tuyain.com' },
  ue: { label: 'América (Leste)', url: 'https://openapi-ueaz.tuyaus.com' },
  we: { label: 'Europa (Oeste)', url: 'https://openapi-weaz.tuyaeu.com' },
};

const SWITCH_CODES = ['switch_1', 'switch', 'switch_led', 'led_switch', 'switch_on', 'power'];
const EMPTY = () => ({ devices: [], homes: [], scenes: [], automations: [], syncedAt: 0 });
const enc = new TextEncoder();

async function sha256(text) {
  return hex(await crypto.subtle.digest('SHA-256', enc.encode(text)));
}
async function hmac(secret, text) {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(await crypto.subtle.sign('HMAC', key, enc.encode(text))).toUpperCase();
}

function explain(code, message) {
  if (code === 1004 || /sign invalid/i.test(message)) return 'Access ID ou Access Secret incorretos.';
  if (code === 1010 || /token invalid/i.test(message)) return 'Acesso expirado; tente de novo.';
  if (code === 1106 || /permission deny/i.test(message)) return 'Sem permissão: no projeto Tuya, assine as APIs “IoT Core” e “Smart Home Basic Service” e vincule a conta do app Smart Life.';
  if (code === 2009 || /clientid is invalid|data center/i.test(message)) return 'Access ID não encontrado nessa região. Confira o Access ID e escolha o mesmo data center do projeto na Tuya (no Brasil, normalmente “América”).';
  if (code === 28841105 || /no permissions/i.test(message)) return 'Esse recurso não está liberado no seu projeto Tuya.';
  return `Tuya: ${message}`;
}

function switchCode(status = []) {
  return SWITCH_CODES.find((code) => status.some((item) => item.code === code))
    ?? status.find((item) => typeof item.value === 'boolean' && /^switch/.test(item.code))?.code ?? null;
}

export function createTuya(env) {
  let token = null; // { value, expires } — por isolamento; também guardado no banco
  let cache = null;

  const readConfig = () => getJson(env, 'tuya.config', null);
  const loadCache = async () => (cache ??= await getJson(env, 'tuya.cache', EMPTY()));
  const saveCache = () => putJson(env, 'tuya.cache', cache);

  async function credentials() {
    const config = await readConfig();
    if (!config?.accessId || !config.secret) throw new Error('Smart Life não está conectado.');
    return { accessId: config.accessId, secret: await open(env, config.secret), base: (REGIONS[config.region] ?? REGIONS.us).url };
  }

  async function refreshToken(creds) {
    const result = await call('GET', '/v1.0/token?grant_type=1', null, { auth: false, creds });
    token = { value: result.access_token, expires: Date.now() + (result.expire_time ?? 7200) * 1000 };
    await putJson(env, 'tuya.token', token);
  }

  async function call(method, urlPath, body, { auth = true, creds, retried = false } = {}) {
    creds ??= await credentials();
    const { accessId, secret, base } = creds;
    if (auth && (!token || token.expires < Date.now() + 60000)) {
      token = await getJson(env, 'tuya.token', null);
      if (!token || token.expires < Date.now() + 60000) await refreshToken(creds);
    }
    const t = String(Date.now());
    const nonce = crypto.randomUUID();
    const payload = body ? JSON.stringify(body) : '';
    const [pathOnly, query = ''] = urlPath.split('?');
    const sortedQuery = query ? query.split('&').sort().join('&') : '';
    const stringToSign = [method, await sha256(payload), '', sortedQuery ? `${pathOnly}?${sortedQuery}` : pathOnly].join('\n');
    const accessToken = auth ? token.value : '';
    const sign = await hmac(secret, accessId + accessToken + t + nonce + stringToSign);
    const headers = { client_id: accessId, sign, t, nonce, sign_method: 'HMAC-SHA256', 'Content-Type': 'application/json' };
    if (accessToken) headers.access_token = accessToken;
    const response = await fetch(base + urlPath, { method, headers, body: payload || undefined, signal: AbortSignal.timeout(12000) });
    const data = await response.json().catch(() => ({}));
    if (!data.success) {
      const message = data.msg || `HTTP ${response.status}`;
      if (auth && !retried && /token/i.test(message)) { token = null; await delKey(env, 'tuya.token'); return call(method, urlPath, body, { auth, creds, retried: true }); }
      throw new Error(explain(data.code, message));
    }
    return data.result;
  }

  return {
    regions: () => Object.entries(REGIONS).map(([id, region]) => ({ id, label: region.label })),

    async status() {
      const config = await readConfig();
      const c = await loadCache();
      return {
        configured: !!config?.accessId,
        accessId: config?.accessId ? `${config.accessId.slice(0, 4)}…${config.accessId.slice(-3)}` : '',
        region: config?.region ?? 'us',
        syncedAt: c.syncedAt,
        devices: c.devices.length, scenes: c.scenes.length,
        canRestore: !config?.accessId && !!(await getJson(env, 'tuya.config.saved', null)),
        autoSync: config?.autoSync !== false,
        lastSyncResult: c.lastSyncResult ?? null,
      };
    },

    async setAutoSync(enabled) {
      const config = await readConfig();
      if (!config) throw new Error('Smart Life não está conectado.');
      await putJson(env, 'tuya.config', { ...config, autoSync: enabled === true });
      return { autoSync: enabled === true };
    },

    async noteSync(result) {
      await loadCache();
      cache.lastSyncResult = result;
      await saveCache();
    },

    async configure({ accessId, accessSecret, region }) {
      const id = String(accessId || '').trim();
      const secret = String(accessSecret || '').trim();
      if (!/^[a-z0-9]{10,40}$/i.test(id) || !/^[a-z0-9]{16,64}$/i.test(secret)) throw new Error('Confira o Access ID e o Access Secret (copie do projeto na Tuya IoT Platform).');
      const regionId = REGIONS[region] ? region : 'us';
      token = null;
      await refreshToken({ accessId: id, secret, base: REGIONS[regionId].url });
      await putJson(env, 'tuya.config', { accessId: id, secret: await seal(env, secret), region: regionId, savedAt: Date.now() });
      return { ok: true };
    },

    async disconnect() {
      token = null;
      const config = await readConfig();
      if (config) { await putJson(env, 'tuya.config.saved', config); await delKey(env, 'tuya.config'); }
      cache = EMPTY();
      await delKey(env, 'tuya.cache');
      await delKey(env, 'tuya.token');
    },

    async forget() {
      token = null;
      for (const key of ['tuya.config', 'tuya.config.saved', 'tuya.cache', 'tuya.token']) await delKey(env, key);
      cache = EMPTY();
    },

    async restore() {
      const saved = await getJson(env, 'tuya.config.saved', null);
      if (!saved) throw new Error('Não há chaves guardadas. Cole o Access ID e o Access Secret.');
      await putJson(env, 'tuya.config', saved);
      await delKey(env, 'tuya.config.saved');
      token = null;
      try { await refreshToken(await credentials()); } catch (error) {
        await putJson(env, 'tuya.config.saved', saved);
        await delKey(env, 'tuya.config');
        throw error;
      }
      return { ok: true };
    },

    cached: loadCache,

    async sync() {
      const devices = [];
      let lastRowKey = '';
      for (let page = 0; page < 10; page++) {
        const result = await call('GET', `/v1.0/iot-01/associated-users/devices?size=100${lastRowKey ? `&last_row_key=${lastRowKey}` : ''}`);
        devices.push(...(result.devices ?? []));
        if (!result.has_more || !result.last_row_key) break;
        lastRowKey = result.last_row_key;
      }
      const uids = [...new Set(devices.map((device) => device.uid).filter(Boolean))];
      const homes = [];
      const scenes = [];
      const automations = [];
      const roomOf = new Map();
      for (const uid of uids) {
        const list = await call('GET', `/v1.0/users/${uid}/homes`).catch(() => []);
        for (const home of list ?? []) {
          homes.push({ id: String(home.home_id), name: home.name });
          const rooms = await call('GET', `/v1.0/homes/${home.home_id}/rooms`).catch(() => null);
          for (const room of rooms?.rooms ?? []) {
            const inRoom = await call('GET', `/v1.0/homes/${home.home_id}/rooms/${room.room_id}/devices`).catch(() => []);
            for (const device of inRoom ?? []) roomOf.set(device.id ?? device.dev_id, room.name);
          }
          const homeScenes = await call('GET', `/v1.1/homes/${home.home_id}/scenes`).catch(() => []);
          for (const scene of homeScenes ?? []) scenes.push({ homeId: String(home.home_id), id: scene.scene_id, name: scene.name, home: home.name });
          const homeAutomations = await call('GET', `/v1.0/homes/${home.home_id}/automations`).catch(() => []);
          for (const automation of homeAutomations ?? []) automations.push({ homeId: String(home.home_id), id: automation.automation_id, name: automation.name, enabled: !!automation.enabled, home: home.name });
        }
      }
      const keyNames = new Map();
      for (const device of devices) {
        const gangs = (device.status ?? []).filter((item) => /^switch_\d+$/.test(item.code));
        if (gangs.length < 2) continue;
        const result = await call('GET', `/v1.0/devices/${device.id}/multiple-names`).catch(() => null);
        const names = {};
        if (Array.isArray(result)) for (const item of result) { if (item?.identifier && item?.name) names[item.identifier] = item.name; }
        else if (result && typeof result === 'object') for (const [code, name] of Object.entries(result)) { if (typeof name === 'string') names[code] = name; }
        if (Object.keys(names).length) keyNames.set(device.id, names);
      }
      const previous = await loadCache();
      cache = {
        devices: devices.map((device) => {
          const code = switchCode(device.status);
          const on = code ? device.status.find((item) => item.code === code)?.value === true : null;
          return {
            id: device.id, name: device.name, online: !!device.online, category: device.category, product: device.product_name,
            room: roomOf.get(device.id) ?? '', ip: device.ip ?? '', switchCode: code, on, icon: device.icon ?? '',
            status: (device.status ?? []).map((item) => ({ code: item.code, value: item.value })),
            names: keyNames.get(device.id) ?? {},
          };
        }),
        homes, scenes, automations, syncedAt: Date.now(), lastSyncResult: previous.lastSyncResult ?? null,
      };
      await saveCache();
      return cache;
    },

    async refresh() {
      await loadCache();
      if (!cache.devices.length) return cache;
      // online/offline + estado de todos numa chamada só
      const fresh = await call('GET', '/v1.0/iot-01/associated-users/devices?size=100').catch(() => null);
      if (fresh?.devices?.length) {
        for (const entry of fresh.devices) {
          const device = cache.devices.find((item) => item.id === entry.id);
          if (!device) continue;
          device.online = !!entry.online;
          if (Array.isArray(entry.status)) device.status = entry.status.map((item) => ({ code: item.code, value: item.value }));
          if (device.switchCode) device.on = device.status.find((item) => item.code === device.switchCode)?.value === true;
        }
        cache.refreshedAt = Date.now();
        await saveCache();
        return cache;
      }
      for (let i = 0; i < cache.devices.length; i += 20) {
        const ids = cache.devices.slice(i, i + 20).map((device) => device.id).join(',');
        const list = await call('GET', `/v1.0/iot-03/devices/status?device_ids=${ids}`).catch(() => []);
        for (const entry of list ?? []) {
          const device = cache.devices.find((item) => item.id === entry.id);
          if (!device) continue;
          device.status = (entry.status ?? []).map((item) => ({ code: item.code, value: item.value }));
          if (device.switchCode) device.on = device.status.find((item) => item.code === device.switchCode)?.value === true;
        }
      }
      cache.refreshedAt = Date.now();
      await saveCache();
      return cache;
    },

    async command(id, value, code) {
      await loadCache();
      const device = cache.devices.find((item) => item.id === id);
      const statusList = await call('GET', `/v1.0/iot-03/devices/${id}/status`).catch(() => null);
      const useCode = code || switchCode(statusList ?? []) || device?.switchCode;
      if (!useCode) throw new Error('Esse aparelho não tem liga/desliga.');
      let target = value;
      if (value === 'toggle') target = !(statusList?.find((item) => item.code === useCode)?.value === true);
      await call('POST', `/v1.0/iot-03/devices/${id}/commands`, { commands: [{ code: useCode, value: target }] });
      if (device) {
        device.status = (device.status ?? []).filter((item) => item.code !== useCode).concat({ code: useCode, value: target });
        if (useCode === device.switchCode) device.on = target === true;
        await saveCache();
      }
      return { id, code: useCode, on: typeof target === 'boolean' ? target : null, value: target };
    },

    async commandMany(id, commands) {
      await call('POST', `/v1.0/iot-03/devices/${id}/commands`, { commands });
      await loadCache();
      const device = cache.devices.find((item) => item.id === id);
      if (device) {
        for (const command of commands) {
          device.status = (device.status ?? []).filter((item) => item.code !== command.code).concat({ code: command.code, value: command.value });
          if (command.code === device.switchCode) device.on = command.value === true;
        }
        await saveCache();
      }
      return { id, status: device?.status ?? [] };
    },

    async runScene(homeId, sceneId) {
      await call('POST', `/v1.0/homes/${homeId}/scenes/${sceneId}/trigger`);
      return { ok: true };
    },

    async setAutomation(homeId, automationId, enabled) {
      await call('PUT', `/v1.0/homes/${homeId}/automations/${automationId}/actions/${enabled ? 'enable' : 'disable'}`);
      await loadCache();
      const item = cache.automations.find((automation) => automation.id === automationId);
      if (item) { item.enabled = enabled; await saveCache(); }
      return { ok: true };
    },
  };
}

/** Sincronização completa: aparelhos + cenas importadas do app na tela Automação. */
export async function syncSmartLife(env, tuya, reason = 'manual') {
  const before = await tuya.cached();
  const beforeNames = new Map((before.devices ?? []).map((device) => [device.id, device.name]));
  const cache = await tuya.sync();
  const devicesAdded = cache.devices.filter((device) => !beforeNames.has(device.id)).length;
  const devicesRemoved = [...beforeNames.keys()].filter((id) => !cache.devices.some((device) => device.id === id)).length;
  const devicesRenamed = cache.devices.filter((device) => beforeNames.has(device.id) && beforeNames.get(device.id) !== device.name).length;
  let scenesAdded = 0, scenesRenamed = 0, scenesRemoved = 0;
  try {
    const file = await getJson(env, 'scenes', { scenes: [], commands: [] });
    file.scenes = file.scenes ?? [];
    const tuyaIdOf = (scene) => (scene.actions?.length === 1 && scene.actions[0].type === 'tuyaScene') ? String(scene.actions[0].text ?? '').split('|')[1] : null;
    const kept = file.scenes.filter((scene) => {
      const id = tuyaIdOf(scene);
      if (id && !cache.scenes.some((item) => item.id === id)) { scenesRemoved++; return false; }
      return true;
    });
    for (const item of cache.scenes) {
      const text = `${item.homeId}|${item.id}|${item.name}`;
      const existing = kept.find((scene) => (scene.actions ?? []).some((action) => action.type === 'tuyaScene' && String(action.text ?? '').split('|')[1] === item.id));
      if (existing) {
        const oldName = String(existing.actions.find((action) => action.type === 'tuyaScene').text ?? '').split('|')[2] ?? '';
        if (oldName !== item.name) {
          for (const action of existing.actions) if (action.type === 'tuyaScene' && String(action.text).split('|')[1] === item.id) action.text = text;
          if (tuyaIdOf(existing) && existing.name.trim() === oldName.trim()) existing.name = item.name.trim().slice(0, 30);
          scenesRenamed++;
        }
      } else {
        kept.push({ id: Math.random().toString(36).slice(2, 10), name: item.name.trim().slice(0, 30), icon: 'flash-outline', phrases: [], actions: [{ type: 'tuyaScene', text }], confirm: false, showButton: false });
        scenesAdded++;
      }
    }
    if (scenesAdded || scenesRenamed || scenesRemoved) await putJson(env, 'scenes', { ...file, scenes: kept, savedAt: Date.now() });
  } catch { /* cenas ficam como estão */ }
  const result = { at: Date.now(), reason, devices: cache.devices.length, devicesAdded, devicesRemoved, devicesRenamed, scenes: cache.scenes.length, scenesAdded, scenesRenamed, scenesRemoved };
  await tuya.noteSync(result);
  return result;
}
