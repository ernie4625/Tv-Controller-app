package couchpilot;

import android.os.SystemClock;
import android.view.InputEvent;
import android.view.KeyCharacterMap;
import android.view.KeyEvent;
import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.lang.reflect.Method;

/**
 * Presses keys on the Fire TV without the wait. Android's own `input` command does the same, but
 * starts a new program for every press; this one starts once and stays while the remote is connected.
 * Reads one key code per line and answers each with "ok". Ends when the connection does. Opens no
 * port, reads nothing else and is never installed.
 */
public final class Keys {
  private static final int SOURCE_KEYBOARD = 0x101;
  /** Answer once the app on screen has handled the key, as `input` does. */
  private static final int WAIT_FOR_FINISH = 2;

  public static void main(String[] args) throws Exception {
    Class<?> type;
    try {
      type = Class.forName("android.hardware.input.InputManagerGlobal"); // Android 14 and later
    } catch (ClassNotFoundException e) {
      type = Class.forName("android.hardware.input.InputManager");
    }
    Object manager = type.getMethod("getInstance").invoke(null);
    Method inject = type.getMethod("injectInputEvent", InputEvent.class, int.class);

    BufferedReader in = new BufferedReader(new InputStreamReader(System.in));
    say("ready");
    for (String line; (line = in.readLine()) != null; ) {
      int code = Integer.parseInt(line.trim());
      long now = SystemClock.uptimeMillis();
      inject.invoke(manager, key(now, KeyEvent.ACTION_DOWN, code), WAIT_FOR_FINISH);
      inject.invoke(manager, key(now, KeyEvent.ACTION_UP, code), WAIT_FOR_FINISH);
      say("ok");
    }
    System.exit(0);
  }

  private static KeyEvent key(long now, int action, int code) {
    return new KeyEvent(
        now, now, action, code, 0, 0, KeyCharacterMap.VIRTUAL_KEYBOARD, 0, 0, SOURCE_KEYBOARD);
  }

  private static void say(String word) {
    System.out.println(word);
    System.out.flush();
  }
}
