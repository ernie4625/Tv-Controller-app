import { useState } from 'react';
import { Pressable, StyleSheet, Text, View, type ViewStyle } from 'react-native';

import type { RemoteKey } from '@/firetv/keys';

import { capShadow, Legend, WELL_SHADOW } from './key';
import { COLOR, gradient, type Finish, type Metrics } from './theme';
import { TiltLayer } from './tilt-layer';
import { INSTANT, usePress } from './use-press';

type Side = 'volumeDown' | 'volumeUp';

/** One volume bar that tips toward the side being pressed. */
export function Rocker(p: { press: (key: RemoteKey) => Promise<unknown>; m: Metrics; f: Finish }) {
  const { u } = p.m;
  const [held, setHeld] = useState<Side | null>(null);
  const well = u(3.5);
  const tip: ViewStyle['transform'] = held
    ? [{ perspective: 420 }, { rotateY: held === 'volumeUp' ? '16deg' : '-16deg' }]
    : [{ translateY: -2.5 }];
  return (
    <View style={{ width: u(184), height: u(56) }}>
      <View
        style={[
          styles.well,
          { top: -well, left: -well, right: -well, bottom: -well, borderRadius: u(32) },
        ]}
      />
      <TiltLayer>
        <View
          style={[
            StyleSheet.absoluteFill,
            styles.cap,
            gradient(p.f.cap),
            { borderRadius: u(28), paddingHorizontal: u(24) },
            { boxShadow: capShadow(false), transform: tip },
          ]}
        >
          <Legend icon="minus" size={u(26)} lit={held === 'volumeDown'} />
          <Text style={styles.label} allowFontScaling={false}>
            VOL
          </Text>
          <Legend icon="plus" size={u(26)} lit={held === 'volumeUp'} />
        </View>
      </TiltLayer>
      <View style={[StyleSheet.absoluteFill, styles.halves]}>
        <Half side="volumeDown" label="Volume down" press={p.press} onHold={setHeld} />
        <Half side="volumeUp" label="Volume up" press={p.press} onHold={setHeld} />
      </View>
    </View>
  );
}

function Half(p: {
  side: Side;
  label: string;
  press: (key: RemoteKey) => Promise<unknown>;
  onHold: (s: Side | null) => void;
}) {
  const hold = usePress(() => p.press(p.side), true);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={p.label}
      style={styles.half}
      {...INSTANT}
      onPress={hold.onPress}
      onPressIn={() => {
        p.onHold(p.side);
        hold.onPressIn();
      }}
      onPressOut={() => {
        p.onHold(null);
        hold.onPressOut();
      }}
    />
  );
}

const styles = StyleSheet.create({
  well: { position: 'absolute', backgroundColor: '#060808', boxShadow: WELL_SHADOW },
  cap: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    pointerEvents: 'none',
  },
  label: { color: COLOR.legend, fontSize: 12, fontWeight: '700', letterSpacing: 1.7 },
  halves: { flexDirection: 'row' },
  half: { flex: 1, marginVertical: -5 },
});
