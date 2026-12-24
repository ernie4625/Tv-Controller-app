import { Platform, useWindowDimensions, type ViewStyle } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

/** One lamp, upper left: every highlight sits up-left, every shadow falls down-right. */
export type Finish = {
  label: string;
  face: string;
  rim: string;
  side: string;
  cap: string;
  dish: string;
  ring: string;
};

const finish = (
  label: string,
  [f1, f2, f3]: string[],
  [r1, r2, r3]: string[],
  [c1, c2, c3]: string[],
  dish: string,
): Finish => ({
  label,
  face: `linear-gradient(156deg, ${f1} 0%, ${f2} 42%, ${f3} 100%)`,
  rim: `linear-gradient(148deg, ${r1} 0%, ${r2} 16%, ${r3} 52%, ${r3} 78%, ${r2} 100%)`,
  side: `linear-gradient(150deg, ${r2} 0%, ${r3} 45%, #060807 100%)`,
  cap: `radial-gradient(95% 95% at 32% 20%, ${c1} 0%, ${c2} 52%, ${c3} 100%)`,
  ring: `linear-gradient(146deg, #5d6865 0%, ${c1} 20%, ${c2} 55%, #0d100f 100%)`,
  dish,
});

export const FINISHES: Record<string, Finish> = {
  green: finish(
    'Green',
    ['#465a52', '#2b3a34', '#19231f'],
    ['#b9cbc2', '#56685f', '#1a231f'],
    ['#39413f', '#222827', '#141817'],
    'linear-gradient(146deg, #141817 8%, #262c2b 52%, #454e4b 100%)',
  ),
  graphite: finish(
    'Graphite',
    ['#55565a', '#36373b', '#202124'],
    ['#cfd0d4', '#6b6c71', '#1f2023'],
    ['#39393c', '#212123', '#131315'],
    'linear-gradient(146deg, #151517 8%, #28282b 52%, #49494d 100%)',
  ),
  oxblood: finish(
    'Oxblood',
    ['#66393b', '#472427', '#2a1416'],
    ['#d9b4ae', '#7d5250', '#2a1415'],
    ['#3f3838', '#262021', '#161213'],
    'linear-gradient(146deg, #191415 8%, #2c2526 52%, #4e4343 100%)',
  ),
};

export const COLOR = {
  legend: '#f3ecdb',
  soft: '#c0b9a9',
  lit: '#ffc46b',
  brass: 'linear-gradient(160deg, #efc583 0%, #b9803a 100%)',
  onBrass: '#2b1703',
  good: '#7fd99a',
  wait: '#f2c062',
  bad: '#ff8c78',
};

export const BRASS_CAP =
  'radial-gradient(100% 100% at 30% 18%, #ffe2ae 0%, #e2b069 32%, #bd8239 68%, #875419 100%)';
export const RED_CAP = 'radial-gradient(95% 95% at 32% 20%, #e8604d 0%, #bf3528 48%, #7c1a12 100%)';

/** CSS gradient background. React Native still calls the property experimental. */
export function gradient(css: string): ViewStyle {
  return Platform.OS === 'web'
    ? ({ backgroundImage: css } as ViewStyle)
    : ({ experimental_backgroundImage: css } as ViewStyle);
}

export type Metrics = {
  u: (n: number) => number;
  width: number;
  height: number;
  centerX: number;
  centerY: number;
};

/** One design unit is 1 pt on a 390 pt wide iPhone, and scales so the whole remote always fits. */
export function useMetrics(): Metrics {
  const { width, height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const free = height - insets.top - insets.bottom;
  const unit = Math.min(1.12, Math.max(0.78, Math.min(free / 722, width / 390)));
  const u = (n: number) => n * unit;
  return {
    u,
    width: u(368),
    height: Math.min(u(806), Math.max(u(696), free - u(20))),
    centerX: width / 2,
    centerY: insets.top + free / 2,
  };
}
