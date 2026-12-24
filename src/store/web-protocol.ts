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
  'currentApp',
  'refreshApps',
  'addApp',
  'renameApp',
  'correctApp',
  'removeApp',
  'moveApp',
  'setFinish',
] as const satisfies readonly (keyof TvStore)[];
export type Method = (typeof METHODS)[number];

/** The first message on a connection must be `hello`; nothing is answered before it. */
export type FromPage = { hello: string } | { id: number; method: Method; args: unknown[] };
export type FromMac =
  { state: TvState } | { id: number; result?: unknown } | { id: number; error: string };

/** The page's secret was wrong; asking again won't help. */
export const REFUSED = 4001;
