/**
 * Apps we can show a proper name for. IDs are best-known values, not verified on a TV. An app with
 * several IDs is listed once per ID, likeliest first. Names only, no logos: those belong to their
 * owners.
 */
const KNOWN_APPS: readonly TvApp[] = [
  { id: 'com.netflix.ninja', name: 'Netflix' },
  { id: 'com.amazon.firebat', name: 'Prime Video' },
  { id: 'com.amazon.avod', name: 'Prime Video' },
  { id: 'com.amazon.firetv.youtube', name: 'YouTube' },
  { id: 'com.wbd.stream', name: 'HBO Max' },
  { id: 'com.hbo.hbonow', name: 'HBO Max' },
  { id: 'com.cbs.ott', name: 'Paramount+' },
  { id: 'com.disney.disneyplus', name: 'Disney+' },
  { id: 'com.hulu.plus', name: 'Hulu' },
  { id: 'com.peacocktv.peacockandroid', name: 'Peacock' },
  { id: 'com.apple.atve.amazon.appletv', name: 'Apple TV' },
  { id: 'com.espn.gtv', name: 'ESPN' },
  { id: 'com.tubitv', name: 'Tubi' },
  { id: 'tv.pluto.android', name: 'Pluto TV' },
  { id: 'com.spotify.tv.android', name: 'Spotify' },
  { id: 'com.plexapp.android', name: 'Plex' },
];

export type TvApp = { id: string; name: string };

/** On the remote until the user changes them. */
export const DEFAULT_APPS: readonly TvApp[] = [
  'com.netflix.ninja',
  'com.amazon.firebat',
  'com.amazon.firetv.youtube',
  'com.wbd.stream',
  'com.cbs.ott',
].map((id) => KNOWN_APPS.find((a) => a.id === id)!);

export const knownName = (id: string) => KNOWN_APPS.find((a) => a.id === id)?.name;

/** Every ID worth trying for this app, the given one first. */
export function idsFor(app: TvApp): string[] {
  const name = knownName(app.id);
  const others = KNOWN_APPS.filter((a) => a.name === name && a.id !== app.id).map((a) => a.id);
  return [app.id, ...others];
}

const FILLER =
  /^(com|org|net|tv|io|co|app|apps|android|androidtv|firetv|amazon|google|main|free)$/i;

/** A readable first guess from an ID, e.g. "org.example.game" to "Example Game". */
export function guessName(id: string): string {
  const parts = id.split('.');
  const useful = parts.filter((p) => !FILLER.test(p));
  return (useful.length ? useful : parts.slice(-1))
    .slice(0, 2)
    .map((p) => p.charAt(0).toUpperCase() + p.slice(1))
    .join(' ')
    .slice(0, 24);
}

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
    .filter((id) => !knownName(id))
    .sort()
    .slice(0, MAX_OTHER_APPS)
    .map((id) => ({ id, name: guessName(id) }));
  return [...known, ...others];
}

/** The app on screen, from the window manager's report. Null on the home screen or if unclear. */
export function parseCurrentApp(output: string): string | null {
  for (const field of ['mFocusedApp', 'mCurrentFocus']) {
    const line = output.split(/\r?\n/).find((l) => l.includes(`${field}=`) && l.includes('/'));
    const id = line?.match(/ u\d+ ([A-Za-z0-9_.]+)\//)?.[1];
    if (id && isPackageName(id)) return /launcher|firehomestarter/i.test(id) ? null : id;
  }
  return null;
}
