import React, { useLayoutEffect, useRef, useState } from 'react';
import { ScrollView, StyleSheet } from 'react-native';
import { today } from '../../data/serviceUtils';
import { keypadToMinor } from '../../domain/keypad';
import { formatMoney } from '../../domain/money';
import { isLiabilityTransfer } from '../../domain/transfers';
import type { TransferShortcut } from '../../domain/types';
import { Chip, closeKeyboard, KeyboardScrollView } from '../../ui/components';
import { theme } from '../../ui/theme';
import { useBudgetOrRetry, useServices } from '../data';
import { defaultRemind, endsError, endsFields, NO_REPEAT, scheduleOf } from '../schedules/repeatDraft';
import { EditScheduleRow, RepeatRows } from '../schedules/RepeatRows';
import { useAction } from '../shared/useAction';
import { AccountChips } from './AccountPicker';
import { CategoryPicker } from './CategoryPicker';
import { DateRow } from './DatePickerSheet';
import type { FormCommon } from './EntryForm';
import { fitDigits, impliedRateLabel, minorToDigits } from './format';
import { AmountHeader, BudgetNotice, Card, formStyles, FormRow, SaveBar, SwitchRow } from './parts';
import { categoryName, openAccounts } from './useQuickAddDefaults';

type Field = 'amount' | 'fee' | 'received';

/**
 * Transfer between two open accounts (incl. "I owe" ones). One keypad types the amount, the fee or
 * "You received" (cross-currency), whichever field is selected. With exactly one "I owe" side the
 * on-budget side needs a category.
 */
export function TransferForm({ common }: { common: FormCommon }) {
  const { data, edit } = common;
  const services = useServices();
  const budgetRead = useBudgetOrRetry(today().slice(0, 7));
  const budget = budgetRead.view;
  const { run, busy, error } = useAction();
  const peer = edit ? data.transactions.find((t) => t.id === edit.transferPeerId) : undefined;
  const [fromRow, toRow] = edit && peer ? (edit.amount < 0 ? [edit, peer] : [peer, edit]) : [undefined, undefined];
  const [resumed] = useState(() => (common.resumed.current?.kind === 'transfer' ? common.resumed.current : null));
  const [fromId, setFromId] = useState(resumed ? resumed.fromId : (fromRow?.accountId ?? common.defaultAccountId));
  const [toId, setToId] = useState<string | null>(resumed?.toId ?? toRow?.accountId ?? null);
  const accounts = openAccounts(data.accounts);
  const from = data.accounts.find((a) => a.id === fromId);
  const to = data.accounts.find((a) => a.id === toId);
  const [fee, setFee] = useState(resumed?.fee ?? '');
  const [received, setReceived] = useState(() => resumed?.received ?? (toRow && to ? minorToDigits(toRow.amount, to.currency) : ''));
  const [categoryId, setCategoryId] = useState<string | null>(resumed?.categoryId ?? fromRow?.categoryId ?? toRow?.categoryId ?? null);
  const [asShortcut, setAsShortcut] = useState(resumed?.asShortcut ?? false);
  const [target, setTarget] = useState<Field>('amount');
  const [picking, setPicking] = useState(false);
  // Set once addTransfer succeeds, so a failed shortcut save can never add the transfer twice.
  const added = useRef(false);
  const [saved, setSaved] = useState(false);

  const fromCur = from?.currency ?? common.emptyCurrency ?? 'IQD';
  const toCur = to?.currency ?? fromCur;
  useLayoutEffect(() => {
    common.onCurrency(fromCur);
    const isTyped = fromId !== common.defaultAccountId || toId !== null || fee !== '' || received !== '' || asShortcut;
    common.keeper.form({ kind: 'transfer', fromId, toId, fee, received, categoryId, asShortcut }, isTyped, [from, to]);
  });
  const digits = fitDigits(common.digits, fromCur);
  const amount = keypadToMinor(digits, fromCur);
  const feeMinor = keypadToMinor(fitDigits(fee, fromCur), fromCur);
  const cross = !!from && !!to && fromCur !== toCur;
  const receivedMinor = keypadToMinor(fitDigits(received, toCur), toCur);
  const liability = !!from && !!to && isLiabilityTransfer(from, to);
  const borrowed = liability && from!.type === 'liability';
  const picked = data.categories.find((c) => c.id === categoryId);
  // Ready to Assign fits only borrowed money; a debt payment needs a spending category.
  const category = liability && picked && (borrowed || picked.systemKey !== 'rta') ? picked : undefined;
  const schedule = scheduleOf(edit, data.schedules);
  // Repeating transfers need one currency; a row a schedule entered links to its schedule instead.
  const canRepeat = !cross && !schedule;
  const repeat = canRepeat ? common.repeat : NO_REPEAT;
  const repeating = repeat.rule !== null;
  const canSave =
    !!from &&
    !!to &&
    from.id !== to.id &&
    amount > 0 &&
    (!cross || receivedMinor > 0) &&
    (!liability || !!category) &&
    !endsError(repeat, common.date) &&
    !busy &&
    !common.save.isSaving &&
    !saved;
  // A repeating transfer has no fee.
  const field = (target === 'received' && !cross) || (target === 'fee' && repeating) ? 'amount' : target;
  const keypad = {
    amount: { digits, set: common.setDigits, currency: fromCur },
    fee: { digits: fitDigits(fee, fromCur), set: setFee, currency: fromCur },
    received: { digits: fitDigits(received, toCur), set: setReceived, currency: toCur },
  }[field];

  /** The keypad now writes here; it is hidden while the keyboard is open. */
  const typeInto = (field: Field) => {
    closeKeyboard();
    setTarget(field);
  };
  const applyShortcut = (s: TransferShortcut) => {
    setFromId(s.fromAccountId);
    setToId(s.toAccountId);
    const cur = data.accounts.find((a) => a.id === s.fromAccountId)?.currency ?? 'IQD';
    if (s.amount) common.setDigits(minorToDigits(s.amount, cur));
    setFee(s.fee ? minorToDigits(s.fee, cur) : '');
    setTarget('amount');
  };
  const pickFrom = (id: string) => {
    setFromId(id);
    if (id === toId) setToId(null);
  };

  // One save at a time for all tabs; it closes the screen.
  const save = () =>
    run(() =>
      common.save.run(async () => {
        const input = {
          fromAccountId: from!.id,
          toAccountId: to!.id,
          amount,
          receivedAmount: cross ? receivedMinor : undefined,
          date: common.date,
          time: common.time,
          name: common.name.trim() || null,
          categoryId: liability ? category!.id : undefined,
        };
        const scheduleInput = repeat.rule
          ? {
              accountId: from!.id,
              transferAccountId: to!.id,
              categoryId: liability ? category!.id : null,
              name: input.name,
              amount: -amount,
              rule: repeat.rule,
              startDate: common.date,
              ...endsFields(repeat.ends),
              remind: repeat.remind ?? defaultRemind('transfer', to),
            }
          : null;
        if (edit) {
          const force = edit.cleared === 'reconciled' || peer?.cleared === 'reconciled';
          await services.updateTransfer(edit.id, { ...input, force });
          if (scheduleInput) await services.createSchedule({ ...scheduleInput, firstTransactionId: edit.id });
          // Saving an auto-entered transfer confirms both sides.
          if (!edit.approved || (peer && !peer.approved)) await services.approveTransaction(edit.id);
        } else {
          if (!added.current) {
            // A schedule enters this first occurrence itself.
            const { ids, attempt } = common.save.tries;
            await attempt(scheduleInput ? ['schedule'] : feeMinor ? ['payment', 'peer', 'fee'] : ['payment', 'peer'], (isAgain) =>
              common.keeper.save(async (also) => {
                if (scheduleInput) await services.createSchedule({ ...scheduleInput, id: ids.schedule, isAgain }, undefined, also);
                else await services.addTransfer({ ...input, id: ids.payment, peerId: ids.peer, feeId: ids.fee, fee: feeMinor || undefined }, also);
              }),
            );
            added.current = true;
          }
          if (asShortcut) {
            try {
              await services.saveShortcut({
                name: `${from!.name} → ${to!.name}`,
                fromAccountId: from!.id,
                toAccountId: to!.id,
                amount,
                fee: repeating ? null : feeMinor || null, // the Fee row is hidden while repeating
              });
            } catch {
              setSaved(true);
              throw new Error("Transfer saved, but the shortcut couldn't be saved.");
            }
          }
        }
      }),
    );

  const shortcuts = edit ? [] : data.shortcuts;
  return (
    <>
      <KeyboardScrollView style={styles.scroll} contentContainerStyle={formStyles.section}>
        {common.above}
        {shortcuts.length > 0 ? (
          <ScrollView testID="shortcuts" horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.shortcuts} keyboardShouldPersistTaps="handled">
            {shortcuts.map((s) => (
              <Chip key={s.id} label={s.name} onPress={() => applyShortcut(s)} />
            ))}
          </ScrollView>
        ) : null}
        <BudgetNotice read={budgetRead} />
        <AmountHeader
          digits={digits}
          currency={fromCur}
          name={common.name}
          onName={common.setName}
          onPress={() => typeInto('amount')}
          active={field === 'amount'}
        />
        <AccountChips label="From" testID="from-accounts" accounts={accounts} selectedId={fromId} onPick={pickFrom} />
        <AccountChips label="To" testID="to-accounts" accounts={accounts.filter((a) => a.id !== fromId)} selectedId={toId} onPick={setToId} />
        <Card>
          {cross ? (
            <FormRow
              label="You received"
              value={receivedMinor > 0 ? formatMoney(receivedMinor, toCur) : 'None'}
              sub={amount > 0 && receivedMinor > 0 ? `Rate ${impliedRateLabel(amount, fromCur, receivedMinor, toCur)}` : undefined}
              onPress={() => typeInto('received')}
              active={field === 'received'}
            />
          ) : null}
          {!edit && !repeating ? (
            <FormRow
              label="Fee"
              value={feeMinor > 0 ? formatMoney(feeMinor, fromCur) : 'None'}
              onPress={() => typeInto('fee')}
              active={field === 'fee'}
            />
          ) : null}
          {liability ? (
            <FormRow
              label="Category"
              value={category ? categoryName(category) : 'Choose'}
              sub={borrowed ? `Borrowed into ${to!.name}` : `Debt payment from ${from!.name}`}
              onPress={() => setPicking(true)}
            />
          ) : null}
          <DateRow date={common.date} time={common.time} onChange={common.setDate} />
          {schedule ? <EditScheduleRow scheduleId={schedule.id} /> : null}
          {canRepeat ? (
            <RepeatRows value={common.repeat} onChange={common.setRepeat} mode="transfer" toAccount={to} startDate={common.date} />
          ) : null}
        </Card>
        {!edit ? <SwitchRow label="Save as shortcut" value={asShortcut} onChange={setAsShortcut} /> : null}
      </KeyboardScrollView>
      <SaveBar
        label={edit ? 'Save changes' : 'Save transfer'}
        disabled={!canSave}
        onSave={save}
        error={error}
        digits={keypad.digits}
        currency={keypad.currency}
        onDigits={keypad.set}
        isShort={!!common.above}
      />
      {picking ? (
        <CategoryPicker
          categories={data.categories}
          groups={data.groups}
          budgetRows={budget?.rows}
          allowReadyToAssign={borrowed}
          transactions={data.transactions}
          selectedId={category?.id ?? null}
          onPick={(id) => {
            setCategoryId(id);
            setPicking(false);
          }}
          onClose={() => setPicking(false)}
        />
      ) : null}
    </>
  );
}

const styles = StyleSheet.create({
  scroll: { flex: 1 },
  shortcuts: { gap: theme.space(1.5) },
});
