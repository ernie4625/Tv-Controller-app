import * as Haptics from 'expo-haptics';
import { useEffect, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import type { TvApp } from '@/firetv/apps';

import { brandCap } from './brand';
import { Cap, Legend, type IconName } from './key';
import { BRASS_CAP, COLOR, type Finish, type Metrics } from './theme';

export const RECORD_HELP = 'Open an app on the TV, then tap Save app. Or pick one of these.';
const PER_ROW = 3;
const PER_PAGE = 2 * PER_ROW;

type Common = { m: Metrics; f: Finish };

/** App buttons, six to a page, with "Add app" always last. Hold one to change it. */
export function AppGrid(
  p: Common & {
    apps: readonly TvApp[];
    /** Turns to this app's page, so a new button is seen. */
    show: { id: string } | null;
    onOpen: (app: TvApp) => void;
    onEdit: (app: TvApp) => void;
    onAdd: () => void;
  },
) {
  const { u } = p.m;
  const [page, setPage] = useState(0);
  const cells: (TvApp | null)[] = [...p.apps, null];
  const pages = Array.from({ length: Math.ceil(cells.length / PER_PAGE) }, (_, i) =>
    cells.slice(i * PER_PAGE, (i + 1) * PER_PAGE),
  );
  const width = p.m.width - u(9);
  const scroll = useRef<ScrollView>(null);
  const { show } = p;
  const showPage = show ? Math.floor(p.apps.findIndex((a) => a.id === show.id) / PER_PAGE) : -1;
  useEffect(() => {
    if (show && showPage >= 0) scroll.current?.scrollTo({ x: showPage * width, animated: false });
  }, [show, showPage, width]);
  return (
    <View style={{ marginHorizontal: -u(13.5) }}>
      <ScrollView
        ref={scroll}
        horizontal
        pagingEnabled
        showsHorizontalScrollIndicator={false}
        scrollEnabled={pages.length > 1}
        onScroll={(e) => setPage(Math.round(e.nativeEvent.contentOffset.x / width))}
        scrollEventThrottle={64}
      >
        {pages.map((items, i) => (
          <View key={i} style={{ width, rowGap: u(11), padding: u(5), paddingHorizontal: u(13.5) }}>
            {[items.slice(0, PER_ROW), items.slice(PER_ROW)].map((row, r) => (
              <View key={r} style={[styles.row, { columnGap: u(12), height: u(50) }]}>
                {Array.from({ length: PER_ROW }, (_, c) => {
                  const app = row[c];
                  if (app === undefined) return <View key={c} style={styles.cell} />;
                  if (app === null) {
                    return (
                      <AppKey
                        key="add"
                        m={p.m}
                        f={p.f}
                        label="Add an app"
                        text="Add app"
                        icon="plus"
                        onPress={p.onAdd}
                      />
                    );
                  }
                  return (
                    <AppKey
                      key={app.id}
                      m={p.m}
                      f={p.f}
                      label={`Open ${app.name}`}
                      hint="Hold to change or remove it"
                      text={app.name}
                      brand={brandCap(app.id)}
                      onPress={() => p.onOpen(app)}
                      onLongPress={() => p.onEdit(app)}
                    />
                  );
                })}
              </View>
            ))}
          </View>
        ))}
      </ScrollView>
      <View style={[styles.dots, { height: u(9) }]}>
        {pages.length > 1 &&
          pages.map((_, i) => <View key={i} style={[styles.dot, i === page && styles.dotOn]} />)}
      </View>
    </View>
  );
}

/** Takes the grid's place while adding: the rest of the remote still works, to open the app. */
export function RecordBar(
  p: Common & {
    busy: boolean;
    onSave: () => void;
    onList: () => void;
    onShow: () => void;
    onCancel: () => void;
  },
) {
  const { u } = p.m;
  return (
    <View style={{ height: u(130), justifyContent: 'space-between' }}>
      <Text style={styles.help} maxFontSizeMultiplier={1.15}>
        {RECORD_HELP}
      </Text>
      <View style={[styles.row, { columnGap: u(9), height: u(50), marginBottom: u(16) }]}>
        <AppKey {...p} label="Cancel" text="Cancel" onPress={p.onCancel} />
        <AppKey {...p} label="Add a favorite show" text="A show" onPress={p.onShow} />
        <AppKey
          {...p}
          label="My apps. Pick from everything on your TV"
          text="My apps"
          onPress={p.onList}
        />
        <AppKey
          {...p}
          brass
          label="Save the app that is on the TV"
          text={p.busy ? 'Saving…' : 'Save app'}
          disabled={p.busy}
          onPress={p.onSave}
        />
      </View>
    </View>
  );
}

export const TELEVISION_HELP = 'Arrows, OK, Back, Home and Menu now control your Samsung TV.';

/** Takes the grid's place while the ring controls the television's own menus. */
export function TelevisionBar(
  p: Common & { onSettings: () => void; onSource: () => void; onDone: () => void },
) {
  const { u } = p.m;
  return (
    <View style={{ height: u(130), justifyContent: 'space-between' }}>
      <Text style={styles.help} maxFontSizeMultiplier={1.15}>
        {TELEVISION_HELP}
      </Text>
      <View style={[styles.row, { columnGap: u(9), height: u(50), marginBottom: u(16) }]}>
        <AppKey {...p} label="Samsung settings" text="Settings" onPress={p.onSettings} />
        <AppKey {...p} label="Samsung source" text="Source" onPress={p.onSource} />
        <AppKey {...p} brass label="Done with the Samsung TV" text="Done" onPress={p.onDone} />
      </View>
    </View>
  );
}

function AppKey(
  p: Common & {
    label: string;
    hint?: string;
    text: string;
    icon?: IconName;
    brass?: boolean;
    brand?: { background: string; wall: string } | null;
    disabled?: boolean;
    onPress: () => void;
    onLongPress?: () => void;
  },
) {
  const { u } = p.m;
  const color = p.brass ? COLOR.onBrass : COLOR.legend;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={p.label}
      accessibilityHint={p.hint}
      disabled={p.disabled}
      // On lift, not on touch: a swipe between pages must not open anything.
      onPress={() => {
        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
        p.onPress();
      }}
      onLongPress={p.onLongPress}
      accessibilityActions={p.onLongPress && [{ name: 'longpress', label: 'Change' }]}
      onAccessibilityAction={p.onLongPress}
      style={styles.cell}
    >
      {({ pressed }) => (
        <Cap
          down={pressed}
          radius={u(15)}
          m={p.m}
          background={p.brass ? BRASS_CAP : (p.brand?.background ?? p.f.cap)}
          wall={p.brass ? '#4a2c0c' : p.brand?.wall}
        >
          <View style={styles.name}>
            {p.icon && <Legend icon={p.icon} size={u(18)} lit={pressed} color={color} />}
            <Text
              numberOfLines={2}
              adjustsFontSizeToFit
              minimumFontScale={0.75}
              maxFontSizeMultiplier={1.2}
              style={[
                styles.nameText,
                { fontSize: u(15), color: pressed && !p.brass ? COLOR.lit : color },
              ]}
            >
              {p.text}
            </Text>
          </View>
        </Cap>
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  // Equal shares, never wrapping: exact widths can round up and push the last button off.
  row: { flexDirection: 'row' },
  cell: { flex: 1 },
  dots: { flexDirection: 'row', justifyContent: 'center', alignItems: 'flex-end', gap: 7 },
  dot: { width: 6, height: 6, borderRadius: 3, backgroundColor: 'rgba(243,236,219,0.35)' },
  dotOn: { backgroundColor: COLOR.legend },
  help: { color: COLOR.legend, fontSize: 15, lineHeight: 20, paddingHorizontal: 4 },
  name: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
    paddingHorizontal: 6,
  },
  nameText: { fontWeight: '600', textAlign: 'center', flexShrink: 1 },
});
