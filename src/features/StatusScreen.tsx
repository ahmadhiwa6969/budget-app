import { StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Button, type ButtonVariant } from '../ui/components';
import { theme } from '../ui/theme';

export type StatusAction = { label: string; onPress: () => void; variant?: ButtonVariant; disabled?: boolean };

/** Full-screen Paper cover (lock, errors, blocking choices) laid over whatever is below it. */
export function StatusScreen({ title, body, actions = [] }: { title?: string; body?: string; actions?: StatusAction[] }) {
  // The cover fills its parent (absolute, so a padded parent does not inset it): it pads itself.
  const insets = useSafeAreaInsets();
  return (
    <View style={[styles.cover, { paddingTop: PADDING + insets.top, paddingBottom: PADDING + insets.bottom }]}>
      {title ? <Text style={styles.title}>{title}</Text> : null}
      {body ? <Text style={styles.body}>{body}</Text> : null}
      {actions.map((a) => (
        <Button key={a.label} label={a.label} variant={a.variant} disabled={a.disabled} onPress={a.onPress} />
      ))}
    </View>
  );
}

const PADDING = theme.space(6);

const styles = StyleSheet.create({
  cover: {
    ...StyleSheet.absoluteFill,
    backgroundColor: theme.color.bg,
    alignItems: 'center',
    justifyContent: 'center',
    gap: theme.space(3),
    padding: PADDING,
  },
  title: { fontFamily: theme.font.semibold, fontSize: 20, color: theme.color.ink, textAlign: 'center' },
  body: { fontFamily: theme.font.regular, fontSize: 15, color: theme.color.muted, textAlign: 'center' },
});
