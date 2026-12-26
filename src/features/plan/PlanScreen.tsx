import Feather from '@expo/vector-icons/Feather';
import { type Href, useRouter } from 'expo-router';
import React, { useCallback, useMemo, useState, useSyncExternalStore } from 'react';
import { Pressable, SectionList, StyleSheet, Text, TextInput, View } from 'react-native';
import type { AssignedDone } from '../../data/assigned';
import { today } from '../../data/serviceUtils';
import { autoAssign, type AutoAssignStrategy } from '../../domain/autoAssign';
import { computeBudgetRow } from './rows';
import type { MonthView } from '../../domain/budget';
import { formatMoney } from '../../domain/money';
import { MONEY_OWED_GROUP } from '../../domain/starterCategories';
import { totalNeeded } from '../../domain/targets';
import type { Category, CategoryGroup } from '../../domain/types';
import { Chip, closeKeyboard, KeyboardSpace, MonthSwitcher, pillStatus, Tip } from '../../ui/components';
import { theme } from '../../ui/theme';
import { useBudget, useBudgetWithRows, useServices } from '../data';
import { RTA_TIP } from '../onboarding';
import { AssignSheet } from './AssignSheet';
import { AUTO_CHOICES, AutoAssignSheet } from './AutoAssignSheet';
import { BillSuggestions } from './BillSuggestions';
import { CategoryRow, type PlanRow } from './CategoryRow';
import { ComingUp } from './ComingUp';
import { MoveMoneySheet } from './MoveMoneySheet';
import { useShowCurrentMonth } from './planMonth';
import { useFoldedGroups } from './useFoldedGroups';
import { RtaBanner } from './RtaBanner';
import { targetLabel } from './targetLabel';
import { CapturedCard } from '../capture/CapturedCard';
import { WheresMyMoneySheet } from '../reports/WheresMyMoneySheet';
import { ReviewCard } from '../review/ReviewCard';
import { useRows } from '../shared/useRows';
import { UnfinishedCard } from '../transactions/UnfinishedPayment';
import { type UndoWords, undoRoom, watchUndo } from '../undo/undoOffer';
import { MAYBE_DONE, useUndoable } from '../undo/useUndoable';
import { assignedWords, autoWords, movedWords } from './undoWords';

type Filter = 'all' | 'under' | 'over';
type Sheet = { kind: 'assign' | 'move' | 'cover'; id: string } | { kind: 'auto' } | null;
type Section = {
  id: string;
  title: string;
  data: PlanRow[];
  first: boolean;
  folded: boolean;
  /** Σ available of the group's rows (Money owed: Σ owed); negative = overspent. */
  total: number;
  owedGroup: boolean;
};

/** Below the last row, for the Add button. */
const LIST_END = theme.space(24);

const prevMonth = (m: string) => {
  const idx = Number(m.slice(0, 4)) * 12 + Number(m.slice(5, 7)) - 2;
  return `${Math.floor(idx / 12)}-${String((idx % 12) + 1).padStart(2, '0')}`;
};

export function PlanScreen() {
  const router = useRouter();
  const services = useServices();
  const [month, setMonth] = useState(() => today().slice(0, 7));
  useShowCurrentMonth(useCallback(() => setMonth(today().slice(0, 7)), []));
  const [filter, setFilter] = useState<Filter>('all');
  const [searching, setSearching] = useState(false);
  const [query, setQuery] = useState('');
  const [sheet, setSheet] = useState<Sheet>(null);
  const [explain, setExplain] = useState(false);
  const { folded, toggle } = useFoldedGroups();
  const { act, settle } = useUndoable<AssignedDone>();
  const room = useSyncExternalStore(watchUndo, undoRoom, () => 0);

  const { view, transactions } = useBudgetWithRows(month);
  const prev = useBudget(prevMonth(month));
  const groups = useRows<CategoryGroup>('category_groups');
  const categories = useRows<Category>('categories');

  // Visible categories in display order: groups by sort, categories by sort; no hidden rows or the rta / fx_rate_change buckets.
  const ordered = useMemo(() => {
    if (!groups || !categories) return null;
    const out: { group: CategoryGroup; cats: Category[] }[] = [];
    for (const g of [...groups].sort((a, b) => a.sort - b.sort)) {
      if (g.hidden) continue;
      const cats = categories
        .filter((c) => c.groupId === g.id && !c.hidden && c.systemKey !== 'rta' && c.systemKey !== 'fx_rate_change')
        .sort((a, b) => a.sort - b.sort);
      out.push({ group: g, cats });
    }
    return out;
  }, [groups, categories]);

  const flat = useMemo(() => (ordered ?? []).flatMap((g) => g.cats), [ordered]);

  // "Money owed" people: lending is spending from cash and repayments are inflows to the same
  // category, so what they still owe is −Σ that category's activity over all months.
  const owedGroup = useMemo(() => groups?.find((g) => g.name === MONEY_OWED_GROUP)?.id ?? null, [groups]);

  const rows = useMemo(() => {
    const map = new Map<string, PlanRow>();
    if (!view || !ordered) return map;
    const groupNames = new Map(ordered.map(({ group }) => [group.id, group.name]));
    for (const c of flat) {
      const r = computeBudgetRow(view, c, month);
      const owed = c.groupId === owedGroup ? -(view.lifetimeActivity?.[c.id] ?? 0) : null;
      map.set(c.id, {
        id: c.id,
        name: c.name,
        available: r.available,
        needed: r.needed,
        progress: r.progress,
        subtitle: c.target ? targetLabel(c.target) : null,
        owed,
        icon: c.icon,
        color: c.color,
        groupName: groupNames.get(c.groupId) ?? null,
      });
    }
    return map;
  }, [view, flat, ordered, month, owedGroup]);

  if (!ordered) return <View style={styles.root} />;

  const all = [...rows.values()];
  const loaded = view !== null;
  // Money owed rows are never underfunded or overspent: lending is not overspending.
  const isUnder = (r: PlanRow) => r.owed === null && pillStatus(r.available, r.needed) === 'under';
  const isOver = (r: PlanRow) => r.owed === null && r.available < 0;
  const counts = { under: all.filter(isUnder).length, over: all.filter(isOver).length };
  const needle = query.trim().toLowerCase();
  const keep = (r: PlanRow) =>
    (filter === 'all' || (filter === 'under' ? isUnder(r) : isOver(r))) &&
    (needle === '' || r.name.toLowerCase().includes(needle));
  // Folding is ignored while a filter or search is active: every matching row shows.
  const narrowed = filter !== 'all' || needle !== '';
  const sections: Section[] = [];
  for (const { group, cats } of ordered) {
    const data = cats.flatMap((c) => rows.get(c.id) ?? []).filter(keep);
    if (data.length === 0) continue;
    const isOwed = group.id === owedGroup;
    const total = data.reduce((sum, r) => sum + (isOwed ? (r.owed ?? 0) : r.available), 0);
    const isFolded = !narrowed && folded.has(group.id);
    sections.push({
      id: group.id,
      title: group.name,
      data: isFolded ? [] : data,
      first: sections.length === 0,
      folded: isFolded,
      total,
      owedGroup: isOwed,
    });
  }

  const needed = view ? totalNeeded(view, flat, month) : 0;
  const sheetCategory = sheet && sheet.kind !== 'auto' ? flat.find((c) => c.id === sheet.id) : undefined;
  const cat = sheetCategory ? rows.get(sheetCategory.id)! : undefined;

  /** `about`: what `act` of useUndoable tells actions apart by. */
  const assign = (about: string, words: (isUnsure: boolean) => UndoWords, run: (earlier: AssignedDone | null) => Promise<AssignedDone | null>) =>
    act(about, async (earlier) => {
      const done = await run(earlier);
      return done && { done, unfinished: done.isUnsure ? MAYBE_DONE : null, offer: { words: words(done.isUnsure), undo: () => services.undoAssigned(done.undo) } };
    });
  const goToSheet = (next: Sheet) => {
    settle();
    setSheet(next);
  };
  const closeSheet = () => goToSheet(null);

  const goto = (href: string | { pathname: string; params?: Record<string, string> }) =>
    router.push(href as Href); // routes owned by later tasks are not in the typed route table yet

  return (
    <KeyboardSpace style={styles.root}>
      {/* Absolute children ignore padding: this keeps the Add button above the keyboard too. */}
      <View style={styles.root}>
        <View style={styles.header}>
          <MonthSwitcher month={month} onChange={setMonth} />
          <View style={styles.headerButtons}>
            <IconButton
              label="Search"
              icon="search"
              onPress={() => {
                if (searching) setQuery(''); // a closed search box must not keep filtering
                setSearching(!searching);
              }}
            />
            <IconButton label="Edit plan" icon="edit-2" onPress={() => goto('/categories')} />
          </View>
        </View>
        {searching ? (
          <TextInput
            accessibilityLabel="Search categories"
            value={query}
            onChangeText={setQuery}
            placeholder="Search categories"
            placeholderTextColor={theme.color.muted}
            autoFocus
            style={styles.search}
          />
        ) : null}
        <SectionList
          testID="plan-list"
          sections={sections}
          keyExtractor={(r) => r.id}
          stickySectionHeadersEnabled={false}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={[styles.listContent, room > 0 && { paddingBottom: LIST_END + room }]}
          ListHeaderComponent={
            <View>
              <UnfinishedCard />
              <ReviewCard />
              <CapturedCard transactions={transactions} />
              {view && view.needsCategory !== 0 ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Needs a category"
                  style={styles.needs}
                  onPress={() => goto({ pathname: '/(tabs)/accounts', params: { filter: 'needs-category' } })}
                >
                  <Text style={styles.needsLabel}>Needs a category</Text>
                  <Text style={styles.needsAmount}>{formatMoney(view.needsCategory, 'IQD')}</Text>
                </Pressable>
              ) : null}
              {view ? (
                <RtaBanner
                  readyToAssign={view.readyToAssign}
                  needed={needed}
                  onAssign={() => setSheet({ kind: 'auto' })}
                  onExplain={() => setExplain(true)}
                />
              ) : null}
              <View style={styles.tip}>
                <Tip {...RTA_TIP} />
              </View>
              <ComingUp folded={folded.has('coming-up')} onToggle={() => toggle('coming-up')} />
              <BillSuggestions transactions={transactions} />
              <View style={styles.chips}>
                <Chip label="All" selected={filter === 'all'} onPress={() => setFilter('all')} />
                <Chip label={`Underfunded ${counts.under}`} selected={filter === 'under'} onPress={() => setFilter('under')} />
                <Chip label={`Overspent ${counts.over}`} selected={filter === 'over'} onPress={() => setFilter('over')} />
              </View>
            </View>
          }
          ListEmptyComponent={
            loaded ? <Text style={styles.empty}>No categories match.</Text> : undefined
          }
          renderSectionHeader={({ section }) => (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`${section.folded ? 'Unfold' : 'Fold'} ${section.title}`}
              accessibilityState={{ expanded: !section.folded, disabled: narrowed }}
              disabled={narrowed}
              // Folding is ignored while narrowed, so a tap then must not save a fold the user can't see.
              onPress={() => {
                if (!narrowed) toggle(section.id);
              }}
              style={styles.groupHeader}
            >
              <View style={styles.groupLeft}>
                <Text style={styles.groupTitle}>{section.folded ? '▸' : '▾'}</Text>
                <Text style={styles.groupTitle}>{section.title.toUpperCase()}</Text>
              </View>
              {section.folded ? (
                <Text
                  style={[
                    styles.groupTotal,
                    // Money owed is never overspent: a negative total there means "you owe them".
                    section.owedGroup ? { color: theme.color.ink2 } : section.total < 0 ? { color: theme.color.overFg } : null,
                  ]}
                >
                  {formatMoney(section.total, 'IQD')}
                </Text>
              ) : section.first ? (
                <Text style={styles.groupTitle}>AVAILABLE</Text>
              ) : null}
            </Pressable>
          )}
          renderItem={({ item, index, section }) => (
            <CategoryRow
              row={item}
              first={index === 0}
              last={index === section.data.length - 1}
              onPress={() => {
                closeKeyboard(); // the search's: the sheet would open above it and drop when it closes
                setSheet({ kind: 'assign', id: item.id });
              }}
            />
          )}
        />
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Add transaction"
          style={styles.fab}
          onPress={() => goto('/add')}
        >
          <Feather name="plus" size={28} color={theme.color.onAccent} />
        </Pressable>
      </View>

      {explain ? <WheresMyMoneySheet month={month} onClose={() => setExplain(false)} /> : null}
      {view && sheet?.kind === 'auto' ? (
        <AutoSheet
          view={view}
          prev={prev}
          ordered={flat}
          // Other plans: the budget was read again, and shows what became of the time before.
          onApply={(adds, plans) => assign(plans, (isUnsure) => autoWords(adds, month, isUnsure), (earlier) => services.assignMany(month, adds, earlier))}
          onClose={closeSheet}
        />
      ) : null}
      {view && sheet?.kind === 'assign' && sheetCategory && cat ? (
        <AssignSheet
          category={{
            id: cat.id,
            name: cat.name,
            assigned: view.rows[cat.id]?.assigned ?? 0,
            available: cat.available,
            needed: sheetCategory.target ? cat.needed : null,
          }}
          onAssign={(amount) => assign('assign', (isUnsure) => assignedWords(amount, cat.name, month, isUnsure), (earlier) => services.assign(cat.id, month, amount, earlier))}
          onMove={() => goToSheet({ kind: 'move', id: cat.id })}
          onCover={() => goToSheet({ kind: 'cover', id: cat.id })}
          onClose={closeSheet}
        />
      ) : null}
      {(sheet?.kind === 'move' || sheet?.kind === 'cover') && cat ? (
        <MoveMoneySheet
          mode={sheet.kind}
          category={cat}
          options={all.filter((r) => r.id !== cat.id && (sheet.kind === 'move' || r.available > 0))}
          onMove={(from, to, amount) =>
            assign('move', (isUnsure) => movedWords(amount, rows.get(from)!.name, rows.get(to)!.name, month, isUnsure), (earlier) => services.moveMoney(from, to, month, amount, earlier))
          }
          onClose={closeSheet}
        />
      ) : null}
    </KeyboardSpace>
  );
}

function AutoSheet({
  view,
  prev,
  ordered,
  onApply,
  onClose,
}: {
  view: MonthView;
  prev: MonthView | null;
  ordered: Category[];
  onApply: (adds: Record<string, number>, plans: string) => Promise<void>;
  onClose: () => void;
}) {
  const plans = useMemo(() => {
    const out = {} as Record<AutoAssignStrategy, Record<string, number>>;
    for (const { strategy } of AUTO_CHOICES) out[strategy] = autoAssign(view, ordered, strategy, prev);
    return out;
  }, [view, prev, ordered]);
  return <AutoAssignSheet plans={plans} onApply={(adds) => onApply(adds, JSON.stringify(plans))} onClose={onClose} />;
}

function IconButton({ label, icon, onPress }: { label: string; icon: React.ComponentProps<typeof Feather>['name']; onPress: () => void }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} style={styles.iconButton} onPress={onPress}>
      <Feather name={icon} size={20} color={theme.color.ink2} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: theme.color.bg },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: theme.space(3),
    paddingTop: theme.space(5),
    paddingBottom: theme.space(3),
  },
  headerButtons: { flexDirection: 'row', gap: theme.space(2) },
  iconButton: {
    width: 44,
    height: 44,
    borderRadius: 12,
    backgroundColor: theme.color.surface,
    alignItems: 'center',
    justifyContent: 'center',
  },
  search: {
    minHeight: 44,
    marginHorizontal: theme.space(4),
    marginBottom: theme.space(2),
    paddingHorizontal: theme.space(3.5),
    borderRadius: 12,
    backgroundColor: theme.color.surface,
    fontFamily: theme.font.regular,
    fontSize: 15,
    color: theme.color.ink,
  },
  empty: {
    fontFamily: theme.font.regular,
    fontSize: 14,
    color: theme.color.muted,
    textAlign: 'center',
    paddingVertical: theme.space(8),
  },
  listContent: { paddingBottom: LIST_END },
  tip: { marginHorizontal: theme.space(4), marginTop: theme.space(3) },
  chips: { flexDirection: 'row', gap: theme.space(2), paddingHorizontal: theme.space(4), paddingTop: theme.space(3.5) },
  needs: {
    minHeight: 48,
    marginHorizontal: theme.space(4),
    marginTop: theme.space(3),
    paddingHorizontal: theme.space(3.5),
    borderRadius: theme.radius.md,
    backgroundColor: theme.color.underBg,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  needsLabel: { fontFamily: theme.font.semibold, fontSize: 15, color: theme.color.underFg },
  needsAmount: { fontFamily: theme.font.semibold, fontSize: 14, color: theme.color.underFg, fontVariant: ['tabular-nums'] },
  groupHeader: {
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: theme.space(5),
    paddingTop: theme.space(2),
    paddingBottom: theme.space(1.5),
  },
  groupLeft: { flexDirection: 'row', alignItems: 'center', gap: theme.space(1.5) },
  groupTotal: { fontFamily: theme.font.semibold, fontSize: 13, color: theme.color.ink, fontVariant: ['tabular-nums'] },
  groupTitle: { fontFamily: theme.font.semibold, fontSize: 12, letterSpacing: 0.72, color: theme.color.muted },
  fab: {
    position: 'absolute',
    right: theme.space(5),
    bottom: theme.space(5),
    width: 56,
    height: 56,
    borderRadius: 18,
    backgroundColor: theme.color.accent,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
