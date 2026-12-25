import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { isInflowCategory, today } from '../../data/serviceUtils';
import type { CurrencyCode } from '../../domain/currency';
import type { DraftForm } from '../../domain/draft';
import { type Favourite, fillFrom } from '../../domain/favourites';
import { keypadToMinor } from '../../domain/keypad';
import { parseRate } from '../../domain/money';
import { effectiveRate } from '../../domain/rates';
import { entersFirst, occurrenceId } from '../../domain/schedule';
import type { Transaction } from '../../domain/types';
import { Chip, KeyboardScrollView, useReveal } from '../../ui/components';
import { useBudgetOrRetry, useRepo, useServices } from '../data';
import { ReceiptRow } from '../receipts/ReceiptRow';
import type { Photos } from '../receipts/usePhotos';
import { defaultRemind, endsError, endsFields, NO_REPEAT, type RepeatDraft, scheduleOf } from '../schedules/repeatDraft';
import { EditScheduleRow, RepeatRows } from '../schedules/RepeatRows';
import { useAction } from '../shared/useAction';
import { AccountPicker } from './AccountPicker';
import { CategoryPicker } from './CategoryPicker';
import { DateRow } from './DatePickerSheet';
import type { EntrySave } from './entrySave';
import { FavouriteChips } from './FavouriteChips';
import { dateLabel, fitDigits } from './format';
import { AmountHeader, BudgetNotice, Card, formStyles, FormRow, LeftText, SaveBar } from './parts';
import { PayeeField } from './PayeeField';
import { RateRow } from './RateRow';
import { SaveAsFavourite, useSaveAsFavourite } from './SaveAsFavourite';
import { SavedPayment } from './SavedPayment';
import { SplitEditor } from './SplitEditor';
import { checkSplits, draftsOf, EMPTY_PART, isOffInDinars, isSameSplit, partsToSave, splitCategories, type SplitDraft } from './splits';
import type { DraftKeeper } from './useDraftKeeper';
import { categoryName, onBudgetAccounts, payeeNamed, type QuickAddData, suggestedCategories } from './useQuickAddDefaults';

/** State shared by every tab of the add screen (kept when switching tabs). */
export type FormCommon = {
  data: QuickAddData;
  /** Of both modes, in display order. */
  favourites: Favourite[];
  digits: string;
  setDigits: (d: string) => void;
  /** The amount a favourite gives, in the currency the form then has. Null (it gives none) leaves an amount typed in that currency. */
  fillDigits: (d: string | null, from: CurrencyCode, to: CurrencyCode) => void;
  /** Told by every tab: an amount that a favourite or a draft filled in is cleared when the form's currency is another one. True then. */
  onCurrency: (c: CurrencyCode) => boolean;
  name: string;
  setName: (s: string) => void;
  date: string;
  setDate: (d: string) => void;
  time: string | null;
  defaultAccountId: string | null;
  /** Repeat / Ends / Remind me (kept when switching tabs). */
  repeat: RepeatDraft;
  setRepeat: (v: RepeatDraft) => void;
  /** Repeat was preset from a bill suggestion: the form says what saving does. */
  repeatPreset: boolean;
  /** The row being edited (edit mode). */
  edit?: Transaction;
  save: EntrySave;
  /** The photos of the receipt (kept when switching tabs). */
  photos: Photos;
  /** Told by every tab what it holds; it also lets the payment be saved, together with the end of its draft. */
  keeper: DraftKeeper;
  /** What the form starts with when an unfinished payment is continued. Null on every tab that is opened after that. */
  resumed: React.RefObject<DraftForm | null>;
  /** The currency while no account is chosen, when a draft has lost its own: the amount stays what it was. */
  emptyCurrency: CurrencyCode | null;
  /** On a small screen: what else is above the fields, to scroll with them. The keypad is then lower too. */
  above: React.ReactNode;
  onDone: () => void;
};

/** Expense / income: payee, category (or splits), account, date and, for foreign currency, the rate. */
export function EntryForm({ mode, common }: { mode: 'expense' | 'income'; common: FormCommon }) {
  const { data, edit } = common;
  const repo = useRepo();
  const services = useServices();
  const budgetRead = useBudgetOrRetry(today().slice(0, 7));
  const budget = budgetRead.view;
  const { run, busy, error } = useAction();
  const [resumed] = useState(() => (common.resumed.current?.kind === 'entry' ? common.resumed.current : null));
  const [accountId, setAccountId] = useState(resumed ? resumed.accountId : (edit?.accountId ?? common.defaultAccountId));
  const [payee, setPayee] = useState(() => resumed?.payee ?? data.payees.find((p) => p.id === edit?.payeeId)?.name ?? '');
  const [categoryId, setCategoryId] = useState<string | null>(resumed?.categoryId ?? edit?.categoryId ?? null);
  // Chosen by the user (picker, suggestion chip) or loaded with the edited row: a payee's default won't replace it.
  const [explicit, setExplicit] = useState(resumed?.explicit ?? !!edit);
  const [rateText, setRateText] = useState<string | null>(resumed?.rateText ?? null);
  const [sheet, setSheet] = useState<'category' | 'account' | 'split' | null>(null);
  const { written, tries, unfinished, unlessSaving } = common.save;
  const { photos } = common;

  const account = data.accounts.find((a) => a.id === accountId);
  const currency = account?.currency ?? common.emptyCurrency ?? 'IQD';
  useLayoutEffect(() => {
    // The parts belong to the amount.
    if (common.onCurrency(currency)) setSplits((s) => s && s.map((p) => ({ ...p, text: '' })));
  });
  // The split as the form opened with it: what the user leaves alone isn't written.
  const [stored] = useState<SplitDraft[] | null>(() =>
    edit?.kind === 'split'
      ? draftsOf(data.subtransactions.filter((s) => s.transactionId === edit.id), edit.amount, currency)
      : null,
  );
  const [splits, setSplits] = useState(resumed ? resumed.splits : stored);
  // From then on all that is shown is written. On the web that is once a save of the money was tried: it can hold it, or half of it. On the
  // phone a save that failed has changed nothing; only new parts that were written, before something else failed, count.
  const [isWriteTried, setWriteTried] = useState(false);

  const rtaId = data.categories.find((c) => c.systemKey === 'rta')?.id ?? null;
  // A new income on an on-budget account defaults to Ready to Assign; an expense never goes there.
  const auto = !edit && mode === 'income' && categoryId === null && account?.type !== 'liability' ? rtaId : categoryId;
  const category = mode === 'expense' && auto === rtaId ? null : auto;
  const digits = fitDigits(common.digits, currency);
  const minor = keypadToMinor(digits, currency);
  const baseRate = currency === 'IQD' ? 1000 : edit ? edit.rateMilli : effectiveRate(currency, data.rates);
  const rateMilli = rateText !== null ? parseRate(rateText) : baseRate;
  const sign = mode === 'expense' ? -1 : 1;
  const isCategory = useMemo(() => splitCategories(data.categories), [data.categories]);
  const splitMissing = splits ? checkSplits(splits, minor, currency, isCategory).missing : null;
  // A damaged split (from another device) doesn't stand in the way of a new date or name, as long as its money stays.
  const isSplitKept =
    !isWriteTried && !!edit && !!splits && !!stored && sign * minor === edit.amount && rateMilli === baseRate && isSameSplit(splits, stored, currency);
  const schedule = scheduleOf(edit, data.schedules);
  // Splits do not repeat; a row a schedule entered links to its schedule instead.
  const canRepeat = !splits && !schedule;
  const repeat = canRepeat ? common.repeat : NO_REPEAT;
  const canSave =
    !!account && minor > 0 && rateMilli !== null && (!splitMissing || isSplitKept) && !endsError(repeat, common.date) && !busy && !common.save.isSaving;
  const payeeDefault = payeeNamed(data.payees, payee)?.defaultCategoryId ?? null;
  const suggested = suggestedCategories(data, payeeDefault, today());
  const selected = category ? data.categories.find((c) => c.id === category) : undefined;

  const onPayee = unlessSaving((text: string) => {
    setPayee(text);
    const d = data.categories.find((c) => c.id === payeeNamed(data.payees, text)?.defaultCategoryId);
    if (!explicit && d && !d.deleted && (mode === 'income' || !isInflowCategory(d))) setCategoryId(d.id);
  });
  const pickCategory = (id: string) => {
    setCategoryId(id);
    setExplicit(true);
  };
  const { keeper } = common;
  const favourite = useSaveAsFavourite(common, {
    resumed: resumed?.favourite,
    // With Repeat, or entered by a schedule, it is a bill.
    canOffer: canRepeat && !repeat.rule,
    startName: payee.trim() || (selected ? categoryName(selected) : ''),
  });
  useLayoutEffect(() => {
    const isTyped =
      payee !== '' || explicit || rateText !== null || splits !== null || favourite.choices.wanted || accountId !== common.defaultAccountId;
    const payeeId = payeeNamed(data.payees, payee)?.id ?? null;
    const parts = splits && splits.map(({ categoryId, text, note }) => ({ categoryId, text, note }));
    keeper.form(
      { kind: 'entry', accountId, payee, payeeId, categoryId, explicit, rateText, splits: parts, favourite: favourite.choices },
      isTyped,
      [account],
    );
  });
  const fill = unlessSaving((f: Favourite) => {
    const filled = fillFrom(f, { ...data, defaultAccountId: common.defaultAccountId });
    const nextId = filled.accountId ?? common.defaultAccountId;
    const nextCurrency = data.accounts.find((a) => a.id === nextId)?.currency ?? 'IQD';
    if (nextCurrency !== currency) setRateText(null); // a typed rate belongs to its currency
    common.fillDigits(filled.digits, currency, nextCurrency);
    common.setName(filled.memo);
    setAccountId(nextId);
    setPayee(filled.payeeName);
    setCategoryId(filled.categoryId);
    setExplicit(filled.categoryId !== null);
    setSplits(null);
  });

  // In dinars its schedule enters it, on the day itself; one from long ago it leaves out. In another currency it is saved now (see below).
  const isBySchedule = !edit && !unfinished && !!repeat.rule && currency === 'IQD';
  const isEnteredNow =
    !isBySchedule || entersFirst({ rule: repeat.rule!, startDate: common.date, ...endsFields(repeat.ends) }, today());
  let notKept: string | null;
  if (isEnteredNow) notKept = null;
  else if (common.date > today()) notKept = `This payment is entered on ${dateLabel(common.date)}. Add the photo then: it isn't kept now.`;
  else notKept = "With Repeat, a payment from so long ago isn't entered, so its photo isn't kept.";
  const receipt = (
    <ReceiptRow
      photos={photos}
      transactionId={edit?.id ?? unfinished?.row.id ?? null}
      notKept={notKept}
      isRetryElsewhere={unfinished?.left === 'extras'}
    />
  );

  // Writes the payment and returns its row, or null when its schedule will do that later.
  const save = () =>
    favourite.save(run, async () => {
      const amount = sign * minor;
      const parts = splits ? partsToSave(splits, stored, sign, currency) : undefined;
      const rate = currency === 'IQD' ? undefined : rateMilli!;
      const name = common.name.trim() || null;
      const scheduleInput = repeat.rule
        ? {
            accountId: account!.id,
            categoryId: category,
            payeeName: payee,
            name,
            amount,
            rule: repeat.rule,
            startDate: common.date,
            ...endsFields(repeat.ends),
            remind: repeat.remind ?? defaultRemind(mode),
          }
        : null;
      const newRow = () => ({
        // The same at every try: a row that an earlier one saved gets what the form says now, instead of a second one.
        id: tries.ids.payment,
        newPayeeId: tries.ids.payee,
        accountId: account!.id,
        date: common.date,
        time: common.time,
        amount,
        payeeName: payee,
        categoryId: category,
        name,
        splits: parts,
        rateMilli: rate,
      });
      if (!edit && scheduleInput && (rate !== undefined || written.current)) {
        // A schedule has no rate: today's row is added at the rate shown, then becomes occurrence 0.
        // Later occurrences use the rate stored when they are entered.
        return tries.attempt(['payment', 'paymentSchedule'], async (isAgain) => {
          const first = await keeper.save((also) => services.addTransaction(newRow(), also));
          written.current = { row: first, left: 'schedule' };
          try {
            await services.createSchedule({ ...scheduleInput, firstTransactionId: first.id, isAgain });
          } catch (e) {
            console.warn('Could not save the schedule:', e);
            throw new Error("Transaction saved, but the schedule couldn't be saved. Try again.");
          }
          return first;
        });
      } else if (!edit && scheduleInput) {
        // The schedule enters this first occurrence (and any other due ones) itself.
        const { id, accountId, categoryId, payeeId, name: note } = await tries.attempt(['schedule'], (isAgain) =>
          keeper.save((also) =>
            services.createSchedule({ ...scheduleInput, id: tries.ids.schedule, newPayeeId: tries.ids.payee, isAgain }, undefined, also),
          ),
        );
        if (!isEnteredNow) return null;
        // Not read back: the schedule is saved, and nothing may make a retry save it again.
        const first = { id: occurrenceId(id, common.date), date: common.date, time: null, rateMilli: 1000 };
        return { ...first, accountId, categoryId, payeeId, name: note, amount };
      } else if (!edit) {
        return tries.attempt(parts ? ['payment', 'parts'] : ['payment'], () => keeper.save((also) => services.addTransaction(newRow(), also)));
      } else {
        const force = edit.cleared === 'reconciled';
        // After a try that failed, the stored rate can be the one of that try.
        const newRate = rate !== undefined && (isWriteTried || rate !== edit.rateMilli) ? rate : undefined;
        const rest = { date: common.date, name, payeeName: payee, force };
        let changed: Transaction;
        if (parts && !isSplitKept) {
          if (repo.isPiecemeal) setWriteTried(true);
          changed = await services.replaceSplits(edit.id, { ...rest, amount, splits: parts, rateMilli: newRate });
        } else if (parts) {
          // As they are now, not as the form opened with them: another device may have changed them meanwhile.
          const subs = data.subtransactions.filter((s) => s.transactionId === edit.id);
          const isRepair = subs.length >= 2 && isOffInDinars(subs, edit) && subs.every((s) => isCategory(s.categoryId));
          changed = isRepair
            ? await services.replaceSplits(edit.id, { ...rest, amount, splits: subs })
            : await services.updateTransaction(edit.id, rest);
        } else {
          if (repo.isPiecemeal) setWriteTried(true);
          changed = await services.updateTransaction(edit.id, {
            amount,
            date: common.date,
            // Only a changed category is sent: the stored one (and payee learning) stays otherwise.
            categoryId: isWriteTried || category !== edit.categoryId ? category : undefined,
            name,
            payeeName: payee,
            rateMilli: newRate,
            isUnsplit: isWriteTried,
            force,
          });
        }
        if (parts && !isSplitKept) setWriteTried(true); // `stored` is out of date now
        if (scheduleInput) await services.createSchedule({ ...scheduleInput, firstTransactionId: edit.id });
        // Saving an auto-entered row confirms it.
        if (!edit.approved) await services.approveTransaction(edit.id);
        return changed;
      }
    });

  const startSplit = () => {
    setSplits([
      { ...EMPTY_PART, categoryId: category !== rtaId ? category : null },
      EMPTY_PART,
    ]);
    setSheet('split');
  };
  const lists = { categories: data.categories, groups: data.groups, budgetRows: budget?.rows, transactions: data.transactions };

  const waiting = photos.isSlow ? 'The payment is saved. Its photo is still being added. Keep this open until then.' : null;
  if (unfinished?.left === 'extras')
    return (
      <>
        <KeyboardScrollView style={styles.scroll} contentContainerStyle={formStyles.section}>
          <SavedPayment
            payment={unfinished.row}
            data={data}
            left={favourite.isLeft ? (photos.drafts.length ? 'both' : 'favourite') : photos.drafts.length ? 'photo' : 'nothing'}
          />
          {receipt}
          {favourite.isLeft ? <SaveAsFavourite draft={favourite} /> : null}
        </KeyboardScrollView>
        <SaveBar
          label={favourite.retryLabel}
          disabled={!favourite.isReady || busy}
          onSave={save}
          error={error}
          note={waiting}
          digits={digits}
          currency={currency}
        />
      </>
    );
  return (
    <>
      <KeyboardScrollView style={styles.scroll} contentContainerStyle={formStyles.section}>
        {common.above}
        {!edit && !unfinished ? (
          <FavouriteChips favourites={common.favourites} mode={mode} accounts={data.accounts} onPick={fill} />
        ) : null}
        <BudgetNotice read={budgetRead} />
        <AmountHeader digits={digits} currency={currency} name={common.name} onName={common.setName} />
        {common.repeatPreset && repeat.rule ? (
          <Text style={formStyles.caption}>Save to schedule this bill. This transaction becomes the first one.</Text>
        ) : null}
        {edit?.cleared === 'reconciled' ? (
          <Text style={formStyles.caption}>Reconciled: saving changes a reconciled transaction.</Text>
        ) : null}
        <Card>
          <PayeeField value={payee} onChange={onPayee} payees={data.payees} transactions={data.transactions} />
          <CategoryRow
            isSplitOpen={sheet === 'split'}
            value={splits ? `Split (${splits.length})` : selected ? categoryName(selected) : 'None'}
            warning={splitMissing}
            extra={!splits && selected && selected.systemKey !== 'rta' ? <LeftText available={budget?.rows[selected.id]?.available} /> : null}
            onPress={() => setSheet(splits ? 'split' : 'category')}
          />
          <FormRow
            label={mode === 'expense' ? 'From' : 'To'}
            value={account?.name ?? 'Choose'}
            onPress={edit ? undefined : () => setSheet('account')}
          />
          {currency !== 'IQD' ? <RateRow currency={currency} rateMilli={baseRate} text={rateText} onText={unlessSaving(setRateText)} /> : null}
          <DateRow date={common.date} time={common.time} onChange={common.setDate} />
          {schedule ? <EditScheduleRow scheduleId={schedule.id} /> : null}
          {canRepeat ? <RepeatRows value={common.repeat} onChange={common.setRepeat} mode={mode} startDate={common.date} /> : null}
        </Card>
        {mode === 'expense' && !splits ? (
          <View style={formStyles.chipRow}>
            {suggested.length > 0 ? (
              <View testID="suggested" style={formStyles.chipRow}>
                <Text style={formStyles.caption}>Suggested</Text>
                {suggested.map((c) => (
                  <Chip key={c.id} label={c.name} selected={c.id === category} onPress={() => pickCategory(c.id)} />
                ))}
              </View>
            ) : null}
            <Chip label="Split" onPress={startSplit} />
          </View>
        ) : null}
        {receipt}
        <SaveAsFavourite draft={favourite} />
      </KeyboardScrollView>
      <SaveBar
        label={edit ? 'Save changes' : mode === 'expense' ? 'Save expense' : 'Save income'}
        disabled={!favourite.isReady || !canSave}
        onSave={save}
        error={error}
        note={waiting}
        digits={digits}
        currency={currency}
        onDigits={common.setDigits}
        isShort={!!common.above}
      />
      {sheet === 'category' ? (
        <CategoryPicker
          {...lists}
          allowReadyToAssign={mode === 'income'}
          inflow={mode === 'income'}
          selectedId={category}
          onPick={(id) => {
            pickCategory(id);
            setSheet(null);
          }}
          onClose={() => setSheet(null)}
        />
      ) : null}
      {sheet === 'account' ? (
        <AccountPicker
          accounts={onBudgetAccounts(data.accounts)}
          onPick={(id) => {
            setAccountId(id);
            setSheet(null);
          }}
          onClose={() => setSheet(null)}
        />
      ) : null}
      {sheet === 'split' && splits ? (
        <SplitEditor
          {...lists}
          splits={splits}
          onChange={setSplits}
          total={minor}
          currency={currency}
          onUnsplit={
            edit?.kind === 'split'
              ? undefined
              : () => {
                  setSplits(null);
                  setSheet(null);
                }
          }
          onClose={() => setSheet(null)}
        />
      ) : null}
    </>
  );
}

/** Comes into view when the split is closed unfinished: it says why Save is off, and on a small phone it can be above the edge. */
function CategoryRow({ isSplitOpen, ...row }: Omit<React.ComponentProps<typeof FormRow>, 'label'> & { isSplitOpen: boolean }) {
  const { block, show } = useReveal();
  const wasOpen = useRef(false);
  const isUnfinished = !!row.warning;
  useEffect(() => {
    if (wasOpen.current && !isSplitOpen && isUnfinished) show('bottom');
    wasOpen.current = isSplitOpen;
  }, [isSplitOpen, isUnfinished, show]);
  return (
    <View {...block}>
      <FormRow label="Category" {...row} />
    </View>
  );
}

const styles = StyleSheet.create({ scroll: { flex: 1 } });
