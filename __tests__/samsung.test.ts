import { createServer as createHttp, type Server } from 'http';
import { createServer as createHttps } from 'https';
import { connect, type AddressInfo } from 'net';
import forge from 'node-forge';
import { WebSocketServer, type WebSocket } from 'ws';

import type { OpenSocket } from '@/firetv/socket';
import type { Phone } from '@/store/phone';
import type { Television } from '@/store/television';
import { createTvStore } from '@/store/tv';

import { createSamsung, type SamsungOptions } from '../mac/samsung';

const IP = '192.168.1.40';
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

function certificate() {
  const keys = forge.pki.rsa.generateKeyPair(1024 * 2);
  const cert = forge.pki.createCertificate();
  cert.publicKey = keys.publicKey;
  cert.validity.notAfter = new Date(Date.now() + 1e9);
  cert.setSubject([{ name: 'commonName', value: 'SmartViewSDK' }]);
  cert.setIssuer([{ name: 'commonName', value: 'SmartViewSDK' }]);
  cert.sign(keys.privateKey, forge.md.sha256.create());
  return {
    key: forge.pki.privateKeyToPem(keys.privateKey),
    cert: forge.pki.certificateToPem(cert),
  };
}
const pem = certificate();

/** A pretend Samsung TV at one or more home addresses, with both of its ports. */
async function startSamsung() {
  const tv = {
    ip: IP,
    kind: 'Samsung SmartTV' as unknown,
    /** Answers like something else entirely. */
    odd: false,
    title: '[TV] Samsung 8 Series (65)' as unknown,
    token: 12345678 as unknown,
    tokens: false,
    /** What the person at the TV does. */
    choice: 'allow' as 'allow' | 'deny' | 'ignore',
    thinkMs: 20,
    /** Accepts connections on the plain port, but answers presses with an error. */
    deaf: false,
    /** Its secure port doesn't exist. */
    plainOnly: false,
    /** Not on the network yet. */
    asleep: false,
    /** Takes the call, then hangs up without a word. */
    curt: false,
    calls: 0,
    known: false,
    prompts: 0,
    keys: [] as string[],
    ports: [] as string[],
    links: new Set<WebSocket>(),
    at: (ip: string, port: number) =>
      !tv.asleep && ip === tv.ip && !(tv.plainOnly && port === 8002)
        ? `127.0.0.1:${portOf(port === 8001 ? http : https)}`
        : '127.0.0.1:1',
    stop: async () => {
      sockets.clients.forEach((c) => c.terminate());
      await Promise.all([http, https].map((s) => new Promise((r) => s.close(r))));
    },
  };
  const portOf = (s: Server) => (s.address() as AddressInfo).port;
  const http = createHttp((req, res) => {
    if (tv.odd) {
      req.socket.write(
        'HTTP/1.1 101 Switching Protocols\r\nUpgrade: x\r\nConnection: Upgrade\r\n\r\n',
      );
      return;
    }
    if (req.url !== '/api/v2/') return void res.writeHead(404).end();
    res.end(
      JSON.stringify({
        device: { type: tv.kind, ...(tv.tokens && { TokenAuthSupport: 'true' }) },
        id: 'uuid:tv-1',
        name: tv.title,
      }),
    );
  });
  const https = createHttps(pem);
  const sockets = new WebSocketServer({ noServer: true });
  for (const [server, secure] of [[http, false] as const, [https as Server, true] as const]) {
    server.on('upgrade', (req, socket, head) => {
      const url = new URL(req.url ?? '', 'http://tv');
      if (url.pathname !== '/api/v2/channels/samsung.remote.control') return void socket.destroy();
      sockets.handleUpgrade(req, socket, head, (s) => {
        tv.calls++;
        if (tv.curt) return void s.close();
        tv.ports.push(secure ? 'secure' : 'plain');
        tv.links.add(s);
        s.on('close', () => tv.links.delete(s));
        const say = (event: string, data?: object) => s.send(JSON.stringify({ event, data }));
        s.on('message', (d) => {
          const m = JSON.parse(d.toString());
          if (tv.deaf && !secure) say('ms.error', { message: 'No Authorized' });
          else if (m.method === 'ms.remote.control' && m.params.Cmd === 'Click')
            tv.keys.push(m.params.DataOfCmd);
        });
        if (tv.tokens && !secure) return void say('ms.channel.unauthorized');
        const named =
          Buffer.from(url.searchParams.get('name') ?? '', 'base64').toString() === 'CouchPilot';
        const accept = () => {
          tv.known = true;
          say('ms.channel.connect', tv.tokens ? { token: tv.token } : {});
        };
        if (named && (tv.tokens ? url.searchParams.get('token') === '12345678' : tv.known)) {
          return accept();
        }
        tv.prompts++;
        if (tv.choice === 'ignore') return;
        setTimeout(
          () => (tv.choice === 'allow' ? accept() : say('ms.channel.unauthorized')),
          tv.thinkMs,
        );
      });
    });
  }
  await Promise.all(
    [http, https].map((s) => new Promise<void>((r) => s.listen(0, '127.0.0.1', r))),
  );
  return tv;
}

let tv: Awaited<ReturnType<typeof startSamsung>>;
let file: string | null;
let made: Television[];
const openPort: OpenSocket = (host, port) =>
  new Promise((resolve, reject) => {
    const [h, p] = tv.at(host, port).split(':');
    const s = connect(Number(p), h);
    s.on('error', reject);
    s.on('connect', () =>
      resolve({ write() {}, onData() {}, onClose() {}, close: () => s.destroy() }),
    );
  });
const samsung = (more: Partial<SamsungOptions> = {}) => {
  const t = createSamsung({
    read: () => file,
    write: (text) => (file = text),
    self: () => '192.168.1.9',
    open: openPort,
    at: (ip, port) => tv.at(ip, port),
    approveMs: 400,
    answerMs: 200,
    gapMs: 5,
    settleMs: 60,
    patienceMs: 900,
    lateMs: 700,
    ...more,
  });
  made.push(t);
  return t;
};

beforeEach(async () => {
  file = null;
  made = [];
  tv = await startSamsung();
});
afterEach(async () => {
  made.forEach((t) => t.unlink());
  await tv.stop();
});

it('finds the TV, is allowed once, and changes its volume', async () => {
  const t = samsung();
  expect(t.linked()).toBeNull();
  expect(await t.find()).toMatchObject({
    televisions: [{ ip: IP, name: 'Samsung 8 Series (65)' }],
    others: [],
    network: '192.168.1',
  });
  expect(await t.link(IP, false)).toBe('Samsung 8 Series (65)');
  // Up and back down, to see that it obeys.
  expect(tv.keys).toEqual(['KEY_VOLUP', 'KEY_VOLUP', 'KEY_VOLDOWN', 'KEY_VOLDOWN']);
  tv.keys = [];
  await Promise.all([t.press('volumeUp'), t.press('volumeUp'), t.press('mute')]);
  await t.press('volumeDown');
  await wait(20);
  expect(tv.keys).toEqual(['KEY_VOLUP', 'KEY_VOLUP', 'KEY_MUTE', 'KEY_VOLDOWN']);
  expect(tv.ports).toEqual(['plain']);

  // After the Mac restarts.
  const later = samsung();
  expect(later.linked()).toBe('Samsung 8 Series (65)');
  await later.press('mute');
  await wait(20);
  expect(tv.keys.at(-1)).toBe('KEY_MUTE');
  expect(tv.prompts).toBe(1);
});

it('presses the buttons for its own menus', async () => {
  const t = samsung();
  await t.link(IP, false);
  tv.keys = [];
  for (const k of ['menu', 'down', 'right', 'select', 'back', 'source', 'exit'] as const) {
    await t.press(k);
  }
  await wait(20);
  expect(tv.keys.join(' ')).toBe(
    'KEY_MENU KEY_DOWN KEY_RIGHT KEY_ENTER KEY_RETURN KEY_SOURCE KEY_EXIT',
  );
});

it('uses the secure port and its token on TVs that want one', async () => {
  tv.tokens = true;
  await samsung().link(IP, false);
  expect(tv.ports).toEqual(['secure']);
  await samsung().press('volumeUp');
  await wait(20);
  expect(tv.keys.at(-1)).toBe('KEY_VOLUP');
  expect(tv.prompts).toBe(1);
});

it('tries the secure port when the plain one accepts us but not our presses', async () => {
  tv.deaf = true;
  await samsung().link(IP, false);
  expect(tv.ports).toEqual(['plain', 'secure']);
  expect(JSON.parse(file!).secure).toBe(true);
});

it('tries the other way when the user saw nothing move', async () => {
  await samsung().link(IP, false);
  await samsung().link(IP, true);
  expect(tv.ports).toEqual(['plain', 'secure']);
  expect(JSON.parse(file!).secure).toBe(true);
  await samsung().link(IP, true);
  expect(tv.ports).toEqual(['plain', 'secure', 'plain']);
});

it('never claims the other way worked when it does not exist', async () => {
  tv.plainOnly = true;
  const t = samsung();
  await t.link(IP, false);
  await expect(t.link(IP, true)).rejects.toThrow("The other way didn't work either.");
  expect(tv.ports).toEqual(['plain']);
  await t.press('mute');
  await wait(20);
  expect(tv.keys.at(-1)).toBe('KEY_MUTE');
});

it('says what to do when the TV was off, said no or got no answer', async () => {
  const t = samsung();
  await expect(t.press('mute')).rejects.toThrow('Set up your Samsung TV first.');
  await expect(t.link('8.8.8.8', false)).rejects.toThrow("isn't a home network address");
  await expect(t.link('192.168.1.77', false)).rejects.toThrow('No Samsung TV answered at');
  tv.choice = 'ignore';
  await expect(t.link(IP, false)).rejects.toThrow('choose Allow');
  expect(tv.prompts).toBe(1);
  tv.choice = 'deny';
  tv.thinkMs = 1100;
  await expect(samsung({ approveMs: 3000 }).link(IP, false)).rejects.toThrow("didn't allow it");
  expect(tv.prompts).toBe(2);
  expect(file).toBeNull();
});

it('ignores other devices that answer on the same port', async () => {
  tv.kind = 'Speaker';
  expect(await samsung().find()).toMatchObject({ televisions: [], others: [IP] });
  await expect(samsung().link(IP, false)).rejects.toThrow('No Samsung TV answered at');
  tv.odd = true;
  expect(await samsung().find()).toMatchObject({ televisions: [], others: [IP] });
});

it('reconnects after the TV drops the link, and lets go when unused', async () => {
  const t = samsung({ idleMs: 50 });
  await t.link(IP, false);
  await wait(120);
  expect(tv.links.size).toBe(0);
  await t.press('mute');
  tv.links.forEach((l) => l.terminate());
  await wait(20);
  await t.press('mute');
  expect(tv.links.size).toBe(1);
  await wait(120);
  expect(tv.links.size).toBe(0);
  await t.press('mute');
  await wait(20);
  expect(tv.keys.slice(-3)).toEqual(['KEY_MUTE', 'KEY_MUTE', 'KEY_MUTE']);
});

it('gets the press through when the TV needs a moment, and warns only while it tries', async () => {
  const t = samsung({ patienceMs: 1500 });
  await t.link(IP, false);
  tv.links.forEach((l) => l.terminate());
  tv.asleep = true;
  await wait(20);
  tv.keys = [];
  setTimeout(() => (tv.asleep = false), 200);
  await Promise.all([t.press('up'), t.press('down')]);
  await wait(20);
  expect(tv.keys).toEqual(['KEY_UP', 'KEY_DOWN']);

  tv.links.forEach((l) => l.terminate());
  tv.asleep = true;
  await wait(20);
  await expect(t.press('left')).rejects.toThrow('Still connecting');
  tv.asleep = false;
  await wait(500); // It went on trying, and never sends the press the user was told had failed.
  expect(tv.links.size).toBe(1);
  await t.press('right');
  await wait(20);
  expect(tv.keys).toEqual(['KEY_UP', 'KEY_DOWN', 'KEY_RIGHT']);
});

it('connects before the first press, but never brings the TV’s question back up', async () => {
  await samsung().link(IP, false);
  const t = samsung();
  t.warm();
  t.warm();
  await wait(100);
  expect(tv.ports).toEqual(['plain', 'plain']);
  await t.press('mute');
  expect(tv.ports).toHaveLength(2);

  tv.known = false; // Someone removed us in the TV's settings.
  tv.choice = 'deny';
  const refused = samsung();
  refused.warm();
  await wait(100);
  expect(tv.prompts).toBe(2);
  refused.warm();
  await wait(100);
  expect(tv.prompts).toBe(2);
});

it('asks the user once, however many presses were waiting', async () => {
  await samsung().link(IP, false);
  tv.known = false;
  tv.choice = 'deny';
  tv.thinkMs = 100;
  tv.prompts = 0;
  const t = samsung();
  const taps = (['up', 'up', 'down', 'select'] as const).map((k) => t.press(k));
  for (const tap of taps) await expect(tap).rejects.toThrow("didn't allow it");
  expect(tv.prompts).toBe(1);
});

it('leaves the TV alone while it is being set up again', async () => {
  const t = samsung();
  await t.link(IP, false);
  tv.links.forEach((l) => l.terminate());
  tv.known = false;
  tv.prompts = 0;
  tv.thinkMs = 150;
  await wait(20);
  const again = t.link(IP, false);
  await wait(60);
  t.warm();
  await again;
  expect(tv.prompts).toBe(1);
});

it('does not keep calling a TV that hangs up on us', async () => {
  await samsung().link(IP, false);
  tv.curt = true;
  tv.calls = 0;
  const t = samsung({ patienceMs: 1500 });
  t.warm();
  await wait(900);
  t.warm();
  await wait(100);
  expect(tv.calls).toBe(1);
});

it('says it is still connecting when only opening the remote had failed so far', async () => {
  await samsung().link(IP, false);
  tv.asleep = true;
  const t = samsung({ patienceMs: 100, lateMs: 100 });
  t.warm();
  await wait(700);
  await expect(t.press('up')).rejects.toThrow('Still connecting');
  await wait(700);
  await expect(t.press('up')).rejects.toThrow("Can't reach your Samsung TV");
});

it('replaces a link the TV is closing slowly', async () => {
  const t = samsung();
  await t.link(IP, false);
  tv.keys = [];
  const [old] = tv.links;
  old.pause();
  old.close(); // Our side answers, but the TV never finishes.
  await wait(50);
  await t.press('mute');
  await wait(20);
  expect(tv.keys).toEqual(['KEY_MUTE']);
  old.terminate();
});

it('keeps a link that proves it works, and replaces one that went silent', async () => {
  const t = samsung({ idleMs: 60, pingMs: 25 });
  await t.link(IP, false);
  await wait(200);
  expect(tv.links.size).toBe(1);
  tv.keys = [];
  const [old] = tv.links;
  old.pause(); // Gone without a word.
  await wait(120);
  await t.press('mute');
  await wait(20);
  expect(tv.keys).toEqual(['KEY_MUTE']);
  expect(tv.ports).toHaveLength(2);
  old.terminate();
});

it('never lets the last link’s idle timer close the next one', async () => {
  const t = samsung({ idleMs: 100 });
  await t.link(IP, false);
  await t.press('mute');
  tv.links.forEach((l) => l.terminate());
  await wait(60);
  await t.press('mute');
  await wait(60);
  expect(tv.links.size).toBe(1);
});

it('finds the TV again after the router gave it a new address', async () => {
  const t = samsung({ idleMs: 10 });
  await t.link(IP, false);
  await t.press('mute');
  await wait(50);
  tv.ip = '192.168.1.41';
  await t.press('mute');
  expect(JSON.parse(file!).ip).toBe('192.168.1.41');
});

it('never follows a TV with a token to another address, where anyone could claim to be it', async () => {
  tv.tokens = true;
  const t = samsung({ idleMs: 10 });
  await t.link(IP, false);
  await t.press('mute');
  await wait(50);
  tv.ip = '192.168.1.41';
  await expect(t.press('mute')).rejects.toThrow('Still connecting');
  await wait(500);
  await expect(t.press('mute')).rejects.toThrow('set it up again');
  expect(JSON.parse(file!).ip).toBe(IP);
});

it('survives hostile replies and a full disk', async () => {
  const trap = { toString: 1, valueOf: 1 };
  tv.kind = trap;
  expect(await samsung().find()).toMatchObject({ televisions: [], others: [IP] });
  tv.kind = 'Samsung SmartTV';
  tv.title = trap;
  expect(await samsung().find()).toMatchObject({ televisions: [{ name: 'Samsung TV' }] });
  tv.tokens = true;
  await samsung().link(IP, false);
  tv.token = trap;
  await samsung().press('mute');
  tv.token = 999;
  const full = samsung({
    idleMs: 10,
    write: () => {
      throw new Error('disk full');
    },
  });
  await full.press('mute');
  await wait(20);
  expect(tv.keys.at(-1)).toBe('KEY_MUTE');
  made.pop();

  file = null;
  tv.token = 12345678;
  const fresh = samsung({
    idleMs: 10,
    write: () => {
      throw new Error('disk full');
    },
  });
  made.pop();
  const before = tv.links.size;
  await expect(fresh.link(IP, false)).rejects.toThrow();
  expect(fresh.linked()).toBeNull();
  await wait(20);
  expect(tv.links.size).toBe(before);
});

it('starts clean when what was saved is damaged', () => {
  for (const bad of ['', '{', '[]', '{"ip":"8.8.8.8","id":"x","name":"x","secure":true}']) {
    file = bad;
    expect(samsung().linked()).toBeNull();
  }
});

it('takes only the volume presses, and never shows the token', async () => {
  tv.tokens = true;
  const never = () => Promise.reject(new Error('no'));
  const phone: Phone = {
    open: never,
    wifiAddress: async () => null,
    key: never,
    load: async () => null,
    save: async () => {},
    loadRemote: async () => null,
    saveRemote: async () => {},
    television: samsung(),
  };
  const store = createTvStore(phone, []);
  expect(store.get().television).toEqual({ linked: null });
  await expect(store.press('volumeUp')).rejects.toThrow('Connect your Fire TV first.');
  await store.linkTelevision(IP, false);
  expect(store.get().television).toEqual({ linked: 'Samsung 8 Series (65)' });
  expect(JSON.stringify(store.get())).not.toContain('12345678');
  await store.press('volumeUp');
  await expect(store.press('up')).rejects.toThrow('Connect your Fire TV first.');
  await store.unlinkTelevision();
  expect(file).toBeNull();
  await expect(store.press('mute')).rejects.toThrow('Connect your Fire TV first.');
});
