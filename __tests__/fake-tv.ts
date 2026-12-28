import { createHash, createPublicKey, publicDecrypt, randomBytes, constants } from 'crypto';
import { createServer, connect, type AddressInfo, type Socket } from 'net';

import { CMD, PacketReader, encodePacket } from '@/firetv/adb-packet';
import type { OpenSocket } from '@/firetv/socket';

/** Reads Android's public-key layout back into a key Node can verify with, independently of forge. */
function parsePublicKey(line: string) {
  const s = Buffer.from(line.split(' ')[0], 'base64');
  if (s.length !== 524 || s.readUInt32LE(0) !== 64) throw new Error('bad key layout');
  const n = Buffer.from(s.subarray(8, 264)).reverse();
  const big = BigInt('0x' + n.toString('hex'));
  const inv = BigInt(s.readUInt32LE(4));
  if ((big * inv + 1n) % (1n << 32n) !== 0n) throw new Error('bad n0inv');
  const rr = BigInt('0x' + Buffer.from(s.subarray(264, 520)).reverse().toString('hex'));
  if (rr !== (1n << 4096n) % big) throw new Error('bad rr');
  const e = Buffer.alloc(4);
  e.writeUInt32BE(s.readUInt32LE(520));
  return createPublicKey({
    format: 'jwk',
    key: { kty: 'RSA', n: n.toString('base64url'), e: e.toString('base64url') },
  });
}

const SHA1_PREFIX = Buffer.from('3021300906052b0e03021a05000414', 'hex');

export type FakeTv = Awaited<ReturnType<typeof startFakeTv>>;

/** A pretend Fire TV. It proves our code agrees with the published protocol, not with a real Cube. */
export async function startFakeTv(run: (cmd: string) => string = () => '') {
  const tv = {
    commands: [] as string[],
    trusted: [] as ReturnType<typeof parsePublicKey>[],
    approve: true as boolean | 'ignore',
    /** Splits every reply into chunks of this many bytes. */
    chunk: 0,
    mute: false,
    skipAuth: false,
    /** Answers every command with this many empty packets. */
    flood: 0,
    floodWith: CMD.WRTE as number,
    prompts: 0,
    delayMs: 0,
    /** Runs our key-presser, and answers each key it's given. Null stands for the program ending. */
    fast: null as ((code: string) => string | null) | null,
    fastKeys: [] as string[],
    sockets: new Set<Socket>(),
    port: 0,
    dropAll() {
      tv.sockets.forEach((s) => s.destroy());
    },
    stop: () =>
      new Promise<void>((r) => {
        tv.dropAll();
        server.close(() => r());
      }),
  };
  const server = createServer((socket) => {
    socket.setNoDelay(true);
    tv.sockets.add(socket);
    socket.on('close', () => tv.sockets.delete(socket));
    socket.on('error', () => {});
    const reader = new PacketReader();
    let token = randomBytes(20);
    let online = false;
    let remote = 100;
    /** Our key-presser's streams, by the TV's number for them. */
    const live = new Map<number, number>();
    const send = (c: number, a: number, b: number, d: Uint8Array = Buffer.alloc(0)) => {
      const out = Buffer.from(encodePacket(c, a, b, d));
      if (!tv.chunk) socket.write(out);
      else {
        for (let i = 0; i < out.length; i += tv.chunk) socket.write(out.subarray(i, i + tv.chunk));
      }
    };
    const hello = () => {
      online = true;
      send(CMD.CNXN, 0x01000000, 4096, Buffer.from('device::ro.product.name=fake\0'));
    };
    socket.on('data', (bytes: Buffer) => {
      for (const p of reader.push(bytes)) {
        if (tv.mute) continue;
        if (p.command === CMD.CNXN && tv.skipAuth) hello();
        else if (p.command === CMD.CNXN) send(CMD.AUTH, 1, 0, token);
        else if (p.command === CMD.AUTH && p.arg0 === 2) {
          const expected = Buffer.concat([SHA1_PREFIX, token]);
          const ok = tv.trusted.some((k) => {
            try {
              return publicDecrypt({ key: k, padding: constants.RSA_PKCS1_PADDING }, p.data).equals(
                expected,
              );
            } catch {
              return false;
            }
          });
          if (ok) hello();
          else {
            token = randomBytes(20);
            send(CMD.AUTH, 1, 0, token);
          }
        } else if (p.command === CMD.AUTH && p.arg0 === 3) {
          tv.prompts++;
          const line = Buffer.from(p.data).toString('latin1').replace(/\0$/, '');
          if (tv.approve === true) {
            tv.trusted.push(parsePublicKey(line));
            hello();
          } else if (tv.approve === false) socket.destroy();
        } else if (p.command === CMD.OPEN && online) {
          const cmd = Buffer.from(p.data)
            .toString('latin1')
            .replace(/^shell:/, '')
            .replace(/\0$/, '');
          tv.commands.push(cmd);
          const id = ++remote;
          if (tv.fast && cmd.includes('app_process')) {
            live.set(id, p.arg0);
            send(CMD.OKAY, id, p.arg0);
            send(CMD.WRTE, id, p.arg0, Buffer.from('ready\n'));
            for (let i = 0; i < tv.flood; i++) send(tv.floodWith, id, p.arg0);
            continue;
          }
          setTimeout(() => {
            send(CMD.OKAY, id, p.arg0);
            for (let i = 0; i < tv.flood; i++) send(tv.floodWith, id, p.arg0);
            const out = Buffer.from(run(cmd), 'latin1');
            for (let i = 0; i < out.length; i += 4096) {
              send(CMD.WRTE, id, p.arg0, out.subarray(i, i + 4096));
            }
            send(CMD.CLSE, id, p.arg0);
          }, tv.delayMs);
        } else if (p.command === CMD.WRTE && live.has(p.arg1)) {
          const [id, ours] = [p.arg1, p.arg0];
          send(CMD.OKAY, id, ours);
          for (const code of Buffer.from(p.data).toString('latin1').trim().split('\n')) {
            const reply = tv.fast?.(code) ?? null;
            if (reply === null) {
              live.delete(id);
              send(CMD.CLSE, id, ours);
              break;
            }
            tv.fastKeys.push(code);
            if (reply) send(CMD.WRTE, id, ours, Buffer.from(reply));
          }
        }
      }
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  tv.port = (server.address() as AddressInfo).port;
  return tv;
}

/** Sends every "TV address" to the fake one, over a real TCP connection. */
export const nodeSocketTo =
  (port: () => number): OpenSocket =>
  (_host, _port, timeoutMs) =>
    new Promise((resolve, reject) => {
      const s = connect(port(), '127.0.0.1');
      const timer = setTimeout(() => {
        s.destroy();
        reject(new Error('timeout'));
      }, timeoutMs);
      s.on('error', (e) => {
        clearTimeout(timer);
        reject(e);
      });
      s.on('connect', () => {
        s.setNoDelay(true); // As the iPhone socket does.
        clearTimeout(timer);
        resolve({
          write: (b) => void s.write(b),
          close: () => void s.destroy(),
          onData: (l) => void s.on('data', (d: Buffer) => l(new Uint8Array(d))),
          onClose: (l) => void s.once('close', () => l()),
        });
      });
    });

export const systemRandom = (n: number) => new Uint8Array(randomBytes(n));
export const sha1 = (b: Uint8Array) => createHash('sha1').update(b).digest();
