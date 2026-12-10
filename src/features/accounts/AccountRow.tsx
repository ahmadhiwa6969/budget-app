import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { formatMoney } from '../../domain/money';
import type { Account } from '../../domain/types';
import { AmountText } from '../../ui/components';
import { theme } from '../../ui/theme';
import { isLiability, owedLabel } from './balances';

const TYPE_LABEL: Record<Account['type'], string> = { cash: 'Cash', card: 'Card', wallet: 'Wallet', liability: 'I owe' };

/**
 * An account on the list: native balance, plus "≈ IQD" for a foreign currency (null iqd: no rate).
 * An "I owe" account shows the amount owed as "You owe X", in ink.
 */
export function AccountRow({
  account,
  balance,
  iqd,
  last,
  onPress,
}: {
  account: Account;
  balance: number;
  iqd: number | null;
  last: boolean;
  onPress: () => void;
}) {
  const owed = isLiability(account);
  const text = owed ? owedLabel(balance, account.currency) : formatMoney(balance, account.currency);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${account.name}, ${text}`}
      onPress={onPress}
      style={[styles.row, !last && styles.divider]}
    >
      <View style={styles.left}>
        <Text style={styles.name} numberOfLines={1}>
          {account.name}
        </Text>
        <Text style={styles.type}>{TYPE_LABEL[account.type]}</Text>
      </View>
      <View style={styles.right}>
        {owed ? (
          <Text style={styles.owed}>{text}</Text>
        ) : (
          <AmountText minor={balance} currency={account.currency} size={15} />
        )}
        {account.currency !== 'IQD' ? (
          <Text style={styles.approx}>{iqd === null ? 'No exchange rate' : `≈ ${formatMoney(owed ? -iqd : iqd, 'IQD')}`}</Text>
        ) : null}
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: {
    minHeight: 56,
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space(3),
    paddingHorizontal: theme.space(3.5),
    paddingVertical: theme.space(3),
  },
  divider: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: theme.color.line },
  left: { flex: 1 },
  right: { alignItems: 'flex-end' },
  name: { fontFamily: theme.font.medium, fontSize: 15, color: theme.color.ink },
  type: { fontFamily: theme.font.regular, fontSize: 12, color: theme.color.muted, marginTop: 2 },
  owed: { fontFamily: theme.font.semibold, fontSize: 15, color: theme.color.ink, fontVariant: ['tabular-nums'] },
  approx: { fontFamily: theme.font.regular, fontSize: 12, color: theme.color.muted, marginTop: 2, fontVariant: ['tabular-nums'] },
});
