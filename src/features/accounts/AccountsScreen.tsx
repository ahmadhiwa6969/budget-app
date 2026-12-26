import Feather from '@expo/vector-icons/Feather';
import { type Href, useRouter } from 'expo-router';
import React, { useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { MONTH_RE } from '../../data/serviceUtils';
import { createTries, type Tries } from '../../data/unanswered';
import { moneyOnHand } from '../../domain/balances';
import { formatMoney } from '../../domain/money';
import type { Account } from '../../domain/types';
import { Button } from '../../ui/components';
import { theme } from '../../ui/theme';
import { useRepo, useServices } from '../data';
import { searchHref } from '../search/SearchScreen';
import { AccountRow } from './AccountRow';
import { AddAccountSheet } from './AddAccountSheet';
import { accountTotals, iqdValue, isLiability } from './balances';
import { NeedsCategoryScreen } from './NeedsCategoryScreen';
import { useLedger } from './useLedger';

/** The Accounts tab; `filter="needs-category"` (from the Plan) shows the uncategorised rows instead, of one `month` when given. */
export function AccountsScreen({ filter, month }: { filter?: string; month?: string }) {
  return filter === 'needs-category' ? <NeedsCategoryScreen month={month && MONTH_RE.test(month) ? month : undefined} /> : <AccountList />;
}

function AccountList() {
  const router = useRouter();
  const services = useServices();
  const repo = useRepo();
  const ledger = useLedger();
  const [showClosed, setShowClosed] = useState(false);
  /** The tries to save the account of the sheet that is open. */
  const [adding, setAdding] = useState<Tries | null>(null);

  const model = useMemo(() => {
    if (!ledger) return null;
    const totals = accountTotals(ledger.transactions);
    const rows = [...ledger.accounts]
      .sort((a, b) => a.sort - b.sort || (a.id < b.id ? -1 : 1))
      .map((account) => {
        const balance = totals.get(account.id)?.balance ?? 0;
        return { account, balance, iqd: iqdValue(balance, account.currency, ledger.rates) };
      });
    const sum = (list: typeof rows) => list.reduce((s, r) => s + (r.iqd ?? 0), 0);
    const budget = rows.filter((r) => !isLiability(r.account));
    const owed = rows.filter((r) => isLiability(r.account));
    return {
      ...moneyOnHand(ledger.accounts, totals, ledger.rates),
      owedTotal: -sum(owed),
      open: budget.filter((r) => !r.account.closed),
      owed: owed.filter((r) => !r.account.closed),
      closed: rows.filter((r) => r.account.closed),
    };
  }, [ledger]);

  if (!model) return <View style={styles.root} />;
  const open = (a: Account) => router.push({ pathname: '/accounts/[id]', params: { id: a.id } } as unknown as Href);
  const list = (rows: typeof model.open) =>
    rows.map((r, i) => (
      <AccountRow key={r.account.id} {...r} last={i === rows.length - 1} onPress={() => open(r.account)} />
    ));

  return (
    <View style={styles.root}>
      <ScrollView contentContainerStyle={styles.content}>
        <View style={styles.titleRow}>
          <Text accessibilityRole="header" style={styles.screenTitle}>
            Accounts
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Search transactions"
            style={styles.iconButton}
            onPress={() => router.push(searchHref({}))}
          >
            <Feather name="search" size={22} color={theme.color.ink2} />
          </Pressable>
        </View>
        <View testID="accounts-total" style={styles.totalCard}>
          <Text style={styles.totalLabel}>Total</Text>
          <Text style={styles.totalValue}>{formatMoney(model.total, 'IQD', { withCode: true })}</Text>
          {model.missingRate ? <Text style={styles.totalNote}>Some foreign balances have no exchange rate.</Text> : null}
        </View>

        <View testID="budget-accounts">
          {model.open.length > 0 ? <View style={styles.card}>{list(model.open)}</View> : null}
        </View>

        {model.owed.length > 0 ? (
          <View testID="iowe-section">
            <View style={styles.sectionHeader}>
              <Text accessibilityRole="header" style={styles.sectionTitle}>
                I owe
              </Text>
              <Text style={styles.sectionTotal}>{formatMoney(model.owedTotal, 'IQD', { withCode: true })}</Text>
            </View>
            <View style={styles.card}>{list(model.owed)}</View>
          </View>
        ) : null}

        {model.closed.length > 0 ? (
          <View>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Closed (${model.closed.length})`}
              accessibilityState={{ expanded: showClosed }}
              style={styles.closedToggle}
              onPress={() => setShowClosed(!showClosed)}
            >
              <Text style={styles.sectionTitle}>Closed ({model.closed.length})</Text>
            </Pressable>
            {showClosed ? <View style={styles.card}>{list(model.closed)}</View> : null}
          </View>
        ) : null}

        <View style={styles.add}>
          <Button variant="chip" label="Add account" onPress={() => setAdding(() => createTries(repo))} />
        </View>
      </ScrollView>
      {adding ? (
        <AddAccountSheet onCreate={(input) => adding(() => services.createAccount(input))} onClose={() => setAdding(null)} />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: theme.color.bg },
  content: { paddingHorizontal: theme.space(4), paddingTop: theme.space(5), paddingBottom: theme.space(10) },
  titleRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: theme.space(2) },
  screenTitle: { fontFamily: theme.font.semibold, fontSize: 20, color: theme.color.ink },
  iconButton: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  totalCard: {
    paddingHorizontal: theme.space(4.5),
    paddingVertical: theme.space(4),
    borderRadius: 16,
    backgroundColor: theme.color.hero,
    marginBottom: theme.space(3),
  },
  totalLabel: { fontFamily: theme.font.semibold, fontSize: 13, color: theme.color.onHero },
  totalValue: {
    fontFamily: theme.font.bold,
    fontSize: 26,
    color: theme.color.onHero,
    marginTop: 2,
    fontVariant: ['tabular-nums'],
  },
  totalNote: { fontFamily: theme.font.regular, fontSize: 12, color: theme.color.onHeroMuted, marginTop: theme.space(1) },
  card: { backgroundColor: theme.color.surface, borderRadius: theme.radius.md, overflow: 'hidden' },
  sectionHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: theme.space(1),
    paddingTop: theme.space(4),
    paddingBottom: theme.space(1.5),
  },
  sectionTitle: { fontFamily: theme.font.semibold, fontSize: 12, letterSpacing: 0.72, color: theme.color.muted },
  sectionTotal: { fontFamily: theme.font.semibold, fontSize: 13, color: theme.color.ink, fontVariant: ['tabular-nums'] },
  closedToggle: { minHeight: 44, justifyContent: 'center', paddingHorizontal: theme.space(1), marginTop: theme.space(2) },
  add: { marginTop: theme.space(5) },
});
