import React, { useEffect, useState } from 'react';
import { StyleSheet, Text, TextInput, View } from 'react-native';
import { FAVOURITE_LIMIT, FAVOURITE_LIMIT_REACHED } from '../../domain/favourites';
import type { Transaction } from '../../domain/types';
import { useReveal } from '../../ui/components';
import { theme } from '../../ui/theme';
import { useServices } from '../data';
import type { useAction } from '../shared/useAction';
import type { FormCommon } from './EntryForm';
import { formStyles, SwitchRow } from './parts';

/**
 * `Save as favourite` of the Expense and Income form, and the saving itself: first the payment, once, then the
 * favourite. `startName` is the name until the owner types one.
 */
export function useSaveAsFavourite(common: FormCommon, { canOffer, startName }: { canOffer: boolean; startName: string }) {
  const services = useServices();
  const entry = common.save;
  const { written } = entry;
  const [wanted, setWanted] = useState(false);
  const [typedName, setName] = useState<string | null>(null);
  const [remember, setRemember] = useState(true);

  const isOffered = canOffer || entry.unfinished?.left === 'favourite';
  const isFull = common.favourites.length >= FAVOURITE_LIMIT;
  const isOn = isOffered && !isFull && wanted;
  const name = typedName ?? startName;

  /** `pay` writes the payment and returns its row (null: a schedule, which can't be a favourite). A retry doesn't call it again. */
  const save = (run: ReturnType<typeof useAction>['run'], pay: () => Promise<Transaction | null>) =>
    run(() =>
      entry.run(async () => {
        if (written.current?.left !== 'favourite') {
          const row = await pay();
          written.current = row && { row, left: 'favourite' };
        }
        const saved = written.current?.row;
        if (!isOn || !saved) return;
        try {
          // All from the payment as it was saved.
          await services.saveFavourite({
            name,
            mode: saved.amount < 0 ? 'expense' : 'income',
            amount: remember ? Math.abs(saved.amount) : null,
            accountId: saved.accountId,
            payeeId: saved.payeeId,
            categoryId: saved.categoryId,
            memo: saved.name,
          });
        } catch (e) {
          console.warn('Could not save the favourite:', e);
          throw new Error("Saved, but the favourite couldn't be saved. Try again.");
        }
      }),
    );

  return {
    isOffered,
    isFull,
    isOn,
    setWanted,
    name,
    setName: entry.unlessSaving(setName),
    remember,
    setRemember,
    save,
    isReady: !isOn || name.trim() !== '',
    /** The button once the payment is saved: it says what it still does. */
    retryLabel: isOn ? 'Save favourite' : 'Done',
  };
}

/** The switch and, when on, the favourite's name and whether it keeps the amount. */
export function SaveAsFavourite({ draft }: { draft: ReturnType<typeof useSaveAsFavourite> }) {
  const { isOn } = draft;
  const { block, field, show } = useReveal();
  // The switch is the last thing in the form, so what it opens would be below the edge.
  useEffect(() => {
    if (isOn) show();
  }, [isOn, show]);
  if (!draft.isOffered) return null;
  if (draft.isFull) return <Text style={formStyles.caption}>{FAVOURITE_LIMIT_REACHED}</Text>;
  return (
    <View {...block}>
      <SwitchRow label="Save as favourite" value={isOn} onChange={draft.setWanted} />
      {isOn ? (
        <>
          <View style={styles.name}>
            <Text style={styles.label}>Name</Text>
            <TextInput
              accessibilityLabel="Name"
              value={draft.name}
              onChangeText={draft.setName}
              placeholder="Required"
              placeholderTextColor={theme.color.muted}
              {...field}
              style={styles.input}
            />
          </View>
          <SwitchRow label="Remember the amount" value={draft.remember} onChange={draft.setRemember} />
        </>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  name: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: theme.space(3) },
  label: { fontFamily: theme.font.medium, fontSize: 14, color: theme.color.ink2 },
  // As the payee's: minWidth keeps large text on the screen on the web.
  input: {
    flex: 1,
    minWidth: 0,
    minHeight: 44,
    textAlign: 'right',
    fontFamily: theme.font.semibold,
    fontSize: 14,
    color: theme.color.ink,
  },
});
