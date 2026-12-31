import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { generateKeyPairSync } from 'crypto';

import { loadAdbKey } from '@/firetv/adb-key';
import { DEFAULT_APPS } from '@/firetv/apps';
import { tvStore } from '@/store';
import { plain } from '@/ui/panels';
import { Remote } from '@/ui/remote';
import { directionAt } from '@/ui/ring';

import { nodeSocketTo, startFakeTv, systemRandom, type FakeTv } from './fake-tv';

let mockTv: FakeTv;
const mockKey = () =>
  loadAdbKey(
    generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({
      type: 'pkcs1',
      format: 'pem',
    }) as string,
    systemRandom,
  );
const mockOpen = nodeSocketTo(() => mockTv.port);
jest.mock(
  'react-native-safe-area-context',
  () => jest.requireActual('react-native-safe-area-context/jest/mock').default,
);
jest.mock('@/store/phone', () => {
  let key: unknown;
  const mockSamsung = {
    name: null as string | null,
    keys: [] as string[],
    away: false,
    ways: [] as boolean[],
  };
  return {
    mockSamsung,
    phone: {
      open: (...a: Parameters<typeof mockOpen>) => mockOpen(...a),
      wifiAddress: async () => '192.168.1.20',
      key: async () => (key ??= mockKey()),
      load: async () => null,
      save: async () => {},
      loadRemote: async () => null,
      saveRemote: async () => {},
      television: {
        linked: () => mockSamsung.name,
        find: async () => ({
          televisions: mockSamsung.away ? [] : [{ ip: '192.168.1.40', name: 'Samsung 8 Series' }],
          others: [],
          network: '192.168.1',
        }),
        warm() {},
        link: async (_ip: string, otherWay: boolean) => {
          mockSamsung.ways.push(otherWay);
          return (mockSamsung.name = 'Samsung 8 Series');
        },
        unlink: () => (mockSamsung.name = null),
        press: async (key: string) => void mockSamsung.keys.push(key),
      },
    },
  };
});

const { mockSamsung } = jest.requireMock<{
  mockSamsung: { name: string | null; keys: string[]; away: boolean; ways: boolean[] };
}>('@/store/phone');
let onScreen = '';
const sent = () => mockTv.commands.filter((c) => /^(input|monkey)/.test(c));
const focus = (id: string) => `  mCurrentFocus=Window{1 u0 ${id}/${id}.Main}`;

beforeEach(async () => {
  onScreen = '';
  mockTv = await startFakeTv((c) => {
    if (c.startsWith('settings')) return 'Living Room\n';
    if (c.startsWith('getprop')) return 'CUBE1\n';
    if (c.startsWith('dumpsys')) return onScreen;
    if (c === 'pm list packages') return 'package:com.hulu.plus\npackage:com.netflix.ninja\n';
    return '';
  });
  Object.assign(mockSamsung, { keys: [], ways: [], away: false });
  await tvStore.unlinkTelevision();
  await tvStore.resume();
  for (const a of tvStore.get().remote.apps) tvStore.removeApp(a.id);
  for (const a of DEFAULT_APPS) tvStore.addApp(a);
});
afterEach(async () => {
  await act(async () => {
    tvStore.forget();
  });
  await mockTv.stop();
});
const settle = () => wait(520);
const wait = (ms: number) => act(() => new Promise<void>((r) => setTimeout(r, ms)));
const link = () => act(() => tvStore.connect('192.168.1.3'));
const names = () => tvStore.get().remote.apps.map((a) => a.name);

it('sets up the Samsung TV, controls its menus, and goes back to the Fire TV', async () => {
  render(<Remote />);
  await link();
  fireEvent.press(screen.getByLabelText('Settings'));
  fireEvent.press(await screen.findByText('Set up my Samsung TV'));
  await settle();
  fireEvent.press(await screen.findByText('Set up my Samsung TV'));
  fireEvent.press(await screen.findByText('No, try another way'));
  fireEvent.press(await screen.findByText('Yes, it moved'));
  expect(mockSamsung.ways).toEqual([false, true]);
  expect(await screen.findByText(/go straight to Samsung 8 Series/)).toBeTruthy();
  fireEvent.press(screen.getByText('Close'));
  await settle();

  fireEvent.press(screen.getByLabelText('Settings'));
  fireEvent.press(await screen.findByText('Samsung TV settings'));
  await settle();
  expect(screen.getByLabelText(/Samsung 8 Series\. Samsung menus/)).toBeTruthy();
  const before = sent().length;
  fireEvent(screen.getByLabelText('Back'), 'pressIn');
  fireEvent(screen.getByLabelText('Back'), 'pressOut');
  fireEvent.press(screen.getByLabelText('Samsung source'));
  await settle();
  expect(sent()).toHaveLength(before);
  expect(mockSamsung.keys).toEqual(['menu', 'back', 'source']);

  // Opening something on the Fire TV hands the buttons back to it.
  fireEvent.press(screen.getByLabelText('Settings'));
  fireEvent.press(await screen.findByText('All settings'));
  await settle();
  expect(mockSamsung.keys.at(-1)).toBe('exit');
  expect(screen.queryByLabelText('Done with the Samsung TV')).toBeNull();

  fireEvent.press(screen.getByLabelText('Settings'));
  fireEvent.press(await screen.findByText('Samsung TV settings'));
  await settle();
  expect(mockSamsung.keys.at(-1)).toBe('menu');
  fireEvent.press(screen.getByLabelText('Done with the Samsung TV'));
  await settle();
  expect(mockSamsung.keys.at(-1)).toBe('exit');
  fireEvent(screen.getByLabelText('Back'), 'pressIn');
  fireEvent(screen.getByLabelText('Back'), 'pressOut');
  await waitFor(() => expect(sent().at(-1)).toBe('input keyevent 4'));
  expect(mockSamsung.keys.at(-1)).toBe('exit');
});

it('switches between the two with one tap, and says what to do when the Samsung is offline', async () => {
  mockSamsung.away = true;
  render(<Remote />);
  await link();
  fireEvent.press(screen.getByLabelText('Control the Samsung TV'));
  fireEvent.press(await screen.findByText('Set up my Samsung TV'));
  expect(await screen.findByText(/needs its own/)).toBeTruthy();
  fireEvent.changeText(screen.getByLabelText('Samsung TV address'), '192.168.1.40');
  fireEvent.press(screen.getAllByText('Connect').at(-1)!);
  fireEvent.press(await screen.findByText('Yes, it moved'));
  fireEvent.press(screen.getByText('Close'));
  await settle();

  const back = () => {
    fireEvent(screen.getByLabelText('Back'), 'pressIn');
    fireEvent(screen.getByLabelText('Back'), 'pressOut');
  };
  fireEvent.press(screen.getByLabelText('Control the Samsung TV'));
  await settle();
  back();
  await waitFor(() => expect(mockSamsung.keys).toEqual(['back']));
  fireEvent.press(screen.getByLabelText('Control the Fire TV'));
  await settle();
  back();
  await waitFor(() => expect(sent().at(-1)).toBe('input keyevent 4'));
  expect(mockSamsung.keys).toEqual(['back', 'exit']);
});

it('asks for a TV before anything else, and connects by address', async () => {
  render(<Remote />);
  fireEvent.press(screen.getByLabelText('Home'));
  expect(await screen.findByText('Connect your Fire TV')).toBeTruthy();
  await act(() => tvStore.connect('192.168.1.3'));
  expect(screen.getByLabelText(/Living Room\. Connected/)).toBeTruthy();
});

it('sends a press once for a touch, and once for VoiceOver', async () => {
  await link();
  render(<Remote />);
  const home = screen.getByLabelText('Home');
  fireEvent(home, 'pressIn');
  fireEvent(home, 'pressOut');
  fireEvent.press(home);
  await waitFor(() => expect(sent()).toEqual(['input keyevent 3']));
  await wait(350);
  fireEvent.press(home);
  await waitFor(() => expect(sent()).toEqual(['input keyevent 3', 'input keyevent 3']));
  fireEvent(screen.getByLabelText('Left'), 'accessibilityTap');
  await waitFor(() => expect(sent()).toHaveLength(3));
});

it('repeats while held and stops on release', async () => {
  await link();
  render(<Remote />);
  const ring = screen.getByTestId('ring', { includeHiddenElements: true });
  fireEvent(ring, 'pressIn', { nativeEvent: { locationX: 5, locationY: 120 } });
  await wait(900);
  fireEvent(ring, 'pressOut');
  await wait(100);
  const count = sent().length;
  expect(count).toBeGreaterThan(2);
  expect(new Set(sent())).toEqual(new Set(['input keyevent 21']));
  await wait(400);
  expect(sent()).toHaveLength(count);
});

it('records the app that is open on the TV', async () => {
  await link();
  render(<Remote />);
  fireEvent.press(screen.getByLabelText('Add an app'));
  onScreen = focus('com.amazon.tv.launcher');
  await settle();
  fireEvent.press(screen.getByText('Save app'));
  expect(await screen.findByText('Open the app on the TV first, then save it.')).toBeTruthy();

  onScreen = focus('org.example.game');
  fireEvent.press(await screen.findByText('Save app'));
  const field = await screen.findByLabelText('Name on the button');
  expect(field.props.value).toBe('Example Game');
  fireEvent.changeText(field, 'Game');
  fireEvent.press(screen.getByText('Add to remote'));

  await settle();
  fireEvent.press(await screen.findByLabelText('Open Game'));
  await waitFor(() => expect(sent().join()).toContain('monkey -p org.example.game '));
});

it('adds from the list, then renames and removes', async () => {
  await link();
  render(<Remote />);
  fireEvent.press(screen.getByLabelText('Add an app'));
  await settle();
  fireEvent.press(screen.getByText('My apps'));
  expect(screen.queryAllByText('Netflix')).toHaveLength(0); // Already on the remote.
  fireEvent.press(await screen.findByText('Hulu'));
  fireEvent(await screen.findByLabelText('Open Hulu'), 'longPress');
  fireEvent.changeText(screen.getByLabelText('Name on the button'), 'Shows');
  fireEvent.press(screen.getByText('Save name'));
  fireEvent(await screen.findByLabelText('Open Shows'), 'longPress');
  fireEvent.press(screen.getByText('Remove from remote'));
  expect(screen.queryByLabelText('Open Shows')).toBeNull();
});

it('types text the TV can accept', async () => {
  await link();
  render(<Remote />);
  fireEvent.press(screen.getByLabelText('Talk or type'));
  fireEvent.changeText(screen.getByLabelText('What to do, or text for the TV'), 'it’s café');
  fireEvent.press(screen.getByText('Type on TV'));
  await waitFor(() => expect(sent()).toEqual([`input text 'it'\\''s%scafe'`]));
  expect(plain('“a”—b…')).toBe('"a"-b...');
});

it('reads the direction from where the thumb lands', () => {
  expect([directionAt(50, 5, 100), directionAt(95, 50, 100)]).toEqual(['up', 'right']);
  expect([directionAt(50, 95, 100), directionAt(5, 50, 100)]).toEqual(['down', 'left']);
});

it('approval Cancel leaves approval', async () => {
  mockTv.approve = 'ignore';
  mockTv.trusted.length = 0;
  render(<Remote />);
  fireEvent.press(screen.getByLabelText(/Opens TV options/));
  act(() => void tvStore.connect('192.168.1.3').catch(() => {}));
  await screen.findByText(/The TV is asking/);
  fireEvent.press(screen.getByText('Cancel'));
  await wait(300);
  expect(tvStore.get().status).not.toBe('approve');
});
it('leaving during approval keeps instructions', async () => {
  mockTv.approve = 'ignore';
  render(<Remote />);
  fireEvent.press(screen.getByLabelText(/Opens TV options/));
  fireEvent.press(screen.getByText('Find my TV'));
  fireEvent.press((await screen.findAllByText('Connect to this device'))[0]);
  await screen.findByText(/The TV is asking/);
  tvStore.pause();
  await act(async () => {
    void tvStore.resume();
  });
  await wait(600);
  expect(tvStore.get().status).toBe('approve');
  expect(screen.queryByText(/The TV is asking/)).toBeTruthy();
});
it('leaving while connecting keeps panel', async () => {
  mockTv.mute = true;
  render(<Remote />);
  fireEvent.press(screen.getByLabelText(/Opens TV options/));
  fireEvent.press(screen.getByText('Find my TV'));
  fireEvent.press((await screen.findAllByText('Connect to this device'))[0]);
  await wait(300);
  expect(tvStore.get().status).toBe('connecting');
  await act(async () => {
    tvStore.pause();
  });
  await act(async () => {
    void tvStore.resume();
  });
  await wait(300);
  expect(screen.queryByText('Connect your Fire TV')).toBeTruthy();
});
it('cancel while saving does not add', async () => {
  await link();
  render(<Remote />);
  onScreen = focus('com.hulu.plus');
  mockTv.delayMs = 300;
  fireEvent.press(screen.getByLabelText('Add an app'));
  await settle();
  fireEvent.press(screen.getByText('Save app'));
  fireEvent.press(screen.getByText('Cancel'));
  await wait(800);
  expect(names()).not.toContain('Hulu');
});
it('saving a renamed app twice keeps its name (unknown)', async () => {
  await link();
  render(<Remote />);
  await act(() => tvStore.addApp({ id: 'org.example.game', name: 'Kids' }));
  onScreen = focus('org.example.game');
  fireEvent.press(screen.getByLabelText('Add an app'));
  await settle();
  fireEvent.press(screen.getByText('Save app'));
  await wait(400);
  expect(names()).toContain('Kids');
  expect(screen.queryByLabelText('Name on the button')).toBeNull();
});
it('saving a renamed app twice keeps its name (known)', async () => {
  await link();
  render(<Remote />);
  await act(() => tvStore.addApp({ id: 'com.netflix.ninja', name: 'Movies' }));
  onScreen = focus('com.netflix.ninja');
  fireEvent.press(screen.getByLabelText('Add an app'));
  await settle();
  fireEvent.press(screen.getByText('Save app'));
  await wait(400);
  expect(names()).toContain('Movies');
});
it('renaming to a used name does not delete the other', async () => {
  await link();
  render(<Remote />);
  fireEvent(screen.getByLabelText('Open YouTube'), 'longPress');
  fireEvent.changeText(screen.getByLabelText('Name on the button'), 'netflix');
  fireEvent.press(screen.getByText('Save name'));
  await wait(50);
  expect(tvStore.get().remote.apps).toHaveLength(5);
});
it('late connect does not close another panel', async () => {
  await link();
  render(<Remote />);
  await act(async () => {
    tvStore.pause();
  });
  mockTv.delayMs = 400;
  fireEvent.press(screen.getByLabelText(/Opens TV options/));
  fireEvent.press(screen.getByText('Connect again'));
  fireEvent.press(screen.getByText('Close'));
  fireEvent.press(screen.getByLabelText('Talk or type'));
  fireEvent.changeText(screen.getByLabelText('What to do, or text for the TV'), 'stranger');
  await wait(1500);
  expect(tvStore.get().status).toBe('connected');
  expect(screen.queryByLabelText('What to do, or text for the TV')).toBeTruthy();
});
it('list says loading before it has loaded', async () => {
  mockTv.delayMs = 400;
  await link();
  render(<Remote />);
  fireEvent.press(screen.getByLabelText('Add an app'));
  await settle();
  fireEvent.press(screen.getByText('My apps'));
  expect(screen.queryByText(/Nothing more to add/)).toBeNull();
});
it('hold: slow TV sends no backlog; drop stops', async () => {
  await link();
  render(<Remote />);
  await wait(100);
  mockTv.delayMs = 600;
  mockTv.commands.length = 0;
  const ring = screen.getByTestId('ring', { includeHiddenElements: true });
  fireEvent(ring, 'pressIn', { nativeEvent: { locationX: 5, locationY: 120 } });
  await wait(1500);
  fireEvent(ring, 'pressOut');
  const n = sent().length;
  await wait(900);
  expect(sent().length - n).toBeLessThanOrEqual(1);
  mockTv.delayMs = 0;
  fireEvent(ring, 'pressIn', { nativeEvent: { locationX: 5, locationY: 120 } });
  await wait(100);
  mockTv.sockets.forEach((x) => x.destroy());
  mockTv.mute = true;
  await wait(700);
  mockTv.mute = false;
  await wait(300);
  fireEvent(ring, 'pressOut');
  await wait(300);
  const k = sent().length;
  await wait(500);
  expect(sent()).toHaveLength(k);
});
it('29 apps, then full', async () => {
  await link();
  render(<Remote />);
  await act(async () => {
    for (let i = 0; i < 24; i++)
      tvStore.addApp({ id: `org.x.a${i}`, name: `Very long application ${i}` });
  });
  expect(tvStore.get().remote.apps).toHaveLength(29);
  onScreen = focus('com.hulu.plus');
  fireEvent.press(screen.getByLabelText('Add an app'));
  await settle();
  fireEvent.press(screen.getByText('Save app'));
  expect(await screen.findByText(/remote is full/)).toBeTruthy();
  expect(tvStore.get().remote.apps).toHaveLength(29);
});
it('forgetting while recording leaves recording', async () => {
  await link();
  render(<Remote />);
  fireEvent.press(screen.getByLabelText('Add an app'));
  fireEvent.press(screen.getByLabelText(/Opens TV options/));
  fireEvent.press(screen.getByText('Forget this TV'));
  fireEvent.press(screen.getByText('Close'));
  expect(screen.queryByText('Save app')).toBeNull();
  await link();
  expect(screen.queryByText('Save app')).toBeNull();
});
it('double tap on Add app does not save', async () => {
  await link();
  render(<Remote />);
  onScreen = focus('com.hulu.plus');
  fireEvent.press(screen.getByLabelText('Add an app'));
  fireEvent.press(screen.getByLabelText('Save the app that is on the TV')); // what sits under the finger
  await wait(300);
  expect(names()).not.toContain('Hulu');
});
it('double tap on Cancel opens nothing', async () => {
  await link();
  render(<Remote />);
  mockTv.commands.length = 0;
  fireEvent.press(screen.getByLabelText('Add an app'));
  await settle();
  fireEvent.press(screen.getByLabelText('Cancel'));
  fireEvent.press(screen.getByLabelText('Open HBO Max'));
  await wait(200);
  expect(sent()).toEqual([]);
});
it('VoiceOver works after a drag-off', async () => {
  await link();
  render(<Remote />);
  mockTv.commands.length = 0;
  const h = screen.getByLabelText('Home');
  fireEvent(h, 'pressIn');
  fireEvent(h, 'pressOut');
  await wait(350);
  fireEvent.press(h);
  await wait(200);
  expect(sent()).toHaveLength(2);
});

it('opens settings and sleep from their own buttons', async () => {
  await link();
  render(<Remote />);
  fireEvent.press(screen.getByLabelText('Settings'));
  await act(async () => fireEvent.press(await screen.findByText('Sound')));
  await waitFor(() => expect(mockTv.commands.some((c) => c.includes('SOUND_SETTINGS'))).toBe(true));
  expect(screen.queryByText('Fire TV settings')).toBeNull();
  fireEvent.press(screen.getByLabelText('Sleep'));
  // This renders the iPhone app, which can't keep a timer going while closed.
  expect(screen.queryByText('Sleep timer')).toBeNull();
  await act(async () => fireEvent.press(await screen.findByText('Sleep now')));
  await waitFor(() => expect(sent()).toEqual(['input keyevent 223']));
});

it('obeys a spoken command after a pause, but waits for a button when typed', async () => {
  await link();
  render(<Remote />);
  const field = () => screen.getByLabelText('What to do, or text for the TV');
  fireEvent.press(screen.getByLabelText('Talk or type'));
  fireEvent.changeText(field(), 'Volume');
  fireEvent.changeText(field(), 'Volume up three');
  // iPhones may add the full stop only once you're done.
  fireEvent.changeText(field(), 'Volume up three.');
  expect(sent()).toEqual([]);
  await waitFor(() => expect(sent()).toHaveLength(3), { timeout: 3000 });
  expect(sent()).toEqual(Array(3).fill('input keyevent 24'));

  fireEvent.press(screen.getByLabelText('Talk or type'));
  for (const t of ['h', 'ho', 'hom', 'home']) fireEvent.changeText(field(), t);
  await act(() => new Promise((r) => setTimeout(r, 1500)));
  expect(sent()).toHaveLength(3);
  await act(async () => fireEvent.press(screen.getByText('Do it')));
  await waitFor(() => expect(sent()).toHaveLength(4));
});

it('adds a favorite show from a shared link', async () => {
  await link();
  render(<Remote />);
  fireEvent.press(screen.getByLabelText('Add an app'));
  await act(() => new Promise((r) => setTimeout(r, 550)));
  fireEvent.press(screen.getByText('A show'));
  fireEvent.changeText(
    screen.getByLabelText('Link to the show'),
    'Check out "Bluey" on Disney+ https://www.disneyplus.com/series/bluey/1xy9TAOQ0M3r',
  );
  expect(screen.getByText(/opens in Disney\+/)).toBeTruthy();
  fireEvent.press(screen.getByText('Next'));
  await act(async () => fireEvent.press(screen.getByText('Add to remote')));
  await act(() => new Promise((r) => setTimeout(r, 550)));
  await act(async () => fireEvent.press(screen.getByLabelText('Open Bluey')));
  await waitFor(() => expect(mockTv.commands.some((c) => c.includes('series/bluey'))).toBe(true));
});

it('never runs text as a command once it is being typed on the TV', async () => {
  await link();
  render(<Remote />);
  fireEvent.press(screen.getByLabelText('Talk or type'));
  let done = () => {};
  const typing = jest
    .spyOn(tvStore, 'typeText')
    .mockImplementation(() => new Promise<void>((r) => (done = r)));
  fireEvent.changeText(screen.getByLabelText('What to do, or text for the TV'), 'Volume up');
  fireEvent.press(screen.getByText('Type on TV'));
  await act(() => new Promise((r) => setTimeout(r, 1500)));
  expect(typing).toHaveBeenCalledWith('Volume up');
  expect(sent()).toEqual([]);
  await act(async () => done());
  typing.mockRestore();
});
