import { useEffect, useState, type ReactNode } from 'react';
import {
  AccessibilityInfo,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  type TextInputProps,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { COLOR, gradient } from './theme';

const SHIELD_MS = 350;

/** Opens from the top, so the iPhone keyboard never covers it. */
export function Sheet(p: { onClose: () => void; children: ReactNode }) {
  const insets = useSafeAreaInsets();
  // The tap that opened this can still be finishing; without a shield it would press what's under it.
  const [shield, setShield] = useState(true);
  useEffect(() => {
    const timer = setTimeout(() => setShield(false), SHIELD_MS);
    return () => clearTimeout(timer);
  }, []);
  return (
    <Modal transparent animationType="fade" onRequestClose={p.onClose}>
      <View style={[styles.scrim, { paddingTop: insets.top + 12, paddingBottom: insets.bottom }]}>
        <Pressable
          accessible={false}
          testID="scrim"
          style={StyleSheet.absoluteFill}
          onPress={p.onClose}
        />
        {p.children}
        {shield && <Pressable accessible={false} style={StyleSheet.absoluteFill} />}
      </View>
    </Modal>
  );
}

export function Panel(p: { title: string; onClose: () => void; children: ReactNode }) {
  useAnnounce(p.title);
  return (
    <View
      accessibilityViewIsModal
      onAccessibilityEscape={p.onClose}
      style={[styles.panel, gradient('linear-gradient(165deg, #1b1e1d 0%, #0a0b0b 55%)')]}
    >
      <View style={styles.head}>
        <Text style={styles.title} accessibilityRole="header">
          {p.title}
        </Text>
        <Btn title="Close" onPress={p.onClose} />
      </View>
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.content}>
        {p.children}
      </ScrollView>
    </View>
  );
}

export function Btn(p: {
  title: string;
  detail?: string;
  go?: boolean;
  on?: boolean;
  grow?: boolean;
  disabled?: boolean;
  onPress: () => void;
}) {
  const brass = (p.go || p.on) && !p.disabled;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: p.disabled, selected: p.on }}
      disabled={p.disabled}
      onPress={p.onPress}
      style={({ pressed }) => [
        styles.btn,
        gradient(brass ? COLOR.brass : 'linear-gradient(160deg, #3a4240 0%, #232928 100%)'),
        p.grow && styles.grow,
        p.disabled && styles.off,
        pressed && styles.down,
      ]}
    >
      <Text style={[styles.btnText, brass && { color: COLOR.onBrass }]}>{p.title}</Text>
      {p.detail && (
        <Text numberOfLines={1} style={styles.detail}>
          {p.detail}
        </Text>
      )}
    </Pressable>
  );
}

export const Row = (p: { children: ReactNode }) => <View style={styles.row}>{p.children}</View>;

export const Note = (p: { children: ReactNode }) => <Text style={styles.note}>{p.children}</Text>;

export const Heading = (p: { children: string }) => (
  <Text style={styles.heading} accessibilityRole="header">
    {p.children}
  </Text>
);

export function Problem(p: { text: string | null }) {
  useAnnounce(p.text);
  return p.text ? (
    <Text style={styles.problem} accessibilityRole="alert">
      {p.text}
    </Text>
  ) : null;
}

/** VoiceOver on iPhone doesn't notice new text by itself. */
export function useAnnounce(text: string | null) {
  useEffect(() => {
    if (text) AccessibilityInfo.announceForAccessibility(text);
  }, [text]);
}

export function Field({ grow, ...p }: TextInputProps & { grow?: boolean }) {
  return (
    <TextInput
      autoCapitalize="none"
      autoCorrect={false}
      spellCheck={false}
      placeholderTextColor="#a29b8c"
      selectionColor="#efc583"
      keyboardAppearance="dark"
      {...p}
      style={[styles.field, grow && styles.grow]}
    />
  );
}

const styles = StyleSheet.create({
  scrim: { flex: 1, backgroundColor: 'rgba(0,0,0,0.62)', alignItems: 'center' },
  panel: {
    width: '93%',
    maxWidth: 420,
    maxHeight: '97%',
    borderRadius: 32,
    boxShadow:
      '0px 0px 0px 1px #000, inset 1px 1.5px 0px rgba(255,255,255,0.2), 0px 24px 50px rgba(0,0,0,0.8)',
  },
  head: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingTop: 18,
    paddingHorizontal: 18,
  },
  title: { flex: 1, color: COLOR.legend, fontSize: 19, fontWeight: '700', marginLeft: 6 },
  content: { padding: 18, paddingTop: 12, gap: 10 },
  btn: {
    minHeight: 46,
    paddingHorizontal: 16,
    paddingVertical: 8,
    borderRadius: 15,
    alignItems: 'center',
    justifyContent: 'center',
    boxShadow: '0px 2px 0px #000, inset 1px 1px 0px rgba(255,255,255,0.2)',
  },
  btnText: { color: COLOR.legend, fontSize: 16, fontWeight: '600', textAlign: 'center' },
  detail: { color: COLOR.soft, fontSize: 12, marginTop: 2, textAlign: 'center' },
  grow: { flex: 1, minWidth: 0 },
  off: { opacity: 0.5 },
  down: { transform: [{ translateY: 2 }], opacity: 0.8 },
  row: { flexDirection: 'row', gap: 9 },
  note: { color: COLOR.soft, fontSize: 14, lineHeight: 20, marginHorizontal: 6 },
  heading: {
    color: COLOR.soft,
    fontSize: 14,
    fontWeight: '600',
    marginTop: 8,
    marginHorizontal: 6,
  },
  problem: { color: COLOR.bad, fontSize: 15, lineHeight: 21, marginHorizontal: 6 },
  field: {
    height: 56,
    borderRadius: 16,
    borderWidth: 1.5,
    borderColor: '#7b7463',
    paddingHorizontal: 16,
    fontSize: 19,
    color: COLOR.legend,
    backgroundColor: '#000',
  },
});
