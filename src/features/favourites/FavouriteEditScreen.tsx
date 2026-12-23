import { useRouter } from 'expo-router';
import React, { useCallback, useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import type { FavouritePatch } from '../../data/services';
import type { CurrencyCode } from '../../domain/currency';
import { type Favourite, isFavouriteCategory } from '../../domain/favourites';
import { keypadToMinor } from '../../domain/keypad';
import { Button, KeyboardScrollView, KeyboardSpace, Sheet } from '../../ui/components';
import { theme } from '../../ui/theme';
import { ScreenHeader } from '../categories/ScreenHeader';
import { useServices } from '../data';
import { useAction } from '../shared/useAction';
import { useLeaveOnce } from '../shared/useLeaveOnce';
import { AccountPicker } from '../transactions/AccountPicker';
import { CategoryPicker } from '../transactions/CategoryPicker';
import { minorToDigits } from '../transactions/format';
import { AmountHeader, Card, formStyles, FormRow, NameRow, SaveBar } from '../transactions/parts';
import { onBudgetAccounts, type QuickAddData, useQuickAddData } from '../transactions/useQuickAddDefaults';
import { accountPart, categoryPart } from './labels';
import { useFavourites } from './useFavourites';

/** One favourite: its name, amount, account and category can be changed, or it is deleted. */
export function FavouriteEditScreen({ id }: { id: string }) {
  const router = useRouter();
  const leave = useLeaveOnce(useCallback(() => router.back(), [router]));
  const data = useQuickAddData();
  const favourites = useFavourites();
  // Set when a delete starts: the favourite then vanishes from the list while the screen closes.
  const deleting = useRef(false);
  if (!data || !favourites || deleting.current) return <View style={styles.root} />;
  const favourite = favourites.find((f) => f.id === id);
  if (!favourite)
    return (
      <View style={styles.root}>
        <ScreenHeader title="Favourite" onBack={leave} />
        <Text style={[styles.note, styles.pad]}>This favourite no longer exists.</Text>
      </View>
    );
  return <Form key={id} favourite={favourite} data={data} deleting={deleting} leave={leave} />;
}

/**
 * The state holds only what the owner changed here. The rest is shown as stored, also when another device changes it
 * meanwhile, and is not sent.
 */
function Form({
  favourite,
  data,
  deleting,
  leave,
}: {
  favourite: Favourite;
  data: QuickAddData;
  deleting: React.RefObject<boolean>;
  leave: () => void;
}) {
  const services = useServices();
  const { run, busy, error } = useAction();
  const [typedName, setName] = useState<string | null>(null);
  const [pickedAccount, setAccountId] = useState<string | null>(null);
  const [pickedCategory, setCategoryId] = useState<string | null>(null);
  // Digits belong to the currency they were typed in.
  const [typed, setTyped] = useState<{ digits: string; currency: CurrencyCode } | null>(null);
  const [sheet, setSheet] = useState<'account' | 'category' | 'delete' | null>(null);

  const { mode } = favourite;
  const name = typedName ?? favourite.name;
  const accountId = pickedAccount ?? favourite.accountId;
  const categoryId = pickedCategory ?? favourite.categoryId;
  const currencyOf = (id: string) => data.accounts.find((a) => a.id === id)?.currency;
  // Null when the account row is gone: without its currency an amount can be neither read nor typed.
  const currency = currencyOf(accountId) ?? null;
  const storedDigits =
    currency && favourite.amount !== null && currencyOf(favourite.accountId) === currency ? minorToDigits(favourite.amount, currency) : '';
  const digits = typed && typed.currency === currency ? typed.digits : storedDigits;
  const amount = currency ? keypadToMinor(digits, currency) || null : null;

  const account = accountPart(accountId, data.accounts);
  const category = categoryPart({ categoryId, mode }, data.categories, data.groups);
  const payee = data.payees.find((p) => p.id === favourite.payeeId);

  const save = () =>
    run(async () => {
      const patch: FavouritePatch = {};
      if (name.trim() !== favourite.name) patch.name = name;
      if (categoryId !== favourite.categoryId) patch.categoryId = categoryId;
      // Always together, as shown: an amount means nothing without the account whose currency it is in.
      if (currency && (accountId !== favourite.accountId || amount !== favourite.amount)) Object.assign(patch, { accountId, amount });
      if (Object.keys(patch).length > 0) await services.updateFavourite(favourite.id, patch);
      leave();
    });
  const remove = () =>
    run(async () => {
      deleting.current = true;
      try {
        await services.deleteFavourite(favourite.id);
      } catch (e) {
        deleting.current = false;
        throw e;
      }
      leave();
    });

  return (
    <KeyboardSpace style={styles.root}>
      <ScreenHeader title="Favourite" onBack={leave} />
      <KeyboardScrollView style={styles.scroll} contentContainerStyle={formStyles.section}>
        {currency ? (
          <View>
            <AmountHeader digits={digits} currency={currency} />
            {amount === null ? <Text style={styles.noAmount}>No amount: you enter it each time.</Text> : null}
          </View>
        ) : (
          <Text style={formStyles.caption}>Choose an account to set an amount.</Text>
        )}
        <Card>
          <View style={styles.name}>
            <NameRow value={name} onChange={setName} />
          </View>
          <FormRow label="Account" value={account.value} sub={account.missing} onPress={() => setSheet('account')} />
          <FormRow label="Category" value={category.value} sub={category.missing} onPress={() => setSheet('category')} />
          {favourite.payeeId ? <FormRow label="Payee" value={payee?.name ?? 'Deleted'} /> : null}
          {favourite.memo ? <FormRow label="Note" value={favourite.memo} /> : null}
        </Card>
        <Button variant="ghost" label="Delete favourite" onPress={() => setSheet('delete')} />
      </KeyboardScrollView>
      <SaveBar
        label="Save changes"
        disabled={name.trim() === '' || busy}
        onSave={save}
        error={error}
        digits={digits}
        currency={currency ?? 'IQD'}
        onDigits={currency ? (d) => setTyped({ digits: d, currency }) : undefined}
      />
      {sheet === 'account' ? (
        <AccountPicker
          accounts={onBudgetAccounts(data.accounts)}
          onPick={(id) => {
            setAccountId(id);
            setSheet(null);
          }}
          onClose={() => setSheet(null)}
        />
      ) : null}
      {sheet === 'category' ? (
        <CategoryPicker
          categories={data.categories}
          groups={data.groups}
          transactions={data.transactions}
          allowReadyToAssign={mode === 'income'}
          inflow={mode === 'income'}
          selectedId={categoryId}
          onPick={(id) => {
            setCategoryId(id);
            setSheet(null);
          }}
          onClose={() => setSheet(null)}
        />
      ) : null}
      {sheet === 'delete' ? (
        <Sheet visible onClose={() => setSheet(null)}>
          <View testID="delete-favourite" style={styles.confirm}>
            <Text style={styles.confirmTitle}>Delete this favourite?</Text>
            <Text style={styles.note}>Payments you added with it stay.</Text>
            {error ? <Text style={styles.error}>{error}</Text> : null}
            <Button variant="dark" label="Delete favourite" disabled={busy} onPress={remove} />
            <Button variant="ghost" label="Cancel" onPress={() => setSheet(null)} />
          </View>
        </Sheet>
      ) : null}
    </KeyboardSpace>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: theme.color.surface },
  scroll: { flex: 1 },
  pad: { paddingHorizontal: theme.space(4) },
  note: { fontFamily: theme.font.regular, fontSize: 14, color: theme.color.muted },
  noAmount: { fontFamily: theme.font.regular, fontSize: 13, color: theme.color.muted, textAlign: 'center' },
  name: { paddingHorizontal: theme.space(3.5), borderBottomWidth: 1, borderBottomColor: theme.color.line },
  confirm: { gap: theme.space(2) },
  confirmTitle: { fontFamily: theme.font.semibold, fontSize: 18, color: theme.color.ink },
  error: { fontFamily: theme.font.regular, fontSize: 13, color: theme.color.overFg },
});
