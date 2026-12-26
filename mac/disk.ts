import { generateKeyPairSync, randomBytes } from 'crypto';
import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'fs';
import { connect } from 'net';
import { networkInterfaces } from 'os';
import { join } from 'path';

import { loadAdbKey } from '../src/firetv/adb-key';
import { isHomeAddress } from '../src/firetv/scan';
import type { OpenSocket } from '../src/firetv/socket';
import type { Phone } from '../src/store/phone';
import { readRemote, readTv } from '../src/store/saved';
import { createSamsung } from './samsung';

/** Node's own sockets, in the shape the TV code expects. */
export const openNodeSocket: OpenSocket = (host, port, timeoutMs) =>
  new Promise((resolve, reject) => {
    const s = connect({ host, port });
    let ended = false;
    const listeners: (() => void)[] = [];
    const end = () => {
      if (ended) return;
      ended = true;
      clearTimeout(timer);
      s.destroy();
      reject(new Error('connection failed')); // No effect once connected.
      listeners.forEach((l) => l());
    };
    const timer = setTimeout(end, timeoutMs);
    s.on('error', end);
    s.on('close', end);
    s.on('connect', () => {
      if (ended) return;
      clearTimeout(timer);
      s.setNoDelay(true);
      s.setKeepAlive(true, 30000);
      resolve({
        write: (b) => void s.write(b),
        close: end,
        onData: (l) => void s.on('data', (d: Buffer) => l(new Uint8Array(d))),
        onClose: (l) => {
          if (ended) l();
          else listeners.push(l);
        },
      });
    });
  });

/** This Mac's own home address. Wired and Wi-Fi ports are "en…"; VPNs and virtual machines aren't. */
export function homeAddress(all = networkInterfaces()): string | null {
  const ports = Object.keys(all)
    .filter((name) => /^(en|eth|wl)/.test(name))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  for (const name of ports) {
    const found = all[name]?.find((a) => a.family === 'IPv4' && isHomeAddress(a.address));
    if (found) return found.address;
  }
  return null;
}

/** Keeps in a private folder what the iPhone app keeps in its keychain and storage. */
export function createDisk(folder: string): Phone & { secret: string } {
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  chmodSync(folder, 0o700);
  const read = (name: string) => {
    try {
      return readFileSync(join(folder, name), 'utf8');
    } catch {
      return null;
    }
  };
  const write = (name: string, text: string) => {
    // Via a second file, so a power cut never leaves half of one.
    const temp = join(folder, `${name}.new`);
    writeFileSync(temp, text, { mode: 0o600 });
    renameSync(temp, join(folder, name));
  };

  let secret = read('secret')?.trim() ?? '';
  if (!/^[\w-]{22}$/.test(secret)) {
    secret = randomBytes(16).toString('base64url');
    write('secret', secret);
  }
  const random = (n: number) => new Uint8Array(randomBytes(n));
  return {
    secret,
    open: openNodeSocket,
    wifiAddress: async () => homeAddress(),
    async key() {
      const saved = read('key.pem');
      if (saved) {
        try {
          return loadAdbKey(saved, random);
        } catch {
          // Unreadable: make a new one. The TV will ask for approval again.
        }
      }
      const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
      const pem = privateKey.export({ type: 'pkcs1', format: 'pem' }) as string;
      write('key.pem', pem);
      return loadAdbKey(pem, random);
    },
    load: async () => readTv(read('tv.json')),
    async save(tv) {
      if (tv) write('tv.json', JSON.stringify(tv));
      else rmSync(join(folder, 'tv.json'), { force: true });
    },
    loadRemote: async () => readRemote(read('remote.json')),
    saveRemote: async (setup) => write('remote.json', JSON.stringify(setup)),
    television: createSamsung({
      read: () => read('samsung.json'),
      write: (text) =>
        text ? write('samsung.json', text) : rmSync(join(folder, 'samsung.json'), { force: true }),
      self: () => homeAddress(),
      open: openNodeSocket,
    }),
  };
}
