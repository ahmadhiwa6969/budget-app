import React, { useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { theme } from '../theme';
import { useTipStore } from './TipStore';

export function Tip({ id, title, body }: { id: string; title: string; body: string }) {
  const store = useTipStore();
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    let alive = true;
    store.get(`tip:${id}`).then((v) => {
      if (alive) setVisible(v !== '1');
    });
    return () => {
      alive = false;
    };
  }, [store, id]);

  if (!visible) return null;

  const dismiss = () => {
    setVisible(false);
    void store.set(`tip:${id}`, '1');
  };

  return (
    <View style={styles.card}>
      <View style={styles.text}>
        <Text style={styles.title}>{title}</Text>
        <Text style={styles.body}>{body}</Text>
      </View>
      <Pressable accessibilityRole="button" accessibilityLabel="Dismiss tip" style={styles.close} onPress={dismiss}>
        <Text style={styles.closeText}>✕</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    flexDirection: 'row',
    backgroundColor: theme.color.surface,
    borderRadius: theme.radius.md,
    borderWidth: 1,
    borderColor: theme.color.line,
    padding: theme.space(3.5),
    gap: theme.space(2),
  },
  text: { flex: 1 },
  title: { fontFamily: theme.font.semibold, fontSize: 14, color: theme.color.ink },
  body: { fontFamily: theme.font.regular, fontSize: 13, color: theme.color.muted, marginTop: 2 },
  close: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center', margin: -10 },
  closeText: { fontSize: 14, color: theme.color.muted },
});
