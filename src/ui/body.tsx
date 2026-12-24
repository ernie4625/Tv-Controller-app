import { useEffect, type ReactNode } from 'react';
import { Image, StyleSheet, View, type GestureResponderEvent } from 'react-native';
import Animated, {
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withSpring,
} from 'react-native-reanimated';

import grain from '../../assets/images/grain.png';

import { gradient, type Finish, type Metrics } from './theme';
import { TiltLayer } from './tilt-layer';

const SPRING = { stiffness: 130, damping: 15, mass: 1 };
const limit = (n: number) => Math.max(-1, Math.min(1, n));

/** The metal body. It leans toward the thumb, and the light slides across it. */
export function Body(p: { m: Metrics; f: Finish; children: ReactNode }) {
  const { u, width, height } = p.m;
  const still = useReducedMotion();
  const x = useSharedValue(still ? 0 : -1.1);
  const y = useSharedValue(still ? 0 : -0.3);

  const lean = (toX: number, toY: number) => {
    if (still) return;
    x.set(withSpring(toX, SPRING));
    y.set(withSpring(toY, SPRING));
  };
  // The light sweeps across once on opening.
  useEffect(() => {
    x.set(withSpring(0, SPRING));
    y.set(withSpring(0, SPRING));
  }, [x, y]);

  const follow = (e: GestureResponderEvent) => {
    const { pageX, pageY } = e.nativeEvent;
    // The remote is always centered, so its place follows from the window.
    lean(limit((pageX - p.m.centerX) / (width / 2)), limit((pageY - p.m.centerY) / (height / 2)));
  };

  const tilt = useAnimatedStyle(() => ({
    transform: [
      { perspective: 1000 },
      { rotateX: `${-y.get() * 3.6}deg` },
      { rotateY: `${x.get() * 4.6}deg` },
    ],
  }));
  const side = useAnimatedStyle(() => ({
    transform: [{ translateX: x.get() * -3.5 }, { translateY: 5 - y.get() * 3 }],
  }));
  const light = useAnimatedStyle(() => ({
    transform: [
      { translateX: (-0.13 + x.get() * 0.24) * width * 2.2 },
      { translateY: y.get() * 0.12 * height * 1.8 },
    ],
  }));

  const radius = u(58);
  const rim = u(4.5);
  return (
    <View
      style={{ width, height }}
      onTouchStart={follow}
      onTouchMove={follow}
      onTouchEnd={() => lean(0, 0)}
      onTouchCancel={() => lean(0, 0)}
    >
      <Animated.View
        style={[
          StyleSheet.absoluteFill,
          gradient(p.f.side),
          { borderRadius: radius, boxShadow: '8px 18px 34px 8px #000' },
          side,
        ]}
      />
      <TiltLayer touchable>
        <Animated.View style={[styles.fill, tilt]}>
          <View
            style={[
              StyleSheet.absoluteFill,
              gradient(p.f.rim),
              { borderRadius: radius },
              {
                boxShadow:
                  'inset 1px 1px 1px rgba(255,255,255,0.55), inset -1px -1px 2px rgba(0,0,0,0.6)',
              },
            ]}
          />
          <View
            style={[
              styles.face,
              gradient(p.f.face),
              { top: rim, left: rim, right: rim, bottom: rim, borderRadius: radius - rim },
            ]}
          >
            <Image source={grain} style={styles.grain} resizeMode="stretch" />
            <Animated.View
              style={[
                styles.sheen,
                gradient(
                  'linear-gradient(118deg, rgba(255,250,235,0) 36%, rgba(255,250,235,0.03) 41%, rgba(255,250,235,0.15) 48%, rgba(255,250,235,0.05) 54%, rgba(255,250,235,0) 61%)',
                ),
                light,
              ]}
            />
          </View>
          {p.children}
        </Animated.View>
      </TiltLayer>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  face: {
    position: 'absolute',
    overflow: 'hidden',
    pointerEvents: 'none',
    boxShadow: '0px 0px 0px 1.5px #050706',
  },
  grain: { width: '100%', height: '100%', opacity: 0.75 },
  sheen: { position: 'absolute', left: '-60%', top: '-40%', width: '220%', height: '180%' },
});
