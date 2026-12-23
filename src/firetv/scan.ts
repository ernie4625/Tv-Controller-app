import type { OpenSocket } from './socket';

const IPV4 = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;

/** Only addresses inside a home network: this app never talks to the internet. */
export function isHomeAddress(ip: string): boolean {
  if (!IPV4.test(ip)) return false;
  const [a, b] = ip.split('.').map(Number);
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

const COMMON_NETWORKS = ['192.168.1', '192.168.0', '10.0.0', '192.168.86', '10.0.1', '192.168.4'];

type ScanOptions = {
  open: OpenSocket;
  /** Address of a TV we already know, whose network is tried first. */
  known?: string;
  port?: number;
  timeoutMs?: number;
  signal?: { aborted: boolean };
};

/**
 * Looks for devices accepting ADB connections, one likely home network at a time, stopping at the
 * first network that has any. Only opens and closes the port, so no prompt appears on the TV.
 */
export async function findTvs(o: ScanOptions): Promise<string[]> {
  const first = o.known && isHomeAddress(o.known) ? [o.known.replace(/\.\d+$/, '')] : [];
  for (const network of new Set([...first, ...COMMON_NETWORKS])) {
    const found: string[] = [];
    let next = 1;
    const worker = async () => {
      while (next <= 254 && !o.signal?.aborted) {
        const host = `${network}.${next++}`;
        try {
          (await o.open(host, o.port ?? 5555, o.timeoutMs ?? 900)).close();
          found.push(host);
        } catch {
          // Nothing there.
        }
      }
    };
    await Promise.all(Array.from({ length: 32 }, worker));
    if (o.signal?.aborted) return [];
    if (found.length) return found;
  }
  return [];
}
