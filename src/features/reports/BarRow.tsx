import React from 'react';
import { StyleSheet, View } from 'react-native';
import { theme } from '../../ui/theme';

/** A horizontal bar: `fraction` (0..1, anything else clamped; NaN/Infinity read as 0) of the track filled with `color`. */
export function BarRow({ fraction, color, testID }: { fraction: number; color: string; testID?: string }) {
  const pct = Number.isFinite(fraction) ? Math.round(Math.min(Math.max(fraction, 0), 1) * 100) : 0;
  return (
    <View testID={testID} style={styles.track}>
      <View testID="bar-fill" style={{ width: `${pct}%`, height: '100%', borderRadius: 4, backgroundColor: color }} />
    </View>
  );
}

const styles = StyleSheet.create({
  track: { height: 8, borderRadius: 4, backgroundColor: theme.color.chip, overflow: 'hidden' },
});
