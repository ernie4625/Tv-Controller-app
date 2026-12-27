import { idsFor, DEFAULT_APPS } from '@/firetv/apps';
import { CommandError } from '@/firetv/errors';

import type { TvState, TvStore } from './tv';
import { REFUSED, type Ask, type FromMac, type Method } from './web-protocol';

const RETRY_MS = [300, 1000, 2000, 4000];
/** Longer than any single command to the TV. Connecting waits for a person, so it isn't limited. */
const ANSWER_MS = 40000;
/** A Mac that is asleep or off Wi-Fi goes silent without closing anything, so ask now and then. */
const PING_MS = 2000;
const LINK_MS = 5000;
const NO_MAC =
  "Can't reach CouchPilot on your Mac. Check that the Mac is on, and that this iPhone is on your home Wi-Fi.";
const BAD_LINK =
  'This link no longer works. On your Mac, open http://localhost:8055/setup and scan the code again.';

type Waiting = { resolve: (v: unknown) => void; reject: (e: Error) => void };

/** The secret that came with the scanned link. Kept, in case the address loses it later. */
export function pageSecret(): string {
  const given = new URLSearchParams(location.search).get('k');
  try {
    if (given) localStorage.setItem('k', given);
    return given ?? localStorage.getItem('k') ?? '';
  } catch {
    return given ?? '';
  }
}

/** The same store the app has, but mirrored from the Mac, which does the actual work. */
export function createWebStore(
  o: { secret: string; open: () => WebSocket },
  retryMs: readonly number[] = RETRY_MS,
  pingMs = PING_MS,
  linkMs = LINK_MS,
): TvStore {
  let state: TvState = {
    ready: false,
    tv: null,
    remote: { apps: DEFAULT_APPS, finish: 'green' },
    status: 'connecting',
    error: null,
    log: [],
    searching: false,
    found: [],
    sleepAt: null,
    television: null,
  };
  let socket: WebSocket | null = null;
  /** Resolves once the Mac has sent its first state. */
  let link: Promise<WebSocket> | null = null;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let watch: ReturnType<typeof setInterval> | undefined;
  /** Stops waiting for a link that is still being made. */
  let quit = () => {};
  /** How far the Mac's clock is ahead of ours. */
  let ahead = -Infinity;
  let tries = 0;
  let nextId = 1;
  const waiting = new Map<number, Waiting>();
  const listeners = new Set<() => void>();

  const set = (next: TvState) => {
    state = next;
    listeners.forEach((l) => l());
  };

  /** Ends the link. Anyone still waiting gets `why`; when it's empty, nothing is shown. */
  const drop = (why: string) => {
    clearTimeout(retry);
    clearInterval(watch);
    watch = undefined;
    const old = socket;
    quit();
    socket = null;
    link = null;
    old?.close();
    waiting.forEach((w) => w.reject(new CommandError(why)));
    waiting.clear();
  };

  const reach = (): Promise<WebSocket> => {
    if (link) return link;
    clearTimeout(retry);
    const mine = o.open();
    socket = mine;
    ahead = -Infinity;
    link = new Promise((resolve, reject) => {
      quit = () => {
        clearTimeout(late);
        reject(new CommandError(''));
      };
      let heard = true;
      const lost = (refused: boolean) => {
        clearTimeout(late);
        const error = refused ? BAD_LINK : NO_MAC;
        reject(new CommandError(error));
        if (socket !== mine) return;
        drop(error);
        set({ ...state, status: 'error', error, searching: false });
        if (!refused) {
          const wait = retryMs[Math.min(tries++, retryMs.length - 1)];
          retry = setTimeout(() => void reach().catch(() => {}), wait);
        }
      };
      const late = setTimeout(() => lost(false), linkMs);
      const check = () => {
        if (!heard) {
          lost(false);
          return;
        }
        heard = false;
        mine.send(JSON.stringify({ ping: true }));
      };
      mine.onopen = () => mine.send(JSON.stringify({ hello: o.secret }));
      mine.onmessage = (e) => {
        if (socket !== mine) return;
        heard = true;
        const m = JSON.parse(String(e.data)) as FromMac;
        // The quickest message gives the best estimate.
        if ('now' in m) ahead = Math.max(ahead, m.now - Date.now());
        if ('pong' in m) return;
        if ('state' in m) {
          tries = 0;
          clearTimeout(late);
          watch ??= setInterval(check, pingMs);
          set(m.state);
          resolve(mine);
          return;
        }
        const w = waiting.get(m.id);
        waiting.delete(m.id);
        if ('error' in m) w?.reject(new CommandError(m.error));
        else w?.resolve(m.result);
      };
      mine.onerror = () => {}; // `onclose` always follows.
      mine.onclose = (e) => lost(e.code === REFUSED);
    });
    return link;
  };

  const ask = async (method: Method, ...args: unknown[]): Promise<never> => {
    // Without a wait when already linked, so quick presses keep their order.
    const asked = Date.now();
    const s = watch && socket?.readyState === 1 ? socket : await reach();
    const id = nextId++;
    return new Promise<never>((resolve, reject) => {
      const patient = ['connect', 'search', 'findTelevisions', 'linkTelevision'].includes(method);
      const timer = patient
        ? undefined
        : setTimeout(() => {
            waiting.delete(id);
            reject(new CommandError(NO_MAC));
          }, ANSWER_MS);
      const settle =
        <T>(f: (v: T) => void) =>
        (v: T) => {
          clearTimeout(timer);
          f(v);
        };
      waiting.set(id, {
        resolve: settle(resolve as (v: unknown) => void),
        reject: settle(reject),
      });
      s.send(JSON.stringify({ id, method, args, at: asked + ahead } satisfies Ask));
    });
  };
  /** For changes with nothing to wait for; the new state shows whether they worked. */
  const tell = (method: Method, ...args: unknown[]) => void ask(method, ...args).catch(() => {});

  return {
    get: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    async resume() {
      tries = 0;
      await reach().catch(() => {});
    },
    /** iOS freezes hidden pages; a fresh link on return beats a dead one. The Mac stays connected. */
    pause() {
      drop('');
      set({ ...state, status: 'off', searching: false });
    },
    connect: (ip) => ask('connect', ip),
    cancel: () => tell('cancel'),
    forget: () => tell('forget'),
    search: () => ask('search'),
    press: (key) => ask('press', key),
    typeText: (text) => ask('typeText', text),
    launch: (app) => ask('launch', app),
    openSettings: (page) => ask('openSettings', page),
    setSleep: (minutes) => ask('setSleep', minutes),
    currentApp: () => ask('currentApp'),
    refreshApps: () => ask('refreshApps'),
    buttonFor: (id) => state.remote.apps.find((a) => idsFor(a).includes(id)),
    addApp: (app) => ask('addApp', app),
    renameApp: (id, name) => ask('renameApp', id, name),
    correctApp: (id, to) => tell('correctApp', id, to),
    removeApp: (id) => tell('removeApp', id),
    moveApp: (id, by) => tell('moveApp', id, by),
    setFinish: (finish) => tell('setFinish', finish),
    pressTelevision: (key) => ask('pressTelevision', key),
    findTelevisions: () => ask('findTelevisions'),
    linkTelevision: (ip, otherWay) => ask('linkTelevision', ip, otherWay),
    unlinkTelevision: () => ask('unlinkTelevision'),
  };
}
