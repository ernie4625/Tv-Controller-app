import type { AdbKey } from './adb-key';
import {
  ADB_VERSION,
  AUTH_RSAPUBLICKEY,
  AUTH_SIGNATURE,
  AUTH_TOKEN,
  CMD,
  MAX_PAYLOAD,
  PacketReader,
  encodePacket,
  type Packet,
} from './adb-packet';
import { binaryToBytes, bytesToBinary, concat } from './bytes';
import { AdbError } from './errors';
import type { ByteSocket, OpenSocket } from './socket';

export type ConnectOptions = {
  key: AdbKey;
  open: OpenSocket;
  port?: number;
  openTimeoutMs?: number;
  handshakeTimeoutMs?: number;
  /** How long the user has to accept the prompt on the TV. */
  approvalTimeoutMs?: number;
  onApprovalNeeded?: () => void;
  /** Set when reconnecting without the user asking: fail instead of requesting approval again. */
  mustKnowUs?: boolean;
  /** Handshake steps for the connection log. Never receives keys or typed text. */
  log?: (line: string) => void;
};

type Stream = {
  remoteId: number;
  chunks: Uint8Array[];
  size: number;
  limit: number;
  finish: (error?: AdbError) => void;
  /** Set on a stream that stays open. */
  live?: {
    heard: (data: Uint8Array) => void;
    /** The TV is ready for more. False when it had nothing to be ready for. */
    taken: () => boolean;
  };
};

/** A command that keeps running, reading what we write and answering in lines. */
export type LiveShell = { write(text: string): void; close(): void };

/** Plenty for the short replies most commands give. */
const DEFAULT_OUTPUT = 64 * 1024;
/** Charged per packet, so a flood of empty ones hits the limit too. */
const PACKET_COST = 64;
/** A few late packets after a command ends are normal; a stream of them is an attack or a fault. */
const MAX_STRAYS = 100;

/** One authenticated connection to a TV. Dead once closed; make a new one to reconnect. */
export class AdbClient {
  private readonly streams = new Map<number, Stream>();
  private readonly reader = new PacketReader();
  private readonly closeListeners: (() => void)[] = [];
  private nextId = 1;
  private strays = 0;
  private closed = false;
  private onHandshake: ((p: Packet) => void) | null = null;
  private failHandshake: ((e: AdbError) => void) | null = null;

  private constructor(private readonly socket: ByteSocket) {
    socket.onData((bytes) => this.receive(bytes));
    socket.onClose(() => this.shutdown(new AdbError('lost', 'connection closed')));
  }

  static async connect(host: string, o: ConnectOptions): Promise<AdbClient> {
    const log = o.log ?? (() => {});
    const port = o.port ?? 5555;
    let socket: ByteSocket;
    try {
      socket = await o.open(host, port, o.openTimeoutMs ?? 4000);
    } catch (e) {
      log(`Port ${port}: no answer (${e instanceof Error ? e.message : 'failed'})`);
      throw new AdbError('unreachable', 'no answer');
    }
    log(`Port ${port}: open`);
    const client = new AdbClient(socket);
    try {
      await client.handshake(o, log);
      return client;
    } catch (e) {
      client.close();
      throw e;
    }
  }

  get isOpen(): boolean {
    return !this.closed;
  }

  onClose(listener: () => void) {
    this.closeListeners.push(listener);
  }

  close() {
    this.shutdown(new AdbError('lost', 'closed'));
  }

  /** Runs a shell command and resolves with everything it printed. */
  shell(command: string, timeoutMs = 8000, limit = DEFAULT_OUTPUT): Promise<string> {
    if (this.closed) return Promise.reject(new AdbError('lost', 'not connected'));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const stream: Stream = {
        remoteId: 0,
        chunks: [],
        size: 0,
        limit,
        finish: (error) => {
          clearTimeout(timer);
          this.streams.delete(id);
          if (error) reject(error);
          else resolve(bytesToBinary(concat(stream.chunks)));
        },
      };
      const timer = setTimeout(() => {
        // A silent TV usually means a dead socket (phone slept, Wi-Fi changed), so drop it.
        this.shutdown(new AdbError('timeout', 'no reply'));
      }, timeoutMs);
      this.streams.set(id, stream);
      this.send(CMD.OPEN, id, 0, binaryToBytes(`shell:${command}\0`));
    });
  }

  /** `onEnd` is called once, when the command or the connection ends. Never before this returns. */
  live(command: string, onLine: (line: string) => void, onEnd: () => void): LiveShell {
    const id = this.nextId++;
    let queued = '';
    /** The TV takes one packet at a time, and says when it's ready for the next. */
    let busy = true;
    let partial = '';
    const stream: Stream = {
      remoteId: 0,
      chunks: [],
      size: 0,
      limit: DEFAULT_OUTPUT,
      finish: () => {
        if (this.streams.delete(id)) onEnd();
      },
      live: {
        heard: (data) => {
          const lines = (partial + bytesToBinary(data)).split('\n');
          partial = lines.pop()!;
          lines.forEach((l) => onLine(l.trim()));
        },
        taken: () => {
          if (!busy) return false;
          busy = false;
          flush();
          return true;
        },
      },
    };
    const flush = () => {
      if (busy || !queued) return;
      busy = true;
      const text = queued;
      queued = '';
      stream.size = 0; // What it may answer is limited per message, not for as long as it runs.
      this.send(CMD.WRTE, id, stream.remoteId, binaryToBytes(text));
    };
    if (this.closed) {
      void Promise.resolve().then(onEnd);
      return { write: () => {}, close: () => {} };
    }
    this.streams.set(id, stream);
    this.send(CMD.OPEN, id, 0, binaryToBytes(`shell:${command}\0`));
    return {
      write: (text) => {
        if (!this.streams.has(id)) return;
        queued += text;
        flush();
      },
      close: () => {
        if (this.streams.has(id) && stream.remoteId) this.send(CMD.CLSE, id, stream.remoteId);
        stream.finish();
      },
    };
  }

  private handshake(o: ConnectOptions, log: (line: string) => void): Promise<void> {
    return new Promise((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout>;
      let sent: 'nothing' | 'signature' | 'public key' = 'nothing';
      const settle = (error?: AdbError) => {
        clearTimeout(timer);
        this.onHandshake = null;
        this.failHandshake = null;
        if (error) {
          log(`Failed: ${error.message}`);
          reject(error);
        } else resolve();
      };
      const wait = (ms: number, error: () => AdbError) => {
        clearTimeout(timer);
        timer = setTimeout(() => settle(error()), ms);
      };
      const brief = o.handshakeTimeoutMs ?? 8000;

      this.failHandshake = (e) =>
        settle(
          sent === 'public key' ? new AdbError('not-approved', 'TV closed the connection') : e,
        );
      this.onHandshake = (p) => {
        if (p.command === CMD.CNXN && sent === 'nothing') {
          // A real Fire TV always checks who is calling. One that doesn't may be an impostor.
          settle(new AdbError('unsupported', 'connected without asking who we are'));
        } else if (p.command === CMD.CNXN) {
          log('Connected');
          settle();
        } else if (p.command === CMD.AUTH && p.arg0 === AUTH_TOKEN) {
          if (sent === 'nothing' && p.data.length === 20) {
            log('TV asked who we are; sent signature');
            sent = 'signature';
            this.send(CMD.AUTH, AUTH_SIGNATURE, 0, binaryToBytes(o.key.sign(p.data)));
            wait(brief, () => new AdbError('timeout', 'no reply to signature'));
          } else if (sent === 'signature' && o.mustKnowUs) {
            settle(new AdbError('unrecognised', 'TV does not know this phone'));
          } else if (sent === 'signature') {
            log('TV does not know this phone; waiting for approval on the TV');
            sent = 'public key';
            this.send(CMD.AUTH, AUTH_RSAPUBLICKEY, 0, binaryToBytes(`${o.key.publicKey}\0`));
            o.onApprovalNeeded?.();
            wait(
              o.approvalTimeoutMs ?? 60000,
              () => new AdbError('not-approved', 'prompt not accepted in time'),
            );
          } else {
            settle(new AdbError('not-approved', 'TV refused this phone'));
          }
        } else {
          const what = p.command === CMD.STLS ? 'TV wants an encrypted connection' : 'odd reply';
          settle(new AdbError('unsupported', what));
        }
      };
      wait(brief, () => new AdbError('timeout', 'no reply to hello'));
      this.send(CMD.CNXN, ADB_VERSION, MAX_PAYLOAD, binaryToBytes('host::\0'));
    });
  }

  private receive(bytes: Uint8Array) {
    if (this.closed) return;
    try {
      for (const p of this.reader.push(bytes)) {
        if (this.closed) return;
        this.handle(p);
      }
    } catch {
      this.shutdown(new AdbError('unsupported', 'unreadable reply'));
    }
  }

  private handle(p: Packet) {
    if (this.onHandshake) {
      this.onHandshake(p);
      return;
    }
    // From the TV's side arg0 is its stream and arg1 is ours.
    const stream = this.streams.get(p.arg1);
    switch (p.command) {
      case CMD.OKAY:
        if (stream && stream.remoteId === 0 && p.arg0 !== 0) {
          stream.remoteId = p.arg0;
          stream.live?.taken();
        } else if (p.arg0 !== stream?.remoteId || !stream.live?.taken()) this.stray();
        break;
      case CMD.WRTE:
        if (!stream) {
          this.stray();
          this.send(CMD.CLSE, 0, p.arg0);
          break;
        }
        stream.size += p.data.length + PACKET_COST;
        if (stream.size > stream.limit) {
          this.shutdown(new AdbError('unsupported', 'reply too long'));
          break;
        }
        this.send(CMD.OKAY, p.arg1, p.arg0);
        if (stream.live) stream.live.heard(p.data);
        else stream.chunks.push(p.data);
        break;
      case CMD.CLSE:
        if (!stream) {
          this.stray();
          break;
        }
        if (stream.remoteId === 0) {
          stream.finish(new AdbError('unsupported', 'TV refused the command'));
        } else {
          this.send(CMD.CLSE, p.arg1, p.arg0);
          this.strays = 0;
          stream.finish();
        }
        break;
      default:
        this.shutdown(new AdbError('unsupported', 'unexpected message'));
    }
  }

  private stray() {
    if (++this.strays > MAX_STRAYS) {
      this.shutdown(new AdbError('unsupported', 'too many unexpected replies'));
    }
  }

  private send(command: number, arg0: number, arg1: number, data?: Uint8Array) {
    if (!this.closed) this.socket.write(encodePacket(command, arg0, arg1, data));
  }

  private shutdown(error: AdbError) {
    if (this.closed) return;
    this.closed = true;
    this.failHandshake?.(error);
    [...this.streams.values()].forEach((s) => s.finish(error));
    this.socket.close();
    this.closeListeners.forEach((l) => l());
  }
}
