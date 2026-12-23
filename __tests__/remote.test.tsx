import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { generateKeyPairSync } from 'crypto';

import { loadAdbKey } from '@/firetv/adb-key';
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
  return {
    phone: {
      open: (...a: Parameters<typeof mockOpen>) => mockOpen(...a),
      wifiAddress: async () => '192.168.1.20',
      key: async () => (key ??= mockKey()),
      load: async () => null,
      save: async () => {},
      loadRemote: async () => null,
      saveRemote: async () => {},
    },
  };
});

let onScreen = '';
const sent = () => mockTv.commands.filter((c) => /^(input|monkey)/.test(c));
const focus = (id: string) => `  mCurrentFocus=Window{1 u0 ${id}/${id}.Main}`;

beforeAll(async () => {
  mockTv = await startFakeTv((c) => {
    if (c.startsWith('settings')) return 'Living Room\n';
    if (c.startsWith('getprop')) return 'CUBE1\n';
    if (c.startsWith('dumpsys')) return onScreen;
    if (c === 'pm list packages') return 'package:com.hulu.plus\npackage:com.netflix.ninja\n';
    return '';
  });
  await tvStore.resume();
});
afterAll(async () => {
  tvStore.pause();
  await mockTv.stop();
});
beforeEach(() => (mockTv.commands.length = 0));

it('asks for a TV before anything else, and connects by address', async () => {
  render(<Remote />);
  fireEvent.press(screen.getByLabelText('Home'));
  expect(await screen.findByText('Connect your Fire TV')).toBeTruthy();
  await act(() => tvStore.connect('192.168.1.3'));
  expect(screen.getByLabelText(/Living Room\. Connected/)).toBeTruthy();
});

it('sends a press once for a touch, and once for VoiceOver', async () => {
  render(<Remote />);
  const home = screen.getByLabelText('Home');
  fireEvent(home, 'pressIn');
  fireEvent(home, 'pressOut');
  fireEvent.press(home);
  await waitFor(() => expect(sent()).toEqual(['input keyevent 3']));
  fireEvent.press(home);
  await waitFor(() => expect(sent()).toEqual(['input keyevent 3', 'input keyevent 3']));
  fireEvent(screen.getByLabelText('Left'), 'accessibilityTap');
  await waitFor(() => expect(sent()).toHaveLength(3));
});

it('repeats while held and stops on release', async () => {
  render(<Remote />);
  const ring = screen.getByTestId('ring', { includeHiddenElements: true });
  const wait = (ms: number) => act(() => new Promise<void>((r) => setTimeout(r, ms)));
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
  render(<Remote />);
  fireEvent.press(screen.getByLabelText('Add an app'));
  onScreen = focus('com.amazon.tv.launcher');
  fireEvent.press(screen.getByText('Save app'));
  expect(await screen.findByText('Open the app on the TV first, then save it.')).toBeTruthy();

  onScreen = focus('org.example.game');
  fireEvent.press(await screen.findByText('Save app'));
  const field = await screen.findByLabelText('Name on the button');
  expect(field.props.value).toBe('Example Game');
  fireEvent.changeText(field, 'Game');
  fireEvent.press(screen.getByText('Add to remote'));

  fireEvent.press(await screen.findByLabelText('Open Game'));
  await waitFor(() => expect(sent().join()).toContain('monkey -p org.example.game '));
});

it('adds from the list, then renames and removes', async () => {
  render(<Remote />);
  fireEvent.press(screen.getByLabelText('Add an app'));
  fireEvent.press(screen.getByText('List'));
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
  render(<Remote />);
  fireEvent.press(screen.getByLabelText('Keyboard'));
  fireEvent.changeText(screen.getByLabelText('Text to type on the TV'), 'it’s café');
  fireEvent.press(screen.getByText('Send text'));
  await waitFor(() => expect(sent()).toEqual([`input text 'it'\\''s%scafe'`]));
  expect(plain('“a”—b…')).toBe('"a"-b...');
});

it('reads the direction from where the thumb lands', () => {
  expect([directionAt(50, 5, 100), directionAt(95, 50, 100)]).toEqual(['up', 'right']);
  expect([directionAt(50, 95, 100), directionAt(5, 50, 100)]).toEqual(['down', 'left']);
});
