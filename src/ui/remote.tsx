import * as Haptics from 'expo-haptics';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, Pressable, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { knownName, type TvApp } from '@/firetv/apps';
import { explain } from '@/firetv/errors';
import type { RemoteKey } from '@/firetv/keys';
import { SETTINGS, type SettingsPage } from '@/firetv/settings';
import type { Command } from '@/firetv/voice';
import { tvStore, useTv, type TvState } from '@/store';
import { isMenuKey, type TelevisionKey } from '@/store/television';

import { AppGrid, RECORD_HELP, RecordBar, TELEVISION_HELP, TelevisionBar } from './apps';
import { Body } from './body';
import { Key, Legend, type IconName } from './key';
import { Sheet } from './panel';
import {
  AppPanel,
  HAS_TIMER,
  ListPanel,
  SettingsPanel,
  ShowPanel,
  SleepPanel,
  TalkPanel,
  TvPanel,
  clock,
  plain,
} from './panels';
import { Ring } from './ring';
import { Rocker } from './rocker';
import { BRASS_CAP, COLOR, FINISHES, gradient, RED_CAP, useMetrics, type Metrics } from './theme';

type Open = null | 'tv' | 'talk' | 'list' | 'show' | 'sleep' | 'settings' | { app: TvApp };
/** Longer than a double tap. */
const SETTLE_MS = 500;
/** What fits in the little display; the TV panel shows the rest. */
const MAX_SAY = 85;

type Say = { text: string; bad?: boolean; offline?: boolean } | null;

const NAMES: Partial<Record<RemoteKey, string>> = {
  up: 'Up',
  down: 'Down',
  left: 'Left',
  right: 'Right',
  select: 'OK',
  back: 'Back',
  home: 'Home',
  menu: 'Menu',
  playPause: 'Play / Pause',
  rewind: 'Rewind',
  fastForward: 'Fast-forward',
  volumeUp: 'Volume up',
  volumeDown: 'Volume down',
  mute: 'Mute',
  power: 'Power',
  sleep: 'Sleep',
  wake: 'Waking the TV',
};

/** Around the ring: left and top edges in design units. */
const CLUSTER: { k: RemoteKey; icon: IconName; at: [number, number]; wide?: boolean }[] = [
  { k: 'back', icon: 'arrow-u-left-top', at: [3, 192] },
  { k: 'home', icon: 'home-outline', at: [136, 259] },
  { k: 'menu', icon: 'menu', at: [269, 192] },
  { k: 'rewind', icon: 'rewind', at: [14, 272], wide: true },
  { k: 'playPause', icon: 'play-pause', at: [122, 339], wide: true },
  { k: 'fastForward', icon: 'fast-forward', at: [230, 272], wide: true },
];

const PANEL_KEYS: { panel: 'sleep' | 'settings'; label: string; icon: IconName; left: number }[] = [
  { panel: 'sleep', label: 'Sleep', icon: 'power-sleep', left: 14 },
  { panel: 'settings', label: 'Settings', icon: 'cog-outline', left: 230 },
];

export function Remote() {
  const s = useTv();
  const m = useMetrics();
  const { u } = m;
  const f = FINISHES[s.remote.finish] ?? FINISHES.green;
  const [open, setOpen] = useState<Open>(null);
  const close = useCallback(() => setOpen(null), []);
  const [mode, setMode] = useState<'use' | 'record' | 'television'>('use');
  const recording = mode === 'record' && s.tv !== null;
  // Forgetting the TV ends it for good, not just until the next TV.
  if (mode === 'record' && !s.tv) setMode('use');
  const television = s.tv ? (s.television?.linked ?? null) : null;
  if (mode === 'television' && !television) setMode('use');
  const onTelevision = mode === 'television' && television !== null;
  const [added, setAdded] = useState<{ id: string } | null>(null);
  const swapped = useRef(0);
  const session = useRef(0);
  const [saving, setSaving] = useState(false);
  const [say, setSay] = useState<Say>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  /** Swaps the app buttons for one of the bars, or back. Anything still being saved is dropped. */
  const swap = (to: typeof mode) => {
    swapped.current = Date.now();
    session.current++;
    setSaving(false);
    setMode(to);
    if (to !== 'use') {
      AccessibilityInfo.announceForAccessibility(to === 'record' ? RECORD_HELP : TELEVISION_HELP);
    }
  };
  /** Ignores the second half of a double tap, which would land on whatever just appeared there. */
  const settled = (action: () => void) => {
    if (Date.now() - swapped.current > SETTLE_MS) action();
  };

  const tell = (text: string, bad = false) => {
    clearTimeout(timer.current);
    // Empty when the app was left meanwhile: nothing went wrong.
    setSay(text ? { text, bad, offline: tvStore.get().status !== 'connected' } : null);
    timer.current = setTimeout(() => setSay(null), bad ? 5000 : 1300);
    if (bad && text) {
      AccessibilityInfo.announceForAccessibility(text);
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error).catch(() => {});
    }
  };

  /** Shows what was pressed, or why it didn't work. Rejects so a held button stops repeating. */
  const act = async (label: string, action: () => Promise<unknown>) => {
    if (!s.tv) {
      setOpen('tv');
      return;
    }
    tell(label);
    try {
      await action();
    } catch (e) {
      tell(explain(e), true);
      throw e;
    }
  };
  const pressTelevision = (label: string, key: TelevisionKey) =>
    act(label, () => tvStore.pressTelevision(key));
  const press = (key: RemoteKey) => {
    const label = NAMES[key] ?? key;
    return onTelevision && isMenuKey(key)
      ? pressTelevision(label, key)
      : act(label, () => tvStore.press(key));
  };

  /** Closes the television's menus and gives the buttons back to the Fire TV. */
  const leaveTelevision = () => {
    if (!onTelevision) return;
    swap('use');
    // If this fails, its menu stays up, which the user can see.
    tvStore.pressTelevision('exit').catch(() => {});
  };

  // What opens on the Fire TV is steered there too, so these leave the television's menus first.
  const launch = (app: TvApp) => {
    leaveTelevision();
    return act(`Opening ${app.name}`, () => tvStore.launch(app));
  };
  const settings = (page: SettingsPage) => {
    leaveTelevision();
    return act(`Opening ${SETTINGS[page].label}`, () => tvStore.openSettings(page));
  };
  const obey = async (c: Command) => {
    switch (c.do) {
      case 'press':
        // One at a time: the TV drops presses that pile up.
        for (let i = 0; i < c.times; i++) await press(c.key);
        return;
      case 'open':
        return launch(c.app);
      case 'settings':
        return settings(c.page);
      case 'sleep':
        if (!HAS_TIMER) return setOpen('sleep');
        return act(c.minutes === null ? 'Timer is off' : 'Timer is on', () =>
          tvStore.setSleep(c.minutes),
        );
      case 'type':
        leaveTelevision();
        return act('Typing on the TV', () => tvStore.typeText(plain(c.text)));
    }
  };

  const saveCurrent = async () => {
    const mine = session.current;
    setSaving(true);
    // Not try/finally: React Compiler would skip this whole component.
    await tvStore.currentApp().then(
      (id) => {
        if (mine === session.current) void add({ id, name: knownName(id) ?? '' });
      },
      (e: unknown) => {
        if (mine === session.current) tell(explain(e), true);
      },
    );
    if (mine === session.current) setSaving(false);
  };
  /** Apps we know get their name at once; the rest ask for one. */
  const add = async (app: TvApp) => {
    swap('use');
    const button = tvStore.buttonFor(app.id);
    if (button) {
      // Keep the name the user gave it, but trust the ID the TV reports.
      if (button.id !== app.id) tvStore.correctApp(button.id, app.id);
      setOpen(null);
      setAdded({ id: app.id });
      tell(`${button.name} is on the remote`);
      AccessibilityInfo.announceForAccessibility(`${button.name} is on the remote`);
      return;
    }
    if (!knownName(app.id)) {
      setOpen({ app });
      return;
    }
    setOpen(null);
    try {
      await tvStore.addApp(app);
    } catch (e) {
      tell(explain(e), true);
      return;
    }
    setAdded({ id: app.id });
    tell(`${app.name} added`);
    AccessibilityInfo.announceForAccessibility(`${app.name} added`);
  };

  const round = { width: u(58), height: u(58) };
  const key = { m, background: f.cap, radius: u(30) };
  return (
    <SafeAreaView
      style={[
        styles.stage,
        gradient('radial-gradient(120% 70% at 12% 0%, #37302a 0%, #1a1613 45%, #0b0a09 100%)'),
      ]}
    >
      <Body m={m} f={f}>
        <View
          style={[
            styles.deck,
            { paddingTop: u(17), paddingHorizontal: u(18), paddingBottom: u(12) },
          ]}
        >
          <View style={[styles.row, { gap: u(15), height: u(60) }]}>
            <Glass
              s={s}
              television={onTelevision ? television : null}
              say={say?.bad && say.offline && s.status === 'connected' ? null : say}
              radius={u(30)}
              onPress={() => setOpen('tv')}
            />
            <Key
              {...key}
              label="Power"
              icon="power"
              fire={() => press('power')}
              background={RED_CAP}
              wall="#3d0b07"
              style={round}
            />
          </View>

          <View style={{ width: u(332), height: u(393) }}>
            <View style={{ position: 'absolute', left: u(42) }}>
              <Ring press={press} m={m} f={f} />
            </View>
            {s.tv && s.television && (
              <Sides
                m={m}
                cap={f.cap}
                television={onTelevision}
                onFire={() => settled(leaveTelevision)}
                onTelevision={() =>
                  settled(() => {
                    if (!television) setOpen('tv');
                    else if (!onTelevision) swap('television');
                  })
                }
              />
            )}
            {CLUSTER.map(({ k, icon, at, wide }) => (
              <Key
                key={k}
                {...key}
                label={k === 'playPause' ? 'Play or pause' : NAMES[k]!}
                icon={icon}
                repeat={k === 'rewind' || k === 'fastForward'}
                fire={() => press(k)}
                radius={u(wide ? 27 : 30)}
                style={{
                  position: 'absolute',
                  left: u(at[0]),
                  top: u(at[1]),
                  width: u(wide ? 88 : 60),
                  height: u(wide ? 54 : 60),
                }}
              />
            ))}
            {PANEL_KEYS.map(({ panel, label, icon, left }) => (
              <Key
                key={panel}
                {...key}
                label={label}
                icon={icon}
                onLift
                fire={async () => setOpen(s.tv ? panel : 'tv')}
                radius={u(27)}
                style={{
                  position: 'absolute',
                  left: u(left),
                  top: u(339),
                  width: u(88),
                  height: u(54),
                }}
              />
            ))}
          </View>

          <View style={[styles.row, styles.apart]}>
            <Key {...key} label="Mute" icon="volume-off" fire={() => press('mute')} style={round} />
            <Rocker press={press} m={m} f={f} />
            <Key
              {...key}
              label="Talk or type"
              icon="microphone-outline"
              onLift
              fire={async () => setOpen(s.tv ? 'talk' : 'tv')}
              style={round}
            />
          </View>

          <View>
            <View
              style={[
                styles.foot,
                { top: -u(14), left: -u(13.5), right: -u(13.5), bottom: -u(7.5) },
                { borderBottomLeftRadius: u(53), borderBottomRightRadius: u(53) },
              ]}
            />
            {recording ? (
              <RecordBar
                m={m}
                f={f}
                busy={saving}
                onSave={() => settled(() => void saveCurrent())}
                onList={() => settled(() => setOpen('list'))}
                onShow={() => settled(() => setOpen('show'))}
                onCancel={() => settled(() => swap('use'))}
              />
            ) : onTelevision ? (
              <TelevisionBar
                m={m}
                f={f}
                onSettings={() =>
                  settled(() => void pressTelevision('Samsung settings', 'menu').catch(() => {}))
                }
                onSource={() =>
                  settled(() => void pressTelevision('Samsung source', 'source').catch(() => {}))
                }
                onDone={() =>
                  settled(() => {
                    leaveTelevision();
                    tell('Back to the Fire TV');
                  })
                }
              />
            ) : (
              <AppGrid
                m={m}
                f={f}
                apps={s.remote.apps}
                show={added}
                onOpen={(app) =>
                  settled(() => {
                    launch(app).catch(() => {});
                  })
                }
                onEdit={(app) => setOpen({ app })}
                onAdd={() => settled(() => (s.tv ? swap('record') : setOpen('tv')))}
              />
            )}
          </View>
        </View>
      </Body>

      {/* One sheet whose contents change: iOS won't open a second one while the first is closing. */}
      {open !== null && (
        <Sheet onClose={close}>
          {open === 'talk' && (
            <TalkPanel onCommand={(c) => void obey(c).catch(() => {})} onClose={close} />
          )}
          {open === 'list' && <ListPanel onPick={(app) => void add(app)} onClose={close} />}
          {open === 'sleep' && (
            <SleepPanel onKey={(k) => void press(k).catch(() => {})} onClose={close} />
          )}
          {open === 'settings' && (
            <SettingsPanel
              onPick={(page) => {
                close();
                settings(page).catch(() => {});
              }}
              onTelevision={() => {
                if (!television) return setOpen('tv');
                close();
                swap('television');
                pressTelevision('Samsung settings', 'menu').catch(() => {});
              }}
              onClose={close}
            />
          )}
          {open === 'show' && <ShowPanel onPick={(app) => void add(app)} onClose={close} />}
          {open === 'tv' && <TvPanel onClose={close} />}
          {typeof open === 'object' && (
            <AppPanel key={open.app.id} app={open.app} onAdded={setAdded} onClose={close} />
          )}
        </Sheet>
      )}
    </SafeAreaView>
  );
}

/** Beside the ring: which one the arrows control. The lit side is the one in charge. */
function Sides(p: {
  m: Metrics;
  cap: string;
  television: boolean;
  onFire: () => void;
  onTelevision: () => void;
}) {
  const { u } = p.m;
  const side = (text: string, label: string, lit: boolean, left: number, go: () => void) => (
    <Key
      m={p.m}
      label={label}
      text={text}
      textStyle={[styles.side, { color: lit ? COLOR.onBrass : COLOR.legend }]}
      background={lit ? BRASS_CAP : p.cap}
      onLift
      fire={async () => go()}
      radius={u(26)}
      style={{ position: 'absolute', left: u(left), top: 0, width: u(52), height: u(52) }}
    />
  );
  return (
    <>
      {side('FIRE', 'Control the Fire TV', !p.television, 0, p.onFire)}
      {side('TV', 'Control the Samsung TV', p.television, 280, p.onTelevision)}
    </>
  );
}

function status(s: TvState): { text: string; dot: string } {
  switch (s.status) {
    case 'connected':
      return {
        text: s.sleepAt === null ? 'Connected' : `Sleeps at ${clock(s.sleepAt)}`,
        dot: COLOR.good,
      };
    case 'preparing':
    case 'connecting':
      return { text: 'Connecting…', dot: COLOR.wait };
    case 'approve':
      return { text: 'Look at your TV', dot: COLOR.wait };
    default:
      if (!s.ready && s.status === 'error') return { text: 'Tap for help', dot: COLOR.bad };
      if (!s.tv) return { text: 'Tap to connect', dot: COLOR.wait };
      return { text: 'Not connected', dot: COLOR.bad };
  }
}

const brief = (text: string) =>
  text.length > MAX_SAY ? `${text.split('. ')[0]}. Tap here for help.` : text;

/** The little display: which TV, how the link is, and what was just pressed. */
function Glass(p: {
  s: TvState;
  /** The television being controlled instead of the Fire TV. */
  television: string | null;
  say: Say;
  radius: number;
  onPress: () => void;
}) {
  const now = p.television ? { text: 'Samsung menus', dot: COLOR.good } : status(p.s);
  const name = p.television ?? p.s.tv?.name ?? (p.s.ready ? 'No TV yet' : 'CouchPilot');
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${name}. ${now.text}. Opens TV options`}
      onPress={p.onPress}
      style={[
        styles.glass,
        gradient('linear-gradient(165deg, #121413 0%, #050606 60%)'),
        { borderRadius: p.radius },
      ]}
    >
      <View style={styles.lines}>
        {p.say?.bad ? (
          <Text style={styles.bad} numberOfLines={3} maxFontSizeMultiplier={1.1}>
            {brief(p.say.text)}
          </Text>
        ) : (
          <>
            <Text style={styles.tv} numberOfLines={1} maxFontSizeMultiplier={1.2}>
              {name}
            </Text>
            <View style={styles.msgRow}>
              <View style={[styles.dot, { backgroundColor: now.dot }]} />
              <Text style={styles.msg} numberOfLines={1} maxFontSizeMultiplier={1.2}>
                {p.say?.text ?? now.text}
              </Text>
            </View>
          </>
        )}
      </View>
      <Legend icon="chevron-down" size={24} color={COLOR.soft} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  stage: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  deck: { flex: 1, justifyContent: 'space-between' },
  row: { flexDirection: 'row', alignItems: 'center' },
  apart: { justifyContent: 'space-between' },
  foot: {
    position: 'absolute',
    pointerEvents: 'none',
    backgroundColor: 'rgba(0,0,0,0.24)',
    boxShadow: '0px -1px 0px rgba(0,0,0,0.75), inset 0px 1px 0px rgba(255,255,255,0.17)',
  },
  glass: {
    flex: 1,
    height: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingLeft: 20,
    paddingRight: 13,
    boxShadow:
      'inset 2px 3px 6px #000, 1px 1.5px 0px rgba(255,255,255,0.2), -1px -1px 1px rgba(0,0,0,0.5)',
  },
  side: { fontSize: 13, fontWeight: '800', letterSpacing: 0.6 },
  lines: { flex: 1 },
  tv: { color: COLOR.soft, fontSize: 13, lineHeight: 17 },
  msgRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  msg: { flex: 1, color: COLOR.legend, fontSize: 17, lineHeight: 22, fontWeight: '600' },
  dot: { width: 9, height: 9, borderRadius: 5 },
  bad: { color: COLOR.bad, fontSize: 13, lineHeight: 17, fontWeight: '600' },
});
