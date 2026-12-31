import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync, mkdirSync } from 'fs';
import { get } from 'http';
import { connect, createServer } from 'net';
import { tmpdir } from 'os';
import { join } from 'path';
import { WebSocket as NodeSocket } from 'ws';

import { createTvStore, type TvStore } from '@/store/tv';
import { createWebStore } from '@/store/web';

import { createDisk, homeAddress } from '../mac/disk';
import { createRemoteServer } from '../mac/server';
import { nodeSocketTo, startFakeTv, type FakeTv } from './fake-tv';

const IP = '192.168.1.3';
let folder: string;
let tv: FakeTv;
let disk: ReturnType<typeof createDisk>;
let onMac: TvStore;
let server: ReturnType<typeof createRemoteServer>;
let phones: TvStore[];
let heartbeatMs: number | undefined;
const name = jest.fn(() => 'Mac-mini.local');

const phone = (secret = disk.secret) => {
  const store = createWebStore(
    {
      secret,
      open: () => new NodeSocket(`ws://127.0.0.1:${server.port()}/ws`) as unknown as WebSocket,
    },
    [20],
  );
  phones.push(store);
  return store;
};
const until = async (ok: () => boolean) => {
  for (let i = 0; i < 200 && !ok(); i++) await new Promise((r) => setTimeout(r, 10));
  expect(ok()).toBe(true);
};
const inputs = () => tv.commands.filter((c) => /^(input|monkey)/.test(c));
const fetchPage = (path: string, headers: Record<string, string> = {}) =>
  new Promise<{ status: number; body: string }>((resolve, reject) => {
    get({ host: '127.0.0.1', port: server.port(), path, headers }, (res) => {
      let body = '';
      res.on('data', (d) => (body += d));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
    }).on('error', reject);
  });
const start = async (at = 0) => {
  server = createRemoteServer({
    store: onMac,
    secret: disk.secret,
    web: join(folder, 'web'),
    name,
    heartbeatMs,
  });
  await server.listen(at, '127.0.0.1');
};

beforeEach(async () => {
  folder = mkdtempSync(join(tmpdir(), 'couchpilot-'));
  mkdirSync(join(folder, 'web'));
  writeFileSync(join(folder, 'web/index.html'), '<link href="/manifest.json">');
  writeFileSync(join(folder, 'web/app.js'), 'hi');
  phones = [];
  heartbeatMs = undefined;
  tv = await startFakeTv((c) => {
    if (c.startsWith('settings')) return 'Living Room\n';
    if (c.startsWith('getprop')) return 'CUBE1\n';
    if (c === 'pm list packages') return 'package:com.netflix.ninja\n';
    return '';
  });
  disk = createDisk(join(folder, 'data'));
  onMac = createTvStore(
    { ...disk, open: nodeSocketTo(() => tv.port), wifiAddress: async () => '192.168.1.9' },
    [],
    'Mac',
  );
  await onMac.resume();
  await start();
});
afterEach(async () => {
  phones.forEach((p) => p.pause());
  onMac.pause();
  await server.close();
  await tv.stop();
  rmSync(folder, { recursive: true, force: true });
});

it('controls the TV from two phones, approved once', async () => {
  const [his, hers] = [phone(), phone()];
  await Promise.all([his.resume(), hers.resume()]);
  await his.connect(IP);
  await until(() => hers.get().status === 'connected');
  expect(hers.get().tv?.name).toBe('Living Room');
  await hers.press('home');
  await his.addApp({ id: 'org.example.game', name: 'Game' });
  await until(() => hers.buttonFor('org.example.game')?.name === 'Game');
  await hers.launch(hers.get().remote.apps[0]);
  expect(inputs()[0]).toBe('input keyevent 3');
  expect(inputs()[1]).toMatch(/^monkey -p com\.netflix\.ninja /);
  expect(tv.prompts).toBe(1);
});

it('passes Samsung buttons on, and refuses made-up ones', async () => {
  const pressed: string[] = [];
  let linked: string | null = null;
  await server.close();
  onMac = createTvStore(
    {
      ...disk,
      open: nodeSocketTo(() => tv.port),
      wifiAddress: async () => '192.168.1.9',
      television: {
        linked: () => linked,
        find: async () => ({
          televisions: [{ ip: '192.168.1.40', name: 'Samsung' }],
          others: [],
          network: '192.168.1',
        }),
        warm() {},
        link: async () => (linked = 'Samsung'),
        unlink: () => (linked = null),
        press: async (key) => void pressed.push(key),
      },
    },
    [],
    'Mac',
  );
  await onMac.resume();
  await start();
  const [his, hers] = [phone(), phone()];
  await Promise.all([his.resume(), hers.resume()]);
  const { televisions } = await his.findTelevisions();
  await his.linkTelevision(televisions[0].ip, false);
  await until(() => hers.get().television?.linked === 'Samsung');
  await hers.press('volumeUp');
  await hers.pressTelevision('menu');
  expect(pressed).toEqual(['volumeUp', 'menu']);
  await expect(hers.pressTelevision('KEY_POWER' as 'menu')).rejects.toThrow();
  await his.unlinkTelevision();
  expect(pressed).toEqual(['volumeUp', 'menu']);
});

it('keeps quick presses and typing in order', async () => {
  const p = phone();
  await p.resume();
  await p.connect(IP);
  await Promise.all([p.press('up'), p.press('select'), p.typeText('news'), p.press('enter')]);
  expect(
    inputs()
      .join(' ')
      .match(/19|23|news|66/g),
  ).toEqual(['19', '23', 'news', '66']);
});

it('passes on why something failed', async () => {
  const p = phone();
  await p.resume();
  await expect(p.press('up')).rejects.toThrow('Connect your Fire TV first.');
  await p.connect(IP);
  await expect(p.typeText('日本')).rejects.toThrow('only accepts plain letters');
  tv.approve = 'ignore';
  await expect(p.connect('8.8.8.8')).rejects.toThrow("isn't a home network address");
});

it('refuses a wrong or missing secret, and says to scan again', async () => {
  const p = phone('wrong');
  await p.resume();
  expect(p.get()).toMatchObject({ status: 'error', tv: null });
  expect(p.get().error).toMatch('scan the code again');
  await expect(p.press('power')).rejects.toThrow('scan the code again');

  const code = await new Promise((resolve) => {
    const s = new NodeSocket(`ws://127.0.0.1:${server.port()}/ws`);
    s.on('open', () =>
      s.send(JSON.stringify({ id: 1, method: 'press', args: ['power'], at: Date.now() })),
    );
    s.on('message', () => resolve('answered'));
    s.on('close', resolve);
  });
  expect(code).toBe(4001);
  await expect(
    new Promise((resolve, reject) => {
      const s = new NodeSocket(`ws://127.0.0.1:${server.port()}/ws`, { origin: 'http://evil.com' });
      s.on('open', resolve);
      s.on('error', reject);
    }),
  ).rejects.toThrow();
});

it('drops anyone sending something unexpected', async () => {
  const bad = [
    { id: 1, method: 'constructor', args: [] },
    { id: 1, method: 'press', args: ['toString'] },
    { id: 1, method: 'launch', args: [{ id: 'a.b;reboot', name: 'x' }] },
    { id: 1, method: 'removeApp', args: [] },
    { id: 'x', method: 'cancel', args: [] },
    null,
  ];
  for (const m of bad) {
    const code = await new Promise((resolve) => {
      const s = new NodeSocket(`ws://127.0.0.1:${server.port()}/ws`);
      s.on('open', () => {
        s.send(JSON.stringify({ hello: disk.secret }));
        s.send(JSON.stringify(m && { at: Date.now(), ...m }));
      });
      s.on('close', resolve);
    });
    expect(code).toBe(1008);
  }
  expect(tv.commands).toEqual([]);
});

it('says nothing went wrong when the phone is put away mid-press', async () => {
  const p = phone();
  await p.resume();
  await p.connect(IP);
  const pressed = p.press('up').catch((e: Error) => e.message);
  p.pause();
  expect(await pressed).toBe('');
  await p.resume();
  expect(p.get()).toMatchObject({ status: 'connected', error: null });
});

it('shares the sleep timer, and refuses odd ones', async () => {
  const [his, hers] = [phone(), phone()];
  await Promise.all([his.resume(), hers.resume()]);
  await his.connect(IP);
  await his.setSleep(30);
  await until(() => hers.get().sleepAt !== null);
  his.pause();
  await hers.setSleep(null);
  await until(() => hers.get().sleepAt === null);
  await hers.openSettings('main');
  expect(tv.commands).toContain('am start -a android.settings.SETTINGS 2>&1');
  await expect(hers.setSleep(0)).rejects.toThrow();
});

it('comes back by itself after the Mac restarts', async () => {
  const p = phone();
  await p.resume();
  await p.connect(IP);
  const at = server.port();
  await server.close();
  await until(() => p.get().status === 'error');
  expect(p.get().error).toMatch("Can't reach CouchPilot on your Mac");
  await start(at);
  await until(() => p.get().status === 'connected');
  await p.press('up');
});

it('notices a Mac that went silent, and drops presses that would come too late', async () => {
  // A relay that can stop passing anything on, like a Mac that fell asleep.
  let asleep = false;
  const wakes: (() => void)[] = [];
  const relay = createServer((a) => {
    const b = connect(server.port(), '127.0.0.1');
    const held: (() => void)[] = [];
    const pass = (go: () => void) => void (asleep ? held.push(go) : go());
    wakes.push(() => held.forEach((go) => go()));
    a.on('data', (d) => pass(() => b.write(d))).on('error', () => b.destroy());
    b.on('data', (d) => pass(() => a.write(d))).on('error', () => a.destroy());
    a.on('close', () => pass(() => b.end()));
  });
  await new Promise<void>((r) => relay.listen(0, '127.0.0.1', r));
  const { port } = relay.address() as { port: number };
  const p = createWebStore(
    {
      secret: disk.secret,
      open: () => new NodeSocket(`ws://127.0.0.1:${port}/ws`) as unknown as WebSocket,
    },
    [20],
    100,
    1800,
  );
  phones.push(p);
  await p.resume();
  await p.connect(IP);
  await new Promise((r) => setTimeout(r, 350));
  expect(p.get().status).toBe('connected');
  asleep = true;
  await expect(p.press('up')).rejects.toThrow("Can't reach CouchPilot");
  await until(() => p.get().status === 'error');
  await expect(p.press('power')).rejects.toThrow("Can't reach CouchPilot");
  await new Promise((r) => setTimeout(r, 1500));
  asleep = false;
  wakes.forEach((w) => w());
  await until(() => p.get().status === 'connected');
  expect(inputs()).toEqual([]);
  p.pause();
  await new Promise((r) => relay.close(r));
});

it('shows the secret only on the Mac itself', async () => {
  const own = await fetchPage('/setup', { Host: 'localhost:8055' });
  expect(own.body).toContain(`http://Mac-mini.local:${server.port()}/?k=${disk.secret}`);
  expect((await fetchPage('/setup', { Host: 'evil.com' })).status).toBe(403);
  for (const path of ['/', '/?k=wrong', '/manifest.json', '/manifest.json?k=wrong', '/health']) {
    expect((await fetchPage(path)).body).not.toContain(disk.secret);
  }
  expect((await fetchPage(`/manifest.json?k=${disk.secret}`)).body).toContain(disk.secret);
});

it('answers only to its own names, not a website pointing at it', async () => {
  name.mockClear();
  expect((await fetchPage('/', { Host: 'evil.com:8055' })).status).toBe(403);
  for (const Host of ['mac-mini.local:8055', '192.168.1.9:8055', '[fe80::1]:8055']) {
    expect((await fetchPage('/', { Host })).status).toBe(200);
  }
  expect(name).not.toHaveBeenCalled();
  const at = `ws://127.0.0.1:${server.port()}/ws`;
  const s = new NodeSocket(at, { origin: 'http://evil.com', headers: { Host: 'evil.com' } });
  expect(await new Promise((r) => s.on('open', () => r('in')).on('error', () => r('out')))).toBe(
    'out',
  );
});

it('lets a phone in while strangers hold connections open', async () => {
  const strangers = Array.from(
    { length: 45 },
    () => new NodeSocket(`ws://127.0.0.1:${server.port()}/ws`),
  );
  strangers.forEach((s) => s.on('error', () => {}));
  await until(() => strangers.every((s) => s.readyState !== NodeSocket.CONNECTING));
  const p = phone();
  await p.resume();
  expect(p.get()).toMatchObject({ ready: true, error: null });
  strangers.forEach((s) => s.terminate());
});

it('forgets a phone that vanished, and keeps one that is there', async () => {
  await server.close();
  heartbeatMs = 100;
  await start();
  const p = phone();
  await p.resume();
  const gone = new NodeSocket(`ws://127.0.0.1:${server.port()}/ws`, { autoPong: false });
  gone.on('open', () => gone.send(JSON.stringify({ hello: disk.secret })));
  await new Promise((r) => gone.on('close', r));
  expect(p.get().error).toBeNull();
});

it('serves only the built page', async () => {
  expect((await fetchPage('/app.js')).body).toBe('hi');
  for (const path of [
    '/../data/key.pem',
    '/%2e%2e/data/tv.json',
    '/..%2fdata%2fremote.json',
    '/%',
  ]) {
    expect((await fetchPage(path)).status).toBeGreaterThanOrEqual(400);
  }
});

it('keeps its key private and reuses it', async () => {
  const first = await disk.key();
  expect((await createDisk(join(folder, 'data')).key()).publicKey).toBe(first.publicKey);
  expect(createDisk(join(folder, 'data')).secret).toBe(disk.secret);
  expect(statSync(join(folder, 'data/key.pem')).mode & 0o777).toBe(0o600);
  expect(statSync(join(folder, 'data')).mode & 0o777).toBe(0o700);
  expect(readFileSync(join(folder, 'data/secret'), 'utf8')).toHaveLength(22);
});

it('finds the Mac’s home address, not a VPN or virtual one', () => {
  const at = (address: string) => [{ family: 'IPv4', address }] as never;
  expect(
    homeAddress({ utun3: at('10.8.0.2'), bridge100: at('192.168.64.1'), en1: at('192.168.1.9') }),
  ).toBe('192.168.1.9');
  expect(homeAddress({ en0: at('169.254.3.3') })).toBeNull();
});

it('ignores damaged saved files', async () => {
  const good = { finish: 'graphite', apps: [{ id: 'com.example.app', name: 'App' }] };
  await disk.saveRemote(good);
  expect(await disk.loadRemote()).toEqual(good);
  for (const text of ['{}', '[]', '7', '{"finish":"a","apps":[null]}', '{"fin']) {
    writeFileSync(join(folder, 'data', 'remote.json'), text);
    writeFileSync(join(folder, 'data', 'tv.json'), text);
    expect(await disk.loadRemote()).toBeNull();
    expect(await disk.load()).toBeNull();
  }
});
