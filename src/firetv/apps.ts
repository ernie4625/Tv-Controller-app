/**
 * Apps we can show a proper name for. Package names are best-known values, not verified on a TV;
 * anything else installed still appears under its package name.
 * Names only, no logos: those belong to their owners.
 */
export type KnownApp = { id: string; name: string; color: string };

export const KNOWN_APPS: readonly KnownApp[] = [
  { id: 'com.netflix.ninja', name: 'Netflix', color: '#B3202A' },
  { id: 'com.amazon.firetv.youtube', name: 'YouTube', color: '#C23B32' },
  { id: 'com.amazon.avod', name: 'Prime Video', color: '#1E6FA8' },
  { id: 'com.disney.disneyplus', name: 'Disney+', color: '#27408F' },
  { id: 'com.hulu.plus', name: 'Hulu', color: '#1B7F4F' },
  { id: 'com.wbd.stream', name: 'HBO Max', color: '#4A3FB5' },
  { id: 'com.peacocktv.peacockandroid', name: 'Peacock', color: '#6A5418' },
  { id: 'com.cbs.ott', name: 'Paramount+', color: '#2458C5' },
  { id: 'com.apple.atve.amazon.appletv', name: 'Apple TV', color: '#4B5160' },
  { id: 'com.espn.gtv', name: 'ESPN', color: '#A62B36' },
  { id: 'com.tubitv', name: 'Tubi', color: '#6A2FA0' },
  { id: 'tv.pluto.android', name: 'Pluto TV', color: '#3C4A78' },
  { id: 'com.spotify.tv.android', name: 'Spotify', color: '#1F7A43' },
  { id: 'com.plexapp.android', name: 'Plex', color: '#8A6414' },
];

export type TvApp = { id: string; name: string; color: string };

const PACKAGE = /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+$/;

/** App IDs go into a shell command on the TV, so nothing but a real package name may pass. */
export function isPackageName(id: string): boolean {
  return id.length <= 200 && PACKAGE.test(id);
}

/** Well above any real TV, whose built-in packages run to a few hundred. */
const MAX_PACKAGES = 1000;
const MAX_OTHER_APPS = 200;

function parsePackages(output: string): string[] {
  const ids = output
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.startsWith('package:'))
    .map((l) => l.slice('package:'.length))
    .filter(isPackageName);
  return [...new Set(ids)].slice(0, MAX_PACKAGES);
}

/** Known apps first in our order (some are preinstalled, so check every package), then the user's others. */
export function buildAppList(allPackages: string, userPackages: string): TvApp[] {
  const all = new Set(parsePackages(allPackages));
  const known = KNOWN_APPS.filter((a) => all.has(a.id));
  const others = parsePackages(userPackages)
    .filter((id) => !KNOWN_APPS.some((a) => a.id === id))
    .sort()
    .slice(0, MAX_OTHER_APPS)
    .map((id) => ({ id, name: id, color: '#3A4460' }));
  return [...known, ...others];
}
