import { concat } from './bytes';

/** ADB wire format (AOSP `packages/modules/adb/protocol.txt`): 24-byte little-endian header + payload. */
export const CMD = {
  CNXN: 0x4e584e43,
  AUTH: 0x48545541,
  OPEN: 0x4e45504f,
  OKAY: 0x59414b4f,
  WRTE: 0x45545257,
  CLSE: 0x45534c43,
  STLS: 0x534c5453,
} as const;

export const AUTH_TOKEN = 1;
export const AUTH_SIGNATURE = 2;
export const AUTH_RSAPUBLICKEY = 3;

export const ADB_VERSION = 0x01000000;
/** What we tell the TV it may send in one packet; anything larger is rejected. */
export const MAX_PAYLOAD = 256 * 1024;
const HEADER = 24;

export type Packet = { command: number; arg0: number; arg1: number; data: Uint8Array };

export class ProtocolError extends Error {}

export function encodePacket(
  command: number,
  arg0: number,
  arg1: number,
  data: Uint8Array = new Uint8Array(0),
): Uint8Array {
  const out = new Uint8Array(HEADER + data.length);
  const view = new DataView(out.buffer);
  let sum = 0;
  for (const b of data) sum = (sum + b) >>> 0;
  view.setUint32(0, command, true);
  view.setUint32(4, arg0, true);
  view.setUint32(8, arg1, true);
  view.setUint32(12, data.length, true);
  view.setUint32(16, sum, true);
  view.setUint32(20, (command ^ 0xffffffff) >>> 0, true);
  out.set(data, HEADER);
  return out;
}

/** Turns an arbitrary split of incoming bytes back into whole packets. Throws on anything malformed. */
export class PacketReader {
  private chunks: Uint8Array[] = [];
  private size = 0;
  private need = HEADER;

  push(bytes: Uint8Array): Packet[] {
    this.chunks.push(bytes);
    this.size += bytes.length;
    const packets: Packet[] = [];
    while (this.size >= this.need) {
      const buf = this.chunks.length === 1 ? this.chunks[0] : concat(this.chunks);
      this.chunks = [buf];
      const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
      const command = view.getUint32(0, true);
      const length = view.getUint32(12, true);
      if (view.getUint32(20, true) !== (command ^ 0xffffffff) >>> 0) {
        throw new ProtocolError('bad packet header');
      }
      if (length > MAX_PAYLOAD) throw new ProtocolError('packet too large');
      const total = HEADER + length;
      if (this.size < total) {
        this.need = total;
        break;
      }
      packets.push({
        command,
        arg0: view.getUint32(4, true),
        arg1: view.getUint32(8, true),
        data: buf.slice(HEADER, total),
      });
      const rest = buf.subarray(total);
      this.chunks = rest.length ? [rest] : [];
      this.size = rest.length;
      this.need = HEADER;
    }
    return packets;
  }
}
