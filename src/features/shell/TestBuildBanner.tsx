import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { theme } from '../../ui/theme';
import { FAKE_REPO } from '../fakeRepo';

export const TEST_BUILD_NOTICE = 'Test build — data is not saved';

/** Pinned on every screen of a fake-repo (test-only) build, so a leaked one is obvious. */
export function TestBuildBanner() {
  if (!FAKE_REPO) return null;
  return (
    <View testID="test-build-banner" accessibilityRole="alert" style={styles.banner}>
      <Text style={styles.text}>{TEST_BUILD_NOTICE}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  banner: { backgroundColor: theme.color.underBg, paddingVertical: theme.space(1), alignItems: 'center' },
  text: { fontFamily: theme.font.semibold, fontSize: 12, color: theme.color.underFg },
});
