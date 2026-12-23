import { useState } from 'react';

import { guessName, knownName, type TvApp } from '@/firetv/apps';
import { explain } from '@/firetv/fire-tv';
import { tvStore, useTv } from '@/store';

import { Btn, Field, Heading, Note, Panel, Problem, Row } from './panel';
import { FINISHES } from './theme';

/** Runs an action and keeps its error message for the panel to show. */
function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (action: () => Promise<unknown>): Promise<boolean> => {
    setBusy(true);
    setError(null);
    try {
      await action();
      return true;
    } catch (e) {
      setError(explain(e));
      return false;
    } finally {
      setBusy(false);
    }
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

export function TypePanel(p: { onClose: () => void }) {
  const [text, setText] = useState('');
  const { busy, error, run } = useAction();
  const send = async () => {
    if (!text || busy) return;
    if (await run(() => tvStore.typeText(plain(text)))) setText('');
  };
  return (
    <Panel title="Type on the TV" onClose={p.onClose}>
      <Field
        autoFocus
        value={text}
        onChangeText={setText}
        placeholder="Search for a show"
        accessibilityLabel="Text to type on the TV"
        returnKeyType="send"
        submitBehavior="submit"
        onSubmitEditing={() => void send()}
      />
      <Btn
        go
        title={busy ? 'Sending…' : 'Send text'}
        disabled={!text || busy}
        onPress={() => void send()}
      />
      <Row>
        <Btn grow title="Delete on TV" onPress={() => void run(() => tvStore.press('backspace'))} />
        <Btn grow title="Enter on TV" onPress={() => void run(() => tvStore.press('enter'))} />
      </Row>
      <Problem text={error} />
      <Note>
        Open a search box on the TV first. Don’t type passwords here: this connection isn’t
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

  const connect = async (ip: string) => {
    if (await run(() => tvStore.connect(ip))) p.onClose();
  };
  const search = async () => {
    await run(() => tvStore.search());
    setSearched(true);
  };

  if (s.status === 'approve') {
    return (
      <Panel title="Look at your TV" onClose={p.onClose}>
        <Note>
          The TV is asking whether to allow this iPhone. With your Fire TV remote, tick “Always
          allow from this computer”, then choose OK.
        </Note>
        <Note>Only accept it while you are connecting one of your own phones.</Note>
        <Btn title="Cancel" onPress={() => tvStore.pause()} />
      </Panel>
    );
  }

  return (
    <Panel title={s.tv ? s.tv.name : 'Connect your Fire TV'} onClose={p.onClose}>
      {s.status === 'connected' && <Note>Connected at {s.tv?.ip}.</Note>}
      {s.status === 'preparing' && (
        <Note>Getting this iPhone ready. The first time can take a minute.</Note>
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
          Turn the TV on, and keep this iPhone on the same Wi-Fi. ADB Debugging must be on: Settings
          › My Fire TV › Developer Options.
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
          No TV answered. If iPhone Settings › Privacy & Security › Local Network lists CouchPilot,
          turn it on. You can also type the TV’s address below. On the TV it’s under Settings › My
          Fire TV › About › Network.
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

function AddressField(p: { value: string; onChange: (v: string) => void; onSubmit: () => void }) {
  return (
    <Field
      grow
      value={p.value}
      onChangeText={(v) => p.onChange(v.replace(',', '.'))}
      placeholder="192.168.1.3"
      accessibilityLabel="TV address"
      keyboardType="decimal-pad"
      onSubmitEditing={p.onSubmit}
    />
  );
}

/** Every app installed on the TV that isn't on the remote yet. */
export function ListPanel(p: { onPick: (app: TvApp) => void; onClose: () => void }) {
  const s = useTv();
  const here = new Set(s.remote.apps.flatMap((a) => [a.id, a.name]));
  const apps = (s.tv?.apps ?? []).filter((a) => !here.has(a.id) && !here.has(a.name));
  return (
    <Panel title="Apps on your TV" onClose={p.onClose}>
      {apps.map((a) => (
        <Btn
          key={a.id}
          title={a.name}
          detail={knownName(a.id) ? undefined : a.id}
          onPress={() => p.onPick(a)}
        />
      ))}
      <Note>
        {apps.length
          ? 'Some names are guesses. You can rename an app after picking it.'
          : 'Nothing more to add. If an app is missing, open it on the TV and tap Save app instead.'}
      </Note>
    </Panel>
  );
}

/** Names a newly added app, or changes one already on the remote. */
export function AppPanel(p: { app: TvApp; onClose: () => void }) {
  const s = useTv();
  const at = s.remote.apps.findIndex((a) => a.id === p.app.id);
  const [name, setName] = useState(p.app.name || guessName(p.app.id));
  const { error, run } = useAction();
  const save = async () => {
    if (await run(async () => tvStore.addApp({ id: p.app.id, name }))) p.onClose();
  };
  return (
    <Panel title={at < 0 ? 'Name this app' : p.app.name} onClose={p.onClose}>
      <Field
        autoFocus={at < 0}
        selectTextOnFocus
        value={name}
        onChangeText={setName}
        maxLength={24}
        autoCapitalize="words"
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
          <Note>Removing it here doesn’t delete it from the TV.</Note>
        </>
      )}
    </Panel>
  );
}
