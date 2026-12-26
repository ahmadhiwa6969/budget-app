import { type Href, useRouter } from 'expo-router';
import React, { useMemo, useState } from 'react';
import { Pressable, SectionList, StyleSheet, Text, View } from 'react-native';
import { CAPTURE_FAILED } from '../../data/captureStore';
import { type PossibleDuplicate, possibleDuplicates, postedDate, readMessage } from '../../domain/capture/decide';
import type { CaptureContext, CaptureItem } from '../../domain/capture/types';
import { formatMoney } from '../../domain/money';
import type { Transaction } from '../../domain/types';
import { AmountText, Button } from '../../ui/components';
import { theme } from '../../ui/theme';
import { type RegisterItem, registerItems } from '../accounts/balances';
import { editHref } from '../accounts/registerActions';
import { ScreenHeader } from '../categories/ScreenHeader';
import { useServices } from '../data';
import { useAction } from '../shared/useAction';
import { dateLabel } from '../transactions/format';
import { deleteWithUndo, legsOf } from '../undo/undoOffer';
import { GONE, keepBoth, removeDuplicate, whyNotRemoved } from './actions';
import { isolated, messageDirection } from './bidi';
import { isInPair, isOpen, readyToApprove } from './captured';
import { alsoEntered, checkReasons } from './labels';
import { type CaptureTarget, useCaptureContext, useCaptureTarget, useCheckOnFocus } from './useCapture';
import { useOneTap, useSettled } from './useTapGuard';

type Row =
  | { key: string; kind: 'check'; item: CaptureItem }
  | { key: string; kind: 'ready'; entry: RegisterItem; text: string | null; other: RegisterItem | null }
  | { key: string; kind: 'duplicate'; itemId: string; entry: RegisterItem; other: RegisterItem; refusal: string | null };
type Section = { title: string; data: Row[] };

const isSection = (s: Section) => s.data.length > 0;

/** What each section holds, oldest first. */
function sectionsOf(ctx: CaptureContext & Parameters<typeof registerItems>[0]): Section[] {
  const entryOf = (t: Transaction) => registerItems(ctx, { rows: [t] })[0];
  const pairs: PossibleDuplicate[] = ctx.items.length > 0 ? possibleDuplicates(ctx.items, ctx.transactions, Date.now()) : [];
  const textOf = (t: Transaction) =>
    ctx.items.find((i) => i.text !== null && i.transactionId !== null && (i.transactionId === t.id || i.transactionId === t.transferPeerId))?.text ?? null;
  return [
    { title: 'CHECK THESE', data: ctx.items.filter(isOpen).map((item): Row => ({ key: `check-${item.id}`, kind: 'check', item })) },
    {
      title: 'READY TO APPROVE',
      data: readyToApprove(ctx.transactions).map((t): Row => {
        const pair = pairs.find((p) => isInPair(p, t));
        return { key: `ready-${t.id}`, kind: 'ready', entry: entryOf(t), text: textOf(t), other: pair ? entryOf(pair.other) : null };
      }),
    },
    {
      title: 'POSSIBLE DUPLICATES',
      data: pairs.map((p): Row => ({
        key: `duplicate-${p.itemId}`,
        kind: 'duplicate',
        itemId: p.itemId,
        entry: entryOf(p.captured),
        other: entryOf(p.other),
        refusal: whyNotRemoved(p, ctx.transactions),
      })),
    },
  ].filter(isSection);
}

/** What came from the payment apps: messages to check, payments to approve, and payments that may be there twice. */
export function CapturedScreen() {
  useCheckOnFocus();
  const router = useRouter();
  const services = useServices();
  const target = useCaptureTarget();
  const { ctx, isFailed } = useCaptureContext();
  const { run, busy, error } = useAction();
  /** The button pressed last: it shows the spinner, and its row the error. */
  const [pressed, setPressed] = useState<{ row: string; button: string } | null>(null);
  const sections = useMemo(() => (ctx ? sectionsOf(ctx) : []), [ctx]);
  const rows = sections.flatMap((s) => s.data);
  // A row that goes away moves the next one under the finger, and a sync can change the amount that is there.
  const isSettled = useSettled(rows.map(shownAs).join());
  const tap = useOneTap();
  /** The error of a row that has gone stands above the list. */
  const isErrorAtRow = rows.some((r) => r.kind !== 'check' && r.key === pressed?.row);

  const back = () => {
    if (router.canGoBack()) router.back();
    else router.replace('/(tabs)/plan' as Href);
  };
  const open = (href: Href) => tap(() => router.push(href));
  const isWaiting = busy || !isSettled;
  const act = (row: string, button: string, action: () => Promise<void>) =>
    tap(() => {
      if (busy) return;
      setPressed({ row, button });
      void run(action);
    });
  const onItem = (action: (t: CaptureTarget) => Promise<void>) => () => (target ? action(target) : Promise.reject(new Error(GONE)));

  const renderRow = (row: Row) => {
    const isBusy = (button: string) => busy && pressed?.row === row.key && pressed.button === button;
    const failure =
      error !== null && pressed?.row === row.key ? (
        <Text accessibilityRole="alert" style={styles.error}>
          {error}
        </Text>
      ) : null;
    if (row.kind === 'check')
      return <CheckRow item={row.item} ctx={ctx!} isDisabled={!isSettled} onPress={() => open({ pathname: '/captured/[id]', params: { id: row.item.id } } as unknown as Href)} />;
    const { entry, other } = row;
    const name = `${isolated(entry.title)}, ${amountOf(entry)}`;
    if (row.kind === 'ready')
      return (
        <View testID={row.key} style={styles.card}>
          <Payment entry={entry} isDisabled={!isSettled} onPress={() => open(editHref(entry.tx.id))} />
          {row.text ? <Message text={row.text} /> : null}
          {other ? <Text style={styles.warning}>{alsoEntered(other)}</Text> : null}
          {failure}
          <View style={styles.actions}>
            <Button
              label="Approve"
              accessibilityLabel={`Approve ${name}`}
              busy={isBusy('approve')}
              disabled={isWaiting}
              onPress={() => act(row.key, 'approve', () => services.approveTransaction(entry.tx.id))}
            />
          </View>
        </View>
      );
    return (
      <View testID={row.key} style={styles.card}>
        <Payment entry={entry} isDisabled={!isSettled} onPress={() => open(editHref(entry.tx.id))} />
        <Pressable accessibilityRole="button" accessibilityLabel={alsoEntered(other!)} disabled={!isSettled} style={styles.other} onPress={() => open(editHref(other!.tx.id))}>
          <Text style={styles.warning}>{alsoEntered(other!)}</Text>
        </Pressable>
        {row.refusal ? <Text style={styles.detail}>{row.refusal}</Text> : null}
        {failure}
        <View style={styles.actions}>
          <Button
            variant="chip"
            label="Keep both"
            accessibilityLabel={`Keep both: ${name}`}
            busy={isBusy('keep')}
            disabled={isWaiting}
            onPress={() => act(row.key, 'keep', onItem((t) => keepBoth(t, row.itemId)))}
          />
          {row.refusal ? null : (
            <View style={styles.fit}>
              <Button
                variant="chip"
                label="Remove the captured one"
                accessibilityLabel={`Remove the captured one: ${name}`}
                busy={isBusy('remove')}
                disabled={isWaiting}
                onPress={() => act(row.key, 'remove', onItem((t) => deleteWithUndo(legsOf(entry.tx), () => removeDuplicate(t, row.itemId, Date.now()))))}
              />
            </View>
          )}
        </View>
      </View>
    );
  };

  return (
    <View style={styles.root}>
      <ScreenHeader title="Captured" onBack={back} />
      <SectionList
        sections={sections}
        keyExtractor={(r) => r.key}
        stickySectionHeadersEnabled={false}
        contentContainerStyle={styles.content}
        ListHeaderComponent={
          <>
            {isFailed ? (
              <Text accessibilityRole="alert" style={styles.error}>
                {CAPTURE_FAILED}
              </Text>
            ) : null}
            {error !== null && !isErrorAtRow ? (
              <Text accessibilityRole="alert" style={styles.error}>
                {error}
              </Text>
            ) : null}
          </>
        }
        ListEmptyComponent={ctx && !isFailed ? <Text style={styles.empty}>Nothing to review.</Text> : undefined}
        renderSectionHeader={({ section }) => (
          <Text accessibilityRole="header" style={styles.section}>
            {section.title}
          </Text>
        )}
        renderItem={({ item }) => renderRow(item)}
      />
    </View>
  );
}

const amountOf = ({ tx, currency }: RegisterItem) => formatMoney(tx.amount, currency, { withCode: true });

/** What the owner sees in a row, as far as an answer depends on it. */
const shownAs = (r: Row): string =>
  r.kind === 'check' ? r.key : [r.key, r.entry.tx.amount, r.entry.tx.accountId, r.entry.title, r.other?.tx.id].join('|');

/** An entered payment. A tap opens it. */
function Payment({ entry, isDisabled, onPress }: { entry: RegisterItem; isDisabled: boolean; onPress: () => void }) {
  const { tx, title, label, accountName, currency, needsCategory } = entry;
  const place = [...(label === title || needsCategory ? [] : [label]), accountName, dateLabel(tx.date)];
  const spoken = [title, amountOf(entry), ...(needsCategory ? [label] : []), ...place];
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={spoken.join(', ')} disabled={isDisabled} onPress={onPress} style={styles.payment}>
      <View style={styles.line}>
        <Text style={styles.title}>{title}</Text>
        <AmountText minor={tx.amount} currency={currency} withCode size={15} />
      </View>
      <Text style={styles.detail}>{place.map(isolated).join(' · ')}</Text>
      {needsCategory && label !== title ? <Text style={styles.needs}>{label}</Text> : null}
    </Pressable>
  );
}

/** A message that needs an answer. A tap opens its form. */
function CheckRow({ item, ctx, isDisabled, onPress }: { item: CaptureItem; ctx: CaptureContext; isDisabled: boolean; onPress: () => void }) {
  const reading = useMemo(() => readMessage(item, ctx), [item, ctx]);
  const reasons = useMemo(() => checkReasons(item, reading, ctx), [item, reading, ctx]);
  const { date, time } = postedDate(item.postedAt);
  const app = ctx.apps.find((a) => a.pkg === item.pkg)?.label ?? item.pkg;
  const when = `${dateLabel(date)} ${time}`;
  const { signedAmount, currency } = reading;
  const amount = signedAmount !== null && currency !== null ? formatMoney(signedAmount, currency, { withCode: true }) : null;
  return (
    <Pressable
      testID={`check-${item.id}`}
      accessibilityRole="button"
      accessibilityLabel={[app, when, ...(amount ? [amount] : []), ...reasons, item.text ?? ''].join(', ')}
      disabled={isDisabled}
      onPress={onPress}
      style={styles.card}
    >
      <View style={styles.line}>
        <Text style={styles.detail}>{`${isolated(app)} · ${when}`}</Text>
        {amount ? <AmountText minor={signedAmount!} currency={currency!} withCode size={15} /> : null}
      </View>
      {item.text ? <Message text={item.text} /> : null}
      {reasons.map((r) => (
        <Text key={r} style={styles.warning}>
          {r}
        </Text>
      ))}
    </Pressable>
  );
}

/** The start of a message. It can't be selected, so that a long press never copies it by accident. */
const Message = ({ text }: { text: string }) => (
  <Text selectable={false} numberOfLines={3} style={[styles.message, messageDirection(text)]}>
    {text}
  </Text>
);

const COLUMN = { width: '100%', maxWidth: 720, alignSelf: 'center' } as const;

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: theme.color.bg },
  content: { paddingHorizontal: theme.space(4), paddingBottom: theme.space(10) },
  section: {
    ...COLUMN,
    fontFamily: theme.font.semibold,
    fontSize: 12,
    letterSpacing: 0.72,
    color: theme.color.muted,
    paddingHorizontal: theme.space(1),
    paddingTop: theme.space(3),
    paddingBottom: theme.space(2),
  },
  card: {
    ...COLUMN,
    marginBottom: theme.space(2.5),
    padding: theme.space(3.5),
    gap: theme.space(2),
    borderRadius: theme.radius.md,
    borderWidth: 1,
    borderColor: theme.color.line,
    backgroundColor: theme.color.surface,
  },
  payment: { minHeight: 44, justifyContent: 'center', gap: 2 },
  other: { minHeight: 44, justifyContent: 'center' },
  // With large text the amount goes below the name instead of squeezing it.
  line: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', justifyContent: 'space-between', columnGap: theme.space(3) },
  title: { flexShrink: 1, textAlign: 'left', fontFamily: theme.font.medium, fontSize: 15, color: theme.color.ink },
  detail: { flexShrink: 1, textAlign: 'left', fontFamily: theme.font.regular, fontSize: 13, color: theme.color.muted },
  needs: { fontFamily: theme.font.medium, fontSize: 13, color: theme.color.underFg },
  message: { fontFamily: theme.font.regular, fontSize: 14, color: theme.color.ink2 },
  warning: { textAlign: 'left', fontFamily: theme.font.medium, fontSize: 13, color: theme.color.underFg },
  // Large text can make the label wider than the card.
  fit: { maxWidth: '100%' },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.space(2) },
  error: { ...COLUMN, fontFamily: theme.font.regular, fontSize: 13, color: theme.color.overFg },
  empty: { fontFamily: theme.font.regular, fontSize: 14, color: theme.color.muted, textAlign: 'center', paddingVertical: theme.space(8) },
});
