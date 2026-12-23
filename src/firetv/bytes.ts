/** Conversions done by hand because Hermes has no Buffer and only partial TextDecoder support. */

export function binaryToBytes(s: string): Uint8Array {
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i) & 0xff;
  return out;
}

export function bytesToBinary(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 4096) {
    s += String.fromCharCode(...bytes.subarray(i, i + 4096));
  }
  return s;
}

/** Reads a binary string as UTF-8, or leaves it alone if it isn't. */
export function utf8(binary: string): string {
  try {
    return decodeURIComponent(
      binary.replace(/[^]/g, (c) => '%' + c.charCodeAt(0).toString(16).padStart(2, '0')),
    );
  } catch {
    return binary;
  }
}

export function concat(chunks: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}
