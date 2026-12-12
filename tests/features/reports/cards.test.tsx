import React from 'react';
import { StyleSheet } from 'react-native';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { AgeOfMoneyCard } from '../../../src/features/reports/AgeOfMoneyCard';
import { IncomeSpendingCard } from '../../../src/features/reports/IncomeSpendingCard';
import { NetWorthCard } from '../../../src/features/reports/NetWorthCard';
import { theme } from '../../../src/ui/theme';
import { A, F, tx } from '../../support/reportFixtures';

const style = (id: string) => StyleSheet.flatten(screen.getByTestId(id).props.style);

test('IncomeSpendingCard: 6 months, bars scaled to the biggest value, Saved summary', async () => {
  await render(<IncomeSpendingCard input={F} month="2026-12" />);
  expect(style('ivs-income-2026-11')).toMatchObject({ height: 96, backgroundColor: theme.color.accent });
  expect(style('ivs-spending-2026-12')).toMatchObject({ height: 25, backgroundColor: theme.color.ink }); // 520,000/2,000,000×96 = 24.96
  expect(style('ivs-income-2026-07').height).toBe(0);
  expect(screen.getByText('Jul')).toBeTruthy();
  expect(screen.getByText('Dec')).toBeTruthy();
  expect(screen.getByText('1,065,500')).toBeTruthy();
  expect(screen.getByText('435,000')).toBeTruthy();
  expect(screen.getByText('Saved')).toBeTruthy();
  expect(screen.getByText('630,500')).toBeTruthy();
});

test('NetWorthCard draws a negative month in overFg', async () => {
  const bigLoan = {
    ...F,
    transactions: [...F.transactions, tx({ account: 'loan', cat: null, date: '2026-10-01', iqd: -2_000_000, kind: 'adjustment' })],
  };
  const onOpen = jest.fn();
  await render(<NetWorthCard input={bigLoan} month="2026-12" onOpen={onOpen} />);
  expect(screen.getByTestId('net-worth')).toHaveTextContent('IQD −1,139,000');
  expect(style('nw-bar-2026-10')).toMatchObject({ height: 64, backgroundColor: theme.color.overFg });
  expect(style('nw-bar-2026-11').height).toBe(27); // 850/2000×64 = 27.2
  await fireEvent.press(screen.getByRole('button', { name: 'Net worth, −1,139,000' }));
  expect(onOpen).toHaveBeenCalled();
});

test('AgeOfMoneyCard shows days or not enough history', async () => {
  await render(<AgeOfMoneyCard input={A} today="2026-12-12" />);
  expect(screen.getByText('19 days')).toBeTruthy();
  expect(screen.getByText('How long money sits before you spend it. Higher is calmer.')).toBeTruthy();
  await render(<AgeOfMoneyCard input={F} today="2026-12-12" />);
  expect(screen.getByText('Not enough history yet')).toBeTruthy();
});
