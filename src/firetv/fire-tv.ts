import { AdbClient, type ConnectOptions } from './adb-client';
import {
  buildAppList,
  idsFor,
  isPackageName,
  knownName,
  parseCurrentApp,
  type TvApp,
} from './apps';
import { utf8 } from './bytes';
import { CommandError } from './errors';
import { FastKeys } from './fast-keys';
import { KEY_CODES, type RemoteKey } from './keys';
import { showFor, type Show } from './shows';
import { MAIN_SETTINGS, SETTINGS, type SettingsPage } from './settings';

/** Past this many waiting presses the TV is behind, and playing them all back later would surprise. */
const MAX_WAITING_KEYS = 8;
/** A press unanswered this long means the link is dead; waiting longer only delays reconnecting. */
const KEY_TIMEOUT_MS = 4000;
const SWITCH_TIMEOUT_MS = 10000;
const ALIVE_MS = 1500;
const LIST_LIMIT = 512 * 1024;

/** A connected Fire TV: turns remote actions into commands, strictly in order. */
export class FireTv {
  /** Presses still waiting to be sent, which later presses may join. */
  private batch: { codes: number[]; sent: Promise<void> } | null = null;
  private switching: Promise<void> | null = null;
  private tail: Promise<unknown> = Promise.resolve();

  private readonly fast: FastKeys;

  private constructor(
    private readonly client: AdbClient,
    log: (line: string) => void,
    readonly name: string,
    /** Tells this TV apart from another device at the same address. Empty if it won't say. */
    readonly serial: string,
  ) {
    this.fast = new FastKeys(client, log);
  }

  static async connect(host: string, options: ConnectOptions): Promise<FireTv> {
    const client = await AdbClient.connect(host, options);
    try {
      const name = utf8(await client.shell('settings get global device_name')).trim();
      const named = name && name !== 'null' && !/error|exception/i.test(name);
      const serial = (await client.shell('getprop ro.serialno')).trim().slice(0, 64);
      const title = named ? [...name].slice(0, 40).join('') : 'Fire TV';
      return new FireTv(client, options.log ?? (() => {}), title, serial);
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

  /** Whether the link still works. One that doesn't is closed. */
  async isAlive(): Promise<boolean> {
    return this.client.shell('echo', ALIVE_MS).then(
      () => true,
      () => false,
    );
  }

  /**
   * Presses made while the TV is still handling the last are sent together next. That matters most
   * without the fast way, when the TV takes a noticeable moment to start each `input` command.
   */
  press(key: RemoteKey): Promise<void> {
    if (key === 'power' || key === 'wake') return this.switchOnOff(key);
    const code = KEY_CODES[key];
    if (this.batch) {
      if (this.batch.codes.length < MAX_WAITING_KEYS) this.batch.codes.push(code);
      return this.batch.sent;
    }
    const codes = [code];
    const sent = this.enqueue(async () => {
      if (this.batch?.codes === codes) this.batch = null;
      const done = this.fast.ready ? await this.fast.press(codes, KEY_TIMEOUT_MS) : 0;
      const rest = codes.slice(done);
      if (rest.length) {
        await this.client.shell(`input keyevent ${rest.join(' ')}`, KEY_TIMEOUT_MS);
      }
    });
    this.batch = { codes, sent };
    return sent;
  }

  /**
   * The Fire TV Cube ignores the Power key, so this looks at whether it's awake and sends Sleep or
   * Wake. Home follows Wake because that also brings on the television, where HDMI control allows it.
   * Tapping again while it's still switching doesn't switch it back.
   */
  private switchOnOff(key: 'power' | 'wake'): Promise<void> {
    if (this.switching) return this.switching;
    const { sleep, wake, home, power } = KEY_CODES;
    const on = key === 'power' ? sleep : wake;
    this.batch = null; // Later presses must come after this, not join earlier ones.
    const done = this.enqueue(async () => {
      await this.client.shell(
        `case "$(dumpsys power | grep mWakefulness=)" in ` +
          `*Awake*|*Dreaming*) input keyevent ${on};; ` +
          `*Asleep*|*Dozing*) input keyevent ${wake} ${home};; ` +
          `*) input keyevent ${key === 'power' ? power : wake};; esac`,
        SWITCH_TIMEOUT_MS,
      );
    }).finally(() => (this.switching = null));
    this.switching = done;
    return done;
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
    const show = showFor(app.id);
    if (show) return this.openShow(show, app);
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

  /** Hands the show's link to its app. If the app won't take it, the app itself opens instead. */
  private async openShow(show: Show, app: TvApp): Promise<string> {
    const name = knownName(show.app) ?? 'its app';
    const opened = await this.enqueue(async () => {
      for (const id of idsFor({ id: show.app, name })) {
        const output = await this.client.shell(`am start ${showIntent(show.url, id)} 2>&1`, 15000);
        if (!refused(output)) return true;
      }
      return false;
    });
    if (opened) return app.id;
    await this.launch({ id: show.app, name });
    throw new CommandError(`${name} opened, but it didn't accept the link to ${app.name}.`);
  }

  /** Opens a settings page, or the main one when this Fire TV doesn't have it. */
  async openSettings(page: SettingsPage): Promise<void> {
    await this.enqueue(async () => {
      for (const target of [SETTINGS[page].open, ...MAIN_SETTINGS]) {
        const output = await this.client.shell(`am start ${target} 2>&1`, 15000);
        if (!refused(output)) return;
      }
      throw new CommandError("Settings didn't open. Press Home, then go to Settings on the TV.");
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
/** `am start` repeats the link before its answer, so only lines that begin as errors count. */
const refused = (output: string) =>
  /^\s*(error|exception|security ?exception|java\.|android\.)/im.test(output);

/** Netflix on Fire TV is reported to want its own form; the others take their web links. */
function showIntent(url: string, packageName: string): string {
  const view = '-a android.intent.action.VIEW -d';
  const title = url.match(/^https:\/\/www\.netflix\.com\/title\/(\d+)$/)?.[1];
  return title
    ? `-n ${packageName}/.MainActivity ${view} netflix://title/${title} -f 0x10000020 -e amzn_deeplink_data ${title}`
    : `${view} ${shellQuote(url)} -p ${packageName}`;
}

function shellQuote(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}
