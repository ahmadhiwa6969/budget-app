import type { UploadState } from '../../data/receiptStore';
import { count } from '../import/format';
import type { AccountConflict } from '../session';

/** For what went wrong with a picture: `missing` fits one that is gone, and one that its phone hasn't uploaded yet. */
export const PICTURE_WORDS = {
  loading: 'Loading the photo…',
  slow: 'Still loading. Another photo may be on its way first.',
  missing: "Photo not available. It may be gone, or the phone that took it hasn't uploaded it yet.",
  unreachable: "The photo can't be loaded right now. Check your connection and try again.",
  broken: "This photo can't be shown.",
};
export const UPLOAD_WORDS: Record<UploadState, string> = {
  waiting: 'Not uploaded yet, so it is only on this phone. It goes up by itself when there is a connection.',
  refused: "The server didn't accept this photo, so it is only on this phone. Budget tries again once a day.",
  'phone-only': 'Without an account, photos are kept only on this phone.',
};
/** The line below the small pictures. */
export const uploadLine = (states: (UploadState | null)[]): string | null => {
  if (states.includes('refused')) return "A photo wasn't accepted by the server. Tap it to see more.";
  if (states.includes('waiting')) return 'Not uploaded yet';
  return states.includes('phone-only') ? 'Kept only on this phone' : null;
};

/** What signing out takes; `n` is null when the photos couldn't be counted. Null when there is nothing to say. */
export const photosLost = (n: number | null): string | null => {
  if (n === null) return "Budget couldn't check whether all photos of receipts are uploaded. Some may be lost.";
  if (n === 0) return null;
  return n === 1 ? "1 photo of a receipt isn't uploaded yet. It will be lost." : `${count(n)} photos of receipts aren't uploaded yet. They will be lost.`;
};

/** The question when another account signs in on a phone that has something the server doesn't. */
export function conflictWords({ oldAccount, hasChanges, photos }: AccountConflict): { title: string; body: string } {
  const some = photos === 1 ? '1 photo of a receipt' : `${count(photos ?? 0)} photos of receipts`;
  if (hasChanges) {
    const among = photos === null ? 'Photos of receipts may be among them. ' : photos > 0 ? `${some} ${photos === 1 ? 'is' : 'are'} among them. ` : '';
    return { title: `This phone has changes from ${oldAccount} that haven't synced.`, body: `${among}Sign in as that account to sync them, or erase them.` };
  }
  if (photos === null)
    return {
      title: `This phone may have photos of receipts from ${oldAccount} that aren't uploaded.`,
      body: 'Sign in as that account to upload them, or erase everything from that account.',
    };
  const [verb, them] = photos === 1 ? ["isn't", 'it'] : ["aren't", 'them'];
  return { title: `This phone has ${some} from ${oldAccount} that ${verb} uploaded.`, body: `Sign in as that account to upload ${them}, or erase ${them}.` };
}
