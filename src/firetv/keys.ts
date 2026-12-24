/** Android key codes for each button on our remote. */
export const KEY_CODES = {
  up: 19,
  down: 20,
  left: 21,
  right: 22,
  select: 23,
  back: 4,
  home: 3,
  menu: 82,
  playPause: 85,
  rewind: 89,
  fastForward: 90,
  volumeUp: 24,
  volumeDown: 25,
  mute: 164,
  power: 26,
  // Unlike Power, these two never do the opposite.
  sleep: 223,
  wake: 224,
  enter: 66,
  backspace: 67,
} as const;

export type RemoteKey = keyof typeof KEY_CODES;
