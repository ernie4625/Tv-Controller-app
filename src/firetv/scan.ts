import type { OpenSocket } from './socket';

const IPV4 = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;

/** Only addresses inside a home network: this app never talks to the internet. */
export function isHomeAddress(ip: string): boolean {
  if (!IPV4.test(ip)) return false;
  const [a, b] = ip.split('.').map(Number);
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

type ScanOptions = {
  open: OpenSocket;
  /** This phone's own Wi-Fi address. Only its network is searched. */
  self: string;
  port?: number;
  timeoutMs?: number;
  signal?: { aborted: boolean };
};

/**
 * Looks for devices on the phone's own Wi-Fi that accept ADB connections. Only opens and closes the
 * port, so no prompt appears on the TV. Never connect to a result without the user choosing it.
 */
export async function findTvs(o: ScanOptions): Promise<string[]> {
  if (!isHomeAddress(o.self)) return [];
  const network = o.self.replace(/\.\d+$/, '');
  const found: string[] = [];
  let next = 1;
  const worker = async () => {
    while (next <= 254 && !o.signal?.aborted) {
      const host = `${network}.${next++}`;
      if (host === o.self) continue;
      try {
        (await o.open(host, o.port ?? 5555, o.timeoutMs ?? 1200)).close();
        found.push(host);
      } catch {
        // Nothing there.
      }
    }
  };
  await Promise.all(Array.from({ length: 32 }, worker));
  return o.signal?.aborted ? [] : found;
}
