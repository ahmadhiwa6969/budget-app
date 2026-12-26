import Feather from '@expo/vector-icons/Feather';
import { type Href, useRouter } from 'expo-router';
import React, { useMemo, useState } from 'react';
import { FlatList, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { ACCOUNT_HAS_TRANSACTIONS, canDeleteAccount, today } from '../../data/serviceUtils';
import { formatMoney } from '../../domain/money';
import type { Account, CategoryGroup } from '../../domain/types';
import { Button, Chip, KeyboardSpace, Sheet } from '../../ui/components';
import { theme } from '../../ui/theme';
import { useRateServices, useServices } from '../data';
import { NameSheet } from '../categories/NameSheet';
import { ManyBar } from '../many/ManyBar';
import { SelectButton, SelectionHeader } from '../many/SelectionHeader';
import { choiceOf, type Selection, useSelection } from '../many/useSelection';
import { usePaymentsWithPhoto } from '../receipts/useReceipts';
import { useRows } from '../shared/useRows';
import { useAction } from '../shared/useAction';
import { accountTotals, isLiability, matchesSearch, owedLabel, registerItems } from './balances';
import { PayoffSheet } from './PayoffSheet';
import { ReconcileSheet } from './ReconcileSheet';
import { SetBalanceSheet } from './SetBalanceSheet';
import { editHref, useToggleCleared } from './registerActions';
import { RegisterRow } from './RegisterRow';
import { useLedger } from './useLedger';

type Filter = 'all' | 'uncleared' | 'flagged';

/** `embedded`: shown beside Plan in the wide layout (no Back; stays put after closing the account). */
export function RegisterScreen({ id, embedded = false }: { id: string; embedded?: boolean }) {
  const router = useRouter();
  const rateServices = useRateServices();
  const ledger = useLedger();
  const groups = useRows<CategoryGroup>('category_groups');
  const withPhoto = usePaymentsWithPhoto();
  const toggle = useToggleCleared();
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [sheet, setSheet] = useState<'reconcile' | 'setBalance' | 'actions' | 'payoff' | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const account = ledger?.accounts.find((a) => a.id === id);
  const items = useMemo(() => (ledger ? registerItems(ledger, { accountId: id }) : []), [ledger, id]);
  const totals = useMemo(
    () => (ledger ? accountTotals(ledger.transactions).get(id) : undefined) ?? { balance: 0, cleared: 0 },
    [ledger, id],
  );
  const visible = useMemo(
    () =>
      items.filter(
        (i) => (filter === 'all' || (filter === 'uncleared' ? i.tx.cleared === 'uncleared' : i.tx.flag !== null)) && matchesSearch(i, query),
      ),
    [items, filter, query],
  );
  const rows = useMemo(() => visible.map((i) => i.tx), [visible]);
  const selection = useSelection(ledger && rows);
  const back = () => router.navigate('/accounts' as Href);
  const onBack = embedded ? undefined : back;

  if (!ledger) return <View style={styles.root} />;
  if (!account)
    return (
      <View style={styles.root}>
        <Header title="Account" onBack={onBack} />
        <Text style={styles.empty}>This account no longer exists.</Text>
      </View>
    );

  const owed = isLiability(account);
  const show = (minor: number) => (owed ? owedLabel(minor, account.currency) : formatMoney(minor, account.currency));

  return (
    <KeyboardSpace style={styles.root}>
      {selection.isOn ? (
        <SelectionHeader selection={selection} />
      ) : (
        <Header title={account.name} onBack={onBack} selection={rows.length ? selection : undefined} onActions={() => setSheet('actions')} />
      )}
      <FlatList
        data={visible}
        keyExtractor={(i) => i.tx.id}
        contentContainerStyle={styles.listContent}
        keyboardShouldPersistTaps="handled"
        ListHeaderComponent={
          <View>
            <View style={styles.summary}>
              <View style={styles.balanceRow}>
                <Text testID="register-balance" style={styles.balance}>
                  {show(totals.balance)}
                </Text>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Set balance"
                  accessibilityState={{ disabled: selection.isOn }}
                  disabled={selection.isOn}
                  style={[styles.iconButton, selection.isOn && styles.off]}
                  onPress={() => setSheet('setBalance')}
                >
                  <Feather name="edit-2" size={18} color={theme.color.ink2} />
                </Pressable>
              </View>
              <Text style={styles.cleared}>
                {owed ? `Cleared: ${show(totals.cleared).toLowerCase()}` : `Cleared ${show(totals.cleared)}`}
              </Text>
              {account.closed ? <Text style={styles.cleared}>Closed</Text> : null}
              {notice ? <Text style={styles.notice}>{notice}</Text> : null}
              <View style={styles.reconcile}>
                <Button variant="chip" label="Reconcile" disabled={selection.isOn} onPress={() => setSheet('reconcile')} />
                {owed ? <Button variant="chip" label="Payoff plan" disabled={selection.isOn} onPress={() => setSheet('payoff')} /> : null}
              </View>
            </View>
            <TextInput
              accessibilityLabel="Search transactions"
              value={query}
              onChangeText={setQuery}
              placeholder="Search payee, category or amount"
              placeholderTextColor={theme.color.muted}
              style={styles.search}
            />
            <View style={styles.chips}>
              <Chip label="All" selected={filter === 'all'} onPress={() => setFilter('all')} />
              <Chip label="Uncleared" selected={filter === 'uncleared'} onPress={() => setFilter('uncleared')} />
              <Chip label="Flagged" selected={filter === 'flagged'} onPress={() => setFilter('flagged')} />
            </View>
          </View>
        }
        ListEmptyComponent={<Text style={styles.empty}>No transactions.</Text>}
        renderItem={({ item }) => (
          <RegisterRow
            item={item}
            {...choiceOf(selection, item.tx.id)}
            owed={owed}
            hasPhoto={withPhoto.has(item.tx.id) && item.tx.kind !== 'transfer'} // a transfer's form shows none
            onToggleCleared={() => toggle(item.tx)}
            onPress={() => router.push(editHref(item.tx.id))}
          />
        )}
      />
      <ManyBar selection={selection} ledger={ledger} />
      {sheet === 'reconcile' ? (
        <ReconcileSheet
          account={account}
          clearedBalance={totals.cleared}
          onReconcile={(actual) => rateServices.reconcileAccount(account.id, actual, today())}
          onDone={(text) => {
            setNotice(text);
            setSheet(null);
          }}
          onClose={() => setSheet(null)}
        />
      ) : null}
      {sheet === 'setBalance' && groups ? (
        <SetBalanceSheet
          account={account}
          balance={totals.balance}
          categories={ledger.categories}
          groups={groups}
          transactions={ledger.transactions}
          onSave={(actual, categoryId) => rateServices.setBalance(account.id, actual, categoryId, today())}
          onDone={(text) => {
            setNotice(text);
            setSheet(null);
          }}
          onClose={() => setSheet(null)}
        />
      ) : null}
      {sheet === 'payoff' ? (
        <PayoffSheet
          accountId={account.id}
          currentMonth={today().slice(0, 7)}
          onDone={(text) => {
            setNotice(text);
            setSheet(null);
          }}
          onClose={() => setSheet(null)}
        />
      ) : null}
      {sheet === 'actions' ? (
        <AccountActionsSheet
          account={account}
          balance={totals.balance}
          deletable={canDeleteAccount(ledger.transactions.filter((t) => t.accountId === account.id))}
          onGone={onBack}
          onClose={() => setSheet(null)}
        />
      ) : null}
    </KeyboardSpace>
  );
}

/**
 * Account actions: rename; close (only at a zero balance) or reopen; delete (only an account whose
 * sole transaction is its starting balance — otherwise it explains to close it instead).
 */
function AccountActionsSheet({
  account,
  balance,
  deletable,
  onGone,
  onClose,
}: {
  account: Account;
  balance: number;
  deletable: boolean;
  /** After the account was closed or deleted (leaves the register when not embedded). */
  onGone?: () => void;
  onClose: () => void;
}) {
  const services = useServices();
  const [step, setStep] = useState<'menu' | 'close' | 'delete' | 'rename'>('menu');
  const { run, busy, error } = useAction();
  const close = () =>
    run(async () => {
      // closeAccount itself allows any balance (closed money still counts); the screen asks for zero.
      if (balance !== 0) throw new Error('Bring the balance to 0 before closing this account.');
      await services.closeAccount(account.id);
      onClose();
      onGone?.();
    });
  const reopen = () =>
    run(async () => {
      await services.reopenAccount(account.id);
      onClose();
    });
  const remove = () =>
    run(async () => {
      await services.deleteAccount(account.id);
      onClose();
      onGone?.();
    });
  if (step === 'rename')
    return (
      <NameSheet
        title="Rename account"
        initial={account.name}
        onSubmit={async (name) => {
          await services.updateAccount(account.id, { name });
        }}
        onClose={onClose}
      />
    );
  return (
    <Sheet visible onClose={onClose}>
      {step === 'menu' ? (
        <View style={styles.menu}>
          <Button variant="chip" label="Rename account" onPress={() => setStep('rename')} />
          {account.closed ? (
            <Button variant="chip" label="Reopen account" disabled={busy} onPress={reopen} />
          ) : (
            <Button variant="chip" label="Close account" onPress={() => setStep('close')} />
          )}
          <Button variant="chip" label="Delete account" onPress={() => setStep('delete')} />
          {error ? <Text style={styles.error}>{error}</Text> : null}
        </View>
      ) : step === 'close' ? (
        <View style={styles.confirm}>
          <Text style={styles.confirmTitle}>Close {account.name}?</Text>
          <Text style={styles.confirmBody}>It moves to Closed on the accounts list. Its history is kept.</Text>
          {error ? <Text style={styles.error}>{error}</Text> : null}
          <Button variant="dark" label={`Close ${account.name}`} disabled={busy} onPress={close} />
          <Button variant="ghost" label="Cancel" onPress={onClose} />
        </View>
      ) : deletable ? (
        <View style={styles.confirm}>
          <Text style={styles.confirmTitle}>Delete {account.name}?</Text>
          <Text style={styles.confirmBody}>The account and its starting balance are removed.</Text>
          {error ? <Text style={styles.error}>{error}</Text> : null}
          <Button variant="dark" label={`Delete ${account.name}`} disabled={busy} onPress={remove} />
          <Button variant="ghost" label="Cancel" onPress={onClose} />
        </View>
      ) : (
        <View style={styles.confirm}>
          <Text style={styles.confirmTitle}>Can't delete {account.name}</Text>
          <Text style={styles.confirmBody}>{ACCOUNT_HAS_TRANSACTIONS}</Text>
          <Button variant="ghost" label="Cancel" onPress={onClose} />
        </View>
      )}
    </Sheet>
  );
}

function Header({
  title,
  onBack,
  onActions,
  selection,
}: {
  title: string;
  onBack?: () => void;
  /** Offers to choose rows of the list. */
  selection?: Selection;
  onActions?: () => void;
}) {
  return (
    <View style={styles.header}>
      {onBack ? (
        <Pressable accessibilityRole="button" accessibilityLabel="Back" style={styles.iconButton} onPress={onBack}>
          <Feather name="chevron-left" size={26} color={theme.color.ink2} />
        </Pressable>
      ) : null}
      <Text accessibilityRole="header" style={styles.title} numberOfLines={1}>
        {title}
      </Text>
      {selection ? <SelectButton selection={selection} /> : null}
      {onActions ? (
        <Pressable accessibilityRole="button" accessibilityLabel="Account actions" style={styles.iconButton} onPress={onActions}>
          <Feather name="more-horizontal" size={22} color={theme.color.ink2} />
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: theme.color.bg },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: theme.space(2),
    paddingTop: theme.space(5),
    paddingBottom: theme.space(1),
  },
  iconButton: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  off: { opacity: 0.5 },
  title: { flex: 1, fontFamily: theme.font.semibold, fontSize: 20, color: theme.color.ink, marginLeft: theme.space(1) },
  summary: { paddingHorizontal: theme.space(5), paddingBottom: theme.space(2) },
  balanceRow: { flexDirection: 'row', alignItems: 'center', gap: theme.space(1) },
  balance: { fontFamily: theme.font.bold, fontSize: 28, color: theme.color.ink, fontVariant: ['tabular-nums'] },
  cleared: { fontFamily: theme.font.regular, fontSize: 13, color: theme.color.muted, marginTop: 2, fontVariant: ['tabular-nums'] },
  notice: { fontFamily: theme.font.medium, fontSize: 13, color: theme.color.fundedFg, marginTop: theme.space(2) },
  reconcile: { flexDirection: 'row', gap: theme.space(2), marginTop: theme.space(3) },
  search: {
    minHeight: 44,
    marginHorizontal: theme.space(4),
    marginTop: theme.space(1),
    paddingHorizontal: theme.space(3.5),
    borderRadius: 12,
    backgroundColor: theme.color.surface,
    fontFamily: theme.font.regular,
    fontSize: 15,
    color: theme.color.ink,
  },
  chips: {
    flexDirection: 'row',
    gap: theme.space(2),
    paddingHorizontal: theme.space(4),
    paddingTop: theme.space(3),
    paddingBottom: theme.space(3),
  },
  listContent: { paddingBottom: theme.space(10) },
  empty: {
    fontFamily: theme.font.regular,
    fontSize: 14,
    color: theme.color.muted,
    textAlign: 'center',
    paddingVertical: theme.space(8),
  },
  confirm: { gap: theme.space(2) },
  menu: { gap: theme.space(2), alignItems: 'flex-start' },
  confirmTitle: { fontFamily: theme.font.semibold, fontSize: 18, color: theme.color.ink },
  confirmBody: { fontFamily: theme.font.regular, fontSize: 14, color: theme.color.muted, marginBottom: theme.space(2) },
  error: { fontFamily: theme.font.regular, fontSize: 13, color: theme.color.overFg },
});
