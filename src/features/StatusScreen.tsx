import { StyleSheet, Text, View } from 'react-native';

import { Button, type ButtonVariant } from '../ui/components';
import { theme } from '../ui/theme';

export type StatusAction = { label: string; onPress: () => void; variant?: ButtonVariant; disabled?: boolean };

/** Full-screen Paper cover (lock, errors, blocking choices) laid over whatever is below it. */
export function StatusScreen({ title, body, actions = [] }: { title?: string; body?: string; actions?: StatusAction[] }) {
  return (
    <View style={styles.cover}>
      {title ? <Text style={styles.title}>{title}</Text> : null}
      {body ? <Text style={styles.body}>{body}</Text> : null}
      {actions.map((a) => (
        <Button key={a.label} label={a.label} variant={a.variant} disabled={a.disabled} onPress={a.onPress} />
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  cover: {
    ...StyleSheet.absoluteFill,
    backgroundColor: theme.color.bg,
    alignItems: 'center',
    justifyContent: 'center',
    gap: theme.space(3),
    padding: theme.space(6),
  },
  title: { fontFamily: theme.font.semibold, fontSize: 20, color: theme.color.ink, textAlign: 'center' },
  body: { fontFamily: theme.font.regular, fontSize: 15, color: theme.color.muted, textAlign: 'center' },
});
