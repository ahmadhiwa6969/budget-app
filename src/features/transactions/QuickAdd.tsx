import Feather from '@expo/vector-icons/Feather';
import { type Href, useRouter } from 'expo-router';
import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { today } from '../../data/serviceUtils';
import type { BillFreq } from '../../domain/bills';
import type { CurrencyCode } from '../../domain/currency';
import type { PaymentDraft } from '../../domain/draft';
import type { Favourite } from '../../domain/favourites';
import type { Transaction } from '../../domain/types';
import { Button, Chip, KeyboardSpace, Sheet, useScreenKeyboard } from '../../ui/components';
import { theme } from '../../ui/theme';
import { moneyLabel } from '../accounts/balances';
import { useDraftStore, useServices } from '../data';
import { useFavourites } from '../favourites/useFavourites';
import { usePhotos } from '../receipts/usePhotos';
import { NO_REPEAT, type RepeatDraft } from '../schedules/repeatDraft';
import { useSession } from '../session';
import { useAction } from '../shared/useAction';
import { useLeaveOnce } from '../shared/useLeaveOnce';
import { manyWords } from '../many/words';
import { legsOf, undoable, withUndo } from '../undo/undoOffer';
import { claimLatePhoto, draftPhotoOf } from './draftPhotos';
import { EntryForm, type FormCommon } from './EntryForm';
import { useEntrySave } from './entrySave';
import { dateLabel, minorToDigits, nowTime } from './format';
import type { LoanKind } from './loan';
import { LoanForm } from './LoanForm';
import { type AddMode, ModeTabs } from './parts';
import { fitDraft } from './resume';
import { TransferForm } from './TransferForm';
import { UnfinishedRow } from './UnfinishedPayment';
import { useDraftKeeper } from './useDraftKeeper';
import { defaultAccountId, type QuickAddData, useQuickAddData } from './useQuickAddDefaults';

/** A saved payment has one more row above its fields: with less height than this, next to nothing would be left for them. */
const isShortFor = (height: number, fontScale: number) => height < 600 + 100 * fontScale;

/**
 * The add screen: Expense / Income / Transfer / Loan, or edit mode for `id` (from the register).
 * Adjustment and revaluation rows open read-only. `repeat` (from a bill suggestion) presets Repeat
 * when editing a plain row that has no schedule yet; `loan` the Loan tab's choice; `isResumed` fills in the unfinished payment.
 */
export function QuickAdd({
  mode,
  loan,
  accountId,
  id,
  repeat,
  isResumed = false,
}: {
  mode?: AddMode;
  loan?: LoanKind;
  accountId?: string;
  id?: string;
  repeat?: BillFreq;
  isResumed?: boolean;
}) {
  const router = useRouter();
  const data = useQuickAddData();
  const favourites = useFavourites({ emptyOnError: true });
  const drafts = useDraftStore();
  // Decided once, when a new payment is first shown: a link that comes while it is open changes nothing in it.
  const [resumed, setResumed] = useState<PaymentDraft | null | undefined>(undefined);
  const isReady = data !== null && favourites !== null;
  if (isReady && !id && resumed === undefined) setResumed((isResumed && drafts?.offered()) || null);
  if (id && resumed !== undefined) setResumed(undefined); // a link turned the screen to a saved payment
  // Set when a delete starts: the row then vanishes from `data` while the screen closes.
  const deleting = useRef(false);
  const leave = useLeaveOnce(
    useCallback(() => {
      if (router.canGoBack()) router.back();
      else router.replace('/(tabs)/plan' as Href);
    }, [router]),
  );
  if (!data || !favourites || deleting.current) return <View style={styles.root} />;
  const edit = id ? data.transactions.find((t) => t.id === id) : undefined;
  if (id && !edit) return <Message title="Transaction" body="This transaction no longer exists." onClose={leave} />;
  if (edit && (edit.kind === 'adjustment' || edit.kind === 'revaluation')) return <ReadOnly tx={edit} data={data} onClose={leave} />;
  return (
    <Editor
      // A link (the widget's +) can turn this screen from editing one payment to a new one: nothing typed or loaded carries over.
      key={id ?? resumed?.id ?? 'new'}
      data={data}
      favourites={favourites}
      initialMode={mode ?? 'expense'}
      initialLoan={loan ?? 'lent'}
      accountId={accountId}
      edit={edit}
      resumed={edit ? null : (resumed ?? null)}
      onResume={setResumed}
      presetFreq={edit?.kind === 'normal' && edit.scheduleId === null ? repeat : undefined}
      deleting={deleting}
      onDone={leave}
    />
  );
}

function Editor({
  data,
  favourites,
  initialMode,
  initialLoan,
  accountId,
  edit,
  resumed: stored,
  onResume,
  presetFreq,
  deleting,
  onDone,
}: {
  data: QuickAddData;
  favourites: Favourite[];
  initialMode: AddMode;
  initialLoan: LoanKind;
  accountId?: string;
  edit?: Transaction;
  /** The unfinished payment that the form is filled in with. */
  resumed: PaymentDraft | null;
  /** The owner chose it in the empty form. */
  onResume: (draft: PaymentDraft) => void;
  /** Repeat starts on this rhythm (a bill suggestion's Schedule it). */
  presetFreq?: BillFreq;
  deleting: React.MutableRefObject<boolean>;
  onDone: () => void;
}) {
  const [resumed] = useState(() => stored && fitDraft(stored, data));
  const drafts = useDraftStore();
  const { budgetId } = useSession();
  // Before the photos: when the screen goes, it still has to name their files.
  const keeper = useDraftKeeper(edit ? null : drafts, budgetId, resumed);
  // The form's own part of the draft, for the first form that is shown: a look at another tab starts anew, as always.
  const resumedForm = useRef(resumed?.form ?? null);
  const [mode, setMode] = useState<AddMode>(() => (resumed ? resumed.mode : !edit ? initialMode : edit.kind === 'transfer' ? 'transfer' : edit.amount < 0 ? 'expense' : 'income'));
  const [digits, putDigits] = useState(() => {
    if (!edit) return resumed?.digits ?? '';
    const peer = data.transactions.find((t) => t.id === edit.transferPeerId);
    const row = edit.kind === 'transfer' && peer && peer.amount < 0 ? peer : edit;
    const currency = data.accounts.find((a) => a.id === row.accountId)?.currency ?? 'IQD';
    return minorToDigits(Math.abs(row.amount), currency);
  });
  const [name, setName] = useState(edit?.name ?? resumed?.name ?? '');
  const [startDate] = useState(today);
  const [date, setDate] = useState(edit?.date ?? resumed?.date ?? startDate);
  const [time] = useState(() => (edit ? edit.time : resumed ? resumed.time : nowTime()));
  const [defaultAccount] = useState(() => defaultAccountId(data.accounts, data.transactions, accountId));
  const [repeat, setRepeat] = useState<RepeatDraft>(() =>
    presetFreq ? { ...NO_REPEAT, rule: { freq: presetFreq, every: 1 } } : (resumed?.repeat ?? NO_REPEAT),
  );
  // X. The phone's Back does the same (useDraftKeeper).
  const close = () => {
    keeper.close();
    onDone();
  };
  const save = useEntrySave(onDone);
  const [late] = useState(() => claimLatePhoto(drafts, resumed?.id));
  const photos = usePhotos({ resumed: resumed?.photos, late, onPicking: keeper.picking });
  // The currency of an amount that a favourite filled in; null for a typed one. Here, not in the form: it has to outlast
  // a look at another tab.
  const filledIn = useRef<CurrencyCode | null>(resumed?.filledIn ?? null);
  const shownCurrency = useRef<CurrencyCode>('IQD');
  const putAmount = (d: string, filled: CurrencyCode | null) => {
    filledIn.current = filled;
    putDigits(d);
  };
  const { unlessSaving } = save;
  const allowed: AddMode[] = save.unfinished ? [mode] : !edit ? ['expense', 'income', 'transfer', 'loan'] : edit.kind === 'transfer' ? ['transfer'] : ['expense', 'income'];
  // Nothing can be changed while a save runs. Close still works.
  const touch = save.isSaving ? 'none' : 'auto';
  // Hidden, not removed: the flag and an approval error keep their state.
  const hidden = useScreenKeyboard().isTight && styles.hidden;
  const { height, fontScale } = useWindowDimensions();
  const { top, bottom } = useSafeAreaInsets();
  const isShort = edit !== undefined && isShortFor(height - top - bottom, fontScale);
  const above = (
    <>
      <View style={hidden} pointerEvents={touch}>
        <ModeTabs
          mode={mode}
          allowed={allowed}
          onChange={unlessSaving((m) => {
            if (m === 'transfer' || m === 'loan' || mode === 'transfer' || mode === 'loan') resumedForm.current = null;
            setMode(m);
          })}
        />
      </View>
      {edit ? (
        <View style={[styles.flagRow, hidden]}>
          <FlagToggle tx={edit} />
          {!edit.approved ? <ApproveChip tx={edit} /> : null}
        </View>
      ) : null}
    </>
  );
  const common: FormCommon = {
    data,
    favourites,
    digits,
    setDigits: unlessSaving((d) => putAmount(d, null)),
    fillDigits: (d, from, to) => {
      if (d !== null) putAmount(d, to);
      else if (filledIn.current || from !== to) putAmount('', null);
    },
    onCurrency: (c) => {
      shownCurrency.current = c;
      if (!filledIn.current || filledIn.current === c) return false;
      putAmount('', null);
      return true;
    },
    name,
    setName: unlessSaving(setName),
    date,
    setDate: unlessSaving(setDate),
    time,
    defaultAccountId: defaultAccount,
    repeat,
    setRepeat: unlessSaving(setRepeat),
    repeatPreset: presetFreq !== undefined,
    edit,
    save,
    photos,
    keeper,
    resumed: resumedForm,
    emptyCurrency: resumed?.emptyCurrency ?? null,
    above: isShort ? <View style={styles.above}>{above}</View> : null,
    onDone,
  };
  const isTyped = digits !== '' || name !== '' || date !== startDate || repeat.rule !== null;
  // After the form, which says its currency first.
  useLayoutEffect(() => {
    const shown = shownCurrency.current;
    keeper.common(
      { mode, digits, currency: shown, filledIn: filledIn.current, emptyCurrency: resumed?.emptyCurrency ?? null, name, date, time, repeat },
      isTyped,
    );
  });
  const { drafts: picked, isOpening } = photos;
  useEffect(() => {
    if (!isOpening) keeper.photos(picked.map((p) => draftPhotoOf(p, p.id)));
  }, [keeper, picked, isOpening]);
  return (
    <KeyboardSpace testID="quick-add" style={styles.root}>
      <Header title={isShort ? 'Edit' : edit ? 'Edit transaction' : 'Add'} onClose={close} right={edit ? <DeleteButton tx={edit} data={data} deleting={deleting} onDeleted={onDone} /> : null} />
      {!edit && !resumed && !isTyped && !picked.length ? (
        <View style={hidden}>
          <UnfinishedRow
            onResume={(draft) => {
              keeper.close(); // what this form holds by now must not take the place of the draft
              onResume(draft);
            }}
          />
        </View>
      ) : null}
      {isShort ? null : above}
      {photos.drafts.length > 0 && (mode === 'transfer' || mode === 'loan') ? (
        <Text style={[styles.photoNote, hidden]}>Photos aren't saved with a transfer or loan.</Text>
      ) : null}
      {/* Always a view of its own, so that a save doesn't move the whole form into a new one. */}
      <View collapsable={false} style={styles.body} pointerEvents={touch}>
        {mode === 'transfer' ? (
          <TransferForm common={common} />
        ) : mode === 'loan' ? (
          <LoanForm common={common} initialKind={initialLoan} />
        ) : (
          <EntryForm mode={mode} common={common} />
        )}
      </View>
    </KeyboardSpace>
  );
}

/** Flags / unflags the row being edited right away (the register's Flagged filter shows flagged rows). */
function FlagToggle({ tx }: { tx: Transaction }) {
  const services = useServices();
  const [flagged, setFlagged] = useState(tx.flag !== null);
  const toggle = () => {
    const next = !flagged;
    setFlagged(next);
    // A flag never changes money, so it may be set on a reconciled row too.
    services.updateTransaction(tx.id, { flag: next ? 'flag' : null, force: true }).catch((e) => {
      setFlagged(!next);
      console.warn('Could not change the flag:', e);
    });
  };
  return <Chip label="Flag" selected={flagged} onPress={toggle} />;
}

/** Approves a row entered by a schedule (and its transfer peer) without closing the editor. */
function ApproveChip({ tx }: { tx: Transaction }) {
  const services = useServices();
  const { run, error } = useAction();
  return (
    <>
      <Chip label="Approve" onPress={() => run(() => services.approveTransaction(tx.id))} />
      {error ? <Text style={[styles.error, styles.approveError]}>{error}</Text> : null}
    </>
  );
}

/** Always asks first; a reconciled row (or transfer side) warns about its balance and is deleted with force. */
function DeleteButton({
  tx,
  data,
  deleting,
  onDeleted,
}: {
  tx: Transaction;
  data: QuickAddData;
  deleting: React.MutableRefObject<boolean>;
  onDeleted: () => void;
}) {
  const services = useServices();
  const { run, busy, error } = useAction();
  const [confirming, setConfirming] = useState(false);
  const peer = data.transactions.find((t) => t.id === tx.transferPeerId);
  const reconciled = tx.cleared === 'reconciled' || peer?.cleared === 'reconciled';
  const remove = () =>
    run(async () => {
      deleting.current = true;
      try {
        await withUndo(legsOf(tx), () =>
          undoable(
            () => services.deleteTransaction(tx.id, { force: reconciled }),
            (deletion, isUnsure) => ({ undo: () => services.undoDeletion(deletion), ...(isUnsure && { words: manyWords('delete', 1, true) }) }),
          ),
        );
      } catch (e) {
        deleting.current = false;
        throw e;
      }
      onDeleted();
    });
  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Delete"
        style={styles.icon}
        onPress={() => setConfirming(true)}
      >
        <Feather name="trash-2" size={20} color={theme.color.overFg} />
      </Pressable>
      {confirming || error ? (
        <Sheet visible onClose={() => setConfirming(false)}>
          <View style={styles.confirm}>
            <Text style={styles.confirmTitle}>
              {reconciled ? 'Delete a reconciled transaction?' : 'Delete this transaction?'}
            </Text>
            {reconciled ? <Text style={styles.body2}>Your reconciled balance will no longer match.</Text> : null}
            {error ? <Text style={styles.error}>{error}</Text> : null}
            <Button variant="dark" label={reconciled ? 'Delete anyway' : 'Delete transaction'} disabled={busy} onPress={remove} />
            <Button variant="ghost" label="Cancel" onPress={() => setConfirming(false)} />
          </View>
        </Sheet>
      ) : null}
    </>
  );
}

function ReadOnly({ tx, data, onClose }: { tx: Transaction; data: QuickAddData; onClose: () => void }) {
  const account = data.accounts.find((a) => a.id === tx.accountId);
  return (
    <View testID="quick-add" style={styles.root}>
      <Header title="Adjustment" onClose={onClose} />
      <View style={styles.readOnly}>
        <Text style={styles.confirmTitle}>{tx.name ?? 'Adjustment'}</Text>
        <Text style={styles.amount}>{moneyLabel(tx.amount, account?.currency ?? 'IQD')}</Text>
        <Text style={styles.body2}>{`${account?.name ?? ''} · ${dateLabel(tx.date)}`}</Text>
        <Text style={styles.body2}>Automatic adjustments can't be edited.</Text>
      </View>
    </View>
  );
}

function Message({ title, body, onClose }: { title: string; body: string; onClose: () => void }) {
  return (
    <View testID="quick-add" style={styles.root}>
      <Header title={title} onClose={onClose} />
      <Text style={[styles.body2, styles.readOnly]}>{body}</Text>
    </View>
  );
}

function Header({ title, onClose, right }: { title: string; onClose: () => void; right?: React.ReactNode }) {
  return (
    <View style={styles.header}>
      <Pressable accessibilityRole="button" accessibilityLabel="Close" style={styles.icon} onPress={onClose}>
        <Feather name="x" size={24} color={theme.color.ink2} />
      </Pressable>
      <Text accessibilityRole="header" style={styles.title}>
        {title}
      </Text>
      {right ?? <View style={styles.icon} />}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: theme.color.surface },
  hidden: { display: 'none' },
  above: { marginHorizontal: -theme.space(4) }, // the form's own padding
  body: { flex: 1, marginTop: theme.space(3) },
  header: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: theme.space(2), paddingTop: theme.space(3), paddingBottom: theme.space(2) },
  icon: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  title: { flex: 1, textAlign: 'center', fontFamily: theme.font.semibold, fontSize: 17, color: theme.color.ink },
  readOnly: { padding: theme.space(5), gap: theme.space(2) },
  amount: { fontFamily: theme.font.bold, fontSize: 32, color: theme.color.ink, fontVariant: ['tabular-nums'] },
  confirm: { gap: theme.space(2) },
  flagRow: { flexDirection: 'row', alignItems: 'center', gap: theme.space(2), paddingHorizontal: theme.space(4), marginTop: theme.space(2) },
  photoNote: { fontFamily: theme.font.regular, fontSize: 13, color: theme.color.muted, paddingHorizontal: theme.space(4), marginTop: theme.space(2) },
  approveError: { flexShrink: 1 },
  confirmTitle: { fontFamily: theme.font.semibold, fontSize: 18, color: theme.color.ink },
  body2: { fontFamily: theme.font.regular, fontSize: 14, color: theme.color.muted },
  error: { fontFamily: theme.font.regular, fontSize: 13, color: theme.color.overFg },
});
