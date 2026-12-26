import React, { useState } from 'react';
import { Pressable, StyleSheet, Switch, Text, useWindowDimensions, View } from 'react-native';
import type { CurrencyCode } from '../../domain/currency';
import { keypadToMinor } from '../../domain/keypad';
import { formatMoney } from '../../domain/money';
import { Button, Chip, closeKeyboard, Keypad, LineInput, useKeypadTarget, useScreenKeyboard } from '../../ui/components';
import { switchColors } from '../../ui/switchColors';
import { theme } from '../../ui/theme';
import { plainAmount } from './format';

export type Mode = 'expense' | 'income' | 'transfer';
/** The Add screen's tabs: Loan is for new entries only (its rows are edited as an expense, income or transfer). */
export type AddMode = Mode | 'loan';
const MODES: { mode: AddMode; label: string }[] = [
  { mode: 'expense', label: 'Expense' },
  { mode: 'income', label: 'Income' },
  { mode: 'transfer', label: 'Transfer' },
  { mode: 'loan', label: 'Loan' },
];

export function ModeTabs({ mode, allowed, onChange }: { mode: AddMode; allowed: AddMode[]; onChange: (m: AddMode) => void }) {
  return (
    <View accessibilityRole="tablist" style={styles.tabs}>
      {MODES.filter((m) => allowed.includes(m.mode)).map((m) => {
        const selected = m.mode === mode;
        return (
          <Pressable
            key={m.mode}
            accessibilityRole="tab"
            accessibilityLabel={m.label}
            accessibilityState={{ selected }}
            onPress={() => onChange(m.mode)}
            style={[styles.tab, selected && styles.tabSelected]}
          >
            {/* Four words side by side: large text grows only as far as they fit, all to the same size. */}
            <Text numberOfLines={1} adjustsFontSizeToFit maxFontSizeMultiplier={1.2} style={[styles.tabText, selected && styles.tabTextSelected]}>
              {m.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const AMOUNT_SIZE = 44;
/** Of the font's size, a little more than what Inter Bold takes with figures of one width. */
const FIGURE = 0.66;
const SEPARATOR = 0.28;
/** The height of the row at that size. */
const AMOUNT_ROW = 66;
/** Beside the amount: the gap, and the currency in its frame. */
const AMOUNT_GAP = 10;
const CURRENCY_FRAME = 26;
const CURRENCY_TEXT = 28;

/** The size at which the whole amount stands on one line in `room`. */
function amountSize(text: string, room: number, fontScale: number): number {
  const ems = [...text].reduce((n, c) => n + (c >= '0' && c <= '9' ? FIGURE : SEPARATOR), 0);
  return Math.min(AMOUNT_SIZE, Math.floor(room / ems / fontScale));
}

/** Big amount with the account's currency (display only) and the optional Name / note. */
export function AmountHeader({
  digits,
  currency,
  name,
  onName,
  onPress,
  active,
}: {
  digits: string;
  currency: CurrencyCode;
  /** The name / note below it; left out: only the amount. */
  name?: string;
  onName?: (s: string) => void;
  /** Transfer mode: tapping the amount makes it the keypad's target. */
  onPress?: () => void;
  active?: boolean;
}) {
  const { lift } = useScreenKeyboard();
  const target = useKeypadTarget(!onPress || !!active);
  // While typing, a tap always brings the keypad back.
  const press = onPress ?? (lift > 0 ? closeKeyboard : undefined);
  const window = useWindowDimensions();
  // Until they are laid out, as they are on a phone.
  const [rowWidth, setRowWidth] = useState(window.width - 2 * theme.space(4));
  const [currencyWidth, setCurrencyWidth] = useState(CURRENCY_FRAME + CURRENCY_TEXT * window.fontScale);
  const text = plainAmount(keypadToMinor(digits, currency), currency);
  const fontSize = amountSize(text, rowWidth - AMOUNT_GAP - currencyWidth, window.fontScale);
  return (
    <View>
      <Pressable
        ref={target}
        testID="amount-row"
        accessibilityRole={press ? 'button' : undefined}
        accessibilityLabel={press ? 'Amount' : undefined}
        disabled={!press}
        onPress={press}
        onLayout={(e) => setRowWidth(e.nativeEvent.layout.width)}
        // As high as with the largest text, so that the form below stays where it is.
        style={[styles.amountRow, { minHeight: AMOUNT_ROW * window.fontScale }, active && styles.activeField]}
      >
        <Text testID="amount" style={[styles.amount, { fontSize }]}>
          {text}
        </Text>
        <View testID="currency-frame" onLayout={(e) => setCurrencyWidth(e.nativeEvent.layout.width)} style={styles.currency}>
          <Text testID="currency" style={styles.currencyText}>
            {currency}
          </Text>
        </View>
      </Pressable>
      {onName ? (
        <LineInput
          accessibilityLabel="Name / note"
          value={name}
          onChangeText={onName}
          placeholder="Name / note (optional)"
          placeholderTextColor={theme.color.muted}
          style={styles.name}
        />
      ) : null}
    </View>
  );
}

export function Card({ children }: { children: React.ReactNode }) {
  return <View style={styles.card}>{children}</View>;
}

/** A label/value row of the details card. The accessible name is "Label, value" (and the warning). */
export function FormRow({
  label,
  value,
  extra,
  sub,
  warning,
  onPress,
  active,
  isAlone,
}: {
  label: string;
  value: string;
  /** Rendered after the value (e.g. "· 182,500 left"). */
  extra?: React.ReactNode;
  sub?: string;
  /** Below both, over the whole width: why it can't be saved like this. */
  warning?: string | null;
  onPress?: () => void;
  /** The keypad writes to this row. */
  active?: boolean;
  /** Nothing below it in its card: no line. */
  isAlone?: boolean;
}) {
  const target = useKeypadTarget(!!active);
  return (
    <Pressable
      ref={target}
      accessibilityRole={onPress ? 'button' : undefined}
      accessibilityLabel={`${label}, ${value}${warning ? `, ${warning}` : ''}`}
      disabled={!onPress}
      onPress={onPress}
      style={[styles.row, warning ? styles.warned : undefined, active && styles.activeField, isAlone && styles.alone]}
    >
      <View>
        <Text style={styles.rowLabel}>{label}</Text>
        {sub ? <Text style={styles.rowSub}>{sub}</Text> : null}
      </View>
      <Text style={styles.rowValue} numberOfLines={1}>
        {value}
        {extra}
      </Text>
      {warning ? <Text style={[styles.rowSub, styles.warning]}>{warning}</Text> : null}
    </Pressable>
  );
}

/** The name of a favourite. `field`: from useReveal, when more than this row should stay in view while typing. */
export function NameRow({
  value,
  onChange,
  field,
}: {
  value: string;
  onChange: (s: string) => void;
  field?: Pick<React.ComponentProps<typeof LineInput>, 'onFocus' | 'onBlur'>;
}) {
  return (
    <View style={styles.nameRow}>
      <Text style={styles.switchLabel}>Name</Text>
      <LineInput
        accessibilityLabel="Name"
        value={value}
        onChangeText={onChange}
        placeholder="Required"
        placeholderTextColor={theme.color.muted}
        {...field}
        style={styles.nameInput}
      />
    </View>
  );
}

/** A switch with its label, below the details card. */
export function SwitchRow({ label, value, onChange }: { label: string; value: boolean; onChange: (on: boolean) => void }) {
  return (
    <View style={styles.switchRow}>
      <Text style={styles.switchLabel}>{label}</Text>
      <Switch
        accessibilityLabel={label}
        value={value}
        onValueChange={onChange}
        {...switchColors({ thumb: true, trackOn: true, trackOff: true })}
      />
    </View>
  );
}

/** "· 182,500 left" (IQD available this month), red when overspent. */
export function LeftText({ available }: { available: number | undefined }) {
  if (available === undefined) return null;
  return (
    <Text style={[styles.left, { color: available < 0 ? theme.color.overFg : theme.color.fundedFg }]}>
      {` · ${formatMoney(available, 'IQD')} left`}
    </Text>
  );
}

/** Save stays visible above the keypad, and above the phone's keyboard, which takes the keypad's place while typing. */
export function SaveBar({
  label,
  disabled,
  onSave,
  error,
  note,
  digits,
  currency,
  onDigits,
  isShort,
}: {
  label: string;
  disabled: boolean;
  onSave: () => void;
  error: string | null;
  /** What it is waiting for. */
  note?: string | null;
  digits: string;
  currency: CurrencyCode;
  /** Left out: no number to type, so no keypad. */
  onDigits?: (d: string) => void;
  /** Lower keys, for a small screen. */
  isShort?: boolean;
}) {
  const { lift } = useScreenKeyboard();
  return (
    <View style={styles.bar}>
      {error ? <Text style={styles.error}>{error}</Text> : null}
      {note ? (
        <Text accessibilityLiveRegion="polite" style={formStyles.caption}>
          {note}
        </Text>
      ) : null}
      <Button label={label} disabled={disabled} onPress={onSave} />
      {lift > 0 || !onDigits ? null : (
        <View testID="keypad">
          <Keypad value={digits} currency={currency} onChange={onDigits} compact={isShort} />
        </View>
      )}
    </View>
  );
}

/** Above the fields of a form while what is available in each category can't be read. The form works without it. */
export function BudgetNotice({ read }: { read: { error: Error | null; retry(): void } }) {
  if (!read.error) return null;
  return (
    <View style={formStyles.chipRow}>
      <Text accessibilityLiveRegion="polite" style={formStyles.caption}>
        Couldn't load your budget. Check your connection.
      </Text>
      <Chip label="Try again" onPress={read.retry} />
    </View>
  );
}

export const formStyles = StyleSheet.create({
  chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.space(1.5), alignItems: 'center' },
  caption: { fontFamily: theme.font.regular, fontSize: 12, color: theme.color.muted },
  section: { gap: theme.space(3), paddingHorizontal: theme.space(4), paddingBottom: theme.space(3) },
});

const styles = StyleSheet.create({
  tabs: {
    flexDirection: 'row',
    backgroundColor: theme.color.chip,
    borderRadius: 12,
    padding: theme.space(1),
    gap: theme.space(1),
    marginHorizontal: theme.space(4),
  },
  tab: { flex: 1, minHeight: 44, borderRadius: 9, alignItems: 'center', justifyContent: 'center' },
  tabSelected: { backgroundColor: theme.color.ink },
  // Centred: Android leaves text that it made smaller at the left of its place.
  tabText: { fontFamily: theme.font.medium, fontSize: 14, color: theme.color.ink2, textAlign: 'center' },
  tabTextSelected: { fontFamily: theme.font.semibold, color: theme.color.surface },
  amountRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: AMOUNT_GAP,
    paddingVertical: theme.space(1.5),
    borderRadius: theme.radius.md,
  },
  amount: { fontFamily: theme.font.bold, color: theme.color.ink, fontVariant: ['tabular-nums'] },
  currency: {
    minHeight: 32,
    borderWidth: 1,
    borderColor: theme.color.line,
    borderRadius: 99,
    paddingHorizontal: theme.space(3),
    justifyContent: 'center',
    backgroundColor: theme.color.surface,
  },
  currencyText: { fontFamily: theme.font.semibold, fontSize: 13, color: theme.color.ink2 },
  name: {
    minHeight: 44,
    textAlign: 'center',
    fontFamily: theme.font.regular,
    fontSize: 15,
    color: theme.color.ink,
  },
  card: { borderWidth: 1, borderColor: theme.color.line, borderRadius: theme.radius.md, backgroundColor: theme.color.surface },
  alone: { borderBottomWidth: 0 },
  row: {
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: theme.space(3),
    paddingHorizontal: theme.space(3.5),
    paddingVertical: theme.space(2.5),
    borderBottomWidth: 1,
    borderBottomColor: theme.color.line,
  },
  rowLabel: { fontFamily: theme.font.regular, fontSize: 14, color: theme.color.muted },
  rowSub: { fontFamily: theme.font.regular, fontSize: 12, color: theme.color.muted, marginTop: 2 },
  rowValue: { flexShrink: 1, fontFamily: theme.font.semibold, fontSize: 14, color: theme.color.ink, textAlign: 'right' },
  warned: { flexWrap: 'wrap', rowGap: 0 },
  warning: { width: '100%', color: theme.color.overFg },
  left: { fontFamily: theme.font.regular, fontVariant: ['tabular-nums'] },
  switchRow: { minHeight: 44, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  switchLabel: { fontFamily: theme.font.medium, fontSize: 14, color: theme.color.ink2 },
  nameRow: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: theme.space(3) },
  // As the payee's: minWidth keeps large text on the screen on the web.
  nameInput: {
    flex: 1,
    minWidth: 0,
    minHeight: 44,
    textAlign: 'right',
    fontFamily: theme.font.semibold,
    fontSize: 14,
    color: theme.color.ink,
  },
  activeField: { backgroundColor: theme.color.chip },
  bar: {
    gap: theme.space(2),
    paddingHorizontal: theme.space(4),
    paddingTop: theme.space(2),
    paddingBottom: theme.space(4),
    backgroundColor: theme.color.surface,
    borderTopWidth: 1,
    borderTopColor: theme.color.line,
  },
  error: { fontFamily: theme.font.regular, fontSize: 13, color: theme.color.overFg },
});
