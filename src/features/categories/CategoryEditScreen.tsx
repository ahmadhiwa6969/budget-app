import { useRouter } from 'expo-router';
import React, { useEffect, useState } from 'react';
import { StyleSheet, Text, TextInput, View } from 'react-native';
import type { CategoryDeleted } from '../../data/categoryDeletion';
import type { Category, CategoryGroup } from '../../domain/types';
import { Button, Chip, KeyboardScrollView, KeyboardSpace } from '../../ui/components';
import { theme } from '../../ui/theme';
import { useServices } from '../data';
import { useAction } from '../shared/useAction';
import { targetLabel } from '../plan/targetLabel';
import { categoryBackText, categoryWords } from '../plan/undoWords';
import { useRows } from '../shared/useRows';
import { MAYBE_DONE, PARTLY_DONE, useUndoable } from '../undo/useUndoable';
import { ColorPicker } from './ColorPicker';
import { IconPicker } from './IconPicker';
import { ReplacementPicker } from './ReplacementPicker';
import { ScreenHeader } from './ScreenHeader';
import { TargetEditor } from './TargetEditor';

/** Edits one category, or creates one in `groupId` when `id` is 'new'. */
export function CategoryEditScreen({ id, groupId }: { id: string; groupId?: string }) {
  const categories = useRows<Category>('categories');
  const groups = useRows<CategoryGroup>('category_groups');
  const category = id === 'new' ? null : categories?.find((c) => c.id === id) ?? null;
  const router = useRouter();
  const undoable = useUndoable<CategoryDeleted>();
  const { settle } = undoable;
  const isGone = id !== 'new' && !!categories && !category;
  // Its sheet went with it, after a deletion that the server had not confirmed.
  useEffect(() => {
    if (isGone) settle();
  }, [isGone, settle]);
  if (!categories || !groups) return <View style={styles.root} />;
  if (id !== 'new' && !category)
    return (
      <View style={styles.root}>
        <ScreenHeader title="Category" onBack={() => router.back()} />
        <Text style={[styles.note, { paddingHorizontal: theme.space(4) }]}>This category no longer exists.</Text>
      </View>
    );
  // Remount when the loaded row changes identity so the form fields start from stored values once.
  return (
    <Form key={category?.id ?? 'new'} category={category} groupId={groupId} categories={categories} groups={groups} undoable={undoable} />
  );
}

function Form({
  category,
  groupId,
  categories,
  groups,
  undoable: { act, settle },
}: {
  category: Category | null;
  groupId?: string;
  categories: Category[];
  groups: CategoryGroup[];
  undoable: ReturnType<typeof useUndoable<CategoryDeleted>>;
}) {
  const router = useRouter();
  const services = useServices();
  const [name, setName] = useState(category?.name ?? '');
  const [group, setGroup] = useState(category?.groupId ?? groupId ?? '');
  const [icon, setIcon] = useState<string | null>(category?.icon ?? null);
  const [color, setColor] = useState<string | null>(category?.color ?? null);
  const [picker, setPicker] = useState<'delete' | 'merge' | null>(null);
  const { run, busy, error } = useAction();
  const [nameMissing, setNameMissing] = useState(false);

  const pickable = groups.filter((g) => !g.deleted && g.name !== 'System').sort((a, b) => a.sort - b.sort);

  const save = () => {
    const clean = name.trim();
    setNameMissing(clean === '');
    if (!clean) return;
    void run(async () => {
      if (category) await services.updateCategory(category.id, { name: clean, groupId: group, icon, color });
      else await services.createCategory({ groupId: group, name: clean, icon, color });
      router.back();
    });
  };

  /** Deletes the category, or merges it, which writes the same. */
  const remove = ({ id, name: was }: Category, action: 'delete' | 'merge', replacementId: string) =>
    act(action, async (earlier) => {
      const done = await services[action === 'delete' ? 'deleteCategory' : 'mergeCategories'](id, replacementId, earlier);
      const into = action === 'delete' ? null : (categories.find((c) => c.id === replacementId)?.name ?? '');
      return {
        done,
        unfinished: done.failed && (done.failed === 'unsure' ? MAYBE_DONE : PARTLY_DONE),
        offer: { words: categoryWords(was, into, done.failed), undo: async () => categoryBackText(was, (await services.undoCategoryDeletion(done.undo)).changed) },
      };
    });

  return (
    <KeyboardSpace style={styles.root}>
      <ScreenHeader title={category ? 'Edit category' : 'New category'} onBack={() => router.back()} />
      <KeyboardScrollView contentContainerStyle={styles.content}>
        <Text style={styles.label}>Name</Text>
        <TextInput
          accessibilityLabel="Category name"
          value={name}
          onChangeText={setName}
          placeholder="Category name"
          placeholderTextColor={theme.color.muted}
          style={styles.input}
        />
        {nameMissing ? <Text style={styles.error}>Name is required</Text> : null}

        <Text style={styles.label}>Group</Text>
        <View style={styles.wrap}>
          {pickable.map((g) => (
            <Chip key={g.id} label={g.name} selected={group === g.id} onPress={() => setGroup(g.id)} />
          ))}
        </View>

        <Text style={styles.label}>Icon</Text>
        <IconPicker value={icon} onChange={setIcon} />
        <Text style={styles.label}>Colour</Text>
        <ColorPicker value={color} onChange={setColor} />

        {error ? <Text style={styles.error}>{error}</Text> : null}
        <View style={styles.actions}>
          <Button label="Save category" disabled={busy} onPress={save} />
        </View>

        {category ? (
          <>
            <Text style={styles.label}>Target</Text>
            <Text style={styles.note}>{category.target ? targetLabel(category.target) : 'No target'}</Text>
            <TargetEditor
              key={JSON.stringify(category.target)}
              target={category.target}
              onSave={async (target) => void (await services.updateCategory(category.id, { target }))}
              onRemove={async () => void (await services.updateCategory(category.id, { target: null }))}
            />
            <View style={styles.actions}>
              <Button
                variant="chip"
                label={category.hidden ? 'Unhide category' : 'Hide category'}
                disabled={busy}
                onPress={() => void run(async () => void (await services.hideCategory(category.id, !category.hidden)))}
              />
              <Button variant="chip" label="Merge category" onPress={() => setPicker('merge')} />
              <Button variant="dark" label="Delete category" onPress={() => setPicker('delete')} />
            </View>
          </>
        ) : (
          <Text style={styles.note}>Save the category, then set a target.</Text>
        )}
      </KeyboardScrollView>

      {category && picker ? (
        <ReplacementPicker
          title={picker === 'delete' ? 'Move its transactions and assigned money to…' : 'Merge into…'}
          confirmLabel={picker === 'delete' ? 'Delete and move' : 'Merge'}
          source={category}
          categories={categories}
          groups={groups}
          onConfirm={async (replacementId) => {
            await remove(category, picker, replacementId);
            router.back();
          }}
          onClose={() => {
            settle();
            setPicker(null);
          }}
        />
      ) : null}
    </KeyboardSpace>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: theme.color.bg },
  content: { paddingHorizontal: theme.space(4), paddingBottom: theme.space(12) },
  label: {
    fontFamily: theme.font.semibold,
    fontSize: 12,
    letterSpacing: 0.72,
    color: theme.color.muted,
    textTransform: 'uppercase',
    marginTop: theme.space(5),
    marginBottom: theme.space(2),
  },
  input: {
    minHeight: 48,
    borderRadius: 12,
    paddingHorizontal: theme.space(3.5),
    backgroundColor: theme.color.surface,
    fontFamily: theme.font.regular,
    fontSize: 16,
    color: theme.color.ink,
  },
  wrap: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.space(2) },
  note: { fontFamily: theme.font.regular, fontSize: 14, color: theme.color.muted, marginBottom: theme.space(3) },
  error: { fontFamily: theme.font.regular, fontSize: 13, color: theme.color.overFg, marginTop: theme.space(2) },
  actions: { gap: theme.space(2), marginTop: theme.space(5) },
});
