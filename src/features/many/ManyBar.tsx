import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import type { Many } from '../../data/manyServices';
import type { Undone } from '../../data/deletion';
import { today } from '../../data/serviceUtils';
import { keptFromCategory, keptFromDelete, paymentsOf, peopleCategories, sortOut, totalsOf } from '../../domain/many';
import { isLiability } from '../../domain/balances';
import type { CategoryGroup, Transaction } from '../../domain/types';
import { Button, Sheet, useIsInFront } from '../../ui/components';
import { painted } from '../../ui/painted';
import { theme } from '../../ui/theme';
import type { Ledger } from '../accounts/balances';
import { useBudgetOrRetry, useServices } from '../data';
import { useRows } from '../shared/useRows';
import { CategoryPicker, type CategoryListProps } from '../transactions/CategoryPicker';
import { coverBottom, withUndo } from '../undo/undoOffer';
import type { Selection } from './useSelection';
import { count, keptLines, type ManyAction, manyWords, partlyDone, totalsText, undoneText } from './words';

type Props = { selection: Selection; ledger: Ledger };

/** The actions on the chosen payments. Goes last in a screen's column; there is nothing while none are being chosen. */
export const ManyBar = (props: Props) => (props.selection.isOn ? <Bar {...props} /> : null);

function Bar({ selection, ledger }: Props) {
  const services = useServices();
  const groups = useRows<CategoryGroup>('category_groups');
  const [asking, setAsking] = useState<ManyAction | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [height, setHeight] = useState(0);
  const isInFront = useIsInFront();
  useEffect(() => (isInFront && height > 0 ? coverBottom(height) : undefined), [isInFront, height]);

  const { chosen } = selection;
  const sorted = useMemo(() => {
    if (!asking || !groups) return null;
    const payments = paymentsOf(chosen, new Map(ledger.transactions.map((t) => [t.id, t])));
    const people = peopleCategories(ledger.categories, groups);
    const owing = new Set(ledger.accounts.filter(isLiability).map((a) => a.id));
    return sortOut(payments, asking === 'delete' ? keptFromDelete : (p) => keptFromCategory(p, people, false, owing));
  }, [asking, chosen, ledger, groups]);

  /** What was done before a request failed. Trying again continues it, so that one undo stands for both; it goes when choosing ends. */
  const last = useRef<{ action: ManyAction; ids: string[]; result: Many<any> } | null>(null);

  async function act<U>(action: ManyAction, n: number, run: (earlier: Many<U> | null) => Promise<Many<U>>, undo: (u: U) => Promise<Undone>) {
    const earlier = last.current?.action === action ? last.current : null;
    const ids = [...new Set([...(earlier?.ids ?? []), ...chosen.flatMap((t) => (t.transferPeerId ? [t.id, t.transferPeerId] : [t.id]))])];
    setAsking(null);
    setError(null);
    setBusy(`${action === 'delete' ? 'Deleting' : 'Changing'} ${count(n, 'payment')}…`);
    selection.setLocked(true);
    try {
      await painted(); // many rows can keep the app from drawing for a moment
      let result: Many<U> | null = null;
      await withUndo(ids, async () => {
        result = await run(earlier?.result ?? null);
        const { undo: taken, count: done, failed } = result;
        const unsure = failed?.unsure ?? 0;
        if (taken === null || done + unsure === 0) return null;
        return {
          words: manyWords(action, done, unsure),
          undo: async () => {
            if (done + unsure > MANY) await painted();
            return undoneText(action, await undo(taken));
          },
        };
      });
      const { count: done, failed } = result!;
      if (!failed) return selection.end();
      last.current = { action, ids, result: result! };
      // The rows that are done have no mark when they left the list; those that are still in it lose theirs here.
      selection.keep(failed.ids);
      setError(partlyDone(action, done, failed));
    } catch {
      // The reason can be the database's own, with the values of a row.
      setError(earlier ? "The server didn't answer. You can try again." : `Nothing was ${action === 'delete' ? 'deleted' : 'changed'}. Please try again.`);
    }
    setBusy(null);
    selection.setLocked(false);
  }

  const rowIds = () => chosen.map((t) => t.id);
  const remove = (n: number) => act('delete', n, (earlier) => services.deleteMany(rowIds(), earlier), services.undoDeletions);
  const change = (n: number, categoryId: string) => act('category', n, (earlier) => services.changeCategory(rowIds(), categoryId, earlier), services.undoCategoryChange);

  const isOff = chosen.length === 0;
  const close = () => setAsking(null);
  const ask = (action: ManyAction) => {
    setError(null);
    setAsking(action);
  };
  return (
    <View testID="choice-bar" style={styles.bar} onLayout={(e) => setHeight(e.nativeEvent.layout.height)}>
      {busy ? (
        <View accessibilityLiveRegion="polite" style={styles.busy}>
          <ActivityIndicator size="small" color={theme.color.accent} />
          <Text style={styles.busyText}>{busy}</Text>
        </View>
      ) : (
        <>
          {error ? (
            <Text accessibilityLiveRegion="polite" style={styles.error}>
              {error}
            </Text>
          ) : null}
          <View style={styles.actions}>
            <View style={styles.action}>
              <Button variant="chip" label="Category" disabled={isOff} onPress={() => ask('category')} />
            </View>
            <View style={styles.action}>
              <Button variant="chip" label="Delete" disabled={isOff} onPress={() => ask('delete')} />
            </View>
          </View>
        </>
      )}
      {!asking || !sorted || !groups ? null : sorted.todo.length === 0 ? (
        <Sheet visible onClose={close}>
          <View style={styles.sheet}>
            <Text style={styles.title}>{asking === 'delete' ? 'Nothing to delete' : 'Nothing to change'}</Text>
            <Lines lines={keptLines(asking, sorted.kept)} />
            <Button variant="ghost" label="Close" onPress={close} />
          </View>
        </Sheet>
      ) : asking === 'delete' ? (
        <DeleteSheet payments={sorted.todo} kept={keptLines('delete', sorted.kept)} ledger={ledger} onDelete={() => void remove(sorted.todo.length)} onClose={close} />
      ) : (
        <PickerSheet
          rows={sorted.todo.map(([t]) => t)}
          kept={keptLines('category', sorted.kept)}
          ledger={ledger}
          groups={groups}
          onPick={(id) => void change(sorted.todo.length, id)}
          onClose={close}
        />
      )}
    </View>
  );
}

/** From this many payments on, the bar of the undo is drawn as working before the work begins. */
const MANY = 50;

function DeleteSheet({ payments, kept, ledger, onDelete, onClose }: { payments: Transaction[][]; kept: string[]; ledger: Ledger; onDelete: () => void; onClose: () => void }) {
  const { net, moved, transfers } = totalsOf(payments, ledger.accounts);
  const all = count(payments.length, 'payment');
  return (
    <Sheet visible onClose={onClose}>
      <View style={styles.sheet}>
        <Text style={styles.title}>{`Delete ${all}?`}</Text>
        {net.length ? <Text style={styles.total}>{`Total: ${totalsText(net)}`}</Text> : null}
        {transfers ? (
          <Text style={net.length ? styles.line : styles.total}>{`${count(transfers, 'transfer')} of ${totalsText(moved)} ${transfers === 1 ? 'goes' : 'go'} from both accounts.`}</Text>
        ) : null}
        <Lines lines={kept} />
        <Button variant="dark" label={`Delete ${all}`} onPress={onDelete} />
        <Button variant="ghost" label="Cancel" onPress={onClose} />
      </View>
    </Sheet>
  );
}

function PickerSheet({ rows, kept, ledger, groups, onPick, onClose }: { rows: Transaction[]; kept: string[]; ledger: Ledger; groups: CategoryGroup[] } & Pick<CategoryListProps, 'onPick'> & { onClose: () => void }) {
  const budget = useBudgetOrRetry(today().slice(0, 7)).view;
  const isIncome = rows.every((t) => t.amount > 0);
  const locked = rows.filter((t) => t.cleared === 'reconciled').length;
  const waiting = rows.filter((t) => !t.approved).length;
  const [first] = rows;
  const notes = [
    ...kept,
    ...(locked ? [`${count(locked, 'reconciled payment')} ${locked === 1 ? 'changes too: its amount stays' : 'change too: their amounts stay'}.`] : []),
    ...(waiting ? [`${count(waiting, 'payment')} that ${waiting === 1 ? 'waits for approval is' : 'wait for approval are'} approved.`] : []),
  ];
  return (
    <CategoryPicker
      title={`Category for ${count(rows.length, 'payment')}`}
      note={notes.length ? <View style={styles.note}><Lines lines={notes} /></View> : null}
      categories={ledger.categories}
      groups={groups}
      budgetRows={budget?.rows}
      transactions={ledger.transactions}
      allowReadyToAssign={isIncome}
      inflow={isIncome}
      selectedId={rows.every((t) => t.categoryId === first.categoryId) ? first.categoryId : null}
      onPick={onPick}
      onClose={onClose}
    />
  );
}

const Lines = ({ lines }: { lines: string[] }) => (
  <View>
    {lines.map((line) => (
      <Text key={line} style={styles.line}>
        {line}
      </Text>
    ))}
  </View>
);

const styles = StyleSheet.create({
  bar: {
    backgroundColor: theme.color.surface,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: theme.color.line,
    paddingHorizontal: theme.space(4),
    paddingVertical: theme.space(2),
    gap: theme.space(2),
  },
  actions: { flexDirection: 'row', gap: theme.space(2) },
  action: { flex: 1 },
  busy: { minHeight: 48, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: theme.space(2) },
  busyText: { flexShrink: 1, fontFamily: theme.font.medium, fontSize: 15, color: theme.color.ink },
  error: { fontFamily: theme.font.regular, fontSize: 13, color: theme.color.overFg },
  sheet: { gap: theme.space(2) },
  note: { marginBottom: theme.space(2) },
  title: { fontFamily: theme.font.semibold, fontSize: 18, color: theme.color.ink },
  total: { fontFamily: theme.font.medium, fontSize: 15, color: theme.color.ink, fontVariant: ['tabular-nums'] },
  line: { fontFamily: theme.font.regular, fontSize: 14, color: theme.color.muted, marginBottom: theme.space(1), fontVariant: ['tabular-nums'] },
});
