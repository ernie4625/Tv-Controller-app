import { execFileSync } from 'child_process';
import { generateKeyPairSync } from 'crypto';

import { loadAdbKey } from '@/firetv/adb-key';
import { buildAppList, isPackageName } from '@/firetv/apps';
import { findTvs, isHomeAddress } from '@/firetv/scan';
import type { Phone } from '@/store/phone';
import { createTvStore, type RemoteSetup, type SavedTv, type TvStore } from '@/store/tv';

import { nodeSocketTo, startFakeTv, systemRandom, type FakeTv } from './fake-tv';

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
let savedRemote: RemoteSetup | null;
let screen: string;
let tvName: string;
let serial: string;
let wifi: string | null;
let tvDown: boolean;
let opens: number;
/** Settings pages this TV doesn't have. */
let missing: RegExp;

const makeStore = (retryMs: number[] = []) => {
  const phone: Phone = {
    open: (...a) => {
      opens++;
      return nodeSocketTo(() => (tvDown ? 1 : tv.port))(...a);
    },
    wifiAddress: async () => wifi,
    key: async () => key,
    load: async () => saved,
    save: async (t) => {
      saved = t;
    },
    loadRemote: async () => savedRemote,
    saveRemote: async (r) => {
      savedRemote = r;
    },
  };
  return createTvStore(phone, retryMs);
};

const until = async (ok: () => boolean) => {
  for (let i = 0; i < 200 && !ok(); i++) await new Promise((r) => setTimeout(r, 10));
  expect(ok()).toBe(true);
};
const inputs = () => tv.commands.filter((c) => /^(input|monkey)/.test(c));

beforeEach(async () => {
  saved = null;
  savedRemote = null;
  screen = '';
  tvName = 'Living Room\n';
  serial = 'CUBE1';
  wifi = '192.168.1.20';
  tvDown = false;
  opens = 0;
  missing = /^$/;
  tv = await startFakeTv((c) => {
    if (c.startsWith('settings')) return Buffer.from(tvName).toString('latin1');
    if (c.startsWith('am start')) {
      const echo = `Starting: Intent { ${c.slice(9)} }\n`;
      return missing.test(c)
        ? `${echo}Error: Activity not started, unable to resolve Intent\n`
        : echo;
    }
    if (c.startsWith('dumpsys window')) return screen;
    if (c.startsWith('getprop')) return `${serial}\n`;
    if (c === 'pm list packages') return PACKAGES;
    if (c === 'pm list packages -3') return 'package:org.example.game\n';
    if (/firebat|hulu/.test(c)) return '** No activities found to run, monkey aborted.';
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
  expect(saved?.apps.map((a) => a.name)).toEqual(['Netflix', 'Prime Video', 'Example Game']);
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

it('never lets a key overtake text or an app launch', async () => {
  await store.connect(IP);
  tv.delayMs = 30;
  await Promise.all([
    store.press('up'),
    new Promise((r) => setTimeout(r, 10)).then(() =>
      Promise.all([store.press('select'), store.typeText('news'), store.press('enter')]),
    ),
  ]);
  expect(inputs()).toEqual([
    'input keyevent 19',
    'input keyevent 23',
    `input text 'news'`,
    'input keyevent 66',
  ]);
});

describe('the fast way', () => {
  const on = () => until(() => store.get().log.includes('Fast buttons: on'));

  it('presses through the program on the TV, in order and between other commands', async () => {
    tv.fast = () => 'ok\n';
    await store.connect(IP);
    await on();
    await Promise.all([
      store.press('up'),
      store.press('right'),
      store.typeText('news'),
      store.press('enter'),
    ]);
    expect(tv.fastKeys).toEqual(['19', '22', '66']);
    expect(inputs()).toEqual([`input text 'news'`]);
    for (let i = 0; i < 10; i++) await store.press('down');
    expect(store.get().log.at(-1)).toMatch(/^Each press takes about \d+ ms$/);
    // Everything after the start command is numbers; nothing typed ever goes this way.
    expect(tv.fastKeys.every((k) => /^\d+$/.test(k))).toBe(true);
  });

  it('sends exactly the presses that were lost when the program ends, then goes on the old way', async () => {
    let left = 2;
    tv.fast = () => (left-- > 0 ? 'ok\n' : null);
    await store.connect(IP);
    await on();
    tv.delayMs = 20;
    await Promise.all(['up', 'down', 'left', 'right'].map((k) => store.press(k as 'up')));
    expect(tv.fastKeys).toEqual(['19', '20']);
    expect(inputs()).toEqual(['input keyevent 21 22']);
    await store.press('select');
    expect(inputs().at(-1)).toBe('input keyevent 23');
    expect(store.get().log.at(-1)).toBe('Fast buttons: stopped');
  });

  it('keeps a link that still works after a long pause, and replaces one that does not', async () => {
    tv.fast = () => 'ok\n';
    await store.connect(IP);
    await on();
    await Promise.all([store.resume(true), store.press('up')]);
    expect(tv.fastKeys).toEqual(['19']);
    expect(tv.commands.filter((c) => c.includes('app_process'))).toHaveLength(1);

    tv.mute = true; // Gone without a word, as after a Wi-Fi drop.
    const [, pressed] = [store.resume(true), store.press('down')];
    const stop = store.subscribe(() => (tv.mute = store.get().status === 'connected'));
    await until(() => !tv.mute);
    stop();
    await pressed;
    expect(store.get().status).toBe('connected');
    expect(tv.prompts).toBe(1);
    expect([...tv.fastKeys, ...inputs()].filter((k) => k.endsWith('20'))).toHaveLength(1);
  });

  it('hangs up on a TV that floods the open program', async () => {
    tv.fast = () => 'ok\n';
    tv.flood = 500;
    tv.floodWith = 0x59414b4f; // OKAY
    store = makeStore([]);
    await store.connect(IP).catch(() => {});
    await until(() => store.get().status === 'error');
  });

  it('works as before on a TV that cannot run it, whatever that TV says', async () => {
    await store.connect(IP);
    await until(() => store.get().log.includes('Fast buttons: not on this TV'));
    await store.press('up');
    expect(inputs()).toEqual(['input keyevent 19']);
  });
});

it('shows accented TV names correctly', async () => {
  tvName = 'José’s TV\n';
  await store.connect(IP);
  expect(store.get().tv?.name).toBe('José’s TV');
});

it('reconnects by itself when the link drops with the app open', async () => {
  store = makeStore([10, 10]);
  await store.connect(IP);
  tv.dropAll();
  await until(() => store.get().status === 'error');
  await until(() => store.get().status === 'connected');
  expect(tv.prompts).toBe(1);
});

it('keeps trying when a button is pressed during an outage', async () => {
  store = makeStore([20, 40, 80, 160]);
  await store.connect(IP);
  tvDown = true;
  tv.dropAll();
  await until(() => store.get().status === 'error');
  await expect(store.press('up')).rejects.toThrow("Can't reach the TV");
  tvDown = false;
  await until(() => store.get().status === 'connected');
});

it('keeps trying when Wi-Fi is late as the app returns', async () => {
  store = makeStore([20, 40, 80]);
  await store.connect(IP);
  store.pause();
  wifi = null;
  await store.resume();
  expect(store.get().error).toMatch('home Wi-Fi');
  wifi = '192.168.1.20';
  await until(() => store.get().status === 'connected');
});

it('gives up after a few tries, and never retries what needs the user', async () => {
  store = makeStore([5, 5]);
  await store.connect(IP);
  store.pause();
  tvDown = true;
  opens = 0;
  await store.resume();
  await new Promise((r) => setTimeout(r, 80));
  expect(opens).toBe(3);
  tvDown = false;
  serial = 'OTHER';
  opens = 0;
  await store.resume();
  await new Promise((r) => setTimeout(r, 40));
  expect(opens).toBe(1);
  expect(store.get().error).toMatch('different device');
});

it('stops trying to reconnect once the app is closed', async () => {
  store = makeStore([30]);
  await store.connect(IP);
  tv.dropAll();
  await until(() => store.get().status === 'error');
  store.pause();
  await new Promise((r) => setTimeout(r, 80));
  expect(store.get().status).toBe('off');
  expect(tv.sockets.size).toBe(0);
});

it('finishes pairing when the phone was locked during the prompt', async () => {
  tv.approve = 'ignore';
  const first = store.connect(IP);
  await until(() => store.get().status === 'approve');
  store.pause();
  tv.approve = true;
  await store.resume();
  await first;
  expect(store.get()).toMatchObject({ status: 'connected', tv: { ip: IP } });
});

it('checks identity when a pairing resumes, and only resumes it on the same Wi-Fi', async () => {
  await store.connect(IP);
  const interrupt = async () => {
    tv.trusted.length = 0;
    tv.approve = 'ignore';
    void store.connect(IP);
    await until(() => store.get().status === 'approve');
    store.pause();
    tv.approve = true;
    tv.commands.length = 0;
  };
  await interrupt();
  serial = 'OTHER';
  await store.resume();
  expect(store.get().error).toMatch('different device');
  expect(inputs()).toEqual([]);
  expect(saved?.serial).toBe('CUBE1');

  await interrupt();
  wifi = '10.0.0.5';
  opens = 0;
  await store.resume();
  expect(opens).toBe(0);
  expect(store.get().error).toMatch('home Wi-Fi');
});

it('never resumes to the saved TV from another network', async () => {
  await store.connect(IP);
  store.pause();
  wifi = '10.9.9.9';
  opens = 0;
  await expect(store.connect(IP)).rejects.toThrow('home Wi-Fi');
  void store.connect(IP).catch(() => {});
  store.pause();
  await store.resume();
  expect(opens).toBe(0);
  expect(saved?.network).toBe('192.168.1');
});

it('stays cancelled when the TV approves too late', async () => {
  tv.approve = 'ignore';
  void store.connect(IP);
  await until(() => store.get().status === 'approve');
  store.cancel();
  await until(() => tv.sockets.size === 0);
  tv.approve = true;
  store.pause();
  await store.resume();
  expect(store.get()).toMatchObject({ status: 'off', tv: null });
  expect(saved).toBeNull();
});

it('does not reconnect to the saved TV from another network', async () => {
  await store.connect(IP);
  store.pause();
  wifi = '10.9.9.9';
  opens = 0;
  await store.resume();
  expect(opens).toBe(0);
  await expect(store.press('up')).rejects.toThrow('home Wi-Fi');
  await expect(store.connect(IP)).rejects.toThrow('home Wi-Fi');
  expect(opens).toBe(0);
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
  await store.launch({ id: 'com.netflix.ninja', name: 'Netflix' });
  expect(inputs()[0]).toMatch(/^monkey -p com\.netflix\.ninja /);
  await expect(store.launch({ id: 'com.hulu.plus', name: 'Hulu' })).rejects.toThrow(
    "Hulu didn't open",
  );
  await expect(store.launch({ id: 'a.b;reboot', name: 'x' })).rejects.toThrow("can't be opened");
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

it('searches only the network the phone is on', async () => {
  expect(isHomeAddress('172.32.0.1')).toBe(false);
  const tried: string[] = [];
  const open = async (host: string) => {
    tried.push(host);
    if (host !== '192.168.50.3') throw new Error('nothing');
    return { write() {}, close() {}, onData() {}, onClose() {} };
  };
  expect(await findTvs({ self: '192.168.50.9', open })).toEqual(['192.168.50.3']);
  expect(tried).toHaveLength(253);
  expect(tried.every((h) => h.startsWith('192.168.50.'))).toBe(true);
  tried.length = 0;
  expect(await findTvs({ self: '8.8.8.8', open })).toEqual([]);
  expect(tried).toEqual([]);
});

it('stays quiet when the phone is not on Wi-Fi', async () => {
  wifi = null;
  await expect(store.search()).rejects.toThrow('home Wi-Fi');
  await expect(store.connect(IP)).rejects.toThrow('home Wi-Fi');
  expect(store.get().searching).toBe(false);
  expect(tv.sockets.size).toBe(0);
});

it('sends nothing to a different device that took over the address', async () => {
  await store.connect(IP);
  store.pause();
  serial = 'OTHER';
  tv.commands.length = 0;
  await expect(store.typeText('secret')).rejects.toThrow('different device');
  expect(tv.commands.join()).not.toContain('secret');
  expect(saved?.serial).toBe('CUBE1');
  // Asking for the saved TV by hand is no reason to trust something else.
  await expect(store.connect(IP)).rejects.toThrow('different device');
  expect(saved?.serial).toBe('CUBE1');
  store.forget();
  await store.connect(IP);
  expect(saved?.serial).toBe('OTHER');
});

it('never asks the TV for approval again on its own', async () => {
  await store.connect(IP);
  store.pause();
  tv.trusted.length = 0;
  await store.resume();
  expect(store.get().error).toMatch('no longer recognizes');
  expect(tv.prompts).toBe(1);
  await store.connect(IP);
  expect(tv.prompts).toBe(2);
});

it('caps what an oversized app list can store', () => {
  const many = Array.from({ length: 5000 }, (_, i) => `package:a.b${i}`).join('\n');
  expect(buildAppList(many, many + '\n' + many)).toHaveLength(200);
});

it('stops searching when the app leaves the screen', async () => {
  let probes = 0;
  store = createTvStore(
    {
      open: async () => {
        probes++;
        await new Promise((r) => setTimeout(r, 5));
        throw new Error('nothing');
      },
      wifiAddress: async () => wifi,
      key: async () => key,
      load: async () => null,
      save: async () => {},
      loadRemote: async () => null,
      saveRemote: async () => {},
    },
    [],
  );
  void store.search();
  await until(() => probes > 32);
  store.pause();
  await new Promise((r) => setTimeout(r, 20));
  const after = probes;
  await new Promise((r) => setTimeout(r, 60));
  expect(probes).toBe(after);
  expect(store.get().searching).toBe(false);
});

it('records the app on the TV screen, but never the home screen', async () => {
  await store.connect(IP);
  screen = [
    '  mCurrentFocus=Window{1f2 u0 PopupWindow:3c}',
    '  mFocusedApp=AppWindowToken{9 token=Token{8 ActivityRecord{7 u0 org.example.game/.Main t12}}}',
  ].join('\n');
  expect(await store.currentApp()).toBe('org.example.game');
  screen =
    '  mCurrentFocus=Window{1 u0 com.amazon.tv.launcher/com.amazon.tv.launcher.ui.HomeActivity}';
  await expect(store.currentApp()).rejects.toThrow('Open the app on the TV first');
  screen = '  mCurrentFocus=Window{1 u0 a.b;reboot/x}';
  await expect(store.currentApp()).rejects.toThrow('Open the app on the TV first');
});

it('falls back to the other ID an app goes by, and remembers it', async () => {
  await store.connect(IP);
  const prime = () => store.get().remote.apps.find((a) => a.name === 'Prime Video')!;
  expect(prime().id).toBe('com.amazon.firebat');
  await store.launch(prime());
  expect(prime().id).toBe('com.amazon.avod');
});

it('adds, corrects, moves and removes app buttons, and keeps them', async () => {
  const names = () => store.get().remote.apps.map((a) => a.name);
  expect(names()).toEqual(['Netflix', 'Prime Video', 'YouTube', 'HBO Max', 'Paramount+']);
  store.addApp({ id: 'org.example.game', name: ' Game ' });
  store.addApp({ id: 'com.other.paramount', name: 'paramount+' });
  expect(store.get().remote.apps.slice(4)).toEqual([
    { id: 'com.other.paramount', name: 'paramount+' },
    { id: 'org.example.game', name: 'Game' },
  ]);
  store.renameApp('org.example.game', 'Netflix'); // Same name on purpose: neither may vanish.
  expect(names()).toHaveLength(6);
  store.renameApp('org.example.game', 'Game');
  store.moveApp('org.example.game', -1);
  store.moveApp('com.netflix.ninja', -1);
  store.removeApp('com.wbd.stream');
  expect(names()).toEqual(['Netflix', 'Prime Video', 'YouTube', 'Game', 'paramount+']);
  store.forget();
  store = makeStore();
  await store.resume();
  expect(names()).toEqual(['Netflix', 'Prime Video', 'YouTube', 'Game', 'paramount+']);
});

describe('settings and sleep', () => {
  const opened = () => tv.commands.filter((c) => c.startsWith('am start'));
  beforeEach(async () => {
    await store.connect(IP);
  });

  it('opens a settings page', async () => {
    await store.openSettings('sound');
    expect(opened()).toEqual(['am start -a android.settings.SOUND_SETTINGS 2>&1']);
  });

  it('falls back to the main page, then says how to get there', async () => {
    missing = /SOUND/;
    await store.openSettings('sound');
    expect(opened()).toHaveLength(2);
    missing = /start/;
    await expect(store.openSettings('main')).rejects.toThrow("Settings didn't open");
  });

  /** Runs the command in a real shell, with a pretend TV in this state. */
  const sentWhen = (state: string) => {
    const command = tv.commands.filter((c) => c.startsWith('case')).at(-1)!;
    const stand = `dumpsys() { printf '  mWakefulnessChanging=false\\n  ${state}\\n'; }; input() { echo "$*"; }; `;
    return execFileSync('sh', ['-c', stand + command], { encoding: 'utf8' }).trim();
  };

  it('Power switches off a TV that is on, and on one that is asleep', async () => {
    await store.press('power');
    expect(sentWhen('mWakefulness=Awake')).toBe('keyevent 223');
    expect(sentWhen('mWakefulness=Dreaming')).toBe('keyevent 223');
    expect(sentWhen('mWakefulness=Asleep')).toBe('keyevent 224 3');
    expect(sentWhen('')).toBe('keyevent 26');
  });

  it('Wake never switches the TV off or leaves what is playing', async () => {
    await store.press('wake');
    expect(sentWhen('mWakefulness=Awake')).toBe('keyevent 224');
    expect(sentWhen('mWakefulness=Asleep')).toBe('keyevent 224 3');
    expect(sentWhen('')).toBe('keyevent 224');
  });

  it('tapping Power twice in a hurry switches once, and later keys come after it', async () => {
    tv.delayMs = 60;
    const all = [
      store.press('up'),
      store.press('power'),
      store.press('power'),
      store.press('down'),
    ];
    await Promise.all(all);
    const sent = tv.commands.filter((c) => /^(case|input)/.test(c));
    expect(sent.map((c) => c.split(' ')[0])).toEqual(['input', 'case', 'input']);
    expect(sent[2]).toBe('input keyevent 20');
    await store.press('power');
    expect(tv.commands.filter((c) => c.startsWith('case'))).toHaveLength(2);
  });

  it('puts the TV to sleep when the timer ends', async () => {
    await store.setSleep(0.003);
    expect(store.get().sleepAt).toBeGreaterThan(Date.now());
    expect(inputs()).toEqual([]);
    await until(() => store.get().sleepAt === null);
    expect(inputs()).toEqual(['input keyevent 223']);
  });

  it('reconnects first if the link was dropped', async () => {
    await store.setSleep(0.003);
    store.pause();
    await until(() => store.get().sleepAt === null);
    expect(inputs()).toEqual(['input keyevent 223']);
  });

  it('a new time replaces the old one, and switching the TV off by hand ends it', async () => {
    await store.setSleep(0.002);
    await store.setSleep(60);
    await new Promise((r) => setTimeout(r, 200));
    expect(inputs()).toEqual([]);
    await store.press('power');
    expect(store.get().sleepAt).toBeNull();
    await store.setSleep(0.002);
    await store.setSleep(null);
    await new Promise((r) => setTimeout(r, 200));
    expect(tv.commands.filter((c) => c.startsWith('case'))).toHaveLength(1);
    expect(inputs()).toEqual([]);
    store.forget();
    await expect(store.setSleep(15)).rejects.toThrow('Connect your Fire TV first.');
  });

  it('opens a favorite show in its app, or at least the app', async () => {
    const netflix = { id: 'https://www.netflix.com/title/80057281', name: 'YouTube' };
    await store.addApp(netflix);
    expect(store.get().remote.apps.filter((a) => a.name === 'YouTube')).toHaveLength(2);
    await store.launch(netflix);
    expect(opened()[0]).toMatch(
      /^am start -n com\.netflix\.ninja\/\.MainActivity .*netflix:\/\/title\/80057281 /,
    );
    const hbo = { id: 'https://play.hbomax.com/show/14f9834d-bc23', name: 'Show' };
    await store.launch(hbo);
    expect(opened()[1]).toBe(
      "am start -a android.intent.action.VIEW -d 'https://play.hbomax.com/show/14f9834d-bc23' -p com.wbd.stream 2>&1",
    );
    // The TV repeats the link, and a title may contain a word that sounds like a failure.
    const error = { id: 'https://www.hulu.com/series/trial-and-error-1', name: 'Trial & Error' };
    await expect(store.launch(error)).resolves.not.toThrow();
    expect(inputs()).toHaveLength(0);
    missing = /netflix/;
    await expect(store.launch(netflix)).rejects.toThrow("Netflix opened, but it didn't accept");
    expect(inputs()).toHaveLength(1);
    await expect(
      store.launch({ id: "https://www.hulu.com/x';reboot'", name: 'x' }),
    ).rejects.toThrow("can't be opened");
  });
});
