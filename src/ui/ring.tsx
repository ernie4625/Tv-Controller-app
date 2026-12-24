import { useState } from 'react';
import {
  Pressable,
  StyleSheet,
  View,
  type GestureResponderEvent,
  type ViewStyle,
} from 'react-native';

import type { RemoteKey } from '@/firetv/keys';

import { capShadow, Key, Legend } from './key';
import { BRASS_CAP, COLOR, gradient, type Finish, type Metrics } from './theme';
import { TiltLayer } from './tilt-layer';
import { INSTANT, usePress } from './use-press';

type Direction = 'up' | 'right' | 'down' | 'left';

const TILT: Record<Direction, ViewStyle['transform']> = {
  up: [{ perspective: 520 }, { rotateX: '12deg' }],
  down: [{ perspective: 520 }, { rotateX: '-12deg' }],
  left: [{ perspective: 520 }, { rotateY: '-12deg' }],
  right: [{ perspective: 520 }, { rotateY: '12deg' }],
};
const SHADE: Record<Direction, number> = { up: 0, right: 90, down: 180, left: 270 };
const DIRECTIONS: Direction[] = ['up', 'right', 'down', 'left'];

/** Which quarter of the ring a touch landed in. */
export function directionAt(x: number, y: number, size: number): Direction {
  const dx = x - size / 2;
  const dy = y - size / 2;
  if (Math.abs(dx) > Math.abs(dy)) return dx > 0 ? 'right' : 'left';
  return dy > 0 ? 'down' : 'up';
}

/** The direction ring rocks toward the thumb, around a brass OK button. */
export function Ring(p: { press: (key: RemoteKey) => Promise<unknown>; m: Metrics; f: Finish }) {
  const { u } = p.m;
  const size = u(248);
  const [held, setHeld] = useState<Direction | null>(null);

  return (
    <View style={{ width: size, height: size }}>
      <View style={[StyleSheet.absoluteFill, styles.pad, { borderRadius: size / 2 }]} />
      <TiltLayer>
        <View
          style={[
            styles.ring,
            gradient(p.f.ring),
            { margin: u(7), borderRadius: size, boxShadow: capShadow(false) },
            { transform: held ? TILT[held] : [{ translateY: -3 }] },
          ]}
        >
          <View
            style={[
              styles.dish,
              gradient(p.f.dish),
              { margin: u(11), borderRadius: size },
              { boxShadow: 'inset 3px 5px 12px rgba(0,0,0,0.5)' },
            ]}
          >
            {held && (
              <View
                style={[
                  StyleSheet.absoluteFill,
                  { borderRadius: size },
                  gradient(
                    `linear-gradient(${SHADE[held]}deg, rgba(0,0,0,0) 48%, rgba(0,0,0,0.62) 100%)`,
                  ),
                ]}
              />
            )}
          </View>
        </View>
      </TiltLayer>
      <Quarters size={size} press={p.press} onHold={setHeld} />
      {DIRECTIONS.map((d) => (
        <Chevron key={d} d={d} m={p.m} lit={held === d} press={p.press} />
      ))}
      <Key
        label="OK, select"
        text="OK"
        textStyle={{ fontSize: u(23), fontWeight: '700', color: COLOR.onBrass, letterSpacing: 0.7 }}
        fire={() => p.press('select')}
        m={p.m}
        radius={u(46)}
        background={BRASS_CAP}
        wall="#4a2c0c"
        style={{ position: 'absolute', left: u(78), top: u(78), width: u(92), height: u(92) }}
      />
    </View>
  );
}

function Quarters(p: {
  size: number;
  press: (key: RemoteKey) => Promise<unknown>;
  onHold: (d: Direction | null) => void;
}) {
  const [aim] = useState<{ d: Direction }>(() => ({ d: 'up' }));
  const hold = usePress(() => p.press(aim.d), true);
  return (
    <Pressable
      accessible={false}
      testID="ring"
      {...INSTANT}
      style={[StyleSheet.absoluteFill, { borderRadius: p.size / 2 }]}
      onPressIn={(e: GestureResponderEvent) => {
        const d = directionAt(e.nativeEvent.locationX, e.nativeEvent.locationY, p.size);
        // eslint-disable-next-line react-hooks/immutability -- read back only by the press itself
        aim.d = d;
        p.onHold(d);
        hold.onPressIn();
      }}
      onPressOut={() => {
        p.onHold(null);
        hold.onPressOut();
      }}
    />
  );
}

/** Drawn on the ring. Touches pass through to it; VoiceOver finds four separate buttons here. */
function Chevron(p: {
  d: Direction;
  m: Metrics;
  lit: boolean;
  press: (key: RemoteKey) => Promise<unknown>;
}) {
  const { u } = p.m;
  const box = u(60);
  const mid = (u(248) - box) / 2;
  const edge = u(10);
  const at: Record<Direction, ViewStyle> = {
    up: { top: edge, left: mid },
    down: { bottom: edge, left: mid },
    left: { left: edge, top: mid },
    right: { right: edge, top: mid },
  };
  return (
    <View
      accessible
      accessibilityRole="button"
      accessibilityLabel={p.d[0].toUpperCase() + p.d.slice(1)}
      onAccessibilityTap={() => void p.press(p.d).catch(() => {})}
      style={[styles.chevron, { width: box, height: box }, at[p.d]]}
    >
      <Legend icon={`chevron-${p.d}`} size={u(36)} lit={p.lit} />
    </View>
  );
}

const styles = StyleSheet.create({
  pad: {
    backgroundColor: '#060808',
    boxShadow:
      'inset 2px 4px 7px #000, 1.5px 2px 0px rgba(255,255,255,0.2), -1px -1px 2px rgba(0,0,0,0.5)',
  },
  ring: { flex: 1, pointerEvents: 'none' },
  dish: { flex: 1, overflow: 'hidden' },
  chevron: {
    position: 'absolute',
    alignItems: 'center',
    justifyContent: 'center',
    pointerEvents: 'none',
  },
});
