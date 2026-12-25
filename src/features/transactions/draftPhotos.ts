import { uuidv7 } from 'uuidv7';
import type { DraftStore } from '../../data/draftStore';
import type { DraftPhoto, PaymentDraft } from '../../domain/draft';
import { holdPhotoSweeps, keepOnlyPhotoTemps, pendingPhoto, photoFileName, type PreparedPhoto } from '../../platform/pickPhoto';

// The photos of the unfinished payment stay where the resizer wrote them, in the app's cache. The draft names them; a file that no
// draft names and no form shows is deleted when the draft changes, and at each start. So none can stay behind for good.

export const draftPhotoOf = (p: PreparedPhoto, id: string): DraftPhoto => ({ id, file: photoFileName(p.uri), width: p.width, height: p.height });
const filesOf = (photos: DraftPhoto[]) => photos.map((p) => p.file);

/** Whatever becomes of the draft, its files follow. */
export const watchDraftPhotos = (store: DraftStore): (() => void) => store.onChange(() => void keepOnlyPhotoTemps(filesOf(store.photos())));

/** The picture that the camera was taking when the app was closed. */
export type LatePhoto = Promise<(PreparedPhoto & { id: string }) | null>;
type Late = { draftId: string; photo: LatePhoto; isClaimed: boolean };
const waiting = new WeakMap<DraftStore, Late>();

/** For the form that goes on with the draft while its picture is still awaited: from now on the photo is the form's to discard. */
export function claimLatePhoto(store: DraftStore | null, draftId: string | undefined): LatePhoto | null {
  const late = store && waiting.get(store);
  if (!late || late.draftId !== draftId) return null;
  late.isClaimed = true;
  return late.photo;
}

/** It goes to this draft, and to the form that shows it by then, or to nothing. */
async function takePending(store: DraftStore, draft: PaymentDraft): Promise<void> {
  const take = async () => {
    const photo = await pendingPhoto();
    const id = uuidv7();
    await store.endPick(draft.id, photo && draftPhotoOf(photo, id));
    return photo && { ...photo, id };
  };
  const late: Late = { draftId: draft.id, photo: take(), isClaimed: false };
  waiting.set(store, late);
  const photo = await late.photo;
  if (waiting.get(store) === late) waiting.delete(store);
  // The draft keeps the file now; without a place in it, this deletes it.
  if (!late.isClaimed) photo?.discard();
}

/** Once the budget is known. Nothing deletes the files of an earlier run before the draft and its picture are read. */
export async function openDraft(store: DraftStore, budgetId: string): Promise<void> {
  const endHold = holdPhotoSweeps();
  const draft = await store.load(budgetId);
  await keepOnlyPhotoTemps(filesOf(store.photos()));
  const pending = draft?.isPicking ? takePending(store, draft) : null;
  store.open(); // before the picture is there, which can take a second
  await pending;
  await endHold();
}
