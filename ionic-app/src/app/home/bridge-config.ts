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
