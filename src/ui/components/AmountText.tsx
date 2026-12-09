import React from 'react';
import { StyleSheet, Text, TextProps } from 'react-native';
import { CurrencyCode } from '../../domain/currency';
import { formatMoney } from '../../domain/money';
import { theme } from '../theme';

type Props = Omit<TextProps, 'children'> & {
  minor: number;
  currency: CurrencyCode;
  size?: number;
  tone?: 'auto' | 'ink';
  withCode?: boolean;
};

export function AmountText({ minor, currency, size = 16, tone = 'auto', withCode, style, ...rest }: Props) {
  const color = tone === 'auto' && minor < 0 ? theme.color.overFg : theme.color.ink;
  return (
    <Text {...rest} style={[styles.base, { fontSize: size, color }, style]}>
      {formatMoney(minor, currency, { withCode })}
    </Text>
  );
}

const styles = StyleSheet.create({
  base: { fontFamily: theme.font.semibold, fontVariant: ['tabular-nums'] },
});
