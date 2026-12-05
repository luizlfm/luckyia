/**
 * Smart Life / Tuya pela API oficial (Tuya IoT Platform → projeto Cloud com a conta do app vinculada).
 * - Access ID e Access Secret ficam em %APPDATA%\AURON\tuya.json; o segredo é cifrado com DPAPI.
 * - Importa aparelhos (com cômodo), cenas "toque para executar" e automações do app.
 * - Liga/desliga aparelhos e executa cenas.
 */
import { createHash, createHmac, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export const REGIONS = {
  us: { label: 'América (inclui Brasil)', url: 'https://openapi.tuyaus.com' },
  eu: { label: 'Europa', url: 'https://openapi.tuyaeu.com' },
  cn: { label: 'China', url: 'https://openapi.tuyacn.com' },
  in: { label: 'Índia', url: 'https://openapi.tuyain.com' },
  ue: { label: 'América (Leste)', url: 'https://openapi-ueaz.tuyaus.com' },
  we: { label: 'Europa (Oeste)', url: 'https://openapi-weaz.tuyaeu.com' },
};

const SWITCH_CODES = ['switch_1', 'switch', 'switch_led', 'led_switch', 'switch_on', 'power'];

export function createTuya({ configDir, protectSecret, unprotectSecret }) {
  const file = path.join(configDir, 'tuya.json');
  let token = null; // { value, expires, uid }
  let cache = { devices: [], homes: [], scenes: [], automations: [], syncedAt: 0 };
  try { if (existsSync(path.join(configDir, 'tuya-cache.json'))) cache = JSON.parse(readFileSync(path.join(configDir, 'tuya-cache.json'), 'utf8')); } catch { /* sem cache */ }

  function readConfig() {
    try { return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null; } catch { return null; }
  }

  function credentials() {
    const config = readConfig();
    if (!config?.accessId || !config.secret) throw new Error('Smart Life não está conectado.');
    return { accessId: config.accessId, secret: unprotectSecret(config.secret), base: (REGIONS[config.region] ?? REGIONS.us).url };
  }

  async function call(method, urlPath, body, { auth = true, creds, retried = false } = {}) {
    const { accessId, secret, base } = creds ?? credentials();
    if (auth && (!token || token.expires < Date.now() + 60000)) await refreshToken({ accessId, secret, base });
    const t = String(Date.now());
    const nonce = randomUUID();
    const payload = body ? JSON.stringify(body) : '';
    // Assinatura Tuya: método \n sha256(corpo) \n (headers assinados) \n caminho?query
    const [pathOnly, query = ''] = urlPath.split('?');
    const sortedQuery = query ? query.split('&').sort().join('&') : '';
    const stringToSign = [method, createHash('sha256').update(payload).digest('hex'), '', sortedQuery ? `${pathOnly}?${sortedQuery}` : pathOnly].join('\n');
    const accessToken = auth ? token.value : '';
    const sign = createHmac('sha256', secret).update(accessId + accessToken + t + nonce + stringToSign).digest('hex').toUpperCase();
    const headers = { client_id: accessId, sign, t, nonce, sign_method: 'HMAC-SHA256', 'Content-Type': 'application/json' };
    if (accessToken) headers.access_token = accessToken;
    const response = await fetch(base + urlPath, { method, headers, body: payload || undefined, signal: AbortSignal.timeout(12000) });
    const data = await response.json().catch(() => ({}));
    if (!data.success) {
      const message = data.msg || `HTTP ${response.status}`;
      // Token expirado/invalidado: renova uma vez.
      if (auth && !retried && /token/i.test(message)) { token = null; return call(method, urlPath, body, { auth, creds, retried: true }); }
      throw new Error(explain(data.code, message));
    }
    return data.result;
  }

  function explain(code, message) {
    if (code === 1004 || /sign invalid/i.test(message)) return 'Access ID ou Access Secret incorretos.';
    if (code === 1010 || /token invalid/i.test(message)) return 'Acesso expirado; tente de novo.';
    if (code === 1106 || /permission deny/i.test(message)) return 'Sem permissão: no projeto Tuya, assine as APIs “IoT Core” e “Smart Home Basic Service” e vincule a conta do app Smart Life.';
    if (code === 2009 || /clientid is invalid|data center/i.test(message)) return 'Access ID não encontrado nessa região. Confira o Access ID e escolha o mesmo data center do projeto na Tuya (no Brasil, normalmente “América”).';
    if (code === 28841105 || /no permissions/i.test(message)) return 'Esse recurso não está liberado no seu projeto Tuya.';
    return `Tuya: ${message}`;
  }

  async function refreshToken(creds) {
    const result = await call('GET', '/v1.0/token?grant_type=1', null, { auth: false, creds });
    token = { value: result.access_token, expires: Date.now() + (result.expire_time ?? 7200) * 1000, uid: result.uid };
  }

  function switchCode(status = []) {
    return SWITCH_CODES.find((code) => status.some((item) => item.code === code))
      ?? status.find((item) => typeof item.value === 'boolean' && /^switch/.test(item.code))?.code ?? null;
  }

  function saveCache() {
    try { mkdirSync(configDir, { recursive: true }); writeFileSync(path.join(configDir, 'tuya-cache.json'), JSON.stringify(cache, null, 2)); } catch { /* */ }
  }

  return {
    regions: () => Object.entries(REGIONS).map(([id, region]) => ({ id, label: region.label })),

    status() {
      const config = readConfig();
      return {
        configured: !!config?.accessId,
        accessId: config?.accessId ? `${config.accessId.slice(0, 4)}…${config.accessId.slice(-3)}` : '',
        region: config?.region ?? 'us',
        syncedAt: cache.syncedAt,
        devices: cache.devices.length, scenes: cache.scenes.length,
        canRestore: !config?.accessId && existsSync(file + '.guardado'),
        autoSync: config?.autoSync !== false,
        lastSyncResult: cache.lastSyncResult ?? null,
      };
    },

    /** Liga/desliga a sincronização automática (a cada 5 min). */
    setAutoSync(enabled) {
      const config = readConfig();
      if (!config) throw new Error('Smart Life não está conectado.');
      writeFileSync(file, JSON.stringify({ ...config, autoSync: enabled === true }, null, 2));
      return { autoSync: enabled === true };
    },

    /** Guarda o resumo da última sincronização (para a tela mostrar o que mudou). */
    noteSync(result) {
      cache.lastSyncResult = result;
      saveCache();
    },

    /** Salva e testa as chaves (pede um token). */
    async configure({ accessId, accessSecret, region }) {
      const id = String(accessId || '').trim();
      const secret = String(accessSecret || '').trim();
      if (!/^[a-z0-9]{10,40}$/i.test(id) || !/^[a-z0-9]{16,64}$/i.test(secret)) throw new Error('Confira o Access ID e o Access Secret (copie do projeto na Tuya IoT Platform).');
      const regionId = REGIONS[region] ? region : 'us';
      const creds = { accessId: id, secret, base: REGIONS[regionId].url };
      token = null;
      await refreshToken(creds);
      mkdirSync(configDir, { recursive: true });
      writeFileSync(file, JSON.stringify({ accessId: id, secret: protectSecret(secret), region: regionId, savedAt: Date.now() }, null, 2));
      return { ok: true };
    },

    /** Desconecta, mas GUARDA as chaves (tuya.json.guardado) para reconectar em 1 clique. */
    disconnect() {
      token = null;
      if (existsSync(file)) { rmSync(file + '.guardado', { force: true }); renameSync(file, file + '.guardado'); }
      cache = { devices: [], homes: [], scenes: [], automations: [], syncedAt: 0 };
      rmSync(path.join(configDir, 'tuya-cache.json'), { force: true });
    },

    /** Exclui as chaves deste PC (as ativas e as guardadas) e a lista sincronizada. */
    forget() {
      token = null;
      rmSync(file, { force: true });
      rmSync(file + '.guardado', { force: true });
      cache = { devices: [], homes: [], scenes: [], automations: [], syncedAt: 0 };
      rmSync(path.join(configDir, 'tuya-cache.json'), { force: true });
    },

    /** Volta a usar as chaves guardadas e testa o acesso. */
    async restore() {
      if (!existsSync(file + '.guardado')) throw new Error('Não há chaves guardadas. Cole o Access ID e o Access Secret.');
      renameSync(file + '.guardado', file);
      token = null;
      try { credentials(); await refreshToken(credentials()); } catch (error) { renameSync(file, file + '.guardado'); throw error; }
      return { ok: true };
    },

    cached: () => cache,

    /** Busca aparelhos, casas, cômodos, cenas e automações do app. */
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
        homes, scenes, automations, syncedAt: Date.now(),
      };
      saveCache();
      return cache;
    },

    /** Atualiza o estado de todos os aparelhos (sem buscar a lista de novo). */
    async refresh() {
      if (!cache.devices.length) return cache;
      for (let i = 0; i < cache.devices.length; i += 20) {
        const ids = cache.devices.slice(i, i + 20).map((device) => device.id).join(',');
        const list = await call('GET', `/v1.0/iot-03/devices/status?device_ids=${ids}`).catch(() => []);
        for (const entry of list ?? []) {
          const device = cache.devices.find((item) => item.id === entry.id);
          if (!device) continue;
          device.status = (entry.status ?? []).map((item) => ({ code: item.code, value: item.value }));
          const code = device.switchCode;
          if (code) device.on = device.status.find((item) => item.code === code)?.value === true;
        }
      }
      cache.refreshedAt = Date.now();
      saveCache();
      return cache;
    },

    /** Liga/desliga (value true/false) ou alterna (value 'toggle'). */
    async command(id, value, code) {
      let device = cache.devices.find((item) => item.id === id);
      const statusList = await call('GET', `/v1.0/iot-03/devices/${id}/status`).catch(() => null);
      const useCode = code || switchCode(statusList ?? []) || device?.switchCode;
      if (!useCode) throw new Error('Esse aparelho não tem liga/desliga.');
      let target = value;
      if (value === 'toggle') target = !(statusList?.find((item) => item.code === useCode)?.value === true);
      await call('POST', `/v1.0/iot-03/devices/${id}/commands`, { commands: [{ code: useCode, value: target }] });
      if (device) {
        device.status = (device.status ?? []).filter((item) => item.code !== useCode).concat({ code: useCode, value: target });
        if (useCode === device.switchCode) device.on = target === true;
        saveCache();
      }
      return { id, code: useCode, on: typeof target === 'boolean' ? target : null, value: target };
    },

    async commandMany(id, commands) {
      await call('POST', `/v1.0/iot-03/devices/${id}/commands`, { commands });
      const device = cache.devices.find((item) => item.id === id);
      if (device) {
        for (const command of commands) {
          device.status = (device.status ?? []).filter((item) => item.code !== command.code).concat({ code: command.code, value: command.value });
          if (command.code === device.switchCode) device.on = command.value === true;
        }
        saveCache();
      }
      return { id, status: device?.status ?? [] };
    },

    async runScene(homeId, sceneId) {
      await call('POST', `/v1.0/homes/${homeId}/scenes/${sceneId}/trigger`);
      return { ok: true };
    },

    async setAutomation(homeId, automationId, enabled) {
      await call('PUT', `/v1.0/homes/${homeId}/automations/${automationId}/actions/${enabled ? 'enable' : 'disable'}`);
      const item = cache.automations.find((automation) => automation.id === automationId);
      if (item) { item.enabled = enabled; saveCache(); }
      return { ok: true };
    },
  };
}
