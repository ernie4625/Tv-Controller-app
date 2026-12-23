import type TcpSocketModule from 'react-native-tcp-socket';

import type { ByteSocket, OpenSocket } from './socket';

export const openNativeSocket: OpenSocket = (host, port, timeoutMs) =>
  new Promise<ByteSocket>((resolve, reject) => {
    // Loaded on first use: the package touches native code on import, which only exists in a real build.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const TcpSocket = (require('react-native-tcp-socket') as { default: typeof TcpSocketModule })
      .default;
    const closeListeners: (() => void)[] = [];
    let opened = false;
    let ended = false;

    const socket = TcpSocket.createConnection({ host, port }, () => {
      if (ended) return;
      opened = true;
      clearTimeout(timer);
      socket.setNoDelay(true);
      resolve({
        write: (bytes) => {
          if (!ended) socket.write(bytes);
        },
        close: () => {
          socket.destroy();
          end(new Error('closed'));
        },
        onData: (listener) => {
          socket.on('data', (d) => listener(d as Uint8Array));
        },
        onClose: (listener) => {
          if (ended) listener();
          else closeListeners.push(listener);
        },
      });
    });

    const end = (reason: Error) => {
      if (ended) return;
      ended = true;
      clearTimeout(timer);
      if (opened) closeListeners.forEach((l) => l());
      else reject(reason);
    };
    // Never pass the library's own `connectTimeout`: on iOS it rounds down to whole seconds, so
    // anything under 1000 ms becomes 0 and fails at once.
    const timer = setTimeout(() => {
      socket.destroy();
      end(new Error('timeout'));
    }, timeoutMs);
    socket.on('error', () => end(new Error('connection failed')));
    socket.on('close', () => end(new Error('connection closed')));
  });
