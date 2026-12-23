import { AdbClient, AdbError, type ConnectOptions } from './adb-client';
import { buildAppList, isPackageName, type TvApp } from './apps';
import { KEY_CODES, type RemoteKey } from './keys';

/** Problems with the request itself; the connection is fine. Safe to show as-is. */
export class CommandError extends Error {}

/** Past this many waiting presses the TV is behind, and playing them all back later would surprise. */
const MAX_WAITING_KEYS = 8;

/** A connected Fire TV: turns remote actions into commands, strictly in order. */
export class FireTv {
  private waiting: number[] = [];
  private flushing: Promise<void> | null = null;
  private tail: Promise<unknown> = Promise.resolve();

  private constructor(
    private readonly client: AdbClient,
    readonly name: string,
  ) {}

  static async connect(host: string, options: ConnectOptions): Promise<FireTv> {
    const client = await AdbClient.connect(host, options);
    try {
      const model = (await client.shell('settings get global device_name')).trim();
      const named = model && model !== 'null' && !/error|exception/i.test(model);
      return new FireTv(client, named ? model.slice(0, 40) : 'Fire TV');
    } catch (e) {
      client.close();
      throw e;
    }
  }

  onClose(listener: () => void) {
    this.client.onClose(listener);
  }

  close() {
    this.client.close();
  }

  /**
   * Each `input` command takes the TV a noticeable moment to start, so presses made while one is
   * running are sent together in the next.
   */
  press(key: RemoteKey): Promise<void> {
    if (this.waiting.length < MAX_WAITING_KEYS) this.waiting.push(KEY_CODES[key]);
    this.flushing ??= this.enqueue(async () => {
      this.flushing = null;
      const codes = this.waiting;
      this.waiting = [];
      await this.client.shell(`input keyevent ${codes.join(' ')}`);
    });
    return this.flushing;
  }

  async typeText(text: string): Promise<void> {
    if (!text) return;
    if (text.length > 500) throw new CommandError('That text is too long to send at once.');
    if (!/^[\x20-\x7e]+$/.test(text)) {
      throw new CommandError('Fire TV only accepts plain letters, numbers and symbols.');
    }
    // `input text` reads "%s" as a space, so a literal "%s" must be split across two commands.
    const parts = text.split(/(?<=%)(?=s)/).map((p) => p.replace(/ /g, '%s'));
    const command = parts.map((p) => `input text ${shellQuote(p)}`).join(' && ');
    await this.enqueue(() => this.client.shell(command));
  }

  async launch(app: { id: string; name: string }): Promise<void> {
    if (!isPackageName(app.id)) throw new CommandError("That app can't be opened.");
    const output = await this.enqueue(() =>
      this.client.shell(
        `monkey -p ${app.id} -c android.intent.category.LAUNCHER ` +
          `-c android.intent.category.LEANBACK_LAUNCHER 1 2>&1`,
        15000,
      ),
    );
    if (/No activities found|monkey aborted/i.test(output)) {
      throw new CommandError(`${app.name} couldn't be opened. Is it still installed?`);
    }
  }

  /** Runs beside the key queue, so a slow answer never delays a button press. */
  async listApps(): Promise<TvApp[]> {
    const all = await this.client.shell('pm list packages', 15000);
    const user = await this.client.shell('pm list packages -3', 15000);
    return buildAppList(all, user);
  }

  private enqueue<T>(job: () => Promise<T>): Promise<T> {
    const next = this.tail.then(job);
    this.tail = next.catch(() => {});
    return next;
  }
}

/** Single quotes stop the TV's shell from interpreting anything inside. */
function shellQuote(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

export function explain(e: unknown): string {
  if (e instanceof CommandError) return e.message;
  if (e instanceof AdbError) {
    switch (e.reason) {
      case 'unreachable':
        return "Can't reach the TV. Check that it's on, that ADB Debugging is on, and that your iPhone is on the same Wi-Fi with Local Network allowed in iPhone Settings.";
      case 'not-approved':
        return 'The TV didn\'t approve this iPhone. Try again and choose "Always allow" on the TV.';
      case 'unsupported':
        return "This TV answered in a way we don't support.";
      case 'lost':
      case 'timeout':
        return 'Lost contact with the TV.';
    }
  }
  return 'Something went wrong.';
}
