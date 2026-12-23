import { type Href, useNavigation, useRouter } from 'expo-router';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { CAPTURE_FAILED } from '../../data/captureStore';
import { postedDate, readMessage } from '../../domain/capture/decide';
import { captureTokens, nameText } from '../../domain/capture/text';
import { type CaptureAction, type CaptureContext, type CaptureItem } from '../../domain/capture/types';
import { formatMoney } from '../../domain/money';
import { Button, Chip, useKeyboardLift } from '../../ui/components';
import { theme } from '../../ui/theme';
import { registerItems } from '../accounts/balances';
import { ScreenHeader } from '../categories/ScreenHeader';
import { screen } from '../settings/styles';
import { useAction } from '../shared/useAction';
import { AccountPicker } from '../transactions/AccountPicker';
import { CategoryPicker } from '../transactions/CategoryPicker';
import { DateRow } from '../transactions/DatePickerSheet';
import { dateLabel } from '../transactions/format';
import { Card, formStyles, FormRow } from '../transactions/parts';
import { PayeeField } from '../transactions/PayeeField';
import { categoryName, type QuickAddData } from '../transactions/useQuickAddDefaults';
import { GONE, isScheduledBill, removeCapture, samePayment, saveCapture, wasAMove } from './actions';
import { AmountSheet } from './AmountSheet';
import { isOpen } from './captured';
import { type Amount, amountChoices, type Answer, checkDraft, type Draft, type Notice, payeeOfName, startDraft, summaryOf, typedAmount } from './checkForm';
import { ACTION_LABELS, alsoEntered, checkReasons, noticeText, otherMessage, withoutSimilar } from './labels';
import { MessageWords } from './MessageWords';
import { type CaptureTarget, useCaptureContext, useCaptureTarget } from './useCapture';
import { useSettled } from './useTapGuard';

type Context = QuickAddData & CaptureContext;
const ACTIONS = Object.keys(ACTION_LABELS) as CaptureAction[];
const ANSWER_LABELS: Record<Answer['kind'], string> = { same: 'Same payment', bill: "It's this bill", move: 'It was a move' };

/** One captured message: what it was, filled in as far as Budget can tell. */
export function CaptureItemScreen({ id }: { id: string }) {
  const router = useRouter();
  const target = useCaptureTarget();
  const { ctx, isFailed } = useCaptureContext();
  const { run, busy, error } = useAction();
  const [pressed, setPressed] = useState<string | null>(null);
  /** What the owner acted on. It stays on screen until the action failed or the screen is gone. */
  const [acted, setActed] = useState<{ item: CaptureItem; ctx: Context } | null>(null);
  const hasLeft = useRef(false);
  useEffect(() => {
    hasLeft.current = false; // effects run twice in development
    return () => void (hasLeft.current = true);
  }, []);

  // Android's back button takes the screen away before it unmounts: an action that ends just then must not go back again.
  const navigation = useNavigation<{ addListener(type: 'beforeRemove', cb: () => void): () => void }>();
  useEffect(() => navigation.addListener('beforeRemove', () => void (hasLeft.current = true)), [navigation]);

  const leave = () => {
    if (hasLeft.current) return;
    hasLeft.current = true;
    if (router.canGoBack()) router.back();
    else router.replace('/captured' as Href);
  };

  const item = ctx?.items.find((i) => i.id === id && isOpen(i));
  const shown = acted ?? (item && ctx ? { item, ctx } : null);
  if (!shown) {
    return (
      <View style={screen.root}>
        <ScreenHeader title="Captured" onBack={leave} />
        {ctx ? (
          <View style={screen.body}>
            <Text style={screen.text}>{isFailed ? CAPTURE_FAILED : GONE}</Text>
            <Button variant="chip" label="Back to the list" onPress={leave} />
          </View>
        ) : null}
      </View>
    );
  }
  const act = (button: string, action: (t: CaptureTarget) => Promise<void>) => {
    if (busy || acted || !target) return;
    setPressed(button);
    setActed(shown);
    void run(async () => {
      try {
        await action(target);
      } catch (e) {
        setActed(null);
        throw e;
      }
      leave();
    });
  };
  // Another text starts again: the chosen words are positions in the old one. `acted` outlasts `busy` while the screen
  // slides away.
  return <CheckForm key={shown.item.text} {...shown} busy={acted ? pressed : null} error={error} onAct={act} onBack={leave} />;
}

type SheetName = 'amount' | 'account' | 'other' | 'category';

function CheckForm({
  item,
  ctx,
  busy,
  error,
  onAct,
  onBack,
}: {
  item: CaptureItem;
  ctx: Context;
  /** The button whose action is running. */
  busy: string | null;
  error: string | null;
  onAct: (button: string, action: (t: CaptureTarget) => Promise<void>) => void;
  onBack: () => void;
}) {
  const text = item.text ?? '';
  const [draft, setDraft] = useState(() => startDraft(item, ctx));
  const [sheet, setSheet] = useState<SheetName | null>(null);
  const change = (patch: Partial<Draft>) => setDraft((d) => ({ ...d, ...patch }));
  const checked = useMemo(() => checkDraft(item, draft, ctx), [item, draft, ctx]);
  const reading = useMemo(() => readMessage(item, ctx), [item, ctx]);
  const settled = reading.prefill.amountIndex;
  const choices = useMemo(() => amountChoices(text, ctx), [text, ctx]);
  const reasons = useMemo(() => checkReasons(withoutSimilar(item), reading, ctx), [item, reading, ctx]);
  // The second tap of a double tap in the list must not answer anything here.
  const isOpened = useSettled('');
  const lift = useKeyboardLift();
  const scroll = useRef<React.ComponentRef<typeof ScrollView>>(null);
  const payeeTop = useRef(0);
  // The payee is the only field on the screen itself; the category search is in a sheet of its own.
  const isTyping = lift > 0 && sheet === null;
  useEffect(() => {
    if (isTyping) scroll.current?.scrollTo({ y: payeeTop.current, animated: true });
  }, [isTyping]);

  const { action, amount } = draft;
  const { accounts, others, currency, currencies, account, other, categoryId, name, notices, form, nextTime } = checked;
  const isMove = action === 'move_out' || action === 'move_in';
  const isPayment = action !== 'ignore';
  const hasPayee = isPayment && !isMove;
  const app = ctx.apps.find((a) => a.pkg === item.pkg)?.label ?? item.pkg;
  const posted = postedDate(item.postedAt);
  const category = ctx.categories.find((c) => c.id === categoryId);
  const noAccount = accounts.length === 0 && currency ? `No account for ${currency}` : 'Choose';

  const pickAction = (next: CaptureAction) =>
    // Money in has categories of its own, so none is carried in or out of it.
    change({ action: next, ...((next === 'money_in') !== (action === 'money_in') ? { categoryId: null } : {}) });
  const pickName = (next: Draft['name']) => change({ name: next, isNameTapped: true, ...(draft.isPayeeTyped ? {} : { payee: payeeOfName(text, next, ctx) }) });
  const answer = (a: Answer) =>
    onAct(answerKey(a), (t) => {
      if (a.kind === 'same') return samePayment(t, item.id, a.transactionId);
      if (a.kind === 'bill') return isScheduledBill(t, item.id, a.scheduleId, draft.date, a.dueDate);
      return wasAMove(t, item.id, a.transactionId);
    });

  return (
    <View testID="capture-form" style={[screen.root, { paddingBottom: lift }]}>
      <ScreenHeader title={app} onBack={onBack} />
      <ScrollView ref={scroll} style={styles.scroll} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <Text style={screen.muted}>{`${dateLabel(posted.date)} ${posted.time}`}</Text>
        {reasons.map((r) => (
          <Text key={r} style={styles.warning}>
            {r}
          </Text>
        ))}
        <View style={styles.message}>
          <MessageWords text={text} name={name} onName={hasPayee ? pickName : null} />
          {hasPayee ? <Text style={screen.muted}>Tap the shop or person in the message</Text> : null}
          {hasPayee && name ? (
            <View style={styles.chosen}>
              <Text testID="chosen-name" style={styles.name}>
                {nameText(text, captureTokens(text), name)}
              </Text>
              <Button variant="chip" label="✕" accessibilityLabel="Clear the name" onPress={() => pickName(null)} />
            </View>
          ) : null}
        </View>

        <Text accessibilityRole="header" style={screen.title}>
          What was this?
        </Text>
        <View style={formStyles.chipRow}>
          {ACTIONS.map((a) => (
            <View key={a} style={styles.fit}>
              <Chip label={ACTION_LABELS[a]} selected={a === action} onPress={() => pickAction(a)} />
            </View>
          ))}
        </View>

        {isPayment ? (
          <Card>
            <FormRow label="Amount" value={amount ? labelOf(amount) : 'Check the amount'} onPress={() => setSheet('amount')} />
            {choices.length > 1 || (choices.length === 1 && !amount) ? (
              <View style={[formStyles.chipRow, styles.choices]}>
                {choices.map((c) => (
                  <Chip key={labelOf(c)} label={labelOf(c)} selected={amount !== null && labelOf(c) === labelOf(amount)} onPress={() => change({ amount: c })} />
                ))}
              </View>
            ) : null}
          </Card>
        ) : null}

        {isPayment ? (
          <View onLayout={(e) => (payeeTop.current = e.nativeEvent.layout.y)}>
            <Card>
              {hasPayee ? (
                <PayeeField
                  value={draft.payee}
                  onChange={(payee) => change({ payee, isPayeeTyped: payee !== '' })}
                  payees={ctx.payees}
                  transactions={ctx.transactions}
                />
              ) : null}
              <FormRow label="Account" value={account?.name ?? noAccount} onPress={accounts.length > 0 ? () => setSheet('account') : undefined} />
              {isMove ? (
                <FormRow label="Other account" value={other?.name ?? 'Choose'} onPress={others.length > 0 ? () => setSheet('other') : undefined} />
              ) : (
                <FormRow label="Category" value={category ? categoryName(category) : 'Needs a category'} onPress={() => setSheet('category')} />
              )}
              <DateRow date={draft.date} time={null} onChange={(date) => change({ date })} />
            </Card>
          </View>
        ) : null}

        {nextTime ? <Text style={screen.muted}>{nextTime}</Text> : null}
        <Button variant="ghost" label="Remove" busy={busy === 'remove'} disabled={busy !== null || !isOpened} onPress={() => onAct('remove', (t) => removeCapture(t, item.id))} />
      </ScrollView>

      <View testID="save-bar" style={styles.bar}>
        <View style={styles.barContent}>
          {notices.length > 0 ? <Notices notices={notices} ctx={ctx} isCompact={isTyping} busy={busy} onAnswer={answer} /> : null}
          {error ? (
            <Text accessibilityRole="alert" style={screen.error}>
              {error}
            </Text>
          ) : null}
          {summaryOf(checked) ? (
            <Text testID="summary" numberOfLines={isTyping ? 1 : undefined} style={styles.summary}>
              {summaryOf(checked)}
            </Text>
          ) : null}
          <Button label="Save" busy={busy === 'save'} disabled={!form || busy !== null || !isOpened} onPress={() => form && onAct('save', (t) => saveCapture(t, item.id, form))} />
        </View>
      </View>

      {sheet === 'amount' ? (
        <AmountSheet
          minor={amount?.minor ?? 0}
          currency={currency ?? currencies[0] ?? 'IQD'}
          currencies={currencies}
          onDone={(minor, c) => {
            change({ amount: typedAmount(text, choices, amount, settled, minor, c) });
            setSheet(null);
          }}
          onClose={() => setSheet(null)}
        />
      ) : null}
      {sheet === 'account' || sheet === 'other' ? (
        <AccountPicker
          title={sheet === 'account' ? 'Account' : 'Other account'}
          accounts={sheet === 'account' ? accounts : others}
          onPick={(picked) => {
            change(sheet === 'account' ? { accountId: picked } : { otherAccountId: picked });
            setSheet(null);
          }}
          onClose={() => setSheet(null)}
        />
      ) : null}
      {sheet === 'category' ? (
        <CategoryPicker
          categories={ctx.categories}
          groups={ctx.groups}
          transactions={ctx.transactions}
          allowReadyToAssign={action === 'money_in'}
          inflow={action === 'money_in'}
          selectedId={categoryId}
          onPick={(picked) => {
            change({ categoryId: picked });
            setSheet(null);
          }}
          onClose={() => setSheet(null)}
        />
      ) : null}
    </View>
  );
}

const labelOf = ({ minor, currency }: Amount) => formatMoney(minor, currency, { withCode: true });

const answerKey = (a: Answer) => (a.kind === 'bill' ? a.scheduleId : `${a.kind}-${a.transactionId}`);

/** What may be there already, each with the answer that settles it. Beside Save, so that it is seen before it. */
function Notices({
  notices,
  ctx,
  isCompact,
  busy,
  onAnswer,
}: {
  notices: Notice[];
  ctx: Context;
  /** While the keyboard leaves little room: only a line of the strongest one. */
  isCompact: boolean;
  busy: string | null;
  onAnswer: (a: Answer) => void;
}) {
  const { height } = useWindowDimensions();
  // A button that has just appeared was not what the finger went for.
  const isSettled = useSettled(notices.map((n) => (n.answer ? answerKey(n.answer) : '')).join());
  const [boxHeight, setBoxHeight] = useState<number | null>(null);
  const [contentHeight, setContentHeight] = useState(0);
  // With large text the second one can be out of sight.
  const isCut = !isCompact && notices.length > 1 && boxHeight !== null && contentHeight > boxHeight + 1;
  const about = ({ similar, row }: Notice): string | null => {
    if (row) return alsoEntered(registerItems(ctx, { rows: [row] })[0]);
    const other = similar.kind === 'item' ? ctx.items.find((i) => i.id === similar.itemId) : undefined;
    return other ? otherMessage(other) : null;
  };
  return (
    <>
      {isCut ? <Text style={styles.noticeTitle}>{`${notices.length} possible matches. Scroll to see all.`}</Text> : null}
      <ScrollView
        testID="notices"
        persistentScrollbar
        onLayout={(e) => setBoxHeight(e.nativeEvent.layout.height)}
        onContentSizeChange={(_, h) => setContentHeight(h)}
        style={{ maxHeight: height * 0.4 }}
        contentContainerStyle={styles.notices}
        keyboardShouldPersistTaps="handled"
        nestedScrollEnabled
        alwaysBounceVertical={false}
      >
        {(isCompact ? notices.slice(0, 1) : notices).map((n, i) => {
          const { similar, answer, hint } = n;
          const title = noticeText(similar, ctx);
          const detail = about(n);
          return (
            <View key={i} style={styles.notice}>
              <View style={styles.noticeWords}>
                <Text accessibilityLiveRegion="polite" numberOfLines={isCompact ? 1 : undefined} style={styles.noticeTitle}>
                  {title}
                </Text>
                {detail && !isCompact ? <Text style={styles.noticeText}>{detail}</Text> : null}
                {hint && !isCompact ? <Text style={styles.noticeText}>{hint}</Text> : null}
              </View>
              {answer && !isCompact ? (
                <Button
                  variant="chip"
                  label={ANSWER_LABELS[answer.kind]}
                  accessibilityLabel={`${ANSWER_LABELS[answer.kind]}: ${detail ?? title}`}
                  busy={busy === answerKey(answer)}
                  disabled={busy !== null || !isSettled}
                  onPress={() => onAnswer(answer)}
                />
              ) : null}
            </View>
          );
        })}
      </ScrollView>
    </>
  );
}

const COLUMN = { width: '100%', maxWidth: 720, alignSelf: 'center' } as const;

const styles = StyleSheet.create({
  scroll: { flex: 1 },
  // Large text can make a choice wider than the screen.
  fit: { maxWidth: '100%' },
  content: { ...COLUMN, paddingHorizontal: theme.space(4), paddingBottom: theme.space(6), gap: theme.space(3) },
  warning: { fontFamily: theme.font.medium, fontSize: 14, color: theme.color.underFg },
  message: {
    padding: theme.space(3.5),
    gap: theme.space(2),
    borderRadius: theme.radius.md,
    borderWidth: 1,
    borderColor: theme.color.line,
    backgroundColor: theme.color.surface,
  },
  chosen: { flexDirection: 'row', alignItems: 'center', gap: theme.space(2) },
  name: { flex: 1, textAlign: 'left', fontFamily: theme.font.semibold, fontSize: 15, color: theme.color.ink },
  choices: { padding: theme.space(3.5) },
  bar: { backgroundColor: theme.color.surface, borderTopWidth: 1, borderTopColor: theme.color.line },
  barContent: { ...COLUMN, gap: theme.space(2), paddingHorizontal: theme.space(4), paddingTop: theme.space(3), paddingBottom: theme.space(4) },
  summary: { textAlign: 'center', fontFamily: theme.font.semibold, fontSize: 14, color: theme.color.ink, fontVariant: ['tabular-nums'] },
  notices: { gap: theme.space(2) },
  // With large text the button goes below the words.
  notice: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: theme.space(2),
    padding: theme.space(3),
    borderRadius: theme.radius.md,
    backgroundColor: theme.color.underBg,
  },
  noticeWords: { flexGrow: 1, flexShrink: 1, flexBasis: 170, gap: 2 },
  noticeTitle: { fontFamily: theme.font.semibold, fontSize: 14, color: theme.color.underFg },
  noticeText: { textAlign: 'left', fontFamily: theme.font.regular, fontSize: 13, color: theme.color.underFg },
});
