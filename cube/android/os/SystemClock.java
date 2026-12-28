package android.os;

/** Only what Keys.java needs to compile. The TV has the real one. */
public final class SystemClock {
  public static native long uptimeMillis();
}
