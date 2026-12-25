import { uuidv7 } from 'uuidv7';
import type { DraftStore } from '../../data/draftStore';
import type { DraftPhoto, PaymentDraft } from '../../domain/draft';
import { deletePhotoTemps, forgetPicker, keepOnlyPhotoTemps, pendingPhoto, photoFileName, type PreparedPhoto } from '../../platform/pickPhoto';

// The photos of the unfinished payment stay where the resizer wrote them, in the app's cache. The draft names them; a file that no
// draft names and no form shows is deleted when the draft changes, and at each start. So none can stay behind for good.

export const draftPhotoOf = (p: PreparedPhoto, id: string): DraftPhoto => ({ id, file: photoFileName(p.uri), width: p.width, height: p.height });
const filesOf = (photos: DraftPhoto[]) => photos.map((p) => p.file);

/** Whatever becomes of the draft, its files follow. */
export const watchDraftPhotos = (store: DraftStore): (() => void) => store.onChange(() => void keepOnlyPhotoTemps(filesOf(store.photos())));

/** The picture that the camera was taking goes to this draft or to nothing. */
async function takePending(store: DraftStore, draft: PaymentDraft): Promise<void> {
  const photo = await pendingPhoto();
  await store.endPick(draft.id, photo && draftPhotoOf(photo, uuidv7()));
  // The draft keeps the file now; without a place in it, this deletes it.
  photo?.discard();
}

/** When the app starts, before anything deletes the files of an earlier run. Without a budget, only the files are looked after. */
export async function openDraft(store: DraftStore, budgetId: string | null): Promise<void> {
  forgetPicker();
  const draft = await store.load(budgetId);
  await keepOnlyPhotoTemps(filesOf(store.photos()));
  if (budgetId !== null) {
    if (draft?.isPicking) await takePending(store, draft);
    store.open();
  }
  await deletePhotoTemps().catch(() => undefined);
}
