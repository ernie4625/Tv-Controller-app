import { useSyncExternalStore } from 'react';

import type { TvApp } from '@/firetv/apps';
import { CommandError, FireTv, explain } from '@/firetv/fire-tv';
import type { RemoteKey } from '@/firetv/keys';
import { findTvs, isHomeAddress } from '@/firetv/scan';
import type { ByteSocket } from '@/firetv/socket';

import type { Phone } from './phone';

export type SavedTv = { ip: string; name: string; serial: string; apps: TvApp[] };

export type TvState = {
  /** False until the saved TV has been read at launch. */
  ready: boolean;
  tv: SavedTv | null;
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
  status: 'off',
  error: null,
  log: [],
  searching: false,
  found: [],
};

/** Waits before each automatic reconnect after the link drops with the app open. */
const RETRY_MS = [300, 2000, 5000, 10000];

export function createTvStore(phone: Phone, retryMs: readonly number[] = RETRY_MS) {
  let state = INITIAL;
  let device: FireTv | null = null;
  let attempt = 0;
  let connecting: Promise<void> | null = null;
  let pending: ByteSocket | null = null;
  let target = '';
  let retry: ReturnType<typeof setTimeout> | undefined;
  /** The app left the screen while the TV was asking for approval. */
  let interrupted = false;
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

  const drop = () => {
    attempt++;
    clearTimeout(retry);
    interrupted = false;
    connecting = null;
    const old = device;
    device = null;
    old?.close();
    pending?.close();
    pending = null;
  };

  const requireWifi = async () => {
    const address = await phone.wifiAddress();
    if (!address) throw new CommandError('Join your home Wi-Fi on this iPhone, then try again.');
    return address;
  };

  /** `asked` is true when the user chose this TV just now, false for automatic reconnects. */
  const open = async (ip: string, asked: boolean) => {
    drop();
    target = ip;
    const mine = attempt;
    const current = () => mine === attempt;
    const log = (line: string) => {
      if (current()) set({ log: [...state.log, line] });
    };
    set({ status: 'preparing', error: null, log: [`Connecting to ${ip}`] });
    try {
      await requireWifi();
      const key = await phone.key();
      if (!current()) return;
      set({ status: 'connecting' });
      const tv = await FireTv.connect(ip, {
        key,
        mustKnowUs: !asked,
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
      if (!asked && state.tv && tv.serial !== state.tv.serial) {
        tv.close();
        throw new CommandError(
          "A different device is using your TV's address. Search for your TV again.",
        );
      }
      device = tv;
      tv.onClose(() => {
        if (device !== tv) return;
        device = null;
        set({ status: 'error', error: 'Lost contact with the TV.' });
        reconnect(ip, 0);
      });
      const known = state.tv?.ip === ip ? state.tv.apps : [];
      set({ status: 'connected' });
      const { name, serial } = tv;
      remember({ ip, name, serial, apps: known });
      tv.listApps().then(
        (apps) => {
          if (device === tv) remember({ ip, name, serial, apps });
        },
        () => {
          // The remote still works without the app list; it is retried on the next connection.
        },
      );
    } catch (e) {
      if (!current()) return;
      set({ status: 'error', error: explain(e) });
      throw new CommandError(explain(e));
    }
  };

  const reconnect = (ip: string, tries: number) => {
    if (tries >= retryMs.length) return;
    retry = setTimeout(() => {
      connect(ip, false).catch(() => {
        // Superseded attempts resolve, so reaching here means this one really failed.
        reconnect(ip, tries + 1);
      });
    }, retryMs[tries]);
  };

  const connect = (ip: string, asked: boolean): Promise<void> => {
    const address = ip.trim();
    if (!isHomeAddress(address)) {
      return Promise.reject(
        new CommandError("That isn't a home network address. It looks like 192.168.1.20."),
      );
    }
    const p = open(address, asked).finally(() => {
      if (connecting === p) connecting = null;
    });
    connecting = p;
    return p;
  };

  /** Runs an action, first reconnecting if the link dropped since the last one. */
  const run = async (action: (tv: FireTv) => Promise<unknown>) => {
    if (!device) {
      if (!state.tv) throw new CommandError('Connect your Fire TV first.');
      await (connecting ?? connect(state.tv.ip, false));
    }
    if (!device) throw new CommandError('Not connected to the TV.');
    try {
      await action(device);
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
        const tv = await phone.load();
        set({ ready: true, tv: state.tv ?? tv });
      }
      if (interrupted) {
        // The link may have died while the app was away, whether or not the user approved.
        await connect(target, true).catch(() => {});
        return;
      }
      if (state.tv && !device && !connecting) await connect(state.tv.ip, false).catch(() => {});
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
        interrupted = true;
        return;
      }
      drop();
      set({ status: 'off' });
    },

    connect: (ip: string) => connect(ip, true),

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
    launch: (app: TvApp) => run((tv) => tv.launch(app)),
  };
}

export type TvStore = ReturnType<typeof createTvStore>;

export function useStore(store: TvStore): TvState {
  return useSyncExternalStore(store.subscribe, store.get, store.get);
}
