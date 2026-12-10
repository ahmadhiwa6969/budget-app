import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Button } from '../../ui/components';
import { theme } from '../../ui/theme';

export function DoneStep({ onStart }: { onStart: () => void }) {
  return (
    <View style={styles.root}>
      <Text accessibilityRole="header" style={styles.title}>
        You're all set
      </Text>
      <Text style={styles.body}>
        Your money is in. Next, give it a job on the Plan screen.
      </Text>
      <Button label="Start budgeting" onPress={onStart} />
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: theme.color.bg, padding: theme.space(5), justifyContent: 'center', gap: theme.space(4) },
  title: { fontFamily: theme.font.bold, fontSize: 30, color: theme.color.ink },
  body: { fontFamily: theme.font.regular, fontSize: 16, color: theme.color.ink2 },
});
