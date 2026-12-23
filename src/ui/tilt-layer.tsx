import type { ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';

/**
 * Holds one tilted view and nothing else. iOS sorts neighbouring layers by depth, so without this
 * the half that leans away would disappear behind whatever is drawn next to it.
 */
export function TiltLayer(p: { touchable?: boolean; children: ReactNode }) {
  return (
    <View
      collapsable={false}
      style={[StyleSheet.absoluteFill, p.touchable ? styles.open : styles.still]}
    >
      {p.children}
    </View>
  );
}

const styles = StyleSheet.create({
  open: { pointerEvents: 'box-none' },
  still: { pointerEvents: 'none' },
});
