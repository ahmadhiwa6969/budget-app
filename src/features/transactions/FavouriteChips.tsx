import React from 'react';
import { ScrollView, StyleSheet, Text } from 'react-native';
import type { Favourite, FavouriteMode } from '../../domain/favourites';
import { formatMoney } from '../../domain/money';
import type { Account } from '../../domain/types';
import { Chip, closeKeyboard, useScreenKeyboard } from '../../ui/components';
import { theme } from '../../ui/theme';
import { formStyles } from './parts';

/** The favourites of one mode, above the amount: a tap fills the form. Nothing at all when there are none. */
export function FavouriteChips({
  favourites,
  mode,
  accounts,
  onPick,
}: {
  favourites: Favourite[];
  mode: FavouriteMode;
  accounts: Account[];
  onPick: (f: Favourite) => void;
}) {
  // Like the tabs: while typing on a small screen the room goes to the fields.
  const { isTight } = useScreenKeyboard();
  const shown = favourites.filter((f) => f.mode === mode);
  if (shown.length === 0) return null;
  return (
    <ScrollView
      testID="favourites"
      horizontal
      showsHorizontalScrollIndicator={false}
      keyboardShouldPersistTaps="handled"
      style={[styles.row, isTight && styles.hidden]}
      contentContainerStyle={styles.chips}
    >
      <Text style={formStyles.caption}>Favourites</Text>
      {shown.map((f) => {
        // The amount is in the currency of its account; without that row it can't be read (and isn't filled in).
        const currency = accounts.find((a) => a.id === f.accountId)?.currency;
        const amount = f.amount !== null && currency ? formatMoney(f.amount, currency) : null;
        return (
          <Chip
            key={f.id}
            label={f.name}
            detail={amount ? ` · ${amount}` : ''}
            accessibilityLabel={amount ? `${f.name}, ${amount}` : f.name}
            onPress={() => {
              closeKeyboard(); // the filled form, the keypad and Save are what comes next
              onPick(f);
            }}
          />
        );
      })}
      {/* The `Edit` chip (Ruling 8) goes here, last in the row. */}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  // Closer to the amount than the form's gap: on a 640 high phone both just fit above the keypad.
  row: { marginBottom: -theme.space(2) },
  hidden: { display: 'none' },
  chips: { gap: theme.space(1.5), alignItems: 'center' },
});
