import os from 'node:os';

export interface NetworkAddress {
  name: string;
  ip: string;
  kind: 'lan' | 'tailscale' | 'other';
}

function classifyIPv4(ip: string): 'lan' | 'tailscale' | 'other' {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n))) return 'other';
  const [a, b] = parts;
  // Tailscale CGNAT range 100.64.0.0/10
  if (a === 100 && b >= 64 && b <= 127) return 'tailscale';
  // RFC1918 private LAN ranges
  if (a === 192 && b === 168) return 'lan';
  if (a === 10) return 'lan';
  if (a === 172 && b >= 16 && b <= 31) return 'lan';
  return 'other';
}

export function getReachableAddresses(): NetworkAddress[] {
  const interfaces = os.networkInterfaces();
  const list: NetworkAddress[] = [];

  for (const [name, entries] of Object.entries(interfaces)) {
    if (!entries) continue;
    for (const entry of entries) {
      if (entry.family !== 'IPv4' || entry.internal) continue;
      // Skip Docker/bridge virtual interfaces when possible unless nothing else exists
      list.push({
        name,
        ip: entry.address,
        kind: classifyIPv4(entry.address)
      });
    }
  }

  const score = (addr: NetworkAddress): number => {
    let s = addr.kind === 'lan' ? 0 : addr.kind === 'tailscale' ? 10 : 20;
    if (/^(docker|br-|veth|virbr|vboxnet)/i.test(addr.name)) s += 50;
    if (/^(wl|wlan|en|eth)/i.test(addr.name)) s -= 5;
    return s;
  };

  return list.sort((a, b) => score(a) - score(b));
}

export function buildPairingUrls(
  httpPort: number,
  httpsPort: number | null,
  token: string
): {
  primaryUrl: string;
  urls: Array<{
    label: string;
    url: string;
    baseUrl: string;
    httpBaseUrl: string;
    httpsBaseUrl: string | null;
    kind: NetworkAddress['kind'] | 'local';
  }>;
} {
  const addrs = getReachableAddresses();
  const urls: Array<{
    label: string;
    url: string;
    baseUrl: string;
    httpBaseUrl: string;
    httpsBaseUrl: string | null;
    kind: NetworkAddress['kind'] | 'local';
  }> = addrs.map((addr) => {
    const httpBaseUrl = `http://${addr.ip}:${httpPort}`;
    const httpsBaseUrl = httpsPort ? `https://${addr.ip}:${httpsPort}` : null;
    const baseUrl = httpsBaseUrl ?? httpBaseUrl;
    return {
      label: `${addr.name} (${addr.kind.toUpperCase()})`,
      baseUrl,
      httpBaseUrl,
      httpsBaseUrl,
      url: `${baseUrl}/?token=${encodeURIComponent(token)}`,
      kind: addr.kind
    };
  });

  const localHttp = `http://127.0.0.1:${httpPort}`;
  const localHttps = httpsPort ? `https://127.0.0.1:${httpsPort}` : null;
  const localBase = localHttps ?? localHttp;
  const primaryUrl = urls[0]?.url ?? `${localBase}/?token=${encodeURIComponent(token)}`;
  urls.push({
    label: 'localhost',
    baseUrl: localBase,
    httpBaseUrl: localHttp,
    httpsBaseUrl: localHttps,
    url: `${localBase}/?token=${encodeURIComponent(token)}`,
    kind: 'local'
  });

  return { primaryUrl, urls };
}
