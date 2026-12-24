import * as Haptics from 'expo-haptics';
import { useEffect, useRef } from 'react';
import { Platform } from 'react-native';

/** Browsers would otherwise wait 50 ms, and lose taps shorter than that. */
export const INSTANT = Platform.OS === 'web' ? { delayPressIn: 0 } : null;

const HOLD_MS = 420;
const REPEAT_MS = 140;

/**
 * Fires the moment a finger lands, like a real button. With `repeat`, holding keeps firing, but only
 * once the TV has handled the last press, so it stops moving when the finger lifts.
 */
export function usePress(fire: () => Promise<unknown>, repeat = false) {
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const lifted = useRef(0);
  const down = useRef(false);
  const stop = () => clearTimeout(timer.current);
  useEffect(() => stop, []);

  const press = () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    return fire();
  };

  return {
    onPressIn() {
      down.current = true;
      stop();
      let busy = true;
      const send = () => {
        busy = true;
        press().then(
          () => (busy = false),
          stop, // Not reaching the TV: stop repeating.
        );
      };
      send();
      if (!repeat) return;
      const again = () => {
        // Scheduled first, so a failure can cancel it.
        timer.current = setTimeout(again, REPEAT_MS);
        if (!busy) send();
      };
      timer.current = setTimeout(again, HOLD_MS);
    },
    onPressOut() {
      stop();
      down.current = false;
      lifted.current = Date.now();
    },
    /** VoiceOver activates a button without touching it, so only this one arrives. */
    onPress() {
      if (!down.current && Date.now() - lifted.current > 300) press().catch(() => {});
    },
  };
}
