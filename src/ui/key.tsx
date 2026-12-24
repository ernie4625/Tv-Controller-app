import MaterialCommunityIcons from '@expo/vector-icons/MaterialCommunityIcons';
import type { ComponentProps, ReactNode } from 'react';
import { Pressable, StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';

import { COLOR, gradient, type Metrics } from './theme';
import { INSTANT, usePress } from './use-press';

export type IconName = ComponentProps<typeof MaterialCommunityIcons>['name'];

export const WELL_SHADOW =
  'inset 1px 2px 3px #000, 1px 1.5px 0px rgba(255,255,255,0.17), -1px -1px 1px rgba(0,0,0,0.45)';
const UP_SHADOW =
  '3px 8px 9px rgba(0,0,0,0.65), 1px 4px 3px rgba(0,0,0,0.6), inset 1px 1.5px 1px rgba(255,255,255,0.34), inset 4px 5px 9px rgba(255,255,255,0.055), inset -3px -5px 9px rgba(0,0,0,0.45)';
const DOWN_SHADOW =
  '0px 1px 1px rgba(0,0,0,0.8), inset 1px 1px 1px rgba(255,255,255,0.12), inset 4px 6px 11px rgba(0,0,0,0.6)';

export const capShadow = (down: boolean, wall = '#080a0a') =>
  down ? DOWN_SHADOW : `0px 3.5px 0px ${wall}, ${UP_SHADOW}`;

/** Engraved legend that lights up while pressed, so a thumb-covered press still shows. */
export function Legend(p: { icon: IconName; size: number; lit?: boolean; color?: string }) {
  return (
    <MaterialCommunityIcons
      name={p.icon}
      size={p.size}
      color={p.lit ? COLOR.lit : (p.color ?? COLOR.legend)}
      style={styles.engraved}
    />
  );
}

/** The moulded button itself: a cap that sinks into its well. */
export function Cap(p: {
  down: boolean;
  radius: number;
  m: Metrics;
  background: string;
  wall?: string;
  children: ReactNode;
}) {
  const well = p.m.u(3.5);
  return (
    <View style={[StyleSheet.absoluteFill, styles.still]}>
      <View
        style={[
          styles.fill,
          { top: -well, left: -well, right: -well, bottom: -well, borderRadius: p.radius + well },
          { backgroundColor: '#060808', boxShadow: WELL_SHADOW },
        ]}
      />
      <View
        style={[
          StyleSheet.absoluteFill,
          styles.center,
          gradient(p.background),
          {
            borderRadius: p.radius,
            boxShadow: capShadow(p.down, p.wall),
            transform: p.down ? [{ translateY: 1.5 }, { scale: 0.955 }] : [{ translateY: -2.5 }],
          },
        ]}
      >
        {p.children}
      </View>
    </View>
  );
}

/** A button that sends a remote key. */
export function Key(p: {
  label: string;
  icon?: IconName;
  text?: string;
  textStyle?: ComponentProps<typeof Text>['style'];
  fire: () => Promise<unknown>;
  repeat?: boolean;
  /** Fire when the finger lifts, for buttons that open something under it. */
  onLift?: boolean;
  m: Metrics;
  radius: number;
  background: string;
  wall?: string;
  style: StyleProp<ViewStyle>;
}) {
  const press = usePress(p.fire, p.repeat);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={p.label}
      hitSlop={5}
      pressRetentionOffset={30}
      style={p.style}
      {...INSTANT}
      {...(p.onLift ? { onPress: () => void p.fire().catch(() => {}) } : press)}
    >
      {({ pressed }) => (
        <Cap down={pressed} radius={p.radius} m={p.m} background={p.background} wall={p.wall}>
          {p.icon ? (
            <Legend icon={p.icon} size={p.m.u(28)} lit={pressed && !p.wall} />
          ) : (
            <Text style={p.textStyle}>{p.text}</Text>
          )}
        </Cap>
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  fill: { position: 'absolute' },
  still: { pointerEvents: 'none' },
  center: { alignItems: 'center', justifyContent: 'center' },
  engraved: {
    textShadowColor: 'rgba(0,0,0,0.85)',
    textShadowOffset: { width: -0.5, height: -1 },
    textShadowRadius: 0.5,
  },
});
