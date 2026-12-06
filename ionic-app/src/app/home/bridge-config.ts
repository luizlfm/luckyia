export const ADDRESS_KEY = 'lucky.computerAddress';
export const DEFAULT_ADDRESS = '192.168.1.75';
export const BRIDGE_PORT = 8765;

export function addressForHost(hostname: string, storedAddress: string | null): string {
  if (hostname && !['localhost', '127.0.0.1', '::1', '[::1]'].includes(hostname)) {
    return hostname;
  }
  // Aberto no próprio PC (localhost): as pontes estão aqui mesmo. Não usa IP guardado,
  // que muda quando o roteador reinicia (era isso que deixava tudo "offline").
  if (hostname) return '127.0.0.1';
  return storedAddress || DEFAULT_ADDRESS;
}

export function savedAddress(): string {
  try {
    const hostname = window.location.hostname;
    let storedAddress: string | null = null;
    try {
      storedAddress = localStorage.getItem(ADDRESS_KEY);
    } catch {}
    const address = addressForHost(hostname, storedAddress);
    if (address === hostname) {
      try {
        localStorage.setItem(ADDRESS_KEY, address);
      } catch {}
    }
    return address;
  } catch {
    return DEFAULT_ADDRESS;
  }
}

/** Endereço público do LUCKY (ex.: túnel https). Vazio = rede de casa. */
export const SERVER_KEY = 'lucky.server';

export function savedServer(): string {
  try { return (localStorage.getItem(SERVER_KEY) || '').trim().replace(/\/+$/, ''); } catch { return ''; }
}

export function saveServer(url: string): void {
  const clean = url.trim().replace(/\/+$/, '');
  try { clean ? localStorage.setItem(SERVER_KEY, clean) : localStorage.removeItem(SERVER_KEY); } catch { /* sem armazenamento */ }
}

/** Servidor do LUCKY na nuvem (Cloudflare Worker): funciona com o PC desligado. */
export const CLOUD_API = 'https://lucky-api.placarproapp.workers.dev';

/** Modo nuvem é o padrão. Para testar com a ponte do PC: localStorage 'lucky.mode' = 'pc'. */
export const CLOUD: boolean = (() => {
  try { return localStorage.getItem('lucky.mode') !== 'pc'; } catch { return true; }
})();

/** Servidor principal (login, Smart Life, IA, cenas, câmeras). */
export function luckyBase(): string {
  if (CLOUD) return CLOUD_API;
  return savedServer() || `http://${savedAddress()}:8766`;
}

/** Ponte do Arduino: no PC é a ponte USB; na nuvem é o servidor do LUCKY (placa com Ethernet Shield). */
export function arduinoBase(address = savedAddress()): string {
  if (CLOUD) return `${CLOUD_API}/arduino`;
  const server = savedServer();
  return server ? `${server}/arduino` : `http://${address}:${BRIDGE_PORT}`;
}

/** Arduino disponível? Na nuvem ele fala pela placa de rede (Ethernet Shield); as consultas são agrupadas (arduino-cloud.interceptor). */
export const ARDUINO_ENABLED = true;

/** Só no modo PC aberto por https sem túnel salvo é que o endereço precisa ser digitado. */
export function needsServer(): boolean {
  if (CLOUD) return false;
  try { return window.location.protocol === 'https:' && !savedServer(); } catch { return false; }
}

/**
 * Celular das câmeras: o celular antigo perto do DVR roda a ponte só de câmeras (porta 8767).
 * De fora de casa o app chega nele pelo Tailscale (IP 100.x ou nome .ts.net). Vazio = câmeras pela nuvem/PC.
 */
export const CAMERA_BRIDGE_KEY = 'lucky.cameraBridge';
export const PHONE_BRIDGE_PORT = 8767;

/** Endereço como foi digitado (ex.: 100.101.102.103). */
export function cameraBridgeAddress(): string {
  try { return (localStorage.getItem(CAMERA_BRIDGE_KEY) || '').trim(); } catch { return ''; }
}

/** Só aceita IP ou nome de rede (com porta opcional); devolve o endereço limpo ou '' se inválido. */
export function cleanCameraBridge(value: string): string {
  const text = value.trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '').toLowerCase();
  return /^[a-z0-9.-]+(:\d{1,5})?$/.test(text) ? text : '';
}

export function saveCameraBridge(value: string): void {
  const clean = cleanCameraBridge(value);
  try { clean ? localStorage.setItem(CAMERA_BRIDGE_KEY, clean) : localStorage.removeItem(CAMERA_BRIDGE_KEY); } catch { /* sem armazenamento */ }
}

/** URL da ponte do celular ('' quando não configurada). */
export function cameraBridge(): string {
  const address = cleanCameraBridge(cameraBridgeAddress());
  if (!address) return '';
  return `http://${address.includes(':') ? address : `${address}:${PHONE_BRIDGE_PORT}`}`;
}

/** De onde vem o vídeo das câmeras: celular das câmeras, se configurado; senão o servidor principal. */
export function cameraBase(): string {
  return cameraBridge() || luckyBase();
}

/**
 * Ponte do PC (porta 8766) direto, sem passar pela nuvem: Monitor PC e Notícias.
 * No próprio computador é 127.0.0.1; pelo celular no Wi-Fi é o IP do PC.
 */
export function pcBridge(): string {
  // site na nuvem (https, de qualquer lugar): a nuvem repassa ao túnel da ponte do PC
  try {
    if (CLOUD && window.location.protocol === 'https:' && !['localhost', '127.0.0.1'].includes(window.location.hostname)) return CLOUD_API;
  } catch { /* ok */ }
  return `http://${savedAddress()}:8766`;
}
