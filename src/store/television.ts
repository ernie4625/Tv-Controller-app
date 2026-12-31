import type { RemoteKey } from '@/firetv/keys';

export const VOLUME_KEYS = ['volumeUp', 'volumeDown', 'mute'] as const satisfies RemoteKey[];
/** The buttons that move to the television while the user is in its menus. */
export const MENU_KEYS = [
  'up',
  'down',
  'left',
  'right',
  'select',
  'back',
  'home',
  'menu',
] as const satisfies RemoteKey[];
export const TELEVISION_KEYS = [...VOLUME_KEYS, ...MENU_KEYS, 'source', 'exit'] as const;

export type VolumeKey = (typeof VOLUME_KEYS)[number];
export type MenuKey = (typeof MENU_KEYS)[number];
export type TelevisionKey = (typeof TELEVISION_KEYS)[number];

export const isVolumeKey = (key: RemoteKey): key is VolumeKey =>
  (VOLUME_KEYS as readonly RemoteKey[]).includes(key);
export const isMenuKey = (key: RemoteKey): key is MenuKey =>
  (MENU_KEYS as readonly RemoteKey[]).includes(key);

export type Found = {
  televisions: { ip: string; name: string }[];
  /** Addresses that answered like one, but aren't one we know. */
  others: string[];
  /** The network that was searched, such as "192.168.1". */
  network: string;
};

/**
 * The television the Fire TV is plugged into. Some don't let the Fire TV change their volume, but do
 * take it, and their own menu buttons, over the home network.
 */
export type Television = {
  /** The name of the one in use, or null. */
  linked(): string | null;
  find(): Promise<Found>;
  /**
   * The first time, waits for the user to allow it on the television. Then moves its volume, for the
   * user to see. With `otherWay`, for when nothing moved, it tries only the other kind of connection.
   */
  link(ip: string, otherWay: boolean): Promise<string>;
  unlink(): void;
  /** Someone is about to use it: connect now, so the first press doesn't have to wait. */
  warm(): void;
  press(key: TelevisionKey): Promise<void>;
};
