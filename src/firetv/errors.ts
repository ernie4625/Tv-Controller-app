export type AdbFailure =
  | 'unreachable' // nothing answered on the port
  | 'not-approved' // the user did not accept the prompt on the TV
  | 'unrecognised' // reconnecting, but the TV no longer knows this phone
  | 'unsupported' // answered, but not with the protocol we speak
  | 'lost' // was connected, now gone
  | 'timeout'; // connected, but a command got no reply

export class AdbError extends Error {
  constructor(
    readonly reason: AdbFailure,
    detail: string,
  ) {
    super(detail);
  }
}

/** Problems with the request itself; the connection is fine. Safe to show as-is. */
export class CommandError extends Error {}

/** What the TV sees us as: the iPhone app itself, or the helper on a Mac. */
export type Host = 'iPhone' | 'Mac';

export function explain(e: unknown, host: Host = 'iPhone'): string {
  if (e instanceof CommandError) return e.message;
  if (e instanceof AdbError) {
    switch (e.reason) {
      case 'unreachable':
        return (
          "Can't reach the TV. Check that it's on, that ADB Debugging is on, and that " +
          (host === 'Mac'
            ? 'your Mac is on the same home network.'
            : 'your iPhone is on the same Wi-Fi with Local Network allowed in iPhone Settings.')
        );
      case 'not-approved':
        return `The TV didn't approve this ${host}. Try again and choose "Always allow" on the TV.`;
      case 'unrecognised':
        return `The TV no longer recognizes this ${host}. Connect to it again to approve it.`;
      case 'unsupported':
        return "This TV answered in a way we don't support.";
      case 'lost':
      case 'timeout':
        return 'Lost contact with the TV.';
    }
  }
  return 'Something went wrong.';
}
