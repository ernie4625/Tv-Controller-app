/** The byte stream the ADB client talks over. Tests supply a Node socket; the app supplies a native one. */
export interface ByteSocket {
  write(bytes: Uint8Array): void;
  close(): void;
  onData(listener: (bytes: Uint8Array) => void): void;
  /** Fires at most once, for any reason the stream ended. */
  onClose(listener: () => void): void;
}

/** Resolves once connected; rejects if nothing answers within `timeoutMs`. */
export type OpenSocket = (host: string, port: number, timeoutMs: number) => Promise<ByteSocket>;
