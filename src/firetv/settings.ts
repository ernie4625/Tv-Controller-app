/**
 * Settings pages by Android's public names. Amazon doesn't list which ones its TVs keep, so any that
 * is missing falls back to the main page.
 */
export const SETTINGS = {
  main: { label: 'All settings', open: '-a android.settings.SETTINGS' },
  network: { label: 'Wi-Fi and network', open: '-a android.settings.WIFI_SETTINGS' },
  sound: { label: 'Sound', open: '-a android.settings.SOUND_SETTINGS' },
  display: { label: 'Display', open: '-a android.settings.DISPLAY_SETTINGS' },
  bluetooth: { label: 'Bluetooth', open: '-a android.settings.BLUETOOTH_SETTINGS' },
  apps: { label: 'Installed apps', open: '-a android.settings.MANAGE_APPLICATIONS_SETTINGS' },
} as const;

export type SettingsPage = keyof typeof SETTINGS;

/** Amazon's own main page has been reported under this name too. */
export const MAIN_SETTINGS = [
  SETTINGS.main.open,
  '-n com.amazon.tv.launcher/.ui.SettingsActivity',
] as const;
