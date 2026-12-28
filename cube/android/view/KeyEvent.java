package android.view;

/** Only what Keys.java needs to compile. The TV has the real one. */
public class KeyEvent extends InputEvent {
  public static final int ACTION_DOWN = 0;
  public static final int ACTION_UP = 1;

  public KeyEvent(
      long downTime,
      long eventTime,
      int action,
      int code,
      int repeat,
      int metaState,
      int deviceId,
      int scancode,
      int flags,
      int source) {}
}
