import type { RemoteKey } from '@/firetv/keys';

export const VOLUME_KEYS = ['volumeUp', 'volumeDown', 'mute'] as const satisfies RemoteKey[];
export type VolumeKey = (typeof VOLUME_KEYS)[number];

export const isVolumeKey = (key: RemoteKey): key is VolumeKey =>
  (VOLUME_KEYS as readonly RemoteKey[]).includes(key);

/**
 * The television the Fire TV is plugged into. Some don't let the Fire TV change their volume, but do
 * take it over the home network.
 */
export type Television = {
  /** The name of the one in use, or null. */
  linked(): string | null;
  find(): Promise<{ ip: string; name: string }[]>;
  /** The first time, waits for the user to allow it on the television. Resolves to its name. */
  link(ip: string): Promise<string>;
  unlink(): void;
  press(key: VolumeKey): Promise<void>;
};
