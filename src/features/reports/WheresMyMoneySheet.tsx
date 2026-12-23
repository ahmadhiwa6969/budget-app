import React, { useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { today } from '../../data/serviceUtils';
import { formatMoney } from '../../domain/money';
import { debtLines } from '../../domain/forecast';
import { moneyPicture } from '../../domain/reports';
import { CategoryBadge, Sheet } from '../../ui/components';
import { theme } from '../../ui/theme';
import { moneyLabel } from '../accounts/balances';
import { PayoffSheet } from '../accounts/PayoffSheet';
import { useReportInput } from './useReportInput';

const SENTENCE =
  "Ready to Assign is the money in your wallets that you haven't given a job yet. Money in categories is still yours — it's waiting for its job.";
const ADDS_BACK = 'You spent more than you put in these categories, so this adds back.';
const LENDING_HINT = 'Money you lend leaves Ready to Assign at the start of next month. A repayment waits here until you assign it.';
const NET_WORTH_SENTENCE =
  "Net worth is the money you have plus the money people owe you, minus what you owe. Ready to Assign is only the part of your wallets that doesn't have a job yet.";
const OTHER_MONTH = 'Net worth is shown for the current month.';
const LENDING_ID = 'lending';

const red = (amount: number) => (amount < 0 ? { color: theme.color.overFg } : null);
/** Money owed is never "overspent": a negative amount there is a lending this month, shown in ink2 like Plan. */
const owedColor = { color: theme.color.ink2 };

/** "minus " / "equals " in front of a line, so the block reads as a sum. */
const Op = ({ children }: { children: string }) => <Text style={styles.op}>{`${children} `}</Text>;

export function WheresMyMoneySheet({ month, onClose }: { month: string; onClose: () => void }) {
  const input = useReportInput();
  const picture = useMemo(() => (input ? moneyPicture(input, month) : null), [input, month]);
  const debts = useMemo(() => (input ? debtLines(input, month) : []), [input, month]);
  /** The debt whose payoff planner is open, or 'choose' while the debt chooser is. */
  const [planning, setPlanning] = useState<string | 'choose' | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [walletsOpen, setWalletsOpen] = useState(false);
  const [openGroups, setOpenGroups] = useState<ReadonlySet<string>>(new Set());
  if (!picture) return null;
  const isCurrentMonth = month === today().slice(0, 7);
  const { lending } = picture;

  const toggleGroup = (id: string) =>
    setOpenGroups((s) => {
      const next = new Set(s);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  const lendingOpen = openGroups.has(LENDING_ID);

  const youOweRow = (
    <>
      <Text style={styles.label}>You owe</Text>
      <Text style={styles.amount}>{formatMoney(picture.youOwe, 'IQD')}</Text>
    </>
  );

  return (
    <>
      <Sheet visible={planning === null} onClose={onClose}>
        <View testID="wheres-my-money" style={styles.body}>
          <Text accessibilityRole="header" style={styles.title}>{"Where's my money"}</Text>
          {notice ? (
            <Text testID="wmm-notice" style={styles.notice}>
              {notice}
            </Text>
          ) : null}
          <ScrollView style={styles.scroll} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled" nestedScrollEnabled>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`In your wallets, ${formatMoney(picture.walletsTotal, 'IQD')}`}
              accessibilityState={{ expanded: walletsOpen }}
              onPress={() => setWalletsOpen(!walletsOpen)}
              style={styles.row}
            >
              <Text style={styles.label}>{`${walletsOpen ? '▾' : '▸'} In your wallets`}</Text>
              <Text style={[styles.amount, red(picture.walletsTotal)]}>{formatMoney(picture.walletsTotal, 'IQD')}</Text>
            </Pressable>
            {walletsOpen
              ? picture.wallets.map((w) => (
                  <View key={w.accountId} style={styles.subRow}>
                    <Text style={styles.subLabel}>{w.name}</Text>
                    <View style={styles.right}>
                      <Text style={styles.subAmount}>{moneyLabel(w.balance, w.currency)}</Text>
                      {w.currency !== 'IQD' ? <Text style={styles.hint}>{formatMoney(w.iqd, 'IQD')}</Text> : null}
                    </View>
                  </View>
                ))
              : null}

            <View style={styles.row}>
              <Text style={styles.label}>
                <Op>minus</Op>In categories
              </Text>
              <Text testID="wmm-in-categories" style={[styles.amount, red(picture.inCategories)]}>
                {formatMoney(picture.inCategories, 'IQD')}
              </Text>
            </View>
            {picture.inCategories < 0 ? <Text style={styles.note}>{ADDS_BACK}</Text> : null}
            {picture.jobGroups.map((g) => {
              const open = openGroups.has(g.groupId);
              const over = g.amount < 0;
              return (
                <View key={g.groupId}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`${g.name}, ${formatMoney(g.amount, 'IQD')}${over ? ', overspent' : ''}`}
                    accessibilityState={{ expanded: open }}
                    onPress={() => toggleGroup(g.groupId)}
                    style={styles.subRow}
                  >
                    <Text style={styles.subLabel}>{`${open ? '▾' : '▸'} ${g.name}`}</Text>
                    <Amount amount={g.amount} />
                  </Pressable>
                  {open
                    ? g.categories.map((c) => (
                        <View key={c.categoryId} style={styles.catRow}>
                          <CategoryBadge icon={c.icon} color={c.color} size={32} name={c.name} groupName={c.groupName} />
                          <Text style={styles.catName}>{c.name}</Text>
                          <Amount amount={c.amount} />
                        </View>
                      ))
                    : null}
                </View>
              );
            })}

            {lending.people.length > 0 ? (
              <>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`Lending in progress, ${formatMoney(lending.amount, 'IQD')}`}
                  accessibilityState={{ expanded: lendingOpen }}
                  onPress={() => toggleGroup(LENDING_ID)}
                  style={styles.row}
                >
                  <Text style={styles.label}>
                    <Op>minus</Op>
                    {`${lendingOpen ? '▾' : '▸'} Lending in progress`}
                  </Text>
                  <Text testID="wmm-lending" style={[styles.amount, owedColor]}>
                    {formatMoney(lending.amount, 'IQD')}
                  </Text>
                </Pressable>
                {lendingOpen
                  ? lending.people.map((p) => (
                      <View key={p.categoryId} style={styles.subRow}>
                        <Text style={styles.subLabel}>{p.name}</Text>
                        <Text style={[styles.subAmount, owedColor]}>{formatMoney(p.amount, 'IQD')}</Text>
                      </View>
                    ))
                  : null}
                <Text style={styles.note}>{LENDING_HINT}</Text>
              </>
            ) : null}

            <View style={styles.row}>
              <Text style={styles.label}>
                <Op>equals</Op>Ready to Assign
              </Text>
              <Text testID="wmm-rta" style={[styles.amount, red(picture.readyToAssign)]}>
                {formatMoney(picture.readyToAssign, 'IQD')}
              </Text>
            </View>
            <Text style={styles.sentence}>{SENTENCE}</Text>

            <View style={styles.divider} />
            {isCurrentMonth ? (
              <>
                <View style={styles.row}>
                  <Text style={styles.label}>People owe you</Text>
                  <Text style={[styles.amount, owedColor]}>{formatMoney(picture.peopleOweYou, 'IQD')}</Text>
                </View>
                {debts.length > 0 ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`You owe, ${formatMoney(picture.youOwe, 'IQD')}`}
                    accessibilityHint="Opens the payoff planner"
                    onPress={() => setPlanning(debts.length === 1 ? debts[0].accountId : 'choose')}
                    style={styles.row}
                  >
                    <View style={styles.youOwe}>
                      <Text style={styles.label}>You owe</Text>
                      <Text style={styles.cue}>Plan payoff ›</Text>
                    </View>
                    <Text style={styles.amount}>{formatMoney(picture.youOwe, 'IQD')}</Text>
                  </Pressable>
                ) : (
                  <View style={styles.row}>{youOweRow}</View>
                )}
                <View style={styles.row}>
                  <Text style={[styles.label, styles.strong]}>Net worth</Text>
                  <Text testID="wmm-net-worth" style={[styles.amount, styles.strong]}>
                    {formatMoney(picture.netWorth, 'IQD', { withCode: true })}
                  </Text>
                </View>
                <Text style={styles.sentence}>{NET_WORTH_SENTENCE}</Text>
              </>
            ) : (
              <Text style={styles.sentence}>{OTHER_MONTH}</Text>
            )}
          </ScrollView>
        </View>
      </Sheet>
      {planning === 'choose' ? (
        <Sheet visible onClose={() => setPlanning(null)}>
          <View testID="debt-chooser">
            <Text accessibilityRole="header" style={styles.title}>
              Which debt?
            </Text>
            {debts.map((d) => (
              <Pressable
                key={d.accountId}
                accessibilityRole="button"
                accessibilityLabel={`${d.name}, ${moneyLabel(d.owed, d.currency)}`}
                onPress={() => setPlanning(d.accountId)}
                style={styles.row}
              >
                <Text style={styles.label}>{d.name}</Text>
                <Text style={styles.amount}>{moneyLabel(d.owed, d.currency)}</Text>
              </Pressable>
            ))}
          </View>
        </Sheet>
      ) : planning !== null ? (
        <PayoffSheet
          accountId={planning}
          currentMonth={month}
          onDone={(text) => {
            setNotice(text);
            setPlanning(null);
          }}
          onClose={() => setPlanning(null)}
        />
      ) : null}
    </>
  );
}

/** A category or group amount: red with a muted "overspent" after it when below zero. */
function Amount({ amount }: { amount: number }) {
  return (
    <View style={styles.amountWrap}>
      <Text style={[styles.subAmount, red(amount)]}>{formatMoney(amount, 'IQD')}</Text>
      {amount < 0 ? <Text style={styles.overspent}>overspent</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  body: { paddingBottom: theme.space(2) },
  title: { fontFamily: theme.font.bold, fontSize: 20, color: theme.color.ink, marginBottom: theme.space(2) },
  notice: { fontFamily: theme.font.medium, fontSize: 13, color: theme.color.fundedFg, marginBottom: theme.space(2) },
  scroll: { maxHeight: 520 },
  youOwe: { flexShrink: 1 },
  cue: { fontFamily: theme.font.medium, fontSize: 13, color: theme.color.accent, marginTop: 2 },
  content: { paddingBottom: theme.space(2) },
  row: {
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: theme.space(3),
  },
  label: { fontFamily: theme.font.semibold, fontSize: 15, color: theme.color.ink },
  amount: { fontFamily: theme.font.semibold, fontSize: 15, color: theme.color.ink, fontVariant: ['tabular-nums'] },
  strong: { fontFamily: theme.font.bold },
  subRow: {
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: theme.space(3),
    paddingLeft: theme.space(3),
  },
  subLabel: { fontFamily: theme.font.regular, fontSize: 14, color: theme.color.ink2 },
  subAmount: { fontFamily: theme.font.regular, fontSize: 14, color: theme.color.ink, fontVariant: ['tabular-nums'] },
  right: { alignItems: 'flex-end' },
  hint: { fontFamily: theme.font.regular, fontSize: 12, color: theme.color.muted, fontVariant: ['tabular-nums'] },
  catRow: {
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space(3),
    paddingLeft: theme.space(6),
  },
  catName: { flex: 1, fontFamily: theme.font.regular, fontSize: 14, color: theme.color.ink },
  op: { fontFamily: theme.font.regular, color: theme.color.muted },
  note: { fontFamily: theme.font.regular, fontSize: 13, color: theme.color.muted, marginBottom: theme.space(1), paddingLeft: theme.space(3) },
  amountWrap: { flexDirection: 'row', alignItems: 'baseline', gap: theme.space(1) },
  overspent: { fontFamily: theme.font.regular, fontSize: 12, color: theme.color.muted },
  sentence: { fontFamily: theme.font.regular, fontSize: 13, color: theme.color.muted, marginBottom: theme.space(1) },
  divider: { height: StyleSheet.hairlineWidth, backgroundColor: theme.color.line, marginVertical: theme.space(2) },
});
