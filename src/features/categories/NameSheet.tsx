import React, { useState } from 'react';
import { StyleSheet, Text, TextInput, View } from 'react-native';
import { Button, Sheet } from '../../ui/components';
import { theme } from '../../ui/theme';
import { useAction } from '../shared/useAction';

/** Asks for one name (new group, group rename, person). Empty names are refused; service errors show inline. */
export function NameSheet({
  title,
  initial = '',
  placeholder,
  onSubmit,
  onClose,
}: {
  title: string;
  initial?: string;
  placeholder?: string;
  onSubmit: (name: string) => Promise<void>;
  onClose: () => void;
}) {
  const [name, setName] = useState(initial);
  const [empty, setEmpty] = useState(false);
  const { run, busy, error } = useAction();
  const submit = () => {
    const clean = name.trim();
    setEmpty(clean === '');
    if (clean) void run(async () => { await onSubmit(clean); onClose(); });
  };
  return (
    <Sheet visible onClose={onClose}>
      <Text style={styles.title}>{title}</Text>
      <TextInput
        accessibilityLabel="Name"
        value={name}
        onChangeText={setName}
        placeholder={placeholder}
        placeholderTextColor={theme.color.muted}
        autoFocus
        style={styles.input}
      />
      {empty ? <Text style={styles.error}>Name is required</Text> : null}
      {error ? <Text style={styles.error}>{error}</Text> : null}
      <View style={styles.actions}>
        <Button label="Save" disabled={busy} onPress={submit} />
      </View>
    </Sheet>
  );
}

const styles = StyleSheet.create({
  title: { fontFamily: theme.font.semibold, fontSize: 18, color: theme.color.ink, marginBottom: theme.space(3) },
  input: {
    minHeight: 48,
    borderRadius: 12,
    paddingHorizontal: theme.space(3.5),
    backgroundColor: theme.color.chip,
    fontFamily: theme.font.regular,
    fontSize: 16,
    color: theme.color.ink,
  },
  error: { fontFamily: theme.font.regular, fontSize: 13, color: theme.color.overFg, marginTop: theme.space(2) },
  actions: { marginTop: theme.space(4) },
});
