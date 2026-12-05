// Informações do sistema para a tela Configurações: PC, rede/Wi-Fi, internet
// e os aparelhos (PC, celular, tablet) que estão usando o LUCKY agora.
import { execFile } from 'node:child_process';
import os from 'node:os';

function run(file, args, timeout = 6000) {
  return new Promise((resolve) => {
    execFile(file, args, { timeout, windowsHide: true, encoding: 'utf8' }, (error, stdout) => resolve(error ? '' : String(stdout)));
  });
}

/** Lê "Campo : valor" do netsh (em português ou inglês). */
function field(text, ...names) {
  for (const name of names) {
    const match = new RegExp(`^\\s*${name}\\s*:\\s*(.+)$`, 'im').exec(text);
    if (match) return match[1].trim();
  }
  return '';
}

export function deviceFromAgent(agent = '') {
  const ua = String(agent);
  const kind = /iPad|Tablet|SM-T|Tab\b/i.test(ua) ? 'tablet'
    : /Android|iPhone|Mobile/i.test(ua) ? 'celular'
      : /Windows|Macintosh|Linux|CrOS/i.test(ua) ? 'computador' : 'outro';
  const system = /Windows/i.test(ua) ? 'Windows' : /Android/i.test(ua) ? 'Android' : /iPhone|iPad|iOS/i.test(ua) ? 'iPhone/iPad'
    : /Macintosh/i.test(ua) ? 'Mac' : /CrOS/i.test(ua) ? 'Chromebook' : /Linux/i.test(ua) ? 'Linux' : '';
  const browser = /Edg\//.test(ua) ? 'Edge' : /OPR\//.test(ua) ? 'Opera' : /SamsungBrowser/.test(ua) ? 'Samsung Internet'
    : /Chrome\//.test(ua) ? 'Chrome' : /Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : /Capacitor|wv\)/.test(ua) ? 'App LUCKY' : '';
  const model = /Android [\d.]+; ([^;)]+)/.exec(ua)?.[1]?.replace(/ Build.*$/, '').trim() || '';
  return { kind, system, browser, model: model && model !== 'K' ? model : '' };
}

export function createSystem({ probes }) {
  /** Aparelhos que fizeram pedidos à ponte recentemente. */
  const clients = new Map();
  let cache = { at: 0, value: null };

  const ownAddresses = () => Object.values(os.networkInterfaces()).flat().filter(Boolean).map((item) => item.address);

  return {
    /** Chamado a cada pedido: guarda quem está usando o LUCKY. */
    seen(request) {
      const raw = String(request.socket?.remoteAddress || '').replace(/^::ffff:/, '');
      const agent = String(request.headers['user-agent'] || '');
      if (!raw || !agent || /node|curl|powershell/i.test(agent)) return;
      const key = `${raw}|${agent}`;
      const previous = clients.get(key);
      clients.set(key, { ip: raw, agent, firstAt: previous?.firstAt ?? Date.now(), lastAt: Date.now() });
      if (clients.size > 60) clients.delete(clients.keys().next().value);
    },

    clients() {
      const own = new Set(['127.0.0.1', '::1', ...ownAddresses()]);
      return [...clients.values()]
        .filter((client) => Date.now() - client.lastAt < 5 * 60000)
        .sort((a, b) => b.lastAt - a.lastAt)
        .map((client) => ({
          ip: client.ip,
          thisPc: own.has(client.ip),
          ...deviceFromAgent(client.agent),
          lastAt: client.lastAt,
          firstAt: client.firstAt,
          active: Date.now() - client.lastAt < 30000,
        }));
    },

    async info(force = false) {
      if (!force && cache.value && Date.now() - cache.at < 15000) return cache.value;
      const windows = process.platform === 'win32';
      const [wlan, route] = windows ? await Promise.all([
        run('netsh', ['wlan', 'show', 'interfaces']),
        run('powershell', ['-NoProfile', '-Command', "$c = Get-NetIPConfiguration | Where-Object { $_.IPv4DefaultGateway } | Select-Object -First 1; if ($c) { '{0}|{1}|{2}|{3}' -f $c.InterfaceAlias, $c.IPv4Address.IPAddress, $c.IPv4DefaultGateway.NextHop, $c.NetProfile.Name }"]),
      ]) : ['', ''];
      const [alias = '', ip = '', gateway = '', profile = ''] = route.trim().split('|');
      const wifiState = field(wlan, 'Estado', 'State');
      const wifiConnected = /conectado|connected/i.test(wifiState) && !/desconectado|disconnected/i.test(wifiState);
      const usingWifi = wifiConnected && (/wi-?fi|wireless|wlan/i.test(alias) || !alias);
      const signal = Number((field(wlan, 'Sinal', 'Signal').match(/\d+/) || [])[0]) || null;

      let internet = { online: false, ms: null };
      const started = Date.now();
      try {
        const response = await fetch('https://www.gstatic.com/generate_204', { signal: AbortSignal.timeout(3500) });
        internet = { online: response.status === 204 || response.ok, ms: Date.now() - started };
      } catch { /* sem internet */ }

      const services = await probes();
      const value = {
        pc: {
          name: os.hostname(),
          system: `${os.type() === 'Windows_NT' ? 'Windows' : os.type()} ${os.release()}`,
          cpu: os.cpus()[0]?.model?.trim() || '',
          cores: os.cpus().length,
          memoryGb: Math.round(os.totalmem() / 1073741824),
          freeGb: Math.round((os.freemem() / 1073741824) * 10) / 10,
          uptimeHours: Math.round(os.uptime() / 360) / 10,
        },
        network: {
          type: usingWifi ? 'wifi' : alias ? 'cabo' : 'desconhecido',
          adapter: alias,
          ip,
          gateway,
          name: usingWifi ? field(wlan, 'SSID') || profile : profile,
          signal: usingWifi ? signal : null,
          band: usingWifi ? field(wlan, 'Banda', 'Band') : '',
          channel: usingWifi ? field(wlan, 'Canal', 'Channel') : '',
          radio: usingWifi ? field(wlan, 'Tipo de rádio', 'Radio type') : '',
          speed: usingWifi ? field(wlan, 'Taxa de recebimento \\(Mbps\\)', 'Receive rate \\(Mbps\\)') : '',
          wifiAvailable: Boolean(wlan.trim()),
          wifiConnected,
          wifiName: wifiConnected ? field(wlan, 'SSID') : '',
        },
        internet,
        services,
        at: Date.now(),
      };
      cache = { at: Date.now(), value };
      return value;
    },
  };
}
