import forge from 'node-forge';

import { bytesToBinary } from './bytes';

/** The phone's identity to the TV. The private half never leaves the iPhone's keychain. */
export type AdbKey = {
  /** Signs the TV's 20-byte challenge. */
  sign(token: Uint8Array): string;
  /** What the TV stores after the user picks "Always allow". */
  publicKey: string;
  /** PKCS#1 PEM, for secure storage only. */
  privatePem: string;
};

export type RandomBytes = (count: number) => Uint8Array;

const BITS = 2048;
const WORDS = BITS / 32;

function littleEndian(n: bigint, bytes: number): string {
  let s = '';
  for (let i = 0; i < bytes; i++) {
    s += String.fromCharCode(Number(n & 0xffn));
    n >>= 8n;
  }
  return s;
}

/** Android's own public-key layout: word count, -1/n mod 2^32, n, R^2 mod n, exponent. */
function encodePublicKey(key: forge.pki.rsa.PublicKey, label: string): string {
  const n = BigInt('0x' + key.n.toString(16));
  const word = 1n << 32n;
  // Newton's iteration for the inverse of an odd number mod 2^32.
  let inv = 1n;
  for (let i = 0; i < 5; i++) inv = (((inv * (2n - n * inv)) % word) + word) % word;
  const struct =
    littleEndian(BigInt(WORDS), 4) +
    littleEndian(word - inv, 4) +
    littleEndian(n, BITS / 8) +
    littleEndian((1n << BigInt(BITS * 2)) % n, BITS / 8) +
    littleEndian(BigInt(key.e.toString(10)), 4);
  return `${forge.util.encode64(struct)} ${label}`;
}

export function loadAdbKey(privatePem: string, random: RandomBytes): AdbKey {
  secureForge(random);
  const priv = forge.pki.privateKeyFromPem(privatePem);
  if (priv.n.bitLength() !== BITS) throw new Error('unexpected key size');
  return {
    privatePem,
    publicKey: encodePublicKey(forge.pki.setRsaPublicKey(priv.n, priv.e), 'couchpilot@iphone'),
    sign(token) {
      if (token.length !== 20) throw new Error('unexpected challenge size');
      // ADB signs the token as if it were already a SHA-1 digest, so hand forge a pre-computed one.
      const md = {
        algorithm: 'sha1',
        digest: () => forge.util.createBuffer(bytesToBinary(token)),
      };
      return priv.sign(md as unknown as forge.md.MessageDigest);
    },
  };
}

/** Takes a while on a phone (pure JavaScript), so it runs once and yields between steps. */
export function generateAdbKey(random: RandomBytes): Promise<AdbKey> {
  secureForge(random);
  return new Promise((resolve, reject) => {
    forge.pki.rsa.generateKeyPair({ bits: BITS, e: 0x10001 }, (err, pair) => {
      if (err) reject(err);
      else resolve(loadAdbKey(forge.pki.privateKeyToPem(pair.privateKey), random));
    });
  });
}

/**
 * iOS's JavaScript engine has no `crypto` object, and forge would silently fall back to
 * Math.random-grade seeding there: a guessable key. Always use the system generator.
 */
function secureForge(random: RandomBytes) {
  // One code path everywhere, so tests exercise what runs on the phone.
  (forge as unknown as { options: { usePureJavaScript: boolean } }).options.usePureJavaScript =
    true;
  const getBytesSync = (count: number) => {
    const bytes = random(count);
    if (bytes.length !== count) throw new Error('random source failed');
    return bytesToBinary(bytes);
  };
  const target = forge.random as unknown as Record<string, unknown>;
  target.getBytesSync = getBytesSync;
  target.getBytes = (count: number, cb?: (e: Error | null, b: string) => void) => {
    const bytes = getBytesSync(count);
    if (cb) cb(null, bytes);
    return bytes;
  };
}
