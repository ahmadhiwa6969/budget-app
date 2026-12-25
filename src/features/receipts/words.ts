import { count } from '../import/format';
import type { AccountConflict } from '../session';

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
