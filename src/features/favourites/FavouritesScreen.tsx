import { type Href, useRouter } from 'expo-router';
import React from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import type { Favourite } from '../../domain/favourites';
import type { Account, Category, CategoryGroup } from '../../domain/types';
import { theme } from '../../ui/theme';
import { ScreenHeader } from '../categories/ScreenHeader';
import { Tool } from '../categories/Tool';
import { useServices } from '../data';
import { screen } from '../settings/styles';
import { useAction } from '../shared/useAction';
import { useRows } from '../shared/useRows';
import { accountPart, categoryPart, favouriteAmount, favouriteLabel } from './labels';
import { useFavourites } from './useFavourites';

const MODES = [
  { mode: 'expense', title: 'Expense' },
  { mode: 'income', title: 'Income' },
] as const;

/** More → Favourites, and Edit in the Add form: all favourites by mode, in the order of the chips. */
export function FavouritesScreen() {
  const router = useRouter();
  const services = useServices();
  const favourites = useFavourites();
  const accounts = useRows<Account>('accounts');
  const categories = useRows<Category>('categories');
  const groups = useRows<CategoryGroup>('category_groups');
  const { run, error } = useAction();
  if (!favourites || !accounts || !categories || !groups) return <View style={screen.root} />;

  const details = (f: Favourite) => {
    const account = accountPart(f.accountId, accounts);
    const amount = f.amount === null ? 'Asks for the amount' : favouriteAmount(f, accounts);
    const category = f.categoryId === null ? null : categoryPart(f, categories, groups).value;
    return [amount, account.value, category].filter(Boolean).join(' · ');
  };
  return (
    <View style={screen.root}>
      <ScreenHeader title="Favourites" onBack={() => router.back()} />
      <ScrollView contentContainerStyle={styles.content}>
        {error ? <Text style={[screen.error, styles.pad]}>{error}</Text> : null}
        {favourites.length === 0 ? (
          <Text style={[screen.text, styles.pad]}>No favourites yet. Turn on "Save as favourite" when you add a payment.</Text>
        ) : null}
        {MODES.map(({ mode, title }) => {
          const list = favourites.filter((f) => f.mode === mode);
          if (list.length === 0) return null;
          return (
            <View key={mode} testID={`favourites-${mode}`} style={styles.group}>
              <Text accessibilityRole="header" style={styles.groupTitle}>
                {title}
              </Text>
              {list.map((f, i) => (
                <View key={f.id} style={styles.row}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={favouriteLabel(f, accounts)}
                    style={styles.main}
                    onPress={() => router.navigate({ pathname: '/favourite/[id]', params: { id: f.id } } as unknown as Href)}
                  >
                    <Text style={styles.name} numberOfLines={2}>
                      {f.name}
                    </Text>
                    <Text style={screen.muted}>{details(f)}</Text>
                  </Pressable>
                  <Tool
                    icon="chevron-up"
                    label={`Move ${f.name} up`}
                    disabled={i === 0}
                    onPress={() => void run(() => services.moveFavourite(f.id, 'up'))}
                  />
                  <Tool
                    icon="chevron-down"
                    label={`Move ${f.name} down`}
                    disabled={i === list.length - 1}
                    onPress={() => void run(() => services.moveFavourite(f.id, 'down'))}
                  />
                </View>
              ))}
            </View>
          );
        })}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  content: { paddingBottom: theme.space(12) },
  pad: { paddingHorizontal: theme.space(5), paddingTop: theme.space(3) },
  group: { marginTop: theme.space(3) },
  groupTitle: {
    fontFamily: theme.font.semibold,
    fontSize: 13,
    color: theme.color.muted,
    paddingHorizontal: theme.space(5),
    marginBottom: theme.space(2),
  },
  row: {
    minHeight: 56,
    flexDirection: 'row',
    alignItems: 'center',
    paddingLeft: theme.space(4),
    paddingRight: theme.space(2),
    backgroundColor: theme.color.surface,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: theme.color.line,
  },
  main: { flex: 1, minHeight: 56, justifyContent: 'center', gap: theme.space(0.5), paddingVertical: theme.space(2) },
  // left: an Arabic name too, above its details and not beside the buttons.
  name: { fontFamily: theme.font.medium, fontSize: 15, color: theme.color.ink, textAlign: 'left' },
});
