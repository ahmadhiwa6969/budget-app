import React, { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import type { CurrencyCode } from '../../domain/currency';
import { newAccountType, type ImportMapping, type WalletTarget } from '../../domain/importPlan';
import type { MlFile, MlWallet } from '../../domain/moneyLover';
import { effectiveRate } from '../../domain/rates';
import type { Account, RateEntry } from '../../domain/types';
import { ListRow, Sheet } from '../../ui/components';
import { theme } from '../../ui/theme';
import { screen } from '../settings/styles';
import { plural } from './format';

/** The first wallet currency without an exchange rate (Decision 12), or null. */
export function missingRate(file: MlFile, rates: RateEntry[]): CurrencyCode | null {
  return file.wallets.find((w) => effectiveRate(w.currency, rates) === null)?.currency ?? null;
}

export const rateMessage = (c: CurrencyCode) => `No exchange rate for ${c}. Set one in Settings → Rates.`;

const newTarget = (w: MlWallet): WalletTarget => ({ kind: 'new', name: w.name, type: newAccountType(w.name), currency: w.currency });

function targetLabel(target: WalletTarget | undefined, accounts: Account[]): string {
  if (!target || target.kind === 'new') return 'Create new account';
  const a = accounts.find((x) => x.id === target.accountId);
  return a ? `${a.name} (existing)` : 'Create new account';
}

/** Wallets step: each Money Lover wallet goes into an open account of its currency, or a new one. */
export function WalletStep({
  file,
  mapping,
  accounts,
  onChange,
}: {
  file: MlFile;
  mapping: ImportMapping;
  accounts: Account[];
  onChange: (wallet: string, target: WalletTarget) => void;
}) {
  const [open, setOpen] = useState<MlWallet | null>(null);
  const choices = open ? accounts.filter((a) => !a.deleted && !a.closed && a.currency === open.currency) : [];
  const current = open ? mapping.wallets[open.name] : undefined;
  const pick = (target: WalletTarget) => {
    if (open) onChange(open.name, target);
    setOpen(null);
  };

  return (
    <View testID="import-wallets" style={screen.card}>
      <Text style={screen.title}>Wallets</Text>
      <Text style={screen.muted}>Choose the account each Money Lover wallet goes into.</Text>
      <View style={styles.list}>
        {file.wallets.map((w) => {
          const label = targetLabel(mapping.wallets[w.name], accounts);
          return (
            <ListRow
              key={w.name}
              title={`${w.name} · ${w.currency} · ${plural(w.rows, 'row', 'rows')}`}
              subtitle={label}
              accessibilityLabel={`${w.name}, ${label}`}
              onPress={() => setOpen(w)}
            />
          );
        })}
      </View>
      <Sheet visible={open !== null} onClose={() => setOpen(null)}>
        {open ? (
          <View testID="import-wallet-sheet">
            <Text style={styles.sheetTitle}>{`Import "${open.name}" into`}</Text>
            {choices.map((a) => {
              const name = a.type === 'liability' ? `${a.name} (I owe)` : a.name;
              const selected = current?.kind === 'existing' && current.accountId === a.id;
              return (
                <Option key={a.id} label={name} selected={selected} onPress={() => pick({ kind: 'existing', accountId: a.id })} />
              );
            })}
            <Option label="Create new account" selected={current?.kind === 'new'} onPress={() => pick(newTarget(open))} />
          </View>
        ) : null}
      </Sheet>
    </View>
  );
}

function Option({ label, selected, onPress }: { label: string; selected: boolean; onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected }}
      onPress={onPress}
      style={[styles.option, selected && styles.selected]}
    >
      <Text style={styles.optionText}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  list: { borderRadius: theme.radius.sm, overflow: 'hidden', borderWidth: 1, borderColor: theme.color.line },
  sheetTitle: { fontFamily: theme.font.semibold, fontSize: 18, color: theme.color.ink, marginBottom: theme.space(2) },
  option: { minHeight: 48, justifyContent: 'center', paddingHorizontal: theme.space(3), borderRadius: theme.radius.sm },
  selected: { backgroundColor: theme.color.chip },
  optionText: { fontFamily: theme.font.medium, fontSize: 15, color: theme.color.ink },
});
