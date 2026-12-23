import { useSyncExternalStore } from 'react';

import { AdbError } from '@/firetv/adb-client';
import { DEFAULT_APPS, type TvApp } from '@/firetv/apps';
import { CommandError, FireTv, explain } from '@/firetv/fire-tv';
import type { RemoteKey } from '@/firetv/keys';
import { findTvs, isHomeAddress } from '@/firetv/scan';
import type { ByteSocket } from '@/firetv/socket';

import type { Phone } from './phone';

export type SavedTv = {
  ip: string;
  name: string;
  serial: string;
  /** The phone's network when it connected. Automatic reconnects happen only there. */
  network: string;
  apps: TvApp[];
};

/** How the user arranged their remote. Kept when the TV is forgotten or replaced. */
export type RemoteSetup = { apps: readonly TvApp[]; finish: string };

const MAX_APPS = 29;
const MAX_NAME = 24;

/**
 * Who started a connection. `user`: chose this TV just now. `resumed`: finishing a pairing that was
 * cut short by leaving the app. `auto`: nobody asked, so be strict about what we connect to.
 */
type Origin = 'user' | 'resumed' | 'auto';

export type TvState = {
  /** False until the saved TV has been read at launch. */
  ready: boolean;
  tv: SavedTv | null;
  remote: RemoteSetup;
  status: 'off' | 'preparing' | 'connecting' | 'approve' | 'connected' | 'error';
  error: string | null;
  /** Steps of the latest connection attempt, for troubleshooting. Holds no keys or typed text. */
  log: readonly string[];
  searching: boolean;
  found: readonly string[];
};

const INITIAL: TvState = {
  ready: false,
  tv: null,
  remote: { apps: DEFAULT_APPS, finish: 'green' },
  status: 'off',
  error: null,
  log: [],
  searching: false,
  found: [],
};

/** Waits before each automatic reconnect after the link drops with the app open. */
const RETRY_MS = [300, 2000, 5000, 10000];
/** A link shorter than this doesn't count as a recovery, so a flapping one can't retry forever. */
const STABLE_MS = 10000;
/** Finish an interrupted pairing only if the user is back this soon. */
const RESUME_MS = 2 * 60 * 1000;

const networkOf = (ip: string) => ip.replace(/\.\d+$/, '');

class NoWifiError extends CommandError {}

/** Problems that can clear by themselves. The rest need the user. */
function isTemporary(e: unknown): boolean {
  return e instanceof AdbError
    ? e.reason === 'unreachable' || e.reason === 'timeout' || e.reason === 'lost'
    : e instanceof NoWifiError;
}

export function createTvStore(phone: Phone, retryMs: readonly number[] = RETRY_MS) {
  let state = INITIAL;
  let device: FireTv | null = null;
  let attempt = 0;
  let connecting: Promise<void> | null = null;
  let pending: ByteSocket | null = null;
  let target = '';
  /** Automatic attempts used up since the last stable link or user action. */
  let tries = 0;
  let retry: ReturnType<typeof setTimeout> | undefined;
  /** The app left the screen while the TV was asking for approval. */
  let interrupted: { at: number; network: string } | null = null;
  let network = '';
  let search: { aborted: boolean } | null = null;
  const listeners = new Set<() => void>();

  const set = (patch: Partial<TvState>) => {
    state = { ...state, ...patch };
    listeners.forEach((l) => l());
  };

  const remember = (tv: SavedTv | null) => {
    set({ tv });
    phone.save(tv).catch(() => {
      // Not being saved only means reconnecting by hand next launch.
    });
  };

  const arrange = (patch: Partial<RemoteSetup>) => {
    const remote = { ...state.remote, ...patch };
    set({ remote });
    phone.saveRemote(remote).catch(() => {
      // Kept until the app closes.
    });
  };
  const arrangeApps = (change: (apps: TvApp[]) => TvApp[]) =>
    arrange({ apps: change([...state.remote.apps]) });

  const drop = () => {
    attempt++;
    clearTimeout(retry);
    interrupted = null;
    connecting = null;
    const old = device;
    device = null;
    old?.close();
    pending?.close();
    pending = null;
  };

  const requireWifi = async () => {
    const address = await phone.wifiAddress();
    if (!address) throw new NoWifiError('Join your home Wi-Fi on this iPhone, then try again.');
    return address;
  };

  const retryLater = (ip: string) => {
    if (tries >= retryMs.length) return;
    // The outcome is recorded in the state, and `open` schedules the next attempt itself.
    retry = setTimeout(() => void connect(ip, 'auto').catch(() => {}), retryMs[tries++]);
  };

  const open = async (ip: string, origin: Origin) => {
    drop();
    target = ip;
    const mine = attempt;
    const current = () => mine === attempt;
    const log = (line: string) => {
      if (current()) set({ log: [...state.log, line] });
    };
    set({ status: 'preparing', error: null, log: [`Connecting to ${ip}`] });
    try {
      const here = networkOf(await requireWifi());
      if (!current()) return;
      network = here;
      if (origin === 'auto' && here !== state.tv?.network) {
        throw new NoWifiError('Join your home Wi-Fi on this iPhone, then try again.');
      }
      const key = await phone.key();
      if (!current()) return;
      set({ status: 'connecting' });
      const tv = await FireTv.connect(ip, {
        key,
        mustKnowUs: origin === 'auto',
        open: async (host, port, timeoutMs) => {
          const socket = await phone.open(host, port, timeoutMs);
          if (current()) pending = socket;
          else socket.close();
          return socket;
        },
        log,
        onApprovalNeeded: () => {
          if (current()) set({ status: 'approve' });
        },
      });
      if (!current()) {
        tv.close();
        return;
      }
      if (origin !== 'user' && state.tv?.ip === ip && tv.serial !== state.tv.serial) {
        tv.close();
        throw new CommandError(
          "A different device is using your TV's address. Search for your TV again.",
        );
      }
      device = tv;
      const since = Date.now();
      tv.onClose(() => {
        if (device !== tv) return;
        device = null;
        set({ status: 'error', error: 'Lost contact with the TV.' });
        if (Date.now() - since > STABLE_MS) tries = 0;
        retryLater(ip);
      });
      const known = state.tv?.ip === ip ? state.tv.apps : [];
      set({ status: 'connected' });
      const { name, serial } = tv;
      remember({ ip, name, serial, network: here, apps: known });
      tv.listApps().then(
        (apps) => {
          if (device === tv) remember({ ip, name, serial, network: here, apps });
        },
        () => {
          // The remote still works without the app list; it is retried on the next connection.
        },
      );
    } catch (e) {
      if (!current()) return;
      set({ status: 'error', error: explain(e) });
      if (origin === 'auto' && isTemporary(e)) retryLater(ip);
      throw new CommandError(explain(e));
    }
  };

  const connect = (ip: string, origin: Origin): Promise<void> => {
    const address = ip.trim();
    if (!isHomeAddress(address)) {
      return Promise.reject(
        new CommandError("That isn't a home network address. It looks like 192.168.1.20."),
      );
    }
    const p = open(address, origin).finally(() => {
      if (connecting === p) connecting = null;
    });
    connecting = p;
    return p;
  };

  /** Runs an action, first reconnecting if the link dropped since the last one. */
  const run = async <T>(action: (tv: FireTv) => Promise<T>): Promise<T> => {
    if (!device) {
      if (!state.tv) throw new CommandError('Connect your Fire TV first.');
      tries = 0;
      await (connecting ?? connect(state.tv.ip, 'auto'));
    }
    if (!device) throw new CommandError('Not connected to the TV.');
    try {
      return await action(device);
    } catch (e) {
      throw new CommandError(explain(e));
    }
  };

  return {
    get: () => state,

    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    /** Call at launch and whenever the app returns to the screen. */
    async resume() {
      if (!state.ready) {
        const [tv, remote] = await Promise.all([phone.load(), phone.loadRemote()]);
        set({ ready: true, tv: state.tv ?? tv, remote: remote ?? state.remote });
      }
      tries = 0;
      const cut = interrupted;
      if (cut) {
        const address = await phone.wifiAddress();
        // The user started something else while we looked.
        if (interrupted !== cut) return;
        // The link may have died while the app was away, whether or not the user approved.
        drop();
        if (address && networkOf(address) === cut.network && Date.now() - cut.at < RESUME_MS) {
          await connect(target, 'resumed').catch(() => {});
          return;
        }
        set({ status: 'off' });
      }
      if (state.tv && !device && !connecting) await connect(state.tv.ip, 'auto').catch(() => {});
      // Creating the key is slow, so start before the user needs it.
      else if (!state.tv) await phone.key().catch(() => {});
    },

    /** iOS kills idle connections in the background; closing first makes returning predictable. */
    pause() {
      if (search) search.aborted = true;
      search = null;
      set({ searching: false });
      // Glancing away should not cancel the prompt on the TV; `resume` starts a fresh attempt.
      if (state.status === 'approve') {
        interrupted = { at: Date.now(), network };
        return;
      }
      drop();
      set({ status: 'off' });
    },

    connect(ip: string) {
      tries = 0;
      return connect(ip, 'user');
    },

    forget() {
      drop();
      remember(null);
      set({ status: 'off', error: null, log: [] });
    },

    async search() {
      if (search) search.aborted = true;
      const mine = { aborted: false };
      search = mine;
      set({ searching: true, found: [] });
      try {
        const self = await requireWifi();
        const found = await findTvs({ open: phone.open, self, signal: mine });
        if (search === mine) set({ found });
      } finally {
        if (search === mine) {
          search = null;
          set({ searching: false });
        }
      }
      return state.found;
    },

    press: (key: RemoteKey) => run((tv) => tv.press(key)),
    typeText: (text: string) => run((tv) => tv.typeText(text)),
    async launch(app: TvApp) {
      const id = await run((tv) => tv.launch(app));
      // Remember which ID worked, so the next launch is quicker.
      if (!state.remote.apps.some((a) => a.id === id)) {
        arrangeApps((apps) => apps.map((a) => (a.id === app.id ? { ...a, id } : a)));
      }
    },
    currentApp: () => run((tv) => tv.currentApp()),

    /** Adds a button. An app already there, by ID or name, is updated in place instead. */
    addApp(app: TvApp) {
      const name = app.name.trim().slice(0, MAX_NAME) || 'App';
      const same = (a: TvApp) => a.id === app.id || a.name.toLowerCase() === name.toLowerCase();
      arrangeApps((apps) => {
        const at = apps.findIndex(same);
        if (at < 0) {
          if (apps.length >= MAX_APPS)
            throw new CommandError('The remote is full. Remove an app first.');
          return [...apps, { id: app.id, name }];
        }
        return apps.flatMap((a, i) => (i === at ? [{ id: app.id, name }] : same(a) ? [] : [a]));
      });
    },
    removeApp: (id: string) => arrangeApps((apps) => apps.filter((a) => a.id !== id)),
    moveApp(id: string, by: -1 | 1) {
      arrangeApps((apps) => {
        const from = apps.findIndex((a) => a.id === id);
        const to = from + by;
        if (from < 0 || to < 0 || to >= apps.length) return apps;
        [apps[from], apps[to]] = [apps[to], apps[from]];
        return apps;
      });
    },
    setFinish: (finish: string) => arrange({ finish }),
  };
}

export type TvStore = ReturnType<typeof createTvStore>;

export function useStore(store: TvStore): TvState {
  return useSyncExternalStore(store.subscribe, store.get, store.get);
}
