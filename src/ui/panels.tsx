import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { Platform } from 'react-native';

import { guessName, idsFor, knownName, type TvApp } from '@/firetv/apps';
import { explain } from '@/firetv/errors';
import { SETTINGS, type SettingsPage } from '@/firetv/settings';
import { findShow, nameIn, showFor } from '@/firetv/shows';
import { runsByItself, understand, type Command } from '@/firetv/voice';
import { tvStore, useTv } from '@/store';
import type { Found } from '@/store/television';

import { Btn, Field, Heading, Note, Panel, Problem, Row } from './panel';
import { FINISHES } from './theme';

/** In a browser, the helper on the Mac is what the TV sees. */
const HOST = Platform.OS === 'web' ? 'Mac' : 'iPhone';

/** Runs an action and keeps its error message for the panel to show. */
function useAction(startBusy = false) {
  const [busy, setBusy] = useState(startBusy);
  const [error, setError] = useState<string | null>(null);
  const run = async (action: () => Promise<unknown>): Promise<boolean> => {
    setBusy(true);
    setError(null);
    // Not try/finally: React Compiler skips components that use it.
    const problem = await action().then(
      () => null,
      (e: unknown) => explain(e),
    );
    setError(problem || null);
    setBusy(false);
    return problem === null;
  };
  return { busy, error, run };
}

/** iPhone keyboards curl quotes and stretch dashes, which the TV can't type. */
export const plain = (text: string) =>
  text
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/\u2026/g, '...')
    .replace(/\u00a0/g, ' ')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');

/**
 * A key was tapped: one letter more or less at the end. Dictation also makes tiny changes, but to
 * punctuation, digits or a whole word ("Pause" to "Pause.").
 */
function oneLetterApart(before: string, after: string): boolean {
  const [a, b] = [before, after].map((t) => t.toLowerCase().replace(/[^a-z]/g, ''));
  return Math.abs(a.length - b.length) === 1 && (a.startsWith(b) || b.startsWith(a));
}

/** Speech arrives in words, typing in letters. Pausing this long after speaking is enough to go. */
const SPOKEN_PAUSE_MS = 1300;

/** Commands or text, spoken with the keyboard's own microphone or typed. */
export function TalkPanel(p: { onCommand: (command: Command) => void; onClose: () => void }) {
  const s = useTv();
  const [text, setText] = useState('');
  const [typedByHand, setTypedByHand] = useState(false);
  const [lost, setLost] = useState(false);
  const { busy, error, run } = useAction();
  const apps = [...s.remote.apps, ...(s.tv?.apps ?? [])];
  const command = understand(text, apps);

  const obey = () => {
    if (!command) {
      setLost(true);
      return;
    }
    p.onClose();
    p.onCommand(command);
  };
  const onPause = useEffectEvent(obey);
  const spoken = !typedByHand && runsByItself(text, apps);
  useEffect(() => {
    if (!spoken) return;
    const timer = setTimeout(() => onPause(), SPOKEN_PAUSE_MS);
    return () => clearTimeout(timer);
  }, [spoken, text]);

  const change = (next: string) => {
    if (next === '') setTypedByHand(false);
    else if (oneLetterApart(text, next)) setTypedByHand(true);
    setText(next);
    setLost(false);
  };
  const send = async () => {
    if (!text || busy) return;
    // This is text for the TV now, so it must not also run as a command.
    setTypedByHand(true);
    if (await run(() => tvStore.typeText(plain(text)))) change('');
  };
  return (
    <Panel title="Say it or type it" onClose={p.onClose}>
      <Field
        autoFocus
        value={text}
        onChangeText={change}
        placeholder="Open Netflix"
        accessibilityLabel="What to do, or text for the TV"
        returnKeyType="go"
        submitBehavior="submit"
        onSubmitEditing={() => (command ? obey() : void send())}
      />
      <Row>
        <Btn grow go={command !== null} title="Do it" disabled={!text} onPress={() => obey()} />
        <Btn
          grow
          go={text !== '' && command === null}
          title={busy ? 'Sending…' : 'Type on TV'}
          disabled={!text || busy}
          onPress={() => void send()}
        />
      </Row>
      <Problem text={error ?? (lost ? 'I don’t know that one yet.' : null)} />
      <Note>
        To talk, tap the microphone on your iPhone’s keyboard. Try “open Netflix”, “volume up five”,
        “pause” or “sleep in 30 minutes”, and it happens when you stop talking. If it doesn’t, tap
        Do it.
      </Note>
      <Row>
        <Btn grow title="Delete on TV" onPress={() => void run(() => tvStore.press('backspace'))} />
        <Btn grow title="Enter on TV" onPress={() => void run(() => tvStore.press('enter'))} />
      </Row>
      <Note>
        For “Type on TV”, open a search box there first. Don’t type passwords: this connection isn’t
        encrypted.
      </Note>
    </Panel>
  );
}

export function TvPanel(p: { onClose: () => void }) {
  const s = useTv();
  const [address, setAddress] = useState('');
  const [searched, setSearched] = useState(false);
  const [showLog, setShowLog] = useState(false);
  const { error, run } = useAction();
  const working = s.status === 'preparing' || s.status === 'connecting';

  // Closes itself once a connection the user asked for here is up, even if the app was left meanwhile.
  const waiting = useRef(false);
  const { onClose } = p;
  useEffect(() => {
    if (s.status !== 'connected' || !waiting.current) return;
    waiting.current = false;
    onClose();
  }, [s.status, onClose]);
  const connect = (ip: string) => {
    // Set after the call: it moves the status away from an older 'connected' first.
    const done = run(() => tvStore.connect(ip));
    waiting.current = true;
    return done;
  };
  const search = async () => {
    await run(() => tvStore.search());
    setSearched(true);
  };

  if (s.status === 'approve') {
    return (
      <Panel title="Look at your TV" onClose={p.onClose}>
        <Note>
          The TV is asking whether to allow this {HOST}. With your Fire TV remote, tick “Always
          allow from this computer”, then choose OK.
        </Note>
        <Note>Only accept it while you are setting up your own remote.</Note>
        <Btn title="Cancel" onPress={() => tvStore.cancel()} />
      </Panel>
    );
  }

  // Only in a browser: nothing here can help until the helper on the Mac answers.
  if (!s.ready && s.status === 'error') {
    return (
      <Panel title="Not connected to your Mac" onClose={p.onClose}>
        <Problem text={s.error} />
      </Panel>
    );
  }

  return (
    <Panel title={s.tv ? s.tv.name : 'Connect your Fire TV'} onClose={p.onClose}>
      {s.status === 'connected' && <Note>Connected at {s.tv?.ip}.</Note>}
      {s.status === 'preparing' && (
        <Note>Getting this {HOST} ready. The first time can take a minute.</Note>
      )}
      {s.status === 'connecting' && <Note>Connecting…</Note>}
      <Problem text={error ?? s.error} />

      {s.tv && s.status !== 'connected' && (
        <Btn
          go
          title={working ? 'Connecting…' : 'Connect again'}
          disabled={working}
          onPress={() => void connect(s.tv!.ip)}
        />
      )}
      {!s.tv && (
        <Note>
          Turn the TV on, and keep this {HOST} on the same network. ADB Debugging must be on:
          Settings › My Fire TV › Developer Options.
        </Note>
      )}
      <Btn
        go={!s.tv}
        title={s.searching ? 'Searching…' : s.tv ? 'Find another TV' : 'Find my TV'}
        disabled={s.searching || working}
        onPress={() => void search()}
      />
      {s.found.map((ip) => (
        <Btn
          key={ip}
          title={ip === s.tv?.ip ? s.tv.name : 'Connect to this device'}
          detail={ip}
          disabled={working}
          onPress={() => void connect(ip)}
        />
      ))}
      {searched && !s.searching && !error && s.found.length === 0 && (
        <Note>
          No TV answered.{' '}
          {HOST === 'iPhone' &&
            'If iPhone Settings › Privacy & Security › Local Network lists CouchPilot, turn it on. '}
          You can also type the TV’s address below. On the TV it’s under Settings › My Fire TV ›
          About › Network.
        </Note>
      )}
      {(searched || s.tv) && (
        <Row>
          <AddressField
            value={address}
            onChange={setAddress}
            onSubmit={() => void connect(address)}
          />
          <Btn
            title="Connect"
            disabled={!address || working}
            onPress={() => void connect(address)}
          />
        </Row>
      )}

      {s.tv && s.television && <TelevisionSetup linked={s.television.linked} />}

      <Heading>Remote color</Heading>
      <Row>
        {Object.entries(FINISHES).map(([id, f]) => (
          <Btn
            key={id}
            grow
            title={f.label}
            on={s.remote.finish === id}
            onPress={() => tvStore.setFinish(id)}
          />
        ))}
      </Row>
      {s.log.length > 0 && (
        <Btn
          title={showLog ? 'Hide connection details' : 'Connection details'}
          onPress={() => setShowLog(!showLog)}
        />
      )}
      {showLog && <Note>{s.log.join('\n')}</Note>}
      {s.tv && <Btn title="Forget this TV" onPress={() => tvStore.forget()} />}
    </Panel>
  );
}

/** For televisions that ignore the volume presses the Fire TV passes on, and for their own menus. */
function TelevisionSetup(p: { linked: string | null }) {
  const [step, setStep] = useState<'ask' | 'looking' | 'allow' | 'check'>('ask');
  const [found, setFound] = useState<Found | null>(null);
  const [address, setAddress] = useState('');
  const last = useRef('');
  const { error, run } = useAction();

  const link = async (ip: string, otherWay = false) => {
    last.current = ip;
    setStep('allow');
    const ok = await run(() => tvStore.linkTelevision(ip, otherWay));
    setStep(ok ? 'check' : 'ask');
    if (ok) setFound(null);
  };
  const look = async () => {
    setStep('looking');
    let all: Found | null = null;
    await run(async () => {
      all = await tvStore.findTelevisions();
    });
    setFound(all);
    const only = onlyOne(all);
    if (only) return link(only);
    setStep('ask');
  };

  if (step === 'check') {
    return (
      <>
        <Heading>Samsung TV</Heading>
        <Note>Did the volume on the Samsung TV just go up and back down?</Note>
        <Btn go title="Yes, it moved" onPress={() => setStep('ask')} />
        <Btn title="No, try another way" onPress={() => void link(last.current, true)} />
      </>
    );
  }
  const missing = found !== null && found.televisions.length === 0;
  return (
    <>
      <Heading>Samsung TV</Heading>
      {step === 'allow' ? (
        <Note>
          Look at your Samsung TV. If it asks to allow CouchPilot, choose Allow with the Samsung
          remote, or with a USB mouse plugged into the TV. Then watch its volume.
        </Note>
      ) : p.linked ? (
        <Note>
          Volume and Mute go straight to {p.linked}. For its menus, tap TV next to the arrows.
        </Note>
      ) : (
        !missing && (
          <Note>
            Volume buttons do nothing? This remote can control a Samsung TV itself: its volume,
            settings and source. Turn the TV on first.
          </Note>
        )
      )}
      <Problem text={error} />
      {missing && step === 'ask' && (
        <>
          <Note>
            No Samsung TV answered on your home network ({found.network}.x). The TV needs its own
            connection to the same Wi-Fi as your Mac, even though the Fire TV does the streaming.
          </Note>
          <Note>
            On the TV: Settings › General › Network › Open Network Settings. Then try again here.
          </Note>
          {found.others.length > 0 && (
            <Note>Something else answered at {found.others.slice(0, 6).join(', ')}.</Note>
          )}
          <Note>
            Already connected? Type its address. On the TV it’s under Network › Network Status › IP
            Settings.
          </Note>
          <Row>
            <AddressField
              label="Samsung TV address"
              value={address}
              onChange={setAddress}
              onSubmit={() => void link(address)}
            />
            <Btn title="Connect" disabled={!address} onPress={() => void link(address)} />
          </Row>
        </>
      )}
      {step === 'ask' &&
        found?.televisions.map((t) => (
          <Btn key={t.ip} title={t.name} detail={t.ip} onPress={() => void link(t.ip)} />
        ))}
      <Btn
        title={
          step === 'looking'
            ? 'Looking for your TV…'
            : step === 'allow'
              ? 'Waiting for your TV…'
              : missing
                ? 'Look again'
                : p.linked
                  ? 'Set up again'
                  : 'Set up my Samsung TV'
        }
        disabled={step !== 'ask'}
        onPress={() => void look()}
      />
      {p.linked && step === 'ask' && (
        <Btn
          title="Stop controlling the Samsung TV"
          onPress={() => void run(() => tvStore.unlinkTelevision())}
        />
      )}
    </>
  );
}

const onlyOne = (f: Found | null) => (f?.televisions.length === 1 ? f.televisions[0].ip : null);

function AddressField(p: {
  label?: string;
  value: string;
  onChange: (v: string) => void;
  onSubmit: () => void;
}) {
  return (
    <Field
      grow
      value={p.value}
      onChangeText={(v) => p.onChange(v.replace(',', '.'))}
      placeholder={p.label ? '192.168.1.40' : '192.168.1.3'}
      accessibilityLabel={p.label ?? 'TV address'}
      keyboardType="decimal-pad"
      onSubmitEditing={p.onSubmit}
    />
  );
}

/** Every app installed on the TV that isn't on the remote yet. */
export function ListPanel(p: { onPick: (app: TvApp) => void; onClose: () => void }) {
  const s = useTv();
  const { busy, error, run } = useAction(true);
  // Read again each time, so an app downloaded a minute ago is there.
  useEffect(() => {
    void run(() => tvStore.refreshApps());
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, on opening
  }, []);
  const here = new Set(s.remote.apps.flatMap(idsFor));
  const apps = (s.tv?.apps ?? []).filter((a) => !here.has(a.id));
  const own = apps.filter((a) => !knownName(a.id));
  const known = apps.filter((a) => knownName(a.id));
  const row = (a: TvApp) => (
    <Btn
      key={a.id}
      title={a.name}
      detail={knownName(a.id) ? undefined : a.id}
      onPress={() => p.onPick(a)}
    />
  );
  return (
    <Panel title="Add one of your apps" onClose={p.onClose}>
      {own.length > 0 && <Heading>Your own apps</Heading>}
      {own.map(row)}
      {known.length > 0 && <Heading>Streaming apps</Heading>}
      {known.map(row)}
      <Problem text={error} />
      {busy ? (
        <Note>Reading the apps on your TV…</Note>
      ) : (
        !error && (
          <Note>
            {apps.length
              ? 'Pick any app to give it a button. Some names are guesses; you can type your own next.'
              : 'Nothing more to add. If an app is missing, open it on the TV and tap Save app instead.'}
          </Note>
        )
      )}
    </Panel>
  );
}

const SLEEP_MINUTES = [15, 30, 45, 60, 90, 120];
/** An iPhone stops an app's timers soon after it leaves the screen; the helper on the Mac keeps going. */
export const HAS_TIMER = Platform.OS === 'web';

export const clock = (at: number) =>
  new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

export function SleepPanel(p: { onKey: (key: 'sleep' | 'wake') => void; onClose: () => void }) {
  const s = useTv();
  const { busy, error, run } = useAction();
  const press = (key: 'sleep' | 'wake') => {
    p.onClose();
    p.onKey(key);
  };
  const timer = async (minutes: number | null) => {
    if (await run(() => tvStore.setSleep(minutes))) p.onClose();
  };
  return (
    <Panel title="Sleep" onClose={p.onClose}>
      <Row>
        <Btn grow go title="Sleep now" onPress={() => press('sleep')} />
        <Btn grow title="Wake up" onPress={() => press('wake')} />
      </Row>
      {HAS_TIMER && (
        <>
          <Heading>Sleep timer</Heading>
          {[SLEEP_MINUTES.slice(0, 3), SLEEP_MINUTES.slice(3)].map((row) => (
            <Row key={row[0]}>
              {row.map((n) => (
                <Btn
                  key={n}
                  grow
                  title={n < 60 ? `${n} min` : `${n / 60} hr`}
                  disabled={busy}
                  onPress={() => void timer(n)}
                />
              ))}
            </Row>
          ))}
          <Problem text={error} />
          {s.sleepAt === null ? (
            <Note>The TV goes to sleep by itself, even with your phone locked.</Note>
          ) : (
            <>
              <Note>The TV goes to sleep at {clock(s.sleepAt)}.</Note>
              <Btn title="Turn the timer off" disabled={busy} onPress={() => void timer(null)} />
            </>
          )}
        </>
      )}
    </Panel>
  );
}

export function SettingsPanel(p: {
  onPick: (page: SettingsPage) => void;
  /** Opens the television's own settings, or where to set it up. */
  onTelevision: () => void;
  onClose: () => void;
}) {
  const { television } = useTv();
  const pages = Object.keys(SETTINGS) as SettingsPage[];
  return (
    <Panel title="Settings" onClose={p.onClose}>
      {television && (
        <>
          <Heading>Samsung TV</Heading>
          <Btn
            title={television.linked ? 'Samsung TV settings' : 'Set up my Samsung TV'}
            onPress={p.onTelevision}
          />
          <Heading>Fire TV</Heading>
        </>
      )}
      <Btn go title={SETTINGS.main.label} onPress={() => p.onPick('main')} />
      <Heading>Go straight to</Heading>
      {pages
        .filter((page) => page !== 'main')
        .map((page) => (
          <Btn key={page} title={SETTINGS[page].label} onPress={() => p.onPick(page)} />
        ))}
      <Note>They open on the TV. Then use the arrows and OK as usual.</Note>
    </Panel>
  );
}

/** Turns a link shared from a streaming app on the phone into a button. */
export function ShowPanel(p: { onPick: (show: TvApp) => void; onClose: () => void }) {
  const [text, setText] = useState('');
  const show = findShow(text);
  const next = () => {
    if (show) p.onPick({ id: show.url, name: nameIn(text) });
  };
  return (
    <Panel title="Add a favorite show" onClose={p.onClose}>
      <Note>
        On your iPhone, open the show in Netflix, YouTube, Prime Video, HBO Max, Paramount+, Disney+
        or Hulu. Tap Share, then Copy Link, and paste it here.
      </Note>
      <Field
        value={text}
        onChangeText={setText}
        placeholder="Paste the link"
        accessibilityLabel="Link to the show"
        returnKeyType="done"
        onSubmitEditing={next}
      />
      <Problem
        text={
          text.trim() && !show ? 'That doesn’t look like a link to a show in these apps.' : null
        }
      />
      {show && <Note>Found it. This one opens in {knownName(show.app)}.</Note>}
      <Btn go title="Next" disabled={!show} onPress={next} />
    </Panel>
  );
}

/** Names a newly added app, or changes one already on the remote. */
export function AppPanel(p: { app: TvApp; onAdded: (app: TvApp) => void; onClose: () => void }) {
  const s = useTv();
  const at = s.remote.apps.findIndex((a) => a.id === p.app.id);
  const show = showFor(p.app.id);
  const [name, setName] = useState(p.app.name || (show ? '' : guessName(p.app.id)));
  const { error, run } = useAction();
  const save = async () => {
    const saved = await run(async () => {
      if (at < 0) await tvStore.addApp({ id: p.app.id, name });
      else await tvStore.renameApp(p.app.id, name);
    });
    if (!saved) return;
    if (at < 0) p.onAdded({ id: p.app.id, name });
    p.onClose();
  };
  return (
    <Panel
      title={at >= 0 ? p.app.name : show ? 'Name this show' : 'Name this app'}
      onClose={p.onClose}
    >
      <Field
        autoFocus={at < 0}
        selectTextOnFocus
        value={name}
        onChangeText={setName}
        maxLength={24}
        autoCapitalize="words"
        placeholder={show ? 'Name of the show' : undefined}
        accessibilityLabel="Name on the button"
        returnKeyType="done"
        onSubmitEditing={() => void save()}
      />
      <Btn
        go
        title={at < 0 ? 'Add to remote' : 'Save name'}
        disabled={!name.trim()}
        onPress={() => void save()}
      />
      <Problem text={error} />
      {at >= 0 && (
        <>
          <Row>
            <Btn
              grow
              title="Move earlier"
              disabled={at === 0}
              onPress={() => tvStore.moveApp(p.app.id, -1)}
            />
            <Btn
              grow
              title="Move later"
              disabled={at === s.remote.apps.length - 1}
              onPress={() => tvStore.moveApp(p.app.id, 1)}
            />
          </Row>
          <Btn
            title="Remove from remote"
            onPress={() => {
              tvStore.removeApp(p.app.id);
              p.onClose();
            }}
          />
          <Note>
            {show
              ? `Opens in ${knownName(show.app)}.`
              : 'Removing it here doesn’t delete it from the TV.'}
          </Note>
        </>
      )}
    </Panel>
  );
}
