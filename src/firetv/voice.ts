import { knownName, type TvApp } from './apps';
import type { RemoteKey } from './keys';
import type { SettingsPage } from './settings';

/** What a spoken or typed sentence asks for. */
export type Command =
  | { do: 'press'; key: RemoteKey; times: number }
  | { do: 'open'; app: TvApp }
  | { do: 'settings'; page: SettingsPage }
  | { do: 'sleep'; minutes: number | null }
  | { do: 'type'; text: string };

const NUMBERS =
  'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen'.split(
    ' ',
  );
const TENS: Record<string, number> = {
  twenty: 20,
  thirty: 30,
  forty: 40,
  fifty: 50,
  sixty: 60,
  ninety: 90,
};
const MAX_TIMES = 20;
const MAX_MINUTES = 240;

const KEYS: [RegExp, RemoteKey, number?][] = [
  [
    /^(volume up|turn (it|the volume|volume) up|turn up( the volume| volume)?|louder)$/,
    'volumeUp',
    2,
  ],
  [
    /^(volume down|turn (it|the volume|volume) down|turn down( the volume| volume)?|quieter|softer)$/,
    'volumeDown',
    2,
  ],
  [/^(mute|unmute|silence)( (it|the volume))?$/, 'mute'],
  [/^(pause|play|resume|continue|stop)( (it|the (show|movie|video)))?$/, 'playPause'],
  [/^(rewind|go backwards)$/, 'rewind'],
  [/^(fast forward|skip ahead|forward)$/, 'fastForward'],
  [/^(go )?home( screen)?$|^go to( the)? home( screen)?$/, 'home'],
  [/^(go )?back$/, 'back'],
  [/^((open|show)( the)? )?menu$/, 'menu'],
  [/^(ok|okay|select|enter|click)$/, 'select'],
  [/^(go |move |scroll )?up$/, 'up'],
  [/^(go |move |scroll )?down$/, 'down'],
  [/^(go |move )?left$/, 'left'],
  [/^(go |move )?right$/, 'right'],
  [/^(turn off|turn it off|power off|shut (it )?off|go to sleep|sleep( now)?)$/, 'sleep'],
  [/^(turn on|turn it on|power on|wake( it)?( up)?)$/, 'wake'],
];

const PAGES: [RegExp, SettingsPage][] = [
  [/^(all )?settings?$/, 'main'],
  [/^(wi ?fi|network|internet)( settings?)?$/, 'network'],
  [/^(sound|audio) settings?$/, 'sound'],
  [/^(display|screen|picture) settings?$/, 'display'],
  [/^bluetooth( settings?)?$/, 'bluetooth'],
];

const number = (word: string | undefined): number | null => {
  if (!word) return null;
  if (/^\d{1,3}$/.test(word)) return Number(word);
  const [ten, one] = word.split(' ');
  if (TENS[ten]) return TENS[ten] + (one ? NUMBERS.indexOf(one) : 0);
  const at = NUMBERS.indexOf(word);
  if (at >= 0) return at;
  return word === 'a' || word === 'an' ? 1 : null;
};
const N = `(\\d{1,3}|(?:${Object.keys(TENS).join('|')})(?: (?:${NUMBERS.slice(1, 10).join('|')}))?|${NUMBERS.join('|')}|an?)`;

function minutesIn(text: string): number | null {
  if (/^half an hour$/.test(text)) return 30;
  if (/^(an|one|1) hour and a half$/.test(text)) return 90;
  const m = text.match(new RegExp(`^${N}(?: and a half)? (minutes?|mins?|hours?|hrs?)$`));
  const n = number(m?.[1]);
  if (!m || n === null) return null;
  return m[2].startsWith('h') ? n * 60 + (/and a half/.test(text) ? 30 : 0) : n;
}

const squash = (name: string) =>
  name
    .toLowerCase()
    .replace(/\+/g, 'plus')
    .replace(/[^a-z0-9]/g, '');

/** Without the "the" or "my" in front, which people add and drop freely. */
const bare = (name: string) => name.trim().replace(/^(the|my) (?=\S)/i, '');

/** "hbo", "HBO Max" and "h b o max" all find HBO Max; an exact name beats the start of one. */
function findApp(said: string, apps: readonly TvApp[]): TvApp | undefined {
  const want = squash(bare(said).replace(/ app$/, ''));
  if (want.length < 2) return undefined;
  // What HBO Max was called for a while.
  if (want === 'max') return findApp('hbo max', apps);
  const names = (a: TvApp) =>
    [a.name, bare(a.name), knownName(a.id) ?? ''].map(squash).filter(Boolean);
  return (
    apps.find((a) => names(a).includes(want)) ??
    apps.find((a) => names(a).some((n) => n.startsWith(want) && want.length >= 3)) ??
    apps.find((a) => names(a).some((n) => n.length >= 4 && want === `${n}plus`))
  );
}

const OPENER = /^(?:open|launch|start|go to|put on|switch to|watch|play)(?: up)? (.+)$/;

/** Drops capitals, punctuation, courtesy and "on the TV". */
const tidy = (sentence: string) =>
  sentence
    .toLowerCase()
    .replace(/[’']/g, '')
    .replace(/[^a-z0-9+]+/g, ' ')
    .trim()
    .replace(/^((hey|ok|okay|please|can you|could you|would you|alexa|couchpilot) )+/, '')
    .replace(/ (please|now|for me|a little|a little bit|a bit)$/, '')
    // "Turn the TV off in 30 minutes" and "turn off the TV in 30 minutes" are both "turn off in...".
    .replace(
      /^(turn|shut|power) (?:the |my )?(?:tv|television|fire tv) (on|off|up|down)\b/,
      '$1 $2',
    )
    .replace(
      /^(turn|shut|power) (on|off|up|down) (?:the |my )?(?:tv|television|fire tv)\b/,
      '$1 $2',
    )
    .replace(/^put (?:it|(?:the |my )?(?:tv|television|fire tv)) to sleep\b/, 'sleep')
    .replace(/ (on )?(the |my )?(tv|television|fire tv)$/, '')
    .replace(/^put (?!on )(.+?)(?: on)?$/, 'open $1');

/**
 * Whether a command may run after a pause, without a tap. Someone may only be drawing breath
 * ("Sleep... in 30 minutes") or saying a title for the search box ("Home... Alone"), so this
 * takes only sentences that are complete and easy to undo.
 */
export function runsByItself(sentence: string, apps: readonly TvApp[]): boolean {
  const command = understand(sentence, apps);
  const text = tidy(sentence);
  switch (command?.do) {
    case 'press':
      return (
        command.key === 'volumeUp' ||
        command.key === 'volumeDown' ||
        /^(pause|(go|move|scroll) (up|down|left|right))\b/.test(text)
      );
    case 'open': {
      const said = text.match(OPENER)?.[1].replace(/ app$/, '');
      if (!said) return false;
      // Whole words only: "open HBO" is HBO Max, but "open you" may not be YouTube.
      const name = bare(command.app.name).toLowerCase();
      const short = bare(said);
      return (
        squash(name) === squash(short) ||
        name.startsWith(`${short} `) ||
        name.endsWith(` ${short}`) ||
        name === `${short}+`
      );
    }
    case 'settings':
      return OPENER.test(text);
    case 'sleep':
      return true;
    default:
      return false;
  }
}

/** Understands a short command, or returns null. `apps` are searched in order. */
export function understand(sentence: string, apps: readonly TvApp[]): Command | null {
  // Text for the TV keeps its own spelling.
  const typed = sentence.trim().match(/^(?:please )?(?:search(?: for)?|type|look for)\s+(.+)$/i);
  if (typed) return { do: 'type', text: typed[1].replace(/[.!?]$/, '') };

  const text = tidy(sentence);
  if (/^((cancel|stop|turn off)( the)?( sleep)? timer|turn the( sleep)? timer off)$/.test(text))
    return { do: 'sleep', minutes: null };
  const timed = text.match(
    /^(?:go to sleep|sleep|turn (?:it )?off|shut (?:it )?off|(?:set |start )?(?:a |the )?(?:sleep )?timer(?: for)?)(?: in| for| after)? (.+)$/,
  );
  if (timed) {
    const minutes = minutesIn(timed[1]);
    return minutes && minutes <= MAX_MINUTES ? { do: 'sleep', minutes } : null;
  }

  const repeat = text.match(new RegExp(`^(.+?)(?: by)? ${N}(?: times?)?$`));
  for (const [words, times] of [
    [text, null],
    [repeat?.[1], number(repeat?.[2])],
  ] as const) {
    if (!words || times === 0) continue;
    for (const [pattern, key, usual = 1] of KEYS) {
      if (!pattern.test(words)) continue;
      // Twice would undo some of these, so only what can be counted is repeated.
      const counts = !['mute', 'playPause', 'home', 'sleep', 'wake'].includes(key);
      return { do: 'press', key, times: counts ? Math.min(times ?? usual, MAX_TIMES) : 1 };
    }
  }

  const opened = text.match(OPENER);
  const target = bare(opened?.[1] ?? text);
  const page = PAGES.find(([p]) => p.test(target))?.[1];
  if (page) return { do: 'settings', page };
  const app = findApp(target, apps);
  return app ? { do: 'open', app } : null;
}
