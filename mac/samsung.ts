import { get, type IncomingMessage } from 'http';
import { get as getSecure } from 'https';
import { WebSocket } from 'ws';

import { CommandError } from '../src/firetv/errors';
import { findTvs, isHomeAddress } from '../src/firetv/scan';
import type { OpenSocket } from '../src/firetv/socket';
import type { Television, TelevisionKey } from '../src/store/television';

/** Samsung's own network remote, in TVs from 2016 on. The secure port came later and uses a token. */
const PORT = 8001;
const SECURE_PORT = 8002;
const KEYS: Record<TelevisionKey, string> = {
  volumeUp: 'KEY_VOLUP',
  volumeDown: 'KEY_VOLDOWN',
  mute: 'KEY_MUTE',
  up: 'KEY_UP',
  down: 'KEY_DOWN',
  left: 'KEY_LEFT',
  right: 'KEY_RIGHT',
  select: 'KEY_ENTER',
  back: 'KEY_RETURN',
  home: 'KEY_HOME',
  menu: 'KEY_MENU',
  source: 'KEY_SOURCE',
  exit: 'KEY_EXIT',
};

type Saved = { ip: string; id: string; name: string; secure: boolean; token?: string };
type Link = { socket: WebSocket; token?: string };

export type SamsungOptions = {
  read: () => string | null;
  write: (text: string | null) => void;
  self: () => string | null;
  open: OpenSocket;
  /** Tests point home addresses at a pretend TV. */
  at?: (ip: string, port: number) => string;
  /** How long the user has to find the remote and choose Allow. */
  approveMs?: number;
  answerMs?: number;
  /** Leaves the TV time to act on each press, and to complain about the first ones. */
  gapMs?: number;
  settleMs?: number;
  idleMs?: number;
};

/** A press held up longer than this is dropped, or impatient taps would all land at once. */
const LATE_MS = 3000;
/** A refusal this quick came from the TV itself, not from someone reading its question. */
const AUTOMATIC_MS = 1000;
const LOOK_AGAIN_MS = 60000;

class Refused extends Error {}
class NoAnswer extends Error {}

const OFF =
  "Can't reach your Samsung TV. Check that it's on. If it is, set it up again: tap the TV's name at the top.";
const DENIED =
  "Your Samsung TV didn't allow it. Try again and choose Allow on the TV. If it doesn't ask, look for Device Connection Manager in the TV's settings.";
const NEITHER =
  "The other way didn't work either. If the TV asked and you chose Allow, tap Set up again. If not, show Claude this message.";
const ASKING =
  "Your Samsung TV didn't answer. If it's asking to allow CouchPilot, choose Allow, then try again.";

const explain = (e: unknown) =>
  new CommandError(e instanceof Refused ? DENIED : e instanceof NoAnswer ? ASKING : OFF);

const parse = (raw: string | null): Record<string, unknown> | null => {
  try {
    const v: unknown = JSON.parse(raw ?? 'null');
    return typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
};

/** Whatever answers may not be a TV: turning a hostile object into text would crash the helper. */
const text = (v: unknown) =>
  typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' ? String(v) : '';

function readSaved(raw: string | null): Saved | null {
  const v = parse(raw);
  const good =
    v &&
    typeof v.ip === 'string' &&
    isHomeAddress(v.ip) &&
    typeof v.id === 'string' &&
    typeof v.name === 'string' &&
    typeof v.secure === 'boolean' &&
    (v.token === undefined || typeof v.token === 'string');
  return good ? (v as Saved) : null;
}

export function createSamsung(o: SamsungOptions): Television {
  const at = o.at ?? ((ip: string, port: number) => `${ip}:${port}`);
  const approveMs = o.approveMs ?? 45000;
  const answerMs = o.answerMs ?? 4000;
  const gapMs = o.gapMs ?? 90;
  const settleMs = o.settleMs ?? 1800;
  let saved = readSaved(o.read());
  let link: Promise<Link> | null = null;
  let tail: Promise<unknown> = Promise.resolve();
  let idle: ReturnType<typeof setTimeout> | undefined;
  let looked = -Infinity;

  const save = (next: Saved | null) => {
    o.write(next && JSON.stringify(next));
    saved = next; // Only once it's really kept.
  };

  /** What's at this address, or null when it isn't a Samsung TV that answers. */
  const describe = async (ip: string) => (await ask(ip, false)) ?? (await ask(ip, true));
  const ask = (ip: string, overSecure: boolean) =>
    new Promise<{ ip: string; id: string; name: string; secure: boolean } | null>((resolve) => {
      const url = `://${at(ip, overSecure ? SECURE_PORT : PORT)}/api/v2/`;
      const options = { rejectUnauthorized: false }; // See `open`. Nothing of ours is sent.
      const answered = (res: IncomingMessage) => {
        let body = '';
        res.on('data', (d) => {
          body += d;
          if (body.length > 65536) req.destroy();
        });
        res.on('error', () => resolve(null));
        res.on('close', () => {
          const info = parse(body);
          const device = info?.device as Record<string, unknown> | undefined;
          const id = info?.id ?? device?.id ?? device?.duid;
          if (typeof id !== 'string' || !/samsung/i.test(text(device?.type ?? info?.type))) {
            resolve(null);
            return;
          }
          const name = text(info?.name ?? device?.name).replace(/^\[TV\]\s*/, '');
          resolve({
            ip,
            id: id.slice(0, 100),
            name: name.slice(0, 40) || 'Samsung TV',
            secure: overSecure || text(device?.TokenAuthSupport) === 'true',
          });
        });
      };
      const req = overSecure
        ? getSecure(`https${url}`, options, answered)
        : get(`http${url}`, answered);
      // Something that isn't a TV may answer in ways that never end the request.
      const giveUp = () => {
        req.destroy();
        resolve(null);
      };
      const late = setTimeout(giveUp, answerMs);
      req.on('upgrade', (_, socket) => {
        socket.destroy();
        giveUp();
      });
      req.on('error', () => resolve(null));
      req.on('close', () => clearTimeout(late));
    });

  const find = async () => {
    const self = o.self();
    if (!self) throw new CommandError('Your Mac is not on your home network.');
    const [plain, secure] = await Promise.all(
      [PORT, SECURE_PORT].map((port) => findTvs({ open: o.open, self, port, timeoutMs: 2000 })),
    );
    const ips = [...new Set([...plain, ...secure])];
    const televisions = (await Promise.all(ips.map(describe))).filter((t) => t !== null);
    return {
      televisions,
      others: ips.filter((ip) => !televisions.some((t) => t.ip === ip)),
      network: self.replace(/\.\d+$/, ''),
    };
  };

  /** Resolves once the TV accepts us, which the first time waits for someone to choose Allow. */
  const open = (ip: string, secure: boolean, token: string | undefined, waitMs: number) =>
    new Promise<Link>((resolve, reject) => {
      const query = new URLSearchParams({ name: Buffer.from('CouchPilot').toString('base64') });
      if (secure && token) query.set('token', token);
      const where = at(ip, secure ? SECURE_PORT : PORT);
      const socket = new WebSocket(
        `${secure ? 'wss' : 'ws'}://${where}/api/v2/channels/samsung.remote.control?${query}`,
        {
          handshakeTimeout: answerMs,
          perMessageDeflate: false,
          maxPayload: 1024 * 1024,
          // The TV signs its own certificate, so there is nobody to check it with. All that passes
          // here is button presses and a token that only this TV accepts.
          rejectUnauthorized: false,
        },
      );
      const fail = (e: Error) => {
        clearTimeout(late);
        reject(e);
        socket.terminate();
      };
      const late = setTimeout(() => fail(new NoAnswer()), waitMs);
      socket.on('error', fail);
      socket.on('close', () => fail(new Error('closed')));
      socket.on('message', (data) => {
        const m = parse(data.toString());
        if (m?.event === 'ms.channel.unauthorized') fail(new Refused());
        else if (m?.event === 'ms.channel.timeOut') fail(new NoAnswer());
        else if (m?.event === 'ms.channel.connect') {
          clearTimeout(late);
          const given = text((m.data as { token?: unknown } | null | undefined)?.token);
          resolve({ socket, token: given.slice(0, 100) || token });
        }
      });
    });

  const click = (socket: WebSocket, key: string) =>
    socket.send(
      JSON.stringify({
        method: 'ms.remote.control',
        params: { Cmd: 'Click', DataOfCmd: key, Option: 'false', TypeOfRemote: 'SendRemoteKey' },
      }),
    );

  /** Some TVs accept the connection but not the presses, and say so only after one. */
  const obeys = (socket: WebSocket) =>
    new Promise<boolean>((resolve) => {
      const done = (ok: boolean) => {
        clearTimeout(timer);
        resolve(ok);
      };
      const timer = setTimeout(() => done(true), settleMs);
      socket.on('close', () => done(false));
      socket.on('message', (data) => {
        const event = parse(data.toString())?.event;
        if (event === 'ms.error' || event === 'ms.channel.unauthorized') done(false);
      });
      // Slowly enough to see, and back to where it was.
      const steps = [KEYS.volumeUp, KEYS.volumeUp, KEYS.volumeDown, KEYS.volumeDown];
      steps.forEach((key, i) =>
        setTimeout(
          () => {
            if (socket.readyState === socket.OPEN) click(socket, key);
          },
          (i * settleMs) / 5,
        ),
      );
    });

  const hangUp = () => {
    clearTimeout(idle);
    const old = link;
    link = null;
    void old?.then(
      (l) => l.socket.close(),
      () => {},
    );
  };
  /** A link left open could die unnoticed when the TV is switched off, and swallow a press. */
  const hangUpLater = () => {
    clearTimeout(idle);
    idle = setTimeout(hangUp, o.idleMs ?? 60000);
  };
  const keep = (mine: Promise<Link>) => {
    clearTimeout(idle); // It was for the link before this one.
    link = mine;
    mine.then(
      ({ socket }) => {
        if (link !== mine) return;
        hangUpLater();
        socket.on('close', () => {
          if (link === mine) link = null;
        });
      },
      () => {
        if (link === mine) link = null;
      },
    );
  };

  /**
   * The router may have given the TV a new address. The next press then finds it there. Not for TVs
   * with a token: anything can claim to be the TV, and would be handed it.
   */
  const lookAgain = async (tv: Saved) => {
    if (tv.token || Date.now() - looked < LOOK_AGAIN_MS) return;
    looked = Date.now();
    const same = (await find()).televisions.find((t) => t.id === tv.id);
    if (saved === tv && same && same.ip !== tv.ip) save({ ...tv, ip: same.ip });
  };

  const reach = (tv: Saved): Promise<Link> => {
    if (link) return link;
    const mine = open(tv.ip, tv.secure, tv.token, answerMs);
    keep(mine);
    mine
      .then(
        ({ token }) => {
          if (saved === tv && token !== tv.token) save({ ...tv, token });
        },
        (e) => (e instanceof Refused ? undefined : lookAgain(tv)),
      )
      .catch(() => {
        // Not saved or not found: the press itself has already succeeded or failed.
      });
    return mine;
  };

  return {
    linked: () => saved?.name ?? null,

    find,

    async link(ip, otherWay) {
      if (!isHomeAddress(ip)) throw new CommandError("That isn't a home network address.");
      const tv = await describe(ip);
      if (!tv) {
        throw new CommandError(
          `No Samsung TV answered at ${ip}. Check that the TV is on, and look up its address again.`,
        );
      }
      hangUp();
      const { id, name } = tv;
      let why: unknown;
      // Never back to the way that just moved nothing: it would look as if it worked.
      const other = otherWay && saved?.id === id;
      const ways = other ? [!saved!.secure] : [tv.secure, !tv.secure];
      for (const secure of ways) {
        const since = Date.now();
        let made: Link | undefined;
        try {
          made = await open(ip, secure, undefined, approveMs);
          if (await obeys(made.socket)) {
            save({ ip, id, name, secure, token: made.token });
            hangUp();
            keep(Promise.resolve(made));
            return name;
          }
          made.socket.terminate();
          why ??= new Refused();
        } catch (e) {
          made?.socket.terminate();
          // The more telling of the two problems: the other port often doesn't exist.
          if (!(why instanceof Refused)) why = e;
          const answered = e instanceof Refused || e instanceof NoAnswer;
          if (answered && Date.now() - since > Math.min(AUTOMATIC_MS, approveMs / 2)) break;
        }
      }
      if (other && !(why instanceof Refused || why instanceof NoAnswer)) {
        throw new CommandError(NEITHER);
      }
      throw explain(why);
    },

    unlink() {
      hangUp();
      save(null);
    },

    async press(key) {
      if (!saved) throw new CommandError('Set up your Samsung TV first.');
      const asked = Date.now();
      let made: Link;
      try {
        made = await reach(saved);
      } catch (e) {
        throw explain(e);
      }
      if (Date.now() - asked > LATE_MS) {
        throw new CommandError('Your Samsung TV was slow to answer. Press again.');
      }
      const sent = tail.then(async () => {
        if (made.socket.readyState !== made.socket.OPEN) throw new CommandError(OFF);
        click(made.socket, KEYS[key]);
        await new Promise((r) => setTimeout(r, gapMs));
      });
      tail = sent.catch(() => {});
      hangUpLater();
      return sent;
    },
  };
}
