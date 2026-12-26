import React, { useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import type { Category, CategoryGroup } from '../../domain/types';
import { Button, Sheet } from '../../ui/components';
import { theme } from '../../ui/theme';
import type { CategoryDeleted } from '../../data/categoryDeletion';
import { useAction } from '../shared/useAction';
import { type Outcome, useUnfinished } from '../undo/useUnfinished';

/** Picks the category that takes over a deleted or merged category's transactions and money. */
export function ReplacementPicker({
  title,
  confirmLabel,
  source,
  categories,
  groups,
  about,
  onConfirm,
  onDone,
  onClose,
}: {
  title: string;
  confirmLabel: string;
  source: Category;
  categories: Category[];
  groups: CategoryGroup[];
  /** What the owner reads when it failed after this was closed. */
  about: (replacementId: string) => string;
  /** `earlier`: what a first try did, when it stopped half way (web). */
  onConfirm: (replacementId: string, earlier: CategoryDeleted | null) => Promise<Outcome<CategoryDeleted>>;
  /** All is done, and the owner still waits for it here. */
  onDone: () => void;
  onClose: () => void;
}) {
  const [picked, setPicked] = useState<string | null>(null);
  const { run, busy, error } = useAction();
  const { act, isBegun } = useUnfinished<CategoryDeleted>();
  const isClosed = useRef(false);
  const close = () => {
    isClosed.current = true;
    onClose();
  };
  const confirm = (id: string) =>
    run(async () => {
      await act(about(id), (earlier) => onConfirm(id, earlier));
      if (!isClosed.current) onDone();
    }, onClose);
  const options = categories
    .filter((c) => c.id !== source.id && c.systemKey !== 'rta' && c.systemKey !== 'fx_rate_change')
    .sort((a, b) => a.sort - b.sort);
  const groupName = (id: string) => groups.find((g) => g.id === id)?.name ?? '';
  return (
    <Sheet visible onClose={close}>
      <Text style={styles.title}>{title}</Text>
      <ScrollView style={styles.list} keyboardShouldPersistTaps="handled" nestedScrollEnabled>
        {options.map((c) => {
          const selected = picked === c.id;
          return (
            <Pressable
              key={c.id}
              accessibilityRole="button"
              accessibilityLabel={c.name}
              // What is done went to the chosen one, and so does the rest.
              accessibilityState={{ selected, disabled: isBegun && !selected }}
              disabled={isBegun && !selected}
              style={[styles.row, selected && styles.rowSelected, isBegun && !selected && styles.off]}
              onPress={() => setPicked(c.id)}
            >
              <Text style={[styles.name, selected && styles.nameSelected]}>{c.name}</Text>
              <Text style={[styles.group, selected && styles.nameSelected]}>{groupName(c.groupId)}</Text>
            </Pressable>
          );
        })}
      </ScrollView>
      {error ? <Text style={styles.error}>{error}</Text> : null}
      <View style={styles.actions}>
        <Button
          label={confirmLabel}
          disabled={!picked || busy}
          onPress={() => picked && confirm(picked)}
        />
      </View>
    </Sheet>
  );
}

const styles = StyleSheet.create({
  title: { fontFamily: theme.font.semibold, fontSize: 18, color: theme.color.ink, marginBottom: theme.space(3) },
  list: { maxHeight: 320 },
  row: {
    minHeight: 48,
    borderRadius: 12,
    paddingHorizontal: theme.space(3.5),
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  off: { opacity: 0.5 },
  rowSelected: { backgroundColor: theme.color.ink },
  name: { fontFamily: theme.font.medium, fontSize: 15, color: theme.color.ink },
  group: { fontFamily: theme.font.regular, fontSize: 12, color: theme.color.muted },
  nameSelected: { color: theme.color.surface },
  error: { fontFamily: theme.font.regular, fontSize: 13, color: theme.color.overFg, marginTop: theme.space(2) },
  actions: { marginTop: theme.space(4) },
});
