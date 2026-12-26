import { useRouter } from 'expo-router';
import React, { useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import type { SchedulePatch } from '../../data/scheduleServices';
import { today } from '../../data/serviceUtils';
import { keypadToMinor } from '../../domain/keypad';
import { isLiabilityTransfer } from '../../domain/transfers';
import type { ScheduledTransaction } from '../../domain/types';
import { Button, KeyboardScrollView, KeyboardSpace, Sheet } from '../../ui/components';
import { theme } from '../../ui/theme';
import { ScreenHeader } from '../categories/ScreenHeader';
import { useServices } from '../data';
import { useAction } from '../shared/useAction';
import { AccountPicker } from '../transactions/AccountPicker';
import { CategoryPicker } from '../transactions/CategoryPicker';
import { dateLabel, fitDigits, minorToDigits } from '../transactions/format';
import { AmountHeader, Card, formStyles, FormRow, type Mode, SaveBar } from '../transactions/parts';
import { PayeeField } from '../transactions/PayeeField';
import { categoryName, onBudgetAccounts, type QuickAddData, useQuickAddData } from '../transactions/useQuickAddDefaults';
import { defaultRemind, draftOf, endsError, endsFields, type RepeatDraft } from './repeatDraft';
import { RepeatRows } from './RepeatRows';

/** One schedule: change it, skip or enter its next occurrence, or delete it. */
export function ScheduleEditScreen({ id }: { id: string }) {
  const router = useRouter();
  const data = useQuickAddData();
  // Set when a delete starts: the schedule then vanishes from `data` while the screen closes.
  const deleting = useRef(false);
  if (!data || deleting.current) return <View style={styles.root} />;
  const schedule = data.schedules.find((s) => s.id === id && !s.deleted);
  if (!schedule)
    return (
      <View style={styles.root}>
        <ScreenHeader title="Schedule" onBack={() => router.back()} />
        <Text style={[styles.note, styles.pad]}>This schedule no longer exists.</Text>
      </View>
    );
  return <Form key={schedule.id} schedule={schedule} data={data} deleting={deleting} />;
}

const sameRule = (a: RepeatDraft['rule'], b: ScheduledTransaction['rule']) => !!a && a.freq === b.freq && a.every === b.every;

function Form({
  schedule,
  data,
  deleting,
}: {
  schedule: ScheduledTransaction;
  data: QuickAddData;
  deleting: React.MutableRefObject<boolean>;
}) {
  const router = useRouter();
  const services = useServices();
  const { run, busy, error } = useAction();
  const [accountId, setAccountId] = useState(schedule.accountId);
  const account = data.accounts.find((a) => a.id === accountId);
  const to = data.accounts.find((a) => a.id === schedule.transferAccountId);
  const transfer = schedule.transferAccountId !== null;
  const currency = account?.currency ?? 'IQD';
  const [digits, setDigits] = useState(() => minorToDigits(Math.abs(schedule.amount), currency));
  const [name, setName] = useState(schedule.name ?? '');
  const originalPayee = data.payees.find((p) => p.id === schedule.payeeId)?.name ?? '';
  const [payee, setPayee] = useState(originalPayee);
  const [categoryId, setCategoryId] = useState(schedule.categoryId);
  const [repeat, setRepeat] = useState<RepeatDraft>(() => draftOf(schedule));
  const [sheet, setSheet] = useState<'account' | 'category' | 'delete' | null>(null);

  const mode: Mode = transfer ? 'transfer' : schedule.amount < 0 ? 'expense' : 'income';
  const sign = schedule.amount < 0 ? -1 : 1;
  const liability = transfer && !!account && !!to && isLiabilityTransfer(account, to);
  const borrowed = liability && account!.type === 'liability';
  const hasCategory = !transfer || liability;
  const category = data.categories.find((c) => c.id === categoryId);
  const fitted = fitDigits(digits, currency);
  const minor = keypadToMinor(fitted, currency);
  // A new rule re-anchors on the next date (the service's rule); otherwise the first date stays.
  const start = sameRule(repeat.rule, schedule.rule) ? schedule.startDate : schedule.nextDate ?? today();
  const canSave = !!account && minor > 0 && !!repeat.rule && !endsError(repeat, start) && !busy;
  const finished = schedule.nextDate === null;

  const save = () =>
    run(async () => {
      const patch: SchedulePatch = {
        amount: sign * minor,
        name: name.trim() || null,
        rule: repeat.rule!,
        ...endsFields(repeat.ends),
        remind: repeat.remind ?? defaultRemind(mode, to),
      };
      if (!transfer) {
        patch.accountId = accountId;
        if (payee.trim() !== originalPayee) patch.payeeName = payee;
      }
      if (hasCategory) patch.categoryId = categoryId;
      await services.updateSchedule(schedule.id, patch);
      router.back();
    });
  const skip = () => run(async () => void (await services.skipNext(schedule.id, schedule.enteredCount)));
  const enter = () => run(async () => void (await services.enterNow(schedule.id, undefined, schedule.enteredCount)));
  const remove = () =>
    run(async () => {
      deleting.current = true;
      try {
        await services.deleteSchedule(schedule.id);
      } catch (e) {
        deleting.current = false;
        throw e;
      }
      router.back();
    });

  return (
    <KeyboardSpace style={styles.root}>
      <ScreenHeader title="Schedule" onBack={() => router.back()} />
      <KeyboardScrollView style={styles.scroll} contentContainerStyle={formStyles.section}>
        <AmountHeader digits={fitted} currency={currency} name={name} onName={setName} />
        <Card>
          {transfer ? (
            <>
              <FormRow label="From" value={account?.name ?? ''} />
              <FormRow label="To" value={to?.name ?? ''} />
            </>
          ) : (
            <>
              <FormRow label="Account" value={account?.name ?? 'Choose'} onPress={() => setSheet('account')} />
              <PayeeField value={payee} onChange={setPayee} payees={data.payees} transactions={data.transactions} />
            </>
          )}
          {hasCategory ? (
            <FormRow
              label="Category"
              value={category ? categoryName(category) : transfer ? 'Choose' : 'None'}
              onPress={() => setSheet('category')}
            />
          ) : null}
          <RepeatRows value={repeat} onChange={setRepeat} mode={mode} toAccount={to} startDate={start} allowNever={false} />
        </Card>
        <Text style={styles.next}>{finished ? 'Finished' : `Next: ${dateLabel(schedule.nextDate!)}`}</Text>
        <View style={formStyles.chipRow}>
          <Button variant="chip" label="Skip next" disabled={finished || busy} onPress={skip} />
          <Button variant="chip" label="Enter now" disabled={finished || busy} onPress={enter} />
        </View>
        <Button variant="ghost" label="Delete schedule" onPress={() => setSheet('delete')} />
      </KeyboardScrollView>
      <SaveBar
        label="Save changes"
        disabled={!canSave}
        onSave={save}
        error={error}
        digits={fitted}
        currency={currency}
        onDigits={setDigits}
      />
      {sheet === 'account' ? (
        <AccountPicker
          // Same currency only: the keypad digits are read in this currency's minor units.
          accounts={onBudgetAccounts(data.accounts).filter((a) => a.currency === currency)}
          onPick={(id) => {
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
          transactions={data.transactions}
          allowReadyToAssign={mode === 'income' || borrowed}
          inflow={mode === 'income'}
          selectedId={categoryId}
          onPick={(id) => {
            setCategoryId(id);
            setSheet(null);
          }}
          onClose={() => setSheet(null)}
        />
      ) : null}
      {sheet === 'delete' ? (
        <Sheet visible onClose={() => setSheet(null)}>
          <View testID="delete-schedule" style={styles.confirm}>
            <Text style={styles.confirmTitle}>Delete this schedule?</Text>
            <Text style={styles.note}>Transactions it already entered stay.</Text>
            {error ? <Text style={styles.error}>{error}</Text> : null}
            <Button variant="dark" label="Delete schedule" disabled={busy} onPress={remove} />
            <Button variant="ghost" label="Cancel" onPress={() => setSheet(null)} />
          </View>
        </Sheet>
      ) : null}
    </KeyboardSpace>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: theme.color.surface },
  scroll: { flex: 1 },
  pad: { paddingHorizontal: theme.space(4) },
  note: { fontFamily: theme.font.regular, fontSize: 14, color: theme.color.muted },
  next: { fontFamily: theme.font.medium, fontSize: 14, color: theme.color.ink2 },
  confirm: { gap: theme.space(2) },
  confirmTitle: { fontFamily: theme.font.semibold, fontSize: 18, color: theme.color.ink },
  error: { fontFamily: theme.font.regular, fontSize: 13, color: theme.color.overFg },
});
