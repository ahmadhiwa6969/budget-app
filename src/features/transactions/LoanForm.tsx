import React, { useLayoutEffect, useMemo, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { today } from '../../data/serviceUtils';
import { keypadToMinor } from '../../domain/keypad';
import { formatMoney, parseRate } from '../../domain/money';
import { effectiveRate } from '../../domain/rates';
import { Chip, closeKeyboard, KeyboardScrollView } from '../../ui/components';
import { theme } from '../../ui/theme';
import { useBudgetOrRetry, useRepo, useServices } from '../data';
import { useAction } from '../shared/useAction';
import { AccountPicker } from './AccountPicker';
import { AddPersonSheet } from './AddPersonSheet';
import { CategoryPicker } from './CategoryPicker';
import { DateRow } from './DatePickerSheet';
import type { FormCommon } from './EntryForm';
import { fitDigits, impliedRateLabel } from './format';
import { lastCategoryByLiability, lentPeople, LOAN_KINDS, type LoanKind, owePeople, owesMe, writeLoan } from './loan';
import { AmountHeader, BudgetNotice, Card, formStyles, FormRow, SaveBar } from './parts';
import { RateRow } from './RateRow';
import { categoryName, defaultAccountId, onBudgetAccounts } from './useQuickAddDefaults';

const PERSON_LABEL: Record<LoanKind, string> = {
  lent: 'Lent to',
  repaid: 'Paid back by',
  borrowed: 'Borrowed from',
  paidBack: 'Paid back to',
};

/**
 * Money lent and borrowed, with the home-screen widget's four choices (rules in loan.ts). Lent / Got paid
 * back file the amount under the person's "Lent to …" category; Borrowed / Paid back are transfers with
 * their "I owe" account. As in TransferForm, the amount is in the currency of the account the money
 * leaves, and different currencies also ask for what was received.
 */
export function LoanForm({ common, initialKind }: { common: FormCommon; initialKind: LoanKind }) {
  const { data } = common;
  const repo = useRepo();
  const services = useServices();
  const budgetRead = useBudgetOrRetry(today().slice(0, 7));
  const budget = budgetRead.view;
  const { run, busy, error } = useAction();
  const [resumed] = useState(() => (common.resumed.current?.kind === 'loan' ? common.resumed.current : null));
  const [kind, setKind] = useState<LoanKind>(resumed?.loan ?? initialKind);
  // One pick per side, so switching between the choices keeps both.
  const [picks, setPicks] = useState<{ owesMe: string | null; iOwe: string | null }>({ owesMe: resumed?.owesMe ?? null, iOwe: resumed?.iOwe ?? null });
  const accounts = onBudgetAccounts(data.accounts);
  const [startAccountId] = useState(() =>
    accounts.some((a) => a.id === common.defaultAccountId)
      ? common.defaultAccountId
      : defaultAccountId(data.accounts, data.transactions),
  );
  const [accountId, setAccountId] = useState(resumed ? resumed.accountId : startAccountId);
  const [categoryId, setCategoryId] = useState<string | null>(resumed?.categoryId ?? null);
  const [received, setReceived] = useState(resumed?.received ?? '');
  const [rateText, setRateText] = useState<string | null>(resumed?.rateText ?? null);
  const [target, setTarget] = useState<'amount' | 'received'>('amount');
  const [sheet, setSheet] = useState<'person' | 'account' | 'category' | null>(null);

  const lentSide = owesMe(kind);
  const borrowed = kind === 'borrowed';
  const people = useMemo(
    () => (lentSide ? lentPeople(data.categories, data.groups) : owePeople(data.accounts)),
    [lentSide, data.categories, data.groups, data.accounts],
  );
  const person = people.find((p) => p.id === (lentSide ? picks.owesMe : picks.iOwe));
  const account = accounts.find((a) => a.id === accountId);
  const personAccount = lentSide ? undefined : data.accounts.find((a) => a.id === person?.id);

  // The amount leaves `from`: the person's account when borrowing, else the user's.
  const [from, to] = borrowed ? [personAccount, account] : [account, personAccount];
  const fromCur = from?.currency ?? common.emptyCurrency ?? account?.currency ?? 'IQD';
  const toCur = to?.currency ?? fromCur;
  const cross = !!from && !!to && fromCur !== toCur;
  useLayoutEffect(() => {
    common.onCurrency(fromCur);
    const isTyped =
      picks.owesMe !== null || picks.iOwe !== null || accountId !== startAccountId || categoryId !== null || received !== '' || rateText !== null;
    const iOwe = data.accounts.find((a) => a.id === picks.iOwe);
    common.keeper.form({ kind: 'loan', loan: kind, ...picks, accountId, categoryId, received, rateText }, isTyped, [account, iOwe]);
  });
  const digits = fitDigits(common.digits, fromCur);
  const amount = keypadToMinor(digits, fromCur);
  const receivedDigits = fitDigits(received, toCur);
  const receivedMinor = keypadToMinor(receivedDigits, toCur);
  const field = cross ? target : 'amount';

  // Lent / Got paid back on a foreign-currency account is a plain row: it has a rate, as in EntryForm.
  const baseRate = effectiveRate(fromCur, data.rates);
  const rateMilli = rateText !== null ? parseRate(rateText) : baseRate;

  // Paid back starts on the category of the last payment to this person; Ready to Assign never fits it.
  const spending = useMemo(
    () => new Map(data.categories.filter((c) => !c.deleted && !c.hidden && c.systemKey !== 'rta').map((c) => [c.id, c])),
    [data.categories],
  );
  const last = useMemo(
    () => lastCategoryByLiability(data.accounts, data.transactions, { has: (id) => spending.get(id)?.systemKey === null }),
    [data.accounts, data.transactions, spending],
  );
  const category = spending.get(categoryId ?? (person && last[person.id]) ?? '');

  const canSave =
    !!person &&
    !!account &&
    amount > 0 &&
    (!cross || receivedMinor > 0) &&
    (!lentSide || rateMilli !== null) &&
    (kind !== 'paidBack' || !!category) &&
    !busy &&
    !common.save.isSaving;

  const pickPerson = (id: string) => {
    if (!lentSide && id !== picks.iOwe) {
      setCategoryId(null); // so Paid back picks up this person's last category
      setReceived('');
      setTarget('amount');
    }
    setPicks(lentSide ? { ...picks, owesMe: id } : { ...picks, iOwe: id });
  };
  const pickKind = (k: LoanKind) => {
    setKind(k);
    if (owesMe(k) || k === kind) return;
    setReceived(''); // the two sides swap currencies
    setTarget('amount');
  };

  /** The keypad now writes here; it is hidden while the keyboard is open. */
  const typeInto = (next: typeof target) => {
    closeKeyboard();
    setTarget(next);
  };

  // One save at a time for all tabs; it closes the screen.
  const save = () =>
    run(() =>
      common.save.run(async () => {
        const loan = {
          kind,
          amount,
          accountId: account!.id,
          personId: person!.id,
          categoryId: kind === 'paidBack' ? category!.id : undefined,
          date: common.date,
          time: common.time,
          name: common.name.trim() || null,
          rateMilli: lentSide && fromCur !== 'IQD' ? rateMilli! : undefined,
          received: () => receivedMinor,
        };
        const { ids, attempt } = common.save.tries;
        await attempt(lentSide ? ['payment'] : ['payment', 'peer'], () =>
          common.keeper.save((also) => writeLoan(repo, services, { ...loan, id: ids.payment, peerId: ids.peer }, also)),
        );
      }),
    );

  const receivedRow = cross ? (
    <FormRow
      label={borrowed ? 'You received' : 'They received'}
      value={receivedMinor > 0 ? formatMoney(receivedMinor, toCur, { withCode: true }) : 'None'}
      sub={amount > 0 && receivedMinor > 0 ? `Rate ${impliedRateLabel(amount, fromCur, receivedMinor, toCur)}` : undefined}
      onPress={() => typeInto('received')}
      active={field === 'received'}
    />
  ) : null;

  return (
    <>
      <KeyboardScrollView testID="loan-form" style={styles.scroll} contentContainerStyle={formStyles.section}>
        <View testID="loan-kinds" style={formStyles.chipRow}>
          {LOAN_KINDS.map((k) => (
            <Chip key={k.kind} compact label={k.label} selected={k.kind === kind} onPress={() => pickKind(k.kind)} />
          ))}
        </View>
        <BudgetNotice read={budgetRead} />
        <AmountHeader
          digits={digits}
          currency={fromCur}
          name={common.name}
          onName={common.setName}
          onPress={cross ? () => typeInto('amount') : undefined}
          active={cross && field === 'amount'}
        />
        <View style={styles.people}>
          <Text style={styles.label}>{PERSON_LABEL[kind]}</Text>
          <ScrollView testID="people" horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips} keyboardShouldPersistTaps="handled">
            {people.map((p) => (
              <Chip key={p.id} label={p.name} selected={p.id === person?.id} onPress={() => pickPerson(p.id)} />
            ))}
            <Chip label="Add person" onPress={() => setSheet('person')} />
          </ScrollView>
          {people.length === 0 ? (
            <Text style={formStyles.caption}>
              {lentSide ? 'No one owes you yet. Add the person first.' : "You don't owe anyone yet. Add the person first."}
            </Text>
          ) : null}
        </View>
        <Card>
          <FormRow
            label={kind === 'lent' || kind === 'paidBack' ? 'From' : 'To'}
            value={account?.name ?? 'Choose'}
            onPress={() => setSheet('account')}
          />
          {receivedRow}
          {lentSide && fromCur !== 'IQD' ? (
            <RateRow currency={fromCur} rateMilli={baseRate} text={rateText} onText={setRateText} />
          ) : null}
          {borrowed ? <FormRow label="Goes to" value="Ready to Assign" /> : null}
          {kind === 'paidBack' ? (
            <FormRow label="Category" value={category ? categoryName(category) : 'Choose'} onPress={() => setSheet('category')} />
          ) : null}
          <DateRow date={common.date} time={common.time} onChange={common.setDate} />
        </Card>
      </KeyboardScrollView>
      <SaveBar
        label="Save loan"
        disabled={!canSave}
        onSave={save}
        error={error}
        digits={field === 'received' ? receivedDigits : digits}
        currency={field === 'received' ? toCur : fromCur}
        onDigits={field === 'received' ? setReceived : common.setDigits}
      />
      {sheet === 'person' ? (
        <AddPersonSheet
          kind={kind}
          data={data}
          currency={account?.currency ?? 'IQD'}
          onAdded={(id) => {
            pickPerson(id);
            setSheet(null);
          }}
          onClose={() => setSheet(null)}
        />
      ) : null}
      {sheet === 'account' ? (
        <AccountPicker
          accounts={accounts}
          onPick={(id) => {
            if (id !== accountId) {
              setReceived('');
              setRateText(null);
              setTarget('amount');
            }
            setAccountId(id);
            setSheet(null);
          }}
          onClose={() => setSheet(null)}
        />
      ) : null}
      {sheet === 'category' ? (
        <CategoryPicker
          categories={data.categories}
          groups={data.groups}
          budgetRows={budget?.rows}
          transactions={data.transactions}
          selectedId={category?.id ?? null}
          onPick={(id) => {
            setCategoryId(id);
            setSheet(null);
          }}
          onClose={() => setSheet(null)}
        />
      ) : null}
    </>
  );
}

const styles = StyleSheet.create({
  scroll: { flex: 1 },
  people: { gap: theme.space(1.5) },
  label: { fontFamily: theme.font.regular, fontSize: 13, color: theme.color.muted },
  chips: { gap: theme.space(1.5) },
});
