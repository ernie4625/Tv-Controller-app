import { execFileSync } from 'child_process';
import { createPrivateKey, generateKeyPairSync, publicEncrypt } from 'crypto';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { AdbClient, type ConnectOptions } from '@/firetv/adb-client';
import { generateAdbKey, loadAdbKey } from '@/firetv/adb-key';
import { CMD, PacketReader, encodePacket } from '@/firetv/adb-packet';

import { nodeSocketTo, startFakeTv, systemRandom, type FakeTv } from './fake-tv';

const pem = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({
  type: 'pkcs1',
  format: 'pem',
}) as string;
const key = loadAdbKey(pem, systemRandom);

let tv: FakeTv;
afterEach(() => tv?.stop());

const connect = (extra: Partial<ConnectOptions> = {}) =>
  AdbClient.connect('tv', { key, open: nodeSocketTo(() => tv.port), ...extra });

describe('packets', () => {
  it('matches the published header layout', () => {
    const p = Buffer.from(encodePacket(CMD.OPEN, 1, 0, Uint8Array.of(1, 2, 255)));
    expect(p.toString('hex')).toBe(
      '4f50454e' + '01000000' + '00000000' + '03000000' + '02010000' + 'b0afbab1' + '0102ff',
    );
  });

  it('reassembles packets whatever way the bytes are split', () => {
    const wire = Buffer.concat([
      encodePacket(CMD.WRTE, 1, 2, Buffer.from('hello')),
      encodePacket(CMD.CLSE, 3, 4),
      encodePacket(CMD.WRTE, 5, 6, Buffer.alloc(3000, 7)),
    ]);
    for (const size of [1, 7, 24, 29, 1000, wire.length]) {
      const reader = new PacketReader();
      const got = [];
      for (let i = 0; i < wire.length; i += size) {
        got.push(...reader.push(wire.subarray(i, i + size)));
      }
      expect(got.map((p) => [p.arg0, p.data.length])).toEqual([
        [1, 5],
        [3, 0],
        [5, 3000],
      ]);
    }
  });

  it('rejects garbage and oversized packets', () => {
    expect(() => new PacketReader().push(Buffer.alloc(24, 9))).toThrow('header');
    const huge = Buffer.from(encodePacket(CMD.WRTE, 0, 0));
    huge.writeUInt32LE(0x7fffffff, 12);
    expect(() => new PacketReader().push(huge)).toThrow('too large');
  });
});

describe('pairing key', () => {
  const adb = existsSync('/usr/bin/adb') ? it : it.skip;
  adb('encodes the public key exactly like the official adb tool', () => {
    const dir = mkdtempSync(join(tmpdir(), 'adb-key-'));
    try {
      const file = join(dir, 'key');
      const pkcs8 = createPrivateKey(pem).export({ type: 'pkcs8', format: 'pem' });
      writeFileSync(file, pkcs8, { mode: 0o600 });
      const official = execFileSync('/usr/bin/adb', ['pubkey', file], { encoding: 'utf8' });
      expect(key.publicKey.split(' ')[0]).toBe(official.trim().split(' ')[0]);
    } finally {
      rmSync(dir, { recursive: true });
    }
  });

  it('is generated from the random source it is given', async () => {
    const random = jest.fn(systemRandom);
    const made = await generateAdbKey(random);
    expect(random.mock.calls.reduce((n, [c]) => n + c, 0)).toBeGreaterThanOrEqual(256);
    const reloaded = loadAdbKey(made.privatePem, systemRandom);
    expect(reloaded.publicKey).toBe(made.publicKey);
    // Usable by an independent implementation.
    expect(publicEncrypt(createPrivateKey(made.privatePem), Buffer.from('x'))).toHaveLength(256);
  }, 60000);

  it('refuses to sign anything but a 20-byte challenge', () => {
    expect(() => key.sign(new Uint8Array(32))).toThrow('challenge');
  });
});

describe('connection', () => {
  it('asks for approval once, then connects silently', async () => {
    tv = await startFakeTv(() => 'ok');
    const onApprovalNeeded = jest.fn();
    (await connect({ onApprovalNeeded })).close();
    expect(onApprovalNeeded).toHaveBeenCalledTimes(1);
    const again = await connect({ onApprovalNeeded });
    expect(onApprovalNeeded).toHaveBeenCalledTimes(1);
    expect(tv.prompts).toBe(1);
    expect(await again.shell('echo')).toBe('ok');
    again.close();
  });

  it('collects long output arriving in tiny pieces, and runs commands side by side', async () => {
    const long = 'x'.repeat(20000);
    tv = await startFakeTv((c) => (c === 'long' ? long : c));
    tv.chunk = 1000;
    const c = await connect();
    expect(await Promise.all([c.shell('a'), c.shell('long'), c.shell('b')])).toEqual([
      'a',
      long,
      'b',
    ]);
    c.close();
  });

  it.each([
    ['declined on the TV', false as const],
    ['ignored on the TV', 'ignore' as const],
  ])('reports a prompt %s', async (_, approve) => {
    tv = await startFakeTv();
    tv.approve = approve;
    await expect(connect({ approvalTimeoutMs: 100 })).rejects.toMatchObject({
      reason: 'not-approved',
    });
  });

  it('reports nothing listening, and a device that never answers', async () => {
    tv = await startFakeTv();
    await expect(connect({ open: nodeSocketTo(() => 1) })).rejects.toMatchObject({
      reason: 'unreachable',
    });
    tv.mute = true;
    await expect(connect({ handshakeTimeoutMs: 100 })).rejects.toMatchObject({ reason: 'timeout' });
    expect(tv.sockets.size).toBeLessThanOrEqual(1);
  });

  it('fails running commands and tells listeners once when the TV drops', async () => {
    tv = await startFakeTv();
    const c = await connect();
    const onClose = jest.fn();
    c.onClose(onClose);
    tv.mute = true;
    const pending = c.shell('x');
    tv.dropAll();
    await expect(pending).rejects.toMatchObject({ reason: 'lost' });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(c.isOpen).toBe(false);
    await expect(c.shell('y')).rejects.toMatchObject({ reason: 'lost' });
  });

  it('refuses a device that never checks who we are', async () => {
    tv = await startFakeTv();
    tv.skipAuth = true;
    await expect(connect()).rejects.toMatchObject({ reason: 'unsupported' });
    expect(tv.commands).toEqual([]);
  });

  it('cuts off floods of empty packets and oversized replies', async () => {
    tv = await startFakeTv((c) => (c === 'big' ? 'x'.repeat(100000) : ''));
    let c = await connect();
    await expect(c.shell('big')).rejects.toMatchObject({ reason: 'unsupported' });
    tv.flood = 5000;
    for (const kind of [CMD.WRTE, CMD.OKAY, 0x12345678]) {
      tv.floodWith = kind;
      c = await connect();
      await expect(c.shell('x')).rejects.toMatchObject({ reason: 'unsupported' });
      expect(c.isOpen).toBe(false);
    }
  });

  it('stays connected through a long session', async () => {
    tv = await startFakeTv();
    const c = await connect();
    for (let i = 0; i < 300; i++) await c.shell('x');
    expect(c.isOpen).toBe(true);
    c.close();
  });

  it('drops a link that goes silent', async () => {
    tv = await startFakeTv();
    const c = await connect();
    tv.mute = true;
    await expect(c.shell('x', 100)).rejects.toMatchObject({ reason: 'timeout' });
    expect(c.isOpen).toBe(false);
  });
});
