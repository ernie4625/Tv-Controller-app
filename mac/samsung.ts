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
  /** How long to keep trying to reach the TV. */
  patienceMs?: number;
  lateMs?: number;
  pingMs?: number;
};

/** A press held up longer than this is dropped, or impatient taps would all land at once. */
const LATE_MS = 3000;
/** A refusal this quick came from the TV itself, not from someone reading its question. */
const AUTOMATIC_MS = 1000;
const LOOK_AGAIN_MS = 60000;
const AGAIN_MS = 400;
const PING_MS = 10000;
const RECENT_MS = 60000;
/** How long an unused link stays open: longer when the TV proves now and then that it's there. */
const IDLE_MS = 60000;
const IDLE_ALIVE_MS = 10 * 60000;

class Refused extends Error {}
class NoAnswer extends Error {}
/** The TV itself said no or left it open, and may have asked the user. Calling again would ask again. */
const isAnswer = (e: unknown) => e instanceof Refused || e instanceof NoAnswer;

const OFF =
  "Can't reach your Samsung TV. Check that it's on. If it is, set it up again: tap the TV's name at the top.";
const CONNECTING = 'Still connecting to your Samsung TV. Try again in a few seconds.';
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
  const patienceMs = o.patienceMs ?? 12000;
  const lateMs = o.lateMs ?? LATE_MS;
  let saved = readSaved(o.read());
  let link: Promise<Link> | null = null;
  let tail: Promise<unknown> = Promise.resolve();
  let idle: ReturnType<typeof setTimeout> | undefined;
  let looked = -Infinity;
  /** Changes when a link, or the wait for one, is given up. */
  let round = 0;
  /** Why the last try to reach the TV failed, until one works. */
  let why: { error: unknown; at: number } | null = null;
  /** Someone pressed a button while the TV was being called, so a failure has been noticed. */
  let awaited = false;
  /** Setups in progress. The TV may be asking the user, and a second call would ask again. */
  let settingUp = 0;
  /** The TV answers our pings on this link. */
  let answers = false;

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
      let opened = false;
      const fail = (e: Error) => {
        clearTimeout(late);
        // A TV that takes the call and then hangs up has still answered.
        reject(opened && !(e instanceof Refused) ? new NoAnswer() : e);
        socket.terminate();
      };
      const late = setTimeout(() => fail(new NoAnswer()), waitMs);
      socket.on('open', () => (opened = true));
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
    round++;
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
    idle = setTimeout(hangUp, answers ? IDLE_ALIVE_MS : (o.idleMs ?? IDLE_MS));
  };
  const keep = (mine: Promise<Link>) => {
    clearTimeout(idle); // It was for the link before this one.
    link = mine;
    answers = false;
    mine.then(
      ({ socket }) => {
        if (link !== mine) return;
        hangUpLater();
        let heard = true;
        const beat = setInterval(() => {
          // Only a TV that used to answer can be judged by its silence.
          if (answers && !heard) socket.terminate();
          else socket.ping();
          heard = false;
        }, o.pingMs ?? PING_MS);
        socket.on('pong', () => {
          heard = true;
          if (answers || link !== mine) return;
          answers = true;
          hangUpLater();
        });
        socket.on('close', () => {
          clearInterval(beat);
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

  /**
   * Keeps trying for a while: a TV that was just switched on, or whose Wi-Fi dozed off, misses the
   * first calls. Not after an answer, though: it may have asked the user something, and trying again
   * would ask again.
   */
  const knock = async (tv: Saved): Promise<Link> => {
    const mine = round;
    const until = Date.now() + patienceMs;
    for (;;) {
      if (mine !== round || saved?.id !== tv.id) throw new Error('no longer wanted');
      try {
        const left = until - Date.now();
        return await open(saved.ip, saved.secure, saved.token, Math.max(answerMs, left));
      } catch (e) {
        if (isAnswer(e) || Date.now() > until) throw e;
        if (saved) lookAgain(saved).catch(() => {});
        await new Promise((r) => setTimeout(r, AGAIN_MS));
      }
    }
  };

  const reach = (tv: Saved): Promise<Link> => {
    if (link) return link;
    const mine = knock(tv);
    const asked = round;
    awaited = false;
    keep(mine);
    mine
      .then(
        ({ token }) => {
          if (asked !== round) return;
          why = null;
          if (saved?.id === tv.id && token !== saved.token) save({ ...saved, token });
        },
        (e) => {
          if (asked === round && (awaited || isAnswer(e))) why = { error: e, at: Date.now() };
        },
      )
      .catch(() => {
        // Not saved: the TV may ask again next time.
      });
    return mine;
  };

  /** As `reach`, but replaces a link that is on its way out. */
  const reachOpen = async (tv: Saved): Promise<Link> => {
    const mine = reach(tv);
    awaited = true;
    const made = await mine;
    if (made.socket.readyState === made.socket.OPEN) return made;
    if (link === mine) link = null;
    made.socket.terminate();
    const next = reach(tv);
    awaited = true;
    return next;
  };

  /** The link, if it's there soon enough for a press made at `asked`. */
  const soon = async (asked: number): Promise<Link> => {
    if (!saved) throw new CommandError('Set up your Samsung TV first.');
    // The answer to an earlier press counts for the ones that waited behind it.
    if (why && isAnswer(why.error) && why.at >= asked) throw explain(why.error);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(
        // Trying goes on, so the next press may work. Unless it just went on and on for nothing.
        () => {
          const recent = why && Date.now() - why.at < RECENT_MS;
          reject(recent ? explain(why!.error) : new CommandError(CONNECTING));
        },
        Math.max(0, asked + lateMs - Date.now()),
      );
    });
    try {
      return await Promise.race([reachOpen(saved), late]);
    } catch (e) {
      throw e instanceof CommandError ? e : explain(e);
    } finally {
      clearTimeout(timer);
    }
  };

  const setUp = async (ip: string, otherWay: boolean): Promise<string> => {
    if (!isHomeAddress(ip)) throw new CommandError("That isn't a home network address.");
    const tv = await describe(ip);
    if (!tv) {
      throw new CommandError(
        `No Samsung TV answered at ${ip}. Check that the TV is on, and look up its address again.`,
      );
    }
    hangUp();
    const { id, name } = tv;
    let problem: unknown;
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
          why = null;
          keep(Promise.resolve(made));
          return name;
        }
        made.socket.terminate();
        problem ??= new Refused();
      } catch (e) {
        made?.socket.terminate();
        // The more telling of the two problems: the other port often doesn't exist.
        if (!(problem instanceof Refused)) problem = e;
        if (isAnswer(e) && Date.now() - since > Math.min(AUTOMATIC_MS, approveMs / 2)) break;
      }
    }
    if (other && !isAnswer(problem)) {
      throw new CommandError(NEITHER);
    }
    throw explain(problem);
  };

  return {
    linked: () => saved?.name ?? null,

    find,

    async link(ip, otherWay) {
      settingUp++;
      try {
        return await setUp(ip, otherWay);
      } finally {
        settingUp--;
      }
    },

    unlink() {
      hangUp();
      why = null;
      save(null);
    },

    warm() {
      // Not when the TV said no or left a question open: that would bring its question up again.
      if (!saved || settingUp || isAnswer(why?.error)) return;
      if (link) hangUpLater();
      reach(saved).catch(() => {});
    },

    press(key) {
      const asked = Date.now();
      const sent = tail.then(async () => {
        const { socket } = await soon(asked);
        if (socket.readyState !== socket.OPEN) throw new CommandError(CONNECTING);
        click(socket, KEYS[key]);
        hangUpLater();
        await new Promise((r) => setTimeout(r, gapMs));
      });
      tail = sent.catch(() => {});
      return sent;
    },
  };
}
