import { DEFAULT_APPS, idsFor, type TvApp } from '@/firetv/apps';
import { AdbError, CommandError, explain as explainFor, type Host } from '@/firetv/errors';
import { FireTv } from '@/firetv/fire-tv';
import type { RemoteKey } from '@/firetv/keys';
import { findTvs, isHomeAddress } from '@/firetv/scan';
import type { SettingsPage } from '@/firetv/settings';
import { showFor } from '@/firetv/shows';
import type { ByteSocket } from '@/firetv/socket';

import type { Phone } from './phone';
import { isVolumeKey, type Found, type TelevisionKey } from './television';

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

/** Waits before trying again to put the TV to sleep. */
const SLEEP_RETRY_MS = [5000, 30000];
/** A timer this late, because the computer was asleep, could switch off tomorrow's show. */
const SLEEP_TOO_LATE_MS = 10 * 60 * 1000;

const MAX_APPS = 29;
const MAX_NAME = 24;

/**
 * Who started a connection. `new`: the user chose a TV that isn't the saved one. `again`: the user
 * asked for the saved TV. `resumed`: finishing a pairing cut short by leaving the app. `auto`: nobody
 * asked. All but `new` insist on the saved TV itself, and `auto` won't raise a prompt on the TV.
 */
type Origin = 'new' | 'again' | 'resumed' | 'auto';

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
  /** When the sleep timer goes off, or null when it isn't set. */
  sleepAt: number | null;
  /** The television that takes volume and menu presses itself. Null where that isn't possible. */
  television: { linked: string | null } | null;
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
  sleepAt: null,
  television: null,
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

export function createTvStore(
  phone: Phone,
  retryMs: readonly number[] = RETRY_MS,
  host: Host = 'iPhone',
) {
  const explain = (e: unknown) => explainFor(e, host);
  const joinWifi =
    host === 'Mac'
      ? 'Your Mac is not on the home network the TV was set up on.'
      : 'Join your home Wi-Fi on this iPhone, then try again.';
  const { television } = phone;
  const showTelevision = () => television && { linked: television.linked() };
  let state: TvState = { ...INITIAL, television: showTelevision() ?? null };
  let device: FireTv | null = null;
  let attempt = 0;
  let connecting: Promise<void> | null = null;
  let pending: ByteSocket | null = null;
  let target = '';
  /** Automatic attempts used up since the last stable link or user action. */
  let tries = 0;
  let retry: ReturnType<typeof setTimeout> | undefined;
  /** The app left the screen while the user was waiting for a connection. */
  let interrupted: { at: number; network: string } | null = null;
  let network = '';
  /** The user is waiting for the attempt in progress. */
  let awaited = false;
  let search: { aborted: boolean } | null = null;
  /** Finding out whether a link nobody used for a while still works. */
  let checking: Promise<unknown> | null = null;
  let sleepTimer: ReturnType<typeof setTimeout> | undefined;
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
    if (!address) throw new NoWifiError(joinWifi);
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
    awaited = origin !== 'auto';
    network = '';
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
      if (state.tv?.ip === ip && here !== state.tv.network) {
        throw new NoWifiError(joinWifi);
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
      if (origin !== 'new' && state.tv?.ip === ip && tv.serial !== state.tv.serial) {
        tv.close();
        throw new CommandError(
          "A different device is using your TV's address. Search for your TV, or if you replaced it, forget the old one first.",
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
      loadApps(tv).catch(() => {
        // The remote works without the app list, which is read again when the user opens it.
      });
    } catch (e) {
      if (!current()) return;
      set({ status: 'error', error: explain(e) });
      if (origin === 'auto' && isTemporary(e)) retryLater(ip);
      throw new CommandError(explain(e));
    }
  };

  const loadApps = async (tv: FireTv) => {
    const apps = await tv.listApps();
    if (device === tv && state.tv) remember({ ...state.tv, apps });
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
    if (checking) await checking;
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

  const setSleep = (minutes: number | null) => {
    clearTimeout(sleepTimer);
    if (minutes === null) {
      if (state.sleepAt !== null) set({ sleepAt: null });
      return;
    }
    const at = Date.now() + minutes * 60000;
    set({ sleepAt: at });
    const goToSleep = (attempts: number) => {
      if (Date.now() - at > SLEEP_TOO_LATE_MS) {
        set({ sleepAt: null });
        return;
      }
      run((tv) => tv.press('sleep')).then(
        () => state.sleepAt === at && set({ sleepAt: null }),
        () => {
          if (state.sleepAt !== at) return;
          const wait = SLEEP_RETRY_MS[attempts];
          if (wait === undefined) set({ sleepAt: null });
          else sleepTimer = setTimeout(() => goToSleep(attempts + 1), wait);
        },
      );
    };
    sleepTimer = setTimeout(() => goToSleep(0), minutes * 60000);
  };

  return {
    get: () => state,

    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    /**
     * Call at launch and whenever the app returns to the screen. `unsure` means the link has been idle
     * so long that it may have died unnoticed. Keeping one that still works keeps the buttons fast.
     */
    async resume(unsure = false) {
      television?.warm();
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
      if (unsure && device && !checking) {
        const mine = device.isAlive().finally(() => (checking = null));
        checking = mine;
        await mine;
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
      const cut = connecting && awaited ? { at: Date.now(), network } : null;
      drop();
      interrupted = cut;
      set({ status: 'off' });
    },

    connect(ip: string) {
      tries = 0;
      const same = state.tv?.ip === ip.trim();
      if (!same) setSleep(null);
      return connect(ip, same ? 'again' : 'new');
    },

    /** Gives up on the current attempt for good, even if the TV approves it later. */
    cancel() {
      drop();
      set({ status: 'off', error: null });
    },

    forget() {
      setSleep(null);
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

    press(key: RemoteKey) {
      // The TV is being switched by hand, so a timer left running would only surprise.
      if (key === 'power' || key === 'sleep') setSleep(null);
      if (television && state.television?.linked && isVolumeKey(key)) return television.press(key);
      return run((tv) => tv.press(key));
    },
    /** A button for the television itself, not the Fire TV. */
    async pressTelevision(key: TelevisionKey) {
      if (!television) throw new CommandError('Only the Mac can do this.');
      await television.press(key);
    },
    async findTelevisions(): Promise<Found> {
      if (!television) throw new CommandError('Only the Mac can do this.');
      return television.find();
    },
    async linkTelevision(ip: string, otherWay: boolean) {
      if (!television) throw new CommandError('Only the Mac can do this.');
      await television.link(ip.trim(), otherWay);
      set({ television: showTelevision() });
    },
    async unlinkTelevision() {
      television?.unlink();
      set({ television: showTelevision() ?? null });
    },
    openSettings: (page: SettingsPage) => run((tv) => tv.openSettings(page)),
    /** Puts the TV to sleep after this many minutes. Null turns the timer off. */
    async setSleep(minutes: number | null) {
      if (minutes !== null && !state.tv) throw new CommandError('Connect your Fire TV first.');
      setSleep(minutes);
    },
    typeText: (text: string) => run((tv) => tv.typeText(text)),
    async launch(app: TvApp) {
      const id = await run((tv) => tv.launch(app));
      // Remember which ID worked, so the next launch is quicker.
      if (!state.remote.apps.some((a) => a.id === id)) {
        arrangeApps((apps) => apps.map((a) => (a.id === app.id ? { ...a, id } : a)));
      }
    },
    refreshApps: () => run(loadApps),
    currentApp: () => run((tv) => tv.currentApp()),

    /** The button that already opens this app, under any of its IDs. */
    buttonFor: (id: string) => state.remote.apps.find((a) => idsFor(a).includes(id)),

    /**
     * Adds a button. One already there with the same ID or name is replaced, which is also how a button
     * that opens nothing gets corrected.
     */
    async addApp(app: TvApp) {
      const name = app.name.trim().slice(0, MAX_NAME) || 'App';
      // A show may share its name with an app without replacing it.
      const isShow = (id: string) => showFor(id) !== null;
      const same = (a: TvApp) =>
        a.id === app.id ||
        (a.name.toLowerCase() === name.toLowerCase() && isShow(a.id) === isShow(app.id));
      arrangeApps((apps) => {
        const at = apps.findIndex(same);
        if (at < 0) {
          if (apps.length >= MAX_APPS) {
            throw new CommandError('The remote is full. Remove an app first.');
          }
          return [...apps, { id: app.id, name }];
        }
        return apps.flatMap((a, i) => (i === at ? [{ id: app.id, name }] : same(a) ? [] : [a]));
      });
    },
    correctApp: (id: string, to: string) =>
      arrangeApps((apps) => apps.map((a) => (a.id === id ? { ...a, id: to } : a))),
    async renameApp(id: string, name: string) {
      const next = name.trim().slice(0, MAX_NAME);
      if (next) arrangeApps((apps) => apps.map((a) => (a.id === id ? { ...a, name: next } : a)));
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
