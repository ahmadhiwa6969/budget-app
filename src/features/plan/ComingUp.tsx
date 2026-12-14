import { type Href, useRouter } from 'expo-router';
import React, { useMemo } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { today } from '../../data/serviceUtils';
import { formatMoney } from '../../domain/money';
import { shiftDays, upcoming, type UpcomingItem } from '../../domain/schedule';
import type { Account, Category, Payee, ScheduledTransaction } from '../../domain/types';
import { Button, CategoryBadge } from '../../ui/components';
import { theme } from '../../ui/theme';
import { moneyLabel } from '../accounts/balances';
import { useServices } from '../data';
import { useAction } from '../shared/useAction';
import { useRows } from '../shared/useRows';
import { dateLabel } from '../transactions/format';
import { categoryName } from '../transactions/useQuickAddDefaults';

/** How far ahead Coming up looks, in days. */
const WINDOW_DAYS = 30;

/** A schedule's display name: its name, else its payee's, else its category's, else "Scheduled". */
export function scheduleLabel(s: ScheduledTransaction, payees: Payee[], categories: Category[]): string {
  if (s.name) return s.name;
  const payee = s.payeeId ? payees.find((p) => p.id === s.payeeId) : undefined;
  if (payee) return payee.name;
  const category = s.categoryId ? categories.find((c) => c.id === s.categoryId) : undefined;
  if (category) return categoryName(category);
  return 'Scheduled';
}

/**
 * Plan's "Coming up": every scheduled occurrence in the next 30 days, soonest first. Hidden when
 * there are none. The fold state is the Plan's (`useFoldedGroups`, id `coming-up`), passed in so
 * the groups and this section share one saved set.
 */
export function ComingUp({ folded, onToggle }: { folded: boolean; onToggle: () => void }) {
  const schedules = useRows<ScheduledTransaction>('scheduled_transactions');
  const accounts = useRows<Account>('accounts');
  const categories = useRows<Category>('categories');
  const payees = useRows<Payee>('payees');
  const now = today();
  const items = useMemo(
    () => (schedules ? upcoming(schedules, now, shiftDays(now, WINDOW_DAYS)) : []),
    [schedules, now],
  );
  if (!schedules || !accounts || !categories || !payees || items.length === 0) return null;

  return (
    <View testID="coming-up" style={styles.root}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${folded ? 'Unfold' : 'Fold'} Coming up`}
        accessibilityState={{ expanded: !folded }}
        onPress={onToggle}
        style={styles.header}
      >
        <Text style={styles.headerText}>{folded ? '▸' : '▾'}</Text>
        <Text style={styles.headerText}>COMING UP</Text>
      </Pressable>
      {folded ? null : (
        <View style={styles.card}>
          {items.map((item, i) => (
            <UpcomingRow
              key={`${item.schedule.id}-${item.date}`}
              item={item}
              last={i === items.length - 1}
              accounts={accounts}
              categories={categories}
              payees={payees}
            />
          ))}
        </View>
      )}
    </View>
  );
}

function UpcomingRow({
  item,
  last,
  accounts,
  categories,
  payees,
}: {
  item: UpcomingItem;
  last: boolean;
  accounts: Account[];
  categories: Category[];
  payees: Payee[];
}) {
  const router = useRouter();
  const services = useServices();
  const { run, busy, error } = useAction();
  const s = item.schedule;
  const account = accounts.find((a) => a.id === s.accountId);
  const to = s.transferAccountId ? accounts.find((a) => a.id === s.transferAccountId) : undefined;
  const category = s.categoryId ? categories.find((c) => c.id === s.categoryId) : undefined;
  const label = scheduleLabel(s, payees, categories);
  const currency = account?.currency ?? 'IQD';
  // Bills read as what is due ("IQD 25,000"); income is marked "+" in the funded colour.
  const income = s.amount > 0 && !s.transferAccountId;
  const amount = income
    ? formatMoney(s.amount, currency, { withCode: currency === 'IQD', signDisplay: 'always' })
    : moneyLabel(Math.abs(s.amount), currency);
  const accountText = to ? `${account?.name ?? ''} → ${to.name}` : (account?.name ?? '');
  const when = dateLabel(item.date);

  return (
    <View testID={`upcoming-${s.id}-${item.date}`} style={[styles.row, !last && styles.rowLine]}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${label}, ${amount}, ${when}, ${accountText}`}
        onPress={() => router.push(`/schedule/${s.id}` as Href)}
        style={styles.main}
      >
        {category ? (
          <CategoryBadge icon={category.icon} color={category.color} size={32} name={category.name} />
        ) : null}
        <View style={styles.left}>
          <Text style={styles.date}>{when}</Text>
          <Text style={styles.title} numberOfLines={1}>
            {label}
          </Text>
          <Text style={styles.account} numberOfLines={1}>
            {accountText}
          </Text>
        </View>
        <Text style={[styles.amount, income && styles.income]}>{amount}</Text>
      </Pressable>
      {item.isNext ? (
        <View style={styles.actions}>
          <Button variant="chip" label="Enter now" disabled={busy} onPress={() => run(async () => void (await services.enterNow(s.id)))} />
          <Button variant="chip" label="Skip" disabled={busy} onPress={() => run(async () => void (await services.skipNext(s.id)))} />
        </View>
      ) : null}
      {error ? <Text style={styles.error}>{error}</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { marginTop: theme.space(3) },
  header: {
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space(1.5),
    paddingHorizontal: theme.space(5),
  },
  headerText: { fontFamily: theme.font.semibold, fontSize: 12, letterSpacing: 0.72, color: theme.color.muted },
  card: {
    marginHorizontal: theme.space(4),
    borderRadius: theme.radius.md,
    backgroundColor: theme.color.surface,
    overflow: 'hidden',
  },
  row: { paddingHorizontal: theme.space(3.5), paddingVertical: theme.space(2.5) },
  rowLine: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: theme.color.line },
  main: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: theme.space(3) },
  left: { flex: 1 },
  date: { fontFamily: theme.font.medium, fontSize: 12, color: theme.color.muted },
  title: { fontFamily: theme.font.medium, fontSize: 15, color: theme.color.ink },
  account: { fontFamily: theme.font.regular, fontSize: 12, color: theme.color.muted, marginTop: 2 },
  amount: { fontFamily: theme.font.semibold, fontSize: 15, color: theme.color.ink, fontVariant: ['tabular-nums'] },
  income: { color: theme.color.fundedFg },
  actions: { flexDirection: 'row', gap: theme.space(2), marginTop: theme.space(2) },
  error: { fontFamily: theme.font.regular, fontSize: 13, color: theme.color.overFg, marginTop: theme.space(1) },
});
