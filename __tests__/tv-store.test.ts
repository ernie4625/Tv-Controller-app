import { generateKeyPairSync } from 'crypto';

import { loadAdbKey } from '@/firetv/adb-key';
import { buildAppList, isPackageName } from '@/firetv/apps';
import { findTvs, isHomeAddress } from '@/firetv/scan';
import type { Phone } from '@/store/phone';
import { createTvStore, type SavedTv, type TvStore } from '@/store/tv';

import { nodeSocketTo, startFakeTv, systemRandom, type FakeTv } from './fake-tv';

jest.mock('@react-native-async-storage/async-storage', () => ({}));

const key = loadAdbKey(
  generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({
    type: 'pkcs1',
    format: 'pem',
  }) as string,
  systemRandom,
);
const IP = '192.168.1.3';
const PACKAGES = 'package:com.netflix.ninja\npackage:com.amazon.avod\npackage:org.example.game\n';

let tv: FakeTv;
let store: TvStore;
let saved: SavedTv | null;

const makeStore = () => {
  const phone: Phone = {
    open: nodeSocketTo(() => tv.port),
    key: async () => key,
    load: async () => saved,
    save: async (t) => {
      saved = t;
    },
  };
  return createTvStore(phone);
};

const until = async (ok: () => boolean) => {
  for (let i = 0; i < 200 && !ok(); i++) await new Promise((r) => setTimeout(r, 10));
  expect(ok()).toBe(true);
};
const inputs = () => tv.commands.filter((c) => /^(input|monkey)/.test(c));

beforeEach(async () => {
  saved = null;
  tv = await startFakeTv((c) => {
    if (c.startsWith('settings')) return 'Living Room\n';
    if (c === 'pm list packages') return PACKAGES;
    if (c === 'pm list packages -3') return 'package:org.example.game\n';
    if (c.includes('com.amazon.avod')) return '** No activities found to run, monkey aborted.';
    return '';
  });
  store = makeStore();
  await store.resume();
});
afterEach(async () => {
  store.pause();
  await tv.stop();
});

it('connects, names the TV, lists apps and remembers it', async () => {
  await store.connect(` ${IP} `);
  expect(store.get()).toMatchObject({ status: 'connected', tv: { name: 'Living Room', ip: IP } });
  await until(() => saved?.apps.length === 3);
  expect(saved?.apps.map((a) => a.name)).toEqual(['Netflix', 'Prime Video', 'org.example.game']);
});

it('reconnects by itself after an app restart without asking again', async () => {
  await store.connect(IP);
  store.pause();
  store = makeStore();
  await store.resume();
  expect(store.get().status).toBe('connected');
  expect(tv.prompts).toBe(1);
});

it('sends keys in order and bundles presses made while the TV is busy', async () => {
  await store.connect(IP);
  await until(() => saved?.apps.length === 3);
  tv.delayMs = 40;
  await Promise.all([
    store.press('up'),
    ...Array.from({ length: 3 }, async (_, i) => {
      await new Promise((r) => setTimeout(r, 10 + i));
      await store.press('right');
    }),
  ]);
  await store.press('select');
  expect(inputs()).toEqual(['input keyevent 19', 'input keyevent 22 22 22', 'input keyevent 23']);
});

it('recovers a dropped link on the next press', async () => {
  await store.connect(IP);
  tv.dropAll();
  await until(() => store.get().status === 'error');
  await store.press('home');
  expect(inputs()).toEqual(['input keyevent 3']);
  expect(store.get().status).toBe('connected');
});

it('types text without letting it become a command', async () => {
  await store.connect(IP);
  await store.typeText(`it's $(reboot); 100%s`);
  expect(inputs()).toEqual([`input text 'it'\\''s%s$(reboot);%s100%' && input text 's'`]);
  await expect(store.typeText('café')).rejects.toThrow('plain letters');
  expect(store.get().log.join()).not.toContain('reboot');
});

it('opens apps, and says when one will not open', async () => {
  await store.connect(IP);
  await store.launch({ id: 'com.netflix.ninja', name: 'Netflix', color: '' });
  expect(inputs()[0]).toMatch(/^monkey -p com\.netflix\.ninja /);
  await expect(
    store.launch({ id: 'com.amazon.avod', name: 'Prime Video', color: '' }),
  ).rejects.toThrow("Prime Video couldn't be opened");
  await expect(store.launch({ id: 'a.b;reboot', name: 'x', color: '' })).rejects.toThrow(
    "can't be opened",
  );
  expect(tv.commands.join()).not.toContain('reboot');
});

it('explains a declined prompt, a bad address and having no TV', async () => {
  await expect(store.press('up')).rejects.toThrow('Connect your Fire TV first');
  await expect(store.connect('8.8.8.8')).rejects.toThrow('home network');
  tv.approve = false;
  await expect(store.connect(IP)).rejects.toThrow('Always allow');
  expect(store.get().status).toBe('error');
});

it('ignores a slow connection the user has moved on from', async () => {
  tv.approve = 'ignore';
  const first = store.connect(IP);
  await until(() => store.get().status === 'approve');
  store.forget();
  await first;
  expect(store.get()).toMatchObject({ status: 'off', tv: null });
  expect(saved).toBeNull();
});

it('keeps only real package names', () => {
  expect(isPackageName('com.netflix.ninja')).toBe(true);
  for (const bad of ['', 'x', 'a.b c', 'a.b;ls', '-p.x', 'a..b', 'a.b\n']) {
    expect(isPackageName(bad)).toBe(false);
  }
  expect(buildAppList('package:a.b;ls\r\npackage:tv.pluto.android\r\n', '')).toHaveLength(1);
});

it('searches home networks only, known one first', async () => {
  expect(isHomeAddress('172.32.0.1')).toBe(false);
  const tried: string[] = [];
  const found = await findTvs({
    known: '192.168.50.9',
    open: async (host) => {
      tried.push(host);
      if (host !== '192.168.1.3') throw new Error('nothing');
      return { write() {}, close() {}, onData() {}, onClose() {} };
    },
  });
  expect(found).toEqual(['192.168.1.3']);
  expect(tried[0]).toBe('192.168.50.1');
  expect(tried.every(isHomeAddress)).toBe(true);
});
