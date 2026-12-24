import { knownName } from '@/firetv/apps';
import { showFor } from '@/firetv/shows';

/** Each app's usual color, toned down for metal and dark enough for the lettering. No logos. */
const COLORS: Record<string, string> = {
  Netflix: '#ab0f18',
  YouTube: '#cc1f1f',
  'Prime Video': '#1173b5',
  'HBO Max': '#5a35bd',
  'Paramount+': '#0d55d0',
  'Disney+': '#14508a',
  Hulu: '#12803f',
  Peacock: '#7d6210',
  'Apple TV': '#54575c',
  ESPN: '#b8141a',
  Tubi: '#6a1fb0',
  'Pluto TV': '#3f3d96',
  Spotify: '#147a3b',
  Plex: '#8f6408',
};

function mix(hex: string, to: number, amount: number): string {
  const parts = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  return `rgb(${parts.map((c) => Math.round(c + (to - c) * amount)).join(',')})`;
}

/** The cap for an app or show button, or null to match the remote. */
export function brandCap(id: string): { background: string; wall: string } | null {
  const color = COLORS[knownName(showFor(id)?.app ?? id) ?? ''];
  if (!color) return null;
  return {
    background: `radial-gradient(95% 95% at 32% 20%, ${mix(color, 255, 0.18)} 0%, ${color} 52%, ${mix(color, 0, 0.38)} 100%)`,
    wall: mix(color, 0, 0.7),
  };
}
