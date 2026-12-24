import { idsFor, DEFAULT_APPS } from '@/firetv/apps';
import { CommandError } from '@/firetv/errors';

import type { TvState, TvStore } from './tv';
import { REFUSED, type FromMac, type Method } from './web-protocol';

const RETRY_MS = [300, 1000, 2000, 4000];
/** Longer than any single command to the TV. Connecting waits for a person, so it isn't limited. */
const ANSWER_MS = 40000;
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
  };
  let socket: WebSocket | null = null;
  /** Resolves once the Mac has sent its first state. */
  let link: Promise<WebSocket> | null = null;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let tries = 0;
  let nextId = 1;
  const waiting = new Map<number, Waiting>();
  const listeners = new Set<() => void>();

  const set = (next: TvState) => {
    state = next;
    listeners.forEach((l) => l());
  };

  const drop = () => {
    clearTimeout(retry);
    const old = socket;
    socket = null;
    link = null;
    old?.close();
    waiting.forEach((w) => w.reject(new CommandError(NO_MAC)));
    waiting.clear();
  };

  const reach = (): Promise<WebSocket> => {
    if (link) return link;
    clearTimeout(retry);
    const mine = o.open();
    socket = mine;
    link = new Promise((resolve, reject) => {
      mine.onopen = () => mine.send(JSON.stringify({ hello: o.secret }));
      mine.onmessage = (e) => {
        if (socket !== mine) return;
        const m = JSON.parse(String(e.data)) as FromMac;
        if ('state' in m) {
          tries = 0;
          set(m.state);
          resolve(mine);
          return;
        }
        const w = waiting.get(m.id);
        waiting.delete(m.id);
        if ('error' in m) w?.reject(new CommandError(m.error));
        else w?.resolve(m.result);
      };
      mine.onclose = (e) => {
        const refused = e.code === REFUSED;
        reject(new CommandError(refused ? BAD_LINK : NO_MAC));
        if (socket !== mine) return;
        drop();
        set({ ...state, status: 'error', error: refused ? BAD_LINK : NO_MAC, searching: false });
        if (!refused) {
          const wait = retryMs[Math.min(tries++, retryMs.length - 1)];
          retry = setTimeout(() => void reach().catch(() => {}), wait);
        }
      };
    });
    return link;
  };

  const ask = async (method: Method, ...args: unknown[]): Promise<never> => {
    // Without a wait when already linked, so quick presses keep their order.
    const s = socket && state.ready && socket.readyState === 1 ? socket : await reach();
    const id = nextId++;
    return new Promise<never>((resolve, reject) => {
      const patient = method === 'connect' || method === 'search';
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
      s.send(JSON.stringify({ id, method, args }));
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
      drop();
      set({ ...state, status: 'off', searching: false });
    },
    connect: (ip) => ask('connect', ip),
    cancel: () => tell('cancel'),
    forget: () => tell('forget'),
    search: () => ask('search'),
    press: (key) => ask('press', key),
    typeText: (text) => ask('typeText', text),
    launch: (app) => ask('launch', app),
    currentApp: () => ask('currentApp'),
    refreshApps: () => ask('refreshApps'),
    buttonFor: (id) => state.remote.apps.find((a) => idsFor(a).includes(id)),
    addApp: (app) => ask('addApp', app),
    renameApp: (id, name) => ask('renameApp', id, name),
    correctApp: (id, to) => tell('correctApp', id, to),
    removeApp: (id) => tell('removeApp', id),
    moveApp: (id, by) => tell('moveApp', id, by),
    setFinish: (finish) => tell('setFinish', finish),
  };
}
