import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Crypto from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';

import { generateAdbKey, loadAdbKey, type AdbKey } from '@/firetv/adb-key';
import { openNativeSocket } from '@/firetv/native-socket';
import type { OpenSocket } from '@/firetv/socket';

import type { SavedTv } from './tv';

/** Everything the TV store needs from the iPhone, in one place so tests can replace it. */
export type Phone = {
  open: OpenSocket;
  key(): Promise<AdbKey>;
  load(): Promise<SavedTv | null>;
  save(tv: SavedTv | null): Promise<void>;
};

const KEY_NAME = 'adb-private-key';
const TV_NAME = 'tv';
const KEYCHAIN = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };

let key: Promise<AdbKey> | null = null;

async function readOrCreateKey(): Promise<AdbKey> {
  const random = (count: number) => Crypto.getRandomBytes(count);
  const saved = await SecureStore.getItemAsync(KEY_NAME, KEYCHAIN);
  if (saved) {
    try {
      return loadAdbKey(saved, random);
    } catch {
      // Unreadable key: make a new one. The TV will ask for approval again.
    }
  }
  const created = await generateAdbKey(random);
  await SecureStore.setItemAsync(KEY_NAME, created.privatePem, KEYCHAIN);
  return created;
}

export const phone: Phone = {
  open: openNativeSocket,

  key() {
    key ??= readOrCreateKey().catch((e) => {
      key = null;
      throw e;
    });
    return key;
  },

  async load() {
    try {
      const raw = await AsyncStorage.getItem(TV_NAME);
      const tv = raw ? (JSON.parse(raw) as SavedTv) : null;
      return tv && typeof tv.ip === 'string' && Array.isArray(tv.apps) ? tv : null;
    } catch {
      return null;
    }
  },

  async save(tv) {
    if (tv) await AsyncStorage.setItem(TV_NAME, JSON.stringify(tv));
    else await AsyncStorage.removeItem(TV_NAME);
  },
};
