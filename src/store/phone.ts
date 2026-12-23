import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Crypto from 'expo-crypto';
import * as Network from 'expo-network';
import * as SecureStore from 'expo-secure-store';

import { generateAdbKey, loadAdbKey, type AdbKey } from '@/firetv/adb-key';
import { openNativeSocket } from '@/firetv/native-socket';
import { isHomeAddress } from '@/firetv/scan';
import type { OpenSocket } from '@/firetv/socket';

import type { RemoteSetup, SavedTv } from './tv';

/** Everything the TV store needs from the iPhone, in one place so tests can replace it. */
export type Phone = {
  open: OpenSocket;
  /** This iPhone's address on Wi-Fi, or null when it isn't on any. */
  wifiAddress(): Promise<string | null>;
  key(): Promise<AdbKey>;
  load(): Promise<SavedTv | null>;
  save(tv: SavedTv | null): Promise<void>;
  loadRemote(): Promise<RemoteSetup | null>;
  saveRemote(setup: RemoteSetup): Promise<void>;
};

const KEY_NAME = 'adb-private-key';
const TV_NAME = 'tv';
const REMOTE_NAME = 'remote';
const KEYCHAIN = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };

let key: Promise<AdbKey> | null = null;

async function readOrCreateKey(): Promise<AdbKey> {
  // Not getRandomBytes: in development builds that can fall back to Math.random.
  const random = (count: number) => Crypto.getRandomValues(new Uint8Array(count));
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

  async wifiAddress() {
    try {
      // iOS reads this from Wi-Fi or a wired adapter, never from cellular or a VPN.
      const ip = await Network.getIpAddressAsync();
      return isHomeAddress(ip) ? ip : null;
    } catch {
      return null;
    }
  },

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
      return tv &&
        typeof tv.ip === 'string' &&
        typeof tv.serial === 'string' &&
        typeof tv.network === 'string' &&
        Array.isArray(tv.apps)
        ? tv
        : null;
    } catch {
      return null;
    }
  },

  async save(tv) {
    if (tv) await AsyncStorage.setItem(TV_NAME, JSON.stringify(tv));
    else await AsyncStorage.removeItem(TV_NAME);
  },

  async loadRemote() {
    try {
      const raw = await AsyncStorage.getItem(REMOTE_NAME);
      const setup = raw ? (JSON.parse(raw) as RemoteSetup) : null;
      return setup &&
        typeof setup.finish === 'string' &&
        Array.isArray(setup.apps) &&
        setup.apps.every((a) => typeof a?.id === 'string' && typeof a.name === 'string')
        ? setup
        : null;
    } catch {
      return null;
    }
  },

  saveRemote: (setup) => AsyncStorage.setItem(REMOTE_NAME, JSON.stringify(setup)),
};
