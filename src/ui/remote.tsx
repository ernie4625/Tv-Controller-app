import * as Haptics from 'expo-haptics';
import { useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, Pressable, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { knownName, type TvApp } from '@/firetv/apps';
import { explain } from '@/firetv/fire-tv';
import type { RemoteKey } from '@/firetv/keys';
import { tvStore, useTv, type TvState } from '@/store';

import { AppGrid, RecordBar } from './apps';
import { Body } from './body';
import { Key, Legend, type IconName } from './key';
import { AppPanel, ListPanel, TvPanel, TypePanel } from './panels';
import { Ring } from './ring';
import { Rocker } from './rocker';
import { COLOR, FINISHES, gradient, RED_CAP, useMetrics } from './theme';

type Open = null | 'tv' | 'type' | 'list' | { app: TvApp };
type Say = { text: string; bad?: boolean } | null;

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
};

/** Around the ring: left and top edges in design units. */
const CLUSTER: { k: RemoteKey; icon: IconName; at: [number, number]; wide?: boolean }[] = [
  { k: 'back', icon: 'arrow-u-left-top', at: [3, 192] },
  { k: 'home', icon: 'home-outline', at: [136, 259] },
  { k: 'menu', icon: 'menu', at: [269, 192] },
  { k: 'rewind', icon: 'rewind', at: [14, 293], wide: true },
  { k: 'playPause', icon: 'play-pause', at: [122, 339], wide: true },
  { k: 'fastForward', icon: 'fast-forward', at: [230, 293], wide: true },
];

export function Remote() {
  const s = useTv();
  const m = useMetrics();
  const { u } = m;
  const f = FINISHES[s.remote.finish] ?? FINISHES.green;
  const [open, setOpen] = useState<Open>(null);
  const [recording, setRecording] = useState(false);
  const [saving, setSaving] = useState(false);
  const [say, setSay] = useState<Say>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  const tell = (text: string, bad = false) => {
    clearTimeout(timer.current);
    setSay({ text, bad });
    timer.current = setTimeout(() => setSay(null), bad ? 5000 : 1300);
    if (bad) {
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
  const press = (key: RemoteKey) => act(NAMES[key] ?? key, () => tvStore.press(key));

  const saveCurrent = async () => {
    setSaving(true);
    try {
      const id = await tvStore.currentApp();
      add({ id, name: knownName(id) ?? '' });
    } catch (e) {
      tell(explain(e), true);
    } finally {
      setSaving(false);
    }
  };
  /** Apps we know get their name at once; the rest ask for one. */
  const add = (app: TvApp) => {
    if (!knownName(app.id)) {
      setRecording(false);
      setOpen({ app });
      return;
    }
    try {
      tvStore.addApp(app);
      setOpen(null);
      setRecording(false);
      tell(`${app.name} added`);
    } catch (e) {
      setOpen(null);
      tell(explain(e), true);
    }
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
            <Glass s={s} say={say} radius={u(30)} onPress={() => setOpen('tv')} />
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
          </View>

          <View style={[styles.row, styles.apart]}>
            <Key {...key} label="Mute" icon="volume-off" fire={() => press('mute')} style={round} />
            <Rocker press={press} m={m} f={f} />
            <Key
              {...key}
              label="Keyboard"
              icon="keyboard-outline"
              fire={async () => setOpen(s.tv ? 'type' : 'tv')}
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
                onSave={() => void saveCurrent()}
                onList={() => setOpen('list')}
                onCancel={() => setRecording(false)}
              />
            ) : (
              <AppGrid
                m={m}
                f={f}
                apps={s.remote.apps}
                onOpen={(app) =>
                  void act(`Opening ${app.name}`, () => tvStore.launch(app)).catch(() => {})
                }
                onEdit={(app) => setOpen({ app })}
                onAdd={() => (s.tv ? setRecording(true) : setOpen('tv'))}
              />
            )}
          </View>
        </View>
      </Body>

      {open === 'type' && <TypePanel onClose={() => setOpen(null)} />}
      {open === 'list' && <ListPanel onPick={add} onClose={() => setOpen(null)} />}
      {open !== null && typeof open === 'object' && (
        <AppPanel key={open.app.id} app={open.app} onClose={() => setOpen(null)} />
      )}
      {open === 'tv' && <TvPanel onClose={() => setOpen(null)} />}
    </SafeAreaView>
  );
}

function status(s: TvState): { text: string; dot: string } {
  switch (s.status) {
    case 'connected':
      return { text: 'Connected', dot: COLOR.good };
    case 'preparing':
    case 'connecting':
      return { text: 'Connecting…', dot: COLOR.wait };
    case 'approve':
      return { text: 'Look at your TV', dot: COLOR.wait };
    default:
      if (!s.tv) return { text: 'Tap to connect', dot: COLOR.wait };
      return { text: 'Not connected', dot: COLOR.bad };
  }
}

/** The little display: which TV, how the link is, and what was just pressed. */
function Glass(p: { s: TvState; say: Say; radius: number; onPress: () => void }) {
  const now = status(p.s);
  const name = p.s.tv?.name ?? 'No TV yet';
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
            {p.say.text}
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
  lines: { flex: 1 },
  tv: { color: COLOR.soft, fontSize: 13, lineHeight: 17 },
  msgRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  msg: { flex: 1, color: COLOR.legend, fontSize: 17, lineHeight: 22, fontWeight: '600' },
  dot: { width: 9, height: 9, borderRadius: 5 },
  bad: { color: COLOR.bad, fontSize: 13, lineHeight: 17, fontWeight: '600' },
});
