import Feather from '@expo/vector-icons/Feather';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { type LayoutRectangle, Pressable, ScrollView, StyleSheet, Text, TextInput, useWindowDimensions, View } from 'react-native';
import type { CurrencyCode } from '../../domain/currency';
import { formatMoney } from '../../domain/money';
import { Button, Chip, closeKeyboard, Keypad, Sheet, useSheetRoom } from '../../ui/components';
import { theme } from '../../ui/theme';
import { CategoryList, type CategoryListProps } from './CategoryPicker';
import { fitDigits, plainAmount } from './format';
import { checkSplits, EMPTY_PART, partAmount, splitCategories, type SplitDraft, splitEvenly, withRest } from './splits';
import { categoryName } from './useQuickAddDefaults';

type Props = Omit<CategoryListProps, 'onPick' | 'selectedId'> & {
  splits: SplitDraft[];
  onChange: (s: SplitDraft[]) => void;
  total: number;
  currency: CurrencyCode;
  /** Absent when the transaction must stay a split (editing an existing split). */
  onUnsplit?: () => void;
  onClose: () => void;
};

/** The parts of a payment, one of them chosen: the keypad, Rest and Note work on that one. */
export function SplitEditor({ splits, onChange, total, currency, onUnsplit, onClose, ...lists }: Props) {
  const [chosen, setChosen] = useState(() => Math.max(splits.findIndex((s) => partAmount(s, currency) === 0), 0));
  const [view, setView] = useState<'parts' | 'category' | 'note'>('parts');
  const part = splits[chosen];
  const set = (patch: Partial<SplitDraft>) => onChange(splits.map((s, i) => (i === chosen ? { ...s, ...patch } : s)));
  const back = () => {
    closeKeyboard();
    setView('parts');
  };
  return (
    <Sheet visible onClose={view === 'parts' ? onClose : back}>
      <View testID="split-editor">
        {view === 'category' ? (
          <CategoryList
            {...lists}
            selectedId={part.categoryId}
            onPick={(id) => {
              set({ categoryId: id });
              back();
            }}
          />
        ) : view === 'note' ? (
          <View style={styles.note}>
            <Text style={styles.title}>{`Note for part ${chosen + 1}`}</Text>
            <TextInput
              accessibilityLabel={`Note for part ${chosen + 1}`}
              value={part.note ?? ''}
              onChangeText={(text) => set({ note: text === '' ? null : text })}
              onSubmitEditing={back}
              placeholder="Optional"
              placeholderTextColor={theme.color.muted}
              autoFocus
              style={styles.noteInput}
            />
            <Button label="Done" onPress={back} />
          </View>
        ) : (
          <Parts
            splits={splits}
            onChange={onChange}
            total={total}
            currency={currency}
            categories={lists.categories}
            chosen={chosen}
            onChoose={setChosen}
            onCategory={(i) => {
              setChosen(i);
              setView('category');
            }}
            onNote={() => setView('note')}
            onUnsplit={onUnsplit}
            onClose={onClose}
          />
        )}
      </View>
    </Sheet>
  );
}

/** From this text size on, the title, Don't split and Done no longer fit on one line, nor do the state and the amount of Rest. */
const LARGE_TEXT = 1.3;
/** What three parts need with the keypad at its full size. */
const ROOMY = 560;
/** Of a list that has hardly any room, this much still shows. */
const LIST_MIN = 50;

function Parts({
  splits,
  onChange,
  total,
  currency,
  categories,
  chosen,
  onChoose,
  onCategory,
  onNote,
  onUnsplit,
  onClose,
}: Pick<Props, 'splits' | 'onChange' | 'total' | 'currency' | 'categories' | 'onUnsplit' | 'onClose'> & {
  chosen: number;
  onChoose: (i: number) => void;
  onCategory: (i: number) => void;
  onNote: () => void;
}) {
  const { fontScale } = useWindowDimensions();
  const room = useSheetRoom();
  // The list gets what the rest of the sheet leaves, so that the state, the keypad and Done never scroll away.
  const [around, setAround] = useState({ head: 52, foot: 304 });
  const listMax = Math.max(room - around.head - around.foot, LIST_MIN);
  const { list, row, reveal } = useChosenInView(chosen);

  const isCategory = splitCategories(categories);
  const { remaining, missing } = checkSplits(splits, total, currency, isCategory);
  const rest = withRest(splits, chosen, total, currency);
  const even = splitEvenly(total, splits.length, currency);
  const restLabel = `Rest · ${formatMoney(remaining, currency)}`;
  const isLarge = fontScale >= LARGE_TEXT;
  const setText = (text: string) => {
    onChange(splits.map((s, i) => (i === chosen ? { ...s, text } : s)));
    reveal();
  };
  const remove = (i: number) => {
    onChange(splits.filter((_, j) => j !== i));
    if (i < chosen || chosen === splits.length - 1) onChoose(chosen - 1);
  };
  const add = () => {
    onChange([...splits, EMPTY_PART]);
    onChoose(splits.length);
  };
  const digits = fitDigits(splits[chosen].text, currency);
  return (
    <>
      <View
        testID="split-head"
        style={styles.head}
        onLayout={(e) => {
          const { height } = e.nativeEvent.layout;
          setAround((a) => (a.head === height ? a : { ...a, head: height }));
        }}
      >
        <View style={styles.heading}>
          <Text accessibilityRole="header" style={styles.title}>
            Split
          </Text>
          <Text style={styles.total}>{`Total ${formatMoney(total, currency)}`}</Text>
        </View>
        {onUnsplit && !isLarge ? <Button variant="ghost" label="Don't split" onPress={onUnsplit} /> : null}
        <Button label="Done" onPress={onClose} />
      </View>
      <ScrollView {...list} testID="split-parts" style={{ maxHeight: listMax }} keyboardShouldPersistTaps="handled" nestedScrollEnabled>
        {splits.map((s, i) => {
          const category = s.categoryId !== null && isCategory(s.categoryId) ? categories.find((c) => c.id === s.categoryId) : undefined;
          const name = category ? categoryName(category) : null;
          const minor = partAmount(s, currency);
          const amount = minor === 0 ? null : plainAmount(minor, currency);
          const isChosen = i === chosen;
          const label = [`Part ${i + 1}`, name ?? 'no category', amount ?? 'no amount', ...(s.note ? [s.note] : [])].join(', ');
          return (
            <View key={i} onLayout={(e) => row(i, e.nativeEvent.layout)} style={[styles.row, i > 0 && styles.nextRow]}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`Part ${i + 1} category, ${name ?? 'none'}`}
                onPress={() => onCategory(i)}
                style={styles.category}
              >
                <Text style={[styles.categoryText, !name && styles.muted]} numberOfLines={1}>
                  {name ?? 'Choose category'}
                </Text>
                {s.note ? (
                  <Text style={styles.noteText} numberOfLines={1}>
                    {s.note}
                  </Text>
                ) : null}
              </Pressable>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={label}
                accessibilityState={{ selected: isChosen }}
                aria-pressed={isChosen}
                onPress={() => onChoose(i)}
                style={[styles.amount, isChosen && styles.chosen]}
              >
                <Text style={[styles.amountText, !amount && styles.muted]} numberOfLines={1} adjustsFontSizeToFit>
                  {amount ?? '0'}
                </Text>
              </Pressable>
              {splits.length > 2 ? (
                <Pressable accessibilityRole="button" accessibilityLabel={`Remove part ${i + 1}`} onPress={() => remove(i)} style={styles.remove}>
                  <Feather name="x" size={18} color={theme.color.muted} />
                </Pressable>
              ) : null}
            </View>
          );
        })}
      </ScrollView>
      <View
        testID="split-foot"
        onLayout={(e) => {
          const { height } = e.nativeEvent.layout;
          setAround((a) => (a.foot === height ? a : { ...a, foot: height }));
        }}
      >
        <View style={styles.stateRow}>
          <Text
            testID="split-state"
            accessibilityLiveRegion="polite"
            style={[styles.state, !missing && styles.complete, remaining < 0 && total > 0 && styles.tooMuch]}
          >
            {missing ?? 'All split'}
          </Text>
          {rest !== null ? (
            <Chip label={isLarge ? 'Rest' : restLabel} accessibilityLabel={restLabel} onPress={() => setText(rest)} />
          ) : null}
        </View>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" contentContainerStyle={styles.actions}>
          <Chip label="Add part" onPress={add} />
          <Chip label="Note" accessibilityLabel={`Note for part ${chosen + 1}`} onPress={onNote} />
          {even ? <Chip label="Split evenly" onPress={() => onChange(splits.map((s, i) => ({ ...s, text: even[i] })))} /> : null}
          {onUnsplit && isLarge ? <Chip label="Don't split" onPress={onUnsplit} /> : null}
        </ScrollView>
        <View testID="split-keypad">
          {/* A stored amount with a minus can't be typed on: the first key starts a new one. */}
          <Keypad value={digits.startsWith('-') ? '' : digits} currency={currency} onChange={setText} compact={room < ROOMY * fontScale} />
        </View>
      </View>
    </>
  );
}

/** Scrolls the list so that the chosen row shows: also one that was just added, or that the list opens with. `reveal`: when it changes. */
function useChosenInView(chosen: number) {
  const ref = useRef<React.ComponentRef<typeof ScrollView>>(null);
  const rows = useRef<LayoutRectangle[]>([]);
  const height = useRef(0);
  const offset = useRef(0);
  const reveal = useCallback(() => {
    const at = rows.current[chosen];
    if (!at || height.current === 0) return;
    const y = Math.max(Math.min(offset.current, at.y), at.y + at.height - height.current);
    if (Math.abs(y - offset.current) >= 1) ref.current?.scrollTo({ y, animated: false });
  }, [chosen]);
  useEffect(reveal, [reveal]);
  return {
    reveal,
    list: {
      ref,
      scrollEventThrottle: 16,
      onScroll: (e: { nativeEvent: { contentOffset: { y: number } } }) => (offset.current = e.nativeEvent.contentOffset.y),
      onLayout: (e: { nativeEvent: { layout: LayoutRectangle } }) => {
        height.current = e.nativeEvent.layout.height;
        reveal();
      },
    },
    row: (i: number, layout: LayoutRectangle) => {
      rows.current[i] = layout;
      if (i === chosen) reveal();
    },
  };
}

const styles = StyleSheet.create({
  head: { flexDirection: 'row', alignItems: 'center', gap: theme.space(1), paddingBottom: theme.space(1) },
  heading: { flex: 1, minWidth: 0 },
  title: { fontFamily: theme.font.semibold, fontSize: 18, color: theme.color.ink },
  total: { fontFamily: theme.font.regular, fontSize: 12, color: theme.color.muted, fontVariant: ['tabular-nums'] },
  row: { flexDirection: 'row', alignItems: 'center', gap: theme.space(1.5) },
  nextRow: { marginTop: theme.space(1.5) },
  category: {
    flex: 1,
    minWidth: 0,
    minHeight: 44,
    justifyContent: 'center',
    paddingHorizontal: theme.space(3),
    borderRadius: theme.radius.sm,
    backgroundColor: theme.color.chip,
  },
  categoryText: { fontFamily: theme.font.medium, fontSize: 14, color: theme.color.ink },
  noteText: { fontFamily: theme.font.regular, fontSize: 12, color: theme.color.muted },
  muted: { color: theme.color.muted },
  amount: {
    minWidth: 104,
    maxWidth: '50%',
    minHeight: 44,
    justifyContent: 'center',
    paddingHorizontal: theme.space(2.5),
    borderRadius: theme.radius.sm,
    borderWidth: 2,
    borderColor: theme.color.line,
  },
  chosen: { borderColor: theme.color.accent },
  amountText: {
    textAlign: 'right',
    fontFamily: theme.font.semibold,
    fontSize: 15,
    color: theme.color.ink,
    fontVariant: ['tabular-nums'],
  },
  remove: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  stateRow: { minHeight: 44, marginTop: theme.space(1), flexDirection: 'row', alignItems: 'center', gap: theme.space(2) },
  state: { flex: 1, fontFamily: theme.font.semibold, fontSize: 14, color: theme.color.ink, fontVariant: ['tabular-nums'] },
  complete: { color: theme.color.fundedFg },
  tooMuch: { color: theme.color.overFg },
  actions: { gap: theme.space(1.5), paddingTop: theme.space(1), paddingBottom: theme.space(1.5) },
  note: { gap: theme.space(2) },
  noteInput: {
    minHeight: 44,
    paddingHorizontal: theme.space(3),
    borderRadius: theme.radius.sm,
    backgroundColor: theme.color.chip,
    fontFamily: theme.font.regular,
    fontSize: 15,
    color: theme.color.ink,
  },
});
