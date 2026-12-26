import React, { useEffect, useState } from 'react';
import { Text, View } from 'react-native';
import type { EntryDraft } from '../../domain/draft';
import { FAVOURITE_LIMIT, FAVOURITE_LIMIT_REACHED } from '../../domain/favourites';
import { useReveal } from '../../ui/components';
import { useServices } from '../data';
import type { useAction } from '../shared/useAction';
import type { FormCommon } from './EntryForm';
import type { SavedRow } from './entrySave';
import { formStyles, NameRow, SwitchRow } from './parts';

const FAILED = {
  favourite: "Saved, but the favourite couldn't be saved. Try again.",
  photos: "Saved, but the photo couldn't be added. Try again.",
  both: "Saved, but the photo and the favourite couldn't be. Try again.",
};

/**
 * `Save as favourite` of the Expense and Income form, and the saving itself: first the payment, once, then the
 * favourite and the photos, each whatever becomes of the other. `startName` is the name until the owner types one.
 */
export function useSaveAsFavourite(common: FormCommon, { canOffer, startName, resumed }: { canOffer: boolean; startName: string; resumed?: EntryDraft['favourite'] }) {
  const services = useServices();
  const entry = common.save;
  const { photos } = common;
  const { written } = entry;
  const isLeft = entry.unfinished?.left === 'extras' && entry.unfinished.isFavouriteLeft;
  const [wanted, setWanted] = useState(resumed?.wanted ?? false);
  const [typedName, setName] = useState<string | null>(resumed?.name ?? null);
  const [remember, setRemember] = useState(resumed?.remember ?? true);

  const isOffered = canOffer || isLeft;
  const isFull = common.favourites.length >= FAVOURITE_LIMIT;
  const isOn = isOffered && !isFull && wanted;
  const name = typedName ?? startName;

  /** `pay` writes the payment and returns its row (null: a schedule that has entered nothing yet). A retry doesn't call it again. */
  const save = (run: ReturnType<typeof useAction>['run'], pay: () => Promise<SavedRow | null>) =>
    run(() =>
      entry.run(async () => {
        if (written.current?.left !== 'extras') {
          let row;
          try {
            row = await pay();
          } catch (e) {
            // Its schedule failed, but the payment is there, and the owner may leave it at that.
            if (written.current) await photos.send(written.current.row.id);
            throw e;
          }
          written.current = row && { row, left: 'extras', isFavouriteLeft: isOn };
        }
        const now = written.current;
        if (now?.left !== 'extras') return;
        const saved = now.row;
        let isFavouriteFailed = false;
        if (now.isFavouriteLeft && isOn)
          try {
            // All from the payment as it was saved.
            await entry.attempt(() =>
              services.saveFavourite({
                name,
                mode: saved.amount < 0 ? 'expense' : 'income',
                amount: remember ? Math.abs(saved.amount) : null,
                accountId: saved.accountId,
                payeeId: saved.payeeId,
                categoryId: saved.categoryId,
                memo: saved.name,
              }),
            );
            written.current = { ...now, isFavouriteLeft: false };
          } catch (e) {
            console.warn('Could not save the favourite:', e);
            isFavouriteFailed = true;
          }
        const arePhotosIn = await photos.send(saved.id);
        if (isFavouriteFailed || !arePhotosIn) throw new Error(FAILED[arePhotosIn ? 'favourite' : isFavouriteFailed ? 'both' : 'photos']);
      }),
    );

  return {
    isOffered,
    /** The payment is saved, and its favourite isn't. */
    isLeft,
    isFull,
    isOn,
    setWanted,
    name,
    setName: entry.unlessSaving(setName),
    remember,
    setRemember,
    /** As the draft of the payment keeps them. */
    choices: { wanted, name: typedName, remember },
    save,
    isReady: !isOn || name.trim() !== '',
    /** The button once the payment is saved: it says what it still does. */
    retryLabel: photos.drafts.length ? 'Try again' : isLeft && isOn ? 'Save favourite' : 'Done',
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
          <NameRow value={draft.name} onChange={draft.setName} field={field} />
          <SwitchRow label="Remember the amount" value={draft.remember} onChange={draft.setRemember} />
        </>
      ) : null}
    </View>
  );
}
