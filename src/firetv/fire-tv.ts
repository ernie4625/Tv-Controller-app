import { AdbClient, AdbError, type ConnectOptions } from './adb-client';
import { buildAppList, idsFor, isPackageName, parseCurrentApp, type TvApp } from './apps';
import { utf8 } from './bytes';
import { KEY_CODES, type RemoteKey } from './keys';

/** Problems with the request itself; the connection is fine. Safe to show as-is. */
export class CommandError extends Error {}

/** Past this many waiting presses the TV is behind, and playing them all back later would surprise. */
const MAX_WAITING_KEYS = 8;
/** A press unanswered this long means the link is dead; waiting longer only delays reconnecting. */
const KEY_TIMEOUT_MS = 4000;
const LIST_LIMIT = 512 * 1024;

/** A connected Fire TV: turns remote actions into commands, strictly in order. */
export class FireTv {
  /** Presses still waiting to be sent, which later presses may join. */
  private batch: { codes: number[]; sent: Promise<void> } | null = null;
  private tail: Promise<unknown> = Promise.resolve();

  private constructor(
    private readonly client: AdbClient,
    readonly name: string,
    /** Tells this TV apart from another device at the same address. Empty if it won't say. */
    readonly serial: string,
  ) {}

  static async connect(host: string, options: ConnectOptions): Promise<FireTv> {
    const client = await AdbClient.connect(host, options);
    try {
      const name = utf8(await client.shell('settings get global device_name')).trim();
      const named = name && name !== 'null' && !/error|exception/i.test(name);
      const serial = (await client.shell('getprop ro.serialno')).trim().slice(0, 64);
      return new FireTv(client, named ? [...name].slice(0, 40).join('') : 'Fire TV', serial);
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
    const code = KEY_CODES[key];
    if (this.batch) {
      if (this.batch.codes.length < MAX_WAITING_KEYS) this.batch.codes.push(code);
      return this.batch.sent;
    }
    const codes = [code];
    const sent = this.enqueue(async () => {
      if (this.batch?.codes === codes) this.batch = null;
      await this.client.shell(`input keyevent ${codes.join(' ')}`, KEY_TIMEOUT_MS);
    });
    this.batch = { codes, sent };
    return sent;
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

  /** Opens the app and returns the ID that worked, since some apps go by more than one. */
  async launch(app: TvApp): Promise<string> {
    if (!isPackageName(app.id)) throw new CommandError("That app can't be opened.");
    return this.enqueue(async () => {
      for (const id of idsFor(app)) {
        const output = await this.client.shell(
          `monkey -p ${id} -c android.intent.category.LAUNCHER ` +
            `-c android.intent.category.LEANBACK_LAUNCHER 1 2>&1`,
          15000,
        );
        if (!/No activities found|monkey aborted/i.test(output)) return id;
      }
      throw new CommandError(
        `${app.name} didn't open. Hold its button to remove it, or add it again.`,
      );
    });
  }

  /** The app on the TV screen right now. */
  async currentApp(): Promise<string> {
    const output = await this.enqueue(() =>
      this.client.shell("dumpsys window | grep -E 'mCurrentFocus=|mFocusedApp='", 8000),
    );
    const id = parseCurrentApp(output);
    if (!id) throw new CommandError('Open the app on the TV first, then save it.');
    return id;
  }

  /** Runs beside the key queue, so a slow answer never delays a button press. */
  async listApps(): Promise<TvApp[]> {
    const all = await this.client.shell('pm list packages', 15000, LIST_LIMIT);
    const user = await this.client.shell('pm list packages -3', 15000, LIST_LIMIT);
    return buildAppList(all, user);
  }

  private enqueue<T>(job: () => Promise<T>): Promise<T> {
    // Whatever is pressed after this job must not join a batch queued before it.
    this.batch = null;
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
      case 'unrecognised':
        return 'The TV no longer recognizes this iPhone. Connect to it again to approve it.';
      case 'unsupported':
        return "This TV answered in a way we don't support.";
      case 'lost':
      case 'timeout':
        return 'Lost contact with the TV.';
    }
  }
  return 'Something went wrong.';
}
