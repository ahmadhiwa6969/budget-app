import Feather from '@expo/vector-icons/Feather';
import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { formatMoney } from '../../domain/money';
import type { Transaction } from '../../domain/types';
import { AmountText, CategoryBadge } from '../../ui/components';
import { theme } from '../../ui/theme';
import type { RegisterItem } from './balances';

const CLEARED_LABEL: Record<Transaction['cleared'], string> = {
  uncleared: 'Mark cleared',
  cleared: 'Mark uncleared',
  reconciled: 'Reconciled',
};

const nothing = () => {};

/** One register line: cleared indicator (tap to toggle) and the transaction (tap to edit). A long press starts choosing rows. */
export function RegisterRow({
  item,
  onToggleCleared,
  onPress,
  owed,
  hasPhoto,
  isChosen = null,
  onChoose,
}: {
  item: RegisterItem;
  onToggleCleared: () => void;
  onPress: () => void;
  /** Liability register: the running balance is a fact, shown in ink. */
  owed?: boolean;
  hasPhoto?: boolean;
  /** Null while no rows are being chosen. Otherwise a press anywhere on the row calls `onChoose`, and does nothing else. */
  isChosen?: boolean | null;
  /** Also a long press, which starts choosing. */
  onChoose: () => void;
}) {
  const isChoosing = isChosen !== null;
  const { tx, currency } = item;
  const amount = formatMoney(tx.amount, currency);
  const detail = item.running !== null ? `balance ${formatMoney(item.running, currency)}` : item.accountName;
  const subtitle = item.label !== item.title ? item.label : null;
  /** Entered by a schedule or from a payment app, and not yet looked at (approved by opening and saving it, or Approve). */
  const pending = tx.approved ? null : tx.scheduleId ? 'Scheduled' : tx.categorySource === 'captured' ? 'Captured' : null;
  return (
    <View testID={`tx-${tx.id}`} style={[styles.row, isChosen && styles.chosen]}>
      <Pressable
        // The lock only says something, but it isn't disabled: that would take the long press from it too.
        accessibilityRole={tx.cleared === 'reconciled' ? 'image' : 'button'}
        accessibilityLabel={isChoosing ? undefined : CLEARED_LABEL[tx.cleared]}
        accessibilityState={tx.cleared === 'reconciled' ? undefined : { checked: tx.cleared !== 'uncleared' }}
        // The rest of the row says whether it is chosen.
        accessible={!isChoosing}
        focusable={!isChoosing}
        aria-hidden={isChoosing}
        importantForAccessibility={isChoosing ? 'no-hide-descendants' : 'auto'}
        onPress={isChoosing ? onChoose : tx.cleared === 'reconciled' ? nothing : onToggleCleared}
        onLongPress={onChoose}
        style={styles.toggle}
      >
        {isChoosing ? (
          <View testID="mark" style={[styles.mark, isChosen && styles.dotCleared]}>
            {isChosen ? <Feather name="check" size={15} color={theme.color.onAccent} /> : null}
          </View>
        ) : tx.cleared === 'reconciled' ? (
          <Feather name="lock" size={14} color={theme.color.muted} />
        ) : (
          <View style={[styles.dot, tx.cleared === 'cleared' && styles.dotCleared]}>
            {tx.cleared === 'cleared' ? <Feather name="check" size={11} color={theme.color.onAccent} /> : null}
          </View>
        )}
      </Pressable>
      <Pressable
        accessibilityRole={isChoosing ? 'checkbox' : 'button'}
        aria-checked={isChosen ?? undefined} // a browser takes no accessibilityState
        accessibilityLabel={`${item.title}, ${amount}, ${detail}${tx.kind === 'split' && item.needsCategory ? `, ${item.label}` : ''}${hasPhoto ? ', has a photo' : ''}${pending ? `, ${pending}` : ''}`}
        onPress={isChoosing ? onChoose : onPress}
        onLongPress={onChoose}
        style={styles.body}
      >
        {item.category ? (
          <CategoryBadge icon={item.category.icon} color={item.category.color} size={32} name={item.category.name} />
        ) : null}
        <View style={styles.left}>
          <View style={styles.titleRow}>
            <Text style={styles.title} numberOfLines={1}>
              {item.title}
            </Text>
            {hasPhoto ? <Feather testID="photo-mark" name="paperclip" size={13} color={theme.color.muted} /> : null}
            {pending ? (
              <Text testID={`${pending.toLowerCase()}-tag`} style={styles.tag}>
                {pending}
              </Text>
            ) : null}
          </View>
          {subtitle ? (
            <Text style={[styles.subtitle, item.needsCategory && styles.needs]} numberOfLines={1}>
              {subtitle}
            </Text>
          ) : null}
          {item.running === null ? <Text style={styles.subtitle}>{item.accountName}</Text> : null}
        </View>
        <View style={styles.right}>
          <AmountText minor={tx.amount} currency={currency} size={15} />
          {item.running !== null ? (
            <AmountText
              minor={item.running}
              currency={currency}
              size={12}
              tone={owed ? 'ink' : 'auto'}
              style={styles.running}
            />
          ) : null}
        </View>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: theme.color.surface,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: theme.color.line,
    paddingLeft: theme.space(1),
  },
  chosen: { backgroundColor: theme.color.chip },
  toggle: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  dot: {
    width: 18,
    height: 18,
    borderRadius: 9,
    borderWidth: 1.5,
    borderColor: theme.color.muted,
    alignItems: 'center',
    justifyContent: 'center',
  },
  mark: { width: 22, height: 22, borderRadius: 6, borderWidth: 1.5, borderColor: theme.color.muted, alignItems: 'center', justifyContent: 'center' },
  dotCleared: { backgroundColor: theme.color.accent, borderColor: theme.color.accent },
  body: {
    flex: 1,
    minHeight: 56,
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space(3),
    paddingRight: theme.space(4),
    paddingVertical: theme.space(2.5),
  },
  left: { flex: 1 },
  right: { alignItems: 'flex-end' },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: theme.space(1.5) },
  title: { flexShrink: 1, fontFamily: theme.font.medium, fontSize: 15, color: theme.color.ink },
  tag: {
    fontFamily: theme.font.semibold,
    fontSize: 11,
    color: theme.color.underFg,
    backgroundColor: theme.color.underBg,
    borderRadius: 99,
    overflow: 'hidden',
    paddingHorizontal: theme.space(1.5),
    paddingVertical: 1,
  },
  subtitle: { fontFamily: theme.font.regular, fontSize: 12, color: theme.color.muted, marginTop: 2 },
  needs: { color: theme.color.underFg, fontFamily: theme.font.medium },
  running: { fontFamily: theme.font.regular, marginTop: 2 },
});
