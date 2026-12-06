/**
 * Controle local (direto pela rede de casa, sem nuvem) dos dispositivos cadastrados:
 * - tasmota : /cm?cmnd=Power[n] ON|OFF|TOGGLE
 * - shelly  : Gen1 /relay/<n>?turn=on|off|toggle  ·  Gen2/Plus /rpc/Switch.Set|Toggle
 * - wled    : /json/state {"on": true|false|"t"}
 * - esphome : /switch/<id>/turn_on|turn_off|toggle (componente web_server)
 * - http    : endereços que você informa (ligar / desligar / estado)
 * Só fala com endereços da rede local (192.168.x, 10.x, 172.16–31.x, nomes .local).
 */

export const PLATFORMS = ['none', 'tasmota', 'shelly', 'wled', 'esphome', 'http'];

export function isLocalHost(host) {
  const h = String(host || '').trim().toLowerCase();
  if (/^[a-z0-9-]+(\.local)?$/.test(h) && !h.includes('.')) return true; // nome na rede (ex.: "esp-garagem")
  if (/\.local$/.test(h)) return true;
  const parts = h.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false;
  const [a, b] = parts;
  return a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31) || a === 127;
}

function base(device) {
  const port = Number(device.port) || 80;
  return `http://${device.address}${port === 80 ? '' : `:${port}`}`;
}

async function get(url, init = {}) {
  const response = await fetch(url, { signal: AbortSignal.timeout(4000), redirect: 'manual', ...init });
  const text = await response.text();
  if (!response.ok) throw new Error(`O aparelho respondeu ${response.status}`);
  try { return JSON.parse(text); } catch { return text; }
}

/** Endereço informado pela pessoa (modo "http"): só http:// na rede local. */
function checkedUrl(url) {
  let parsed;
  try { parsed = new URL(String(url || '').trim()); } catch { throw new Error('Endereço do comando inválido'); }
  if (parsed.protocol !== 'http:') throw new Error('Use um endereço http:// do aparelho');
  if (!isLocalHost(parsed.hostname)) throw new Error('Por segurança, só endereços da rede de casa');
  return parsed.toString();
}

function onFrom(value) {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value !== 0;
  const text = String(value ?? '').trim().toLowerCase();
  if (/^(on|1|true|ligado|aberto)$/.test(text)) return true;
  if (/^(off|0|false|desligado|fechado)$/.test(text)) return false;
  return null;
}

/** Lê se está ligado (true/false) ou null se não der para saber. */
export async function readPower(device) {
  const channel = Number(device.channel) || 0;
  switch (device.platform) {
    case 'tasmota': {
      const data = await get(`${base(device)}/cm?cmnd=Power${channel ? channel + 1 : ''}`);
      return onFrom(data?.[`POWER${channel ? channel + 1 : ''}`] ?? data?.POWER ?? data?.POWER1);
    }
    case 'shelly': {
      try {
        const data = await get(`${base(device)}/rpc/Switch.GetStatus?id=${channel}`);
        if (typeof data?.output === 'boolean') return data.output;
      } catch { /* Gen1 */ }
      const data = await get(`${base(device)}/relay/${channel}`);
      return onFrom(data?.ison);
    }
    case 'wled': {
      const data = await get(`${base(device)}/json/state`);
      return onFrom(data?.on);
    }
    case 'esphome': {
      if (!device.switchId) return null;
      const data = await get(`${base(device)}/switch/${encodeURIComponent(device.switchId)}`);
      return onFrom(data?.state ?? data?.value);
    }
    case 'http': {
      if (!device.statusUrl) return null;
      const data = await get(checkedUrl(device.statusUrl));
      if (typeof data === 'object' && data) return onFrom(data.on ?? data.state ?? data.power ?? data.POWER ?? data.ison ?? data.output);
      return onFrom(String(data).replace(/<[^>]+>/g, ' ').match(/\b(on|off|ligado|desligado)\b/i)?.[1]);
    }
    default:
      return null;
  }
}

/** action: 'on' | 'off' | 'toggle'. Devolve o estado depois (quando dá para ler). */
export async function setPower(device, action) {
  if (!isLocalHost(device.address) && device.platform !== 'http') throw new Error('Endereço fora da rede de casa');
  const channel = Number(device.channel) || 0;
  const want = action === 'toggle' ? 'toggle' : action === 'off' ? 'off' : 'on';
  switch (device.platform) {
    case 'tasmota': {
      const verb = want === 'toggle' ? 'TOGGLE' : want.toUpperCase();
      await get(`${base(device)}/cm?cmnd=Power${channel ? channel + 1 : ''}%20${verb}`);
      break;
    }
    case 'shelly': {
      try {
        const rpc = want === 'toggle' ? `Switch.Toggle?id=${channel}` : `Switch.Set?id=${channel}&on=${want === 'on'}`;
        await get(`${base(device)}/rpc/${rpc}`);
      } catch {
        await get(`${base(device)}/relay/${channel}?turn=${want}`);
      }
      break;
    }
    case 'wled':
      await get(`${base(device)}/json/state`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ on: want === 'toggle' ? 't' : want === 'on' }) });
      break;
    case 'esphome': {
      if (!device.switchId) throw new Error('Informe o ID do switch do ESPHome');
      const verb = want === 'toggle' ? 'toggle' : want === 'on' ? 'turn_on' : 'turn_off';
      await get(`${base(device)}/switch/${encodeURIComponent(device.switchId)}/${verb}`, { method: 'POST' });
      break;
    }
    case 'http': {
      let target = want;
      if (want === 'toggle') {
        const current = await readPower(device).catch(() => null);
        target = current === true ? 'off' : 'on';
      }
      const url = target === 'on' ? device.onUrl : device.offUrl;
      if (!url) throw new Error(`Informe o endereço para ${target === 'on' ? 'ligar' : 'desligar'}`);
      await get(checkedUrl(url));
      break;
    }
    default:
      throw new Error('Esse dispositivo não tem controle configurado');
  }
  const on = await readPower(device).catch(() => null);
  return { on: on ?? (want === 'toggle' ? null : want === 'on') };
}

/** Comando extra do modo http (botões personalizados). */
export async function runCustom(device, index) {
  const command = (device.commands ?? [])[Number(index)];
  if (!command?.url) throw new Error('Comando não encontrado');
  await get(checkedUrl(command.url));
  return { ok: true, label: command.label };
}
