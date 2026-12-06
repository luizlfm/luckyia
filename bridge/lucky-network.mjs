/**
 * Procura aparelhos na rede de casa (só na rede local, nada sai para a internet):
 * - varre a sub-rede /24 de cada placa de rede (portas 80, 8080, 554, 6668, 1883);
 * - lê a tabela ARP do Windows para pegar o MAC e adivinhar o fabricante;
 * - identifica pelo HTTP: Tasmota, ESPHome, Shelly, WLED, câmeras/DVR, roteador;
 * - escuta os anúncios UDP dos aparelhos Tuya / Smart Life (portas 6666/6667).
 */
import { spawnSync } from 'node:child_process';
import { createDecipheriv, createHash } from 'node:crypto';
import { createSocket } from 'node:dgram';
import { Socket } from 'node:net';
import { networkInterfaces } from 'node:os';

const PORTS = [80, 8080, 554, 6668, 1883];

/** Prefixos de MAC conhecidos (fabricante → tipo provável). */
const ESPRESSIF = ['24:0A:C4', '24:6F:28', '30:AE:A4', '3C:71:BF', '84:CC:A8', '8C:AA:B5', 'A4:CF:12', 'BC:DD:C2', 'C4:4F:33', 'CC:50:E3', 'DC:4F:22', 'EC:FA:BC', '2C:F4:32', '48:3F:DA', '50:02:91', '68:C6:3A', '98:F4:AB', 'A0:20:A6', 'B4:E6:2D', 'C8:2B:96', 'D8:BF:C0', 'E8:DB:84', '5C:CF:7F', '18:FE:34', '60:01:94', '80:7D:3A', '4C:11:AE', '7C:9E:BD', '94:B9:7E', '08:3A:F2', '34:94:54', '40:F5:20', '58:BF:25', '78:21:84', '84:F3:EB', '90:97:D5', 'A8:48:FA', 'C4:5B:BE', 'E0:98:06', '10:52:1C', '3C:61:05', '44:17:93', '70:03:9F', '8C:4B:14', '9C:9C:1F', 'B8:D6:1A', 'C0:49:EF', 'CC:DB:A7', 'E8:68:E7', 'F4:CF:A2', '24:62:AB', '24:A1:60', '30:83:98', '48:E7:29', '54:43:B2', '64:B7:08', '78:E3:6D', '7C:DF:A1', '94:3C:C6', 'A8:03:2A', 'B0:A7:32', 'C8:C9:A3', 'D4:8A:FC', 'E0:5A:1B', 'EC:62:60', 'F0:08:D1', 'FC:F5:C4'];
const TUYA = ['D8:1F:12', '10:D5:61', '50:8A:06', '68:57:2D', '18:69:D8', '84:E3:42', '7C:F6:66', 'A0:92:08', 'CC:8C:BF', 'FC:67:1F', '38:1F:8D', '1C:90:FF', '70:89:76', '2C:F4:32', 'C4:82:E1', 'D4:A6:51', '60:55:F9'];
const CAMERA_VENDORS = [['Intelbras', ['00:1A:3F', 'BC:32:5F', '84:E0:F4']], ['Hikvision', ['44:19:B6', 'C0:56:E3', 'BC:AD:28', '4C:BD:8F']], ['Dahua', ['3C:EF:8C', '90:02:A9', 'E0:50:8B']]];

function vendorOf(mac) {
  if (!mac) return '';
  const prefix = mac.toUpperCase().slice(0, 8);
  if (TUYA.includes(prefix)) return 'Tuya';
  if (ESPRESSIF.includes(prefix)) return 'Espressif';
  for (const [name, list] of CAMERA_VENDORS) if (list.includes(prefix)) return name;
  return '';
}

/** Sub-redes locais (só placas reais: ignora VPN, máquinas virtuais e WSL). */
export function localSubnets() {
  const result = [];
  for (const [name, addresses] of Object.entries(networkInterfaces())) {
    if (/vethernet|virtualbox|vmware|wsl|hyper-v|tailscale|zerotier|loopback|bluetooth|docker/i.test(name)) continue;
    for (const address of addresses ?? []) {
      if (address.family !== 'IPv4' || address.internal) continue;
      const [a, b] = address.address.split('.').map(Number);
      const isPrivate = a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31);
      if (!isPrivate) continue;
      const prefix = address.address.split('.').slice(0, 3).join('.');
      if (!result.some((item) => item.prefix === prefix)) result.push({ name, address: address.address, prefix });
    }
  }
  return result;
}

export function tcpOpen(host, port, timeout = 1000) {
  return new Promise((resolve) => {
    const socket = new Socket();
    let done = false;
    const finish = (open) => { if (done) return; done = true; socket.destroy(); resolve(open); };
    socket.setTimeout(timeout);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
    socket.connect(port, host);
  });
}

/** Tabela ARP do Windows: IP → MAC (preenchida depois da varredura). */
function arpTable() {
  const map = new Map();
  try {
    const out = spawnSync('arp', ['-a'], { encoding: 'utf8', windowsHide: true, timeout: 8000 }).stdout || '';
    for (const line of out.split(/\r?\n/)) {
      const match = /^\s*(\d+\.\d+\.\d+\.\d+)\s+([0-9a-f]{2}(?:[-:][0-9a-f]{2}){5})\s+(\w+)/i.exec(line);
      if (match && !/^ff[-:]ff/i.test(match[2]) && !match[1].endsWith('.255')) map.set(match[1], match[2].replace(/-/g, ':').toUpperCase());
    }
  } catch { /* sem ARP */ }
  return map;
}

async function fetchText(url, timeout = 1500) {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(timeout), redirect: 'manual' });
    const text = (await response.text()).slice(0, 30000);
    return { status: response.status, server: response.headers.get('server') || '', text };
  } catch {
    return null;
  }
}

/** Descobre o que é pelo HTTP (porta 80/8080). */
async function fingerprint(ip, port, ports = []) {
  const base = `http://${ip}${port === 80 ? '' : `:${port}`}`;
  const page = await fetchText(`${base}/`);
  if (!page) return null;
  const title = (/<title>([^<]{1,80})<\/title>/i.exec(page.text)?.[1] ?? '').trim();
  const all = `${title} ${page.server} ${page.text.slice(0, 4000)}`;
  if (/tasmota/i.test(all)) {
    const status = await fetchText(`${base}/cm?cmnd=Status`);
    let name = '';
    try { name = JSON.parse(status?.text ?? '{}').Status?.DeviceName ?? ''; } catch { /* página */ }
    return { label: 'Tasmota', kind: 'esp8266', name: name || title.replace(/\s*-\s*main menu/i, '') || 'Tasmota' };
  }
  if (/esphome/i.test(all)) return { label: 'ESPHome', kind: 'esp32', name: title || 'ESPHome' };
  if (/wled/i.test(all)) return { label: 'WLED (fita de LED)', kind: 'esp32', name: title || 'WLED' };
  const shelly = await fetchText(`${base}/shelly`, 1000);
  if (shelly && /"(type|gen|app)"/.test(shelly.text)) {
    let info = {};
    try { info = JSON.parse(shelly.text); } catch { /* */ }
    return { label: `Shelly ${info.app || info.type || ''}`.trim(), kind: 'wifi', name: info.name || `Shelly ${info.app || info.type || ''}`.trim() };
  }
  if (ports.includes(554) || /intelbras|hikvision|dahua|nvr|dvr|ipcam|web ?service|web ?viewer|webcam|camera/i.test(all)) return { label: 'Câmera IP / DVR', kind: 'camera', name: title || 'Câmera IP' };
  if (/esp32|esp8266|nodemcu|wemos|arduino/i.test(all)) return { label: 'Placa ESP', kind: /esp32/i.test(all) ? 'esp32' : 'esp8266', name: title || 'Placa ESP' };
  if (/router|roteador|gateway|tp-?link|huawei|zte|nokia|fiberhome|intelbras|mercusys|d-?link|asus|netgear|login/i.test(all)) return { label: 'Roteador / painel web', kind: 'other', name: title || 'Roteador' };
  return { label: 'Aparelho com página web', kind: 'other', name: title || '' };
}

// ---------- Tuya: anúncios UDP (6666 texto, 6667 cifrado com chave pública conhecida) ----------
const TUYA_UDP_KEY = createHash('md5').update('yGAdlopoPVldABfn').digest();

function parseTuyaBroadcast(buffer) {
  const attempts = [buffer.subarray(20, buffer.length - 8), buffer.subarray(16, buffer.length - 8)];
  for (const payload of attempts) {
    const plain = payload.toString('utf8');
    const start = plain.indexOf('{');
    if (start >= 0) {
      try { return JSON.parse(plain.slice(start, plain.lastIndexOf('}') + 1)); } catch { /* tenta cifrado */ }
    }
    for (const body of [payload, payload.subarray(4)]) {
      try {
        const decipher = createDecipheriv('aes-128-ecb', TUYA_UDP_KEY, null);
        const text = Buffer.concat([decipher.update(body.subarray(0, body.length - (body.length % 16))), decipher.final()]).toString('utf8');
        const begin = text.indexOf('{');
        if (begin >= 0) return JSON.parse(text.slice(begin, text.lastIndexOf('}') + 1));
      } catch { /* outro formato */ }
    }
  }
  return null;
}

function listenTuya(ms) {
  return new Promise((resolve) => {
    const found = new Map();
    const sockets = [];
    for (const port of [6666, 6667]) {
      try {
        const socket = createSocket({ type: 'udp4', reuseAddr: true });
        socket.on('message', (message, remote) => {
          const info = parseTuyaBroadcast(message);
          const ip = info?.ip || remote.address;
          found.set(ip, { ip, gwId: info?.gwId || info?.devId || '', productKey: info?.productKey || '', version: info?.version || '' });
        });
        socket.on('error', () => undefined);
        socket.bind(port);
        sockets.push(socket);
      } catch { /* porta ocupada */ }
    }
    setTimeout(() => { sockets.forEach((socket) => { try { socket.close(); } catch { /* */ } }); resolve([...found.values()]); }, ms);
  });
}

let lastScan = null;

/** Visto na rede (busca ou anúncio Smart Life) nos últimos minutos? Devolve há quantos ms, ou null. */
/** Último IP visto para um MAC (para corrigir quando o roteador troca o IP). */
export function ipForMac(mac) {
  const wanted = String(mac || '').toUpperCase();
  if (!wanted) return null;
  let best = null;
  for (const [ip, entry] of seen) if (entry.device.mac === wanted && (!best || entry.at > best.at)) best = { ip, at: entry.at };
  return best?.ip ?? null;
}

export function seenRecently(ip, maxMs = 30 * 60000) {
  const entry = seen.get(String(ip));
  return entry && Date.now() - entry.at <= maxMs ? Date.now() - entry.at : null;
}
/** IP → último aparelho visto (memória de 30 min entre buscas). */
const seen = new Map();

/** Varre a rede e devolve os aparelhos encontrados (cache de 60 s). */
export async function scanNetwork({ fresh = false } = {}) {
  if (!fresh && lastScan && Date.now() - lastScan.at < 60000) return lastScan;
  const subnets = localSubnets();
  const own = new Set(subnets.map((subnet) => subnet.address));
  const tuyaPromise = listenTuya(7000);
  const targets = [];
  for (const subnet of subnets) for (let host = 1; host <= 254; host++) {
    const ip = `${subnet.prefix}.${host}`;
    if (!own.has(ip)) targets.push(ip);
  }
  const open = new Map();
  const jobs = targets.flatMap((ip) => PORTS.map((port) => ({ ip, port })));
  let index = 0;
  const worker = async () => {
    while (index < jobs.length) {
      const { ip, port } = jobs[index++];
      if (await tcpOpen(ip, port)) open.set(ip, [...(open.get(ip) ?? []), port]);
    }
  };
  await Promise.all(Array.from({ length: 200 }, worker));
  const tuya = await tuyaPromise;
  const arp = arpTable();
  const gateways = new Set(subnets.map((subnet) => `${subnet.prefix}.1`));

  const ips = new Set([...open.keys(), ...tuya.map((item) => item.ip)]);
  // Aparelhos sem porta aberta, mas com MAC de placa ESP/Tuya, também entram.
  for (const [ip, mac] of arp) if (vendorOf(mac) && subnets.some((subnet) => ip.startsWith(`${subnet.prefix}.`))) ips.add(ip);

  const devices = await Promise.all([...ips].map(async (ip) => {
    const ports = (open.get(ip) ?? []).sort((a, b) => a - b);
    const mac = arp.get(ip) || '';
    const vendor = vendorOf(mac);
    const tuyaInfo = tuya.find((item) => item.ip === ip);
    let info = null;
    const web = ports.find((port) => port === 80 || port === 8080);
    if (web) info = await fingerprint(ip, web, ports);
    if (tuyaInfo || ports.includes(6668) || vendor === 'Tuya') {
      info = { label: 'Tuya / Smart Life', kind: 'wifi', name: info?.name && info.label !== 'Aparelho com página web' ? info.name : 'Aparelho Smart Life' };
    } else if (!info && ports.includes(554)) {
      info = { label: 'Câmera IP / DVR', kind: 'camera', name: 'Câmera IP' };
    } else if (!info && vendor === 'Espressif') {
      info = { label: 'Placa ESP (Espressif)', kind: 'esp32', name: 'Placa ESP' };
    } else if (!info && ports.includes(1883)) {
      info = { label: 'Servidor MQTT', kind: 'other', name: 'MQTT' };
    }
    if (!info) info = { label: 'Aparelho na rede', kind: 'other', name: '' };
    if (gateways.has(ip) && info.kind === 'other') info = { ...info, label: 'Roteador', name: info.name || 'Roteador' };
    return {
      ip, mac, vendor, ports, label: info.label, kind: info.kind, name: (info.name || '').slice(0, 40),
      port: web ?? (ports.includes(554) ? 554 : ports[0] ?? 80),
      tuya: tuyaInfo ? { gwId: tuyaInfo.gwId, version: tuyaInfo.version } : undefined,
    };
  }));
  // Aparelhos Wi-Fi "dorminhocos" (tomadas Tuya) nem sempre respondem: soma o que foi visto nos últimos 30 min.
  const now = Date.now();
  for (const device of devices) seen.set(device.ip, { device, at: now });
  for (const [ip, entry] of seen) {
    if (now - entry.at > 30 * 60000) { seen.delete(ip); continue; }
    if (!devices.some((device) => device.ip === ip)) devices.push({ ...entry.device, lastSeen: entry.at });
  }
  const order = { wifi: 0, esp32: 1, esp8266: 1, camera: 2, other: 3 };
  devices.sort((a, b) => (order[a.kind] ?? 9) - (order[b.kind] ?? 9) || a.ip.localeCompare(b.ip, undefined, { numeric: true }));
  lastScan = { at: Date.now(), subnets: subnets.map((subnet) => `${subnet.prefix}.0/24`), devices };
  return lastScan;
}
