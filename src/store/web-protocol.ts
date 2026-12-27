import type { TvState, TvStore } from './tv';

/** What a page may ask the helper to do. Everything else is refused. */
export const METHODS = [
  'connect',
  'cancel',
  'forget',
  'search',
  'press',
  'typeText',
  'launch',
  'openSettings',
  'setSleep',
  'currentApp',
  'refreshApps',
  'addApp',
  'renameApp',
  'correctApp',
  'removeApp',
  'moveApp',
  'setFinish',
  'pressTelevision',
  'findTelevisions',
  'linkTelevision',
  'unlinkTelevision',
] as const satisfies readonly (keyof TvStore)[];
export type Method = (typeof METHODS)[number];

/** `at` is when it was asked, by the Mac's clock. */
export type Ask = { id: number; method: Method; args: unknown[]; at: number };

/** A press held up longer than this is dropped: a late Power would turn the TV off again. */
export const LATE_MS = 1500;

/** The first message on a connection must be `hello`; nothing is answered before it. */
export type FromPage = { hello: string } | { ping: true } | Ask;
export type FromMac =
  | { state: TvState; now: number }
  | { pong: true; now: number }
  | { id: number; result?: unknown }
  | { id: number; error: string };

/** The page's secret was wrong; asking again won't help. */
export const REFUSED = 4001;
