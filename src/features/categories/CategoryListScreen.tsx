import { type Href, useRouter } from 'expo-router';
import React, { useState, useSyncExternalStore } from 'react';
import { Pressable, ScrollView, StyleSheet, Switch, Text, View } from 'react-native';
import { createTries, type Tries } from '../../data/unanswered';
import { FEES_GROUP, MONEY_OWED_GROUP, SYSTEM_GROUP } from '../../domain/starterCategories';
import type { Category, CategoryGroup } from '../../domain/types';
import { Button } from '../../ui/components';
import { switchColors } from '../../ui/switchColors';
import { theme } from '../../ui/theme';
import { useRepo, useServices } from '../data';
import { groupWords } from '../plan/undoWords';
import { useAction } from '../shared/useAction';
import { useRows } from '../shared/useRows';
import { LENT_PREFIX } from '../transactions/loan';
import { undoable, undoRoom, watchUndo, withUndo } from '../undo/undoOffer';
import { CategoryBadge } from '../../ui/components/CategoryBadge';
import { NameSheet } from './NameSheet';
import { ScreenHeader } from './ScreenHeader';
import { Tool } from './Tool';

/** `attempt`: the tries to save what this sheet adds. */
type Prompt = { kind: 'group'; attempt: Tries } | { kind: 'rename'; group: CategoryGroup } | { kind: 'person'; group: CategoryGroup; attempt: Tries } | null;

const LIST_END = theme.space(12);
const KEPT_GROUPS = [SYSTEM_GROUP, MONEY_OWED_GROUP, FEES_GROUP];

export function CategoryListScreen() {
  const router = useRouter();
  const services = useServices();
  const repo = useRepo();
  const groups = useRows<CategoryGroup>('category_groups');
  const categories = useRows<Category>('categories');
  const [showHidden, setShowHidden] = useState(false);
  const [prompt, setPrompt] = useState<Prompt>(null);
  const { run, error } = useAction();
  const room = useSyncExternalStore(watchUndo, undoRoom, () => 0);

  if (!groups || !categories) return <View style={styles.root} />;

  const goto = (href: object) => router.push(href as Href); // routes added by this task are not in the typed table yet
  const sortedGroups = [...groups].sort((a, b) => a.sort - b.sort);
  const visibleGroups = sortedGroups.filter((g) => g.name !== SYSTEM_GROUP && (showHidden || !g.hidden));
  const catsOf = (g: CategoryGroup) =>
    categories.filter((c) => c.groupId === g.id && !c.systemKey).sort((a, b) => a.sort - b.sort);
  const shown = (g: CategoryGroup) => catsOf(g).filter((c) => showHidden || !c.hidden);

  const deleteGroup = (g: CategoryGroup) =>
    withUndo([], () =>
      undoable(() => services.deleteGroup(g.id), (deleted, isUnsure) => ({ words: groupWords(g.name, isUnsure), undo: () => services.undoGroupDeletion(deleted) })),
    );
  const moveGroup = (g: CategoryGroup, delta: -1 | 1) => {
    const vis = visibleGroups.map((x) => x.id);
    const neighbour = vis[vis.indexOf(g.id) + delta];
    if (!neighbour) return;
    // step past the displayed neighbour even when hidden / system groups sit between them
    const order = sortedGroups.map((x) => x.id);
    order.splice(order.indexOf(g.id), 1);
    order.splice(order.indexOf(neighbour) + (delta === 1 ? 1 : 0), 0, g.id);
    void run(() => services.reorder('category_groups', order));
  };
  const moveCategory = (g: CategoryGroup, c: Category, delta: -1 | 1) => {
    const vis = shown(g).map((x) => x.id);
    const neighbour = vis[vis.indexOf(c.id) + delta];
    if (!neighbour) return;
    const order = sortedCats(g).map((x) => x.id);
    order.splice(order.indexOf(c.id), 1);
    order.splice(order.indexOf(neighbour) + (delta === 1 ? 1 : 0), 0, c.id);
    void run(() => services.reorder('categories', order));
  };
  // every live category of the group (system ones included) so a reorder keeps their relative place
  const sortedCats = (g: CategoryGroup) => categories.filter((c) => c.groupId === g.id).sort((a, b) => a.sort - b.sort);

  const submit = async (name: string) => {
    if (prompt?.kind === 'group') await prompt.attempt(() => services.createGroup(name));
    else if (prompt?.kind === 'rename') await services.updateGroup(prompt.group.id, { name });
    else if (prompt?.kind === 'person') await prompt.attempt(() => services.createCategory({ groupId: prompt.group.id, name: `${LENT_PREFIX}${name}` }));
  };

  return (
    <View style={styles.root}>
      <ScreenHeader title="Categories" onBack={() => router.back()} />
      <ScrollView contentContainerStyle={[styles.content, room > 0 && { paddingBottom: LIST_END + room }]}>
        <View style={styles.toggle}>
          <Text style={styles.toggleLabel}>Show hidden</Text>
          <Switch accessibilityLabel="Show hidden" value={showHidden} onValueChange={setShowHidden} {...switchColors()} />
        </View>
        {error ? <Text style={styles.error}>{error}</Text> : null}

        {visibleGroups.map((g, gi) => {
          const cats = shown(g);
          const person = g.name === MONEY_OWED_GROUP;
          const empty = catsOf(g).length === 0 && !KEPT_GROUPS.includes(g.name);
          return (
            <View key={g.id} style={[styles.group, g.hidden && styles.dim]}>
              <View style={styles.groupHeader}>
                <Text style={styles.groupTitle}>{g.name}</Text>
                <View style={styles.tools}>
                  <Tool icon="chevron-up" label={`Move group ${g.name} up`} disabled={gi === 0} onPress={() => moveGroup(g, -1)} />
                  <Tool icon="chevron-down" label={`Move group ${g.name} down`} disabled={gi === visibleGroups.length - 1} onPress={() => moveGroup(g, 1)} />
                  <Tool icon="edit-2" label={`Rename group ${g.name}`} onPress={() => setPrompt({ kind: 'rename', group: g })} />
                  <Tool
                    icon={g.hidden ? 'eye' : 'eye-off'}
                    label={`${g.hidden ? 'Unhide' : 'Hide'} group ${g.name}`}
                    onPress={() => void run(async () => void (await services.updateGroup(g.id, { hidden: !g.hidden })))}
                  />
                  {empty ? (
                    <Tool icon="trash-2" label={`Delete group ${g.name}`} onPress={() => void run(() => deleteGroup(g))} />
                  ) : null}
                </View>
              </View>
              {cats.map((c, ci) => (
                <View key={c.id} style={[styles.row, c.hidden && styles.dim]}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`Edit ${c.name}`}
                    style={styles.rowMain}
                    onPress={() => goto({ pathname: '/category/[id]', params: { id: c.id } })}
                  >
                    <CategoryBadge icon={c.icon} color={c.color} size={32} name={c.name} groupName={g.name} />
                    <Text style={styles.rowTitle}>{c.name}</Text>
                  </Pressable>
                  <Tool icon="chevron-up" label={`Move ${c.name} up`} disabled={ci === 0} onPress={() => moveCategory(g, c, -1)} />
                  <Tool icon="chevron-down" label={`Move ${c.name} down`} disabled={ci === cats.length - 1} onPress={() => moveCategory(g, c, 1)} />
                </View>
              ))}
              <View style={styles.add}>
                {person ? (
                  <Button variant="chip" label="Add person" onPress={() => setPrompt({ kind: 'person', group: g, attempt: createTries(repo) })} />
                ) : (
                  <Button
                    variant="chip"
                    label={`Add category to ${g.name}`}
                    onPress={() => goto({ pathname: '/category/[id]', params: { id: 'new', groupId: g.id } })}
                  />
                )}
              </View>
            </View>
          );
        })}
        <View style={styles.add}>
          <Button label="New group" onPress={() => setPrompt({ kind: 'group', attempt: createTries(repo) })} />
        </View>
      </ScrollView>

      {prompt ? (
        <NameSheet
          title={prompt.kind === 'group' ? 'New group' : prompt.kind === 'rename' ? 'Rename group' : 'Add person'}
          initial={prompt.kind === 'rename' ? prompt.group.name : ''}
          placeholder={prompt.kind === 'person' ? 'Their name' : 'Group name'}
          onSubmit={submit}
          onClose={() => setPrompt(null)}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: theme.color.bg },
  content: { paddingBottom: LIST_END },
  toggle: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: theme.space(5), minHeight: 48 },
  toggleLabel: { fontFamily: theme.font.medium, fontSize: 15, color: theme.color.ink2 },
  error: { fontFamily: theme.font.regular, fontSize: 13, color: theme.color.overFg, paddingHorizontal: theme.space(5), paddingBottom: theme.space(2) },
  group: { marginTop: theme.space(3) },
  dim: { opacity: 0.55 },
  groupHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingLeft: theme.space(5), paddingRight: theme.space(2) },
  groupTitle: { fontFamily: theme.font.semibold, fontSize: 13, color: theme.color.muted, flexShrink: 1 },
  tools: { flexDirection: 'row' },
  row: {
    minHeight: 56,
    flexDirection: 'row',
    alignItems: 'center',
    paddingLeft: theme.space(4),
    paddingRight: theme.space(2),
    backgroundColor: theme.color.surface,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: theme.color.line,
  },
  rowMain: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: theme.space(3), minHeight: 56 },
  rowTitle: { fontFamily: theme.font.medium, fontSize: 15, color: theme.color.ink },
  add: { paddingHorizontal: theme.space(4), paddingTop: theme.space(2) },
});
