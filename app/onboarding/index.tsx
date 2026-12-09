import { StyleSheet, Text, View } from 'react-native';

import { theme } from '../../src/ui/theme';

/** Placeholder until the Onboarding screen lands. */
export default function OnboardingPlaceholder() {
  return (
    <View style={styles.root}>
      <Text style={styles.text}>Coming soon</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: theme.color.bg },
  text: { fontFamily: theme.font.medium, fontSize: 15, color: theme.color.muted },
});
