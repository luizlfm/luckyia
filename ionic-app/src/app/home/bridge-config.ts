export const ADDRESS_KEY = 'auron.computerAddress';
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

/** Ponte do Arduino (só existe com o PC; na nuvem não há Arduino). */
export function arduinoBase(address = savedAddress()): string {
  if (CLOUD) return `${CLOUD_API}/arduino`;
  const server = savedServer();
  return server ? `${server}/arduino` : `http://${address}:${BRIDGE_PORT}`;
}

/** Arduino disponível? (Na nuvem não: as consultas a cada segundo ficam desligadas.) */
export const ARDUINO_ENABLED = !CLOUD;

/** Só no modo PC aberto por https sem túnel salvo é que o endereço precisa ser digitado. */
export function needsServer(): boolean {
  if (CLOUD) return false;
  try { return window.location.protocol === 'https:' && !savedServer(); } catch { return false; }
}
