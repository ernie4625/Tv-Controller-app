import { EventEmitter } from 'events';

import { openNativeSocket } from '@/firetv/native-socket';

const mockCreate = jest.fn();
jest.mock('react-native-tcp-socket', () => ({
  default: { createConnection: (...a: unknown[]) => mockCreate(...a) },
}));

class FakeSocket extends EventEmitter {
  destroy = jest.fn();
  write = jest.fn();
  setNoDelay = jest.fn();
}

let socket: FakeSocket;
let connected: () => void;
beforeEach(() => {
  mockCreate.mockReset().mockImplementation((_o: unknown, cb: () => void) => {
    connected = cb;
    socket = new FakeSocket();
    return socket;
  });
});

it('never uses the library timeout, which breaks short searches on iPhone', async () => {
  const p = openNativeSocket('192.168.1.3', 5555, 900);
  expect(mockCreate.mock.calls[0][0]).toEqual({ host: '192.168.1.3', port: 5555 });
  connected();
  await expect(p).resolves.toBeDefined();
});

it('gives up on time and cleans up', async () => {
  await expect(openNativeSocket('192.168.1.3', 5555, 20)).rejects.toThrow('timeout');
  expect(socket.destroy).toHaveBeenCalled();
});

it('passes data through and reports the end once', async () => {
  const p = openNativeSocket('192.168.1.3', 5555, 900);
  connected();
  const s = await p;
  const data = jest.fn();
  const closed = jest.fn();
  s.onData(data);
  s.onClose(closed);
  socket.emit('data', Uint8Array.of(1, 2));
  socket.emit('error', new Error('x'));
  socket.emit('close');
  expect(data).toHaveBeenCalledWith(Uint8Array.of(1, 2));
  expect(closed).toHaveBeenCalledTimes(1);
  s.write(Uint8Array.of(3));
  expect(socket.write).not.toHaveBeenCalled();
});
