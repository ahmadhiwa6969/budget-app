import React, { useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { formatMoney } from '../../domain/money';
import { moneyPicture } from '../../domain/reports';
import { MONEY_OWED_GROUP } from '../../domain/starterCategories';
import { CategoryBadge, Sheet } from '../../ui/components';
import { theme } from '../../ui/theme';
import { moneyLabel } from '../accounts/balances';
import { useReportInput } from './useReportInput';

const SENTENCE =
  "Ready to Assign is the money in your wallets that you haven't given a job yet. Money in categories is still yours — it's waiting for its job.";

const amountColor = (amount: number, owed: boolean) =>
  owed ? theme.color.ink2 : amount < 0 ? theme.color.overFg : theme.color.ink;

export function WheresMyMoneySheet({ month, onClose }: { month: string; onClose: () => void }) {
  const input = useReportInput();
  const picture = useMemo(() => (input ? moneyPicture(input, month) : null), [input, month]);
  const [walletsOpen, setWalletsOpen] = useState(false);
  const [openGroups, setOpenGroups] = useState<ReadonlySet<string>>(new Set());
  if (!picture) return null;

  const toggleGroup = (id: string) =>
    setOpenGroups((s) => {
      const next = new Set(s);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  return (
    <Sheet visible onClose={onClose}>
      <View testID="wheres-my-money" style={styles.body}>
        <Text accessibilityRole="header" style={styles.title}>{"Where's my money"}</Text>
        <ScrollView style={styles.scroll} contentContainerStyle={styles.content}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="In your wallets"
            accessibilityState={{ expanded: walletsOpen }}
            onPress={() => setWalletsOpen(!walletsOpen)}
            style={styles.row}
          >
            <Text style={styles.label}>{`${walletsOpen ? '▾' : '▸'} In your wallets`}</Text>
            <Text style={styles.amount}>{formatMoney(picture.walletsTotal, 'IQD')}</Text>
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
            <Text style={styles.label}>Given a job</Text>
            <Text style={styles.amount}>{formatMoney(-picture.givenAJob, 'IQD', { signDisplay: 'always' })}</Text>
          </View>
          {picture.jobGroups.map((g) => {
            const open = openGroups.has(g.groupId);
            const owed = g.name === MONEY_OWED_GROUP;
            return (
              <View key={g.groupId}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`${g.name}, ${formatMoney(g.amount, 'IQD')}`}
                  accessibilityState={{ expanded: open }}
                  onPress={() => toggleGroup(g.groupId)}
                  style={styles.subRow}
                >
                  <Text style={styles.subLabel}>{`${open ? '▾' : '▸'} ${g.name}`}</Text>
                  <Text style={[styles.subAmount, { color: amountColor(g.amount, owed) }]}>{formatMoney(g.amount, 'IQD')}</Text>
                </Pressable>
                {open
                  ? g.categories.map((c) => (
                      <View key={c.categoryId} style={styles.catRow}>
                        <CategoryBadge icon={c.icon} color={c.color} size={32} name={c.name} groupName={c.groupName} />
                        <Text style={styles.catName}>{c.name}</Text>
                        <Text style={[styles.subAmount, { color: amountColor(c.amount, owed) }]}>{formatMoney(c.amount, 'IQD')}</Text>
                      </View>
                    ))
                  : null}
              </View>
            );
          })}

          <View style={styles.row}>
            <Text style={styles.label}>Ready to Assign</Text>
            <Text testID="wmm-rta" style={[styles.amount, picture.readyToAssign < 0 && { color: theme.color.overFg }]}>
              {formatMoney(picture.readyToAssign, 'IQD')}
            </Text>
          </View>
          <Text style={styles.sentence}>{SENTENCE}</Text>

          <View style={styles.divider} />
          <View style={styles.row}>
            <Text style={styles.label}>People owe you</Text>
            <Text style={[styles.amount, { color: theme.color.ink2 }]}>{formatMoney(picture.peopleOweYou, 'IQD')}</Text>
          </View>
          <View style={styles.row}>
            <Text style={styles.label}>You owe</Text>
            <Text style={styles.amount}>{formatMoney(picture.youOwe, 'IQD')}</Text>
          </View>
          <View style={styles.row}>
            <Text style={[styles.label, styles.strong]}>Net worth</Text>
            <Text testID="wmm-net-worth" style={[styles.amount, styles.strong]}>
              {formatMoney(picture.netWorth, 'IQD', { withCode: true })}
            </Text>
          </View>
        </ScrollView>
      </View>
    </Sheet>
  );
}

const styles = StyleSheet.create({
  body: { paddingBottom: theme.space(2) },
  title: { fontFamily: theme.font.bold, fontSize: 20, color: theme.color.ink, marginBottom: theme.space(2) },
  scroll: { maxHeight: 520 },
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
  sentence: { fontFamily: theme.font.regular, fontSize: 13, color: theme.color.muted, marginBottom: theme.space(1) },
  divider: { height: StyleSheet.hairlineWidth, backgroundColor: theme.color.line, marginVertical: theme.space(2) },
});
