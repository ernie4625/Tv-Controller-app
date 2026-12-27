import type { TvApp } from '@/firetv/apps';
import { createTvStore, type SavedTv, type TvState, type TvStore } from '@/store/tv';
import { useStore } from '@/store/use-store';

/** The real store keeps the buttons and color; the TV and the link to it are pretend. */
const TV: SavedTv = {
  ip: '192.168.1.50',
  name: 'Practice TV',
  serial: '',
  network: '',
  apps: [
    { id: 'com.disney.disneyplus', name: 'Disney+' },
    { id: 'com.hulu.plus', name: 'Hulu' },
    { id: 'com.spotify.tv.android', name: 'Spotify' },
    { id: 'org.example.kidsgames', name: 'Kidsgames' },
    { id: 'org.example.homevideos', name: 'Homevideos' },
    { id: 'org.example.weather', name: 'Weather' },
    { id: 'org.example.radio', name: 'Radio' },
  ],
};
/** What "Save app" finds on the TV, one after the other. The last needs a name from the user. */
const OPEN_ON_TV = ['com.disney.disneyplus', 'com.hulu.plus', 'org.example.kidsgames'];
const SAVED = 'couchpilot-demo';

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const never = () => Promise.reject(new Error('there is no TV'));

const buttons = createTvStore({
  open: never,
  wifiAddress: async () => null,
  key: never,
  load: async () => null,
  save: async () => {},
  loadRemote: async () => {
    try {
      return JSON.parse(localStorage.getItem(SAVED) ?? 'null');
    } catch {
      return null;
    }
  },
  saveRemote: async (setup) => localStorage.setItem(SAVED, JSON.stringify(setup)),
});

type Pretend = Pick<TvState, 'tv' | 'status' | 'searching' | 'found' | 'sleepAt' | 'television'>;
let pretend: Pretend = {
  tv: TV,
  status: 'connected',
  searching: false,
  found: [],
  sleepAt: null,
  television: { linked: null },
};
let view: TvState = { ...buttons.get(), ...pretend };
const listeners = new Set<() => void>();
const refresh = () => {
  view = { ...buttons.get(), ...pretend, error: null, log: [] };
  listeners.forEach((l) => l());
};
buttons.subscribe(refresh);
const set = (patch: Partial<Pretend>) => {
  pretend = { ...pretend, ...patch };
  refresh();
};

let turn = 0;
let attempt = 0;
/** About as long as a real TV takes to answer. */
const answer = () => wait(80);

export const tvStore: TvStore = {
  ...buttons,
  get: () => view,
  subscribe(listener) {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
  async connect() {
    const mine = ++attempt;
    const steps = pretend.tv ? (['connecting'] as const) : (['connecting', 'approve'] as const);
    for (const status of steps) {
      set({ status });
      await wait(status === 'approve' ? 3000 : 700);
      if (mine !== attempt) return;
    }
    set({ tv: TV, status: 'connected' });
  },
  cancel() {
    attempt++;
    set({ status: 'off' });
  },
  forget() {
    attempt++;
    set({ tv: null, status: 'off', found: [], sleepAt: null });
  },
  async search() {
    set({ searching: true, found: [] });
    await wait(1200);
    set({ searching: false, found: [TV.ip] });
    return pretend.found;
  },
  async press(key) {
    if (key === 'power' || key === 'sleep') set({ sleepAt: null });
    await answer();
  },
  openSettings: answer,
  async setSleep(minutes) {
    await answer();
    set({ sleepAt: minutes === null ? null : Date.now() + minutes * 60000 });
  },
  typeText: answer,
  launch: answer,
  async currentApp() {
    await wait(400);
    return OPEN_ON_TV[turn++ % OPEN_ON_TV.length];
  },
  async refreshApps() {
    await wait(300);
  },
  pressTelevision: answer,
  async findTelevisions() {
    await wait(1200);
    return {
      televisions: [{ ip: '192.168.1.51', name: 'Practice Samsung' }],
      others: [],
      network: '192.168.1',
    };
  },
  async linkTelevision() {
    await wait(3000);
    set({ television: { linked: 'Practice Samsung' } });
  },
  async unlinkTelevision() {
    set({ television: { linked: null } });
  },
};
void buttons.resume();

export const useTv = () => useStore(tvStore);
export type { TvApp, TvState };
