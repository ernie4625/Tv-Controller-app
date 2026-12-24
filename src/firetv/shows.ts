import { isPackageName } from './apps';

/** A show's link in one fixed form, which doubles as its button's ID, and the app it belongs to. */
export type Show = { url: string; app: string };

const PATH = /^\/[\w\-.~@/]{3,150}$/;
const GTI = /^amzn1\.dv\.gti\.[0-9a-f-]{8,60}$/;

const YOUTUBE = 'https://www.youtube.com';
function youtube(u: URL): string | null {
  const [first = '', second = ''] = u.pathname.split('/').filter(Boolean);
  const video = u.hostname === 'youtu.be' ? first : (u.searchParams.get('v') ?? second);
  const isVideo = u.hostname === 'youtu.be' || /^(watch|shorts|live)$/.test(first);
  if (isVideo) return /^[\w-]{11}$/.test(video) ? `${YOUTUBE}/watch?v=${video}` : null;
  const list = u.searchParams.get('list') ?? '';
  if (first === 'playlist')
    return /^[\w-]{2,64}$/.test(list) ? `${YOUTUBE}/playlist?list=${list}` : null;
  if (/^@[\w.-]{2,40}$/.test(first)) return `${YOUTUBE}/${first}`;
  if (/^(c|user)$/.test(first) && /^[\w.-]{2,60}$/.test(second)) {
    return `${YOUTUBE}/${first}/${second}`;
  }
  return first === 'channel' && /^[\w-]{10,40}$/.test(second)
    ? `${YOUTUBE}/channel/${second}`
    : null;
}
function netflix(u: URL): string | null {
  const id = u.pathname.match(/\/(?:title|watch)\/(\d{3,12})(?:\/|$)/)?.[1];
  return id ? `https://www.netflix.com/title/${id}` : null;
}
function prime(u: URL): string | null {
  const gti = u.searchParams.get('gti') ?? '';
  if (GTI.test(gti)) return `https://app.primevideo.com/detail?gti=${gti}`;
  const id = u.pathname.match(/\/detail\/(?:[\w-]+\/)?([A-Z0-9]{10,30})(?:\/|$)/)?.[1];
  return id ? `https://www.primevideo.com/detail/${id}` : null;
}
/** The rest keep the whole address in the path, and what follows it is only tracking. */
const byPath = (u: URL) => (PATH.test(u.pathname) ? `https://${u.hostname}${u.pathname}` : null);

const SITES: [RegExp, string, (u: URL) => string | null][] = [
  [/^((www|m)\.)?youtube\.com$|^youtu\.be$/, 'com.amazon.firetv.youtube', youtube],
  [/^(www\.)?netflix\.com$/, 'com.netflix.ninja', netflix],
  [/^((www|app)\.)?primevideo\.com$|^(www|watch)\.amazon\.com$/, 'com.amazon.firebat', prime],
  [/^((www|play)\.)?(hbomax|max)\.com$/, 'com.wbd.stream', byPath],
  [/^(www\.)?paramountplus\.com$/, 'com.cbs.ott', byPath],
  [/^(www\.)?disneyplus\.com$/, 'com.disney.disneyplus', byPath],
  [/^(www\.)?hulu\.com$/, 'com.hulu.plus', byPath],
];

/** Finds a show's link in whatever the phone shared, or returns null. */
export function findShow(shared: string): Show | null {
  const link = shared.match(/https?:\/\/[^\s"'<>]+/i)?.[0].replace(/[.,!?)]+$/, '');
  if (!link) return null;
  let u: URL;
  try {
    u = new URL(link);
  } catch {
    return null;
  }
  const site = SITES.find(([host]) => host.test(u.hostname));
  const url = site?.[2](u);
  return site && url ? { url, app: site[1] } : null;
}

/** The show behind a button's ID. Null for ordinary apps. */
export function showFor(id: string): Show | null {
  const show = findShow(id);
  return show?.url === id ? show : null;
}

export const isButtonId = (id: string) => isPackageName(id) || showFor(id) !== null;

/** Shared messages often name the show, as in: Check out "Bluey" on Disney+ */
export function nameIn(shared: string): string {
  const text = shared.replace(/https?:\/\/\S+/g, ' ');
  const name =
    text.match(/[“"]([^”"]{2,60})[”"]/)?.[1] ?? text.match(/check out (.{2,60}?) on /i)?.[1];
  return (name ?? '').trim().slice(0, 24).trim();
}
