import type { AdbClient, LiveShell } from './adb-client';
import { AdbError } from './errors';
import { KEYS_PROGRAM } from './keys-program';

const FILE = '/data/local/tmp/couchpilot-';
/** Runs from a temporary file that is removed when it ends, or by the next start if it couldn't be. */
export const START_KEYS =
  // Only the TV's own shell may touch the file.
  `umask 077; rm -f ${FILE}*.jar; f=${FILE}$$.jar; echo ${KEYS_PROGRAM} | base64 -d > $f && ` +
  `CLASSPATH=$f app_process / couchpilot.Keys 2>&1; rm -f $f`;

const START_MS = 15000;
/** Presses to measure before noting the speed in the connection log. */
const MEASURED = 10;

/** The key-presser running on the TV. See `cube/Keys.java`. */
export class FastKeys {
  private readonly shell: LiveShell;
  private state: 'starting' | 'ready' | 'ended' = 'starting';
  private waiting: { left: number; settle: () => void } | null = null;
  private readonly times: number[] = [];

  constructor(
    private readonly client: AdbClient,
    private readonly log: (line: string) => void,
  ) {
    const late = setTimeout(() => this.shell.close(), START_MS);
    this.shell = client.live(
      START_KEYS,
      (line) => {
        if (line === 'ready' && this.state === 'starting') {
          clearTimeout(late);
          this.state = 'ready';
          log('Fast buttons: on');
        } else if (line === 'ok' && this.waiting && --this.waiting.left === 0) {
          this.waiting.settle();
        }
      },
      () => {
        clearTimeout(late);
        if (client.isOpen) {
          log(this.state === 'ready' ? 'Fast buttons: stopped' : 'Fast buttons: not on this TV');
        }
        this.state = 'ended';
        this.waiting?.settle();
      },
    );
  }

  get ready(): boolean {
    return this.state === 'ready';
  }

  /** Resolves to how many of these the TV handled: all of them, unless the program ended. */
  async press(codes: readonly number[], timeoutMs: number): Promise<number> {
    const waiting = { left: codes.length, settle: () => {} };
    const since = Date.now();
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        // As with any command: a silent TV usually means a dead link.
        reject(new AdbError('timeout', 'no reply'));
        this.client.close();
      }, timeoutMs);
      waiting.settle = () => {
        clearTimeout(timer);
        resolve();
      };
      this.waiting = waiting;
      this.shell.write(codes.map((c) => `${c}\n`).join(''));
    }).finally(() => (this.waiting = null));
    if (this.times.length < MEASURED && waiting.left === 0) {
      this.times.push((Date.now() - since) / codes.length);
      if (this.times.length === MEASURED) {
        const middle = this.times.sort((a, b) => a - b)[MEASURED / 2];
        this.log(`Each press takes about ${Math.max(1, Math.round(middle))} ms`);
      }
    }
    return codes.length - waiting.left;
  }
}
