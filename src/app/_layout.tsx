import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useEffect } from 'react';
import { AppState } from 'react-native';

import { tvStore } from '@/store';

export default function Layout() {
  useEffect(() => {
    void tvStore.resume();
    const sub = AppState.addEventListener('change', (state) => {
      // 'inactive' is only a glance at Control Center or a call banner: stay connected.
      if (state === 'active') void tvStore.resume();
      else if (state === 'background') tvStore.pause();
    });
    return () => sub.remove();
  }, []);
  return (
    <>
      <StatusBar style="light" />
      <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: '#0b0a09' } }} />
    </>
  );
}
